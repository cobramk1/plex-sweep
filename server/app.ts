import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';
import type { ReadableStream as NodeWebReadableStream } from 'stream/web';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AppSettingsUpdate, DeleteTarget } from '../shared/types';
import {
  clearAuditLog,
  clearErrorLog,
  getPublicSettings,
  loadAuditLog,
  loadErrorLog,
  loadHealthCheckState,
  loadSettings,
  normalizePlexUrl,
  recordErrorLog,
  sanitizeWithActiveToken,
  updateSettings,
} from './config';
import { generateDemoArtworkSvg, resetDemoStore } from './demoData';
import {
  checkOAuthPin,
  createOAuthPin,
  isValidPlexImagePath,
  isValidPlexTranscodePath,
  PlexClient,
  PlexRequestError,
} from './plexClient';
import {
  cancelPlaybackCheck,
  checkSingleItemPlayback,
  dismissPlaybackIssue,
  executeBulkDelete,
  getDashboardStats,
  getItemDetail,
  getPlaybackCheckStatus,
  getScanProgress,
  getSnapshot,
  invalidateCache,
  queryDuplicates,
  queryLibraryItems,
  restoreDismissedPlaybackIssues,
  startPlaybackCheck,
} from './service';

function isValidDeleteTarget(value: unknown): value is DeleteTarget {
  if (!value || typeof value !== 'object') return false;
  const obj = value as Record<string, unknown>;
  if (obj.kind !== 'media' && obj.kind !== 'item') return false;
  if (typeof obj.ratingKey !== 'string' || !obj.ratingKey.trim()) return false;
  if (obj.kind === 'media' && (typeof obj.mediaId !== 'string' || !obj.mediaId.trim())) {
    return false;
  }
  if (obj.mediaType !== 'movie' && obj.mediaType !== 'show' && obj.mediaType !== 'episode') {
    return false;
  }
  if (typeof obj.title !== 'string') return false;
  return true;
}

function resolveHlsUri(uri: string, baseDir: string): string {
  const trimmed = uri.trim();
  if (!trimmed) return trimmed;
  if (trimmed.startsWith('/video/:/transcode/universal/')) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    return trimmed;
  }
  return `${baseDir}${trimmed}`;
}

function rewriteM3u8Manifest(manifestText: string, basePlexDir: string): string {
  const normalizedBase = basePlexDir.endsWith('/') ? basePlexDir : `${basePlexDir}/`;
  return manifestText
    .split(/\r?\n/)
    .map((line) => {
      const trimmed = line.trim();
      if (!trimmed) return line;
      if (trimmed.startsWith('#')) {
        // Rewrite URI="..." attributes inside tags like #EXT-X-MAP or #EXT-X-KEY
        return line.replace(/URI="([^"]+)"/g, (_match, rawUri: string) => {
          const resolved = resolveHlsUri(rawUri, normalizedBase);
          return `URI="/api/plex/hls/proxy?path=${encodeURIComponent(resolved)}"`;
        });
      }
      const resolved = resolveHlsUri(trimmed, normalizedBase);
      return `/api/plex/hls/proxy?path=${encodeURIComponent(resolved)}`;
    })
    .join('\n');
}

function findMediaListForKey(
  snap: Awaited<ReturnType<typeof getSnapshot>>,
  ratingKey: string
) {
  const movie = snap.movies.find((m) => m.ratingKey === ratingKey);
  if (movie) return movie.media;
  for (const eps of snap.episodesByShowKey.values()) {
    const ep = eps.find((e) => e.ratingKey === ratingKey);
    if (ep) return ep.media;
  }
  return undefined;
}

export function createApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '5mb' }));

  app.get('/api/health', (_req, res) => {
    const settings = loadSettings();
    res.json({
      status: 'ok',
      app: 'PlexSweep',
      version: '1.0.0',
      configured: settings.demoMode || Boolean(settings.plexUrl && settings.plexToken),
      demoMode: settings.demoMode,
      dryRun: settings.dryRun,
    });
  });

  app.get('/api/settings', (_req, res) => {
    res.json(getPublicSettings());
  });

  app.put('/api/settings', (req, res) => {
    const body = (req.body || {}) as AppSettingsUpdate;
    const updated = updateSettings(body);
    invalidateCache();
    res.json(getPublicSettings(updated));
  });

  app.post('/api/plex/test', async (req, res) => {
    try {
      const current = loadSettings();
      const rawUrl = typeof req.body?.plexUrl === 'string' ? req.body.plexUrl : current.plexUrl;
      const rawToken =
        typeof req.body?.plexToken === 'string' && req.body.plexToken.trim()
          ? req.body.plexToken.trim()
          : current.plexToken;

      const plexUrl = normalizePlexUrl(rawUrl);
      if (!plexUrl || !rawToken) {
        res.status(400).json({
          ok: false,
          serverName: '',
          version: '',
          machineIdentifier: '',
          libraries: [],
          error: 'Both Plex Server URL and X-Plex-Token are required.',
        });
        return;
      }

      const client = new PlexClient(plexUrl, rawToken, current.clientId);
      const result = await client.testConnection();
      if (!result.ok) {
        recordErrorLog({
          level: 'error',
          source: 'plex',
          message: result.error || 'Plex connection test failed.',
          endpoint: 'POST /api/plex/test',
          details: [`Server URL: ${plexUrl}`, result.diagnostics || ''].filter(Boolean).join('\n'),
        });
      }
      res.status(result.ok ? 200 : 400).json(result);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to test Plex connection.';
      recordErrorLog({
        level: 'error',
        source: 'plex',
        message: msg,
        statusCode: 500,
        endpoint: 'POST /api/plex/test',
      });
      res.status(500).json({
        ok: false,
        serverName: '',
        version: '',
        machineIdentifier: '',
        libraries: [],
        error: msg,
      });
    }
  });

  app.post('/api/plex/auth/pin', async (_req, res) => {
    try {
      const settings = loadSettings();
      const pin = await createOAuthPin(settings.clientId);
      res.json(pin);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to start Plex OAuth login.';
      recordErrorLog({
        level: 'error',
        source: 'auth',
        message: msg,
        statusCode: 502,
        endpoint: 'POST /api/plex/auth/pin',
      });
      res.status(502).json({ error: msg });
    }
  });

  app.get('/api/plex/auth/pin/:id', async (req, res) => {
    try {
      const settings = loadSettings();
      const pinId = req.params.id;
      const result = await checkOAuthPin(settings.clientId, pinId);
      if (result.authenticated && result.authToken) {
        // Store the token securely server-side right away so the browser never handles the raw token
        updateSettings({ plexToken: result.authToken, demoMode: false });
        invalidateCache();
      }
      res.json({
        authenticated: result.authenticated,
        authToken: result.authenticated ? result.authToken : undefined,
        servers: result.servers,
        settings: getPublicSettings(),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unable to check Plex OAuth status.';
      recordErrorLog({
        level: 'error',
        source: 'auth',
        message: msg,
        statusCode: 502,
        endpoint: 'GET /api/plex/auth/pin/:id',
      });
      res.status(502).json({ error: msg });
    }
  });

  app.get('/api/dashboard', async (_req, res, next) => {
    try {
      const stats = await getDashboardStats();
      res.json(stats);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/libraries', async (_req, res, next) => {
    try {
      const snap = await getSnapshot();
      res.json({ libraries: snap.libraries });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/library/items', async (req, res, next) => {
    try {
      const typeParam = String(req.query.type || 'all');
      const type = typeParam === 'movie' || typeParam === 'show' ? typeParam : 'all';
      const watchedParam = String(req.query.watched || 'all');
      const watched =
        watchedParam === 'watched' || watchedParam === 'unwatched' ? watchedParam : 'all';
      const sortParam = String(req.query.sort || 'title');
      const sort =
        sortParam === 'year' ||
        sortParam === 'addedAt' ||
        sortParam === 'size' ||
        sortParam === 'rating'
          ? sortParam
          : 'title';
      const orderParam = String(req.query.order || '');
      const order = orderParam === 'asc' || orderParam === 'desc' ? orderParam : undefined;

      const data = await queryLibraryItems({
        type,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
        libraryKey: typeof req.query.libraryKey === 'string' ? req.query.libraryKey : undefined,
        driveRoot: typeof req.query.driveRoot === 'string' ? req.query.driveRoot : undefined,
        resolution: typeof req.query.resolution === 'string' ? req.query.resolution : undefined,
        watched,
        duplicatesOnly: req.query.duplicatesOnly === 'true' || req.query.duplicatesOnly === '1',
        genre: typeof req.query.genre === 'string' ? req.query.genre : undefined,
        sort,
        order,
        page: req.query.page ? Number(req.query.page) : 1,
        limit: req.query.limit ? Number(req.query.limit) : 24,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/library/items/:ratingKey', async (req, res, next) => {
    try {
      const detail = await getItemDetail(req.params.ratingKey);
      if (!detail) {
        res.status(404).json({ error: 'Item not found.' });
        return;
      }
      res.json(detail);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/library/progress', (_req, res) => {
    res.json(getScanProgress());
  });

  app.post('/api/library/refresh', async (_req, res, next) => {
    try {
      invalidateCache();
      const snap = await getSnapshot(true);
      res.json({
        ok: true,
        scannedAt: snap.scannedAt,
        movies: snap.movies.length,
        shows: snap.shows.length,
        duplicateGroups: snap.allDuplicates.length,
      });
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/duplicates', async (req, res, next) => {
    try {
      const typeParam = String(req.query.type || 'all');
      const type =
        typeParam === 'movie' ||
        typeParam === 'show' ||
        typeParam === 'episode' ||
        typeParam === 'tv'
          ? typeParam
          : 'all';
      const data = await queryDuplicates({
        type,
        libraryKey: typeof req.query.libraryKey === 'string' ? req.query.libraryKey : undefined,
        search: typeof req.query.search === 'string' ? req.query.search : undefined,
      });
      res.json(data);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/delete', async (req, res, next) => {
    try {
      const targets = req.body?.targets;
      if (!Array.isArray(targets) || targets.length === 0) {
        res.status(400).json({ error: 'Provide a non-empty array of targets to delete.' });
        return;
      }
      const validTargets = targets.filter(isValidDeleteTarget);
      if (validTargets.length !== targets.length) {
        res.status(400).json({ error: 'One or more delete targets are malformed.' });
        return;
      }
      const requestedDryRun =
        typeof req.body?.dryRun === 'boolean' ? req.body.dryRun : undefined;
      const result = await executeBulkDelete(validTargets, requestedDryRun);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.get('/api/audit', (_req, res) => {
    const entries = loadAuditLog();
    const totalReclaimedBytes = entries
      .filter((e) => !e.dryRun && e.status === 'success')
      .reduce((sum, e) => sum + e.size, 0);
    res.json({ entries, totalReclaimedBytes });
  });

  app.delete('/api/audit', (_req, res) => {
    clearAuditLog();
    res.json({ ok: true });
  });

  app.get('/api/logs', (req, res) => {
    const allEntries = loadErrorLog();
    const errorCount = allEntries.filter((e) => e.level === 'error').length;
    const warnCount = allEntries.filter((e) => e.level === 'warn').length;

    const levelParam = String(req.query.level || 'all');
    const sourceParam = String(req.query.source || 'all');
    const search = typeof req.query.search === 'string' ? req.query.search.trim().toLowerCase() : '';

    let entries = allEntries;
    if (levelParam === 'error' || levelParam === 'warn') {
      entries = entries.filter((e) => e.level === levelParam);
    }
    if (sourceParam && sourceParam !== 'all') {
      entries = entries.filter((e) => e.source === sourceParam);
    }
    if (search) {
      entries = entries.filter(
        (e) =>
          e.message.toLowerCase().includes(search) ||
          (e.endpoint && e.endpoint.toLowerCase().includes(search)) ||
          (e.details && e.details.toLowerCase().includes(search)) ||
          e.source.toLowerCase().includes(search)
      );
    }

    res.json({
      entries,
      total: allEntries.length,
      errorCount,
      warnCount,
    });
  });

  app.delete('/api/logs', (_req, res) => {
    clearErrorLog();
    res.json({ ok: true });
  });

  app.get('/api/logs/export', (req, res) => {
    const settings = loadSettings();
    const errorLogs = loadErrorLog();
    const failedDeletions = loadAuditLog().filter((e) => e.status === 'error');
    const health = loadHealthCheckState();
    const dateStamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const isInline = req.query.inline === '1' || req.query.inline === 'true';

    let safePlexUrl = '';
    if (settings.plexUrl) {
      try {
        const parsed = new URL(settings.plexUrl);
        safePlexUrl = parsed.origin;
      } catch {
        safePlexUrl = sanitizeWithActiveToken(settings.plexUrl) || '';
      }
    }

    const playbackIssues = (health?.issues || []).slice(0, 200);
    const bundle = {
      generatedAt: new Date().toISOString(),
      appVersion: '1.0.0',
      nodeVersion: process.version,
      platform: process.platform,
      settings: {
        configured: settings.demoMode || Boolean(settings.plexUrl && settings.plexToken),
        demoMode: settings.demoMode,
        dryRun: settings.dryRun,
        plexUrl: safePlexUrl,
        serverName: settings.serverName,
        serverVersion: settings.serverVersion,
        enabledLibraryKeys: settings.enabledLibraryKeys,
      },
      errorLogs,
      failedDeletions,
      playbackCheck: health
        ? {
            running: health.running,
            scope: health.scope,
            total: health.total,
            scanned: health.scanned,
            healthy: health.healthy,
            unplayableCount: health.unplayableCount,
            warningCount: health.warningCount,
            lastError: health.lastError,
            issues: playbackIssues,
          }
        : null,
    };

    if (req.query.format === 'json') {
      const safeJson = sanitizeWithActiveToken(JSON.stringify(bundle, null, 2)) || '{}';
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      if (!isInline) {
        res.setHeader(
          'Content-Disposition',
          `attachment; filename="plexsweep-error-report-${dateStamp}.json"`
        );
      }
      res.send(safeJson);
      return;
    }

    const lines: string[] = [
      '=== PLEXSWEEP ERROR REPORT ===',
      `Generated: ${bundle.generatedAt}`,
      `App Version: ${bundle.appVersion}`,
      `Node: ${bundle.nodeVersion} (${bundle.platform})`,
      `Mode: ${bundle.settings.demoMode ? 'Demo' : bundle.settings.configured ? 'Live Plex' : 'Unconfigured'}${bundle.settings.dryRun ? ' [DRY RUN]' : ''}`,
      `Plex Origin: ${bundle.settings.plexUrl || '(none)'}`,
      `Server: ${bundle.settings.serverName || '(unknown)'} ${bundle.settings.serverVersion || ''}`.trim(),
      '',
      `=== ERROR LOGS (${errorLogs.length}) ===`,
    ];

    if (errorLogs.length === 0) {
      lines.push('(none)');
    } else {
      for (const e of errorLogs) {
        lines.push(
          `[${e.timestamp}] [${e.level.toUpperCase()}] [${e.source.toUpperCase()}]${
            e.statusCode ? ` (HTTP ${e.statusCode})` : ''
          } ${e.message}`
        );
        if (e.endpoint) lines.push(`  Endpoint: ${e.endpoint}`);
        if (e.details) lines.push(`  Details: ${e.details}`);
      }
    }

    lines.push('', `=== FAILED DELETIONS (${failedDeletions.length}) ===`);
    if (failedDeletions.length === 0) {
      lines.push('(none)');
    } else {
      for (const d of failedDeletions) {
        lines.push(`[${d.timestamp}] [${d.mediaType.toUpperCase()}] ${d.title} — ${d.error || 'Unknown error'}`);
        if (d.filePath) lines.push(`  File: ${d.filePath}`);
      }
    }

    lines.push('', `=== PLAYBACK ISSUES (${playbackIssues.length}) ===`);
    if (playbackIssues.length === 0) {
      lines.push('(none)');
    } else {
      for (const p of playbackIssues) {
        lines.push(`[${p.severity.toUpperCase()}] [${p.code}] ${p.title} — ${p.reason}`);
        if (p.filePath) lines.push(`  File: ${p.filePath}`);
      }
    }

    const safeText = sanitizeWithActiveToken(lines.join('\n')) || '';
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    if (!isInline) {
      res.setHeader(
        'Content-Disposition',
        `attachment; filename="plexsweep-error-report-${dateStamp}.txt"`
      );
    }
    res.send(safeText);
  });

  app.get('/api/health-check', async (_req, res, next) => {
    try {
      const status = await getPlaybackCheckStatus();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/health-check/start', async (req, res, next) => {
    try {
      const body = req.body || {};
      const scope =
        body.scope === 'movie' || body.scope === 'episode' ? body.scope : 'all';
      const libraryKey = typeof body.libraryKey === 'string' ? body.libraryKey : 'all';
      const includeDecision = Boolean(body.includeDecision);
      const status = await startPlaybackCheck({ scope, libraryKey, includeDecision });
      res.status(202).json(status);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/health-check/cancel', (_req, res) => {
    res.json(cancelPlaybackCheck());
  });

  app.post('/api/health-check/item', async (req, res, next) => {
    try {
      const ratingKey = typeof req.body?.ratingKey === 'string' ? req.body.ratingKey.trim() : '';
      if (!ratingKey) {
        res.status(400).json({ error: 'ratingKey is required.' });
        return;
      }
      const mediaId =
        typeof req.body?.mediaId === 'string' && req.body.mediaId.trim()
          ? req.body.mediaId.trim()
          : undefined;
      const result = await checkSingleItemPlayback(ratingKey, mediaId);
      res.json(result);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/health-check/dismiss', async (req, res, next) => {
    try {
      const ratingKey = typeof req.body?.ratingKey === 'string' ? req.body.ratingKey.trim() : '';
      if (!ratingKey) {
        res.status(400).json({ error: 'ratingKey is required.' });
        return;
      }
      const mediaId =
        typeof req.body?.mediaId === 'string' && req.body.mediaId.trim()
          ? req.body.mediaId.trim()
          : undefined;
      const kind =
        req.body?.kind === 'item' || req.body?.kind === 'media' ? req.body.kind : undefined;
      const status = await dismissPlaybackIssue({ kind, ratingKey, mediaId });
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  app.delete('/api/health-check/dismiss', async (_req, res, next) => {
    try {
      const status = await restoreDismissedPlaybackIssues();
      res.json(status);
    } catch (err) {
      next(err);
    }
  });

  app.post('/api/demo/reset', (_req, res) => {
    resetDemoStore();
    invalidateCache();
    res.json({ ok: true });
  });

  app.get('/api/plex/stream', async (req, res) => {
    const ratingKey = typeof req.query.ratingKey === 'string' ? req.query.ratingKey.trim() : '';
    const mediaId =
      typeof req.query.mediaId === 'string' && req.query.mediaId.trim()
        ? req.query.mediaId.trim()
        : undefined;
    const mode = req.query.mode === 'transcode' ? 'transcode' : 'direct';

    if (!ratingKey || !/^[A-Za-z0-9_-]+$/.test(ratingKey)) {
      res.status(400).json({ error: 'Invalid or missing ratingKey.' });
      return;
    }

    const settings = loadSettings();
    if (settings.demoMode) {
      res.status(400).json({
        error: 'Live video streaming is unavailable in Demo Mode — connect a Plex server to play videos.',
      });
      return;
    }
    if (!settings.plexUrl || !settings.plexToken) {
      res.status(404).json({ error: 'Plex server not configured.' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const snap = await getSnapshot();
      let mediaList = snap.movies.find((m) => m.ratingKey === ratingKey)?.media;
      if (!mediaList) {
        for (const eps of snap.episodesByShowKey.values()) {
          const ep = eps.find((e) => e.ratingKey === ratingKey);
          if (ep) {
            mediaList = ep.media;
            break;
          }
        }
      }
      if (!mediaList || mediaList.length === 0) {
        res.status(404).json({ error: 'Video not found in library snapshot.' });
        return;
      }

      const matchedIdx = mediaId
        ? Math.max(0, mediaList.findIndex((m) => m.id === mediaId))
        : 0;
      const version = mediaList[matchedIdx] || mediaList[0];
      const partKey = version.parts[0]?.key;

      const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
      let upstream: globalThis.Response;
      if (mode === 'transcode') {
        upstream = await client.openTranscodeStream(ratingKey, matchedIdx, controller.signal);
      } else {
        if (!partKey) {
          res.status(404).json({ error: 'No Plex stream part key found for direct play.' });
          return;
        }
        const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
        upstream = await client.openDirectStream(partKey, range, controller.signal);
      }

      if (!upstream.ok || !upstream.body) {
        const bodyText = await upstream.text().catch(() => '');
        const cleanMsg = bodyText.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
        const msg = `Plex stream failed (HTTP ${upstream.status})${cleanMsg ? `: ${cleanMsg}` : ''}`;
        recordErrorLog({
          level: 'error',
          source: 'plex',
          message: msg,
          statusCode: upstream.status,
          endpoint: `GET /api/plex/stream (${mode})`,
          details: `ratingKey=${ratingKey}${mediaId ? `, mediaId=${mediaId}` : ''}`,
        });
        res.status(upstream.status >= 400 ? upstream.status : 502).json({ error: msg });
        return;
      }

      res.status(upstream.status);
      const fallbackType = mode === 'transcode' ? 'video/mp4' : 'application/octet-stream';
      res.setHeader('Content-Type', upstream.headers.get('content-type') || fallbackType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      for (const h of ['content-length', 'content-range', 'accept-ranges']) {
        const val = upstream.headers.get(h);
        if (val) res.setHeader(h, val);
      }

      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', (err) => {
        if ((err as { name?: string }).name !== 'AbortError') {
          res.destroy(err);
        }
      });
      nodeStream.pipe(res);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') {
        return;
      }
      const msg = err instanceof Error ? err.message : 'Failed to stream video from Plex.';
      recordErrorLog({
        level: 'error',
        source: 'plex',
        message: msg,
        statusCode: 502,
        endpoint: `GET /api/plex/stream (${mode})`,
        details: `ratingKey=${ratingKey}${mediaId ? `, mediaId=${mediaId}` : ''}`,
      });
      if (!res.headersSent) {
        res.status(502).json({ error: msg });
      }
    }
  });

  app.get('/api/plex/hls/start.m3u8', async (req, res) => {
    const ratingKey = typeof req.query.ratingKey === 'string' ? req.query.ratingKey.trim() : '';
    const mediaId =
      typeof req.query.mediaId === 'string' && req.query.mediaId.trim()
        ? req.query.mediaId.trim()
        : undefined;
    const rawSession = typeof req.query.session === 'string' ? req.query.session.trim() : '';
    const sessionId = /^[A-Za-z0-9_-]{4,80}$/.test(rawSession)
      ? rawSession
      : `plexsweep-${ratingKey}-${Date.now()}`;

    if (!ratingKey || !/^[A-Za-z0-9_-]+$/.test(ratingKey)) {
      res.status(400).json({ error: 'Invalid or missing ratingKey.' });
      return;
    }

    const settings = loadSettings();
    if (settings.demoMode) {
      res.status(400).json({ error: 'HLS streaming is unavailable in Demo Mode.' });
      return;
    }
    if (!settings.plexUrl || !settings.plexToken) {
      res.status(404).json({ error: 'Plex server not configured.' });
      return;
    }

    try {
      const snap = await getSnapshot();
      const mediaList = findMediaListForKey(snap, ratingKey);
      if (!mediaList || mediaList.length === 0) {
        res.status(404).json({ error: 'Video not found in library snapshot.' });
        return;
      }
      const mediaIndex = mediaId
        ? Math.max(0, mediaList.findIndex((m) => m.id === mediaId))
        : 0;

      const allowHevc = req.query.hevc === '1' || req.query.hevc === 'true';
      const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
      const started = await client.startHlsTranscode(ratingKey, mediaIndex, sessionId, allowHevc);
      if (!started.ok) {
        const cleanMsg = started.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 140);
        const msg = `Plex HLS transcode failed (HTTP ${started.status})${cleanMsg ? `: ${cleanMsg}` : ''}`;
        recordErrorLog({
          level: 'error',
          source: 'plex',
          message: msg,
          statusCode: started.status,
          endpoint: 'GET /api/plex/hls/start.m3u8',
          details: `ratingKey=${ratingKey}${mediaId ? `, mediaId=${mediaId}` : ''}`,
        });
        res.status(started.status >= 400 ? started.status : 502).json({ error: msg });
        return;
      }

      const rewritten = rewriteM3u8Manifest(started.text, '/video/:/transcode/universal/');
      res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      res.send(rewritten);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to start Plex HLS transcode.';
      recordErrorLog({
        level: 'error',
        source: 'plex',
        message: msg,
        statusCode: 502,
        endpoint: 'GET /api/plex/hls/start.m3u8',
        details: `ratingKey=${ratingKey}`,
      });
      res.status(502).json({ error: msg });
    }
  });

  app.get('/api/plex/hls/proxy', async (req, res) => {
    const rawPath = typeof req.query.path === 'string' ? req.query.path.trim() : '';
    if (!isValidPlexTranscodePath(rawPath)) {
      res.status(400).json({ error: 'Invalid transcode resource path.' });
      return;
    }

    const settings = loadSettings();
    if (!settings.plexUrl || !settings.plexToken) {
      res.status(404).json({ error: 'Plex server not configured.' });
      return;
    }

    const controller = new AbortController();
    req.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    try {
      const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
      const upstream = await client.proxyTranscodeResource(rawPath, controller.signal);
      if (!upstream.ok || !upstream.body) {
        if (upstream.status >= 500) {
          recordErrorLog({
            level: 'error',
            source: 'plex',
            message: `Plex HLS segment failed (HTTP ${upstream.status})`,
            statusCode: upstream.status,
            endpoint: 'GET /api/plex/hls/proxy',
            details: rawPath,
          });
        }
        res.status(upstream.status >= 400 ? upstream.status : 502).end();
        return;
      }

      const contentType = upstream.headers.get('content-type') || '';
      const pathWithoutQuery = rawPath.split('?')[0];
      if (contentType.toLowerCase().includes('mpegurl') || pathWithoutQuery.endsWith('.m3u8')) {
        const text = await upstream.text();
        const baseDir = pathWithoutQuery.slice(0, pathWithoutQuery.lastIndexOf('/') + 1);
        const rewritten = rewriteM3u8Manifest(text, baseDir);
        res.setHeader('Content-Type', 'application/vnd.apple.mpegurl; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Accel-Buffering', 'no');
        res.send(rewritten);
        return;
      }

      const lowerPath = pathWithoutQuery.toLowerCase();
      const defaultMime =
        lowerPath.endsWith('.m4s') || lowerPath.endsWith('.mp4') ? 'video/mp4' : 'video/mp2t';
      res.status(upstream.status);
      res.setHeader('Content-Type', contentType || defaultMime);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Accel-Buffering', 'no');
      const len = upstream.headers.get('content-length');
      if (len) res.setHeader('Content-Length', len);

      const nodeStream = Readable.fromWeb(upstream.body as unknown as NodeWebReadableStream);
      nodeStream.on('error', (err) => {
        if ((err as { name?: string }).name !== 'AbortError') {
          res.destroy(err);
        }
      });
      nodeStream.pipe(res);
    } catch (err) {
      if ((err as { name?: string }).name === 'AbortError') return;
      if (!res.headersSent) {
        res.status(502).json({
          error: err instanceof Error ? err.message : 'Failed to proxy HLS segment.',
        });
      }
    }
  });

  app.post('/api/plex/hls/stop', async (req, res) => {
    const rawSession =
      typeof req.body?.session === 'string'
        ? req.body.session.trim()
        : typeof req.query.session === 'string'
          ? req.query.session.trim()
          : '';
    const settings = loadSettings();
    if (!settings.demoMode && settings.plexUrl && settings.plexToken && rawSession) {
      const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
      await client.stopHlsTranscode(rawSession);
    }
    res.json({ ok: true });
  });

  app.get('/api/plex/image', async (req, res) => {
    try {
      const demoId = typeof req.query.demo === 'string' ? req.query.demo : '';
      if (demoId) {
        const kind = req.query.kind === 'art' ? 'art' : 'poster';
        const title = typeof req.query.title === 'string' ? req.query.title : 'PlexSweep';
        const year = typeof req.query.year === 'string' ? req.query.year : '';
        const svg = generateDemoArtworkSvg(demoId, kind, title, year);
        res.setHeader('Content-Type', 'image/svg+xml');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        res.send(svg);
        return;
      }

      const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
      if (!isValidPlexImagePath(rawPath)) {
        res.status(400).json({ error: 'Invalid image path.' });
        return;
      }

      const settings = loadSettings();
      if (!settings.plexUrl || !settings.plexToken) {
        res.status(404).json({ error: 'Plex server not configured.' });
        return;
      }

      const width = req.query.width ? Number(req.query.width) : 400;
      const height = req.query.height ? Number(req.query.height) : 600;
      const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
      const image = await client.fetchImage(rawPath, width, height);
      res.setHeader('Content-Type', image.contentType);
      res.setHeader('Cache-Control', 'private, max-age=3600');
      res.send(image.buffer);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to load artwork.';
      if (!/\((400|404)\)/.test(msg)) {
        recordErrorLog({
          level: 'warn',
          source: 'image',
          message: msg,
          statusCode: 502,
          endpoint: 'GET /api/plex/image',
          details: typeof req.query.path === 'string' ? req.query.path : undefined,
        });
      }
      res.status(502).json({ error: msg });
    }
  });

  // Error handler for /api routes
  app.use('/api', (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof PlexRequestError) {
      console.error(`[api] Error (${err.phase}): ${err.message}\n${err.diagnostics}`);
    } else {
      console.error('[api] Error:', err);
    }
    const msg = err instanceof Error ? err.message : 'Internal server error.';
    const causeCode =
      err && typeof err === 'object'
        ? (err as { cause?: { code?: string } }).cause?.code
        : undefined;
    const stackSnippet =
      err instanceof Error && err.stack
        ? err.stack.split('\n').slice(1, 4).join('\n')
        : '';
    const details = [
      err instanceof PlexRequestError ? err.diagnostics : '',
      causeCode ? `Cause: ${causeCode}` : '',
      stackSnippet,
    ]
      .filter(Boolean)
      .join('\n');
    const source =
      req.path.startsWith('/library') ||
      req.path.startsWith('/dashboard') ||
      req.path.startsWith('/duplicates')
        ? 'scan'
        : req.path.startsWith('/delete')
          ? 'delete'
          : 'api';
    recordErrorLog({
      level: 'error',
      source,
      message: msg,
      statusCode: 500,
      endpoint: `${req.method} /api${req.path}`,
      details: details || undefined,
    });
    res.status(500).json({ error: msg });
  });

  // Serve compiled SPA in production
  const clientDistDir = path.resolve(process.cwd(), 'dist/client');
  const indexHtmlPath = path.join(clientDistDir, 'index.html');
  if (fs.existsSync(indexHtmlPath)) {
    app.use(express.static(clientDistDir));
    app.get('*', (req, res) => {
      if (req.path.startsWith('/api/')) {
        res.status(404).json({ error: 'API route not found.' });
        return;
      }
      res.sendFile(indexHtmlPath);
    });
  }

  return app;
}
