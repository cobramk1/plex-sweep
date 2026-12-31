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
  LibraryScanProgress,
  LibrarySection,
  MediaItem,
  MediaItemDetail,
  MediaVersion,
  PlaybackCheckStatus,
  PlaybackIssue,
  SeasonGroup,
} from '../shared/types';
import {
  appendAuditEntries,
  loadAuditLog,
  loadErrorLog,
  loadHealthCheckState,
  loadSettings,
  recordErrorLog,
  saveHealthCheckState,
  type AppSettingsStored,
} from './config';
import {
  deleteDemoMediaVersion,
  deleteDemoMetadataItem,
  getDemoStore,
  isDemoCorruptRatingKey,
} from './demoData';
import { findMovieDuplicates, findShowDuplicates, resolutionRank } from './duplicateEngine';
import {
  auditMetadataHealth,
  evaluateMovieRuntime,
  getFileDurationMs,
  inspectVideoHeader,
} from './playbackEngine';
import { PlexClient } from './plexClient';
import { computeDriveBreakdown, extractDriveRoot } from './storageEngine';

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

const SNAPSHOT_TTL_MS = 10 * 60_000;
let cachedSnapshot: LibrarySnapshot | null = null;
let inFlightSnapshot: { sig: string; promise: Promise<LibrarySnapshot> } | null = null;

let scanProgress: LibraryScanProgress = {
  scanning: false,
  stage: 'idle',
  percent: 0,
  message: '',
  libraryIndex: 0,
  totalLibraries: 0,
  fetchedItems: 0,
  updatedAt: new Date().toISOString(),
};

function setScanProgress(patch: Partial<LibraryScanProgress>): void {
  const nextPercent =
    patch.percent !== undefined ? Math.min(100, Math.max(0, patch.percent)) : scanProgress.percent;
  scanProgress = {
    ...scanProgress,
    ...patch,
    percent: nextPercent,
    updatedAt: new Date().toISOString(),
  };
}

export function getScanProgress(): LibraryScanProgress {
  return { ...scanProgress };
}

function settingsSignature(s: AppSettingsStored): string {
  return JSON.stringify({
    demoMode: s.demoMode,
    plexUrl: s.plexUrl,
    hasToken: Boolean(s.plexToken),
    tokenTail: s.plexToken.slice(-4),
    enabledLibraryKeys: [...s.enabledLibraryKeys].sort(),
    driveLabels: s.driveLabels,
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

  setScanProgress({
    scanning: true,
    stage: 'connecting',
    percent: 5,
    message: settings.demoMode ? 'Loading demo library...' : 'Connecting to Plex server...',
    currentLibrary: undefined,
    libraryIndex: 0,
    totalLibraries: 0,
    fetchedItems: 0,
    totalItems: undefined,
    startedAt: new Date().toISOString(),
    error: undefined,
  });

  try {
    if (settings.demoMode) {
      setScanProgress({
        stage: 'scanning_library',
        percent: 50,
        message: 'Loading demo movies & TV shows...',
      });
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
      setScanProgress({
        stage: 'analyzing',
        percent: 85,
        totalLibraries: libraries.length,
        libraryIndex: libraries.length,
        fetchedItems: movies.length + shows.length,
        message: 'Analyzing demo library...',
      });
    } else if (settings.plexUrl && settings.plexToken) {
      const client = new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId);
      const allLibs = await client.getLibraries();
      allowMediaDeletion = await client.getAllowMediaDeletion();
      const enabled = settings.enabledLibraryKeys;
      libraries = allLibs.filter((lib) => enabled.length === 0 || enabled.includes(lib.key));

      setScanProgress({
        percent: 10,
        totalLibraries: libraries.length,
        message:
          libraries.length > 0
            ? `Found ${libraries.length} librar${libraries.length === 1 ? 'y' : 'ies'} to scan...`
            : 'No libraries selected.',
      });

      const perLib = 78 / Math.max(1, libraries.length);

      // Scan libraries sequentially to avoid overwhelming Plex's SQLite database
      for (let i = 0; i < libraries.length; i++) {
        const section = libraries[i];
        const basePct = 10 + i * perLib;
        setScanProgress({
          stage: 'scanning_library',
          currentLibrary: section.title,
          libraryIndex: i + 1,
          fetchedItems: 0,
          totalItems: undefined,
          percent: Math.round(basePct),
          message: `Scanning "${section.title}"...`,
        });

        const onWarning = (message: string, details?: string) => {
          recordErrorLog({
            level: 'warn',
            source: 'scan',
            message,
            endpoint: `/library/sections/${section.key}/all`,
            details,
          });
        };

        if (section.type === 'movie') {
          const items = await client.getMoviesInSection(
            section,
            ({ fetched, total }) => {
              const frac = total && total > 0 ? Math.min(1, fetched / total) : 0.5;
              setScanProgress({
                percent: Math.round(basePct + frac * perLib),
                fetchedItems: fetched,
                totalItems: total,
                message: total
                  ? `Scanning "${section.title}" (${fetched.toLocaleString()} / ${total.toLocaleString()} movies)...`
                  : `Scanning "${section.title}" (${fetched.toLocaleString()} movies)...`,
              });
            },
            onWarning
          );
          movies.push(...items);
        } else {
          const { shows: sectionShows, episodes } = await client.getShowsAndEpisodesInSection(
            section,
            ({ phase, fetched, total }) => {
              const frac = total && total > 0 ? Math.min(1, fetched / total) : 0.5;
              const phaseStart = phase === 'shows' ? basePct : basePct + perLib * 0.25;
              const phaseSpan = phase === 'shows' ? perLib * 0.25 : perLib * 0.75;
              const label = phase === 'shows' ? 'shows' : 'episodes';
              setScanProgress({
                percent: Math.round(phaseStart + frac * phaseSpan),
                fetchedItems: fetched,
                totalItems: total,
                message: total
                  ? `Scanning "${section.title}" ${label} (${fetched.toLocaleString()} / ${total.toLocaleString()})...`
                  : `Scanning "${section.title}" ${label} (${fetched.toLocaleString()})...`,
              });
            },
            onWarning
          );
          shows.push(...sectionShows);
          for (const ep of episodes) {
            const list = episodesByShowKey.get(ep.showRatingKey) || [];
            list.push(ep);
            episodesByShowKey.set(ep.showRatingKey, list);
          }
        }
      }
    }

    setScanProgress({
      stage: 'analyzing',
      currentLibrary: undefined,
      percent: 90,
      message: 'Detecting duplicate movies, shows & episodes...',
    });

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

    setScanProgress({
      percent: 95,
      message: 'Calculating drive storage breakdown...',
    });

    const drives = computeDriveBreakdown(movies, episodesByShowKey, allDuplicates, {
      probeHostFs: !settings.demoMode,
      demoMode: settings.demoMode,
      driveLabels: settings.driveLabels,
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
    setScanProgress({
      scanning: false,
      stage: 'complete',
      percent: 100,
      message: 'Library scan complete.',
      currentLibrary: undefined,
    });
    return snapshot;
  } catch (err) {
    const errorMsg = err instanceof Error ? err.message : 'Library scan failed.';
    setScanProgress({
      scanning: false,
      stage: 'error',
      message: errorMsg,
      error: errorMsg,
      currentLibrary: undefined,
    });
    throw err;
  }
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
      unplayableCount: 0,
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

  const playbackIssues = mergeIssuesWithSnapshot(snap, getJob().issues, getJob().dismissedKeys);
  const unplayableCount = playbackIssues.filter((i) => i.severity === 'unplayable').length;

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
    unplayableCount,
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
  driveRoot?: string;
  resolution?: string;
  watched?: 'all' | 'watched' | 'unwatched';
  duplicatesOnly?: boolean;
  genre?: string;
  sort?: 'title' | 'year' | 'addedAt' | 'size' | 'rating';
  order?: 'asc' | 'desc';
  page?: number;
  limit?: number;
}

function getItemDriveMatch(
  item: MediaItem,
  snap: LibrarySnapshot,
  targetDrive: string
): { matched: boolean; bytes: number } {
  let matched = false;
  let bytes = 0;

  if (item.type === 'movie') {
    for (const version of item.media) {
      const validParts = (version.parts || []).filter((p) => Boolean(p.file && p.file.trim()));
      if (validParts.length > 0) {
        for (const part of validParts) {
          if (extractDriveRoot(part.file) === targetDrive) {
            matched = true;
            bytes += Number(part.size || 0);
          }
        }
      } else if (extractDriveRoot(version.filePath || '') === targetDrive) {
        matched = true;
        bytes += Number(version.size || 0);
      }
    }
    return { matched, bytes };
  }

  const episodes = snap.episodesByShowKey.get(item.ratingKey) || [];
  for (const ep of episodes) {
    for (const version of ep.media) {
      const validParts = (version.parts || []).filter((p) => Boolean(p.file && p.file.trim()));
      if (validParts.length > 0) {
        for (const part of validParts) {
          if (extractDriveRoot(part.file) === targetDrive) {
            matched = true;
            bytes += Number(part.size || 0);
          }
        }
      } else if (extractDriveRoot(version.filePath || '') === targetDrive) {
        matched = true;
        bytes += Number(version.size || 0);
      }
    }
  }
  return { matched, bytes };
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
      facets: { resolutions: [], genres: [], libraries: [], drives: [] },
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
    drives: snap.drives.map((d) => ({
      driveRoot: d.driveRoot,
      label: d.label,
      movieFileCount: d.movieFileCount,
      episodeFileCount: d.episodeFileCount,
    })),
  };

  let filtered = baseItems;
  const driveBytesMap = new Map<string, number>();

  if (q.driveRoot && q.driveRoot !== 'all') {
    const targetDrive = q.driveRoot;
    filtered = filtered.filter((item) => {
      const match = getItemDriveMatch(item, snap, targetDrive);
      if (match.matched) {
        driveBytesMap.set(item.ratingKey, match.bytes);
        return true;
      }
      return false;
    });
  }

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
      case 'size': {
        const sizeA = driveBytesMap.get(a.ratingKey) ?? a.totalSize;
        const sizeB = driveBytesMap.get(b.ratingKey) ?? b.totalSize;
        return (sizeA - sizeB) * dir || a.title.localeCompare(b.title);
      }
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

// ---------------------------------------------------------------------------
// Playback Health Check (Metadata Audit + Deep Stream/Decision Probe)
// ---------------------------------------------------------------------------

let playbackJob: PlaybackCheckStatus | null = null;
let playbackCancelRequested = false;

function getJob(): PlaybackCheckStatus {
  if (!playbackJob) {
    playbackJob = loadHealthCheckState() ?? {
      running: false,
      scope: 'all',
      libraryKey: 'all',
      includeDecision: false,
      total: 0,
      scanned: 0,
      healthy: 0,
      unplayableCount: 0,
      warningCount: 0,
      issues: [],
      dismissedKeys: [],
      dismissedCount: 0,
    };
  }
  if (!Array.isArray(playbackJob.dismissedKeys)) {
    playbackJob.dismissedKeys = [];
  }
  return playbackJob;
}

function issueTargetKey(issue: Pick<PlaybackIssue, 'kind' | 'ratingKey' | 'mediaId'>): string {
  return `${issue.kind}:${issue.ratingKey}:${issue.mediaId ?? ''}`;
}

function mergeIssuesWithSnapshot(
  snap: LibrarySnapshot,
  persistedDeepIssues: PlaybackIssue[],
  dismissedKeys?: string[]
): PlaybackIssue[] {
  const validRatingKeys = new Set<string>();
  const validMediaKeys = new Set<string>();
  const dismissed = new Set(dismissedKeys || []);

  for (const m of snap.movies) {
    validRatingKeys.add(m.ratingKey);
    for (const v of m.media) validMediaKeys.add(`${m.ratingKey}:${v.id}`);
  }
  for (const eps of snap.episodesByShowKey.values()) {
    for (const ep of eps) {
      validRatingKeys.add(ep.ratingKey);
      for (const v of ep.media) validMediaKeys.add(`${ep.ratingKey}:${v.id}`);
    }
  }

  const map = new Map<string, PlaybackIssue>();

  // 1. Always run fast metadata audit on current snapshot
  for (const issue of auditMetadataHealth(snap.movies, snap.episodesByShowKey)) {
    map.set(issueTargetKey(issue), issue);
  }

  // 2. Merge still-existing deep-probe issues
  for (const issue of persistedDeepIssues) {
    if (issue.checkedBy !== 'deep-probe') continue;
    if (!validRatingKeys.has(issue.ratingKey)) continue;
    if (issue.kind === 'media' && issue.mediaId && !validMediaKeys.has(`${issue.ratingKey}:${issue.mediaId}`)) {
      continue;
    }
    const key = issueTargetKey(issue);
    const existing = map.get(key);
    if (!existing || existing.severity !== 'unplayable' || issue.severity === 'unplayable') {
      map.set(key, issue);
    }
  }

  return Array.from(map.values())
    .filter((issue) => !dismissed.has(issueTargetKey(issue)))
    .sort((a, b) => {
      if (a.severity !== b.severity) return a.severity === 'unplayable' ? -1 : 1;
      return b.size - a.size || a.title.localeCompare(b.title);
    });
}

function buildPublicStatus(job: PlaybackCheckStatus, issues: PlaybackIssue[]): PlaybackCheckStatus {
  const unplayableCount = issues.filter((i) => i.severity === 'unplayable').length;
  const warningCount = issues.filter((i) => i.severity === 'warning').length;
  return {
    ...job,
    unplayableCount,
    warningCount,
    dismissedCount: (job.dismissedKeys || []).length,
    issues,
  };
}

export async function getPlaybackCheckStatus(): Promise<PlaybackCheckStatus> {
  const job = getJob();
  const settings = loadSettings();
  if (!isConfigured(settings)) {
    return buildPublicStatus(job, []);
  }
  const sig = settingsSignature(settings);
  if (cachedSnapshot && cachedSnapshot.settingsSignature === sig) {
    const merged = mergeIssuesWithSnapshot(cachedSnapshot, job.issues, job.dismissedKeys);
    return buildPublicStatus(job, merged);
  }
  if (job.running) {
    const dismissed = new Set(job.dismissedKeys || []);
    return buildPublicStatus(
      job,
      job.issues.filter((i) => !dismissed.has(issueTargetKey(i)))
    );
  }
  const snap = await getSnapshot();
  const merged = mergeIssuesWithSnapshot(snap, job.issues, job.dismissedKeys);
  return buildPublicStatus(job, merged);
}

interface ProbeTarget {
  mediaType: 'movie' | 'episode';
  kind: 'item' | 'media';
  ratingKey: string;
  mediaId?: string;
  mediaIndex: number;
  title: string;
  subtitle: string;
  year?: number;
  thumb?: string;
  libraryKey: string;
  libraryTitle: string;
  expectedDurationMs?: number;
  version: MediaVersion;
}

function buildProbeIssue(
  target: ProbeTarget,
  severity: 'unplayable' | 'warning',
  code: PlaybackIssue['code'],
  reason: string,
  extra?: { fileDurationMs?: number; expectedDurationMs?: number }
): PlaybackIssue {
  return {
    id: `${target.kind}:${target.ratingKey}:${target.mediaId ?? ''}:${code}`,
    kind: target.kind,
    ratingKey: target.ratingKey,
    mediaId: target.mediaId,
    mediaType: target.mediaType,
    title: target.title,
    subtitle: target.subtitle,
    year: target.year,
    thumb: target.thumb,
    libraryKey: target.libraryKey,
    libraryTitle: target.libraryTitle,
    filePath: target.version.filePath,
    size: target.version.size,
    videoResolution: target.version.videoResolution,
    videoCodec: target.version.videoCodec,
    container: target.version.container,
    fileDurationMs: extra?.fileDurationMs,
    expectedDurationMs: extra?.expectedDurationMs,
    severity,
    code,
    reason,
    checkedBy: 'deep-probe',
    checkedAt: new Date().toISOString(),
  };
}

function collectProbeTargets(
  snap: LibrarySnapshot,
  scope: 'all' | 'movie' | 'episode',
  libraryKey: string
): ProbeTarget[] {
  const targets: ProbeTarget[] = [];

  if (scope === 'all' || scope === 'movie') {
    for (const movie of snap.movies) {
      if (libraryKey !== 'all' && movie.libraryKey !== libraryKey) continue;
      const multi = movie.media.length > 1;
      const expectedDurationMs =
        Math.max(movie.duration || 0, ...movie.media.map((v) => getFileDurationMs(v) || 0)) ||
        undefined;
      movie.media.forEach((version, idx) => {
        targets.push({
          mediaType: 'movie',
          kind: multi ? 'media' : 'item',
          ratingKey: movie.ratingKey,
          mediaId: multi ? version.id : undefined,
          mediaIndex: idx,
          title: movie.title,
          subtitle: movie.libraryTitle,
          year: movie.year,
          thumb: movie.thumb,
          libraryKey: movie.libraryKey,
          libraryTitle: movie.libraryTitle,
          expectedDurationMs,
          version,
        });
      });
    }
  }

  if (scope === 'all' || scope === 'episode') {
    for (const eps of snap.episodesByShowKey.values()) {
      for (const ep of eps) {
        if (libraryKey !== 'all' && ep.libraryKey !== libraryKey) continue;
        const epCode = `S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')}`;
        const multi = ep.media.length > 1;
        ep.media.forEach((version, idx) => {
          targets.push({
            mediaType: 'episode',
            kind: multi ? 'media' : 'item',
            ratingKey: ep.ratingKey,
            mediaId: multi ? version.id : undefined,
            mediaIndex: idx,
            title: `${ep.showTitle} — ${epCode} ${ep.title}`,
            subtitle: `${ep.libraryTitle} • ${epCode}`,
            year: ep.showYear,
            thumb: ep.showThumb || ep.thumb,
            libraryKey: ep.libraryKey,
            libraryTitle: ep.libraryTitle,
            version,
          });
        });
      }
    }
  }

  return targets;
}

async function probeSingleTarget(
  target: ProbeTarget,
  settings: AppSettingsStored,
  client: PlexClient | null,
  includeDecision: boolean
): Promise<PlaybackIssue | null> {
  // Fast metadata short-circuit for already-obvious failures
  if (target.version.parts.some((p) => p.exists === false)) {
    return buildProbeIssue(
      target,
      'unplayable',
      'missing_file',
      'File is marked missing or unavailable by Plex.'
    );
  }
  if (target.version.parts.some((p) => p.accessible === false)) {
    return buildProbeIssue(
      target,
      'unplayable',
      'inaccessible',
      'File is marked inaccessible by Plex (check mount/permissions).'
    );
  }
  if (target.version.size === 0 || target.version.parts.some((p) => p.size === 0)) {
    return buildProbeIssue(target, 'unplayable', 'empty_file', '0-byte empty media file.');
  }

  if (settings.demoMode) {
    await new Promise((r) => setTimeout(r, 10));
    if (isDemoCorruptRatingKey(target.ratingKey)) {
      return buildProbeIssue(
        target,
        'unplayable',
        'corrupt_header',
        'Invalid MKV/WebM (EBML) container header — file may be corrupted or truncated.'
      );
    }
    return null;
  }

  if (!client) return null;

  const partKey = target.version.parts[0]?.key;
  if (!partKey) {
    return buildProbeIssue(
      target,
      'warning',
      'stream_error',
      'No Plex stream part key available to probe.'
    );
  }

  const probe = await client.probePartStream(partKey);
  if (!probe.ok) {
    // Cross-check Plex's playback decision endpoint before flagging server 5xx / transient probe errors
    if (probe.status >= 500 || probe.status === 0) {
      const decision = await client.checkPlaybackDecision(target.ratingKey, target.mediaIndex);
      if (decision.playable) {
        return null;
      }
      if (decision.code !== undefined && (decision.code === 2000 || decision.code >= 3000)) {
        return buildProbeIssue(
          target,
          'unplayable',
          'transcode_rejected',
          decision.reason || 'Plex transcoder rejected playback for this item.'
        );
      }
      return buildProbeIssue(
        target,
        'warning',
        'stream_error',
        `${probe.error || `Plex returned HTTP ${probe.status}`} — server error during probe; click Play to verify.`
      );
    }

    return buildProbeIssue(
      target,
      'unplayable',
      'stream_error',
      probe.error || `Failed to read video stream from Plex (HTTP ${probe.status}).`
    );
  }

  const headerCheck = inspectVideoHeader(
    probe.buffer || Buffer.alloc(0),
    target.version.filePath,
    target.version.container
  );
  if (!headerCheck.ok) {
    return buildProbeIssue(
      target,
      'unplayable',
      headerCheck.code || 'corrupt_header',
      headerCheck.reason || 'Video file header appears corrupted.'
    );
  }

  if (includeDecision) {
    const decision = await client.checkPlaybackDecision(target.ratingKey, target.mediaIndex);
    if (!decision.playable) {
      return buildProbeIssue(
        target,
        'unplayable',
        'transcode_rejected',
        decision.reason || 'Plex transcoder rejected playback for this item.'
      );
    }
  }

  if (target.mediaType === 'movie') {
    const fileDurationMs = getFileDurationMs(target.version);
    const runtimeIssue = evaluateMovieRuntime(fileDurationMs, target.expectedDurationMs);
    if (runtimeIssue) {
      return buildProbeIssue(target, runtimeIssue.severity, 'runtime_mismatch', runtimeIssue.reason, {
        fileDurationMs,
        expectedDurationMs: runtimeIssue.expectedDurationMs,
      });
    }
  }

  return null;
}

export async function startPlaybackCheck(options?: {
  scope?: 'all' | 'movie' | 'episode';
  libraryKey?: string;
  includeDecision?: boolean;
}): Promise<PlaybackCheckStatus> {
  const current = getJob();
  if (current.running) {
    return getPlaybackCheckStatus();
  }

  const settings = loadSettings();
  if (!isConfigured(settings)) {
    throw new Error('Plex server is not configured.');
  }

  const scope =
    options?.scope === 'movie' || options?.scope === 'episode' ? options.scope : 'all';
  const libraryKey =
    typeof options?.libraryKey === 'string' && options.libraryKey.trim()
      ? options.libraryKey.trim()
      : 'all';
  const includeDecision = Boolean(options?.includeDecision);

  const snap = await getSnapshot();
  const targets = collectProbeTargets(snap, scope, libraryKey);
  const client =
    !settings.demoMode && settings.plexUrl && settings.plexToken
      ? new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId)
      : null;

  playbackCancelRequested = false;
  const deepIssues: PlaybackIssue[] = [];
  const job: PlaybackCheckStatus = {
    running: true,
    scope,
    libraryKey,
    includeDecision,
    startedAt: new Date().toISOString(),
    finishedAt: undefined,
    total: targets.length,
    scanned: 0,
    healthy: 0,
    unplayableCount: 0,
    warningCount: 0,
    currentTitle: targets[0]?.title,
    cancelled: false,
    lastError: undefined,
    issues: [],
    dismissedKeys: [...(current.dismissedKeys || [])],
    dismissedCount: (current.dismissedKeys || []).length,
  };
  playbackJob = job;

  // Run asynchronously sequentially with a short pause so NAS Plex servers aren't overloaded
  void (async () => {
    let index = 0;
    let loggedErrors = 0;
    const MAX_LOGGED_SCAN_ERRORS = 50;
    const concurrency = 1;

    const worker = async () => {
      while (true) {
        if (playbackCancelRequested) break;
        const myIdx = index++;
        if (myIdx >= targets.length) break;
        const target = targets[myIdx];
        job.currentTitle = target.title;
        try {
          const issue = await probeSingleTarget(target, settings, client, includeDecision);
          if (issue) {
            deepIssues.push(issue);
            job.issues = [...deepIssues];
            if (
              (issue.code === 'stream_error' || issue.code === 'transcode_rejected') &&
              loggedErrors < MAX_LOGGED_SCAN_ERRORS
            ) {
              loggedErrors += 1;
              recordErrorLog({
                level: 'error',
                source: 'scan',
                message: issue.reason,
                endpoint: target.version.parts[0]?.key || `/library/metadata/${target.ratingKey}`,
                details: `${target.title}${target.version.filePath ? ` (${target.version.filePath})` : ''}`,
              });
            }
          } else {
            job.healthy += 1;
          }
        } catch (err) {
          const msg = err instanceof Error ? err.message : 'Probe error';
          const stackSnippet =
            err instanceof Error && err.stack
              ? `\n${err.stack.split('\n').slice(1, 5).join('\n')}`
              : '';
          deepIssues.push(buildProbeIssue(target, 'warning', 'stream_error', msg));
          job.issues = [...deepIssues];
          if (loggedErrors < MAX_LOGGED_SCAN_ERRORS) {
            loggedErrors += 1;
            recordErrorLog({
              level: 'error',
              source: 'scan',
              message: msg,
              endpoint: target.version.parts[0]?.key || `/library/metadata/${target.ratingKey}`,
              details: `${target.title}${target.version.filePath ? ` (${target.version.filePath})` : ''}${stackSnippet}`,
            });
          }
        } finally {
          job.scanned += 1;
        }
        if (!settings.demoMode && !playbackCancelRequested && index < targets.length) {
          await new Promise((r) => setTimeout(r, 120));
        }
      }
    };

    try {
      await Promise.all(
        Array.from({ length: Math.min(concurrency, Math.max(1, targets.length)) }, () => worker())
      );
      job.cancelled = playbackCancelRequested;
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Playback check failed unexpectedly.';
      job.lastError = msg;
      recordErrorLog({
        level: 'error',
        source: 'scan',
        message: msg,
        endpoint: 'POST /api/health-check/start',
      });
    } finally {
      job.running = false;
      job.currentTitle = undefined;
      job.finishedAt = new Date().toISOString();
      const merged = mergeIssuesWithSnapshot(snap, deepIssues, job.dismissedKeys);
      job.unplayableCount = merged.filter((i) => i.severity === 'unplayable').length;
      job.warningCount = merged.filter((i) => i.severity === 'warning').length;
      job.dismissedCount = (job.dismissedKeys || []).length;
      saveHealthCheckState({ ...job, issues: deepIssues });
    }
  })();

  return buildPublicStatus(job, mergeIssuesWithSnapshot(snap, deepIssues, job.dismissedKeys));
}

export function cancelPlaybackCheck(): PlaybackCheckStatus {
  const job = getJob();
  if (job.running) {
    playbackCancelRequested = true;
    job.cancelled = true;
  }
  return job;
}

export async function checkSingleItemPlayback(
  ratingKey: string,
  mediaId?: string
): Promise<{ ok: boolean; issues: PlaybackIssue[]; checkedAt: string }> {
  const settings = loadSettings();
  if (!isConfigured(settings)) {
    throw new Error('Plex server is not configured.');
  }

  const snap = await getSnapshot();
  const allTargets = collectProbeTargets(snap, 'all', 'all').filter(
    (t) => t.ratingKey === ratingKey && (!mediaId || t.version.id === mediaId)
  );

  if (allTargets.length === 0) {
    throw new Error('Item not found in library snapshot.');
  }

  const client =
    !settings.demoMode && settings.plexUrl && settings.plexToken
      ? new PlexClient(settings.plexUrl, settings.plexToken, settings.clientId)
      : null;

  const foundIssues: PlaybackIssue[] = [];
  const checkedKeys = new Set<string>();

  for (const target of allTargets) {
    checkedKeys.add(`${target.kind}:${target.ratingKey}:${target.mediaId ?? ''}`);
    const issue = await probeSingleTarget(target, settings, client, true);
    if (issue) foundIssues.push(issue);
  }

  // Update persisted deep-probe issues and un-dismiss explicitly re-tested items
  const job = getJob();
  job.dismissedKeys = (job.dismissedKeys || []).filter((k) => !checkedKeys.has(k));
  const retained = job.issues.filter((existing) => !checkedKeys.has(issueTargetKey(existing)));
  job.issues = [...retained, ...foundIssues];
  const merged = mergeIssuesWithSnapshot(snap, job.issues, job.dismissedKeys);
  job.unplayableCount = merged.filter((i) => i.severity === 'unplayable').length;
  job.warningCount = merged.filter((i) => i.severity === 'warning').length;
  job.dismissedCount = job.dismissedKeys.length;
  saveHealthCheckState(job);

  return {
    ok: foundIssues.length === 0,
    issues: foundIssues,
    checkedAt: new Date().toISOString(),
  };
}

export async function dismissPlaybackIssue(params: {
  kind?: 'item' | 'media';
  ratingKey: string;
  mediaId?: string;
}): Promise<PlaybackCheckStatus> {
  const job = getJob();
  const keysToDismiss = new Set<string>();

  if (params.kind) {
    keysToDismiss.add(`${params.kind}:${params.ratingKey}:${params.mediaId ?? ''}`);
  } else {
    keysToDismiss.add(`item:${params.ratingKey}:`);
    if (params.mediaId) {
      keysToDismiss.add(`media:${params.ratingKey}:${params.mediaId}`);
    }
    for (const issue of job.issues) {
      if (issue.ratingKey === params.ratingKey && (!params.mediaId || issue.mediaId === params.mediaId)) {
        keysToDismiss.add(issueTargetKey(issue));
      }
    }
  }

  const nextDismissed = new Set(job.dismissedKeys || []);
  for (const k of keysToDismiss) nextDismissed.add(k);
  job.dismissedKeys = Array.from(nextDismissed);
  job.issues = job.issues.filter((existing) => !keysToDismiss.has(issueTargetKey(existing)));

  const settings = loadSettings();
  if (isConfigured(settings)) {
    const snap = await getSnapshot();
    const merged = mergeIssuesWithSnapshot(snap, job.issues, job.dismissedKeys);
    job.unplayableCount = merged.filter((i) => i.severity === 'unplayable').length;
    job.warningCount = merged.filter((i) => i.severity === 'warning').length;
  }
  job.dismissedCount = job.dismissedKeys.length;
  saveHealthCheckState(job);
  return getPlaybackCheckStatus();
}

export async function restoreDismissedPlaybackIssues(): Promise<PlaybackCheckStatus> {
  const job = getJob();
  job.dismissedKeys = [];
  job.dismissedCount = 0;

  const settings = loadSettings();
  if (isConfigured(settings)) {
    const snap = await getSnapshot();
    const merged = mergeIssuesWithSnapshot(snap, job.issues, []);
    job.unplayableCount = merged.filter((i) => i.severity === 'unplayable').length;
    job.warningCount = merged.filter((i) => i.severity === 'warning').length;
  }
  saveHealthCheckState(job);
  return getPlaybackCheckStatus();
}
