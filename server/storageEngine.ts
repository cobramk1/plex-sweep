import fs from 'fs';
import path from 'path';
import type {
  DriveStorageBreakdown,
  DuplicateGroup,
  EpisodeItem,
  MediaItem,
  MediaVersion,
} from '../shared/types';

const COMMON_MOUNT_PARENTS = new Set([
  'mnt',
  'media',
  'srv',
  'drives',
  'disks',
  'storage',
  'pool',
  'zfs',
  'data',
  'share',
  'shares',
]);

const NESTED_SHARE_PARENTS = new Set(['user', 'user0', 'remotes', 'disks']);

export function extractDriveRoot(rawPath: string): string {
  const filePath = (rawPath || '').trim();
  if (!filePath) return 'Unknown';

  // Windows drive letter: D:\Movies\... or D:/Movies/...
  const winMatch = filePath.match(/^([A-Za-z]):[\\/]/);
  if (winMatch) {
    return `${winMatch[1].toUpperCase()}:\\`;
  }

  // UNC share: \\server\share\...
  const uncMatch = filePath.match(/^\\\\([^\\]+)\\([^\\]+)/);
  if (uncMatch) {
    return `\\\\${uncMatch[1]}\\${uncMatch[2]}`;
  }

  if (filePath.startsWith('/')) {
    const segments = filePath.split('/').filter(Boolean);
    if (segments.length === 0) return '/';

    // Synology / QNAP shared folders: /volume1/video/... -> /volume1/video
    if (/^volume\d+$/i.test(segments[0])) {
      return segments.length >= 2 ? `/${segments[0]}/${segments[1]}` : `/${segments[0]}`;
    }

    // macOS volumes: /Volumes/DiskName/... -> /Volumes/DiskName
    if (segments[0] === 'Volumes' && segments.length >= 2) {
      return `/Volumes/${segments[1]}`;
    }

    // Linux desktop automounts: /run/media/user/DiskName/... -> /run/media/user/DiskName
    if (segments[0] === 'run' && segments[1] === 'media' && segments.length >= 4) {
      return `/run/media/${segments[2]}/${segments[3]}`;
    }

    // Unraid nested shares: /mnt/user/<share>/..., /mnt/user0/<share>/..., /mnt/remotes/<share>/..., /mnt/disks/<share>/...
    if (
      segments[0].toLowerCase() === 'mnt' &&
      segments.length >= 3 &&
      NESTED_SHARE_PARENTS.has(segments[1].toLowerCase())
    ) {
      return `/${segments[0]}/${segments[1]}/${segments[2]}`;
    }

    // Common Linux mount parents: /mnt/disk1/Movies/... -> /mnt/disk1
    if (COMMON_MOUNT_PARENTS.has(segments[0].toLowerCase()) && segments.length >= 2) {
      return `/${segments[0]}/${segments[1]}`;
    }

    // Fallback for other POSIX paths: /movies/foo.mkv -> /movies
    return `/${segments[0]}`;
  }

  return 'Unknown';
}

const ACRONYMS = new Set(['4k', 'tv', 'nas', 'uhd', 'hd', 'hdr', 'ssd', 'hdd', 'usb', 'dvd', 'san']);

function looksLikeUuid(name: string): boolean {
  return (
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(name) ||
    /^[0-9a-f]{16,}$/i.test(name)
  );
}

export function formatShareLabel(driveRoot: string, libraries?: string[]): string {
  if (driveRoot === 'Unknown' || driveRoot === '/') return driveRoot;
  if (/^[A-Z]:\\$/.test(driveRoot)) return `Drive ${driveRoot.slice(0, 1)}`;
  const cleaned = driveRoot.replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  let rawName = parts[parts.length - 1] || driveRoot;

  // OpenMediaVault / Linux by-label mount: /srv/dev-disk-by-label-MediaVault
  const byLabelMatch = rawName.match(/^dev-disk-by-label-(.+)$/i);
  if (byLabelMatch && byLabelMatch[1]) {
    rawName = byLabelMatch[1];
  } else {
    // OpenMediaVault / Linux by-uuid mount: /srv/dev-disk-by-uuid-b67119f1-... or NTFS serial 42F0439FF04397D5
    const byUuidMatch = rawName.match(/^dev-disk-by-uuid-(.+)$/i);
    if (byUuidMatch && byUuidMatch[1]) {
      const shortId = byUuidMatch[1].replace(/-/g, '').slice(0, 6);
      if (libraries && libraries.length > 0) {
        return `${libraries.join(' & ')} (${shortId})`;
      }
      return `Disk ${shortId}`;
    }
  }

  if (looksLikeUuid(rawName) && libraries && libraries.length > 0) {
    return libraries.join(' & ');
  }

  // Replace underscores/hyphens with spaces and separate trailing digits (e.g. disk1 -> disk 1)
  const spaced = rawName
    .replace(/[-_]+/g, ' ')
    .replace(/([A-Za-z])(\d+)/g, '$1 $2')
    .replace(/\s+/g, ' ')
    .trim();

  if (!spaced) return rawName;

  return spaced
    .split(' ')
    .map((word) => {
      const lower = word.toLowerCase();
      if (ACRONYMS.has(lower)) return lower.toUpperCase();
      if (/^\d+$/.test(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

export function probeDiskSpace(
  driveRoot: string,
  hostFsPrefix?: string
): { total: number; used: number; free: number } | null {
  if (!driveRoot || driveRoot === 'Unknown') return null;
  if (!driveRoot.startsWith('/') && !/^[A-Za-z]:\\/.test(driveRoot)) return null;

  const prefix = (hostFsPrefix ?? process.env.HOST_FS_PREFIX ?? '').trim().replace(/\/+$/, '');
  const candidates: string[] = [driveRoot];

  if (driveRoot.startsWith('/')) {
    if (prefix) {
      candidates.push(path.posix.join(prefix, driveRoot));
    }
    if (prefix !== '/host') {
      candidates.push(path.posix.join('/host', driveRoot));
    }
  }

  for (const candidate of candidates) {
    try {
      if (!fs.existsSync(candidate)) continue;
      const stat = fs.statfsSync(candidate);
      const bsize = Number(stat.bsize);
      const total = Number(stat.blocks) * bsize;
      const free = Number(stat.bavail) * bsize;
      const bfreeBytes = Number(stat.bfree) * bsize;
      if (!Number.isFinite(total) || total <= 0) continue;
      const used = Math.max(0, total - bfreeBytes);
      return { total, used, free };
    } catch {
      continue;
    }
  }

  return null;
}

interface DriveAccumulator {
  driveRoot: string;
  label: string;
  plexBytes: number;
  movieBytes: number;
  showBytes: number;
  reclaimableBytes: number;
  fileCount: number;
  movieFileCount: number;
  episodeFileCount: number;
  duplicateFileCount: number;
  libraries: Set<string>;
}

function getOrCreateDrive(map: Map<string, DriveAccumulator>, driveRoot: string): DriveAccumulator {
  const existing = map.get(driveRoot);
  if (existing) return existing;
  const created: DriveAccumulator = {
    driveRoot,
    label: formatShareLabel(driveRoot),
    plexBytes: 0,
    movieBytes: 0,
    showBytes: 0,
    reclaimableBytes: 0,
    fileCount: 0,
    movieFileCount: 0,
    episodeFileCount: 0,
    duplicateFileCount: 0,
    libraries: new Set<string>(),
  };
  map.set(driveRoot, created);
  return created;
}

function forEachVersionFile(
  version: MediaVersion,
  cb: (filePath: string, size: number) => void
): void {
  const validParts = (version.parts || []).filter((p) => Boolean(p.file && p.file.trim()));
  if (validParts.length > 0) {
    for (const part of validParts) {
      cb(part.file, Number(part.size || 0));
    }
    return;
  }
  cb(version.filePath || '', Number(version.size || 0));
}

function demoDiskCapacityFor(driveRoot: string, plexBytes: number): {
  total: number;
  used: number;
  free: number;
} {
  const TB = 1024 * 1024 * 1024 * 1024;
  // Deterministic friendly capacities for Demo Mode preview bars
  const lower = driveRoot.toLowerCase();
  let total = Math.max(2 * TB, Math.ceil((plexBytes * 2.5) / TB) * TB);
  let overheadRatio = 0.28;
  if (lower.includes('4k')) {
    total = Math.max(1 * TB, Math.ceil((plexBytes * 3.1) / (512 * 1024 * 1024 * 1024)) * (512 * 1024 * 1024 * 1024));
    overheadRatio = 0.44;
  } else if (lower.includes('tv')) {
    total = Math.max(1 * TB, Math.ceil((plexBytes * 4.2) / (512 * 1024 * 1024 * 1024)) * (512 * 1024 * 1024 * 1024));
    overheadRatio = 0.52;
  } else if (lower.includes('movies')) {
    total = Math.max(512 * 1024 * 1024 * 1024, Math.ceil((plexBytes * 5.0) / (512 * 1024 * 1024 * 1024)) * (512 * 1024 * 1024 * 1024));
    overheadRatio = 0.36;
  }
  const used = Math.min(total, Math.round(plexBytes + total * overheadRatio));
  const free = Math.max(0, total - used);
  return { total, used, free };
}

export function computeDriveBreakdown(
  movies: MediaItem[],
  episodesByShowKey: Map<string, EpisodeItem[]>,
  duplicates: DuplicateGroup[],
  options?: {
    probeHostFs?: boolean;
    demoMode?: boolean;
    extraDrivePaths?: string[];
    driveLabels?: Record<string, string>;
    hostFsPrefix?: string;
  }
): DriveStorageBreakdown[] {
  const driveMap = new Map<string, DriveAccumulator>();

  // Optional configured drive paths so mounted drives without Plex files yet can appear
  const envPaths =
    options?.extraDrivePaths ??
    (process.env.DRIVE_PATHS
      ? process.env.DRIVE_PATHS.split(',').map((s) => s.trim()).filter(Boolean)
      : []);
  for (const p of envPaths) {
    getOrCreateDrive(driveMap, p);
  }

  for (const movie of movies) {
    for (const version of movie.media) {
      forEachVersionFile(version, (filePath, size) => {
        const root = extractDriveRoot(filePath);
        const acc = getOrCreateDrive(driveMap, root);
        acc.plexBytes += size;
        acc.movieBytes += size;
        acc.fileCount += 1;
        acc.movieFileCount += 1;
        if (movie.libraryTitle) acc.libraries.add(movie.libraryTitle);
      });
    }
  }

  for (const episodes of episodesByShowKey.values()) {
    for (const ep of episodes) {
      for (const version of ep.media) {
        forEachVersionFile(version, (filePath, size) => {
          const root = extractDriveRoot(filePath);
          const acc = getOrCreateDrive(driveMap, root);
          acc.plexBytes += size;
          acc.showBytes += size;
          acc.fileCount += 1;
          acc.episodeFileCount += 1;
          if (ep.libraryTitle) acc.libraries.add(ep.libraryTitle);
        });
      }
    }
  }

  // Attribute reclaimable duplicate bytes to the drive where each redundant copy lives
  for (const group of duplicates) {
    for (const entry of group.entries) {
      if (entry.isRecommendedKeep) continue;

      if (entry.mediaType === 'show' && entry.kind === 'item') {
        const showEps = episodesByShowKey.get(entry.ratingKey) || [];
        if (showEps.length > 0) {
          for (const ep of showEps) {
            for (const version of ep.media) {
              forEachVersionFile(version, (filePath, size) => {
                const root = extractDriveRoot(filePath);
                const acc = getOrCreateDrive(driveMap, root);
                acc.reclaimableBytes += size;
                acc.duplicateFileCount += 1;
              });
            }
          }
          continue;
        }
      }

      const root = extractDriveRoot(entry.filePath);
      const acc = getOrCreateDrive(driveMap, root);
      acc.reclaimableBytes += entry.size || 0;
      acc.duplicateFileCount += 1;
    }
  }

  const probeHostFs = options?.probeHostFs ?? !options?.demoMode;
  const demoMode = Boolean(options?.demoMode);

  return Array.from(driveMap.values())
    .map((acc): DriveStorageBreakdown => {
      const libraries = Array.from(acc.libraries).sort((a, b) => a.localeCompare(b));
      const customLabel = options?.driveLabels?.[acc.driveRoot]?.trim() || undefined;
      const item: DriveStorageBreakdown = {
        driveRoot: acc.driveRoot,
        label: customLabel || formatShareLabel(acc.driveRoot, libraries),
        customLabel,
        plexBytes: acc.plexBytes,
        movieBytes: acc.movieBytes,
        showBytes: acc.showBytes,
        reclaimableBytes: acc.reclaimableBytes,
        fileCount: acc.fileCount,
        movieFileCount: acc.movieFileCount,
        episodeFileCount: acc.episodeFileCount,
        duplicateFileCount: acc.duplicateFileCount,
        libraries,
      };

      if (demoMode && acc.driveRoot !== 'Unknown') {
        const sim = demoDiskCapacityFor(acc.driveRoot, acc.plexBytes);
        item.diskTotalBytes = sim.total;
        item.diskUsedBytes = sim.used;
        item.diskFreeBytes = sim.free;
        item.diskStatsSource = 'demo';
      } else if (probeHostFs) {
        const real = probeDiskSpace(acc.driveRoot, options?.hostFsPrefix);
        if (real) {
          item.diskTotalBytes = real.total;
          item.diskUsedBytes = real.used;
          item.diskFreeBytes = real.free;
          item.diskStatsSource = 'host';
        }
      }

      return item;
    })
    .sort((a, b) => b.plexBytes - a.plexBytes || a.driveRoot.localeCompare(b.driveRoot));
}
