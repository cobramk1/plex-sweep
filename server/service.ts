import crypto from 'crypto';
import type {
  AuditEntry,
  DashboardStats,
  DeleteResponse,
  DeleteResultItem,
  DeleteTarget,
  DriveStorageBreakdown,
  DuplicateGroup,
  DuplicatesResponse,
  EpisodeItem,
  LibraryItemsResponse,
  LibrarySection,
  MediaItem,
  MediaItemDetail,
  SeasonGroup,
} from '../shared/types';
import {
  appendAuditEntries,
  loadAuditLog,
  loadErrorLog,
  loadSettings,
  recordErrorLog,
  type AppSettingsStored,
} from './config';
import {
  deleteDemoMediaVersion,
  deleteDemoMetadataItem,
  getDemoStore,
} from './demoData';
import { findMovieDuplicates, findShowDuplicates, resolutionRank } from './duplicateEngine';
import { PlexClient } from './plexClient';
import { computeDriveBreakdown } from './storageEngine';

interface LibrarySnapshot {
  libraries: LibrarySection[];
  drives: DriveStorageBreakdown[];
  movies: MediaItem[];
  shows: MediaItem[];
  episodesByShowKey: Map<string, EpisodeItem[]>;
  movieDuplicates: DuplicateGroup[];
  showDuplicates: DuplicateGroup[];
  allDuplicates: DuplicateGroup[];
  allowMediaDeletion: boolean | null;
  scannedAt: string;
  timestamp: number;
  settingsSignature: string;
}

const SNAPSHOT_TTL_MS = 5 * 60_000;
let cachedSnapshot: LibrarySnapshot | null = null;
let inFlightSnapshot: { sig: string; promise: Promise<LibrarySnapshot> } | null = null;

function settingsSignature(s: AppSettingsStored): string {
  return JSON.stringify({
    demoMode: s.demoMode,
    plexUrl: s.plexUrl,
    hasToken: Boolean(s.plexToken),
    tokenTail: s.plexToken.slice(-4),
    enabledLibraryKeys: [...s.enabledLibraryKeys].sort(),
  });
}

export function invalidateCache(): void {
  cachedSnapshot = null;
  inFlightSnapshot = null;
}

export function isConfigured(settings: AppSettingsStored = loadSettings()): boolean {
  return settings.demoMode || Boolean(settings.plexUrl && settings.plexToken);
}

export async function getSnapshot(forceRefresh = false): Promise<LibrarySnapshot> {
  const settings = loadSettings();
  const sig = settingsSignature(settings);

  if (
    !forceRefresh &&
    cachedSnapshot &&
    cachedSnapshot.settingsSignature === sig &&
    Date.now() - cachedSnapshot.timestamp < SNAPSHOT_TTL_MS
  ) {
    return cachedSnapshot;
  }

  if (!forceRefresh && inFlightSnapshot && inFlightSnapshot.sig === sig) {
    return inFlightSnapshot.promise;
  }

  const promise = buildSnapshot(settings, sig).finally(() => {
    if (inFlightSnapshot && inFlightSnapshot.promise === promise) {
      inFlightSnapshot = null;
    }
  });
  inFlightSnapshot = { sig, promise };
  return promise;
}

async function buildSnapshot(
  settings: AppSettingsStored,
  sig: string
): Promise<LibrarySnapshot> {
  let libraries: LibrarySection[] = [];
  let movies: MediaItem[] = [];
  let shows: MediaItem[] = [];
  let allowMediaDeletion: boolean | null = settings.demoMode ? true : null;
  const episodesByShowKey = new Map<string, EpisodeItem[]>();

  if (settings.demoMode) {
    const demo = getDemoStore();
    const enabled = settings.enabledLibraryKeys;
    libraries = demo.libraries
      .filter((lib) => enabled.length === 0 || enabled.includes(lib.key))
      .map((l) => ({ ...l, itemCount: 0, totalSize: 0 }));
    const allowedKeys = new Set(libraries.map((l) => l.key));

    movies = demo.movies
      .filter((m) => allowedKeys.has(m.libraryKey))
      .map((m) => ({ ...m, media: m.media.map((v) => ({ ...v })) }));
    shows = demo.shows
      .filter((s) => allowedKeys.has(s.libraryKey))
      .map((s) => ({ ...s, media: [] }));
    for (const ep of demo.episodes) {
      if (!allowedKeys.has(ep.libraryKey)) continue;
      const list = episodesByShowKey.get(ep.showRatingKey) || [];
      list.push({ ...ep, media: ep.media.map((v) => ({ ...v })) });
      episodesByShowKey.set(ep.showRatingKey, list);
    }
  } else if (settings.plexUrl && settings.plexToken) {
    const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
    const allLibs = await client.getLibraries();
    allowMediaDeletion = await client.getAllowMediaDeletion();
    const enabled = settings.enabledLibraryKeys;
    libraries = allLibs.filter((lib) => enabled.length === 0 || enabled.includes(lib.key));

    // Scan libraries sequentially to avoid overwhelming Plex's SQLite database
    for (const section of libraries) {
      if (section.type === 'movie') {
        const items = await client.getMoviesInSection(section);
        movies.push(...items);
      } else {
        const { shows: sectionShows, episodes } = await client.getShowsAndEpisodesInSection(section);
        shows.push(...sectionShows);
        for (const ep of episodes) {
          const list = episodesByShowKey.get(ep.showRatingKey) || [];
          list.push(ep);
          episodesByShowKey.set(ep.showRatingKey, list);
        }
      }
    }
  }

  // Compute duplicate groups
  const movieDuplicates = findMovieDuplicates(movies);
  const showDuplicates = findShowDuplicates(shows, episodesByShowKey);
  const allDuplicates = [...movieDuplicates, ...showDuplicates].sort(
    (a, b) => b.reclaimableSize - a.reclaimableSize
  );

  // Mark movies & shows that participate in any duplicate group
  const duplicateMovieKeys = new Set<string>();
  for (const g of movieDuplicates) {
    for (const e of g.entries) {
      duplicateMovieKeys.add(e.ratingKey);
    }
  }
  for (const m of movies) {
    m.hasDuplicates = m.media.length > 1 || duplicateMovieKeys.has(m.ratingKey);
  }

  const duplicateShowKeys = new Set<string>();
  const duplicateEpCountByShow = new Map<string, number>();
  for (const [showKey, eps] of episodesByShowKey.entries()) {
    const multiCount = eps.filter((ep) => ep.media.length > 1).length;
    if (multiCount > 0) {
      duplicateEpCountByShow.set(showKey, multiCount);
    }
  }
  for (const g of showDuplicates) {
    if (g.mediaType === 'show') {
      for (const e of g.entries) duplicateShowKeys.add(e.ratingKey);
    } else if (g.mediaType === 'episode') {
      for (const e of g.entries) {
        for (const [showKey, eps] of episodesByShowKey.entries()) {
          if (eps.some((ep) => ep.ratingKey === e.ratingKey)) {
            duplicateShowKeys.add(showKey);
            if (!duplicateEpCountByShow.has(showKey)) {
              duplicateEpCountByShow.set(showKey, 1);
            }
          }
        }
      }
    }
  }
  for (const s of shows) {
    s.duplicateEpisodeCount = duplicateEpCountByShow.get(s.ratingKey) || 0;
    s.hasDuplicates = duplicateShowKeys.has(s.ratingKey) || s.duplicateEpisodeCount > 0;
  }

  // Update library item counts and sizes
  const libMap = new Map(libraries.map((l) => [l.key, l]));
  for (const m of movies) {
    const lib = libMap.get(m.libraryKey);
    if (lib) {
      lib.itemCount += 1;
      lib.totalSize += m.totalSize;
    }
  }
  for (const s of shows) {
    const lib = libMap.get(s.libraryKey);
    if (lib) {
      lib.itemCount += 1;
      lib.totalSize += s.totalSize;
    }
  }

  const drives = computeDriveBreakdown(movies, episodesByShowKey, allDuplicates, {
    probeHostFs: !settings.demoMode,
    demoMode: settings.demoMode,
  });

  const snapshot: LibrarySnapshot = {
    libraries,
    drives,
    movies,
    shows,
    episodesByShowKey,
    movieDuplicates,
    showDuplicates,
    allDuplicates,
    allowMediaDeletion,
    scannedAt: new Date().toISOString(),
    timestamp: Date.now(),
    settingsSignature: sig,
  };

  cachedSnapshot = snapshot;
  return snapshot;
}

export async function getDashboardStats(): Promise<DashboardStats> {
  const settings = loadSettings();
  const audit = loadAuditLog();
  const totalReclaimedBytes = audit
    .filter((a) => !a.dryRun && a.status === 'success')
    .reduce((sum, a) => sum + a.size, 0);

  const errorCount = loadErrorLog().filter((e) => e.level === 'error').length;

  if (!isConfigured(settings)) {
    return {
      configured: false,
      demoMode: false,
      dryRun: settings.dryRun,
      allowMediaDeletion: null,
      serverName: '',
      totalMovies: 0,
      totalShows: 0,
      totalEpisodes: 0,
      totalStorageBytes: 0,
      duplicateMovieGroups: 0,
      duplicateShowGroups: 0,
      duplicateEpisodeGroups: 0,
      duplicateGroupCount: 0,
      duplicateFileCount: 0,
      reclaimableBytes: 0,
      totalReclaimedBytes,
      errorCount,
      libraries: [],
      drives: [],
      topLargestItems: [],
      recentAudit: audit.slice(0, 8),
      lastScannedAt: new Date().toISOString(),
    };
  }

  const snap = await getSnapshot();
  const totalEpisodes = Array.from(snap.episodesByShowKey.values()).reduce(
    (sum, list) => sum + list.length,
    0
  );
  const totalStorageBytes =
    snap.movies.reduce((sum, m) => sum + m.totalSize, 0) +
    snap.shows.reduce((sum, s) => sum + s.totalSize, 0);

  const duplicateMovieGroups = snap.movieDuplicates.length;
  const duplicateShowGroups = snap.showDuplicates.filter((g) => g.mediaType === 'show').length;
  const duplicateEpisodeGroups = snap.showDuplicates.filter((g) => g.mediaType === 'episode').length;
  const duplicateFileCount = snap.allDuplicates.reduce(
    (sum, g) => sum + Math.max(0, g.entries.length - 1),
    0
  );
  const reclaimableBytes = snap.allDuplicates.reduce((sum, g) => sum + g.reclaimableSize, 0);

  const topLargestItems = [...snap.movies, ...snap.shows]
    .sort((a, b) => b.totalSize - a.totalSize)
    .slice(0, 8);

  return {
    configured: true,
    demoMode: settings.demoMode,
    dryRun: settings.dryRun,
    allowMediaDeletion: snap.allowMediaDeletion,
    serverName: settings.demoMode ? 'Demo Media Server' : settings.serverName || 'Plex Media Server',
    totalMovies: snap.movies.length,
    totalShows: snap.shows.length,
    totalEpisodes,
    totalStorageBytes,
    duplicateMovieGroups,
    duplicateShowGroups,
    duplicateEpisodeGroups,
    duplicateGroupCount: snap.allDuplicates.length,
    duplicateFileCount,
    reclaimableBytes,
    totalReclaimedBytes,
    errorCount,
    libraries: snap.libraries,
    drives: snap.drives,
    topLargestItems,
    recentAudit: audit.slice(0, 8),
    lastScannedAt: snap.scannedAt,
  };
}

export interface LibraryQuery {
  type?: 'movie' | 'show' | 'all';
  search?: string;
  libraryKey?: string;
  resolution?: string;
  watched?: 'all' | 'watched' | 'unwatched';
  duplicatesOnly?: boolean;
  genre?: string;
  sort?: 'title' | 'year' | 'addedAt' | 'size' | 'rating';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

export async function queryLibraryItems(q: LibraryQuery): Promise<LibraryItemsResponse> {
  const settings = loadSettings();
  if (!isConfigured(settings)) {
    return {
      items: [],
      total: 0,
      page: 1,
      limit: q.limit || 24,
      totalPages: 1,
      facets: { resolutions: [], genres: [], libraries: [] },
    };
  }

  const snap = await getSnapshot();
  const baseItems: MediaItem[] =
    q.type === 'movie'
      ? snap.movies
      : q.type === 'show'
        ? snap.shows
        : [...snap.movies, ...snap.shows];

  // Collect facets from unfiltered items of this type
  const resSet = new Set<string>();
  const genreSet = new Set<string>();
  for (const item of baseItems) {
    if (item.highestResolution && item.highestResolution !== 'Series') {
      resSet.add(item.highestResolution);
    }
    for (const g of item.genres) genreSet.add(g);
  }
  const facets = {
    resolutions: Array.from(resSet).sort((a, b) => resolutionRank(b) - resolutionRank(a)),
    genres: Array.from(genreSet).sort((a, b) => a.localeCompare(b)),
    libraries: snap.libraries.filter((l) => !q.type || q.type === 'all' || l.type === q.type),
  };

  let filtered = baseItems;

  if (q.search && q.search.trim()) {
    const term = q.search.trim().toLowerCase();
    filtered = filtered.filter(
      (item) =>
        item.title.toLowerCase().includes(term) ||
        (item.year && String(item.year).includes(term)) ||
        item.genres.some((g) => g.toLowerCase().includes(term)) ||
        item.media.some((m) => m.filePath.toLowerCase().includes(term))
    );
  }

  if (q.libraryKey && q.libraryKey !== 'all') {
    filtered = filtered.filter((item) => item.libraryKey === q.libraryKey);
  }

  if (q.resolution && q.resolution !== 'all') {
    const targetRes = q.resolution.toLowerCase();
    filtered = filtered.filter(
      (item) =>
        item.highestResolution.toLowerCase() === targetRes ||
        item.media.some((m) => m.videoResolution.toLowerCase() === targetRes)
    );
  }

  if (q.watched === 'watched') {
    filtered = filtered.filter((item) => {
      if (item.type === 'show' && item.leafCount) {
        return (item.viewedLeafCount ?? 0) >= item.leafCount;
      }
      return item.viewCount > 0;
    });
  } else if (q.watched === 'unwatched') {
    filtered = filtered.filter((item) => {
      if (item.type === 'show') {
        return (item.viewedLeafCount ?? 0) === 0;
      }
      return item.viewCount === 0;
    });
  }

  if (q.duplicatesOnly) {
    filtered = filtered.filter((item) => item.hasDuplicates);
  }

  if (q.genre && q.genre !== 'all') {
    const targetGenre = q.genre.toLowerCase();
    filtered = filtered.filter((item) =>
      item.genres.some((g) => g.toLowerCase() === targetGenre)
    );
  }

  const sort = q.sort || 'title';
  const order = q.order || (sort === 'title' ? 'asc' : 'desc');
  const dir = order === 'asc' ? 1 : -1;

  filtered = [...filtered].sort((a, b) => {
    switch (sort) {
      case 'year':
        return ((a.year || 0) - (b.year || 0)) * dir || a.title.localeCompare(b.title);
      case 'addedAt':
        return ((a.addedAt || 0) - (b.addedAt || 0)) * dir || a.title.localeCompare(b.title);
      case 'size':
        return (a.totalSize - b.totalSize) * dir || a.title.localeCompare(b.title);
      case 'rating':
        return ((a.rating || 0) - (b.rating || 0)) * dir || a.title.localeCompare(b.title);
      case 'title':
      default:
        return a.title.localeCompare(b.title) * dir;
    }
  });

  const limit = Math.min(Math.max(Number(q.limit) || 24, 1), 200);
  const total = filtered.length;
  const totalPages = Math.max(1, Math.ceil(total / limit));
  const page = Math.min(Math.max(Number(q.page) || 1, 1), totalPages);
  const start = (page - 1) * limit;
  const items = filtered.slice(start, start + limit);

  return {
    items,
    total,
    page,
    limit,
    totalPages,
    facets,
  };
}

export async function getItemDetail(ratingKey: string): Promise<MediaItemDetail | null> {
  const settings = loadSettings();
  if (!isConfigured(settings)) return null;

  const snap = await getSnapshot();
  const movie = snap.movies.find((m) => m.ratingKey === ratingKey);
  if (movie) {
    const duplicateGroups = snap.movieDuplicates.filter((g) =>
      g.entries.some((e) => e.ratingKey === movie.ratingKey)
    );
    return {
      ...movie,
      duplicateGroups,
    };
  }

  const show = snap.shows.find((s) => s.ratingKey === ratingKey);
  if (!show) return null;

  let episodes = snap.episodesByShowKey.get(show.ratingKey) || [];
  let seasons: SeasonGroup[] = [];

  if (!settings.demoMode && episodes.length === 0) {
    const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
    seasons = await client.getShowSeasons(show);
  } else {
    const bySeason = new Map<number, EpisodeItem[]>();
    for (const ep of episodes) {
      const list = bySeason.get(ep.seasonNumber) || [];
      list.push(ep);
      bySeason.set(ep.seasonNumber, list);
    }
    seasons = Array.from(bySeason.entries())
      .sort(([a], [b]) => a - b)
      .map(([seasonNumber, eps]) => {
        const sorted = [...eps].sort((a, b) => a.episodeNumber - b.episodeNumber);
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

  const showEpKeys = new Set(episodes.map((e) => e.ratingKey));
  const duplicateGroups = snap.showDuplicates.filter((g) =>
    g.entries.some((e) => e.ratingKey === show.ratingKey || showEpKeys.has(e.ratingKey))
  );

  return {
    ...show,
    seasons,
    duplicateGroups,
  };
}

export async function queryDuplicates(options: {
  type?: 'all' | 'movie' | 'show' | 'episode' | 'tv';
  libraryKey?: string;
  search?: string;
}): Promise<DuplicatesResponse> {
  const settings = loadSettings();
  if (!isConfigured(settings)) {
    return {
      groups: [],
      totalGroups: 0,
      totalFiles: 0,
      totalReclaimableBytes: 0,
      counts: { all: 0, movie: 0, show: 0, episode: 0 },
      libraries: [],
    };
  }

  const snap = await getSnapshot();
  const counts = {
    all: snap.allDuplicates.length,
    movie: snap.allDuplicates.filter((g) => g.mediaType === 'movie').length,
    show: snap.allDuplicates.filter((g) => g.mediaType === 'show').length,
    episode: snap.allDuplicates.filter((g) => g.mediaType === 'episode').length,
  };

  let groups = snap.allDuplicates;

  if (options.type && options.type !== 'all') {
    if (options.type === 'tv') {
      groups = groups.filter((g) => g.mediaType === 'show' || g.mediaType === 'episode');
    } else {
      groups = groups.filter((g) => g.mediaType === options.type);
    }
  }

  if (options.libraryKey && options.libraryKey !== 'all') {
    groups = groups.filter((g) => g.entries.some((e) => e.libraryKey === options.libraryKey));
  }

  if (options.search && options.search.trim()) {
    const term = options.search.trim().toLowerCase();
    groups = groups.filter(
      (g) =>
        g.title.toLowerCase().includes(term) ||
        (g.showTitle && g.showTitle.toLowerCase().includes(term)) ||
        g.entries.some((e) => e.filePath.toLowerCase().includes(term))
    );
  }

  const totalFiles = groups.reduce((sum, g) => sum + Math.max(0, g.entries.length - 1), 0);
  const totalReclaimableBytes = groups.reduce((sum, g) => sum + g.reclaimableSize, 0);

  return {
    groups,
    totalGroups: groups.length,
    totalFiles,
    totalReclaimableBytes,
    counts,
    libraries: snap.libraries,
  };
}

export async function executeBulkDelete(
  targets: DeleteTarget[],
  requestedDryRun?: boolean
): Promise<DeleteResponse> {
  const settings = loadSettings();
  const dryRun = requestedDryRun !== undefined ? Boolean(requestedDryRun) : settings.dryRun;

  if (!isConfigured(settings)) {
    throw new Error('Plex server is not configured. Connect a server or enable Demo Mode first.');
  }

  const client =
    !settings.demoMode && settings.plexUrl && settings.plexToken
      ? new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId)
      : null;

  const results: DeleteResultItem[] = [];
  const auditEntries: AuditEntry[] = [];
  let succeeded = 0;
  let failed = 0;
  let freedBytes = 0;

  for (const target of targets) {
    const timestamp = new Date().toISOString();
    try {
      if (dryRun) {
        succeeded += 1;
        freedBytes += target.size || 0;
        results.push({
          target,
          success: true,
          dryRun: true,
          freedBytes: target.size || 0,
        });
        auditEntries.push({
          id: crypto.randomUUID(),
          timestamp,
          dryRun: true,
          kind: target.kind,
          mediaType: target.mediaType,
          ratingKey: target.ratingKey,
          mediaId: target.mediaId,
          title: target.title,
          subtitle: target.subtitle,
          libraryTitle: target.libraryTitle,
          filePath: target.filePath,
          size: target.size || 0,
          status: 'success',
        });
        continue;
      }

      let deletedSize = target.size || 0;
      if (settings.demoMode) {
        if (target.kind === 'media' && target.mediaId) {
          const res = deleteDemoMediaVersion(target.ratingKey, target.mediaId);
          deletedSize = res.deletedSize || deletedSize;
        } else {
          const res = deleteDemoMetadataItem(target.ratingKey);
          deletedSize = res.deletedSize || deletedSize;
        }
      } else if (client) {
        if (target.kind === 'media' && target.mediaId) {
          await client.deleteMediaVersion(target.ratingKey, target.mediaId);
        } else {
          await client.deleteMetadataItem(target.ratingKey);
        }
      }

      succeeded += 1;
      freedBytes += deletedSize;
      results.push({
        target,
        success: true,
        dryRun: false,
        freedBytes: deletedSize,
      });
      auditEntries.push({
        id: crypto.randomUUID(),
        timestamp,
        dryRun: false,
        kind: target.kind,
        mediaType: target.mediaType,
        ratingKey: target.ratingKey,
        mediaId: target.mediaId,
        title: target.title,
        subtitle: target.subtitle,
        libraryTitle: target.libraryTitle,
        filePath: target.filePath,
        size: deletedSize,
        status: 'success',
      });
    } catch (err) {
      const errorMsg = err instanceof Error ? err.message : 'Unknown error during deletion';
      failed += 1;
      results.push({
        target,
        success: false,
        dryRun,
        freedBytes: 0,
        error: errorMsg,
      });
      auditEntries.push({
        id: crypto.randomUUID(),
        timestamp,
        dryRun,
        kind: target.kind,
        mediaType: target.mediaType,
        ratingKey: target.ratingKey,
        mediaId: target.mediaId,
        title: target.title,
        subtitle: target.subtitle,
        libraryTitle: target.libraryTitle,
        filePath: target.filePath,
        size: target.size || 0,
        status: 'error',
        error: errorMsg,
      });
      const statusMatch = errorMsg.match(/\((\d{3})\)/);
      recordErrorLog({
        level: 'error',
        source: 'delete',
        message: errorMsg,
        statusCode: statusMatch ? Number(statusMatch[1]) : undefined,
        endpoint:
          target.kind === 'media' && target.mediaId
            ? `DELETE /library/metadata/${target.ratingKey}/media/${target.mediaId}`
            : `DELETE /library/metadata/${target.ratingKey}`,
        details: `${target.title}${target.filePath ? ` — ${target.filePath}` : ''}`,
      });
    }
  }

  appendAuditEntries(auditEntries);
  if (!dryRun && succeeded > 0) {
    invalidateCache();
  }

  return {
    dryRun,
    requested: targets.length,
    succeeded,
    failed,
    freedBytes,
    results,
  };
}
