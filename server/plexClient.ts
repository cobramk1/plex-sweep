import http from 'http';
import https from 'https';
import net from 'net';
import zlib from 'zlib';
import type {
  EpisodeItem,
  LibrarySection,
  MediaItem,
  MediaPart,
  MediaVersion,
  PlexServerResource,
  PlexTestResult,
  SeasonGroup,
} from '../shared/types';
import { computeQualityScore, formatResolutionLabel, resolutionRank } from './duplicateEngine';

const PLEX_PRODUCT = 'PlexSweep';
const PLEX_VERSION = '1.0.0';
const DEFAULT_TIMEOUT_MS = Number(process.env.PLEX_TIMEOUT_MS) || 30_000;
const SCAN_TIMEOUT_MS = Math.max(DEFAULT_TIMEOUT_MS, 120_000);
const TEST_TIMEOUT_MS = 15_000;
const METADATA_PAGE_SIZE = 200;

function isTimeoutError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string };
  const msg = (e.message || '').toLowerCase();
  return (
    e.name === 'TimeoutError' ||
    e.name === 'AbortError' ||
    msg.includes('timeout') ||
    msg.includes('aborted')
  );
}

function stripHtml(raw: string): string {
  return raw
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function getErrorCode(err: unknown): string {
  if (!err || typeof err !== 'object') return '';
  const e = err as { code?: string; cause?: { code?: string } };
  return String(e.cause?.code || e.code || '').trim();
}

function isTransientSocketError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; message?: string; code?: string; cause?: { code?: string; message?: string } };
  const code = getErrorCode(err).toUpperCase();
  const msg = `${e.message || ''} ${e.cause?.message || ''}`.toLowerCase();
  return (
    code === 'UND_ERR_SOCKET' ||
    code === 'ECONNRESET' ||
    code === 'EPIPE' ||
    code === 'ERR_SOCKET_CLOSED' ||
    msg.includes('other side closed') ||
    msg.includes('und_err_socket') ||
    msg.includes('socket hang up')
  );
}

export type PlexRequestPhase =
  | 'dns_lookup'
  | 'tcp_connect'
  | 'tls_handshake'
  | 'waiting_headers'
  | 'reading_body'
  | 'parsing_json'
  | 'http_error';

export class PlexRequestError extends Error {
  readonly phase: PlexRequestPhase;
  readonly elapsedMs: number;
  readonly statusCode?: number;
  readonly errorCode?: string;
  readonly diagnostics: string;
  readonly retryable: boolean;

  constructor(
    message: string,
    info: {
      phase: PlexRequestPhase;
      elapsedMs: number;
      statusCode?: number;
      errorCode?: string;
      diagnostics: string;
      retryable?: boolean;
    }
  ) {
    super(message);
    this.name = 'PlexRequestError';
    this.phase = info.phase;
    this.elapsedMs = info.elapsedMs;
    this.statusCode = info.statusCode;
    this.errorCode = info.errorCode;
    this.diagnostics = info.diagnostics;
    this.retryable = Boolean(info.retryable);
  }
}

function stripIncludeGuidsParam(endpoint: string): string {
  const qIdx = endpoint.indexOf('?');
  if (qIdx === -1) return endpoint;
  const pathPart = endpoint.slice(0, qIdx);
  const params = new URLSearchParams(endpoint.slice(qIdx + 1));
  params.delete('includeGuids');
  const qs = params.toString();
  return qs ? `${pathPart}?${qs}` : pathPart;
}

function requestHttpJsonOnce<T>(
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
  attempt: number,
  maxAttempts: number,
  redirectDepth = 0
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch (err) {
      reject(
        new PlexRequestError(`Invalid Plex URL: ${url}`, {
          phase: 'http_error',
          elapsedMs: 0,
          diagnostics: `URL: ${url}\nPhase: http_error\nCause: ${err instanceof Error ? err.message : String(err)}`,
        })
      );
      return;
    }

    const isHttps = parsed.protocol === 'https:';
    const transport = isHttps ? https : http;
    const isIpLiteral = net.isIP(parsed.hostname) !== 0;

    const startMs = Date.now();
    let phase: PlexRequestPhase = isIpLiteral ? 'tcp_connect' : 'dns_lookup';
    let lookupMs: number | undefined;
    let resolvedAddress: string | undefined = isIpLiteral ? parsed.hostname : undefined;
    let dnsError: string | undefined;
    let connectMs: number | undefined;
    let tlsMs: number | undefined;
    let statusCode: number | undefined;
    let ttfbMs: number | undefined;
    let contentLength: string | undefined;
    let bytesReceived = 0;

    let settled = false;
    let hardTimer: NodeJS.Timeout | undefined;
    let req: http.ClientRequest | undefined;

    const buildDiagnostics = (causeLabel: string, currentPhase: PlexRequestPhase, elapsedMs: number) => {
      const lines = [
        `URL: ${url}`,
        `Phase: ${currentPhase}`,
        `Elapsed: ${elapsedMs}ms / limit ${timeoutMs}ms (attempt ${attempt}/${maxAttempts})`,
        `DNS: ${
          dnsError
            ? `error (${dnsError})`
            : resolvedAddress
              ? `${resolvedAddress}${lookupMs !== undefined ? ` in ${lookupMs}ms` : ''}`
              : 'pending'
        }`,
        `TCP: ${connectMs !== undefined ? `connected in ${connectMs}ms` : 'not connected'}`,
      ];
      if (isHttps) {
        lines.push(`TLS: ${tlsMs !== undefined ? `completed in ${tlsMs}ms` : 'not completed'}`);
      }
      if (statusCode !== undefined) {
        lines.push(
          `HTTP: ${statusCode}${ttfbMs !== undefined ? ` (TTFB ${ttfbMs}ms)` : ''} | Content-Length: ${contentLength ?? 'unknown'}`
        );
      } else {
        lines.push('HTTP: no response headers received');
      }
      lines.push(`Body: ${bytesReceived} bytes received`);
      lines.push(`Cause: ${causeLabel}`);
      return lines.join('\n');
    };

    const fail = (
      message: string,
      opts: {
        phase: PlexRequestPhase;
        elapsedMs: number;
        statusCode?: number;
        errorCode?: string;
        causeLabel: string;
        retryable?: boolean;
      }
    ) => {
      if (settled) return;
      settled = true;
      if (hardTimer) clearTimeout(hardTimer);
      reject(
        new PlexRequestError(message, {
          phase: opts.phase,
          elapsedMs: opts.elapsedMs,
          statusCode: opts.statusCode,
          errorCode: opts.errorCode,
          diagnostics: buildDiagnostics(opts.causeLabel, opts.phase, opts.elapsedMs),
          retryable: opts.retryable,
        })
      );
    };

    const succeed = (data: T) => {
      if (settled) return;
      settled = true;
      if (hardTimer) clearTimeout(hardTimer);
      resolve(data);
    };

    const formatTransportFailure = (err: unknown, capturedPhase: PlexRequestPhase) => {
      const elapsedMs = Date.now() - startMs;
      const errObj = (err && typeof err === 'object' ? err : {}) as {
        name?: string;
        code?: string;
        message?: string;
        cause?: { code?: string; message?: string };
      };
      const errorCode = getErrorCode(err) || undefined;
      const causeLabel = [
        errObj.name || 'Error',
        errorCode ? `[${errorCode}]` : '',
        errObj.message || String(err),
      ]
        .filter(Boolean)
        .join(' ');

      if (isTimeoutError(err)) {
        const sec = Math.max(1, Math.round(timeoutMs / 1000));
        const connParts: string[] = [];
        if (lookupMs !== undefined) connParts.push(`DNS ${lookupMs}ms`);
        if (connectMs !== undefined) connParts.push(`TCP ${connectMs}ms`);
        if (tlsMs !== undefined) connParts.push(`TLS ${tlsMs}ms`);
        const connSummary = connParts.length > 0 ? connParts.join(', ') : `${elapsedMs}ms`;

        let msg: string;
        if (capturedPhase === 'dns_lookup') {
          msg = `Request to Plex timed out after ${sec}s during DNS lookup for ${parsed.hostname} (${url}). Check Docker container DNS or use your server's LAN IP instead of *.plex.direct, or increase PLEX_TIMEOUT_MS.`;
        } else if (capturedPhase === 'tcp_connect') {
          msg = `Request to Plex timed out after ${sec}s during TCP connect to ${parsed.host} (${url}). Verify Plex is reachable from the container (use your server's LAN IP instead of localhost) or increase PLEX_TIMEOUT_MS.`;
        } else if (capturedPhase === 'tls_handshake') {
          msg = `Request to Plex timed out after ${sec}s during TLS handshake with ${parsed.host} (${url}). Try http://<LAN-IP>:32400 (LAN IP) or verify Plex secure connections, or increase PLEX_TIMEOUT_MS.`;
        } else if (capturedPhase === 'reading_body') {
          msg = `Request to Plex timed out after ${sec}s while reading response body (${url}) — received ${bytesReceived} of ${contentLength ?? 'unknown'} bytes after HTTP ${statusCode ?? '?'} in ${ttfbMs ?? elapsedMs}ms.`;
        } else {
          msg = `Request to Plex timed out after ${sec}s while waiting for Plex to respond (${url}). Connected in ${connSummary}, so Plex's server/database is slow or busy handling this query (try your LAN IP http://<ip>:32400, check Plex CPU/disk, or increase PLEX_TIMEOUT_MS).`;
        }

        fail(msg, { phase: capturedPhase, elapsedMs, statusCode, errorCode: errorCode || 'TIMEOUT', causeLabel, retryable: false });
        return;
      }

      if ((errorCode || '').toUpperCase() === 'ERR_TLS_CERT_ALTNAME_INVALID') {
        fail(
          `TLS certificate mismatch (${errorCode}) for ${url}. Plex's SSL certificate is issued for *.plex.direct, not raw IP addresses. Use http:// instead (e.g. http://192.168.1.12:32400) or pick your https://*.plex.direct:32400 URL via "Sign in with Plex".`,
          { phase: capturedPhase, elapsedMs, statusCode, errorCode, causeLabel, retryable: false }
        );
        return;
      }

      if (isTransientSocketError(err)) {
        const code = errorCode || 'UND_ERR_SOCKET';
        fail(
          `Plex closed the connection unexpectedly (${code}) for ${url}. If this happens on every request, check Plex → Settings → Network → Secure connections (try https:// if set to Required) or reduce concurrent server load.`,
          { phase: capturedPhase, elapsedMs, statusCode, errorCode: code, causeLabel, retryable: true }
        );
        return;
      }

      const detail = errorCode || errObj.cause?.message || errObj.message;
      fail(detail ? `Could not reach Plex (${url}): ${detail}` : `Could not reach Plex (${url}).`, {
        phase: capturedPhase,
        elapsedMs,
        statusCode,
        errorCode,
        causeLabel,
        retryable: false,
      });
    };

    req = transport.request(
      parsed,
      {
        method: 'GET',
        agent: false,
        headers,
      },
      (res) => {
        statusCode = res.statusCode ?? 0;
        ttfbMs = Date.now() - startMs;
        const rawLen = res.headers['content-length'];
        contentLength = Array.isArray(rawLen) ? rawLen[0] : rawLen;

        // Follow redirects (up to 3 hops)
        if (
          (statusCode === 301 || statusCode === 302 || statusCode === 307 || statusCode === 308) &&
          res.headers.location &&
          redirectDepth < 3
        ) {
          const nextUrl = new URL(res.headers.location, parsed).toString();
          res.resume();
          if (hardTimer) clearTimeout(hardTimer);
          settled = true;
          requestHttpJsonOnce<T>(nextUrl, headers, timeoutMs, attempt, maxAttempts, redirectDepth + 1)
            .then(resolve, reject);
          return;
        }

        phase = 'reading_body';
        const chunks: Buffer[] = [];
        let ended = false;

        res.on('data', (chunk: Buffer) => {
          const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          bytesReceived += buf.length;
          chunks.push(buf);
        });

        res.on('end', () => {
          ended = true;
          if (settled) return;
          const elapsedMs = Date.now() - startMs;

          let bodyBuf = Buffer.concat(chunks);
          const encoding = String(res.headers['content-encoding'] || '').toLowerCase();
          try {
            if (encoding === 'gzip' && bodyBuf.length > 0) {
              bodyBuf = zlib.gunzipSync(bodyBuf);
            } else if (encoding === 'deflate' && bodyBuf.length > 0) {
              bodyBuf = zlib.inflateSync(bodyBuf);
            }
          } catch (zErr) {
            fail(`Failed to decompress Plex response (${encoding}) for ${url}.`, {
              phase: 'reading_body',
              elapsedMs,
              statusCode,
              causeLabel: zErr instanceof Error ? zErr.message : String(zErr),
              retryable: false,
            });
            return;
          }

          const bodyText = bodyBuf.toString('utf8');

          if (statusCode === 401) {
            fail('Unauthorized (401): Invalid or expired Plex token.', {
              phase: 'http_error',
              elapsedMs,
              statusCode: 401,
              causeLabel: 'HTTP 401 Unauthorized',
              retryable: false,
            });
            return;
          }

          if (!statusCode || statusCode < 200 || statusCode >= 300) {
            const snippet = stripHtml(bodyText).slice(0, 160);
            fail(
              `Plex request failed (${statusCode})${snippet ? `: ${snippet}` : ''} for ${parsed.pathname}${parsed.search}`,
              {
                phase: 'http_error',
                elapsedMs,
                statusCode,
                causeLabel: `HTTP ${statusCode}${snippet ? ` — ${snippet}` : ''}`,
                retryable: statusCode === 503,
              }
            );
            return;
          }

          phase = 'parsing_json';
          try {
            const data = JSON.parse(bodyText) as T;
            succeed(data);
          } catch (parseErr) {
            const preview = stripHtml(bodyText).slice(0, 160);
            fail(`Plex returned invalid JSON for ${url}.`, {
              phase: 'parsing_json',
              elapsedMs,
              statusCode,
              causeLabel: `${parseErr instanceof Error ? parseErr.message : String(parseErr)}${preview ? ` | Body preview: ${preview}` : ''}`,
              retryable: false,
            });
          }
        });

        res.on('close', () => {
          if (ended || settled) return;
          formatTransportFailure(new Error('other side closed'), phase);
        });

        res.on('error', (err) => {
          if (settled) return;
          formatTransportFailure(err, phase);
        });
      }
    );

    req.on('socket', (socket) => {
      socket.on('lookup', (err, address, family) => {
        lookupMs = Date.now() - startMs;
        if (err) {
          dnsError = `${err.name}: ${err.message}`;
          return;
        }
        if (address) {
          resolvedAddress = `${address}${family ? ` (IPv${family})` : ''}`;
        }
        if (phase === 'dns_lookup') {
          phase = 'tcp_connect';
        }
      });

      socket.on('connect', () => {
        connectMs = Date.now() - startMs;
        phase = isHttps ? 'tls_handshake' : 'waiting_headers';
      });

      if (isHttps) {
        socket.on('secureConnect', () => {
          tlsMs = Date.now() - startMs;
          phase = 'waiting_headers';
        });
      }
    });

    hardTimer = setTimeout(() => {
      const capturedPhase = phase;
      const timeoutErr = Object.assign(new Error(`Timeout after ${timeoutMs}ms`), {
        name: 'TimeoutError',
      });
      formatTransportFailure(timeoutErr, capturedPhase);
      req?.destroy();
    }, timeoutMs);

    req.on('error', (err) => {
      if (settled) return;
      formatTransportFailure(err, phase);
    });

    req.end();
  });
}

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number,
  maxRetries = 2
): Promise<Response> {
  const socketBackoffMs = [250, 650, 1200];
  const busyBackoffMs = [1000, 2500, 5000];
  let lastErr: unknown;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 503 && attempt < maxRetries) {
        await res.body?.cancel().catch(() => {});
        const wait = busyBackoffMs[attempt] ?? 5000;
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      return res;
    } catch (err) {
      lastErr = err;
      if (attempt < maxRetries && isTransientSocketError(err)) {
        const wait = socketBackoffMs[attempt] ?? 1000;
        await new Promise((r) => setTimeout(r, wait));
        continue;
      }
      throw err;
    }
  }

  throw lastErr;
}

function formatFetchError(err: unknown, url: string, timeoutMs: number): Error {
  if (isTimeoutError(err)) {
    return new Error(
      `Request to Plex timed out after ${Math.round(timeoutMs / 1000)}s (${url}). Verify Plex is reachable from the container (use your server's LAN IP instead of localhost) or increase PLEX_TIMEOUT_MS.`
    );
  }
  if (getErrorCode(err).toUpperCase() === 'ERR_TLS_CERT_ALTNAME_INVALID') {
    const code = getErrorCode(err) || 'ERR_TLS_CERT_ALTNAME_INVALID';
    return new Error(
      `TLS certificate mismatch (${code}) for ${url}. Plex's SSL certificate is issued for *.plex.direct, not raw IP addresses. Use http:// instead (e.g. http://192.168.1.12:32400) or pick your https://*.plex.direct:32400 URL via "Sign in with Plex".`
    );
  }
  if (isTransientSocketError(err)) {
    const code = getErrorCode(err) || 'UND_ERR_SOCKET';
    return new Error(
      `Plex closed the connection unexpectedly (${code}) for ${url}. If this happens on every request, check Plex → Settings → Network → Secure connections (try https:// if set to Required) or reduce concurrent server load.`
    );
  }
  if (err instanceof Error) {
    const cause = (err as Error & { cause?: { code?: string; message?: string } }).cause;
    const detail = cause?.code || cause?.message;
    if (detail) {
      return new Error(`Could not reach Plex (${url}): ${detail}`);
    }
    return err;
  }
  return new Error(`Could not reach Plex (${url}).`);
}

interface PlexMediaContainer<T> {
  MediaContainer?: T;
}

interface RawPart {
  id?: number | string;
  key?: string;
  file?: string;
  size?: number;
  container?: string;
  duration?: number;
  exists?: boolean | number | string;
  accessible?: boolean | number | string;
}

function parseOptionalBool(val: boolean | number | string | undefined): boolean | undefined {
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'boolean') return val;
  if (typeof val === 'number') return val !== 0;
  const norm = String(val).trim().toLowerCase();
  if (norm === '1' || norm === 'true') return true;
  if (norm === '0' || norm === 'false') return false;
  return undefined;
}

interface RawMedia {
  id?: number | string;
  videoResolution?: string;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  bitrate?: number;
  container?: string;
  duration?: number;
  Part?: RawPart[];
}

interface RawMetadata {
  ratingKey: string | number;
  type?: string;
  title?: string;
  originalTitle?: string;
  year?: number;
  thumb?: string;
  art?: string;
  summary?: string;
  rating?: number;
  audienceRating?: number;
  duration?: number;
  addedAt?: number;
  lastViewedAt?: number;
  viewCount?: number;
  viewedLeafCount?: number;
  leafCount?: number;
  childCount?: number;
  Genre?: Array<{ tag?: string }>;
  Guid?: Array<{ id?: string }>;
  guid?: string;
  Media?: RawMedia[];
  // Episode-specific fields
  grandparentRatingKey?: string | number;
  grandparentTitle?: string;
  grandparentThumb?: string;
  parentRatingKey?: string | number;
  parentIndex?: number;
  index?: number;
}

interface RawDirectory {
  key: string | number;
  title: string;
  type: string;
}

function buildHeaders(clientId: string, token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'X-Plex-Product': PLEX_PRODUCT,
    'X-Plex-Version': PLEX_VERSION,
    'X-Plex-Client-Identifier': clientId,
    'X-Plex-Platform': 'Web',
    'X-Plex-Device': 'PlexSweep Docker',
  };
  if (token) {
    headers['X-Plex-Token'] = token;
  }
  return headers;
}

function mapMediaVersions(raw: RawMetadata, section: { key: string; title: string }): MediaVersion[] {
  const ratingKey = String(raw.ratingKey);
  const itemTitle = raw.title || 'Untitled';
  const rawMedia = Array.isArray(raw.Media) ? raw.Media : [];

  return rawMedia.map((m, idx) => {
    const parts: MediaPart[] = (Array.isArray(m.Part) ? m.Part : []).map((p, pIdx) => ({
      id: String(p.id ?? `${idx}-${pIdx}`),
      key: typeof p.key === 'string' ? p.key : undefined,
      file: p.file || '',
      size: Number(p.size || 0),
      container: p.container,
      exists: parseOptionalBool(p.exists),
      accessible: parseOptionalBool(p.accessible),
      duration: p.duration ? Number(p.duration) : undefined,
    }));

    const size = parts.reduce((sum, p) => sum + p.size, 0);
    const filePath = parts[0]?.file || '';
    const versionBase = {
      videoResolution: formatResolutionLabel(m.videoResolution, m.height),
      height: m.height,
      bitrate: m.bitrate ? Number(m.bitrate) : undefined,
      audioChannels: m.audioChannels ? Number(m.audioChannels) : undefined,
      videoCodec: m.videoCodec,
      size,
    };

    const partDurationSum = parts.reduce((sum, p) => sum + (p.duration || 0), 0);

    return {
      id: String(m.id ?? `${ratingKey}-${idx}`),
      ratingKey,
      videoResolution: versionBase.videoResolution,
      width: m.width ? Number(m.width) : undefined,
      height: m.height ? Number(m.height) : undefined,
      videoCodec: m.videoCodec,
      audioCodec: m.audioCodec,
      audioChannels: versionBase.audioChannels,
      bitrate: versionBase.bitrate,
      container: m.container || parts[0]?.container,
      duration: m.duration ? Number(m.duration) : partDurationSum > 0 ? partDurationSum : undefined,
      size,
      filePath,
      parts,
      addedAt: raw.addedAt ? Number(raw.addedAt) : undefined,
      libraryKey: section.key,
      libraryTitle: section.title,
      itemTitle,
      qualityScore: computeQualityScore(versionBase),
    };
  });
}

function highestResolutionOf(media: MediaVersion[]): string {
  if (media.length === 0) return 'Unknown';
  const sorted = [...media].sort(
    (a, b) => resolutionRank(b.videoResolution, b.height) - resolutionRank(a.videoResolution, a.height)
  );
  return sorted[0].videoResolution;
}

function mapRawToMediaItem(raw: RawMetadata, section: { key: string; title: string }, type: 'movie' | 'show'): MediaItem {
  const media = type === 'movie' ? mapMediaVersions(raw, section) : [];
  const totalSize = media.reduce((sum, m) => sum + m.size, 0);

  return {
    ratingKey: String(raw.ratingKey),
    type,
    title: raw.title || 'Untitled',
    originalTitle: raw.originalTitle,
    year: raw.year ? Number(raw.year) : undefined,
    thumb: raw.thumb,
    art: raw.art,
    summary: raw.summary,
    rating: raw.audienceRating ?? raw.rating,
    duration: raw.duration ? Number(raw.duration) : undefined,
    addedAt: raw.addedAt ? Number(raw.addedAt) : undefined,
    lastViewedAt: raw.lastViewedAt ? Number(raw.lastViewedAt) : undefined,
    viewCount: Number(raw.viewCount || 0),
    viewedLeafCount: raw.viewedLeafCount !== undefined ? Number(raw.viewedLeafCount) : undefined,
    leafCount: raw.leafCount !== undefined ? Number(raw.leafCount) : undefined,
    childCount: raw.childCount !== undefined ? Number(raw.childCount) : undefined,
    genres: (Array.isArray(raw.Genre) ? raw.Genre : []).map((g) => g.tag || '').filter(Boolean),
    guids: (() => {
      const list = (Array.isArray(raw.Guid) ? raw.Guid : []).map((g) => g.id || '').filter(Boolean);
      if (list.length === 0 && typeof raw.guid === 'string' && raw.guid.trim()) {
        list.push(raw.guid.trim());
      }
      return list;
    })(),
    libraryKey: section.key,
    libraryTitle: section.title,
    totalSize,
    highestResolution: type === 'movie' ? highestResolutionOf(media) : 'Series',
    mediaCount: media.length,
    hasDuplicates: media.length > 1,
    media,
  };
}

function mapRawToEpisode(raw: RawMetadata, section: { key: string; title: string }): EpisodeItem {
  const media = mapMediaVersions(raw, section);
  const totalSize = media.reduce((sum, m) => sum + m.size, 0);

  return {
    ratingKey: String(raw.ratingKey),
    showRatingKey: String(raw.grandparentRatingKey || ''),
    showTitle: raw.grandparentTitle || 'Unknown Show',
    showThumb: raw.grandparentThumb,
    seasonRatingKey: raw.parentRatingKey ? String(raw.parentRatingKey) : undefined,
    seasonNumber: Number(raw.parentIndex ?? 0),
    episodeNumber: Number(raw.index ?? 0),
    title: raw.title || 'Untitled Episode',
    summary: raw.summary,
    thumb: raw.thumb,
    duration: raw.duration ? Number(raw.duration) : undefined,
    addedAt: raw.addedAt ? Number(raw.addedAt) : undefined,
    viewCount: Number(raw.viewCount || 0),
    libraryKey: section.key,
    libraryTitle: section.title,
    totalSize,
    highestResolution: highestResolutionOf(media),
    hasDuplicates: media.length > 1,
    guids: (() => {
      const list = (Array.isArray(raw.Guid) ? raw.Guid : []).map((g) => g.id || '').filter(Boolean);
      if (list.length === 0 && typeof raw.guid === 'string' && raw.guid.trim()) {
        list.push(raw.guid.trim());
      }
      return list;
    })(),
    media,
  };
}

export function isValidPlexImagePath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/library/') && !trimmed.startsWith('/photo/')) {
    return false;
  }
  if (trimmed.includes('..') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return false;
  }
  if (/^\/?(https?:|file:|data:)/i.test(trimmed)) {
    return false;
  }
  return true;
}

export function isValidPlexPartKey(partKey: string): boolean {
  if (!partKey || typeof partKey !== 'string') return false;
  const trimmed = partKey.trim();
  if (!trimmed.startsWith('/library/parts/')) return false;
  if (trimmed.includes('..') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return false;
  }
  if (/^\/?(https?:|file:|data:)/i.test(trimmed)) return false;
  return true;
}

export function isValidPlexTranscodePath(rawPath: string): boolean {
  if (!rawPath || typeof rawPath !== 'string') return false;
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/video/:/transcode/universal/')) return false;
  if (trimmed.includes('..') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return false;
  }
  if (/^\/?(https?:|file:|data:)/i.test(trimmed)) return false;
  return true;
}

export async function createOAuthPin(clientId: string): Promise<{
  id: number;
  code: string;
  authUrl: string;
}> {
  const url = 'https://plex.tv/api/v2/pins?strong=true';
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: buildHeaders(clientId),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    throw formatFetchError(err, url, DEFAULT_TIMEOUT_MS);
  }

  if (!res.ok) {
    throw new Error(`Plex OAuth PIN request failed (${res.status})`);
  }

  const data = (await res.json()) as { id: number; code: string };
  const params = new URLSearchParams({
    clientID: clientId,
    code: data.code,
    'context[device][product]': PLEX_PRODUCT,
  });

  return {
    id: data.id,
    code: data.code,
    authUrl: `https://app.plex.tv/auth#?${params.toString()}`,
  };
}

export async function checkOAuthPin(
  clientId: string,
  pinId: string | number
): Promise<{
  authenticated: boolean;
  authToken?: string;
  servers: PlexServerResource[];
}> {
  const url = `https://plex.tv/api/v2/pins/${encodeURIComponent(String(pinId))}`;
  let res: Response;
  try {
    res = await fetch(url, {
      headers: buildHeaders(clientId),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
  } catch (err) {
    throw formatFetchError(err, url, DEFAULT_TIMEOUT_MS);
  }

  if (!res.ok) {
    throw new Error(`Failed to check Plex OAuth PIN (${res.status})`);
  }

  const data = (await res.json()) as { authToken?: string | null };
  if (!data.authToken) {
    return { authenticated: false, servers: [] };
  }

  const servers = await fetchPlexResources(clientId, data.authToken);
  const effectiveToken =
    servers.find((s) => s.owned && s.accessToken)?.accessToken ||
    servers.find((s) => s.accessToken)?.accessToken ||
    data.authToken;

  return {
    authenticated: true,
    authToken: effectiveToken,
    servers,
  };
}

export function parsePlexResources(data: unknown): PlexServerResource[] {
  if (!Array.isArray(data)) return [];
  const rawList = data as Array<{
    name?: string;
    provides?: string;
    clientIdentifier?: string;
    productVersion?: string;
    owned?: boolean;
    accessToken?: string;
    connections?: Array<{ uri: string; local: boolean; relay: boolean; protocol: string }>;
  }>;

  return rawList
    .filter((r) => (r.provides || '').includes('server'))
    .map((r) => {
      const accessToken =
        typeof r.accessToken === 'string' && r.accessToken.trim()
          ? r.accessToken.trim()
          : undefined;
      return {
        name: r.name || 'Plex Server',
        clientIdentifier: r.clientIdentifier || '',
        productVersion: r.productVersion || '',
        owned: Boolean(r.owned),
        ...(accessToken ? { accessToken } : {}),
        connections: (r.connections || [])
          .map((c) => ({
            uri: c.uri.replace(/\/+$/, ''),
            local: Boolean(c.local),
            relay: Boolean(c.relay),
            protocol: c.protocol || 'http',
          }))
          .sort((a, b) => {
            const rank = (c: { local: boolean; relay: boolean; protocol: string }) => {
              if (!c.relay && c.local) return c.protocol === 'http' ? 0 : 1;
              if (!c.relay) return c.protocol === 'https' ? 2 : 3;
              return 4;
            };
            return rank(a) - rank(b);
          }),
      };
    });
}

async function fetchPlexResources(clientId: string, token: string): Promise<PlexServerResource[]> {
  try {
    const res = await fetch('https://plex.tv/api/v2/resources?includeHttps=1&includeRelay=1', {
      headers: buildHeaders(clientId, token),
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
    });
    if (!res.ok) return [];
    const data = await res.json();
    return parsePlexResources(data);
  } catch {
    return [];
  }
}

export class PlexClient {
  private readonly serverUrl: string;
  private readonly token: string;
  private readonly clientId: string;
  private readonly timeoutMs?: number;

  constructor(serverUrl: string, token: string, clientId: string, timeoutMs?: number) {
    this.serverUrl = serverUrl.replace(/\/+$/, '');
    this.token = token;
    this.clientId = clientId;
    this.timeoutMs = timeoutMs;
  }

  private async requestJson<T>(endpoint: string, timeoutMs = DEFAULT_TIMEOUT_MS): Promise<T> {
    const effectiveTimeout = this.timeoutMs ?? timeoutMs;
    const url = `${this.serverUrl}${endpoint}`;
    const headers = buildHeaders(this.clientId, this.token);
    const socketBackoffMs = [250, 650];
    const busyBackoffMs = [1000, 2500];
    const maxRetries = 2;

    let lastErr: unknown;
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      try {
        return await requestHttpJsonOnce<T>(
          url,
          headers,
          effectiveTimeout,
          attempt + 1,
          maxRetries + 1
        );
      } catch (err) {
        lastErr = err;
        if (err instanceof PlexRequestError && err.retryable && attempt < maxRetries) {
          const wait =
            err.statusCode === 503
              ? (busyBackoffMs[attempt] ?? 2500)
              : (socketBackoffMs[attempt] ?? 650);
          await new Promise((r) => setTimeout(r, wait));
          continue;
        }
        throw err;
      }
    }
    throw lastErr;
  }

  private async fetchPaginatedMetadata(
    endpoint: string,
    pageSize = METADATA_PAGE_SIZE,
    onProgress?: (info: { fetched: number; total?: number }) => void,
    onWarning?: (message: string, details?: string) => void
  ): Promise<RawMetadata[]> {
    const collected: RawMetadata[] = [];
    let activeEndpoint = endpoint;
    let hasIncludeGuids = /[?&]includeGuids=1(?:&|$)/.test(activeEndpoint);
    let start = 0;

    while (true) {
      const sep = activeEndpoint.includes('?') ? '&' : '?';
      const pagedEndpoint = `${activeEndpoint}${sep}X-Plex-Container-Start=${start}&X-Plex-Container-Size=${pageSize}`;
      const attemptTimeout =
        hasIncludeGuids && start === 0
          ? (this.timeoutMs ?? Math.min(SCAN_TIMEOUT_MS, 45_000))
          : SCAN_TIMEOUT_MS;

      let data: PlexMediaContainer<{
        Metadata?: RawMetadata[];
        totalSize?: number;
        size?: number;
      }>;

      try {
        data = await this.requestJson(pagedEndpoint, attemptTimeout);
      } catch (err) {
        if (
          hasIncludeGuids &&
          start === 0 &&
          err instanceof PlexRequestError &&
          err.phase === 'waiting_headers' &&
          isTimeoutError(err)
        ) {
          onWarning?.(
            `Plex timed out on includeGuids=1 after ${Math.round(err.elapsedMs / 1000)}s — retrying without includeGuids for faster scanning.`,
            err.diagnostics
          );
          activeEndpoint = stripIncludeGuidsParam(activeEndpoint);
          hasIncludeGuids = false;
          start = 0;
          continue;
        }
        throw err;
      }

      const container = data.MediaContainer;
      const items = Array.isArray(container?.Metadata) ? container.Metadata : [];
      if (items.length === 0) break;

      collected.push(...items);

      const totalSize =
        container?.totalSize !== undefined ? Number(container.totalSize) : undefined;
      const pageReturned =
        container?.size !== undefined ? Number(container.size) : items.length;

      onProgress?.({ fetched: collected.length, total: totalSize });

      if (pageReturned === 0) break;
      start += items.length;
      if (totalSize !== undefined && collected.length >= totalSize) break;
      if (totalSize === undefined && items.length < pageSize) break;
    }

    return collected;
  }

  async getAllowMediaDeletion(): Promise<boolean | null> {
    try {
      const data = await this.requestJson<
        PlexMediaContainer<{
          Setting?: Array<{ id?: string; value?: string | number | boolean }>;
        }>
      >('/:/prefs', TEST_TIMEOUT_MS);
      const settings = data.MediaContainer?.Setting;
      if (!Array.isArray(settings)) return null;
      const pref = settings.find((s) => s.id === 'allowMediaDeletion');
      if (!pref) return null;
      if (typeof pref.value === 'boolean') return pref.value;
      if (typeof pref.value === 'number') return pref.value === 1;
      const normalized = String(pref.value ?? '').trim().toLowerCase();
      return normalized === 'true' || normalized === '1';
    } catch {
      return null;
    }
  }

  async testConnection(): Promise<PlexTestResult> {
    try {
      const info = await this.requestJson<
        PlexMediaContainer<{
          friendlyName?: string;
          version?: string;
          machineIdentifier?: string;
        }>
      >('/', TEST_TIMEOUT_MS);

      const libraries = await this.getLibraries();
      const allowMediaDeletion = await this.getAllowMediaDeletion();

      return {
        ok: true,
        serverName: info.MediaContainer?.friendlyName || 'Plex Media Server',
        version: info.MediaContainer?.version || 'Unknown',
        machineIdentifier: info.MediaContainer?.machineIdentifier || '',
        libraries,
        allowMediaDeletion,
      };
    } catch (err) {
      return {
        ok: false,
        serverName: '',
        version: '',
        machineIdentifier: '',
        libraries: [],
        error: err instanceof Error ? err.message : 'Unable to connect to Plex server.',
        diagnostics: err instanceof PlexRequestError ? err.diagnostics : undefined,
      };
    }
  }

  async getLibraries(): Promise<LibrarySection[]> {
    const data = await this.requestJson<PlexMediaContainer<{ Directory?: RawDirectory[] }>>(
      '/library/sections',
      TEST_TIMEOUT_MS
    );
    const dirs = data.MediaContainer?.Directory || [];
    return dirs
      .filter((d) => d.type === 'movie' || d.type === 'show')
      .map((d) => ({
        key: String(d.key),
        title: d.title,
        type: d.type as 'movie' | 'show',
        itemCount: 0,
        totalSize: 0,
      }));
  }

  async getMoviesInSection(
    section: LibrarySection,
    onProgress?: (info: { fetched: number; total?: number }) => void,
    onWarning?: (message: string, details?: string) => void
  ): Promise<MediaItem[]> {
    const items = await this.fetchPaginatedMetadata(
      `/library/sections/${encodeURIComponent(section.key)}/all?includeGuids=1`,
      METADATA_PAGE_SIZE,
      onProgress,
      onWarning
    );
    return items.map((raw) => mapRawToMediaItem(raw, section, 'movie'));
  }

  async getShowsAndEpisodesInSection(
    section: LibrarySection,
    onProgress?: (info: { phase: 'shows' | 'episodes'; fetched: number; total?: number }) => void,
    onWarning?: (message: string, details?: string) => void
  ): Promise<{
    shows: MediaItem[];
    episodes: EpisodeItem[];
  }> {
    // Fetch shows first, then episodes sequentially to avoid overloading Plex SQLite
    const rawShows = await this.fetchPaginatedMetadata(
      `/library/sections/${encodeURIComponent(section.key)}/all?includeGuids=1`,
      METADATA_PAGE_SIZE,
      onProgress ? (info) => onProgress({ phase: 'shows', ...info }) : undefined,
      onWarning
    );
    const rawEpisodes = await this.fetchPaginatedMetadata(
      `/library/sections/${encodeURIComponent(section.key)}/all?type=4`,
      METADATA_PAGE_SIZE,
      onProgress ? (info) => onProgress({ phase: 'episodes', ...info }) : undefined,
      onWarning
    );

    const shows = rawShows.map((raw) => mapRawToMediaItem(raw, section, 'show'));
    const showByKey = new Map(shows.map((s) => [s.ratingKey, s]));

    const episodes = rawEpisodes.map((raw) => {
      const ep = mapRawToEpisode(raw, section);
      const parentShow = showByKey.get(ep.showRatingKey);
      if (parentShow) {
        ep.showYear = parentShow.year;
        ep.showThumb = ep.showThumb || parentShow.thumb;
      }
      return ep;
    });

    // Aggregate disk size and highest resolution onto each show
    const sizeByShow = new Map<string, number>();
    const bestResByShow = new Map<string, { rank: number; label: string }>();

    for (const ep of episodes) {
      sizeByShow.set(ep.showRatingKey, (sizeByShow.get(ep.showRatingKey) || 0) + ep.totalSize);
      const rank = resolutionRank(ep.highestResolution);
      const current = bestResByShow.get(ep.showRatingKey);
      if (!current || rank > current.rank) {
        bestResByShow.set(ep.showRatingKey, { rank, label: ep.highestResolution });
      }
    }

    for (const show of shows) {
      show.totalSize = sizeByShow.get(show.ratingKey) || 0;
      const best = bestResByShow.get(show.ratingKey);
      if (best) {
        show.highestResolution = best.label;
      }
    }

    return { shows, episodes };
  }

  async getShowSeasons(show: MediaItem): Promise<SeasonGroup[]> {
    const rawEpisodes = await this.fetchPaginatedMetadata(
      `/library/metadata/${encodeURIComponent(show.ratingKey)}/allLeaves`
    );
    const episodes = rawEpisodes.map((raw) =>
      mapRawToEpisode(raw, { key: show.libraryKey, title: show.libraryTitle })
    );

    const bySeason = new Map<number, EpisodeItem[]>();
    for (const ep of episodes) {
      ep.showYear = show.year;
      ep.showThumb = ep.showThumb || show.thumb;
      const list = bySeason.get(ep.seasonNumber) || [];
      list.push(ep);
      bySeason.set(ep.seasonNumber, list);
    }

    return Array.from(bySeason.entries())
      .sort(([a], [b]) => a - b)
      .map(([seasonNumber, eps]) => {
        const sorted = eps.sort((a, b) => a.episodeNumber - b.episodeNumber);
        return {
          seasonNumber,
          title: seasonNumber === 0 ? 'Specials' : `Season ${seasonNumber}`,
          episodeCount: sorted.length,
          totalSize: sorted.reduce((sum, e) => sum + e.totalSize, 0),
          duplicateCount: sorted.filter((e) => e.hasDuplicates).length,
          episodes: sorted,
        };
      });
  }

  async deleteMediaVersion(ratingKey: string, mediaId: string): Promise<void> {
    const url = `${this.serverUrl}/library/metadata/${encodeURIComponent(ratingKey)}/media/${encodeURIComponent(mediaId)}`;
    await this.performDelete(url);
  }

  async deleteMetadataItem(ratingKey: string): Promise<void> {
    const url = `${this.serverUrl}/library/metadata/${encodeURIComponent(ratingKey)}`;
    await this.performDelete(url);
  }

  private async performDelete(url: string): Promise<void> {
    const timeoutMs = this.timeoutMs ?? SCAN_TIMEOUT_MS;
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'DELETE',
        headers: buildHeaders(this.clientId, this.token),
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      throw formatFetchError(err, url, timeoutMs);
    }

    if (res.status === 400 || res.status === 403) {
      const allowDeletion = await this.getAllowMediaDeletion();
      if (allowDeletion === false) {
        throw new Error(
          `Plex rejected deletion (${res.status}): "Allow media deletion" is disabled on your Plex server. Open Plex Web → Settings → Library, check "Allow media deletion", and save.`
        );
      }
      if (allowDeletion === true) {
        throw new Error(
          `Plex rejected deletion (${res.status}): "Allow media deletion" is enabled, so Plex could not remove the file on disk. Check that your Plex server/container has read-write permissions (not :ro) on the media folder, that you're signed in as the server owner, and that the file is not missing or locked.`
        );
      }
      throw new Error(
        `Plex rejected deletion (${res.status}): Check that (1) "Allow media deletion" is enabled in Plex Web → Settings → Library, (2) you are signed in as the Plex server owner (not a managed/shared user), and (3) Plex has read-write permissions on the media directory.`
      );
    }
    if (res.status === 401) {
      throw new Error('Unauthorized (401): Invalid or expired Plex token.');
    }
    if (res.status === 404) {
      throw new Error('Item not found in Plex (404). It may have already been removed.');
    }
    if (!res.ok) {
      const bodyText = stripHtml(await res.text().catch(() => ''));
      throw new Error(
        `Plex delete failed (${res.status})${bodyText ? `: ${bodyText.slice(0, 140)}` : ''}`
      );
    }
    // Note: Plex DELETE often returns an empty 200/204 body — do not parse JSON unconditionally.
  }

  private probePartStreamOnce(
    url: string,
    maxBytes: number,
    timeoutMs: number,
    useRange = true
  ): Promise<{ ok: boolean; status: number; buffer?: Buffer; error?: string; retryable?: boolean }> {
    return new Promise((resolve) => {
      let parsed: URL;
      try {
        parsed = new URL(url);
      } catch {
        resolve({ ok: false, status: 400, error: 'Invalid Plex stream URL.' });
        return;
      }

      const transport = parsed.protocol === 'https:' ? https : http;
      let settled = false;
      let receivedAnyBytes = false;
      let hardTimer: NodeJS.Timeout | undefined;

      const finish = (result: {
        ok: boolean;
        status: number;
        buffer?: Buffer;
        error?: string;
        retryable?: boolean;
      }) => {
        if (settled) return;
        settled = true;
        if (hardTimer) clearTimeout(hardTimer);
        resolve(result);
      };

      const headers: Record<string, string> = {
        ...buildHeaders(this.clientId, this.token),
        Accept: '*/*',
        Connection: 'close',
      };
      if (useRange) {
        headers.Range = `bytes=0-${maxBytes - 1}`;
      }

      const req = transport.request(
        parsed,
        {
          method: 'GET',
          agent: false,
          headers,
        },
        (res) => {
          const status = res.statusCode ?? 0;

          if (status < 200 || status >= 300) {
            const retryable =
              status === 500 || status === 502 || status === 503 || status === 416;
            const errChunks: Buffer[] = [];
            let errLen = 0;
            res.on('data', (chunk: Buffer) => {
              if (errLen < 512) {
                const slice = chunk.subarray(0, 512 - errLen);
                errChunks.push(slice);
                errLen += slice.length;
              }
              if (errLen >= 512) {
                res.destroy();
              }
            });
            res.on('end', () => {
              const bodyText = stripHtml(Buffer.concat(errChunks).toString('utf8'));
              finish({
                ok: false,
                status,
                error: `Plex stream returned HTTP ${status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ''}`,
                retryable,
              });
            });
            res.on('close', () => {
              const bodyText = stripHtml(Buffer.concat(errChunks).toString('utf8'));
              finish({
                ok: false,
                status,
                error: `Plex stream returned HTTP ${status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ''}`,
                retryable,
              });
            });
            res.on('error', () => {
              const bodyText = stripHtml(Buffer.concat(errChunks).toString('utf8'));
              finish({
                ok: false,
                status,
                error: `Plex stream returned HTTP ${status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ''}`,
                retryable,
              });
            });
            return;
          }

          const chunks: Buffer[] = [];
          let total = 0;

          res.on('data', (raw: Buffer) => {
            if (settled) return;
            const buf = Buffer.isBuffer(raw) ? raw : Buffer.from(raw);
            if (buf.length > 0) receivedAnyBytes = true;
            const remaining = maxBytes - total;
            const chunk = buf.length > remaining ? buf.subarray(0, remaining) : buf;
            chunks.push(chunk);
            total += chunk.length;

            if (total >= maxBytes) {
              finish({ ok: true, status, buffer: Buffer.concat(chunks) });
              // Close the socket cleanly so Plex returning a full-file Content-Length
              // never triggers undici's UND_ERR_RES_CONTENT_LENGTH_MISMATCH.
              req.destroy();
            }
          });

          res.on('end', () => {
            if (settled) return;
            if (total > 0) {
              finish({ ok: true, status, buffer: Buffer.concat(chunks) });
            } else {
              finish({ ok: false, status, error: 'Empty response body from Plex stream.' });
            }
          });

          res.on('close', () => {
            if (settled) return;
            if (total > 0) {
              finish({ ok: true, status, buffer: Buffer.concat(chunks) });
            } else {
              finish({
                ok: false,
                status: 0,
                error: formatFetchError(new Error('other side closed'), url, timeoutMs).message,
                retryable: true,
              });
            }
          });

          res.on('error', (err) => {
            if (settled) return;
            if (total > 0) {
              finish({ ok: true, status, buffer: Buffer.concat(chunks) });
              return;
            }
            finish({
              ok: false,
              status: 0,
              error: formatFetchError(err, url, timeoutMs).message,
              retryable: !receivedAnyBytes && isTransientSocketError(err),
            });
          });
        }
      );

      hardTimer = setTimeout(() => {
        const timeoutErr = Object.assign(new Error(`Timeout after ${timeoutMs}ms`), {
          name: 'TimeoutError',
        });
        req.destroy(timeoutErr);
      }, timeoutMs);

      req.on('error', (err) => {
        if (settled) return;
        finish({
          ok: false,
          status: 0,
          error: formatFetchError(err, url, timeoutMs).message,
          retryable: !receivedAnyBytes && isTransientSocketError(err),
        });
      });

      req.end();
    });
  }

  async probePartStream(
    partKey: string,
    maxBytes = 65536
  ): Promise<{ ok: boolean; status: number; buffer?: Buffer; error?: string }> {
    if (!partKey || !partKey.startsWith('/library/parts/')) {
      return { ok: false, status: 400, error: 'Invalid Plex part key.' };
    }
    const baseUrl = `${this.serverUrl}${partKey}`;
    const downloadUrl = `${baseUrl}${baseUrl.includes('?') ? '&' : '?'}download=1`;
    const timeoutMs = this.timeoutMs ?? 30_000;
    const maxAttempts = 3;
    const rangeBackoffMs = [500, 1500];
    const busyBackoffMs = [1000, 2500];

    let attemptUrl = baseUrl;
    let useRange = true;
    let rangeFallbacks = 0;

    let lastResult: { ok: boolean; status: number; buffer?: Buffer; error?: string; retryable?: boolean } = {
      ok: false,
      status: 0,
      error: `Could not reach Plex (${baseUrl}).`,
    };

    for (let attempt = 0; attempt < maxAttempts; attempt++) {
      lastResult = await this.probePartStreamOnce(attemptUrl, maxBytes, timeoutMs, useRange);
      if (lastResult.ok || !lastResult.retryable || attempt >= maxAttempts - 1) {
        return {
          ok: lastResult.ok,
          status: lastResult.status,
          buffer: lastResult.buffer,
          error: lastResult.error,
        };
      }

      if (lastResult.status === 500 || lastResult.status === 416) {
        const wait = rangeBackoffMs[attempt] ?? 1500;
        if (rangeFallbacks === 0) {
          useRange = false;
          attemptUrl = baseUrl;
        } else {
          useRange = false;
          attemptUrl = downloadUrl;
        }
        rangeFallbacks += 1;
        await new Promise((r) => setTimeout(r, wait));
      } else {
        const wait = busyBackoffMs[attempt] ?? 2500;
        await new Promise((r) => setTimeout(r, wait));
      }
    }

    return {
      ok: lastResult.ok,
      status: lastResult.status,
      buffer: lastResult.buffer,
      error: lastResult.error,
    };
  }

  async checkPlaybackDecision(
    ratingKey: string,
    mediaIndex = 0
  ): Promise<{ playable: boolean; code?: number; reason?: string }> {
    const metadataPath = `/library/metadata/${encodeURIComponent(ratingKey)}`;
    const params = new URLSearchParams({
      path: metadataPath,
      mediaIndex: String(mediaIndex),
      partIndex: '0',
      protocol: 'http',
      directPlay: '1',
      directStream: '1',
      directStreamAudio: '1',
      fastSeek: '1',
      hasMDE: '1',
      session: `plexsweep-hc-${ratingKey}-${mediaIndex}`,
    });
    const endpoint = `/video/:/transcode/universal/decision?${params.toString()}`;
    try {
      const data = await this.requestJson<
        PlexMediaContainer<{
          generalDecisionCode?: number;
          generalDecisionText?: string;
        }>
      >(endpoint, this.timeoutMs ?? 15_000);
      const code = Number(data.MediaContainer?.generalDecisionCode ?? 0);
      const text = data.MediaContainer?.generalDecisionText || '';
      if (code === 2000 || code >= 3000) {
        return {
          playable: false,
          code,
          reason: text || `Plex transcoder rejected playback (decision code ${code}).`,
        };
      }
      return { playable: true, code };
    } catch (err) {
      return {
        playable: false,
        reason: err instanceof Error ? err.message : 'Plex playback decision check failed.',
      };
    }
  }

  async openDirectStream(
    partKey: string,
    rangeHeader: string | undefined,
    signal: AbortSignal
  ): Promise<Response> {
    if (!isValidPlexPartKey(partKey)) {
      throw new Error('Invalid Plex stream part key.');
    }
    const headers: Record<string, string> = {
      ...buildHeaders(this.clientId, this.token),
      Accept: '*/*',
    };
    if (rangeHeader) {
      headers.Range = rangeHeader;
    }
    return fetch(`${this.serverUrl}${partKey}`, { headers, signal });
  }

  async openTranscodeStream(
    ratingKey: string,
    mediaIndex: number,
    signal: AbortSignal
  ): Promise<Response> {
    const metadataPath = `/library/metadata/${encodeURIComponent(ratingKey)}`;
    const sessionId = `plexsweep-play-${ratingKey}-${mediaIndex}-${Date.now()}`;
    const params = new URLSearchParams({
      path: metadataPath,
      mediaIndex: String(mediaIndex),
      partIndex: '0',
      protocol: 'http',
      container: 'mp4',
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: '2',
      maxVideoBitrate: '4000',
      videoResolution: '1280x720',
      directPlay: '0',
      directStream: '0',
      fastSeek: '1',
      hasMDE: '1',
      subtitles: 'none',
      location: 'lan',
      offset: '0',
      session: sessionId,
      'X-Plex-Session-Identifier': sessionId,
      'X-Plex-Client-Profile-Name': 'Generic',
    });
    const headers: Record<string, string> = {
      ...buildHeaders(this.clientId, this.token),
      Accept: '*/*',
      'X-Plex-Session-Identifier': sessionId,
      'X-Plex-Client-Profile-Name': 'Generic',
    };

    // Initialize the transcode session cleanly on Plex 1.43+ before starting the stream
    await fetch(`${this.serverUrl}/video/:/transcode/universal/decision?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    }).catch(() => {});

    const url = `${this.serverUrl}/video/:/transcode/universal/start?${params.toString()}`;
    return fetch(url, { headers, signal });
  }

  private buildHlsParams(
    ratingKey: string,
    mediaIndex: number,
    sessionId: string,
    allowHevc = false
  ): URLSearchParams {
    const profileExtra = allowHevc
      ? 'add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mp4&videoCodec=h264,hevc&audioCodec=aac&replace=true)+add-limitation(scope=videoCodec&scopeName=hevc&type=upperBound&name=video.bitDepth&value=10&replace=true)'
      : 'add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts&videoCodec=h264&audioCodec=aac&replace=true)';

    return new URLSearchParams({
      path: `/library/metadata/${ratingKey}`,
      mediaIndex: String(mediaIndex),
      partIndex: '0',
      protocol: 'hls',
      fastSeek: '1',
      directPlay: '0',
      directStream: '1',
      directStreamAudio: '0',
      autoAdjustQuality: '0',
      copyts: '1',
      offset: '0',
      subtitles: 'none',
      location: 'lan',
      videoCodec: allowHevc ? 'h264,hevc' : 'h264',
      audioCodec: 'aac',
      audioChannels: '2',
      maxVideoBitrate: allowHevc ? '12000' : '6000',
      videoResolution: allowHevc ? '1920x1080' : '1280x720',
      mediaBufferSize: '102400',
      hasMDE: '1',
      session: sessionId,
      'X-Plex-Session-Identifier': sessionId,
      'X-Plex-Client-Profile-Name': 'Generic',
      'X-Plex-Client-Profile-Extra': profileExtra,
    });
  }

  async startHlsTranscode(
    ratingKey: string,
    mediaIndex: number,
    sessionId: string,
    allowHevc = false
  ): Promise<{ ok: boolean; status: number; contentType: string; text: string }> {
    const params = this.buildHlsParams(ratingKey, mediaIndex, sessionId, allowHevc);
    const headers: Record<string, string> = {
      ...buildHeaders(this.clientId, this.token),
      Accept: '*/*',
      'X-Plex-Session-Identifier': sessionId,
      'X-Plex-Client-Profile-Name': 'Generic',
    };

    // Call decision endpoint first so Plex initializes the transcode session cleanly
    await fetch(`${this.serverUrl}/video/:/transcode/universal/decision?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    }).catch(() => {});

    const startUrl = `${this.serverUrl}/video/:/transcode/universal/start.m3u8?${params.toString()}`;
    const res = await fetch(startUrl, {
      headers,
      signal: AbortSignal.timeout(Math.max(DEFAULT_TIMEOUT_MS, 60_000)),
    });
    const text = await res.text();
    return {
      ok: res.ok,
      status: res.status,
      contentType: res.headers.get('content-type') || 'application/vnd.apple.mpegurl',
      text,
    };
  }

  async proxyTranscodeResource(plexPath: string, signal: AbortSignal): Promise<Response> {
    if (!isValidPlexTranscodePath(plexPath)) {
      throw new Error('Invalid Plex transcode path.');
    }
    const headers: Record<string, string> = {
      ...buildHeaders(this.clientId, this.token),
      Accept: '*/*',
    };
    const sessionMatch = plexPath.match(/\/session\/([^/?#]+)\//);
    if (sessionMatch?.[1]) {
      headers['X-Plex-Session-Identifier'] = decodeURIComponent(sessionMatch[1]);
    }
    return fetch(`${this.serverUrl}${plexPath}`, { headers, signal });
  }

  async stopHlsTranscode(sessionId: string): Promise<void> {
    if (!sessionId || !/^[A-Za-z0-9_-]+$/.test(sessionId)) return;
    await fetch(
      `${this.serverUrl}/video/:/transcode/universal/stop?session=${encodeURIComponent(sessionId)}`,
      {
        headers: buildHeaders(this.clientId, this.token),
        signal: AbortSignal.timeout(5_000),
      }
    ).catch(() => {});
  }

  async fetchImage(plexPath: string, width = 400, height = 600): Promise<{
    buffer: Buffer;
    contentType: string;
  }> {
    if (!isValidPlexImagePath(plexPath)) {
      throw new Error('Invalid image path');
    }

    const safeW = Math.min(Math.max(Math.round(width) || 400, 64), 1920);
    const safeH = Math.min(Math.max(Math.round(height) || 600, 64), 1200);
    const transcodeUrl = `${this.serverUrl}/photo/:/transcode?width=${safeW}&height=${safeH}&minSize=1&upscale=1&url=${encodeURIComponent(plexPath)}`;

    const timeoutMs = this.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    let res: Response;
    try {
      res = await fetchWithRetry(
        transcodeUrl,
        { headers: buildHeaders(this.clientId, this.token) },
        timeoutMs,
        2
      );
    } catch (err) {
      throw formatFetchError(err, transcodeUrl, timeoutMs);
    }

    if (res.ok) {
      const arrayBuf = await res.arrayBuffer();
      return {
        buffer: Buffer.from(arrayBuf),
        contentType: res.headers.get('content-type') || 'image/jpeg',
      };
    }

    // Fallback to direct path fetch if transcode endpoint is unavailable
    const directUrl = `${this.serverUrl}${plexPath}`;
    let directRes: Response;
    try {
      directRes = await fetchWithRetry(
        directUrl,
        { headers: buildHeaders(this.clientId, this.token) },
        timeoutMs,
        2
      );
    } catch (err) {
      throw formatFetchError(err, directUrl, timeoutMs);
    }
    if (!directRes.ok) {
      throw new Error(`Plex image fetch failed (${directRes.status})`);
    }
    const arrayBuf = await directRes.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuf),
      contentType: directRes.headers.get('content-type') || 'image/jpeg',
    };
  }
}
