import http from 'http';
import https from 'https';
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
    Connection: 'close',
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
      duration: m.duration ? Number(m.duration) : raw.duration ? Number(raw.duration) : undefined,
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
    guids: (Array.isArray(raw.Guid) ? raw.Guid : []).map((g) => g.id || '').filter(Boolean),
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
    guids: (Array.isArray(raw.Guid) ? raw.Guid : []).map((g) => g.id || '').filter(Boolean),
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
    let res: Response;
    try {
      res = await fetchWithRetry(
        url,
        { headers: buildHeaders(this.clientId, this.token) },
        effectiveTimeout,
        2
      );
    } catch (err) {
      throw formatFetchError(err, url, effectiveTimeout);
    }

    if (res.status === 401) {
      throw new Error('Unauthorized (401): Invalid or expired Plex token.');
    }
    if (!res.ok) {
      throw new Error(`Plex request failed (${res.status}) for ${endpoint}`);
    }
    return (await res.json()) as T;
  }

  private async fetchPaginatedMetadata(
    endpoint: string,
    pageSize = METADATA_PAGE_SIZE,
    onProgress?: (info: { fetched: number; total?: number }) => void
  ): Promise<RawMetadata[]> {
    const collected: RawMetadata[] = [];
    const sep = endpoint.includes('?') ? '&' : '?';
    let start = 0;

    while (true) {
      const pagedEndpoint = `${endpoint}${sep}X-Plex-Container-Start=${start}&X-Plex-Container-Size=${pageSize}`;
      const data = await this.requestJson<
        PlexMediaContainer<{
          Metadata?: RawMetadata[];
          totalSize?: number;
          size?: number;
        }>
      >(pagedEndpoint, SCAN_TIMEOUT_MS);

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
    onProgress?: (info: { fetched: number; total?: number }) => void
  ): Promise<MediaItem[]> {
    const items = await this.fetchPaginatedMetadata(
      `/library/sections/${encodeURIComponent(section.key)}/all?includeGuids=1`,
      METADATA_PAGE_SIZE,
      onProgress
    );
    return items.map((raw) => mapRawToMediaItem(raw, section, 'movie'));
  }

  async getShowsAndEpisodesInSection(
    section: LibrarySection,
    onProgress?: (info: { phase: 'shows' | 'episodes'; fetched: number; total?: number }) => void
  ): Promise<{
    shows: MediaItem[];
    episodes: EpisodeItem[];
  }> {
    // Fetch shows first, then episodes sequentially to avoid overloading Plex SQLite
    const rawShows = await this.fetchPaginatedMetadata(
      `/library/sections/${encodeURIComponent(section.key)}/all?includeGuids=1`,
      METADATA_PAGE_SIZE,
      onProgress ? (info) => onProgress({ phase: 'shows', ...info }) : undefined
    );
    const rawEpisodes = await this.fetchPaginatedMetadata(
      `/library/sections/${encodeURIComponent(section.key)}/all?type=4`,
      METADATA_PAGE_SIZE,
      onProgress ? (info) => onProgress({ phase: 'episodes', ...info }) : undefined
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
    timeoutMs: number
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

      const req = transport.request(
        parsed,
        {
          method: 'GET',
          headers: {
            ...buildHeaders(this.clientId, this.token),
            Range: `bytes=0-${maxBytes - 1}`,
          },
        },
        (res) => {
          const status = res.statusCode ?? 0;

          if (status < 200 || status >= 300) {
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
                retryable: status === 503,
              });
            });
            res.on('close', () => {
              const bodyText = stripHtml(Buffer.concat(errChunks).toString('utf8'));
              finish({
                ok: false,
                status,
                error: `Plex stream returned HTTP ${status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ''}`,
                retryable: status === 503,
              });
            });
            res.on('error', () => {
              const bodyText = stripHtml(Buffer.concat(errChunks).toString('utf8'));
              finish({
                ok: false,
                status,
                error: `Plex stream returned HTTP ${status}${bodyText ? `: ${bodyText.slice(0, 120)}` : ''}`,
                retryable: status === 503,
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
    const url = `${this.serverUrl}${partKey}`;
    const timeoutMs = this.timeoutMs ?? 30_000;
    const backoffMs = [1000, 2500];

    let lastResult: { ok: boolean; status: number; buffer?: Buffer; error?: string; retryable?: boolean } = {
      ok: false,
      status: 0,
      error: `Could not reach Plex (${url}).`,
    };

    for (let attempt = 0; attempt <= backoffMs.length; attempt++) {
      lastResult = await this.probePartStreamOnce(url, maxBytes, timeoutMs);
      if (lastResult.ok || !lastResult.retryable || attempt >= backoffMs.length) {
        return {
          ok: lastResult.ok,
          status: lastResult.status,
          buffer: lastResult.buffer,
          error: lastResult.error,
        };
      }
      await new Promise((r) => setTimeout(r, backoffMs[attempt]));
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
      session: `plexsweep-play-${ratingKey}-${mediaIndex}-${Date.now()}`,
    });
    const url = `${this.serverUrl}/video/:/transcode/universal/start?${params.toString()}`;
    const headers: Record<string, string> = {
      ...buildHeaders(this.clientId, this.token),
      Accept: '*/*',
    };
    return fetch(url, { headers, signal });
  }

  private buildHlsParams(ratingKey: string, mediaIndex: number, sessionId: string): URLSearchParams {
    return new URLSearchParams({
      path: `/library/metadata/${ratingKey}`,
      mediaIndex: String(mediaIndex),
      partIndex: '0',
      protocol: 'hls',
      fastSeek: '1',
      directPlay: '0',
      directStream: '1',
      directStreamAudio: '0',
      videoCodec: 'h264',
      audioCodec: 'aac',
      audioChannels: '2',
      maxVideoBitrate: '6000',
      videoResolution: '1280x720',
      mediaBufferSize: '102400',
      hasMDE: '1',
      session: sessionId,
      'X-Plex-Session-Identifier': sessionId,
      'X-Plex-Client-Profile-Extra':
        'add-transcode-target(type=videoProfile&context=streaming&protocol=hls&container=mpegts&videoCodec=h264&audioCodec=aac&replace=true)',
    });
  }

  async startHlsTranscode(
    ratingKey: string,
    mediaIndex: number,
    sessionId: string
  ): Promise<{ ok: boolean; status: number; contentType: string; text: string }> {
    const params = this.buildHlsParams(ratingKey, mediaIndex, sessionId);
    const headers: Record<string, string> = {
      ...buildHeaders(this.clientId, this.token),
      Accept: '*/*',
    };

    // Call decision endpoint first so Plex initializes the transcode session cleanly
    await fetch(`${this.serverUrl}/video/:/transcode/universal/decision?${params.toString()}`, {
      headers,
      signal: AbortSignal.timeout(TEST_TIMEOUT_MS),
    }).catch(() => {});

    const startUrl = `${this.serverUrl}/video/:/transcode/universal/start.m3u8?${params.toString()}`;
    const res = await fetch(startUrl, {
      headers,
      signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS),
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
