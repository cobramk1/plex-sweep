import fs from 'fs';
import path from 'path';
import express, { type Request, type Response, type NextFunction } from 'express';
import type { AppSettingsUpdate, DeleteTarget } from '../shared/types';
import {
  clearAuditLog,
  clearErrorLog,
  getPublicSettings,
  loadAuditLog,
  loadErrorLog,
  loadSettings,
  normalizePlexUrl,
  recordErrorLog,
  updateSettings,
} from './config';
import { generateDemoArtworkSvg, resetDemoStore } from './demoData';
import {
  checkOAuthPin,
  createOAuthPin,
  isValidPlexImagePath,
  PlexClient,
} from './plexClient';
import {
  cancelPlaybackCheck,
  checkSingleItemPlayback,
  executeBulkDelete,
  getDashboardStats,
  getItemDetail,
  getPlaybackCheckStatus,
  getSnapshot,
  invalidateCache,
  queryDuplicates,
  queryLibraryItems,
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
          details: `Server URL: ${plexUrl}`,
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

  app.post('/api/demo/reset', (_req, res) => {
    resetDemoStore();
    invalidateCache();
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
      recordErrorLog({
        level: 'warn',
        source: 'image',
        message: msg,
        statusCode: 502,
        endpoint: 'GET /api/plex/image',
        details: typeof req.query.path === 'string' ? req.query.path : undefined,
      });
      res.status(502).json({ error: msg });
    }
  });

  // Error handler for /api routes
  app.use('/api', (err: unknown, req: Request, res: Response, _next: NextFunction) => {
    console.error('[api] Error:', err);
    const msg = err instanceof Error ? err.message : 'Internal server error.';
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
