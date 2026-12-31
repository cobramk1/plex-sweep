import path from 'path';
import type {
  EpisodeItem,
  MediaItem,
  MediaVersion,
  PlaybackIssue,
  PlaybackIssueCode,
  PlaybackIssueSeverity,
} from '../shared/types';

const UNSUPPORTED_EXTENSIONS = new Set(['.iso', '.img', '.rar', '.zip', '.7z', '.bin', '.nrg']);

const MP4_ATOMS = new Set(['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot', 'uuid']);

export interface HeaderCheckResult {
  ok: boolean;
  code?: PlaybackIssueCode;
  reason?: string;
}

export function formatRuntimeMs(ms: number): string {
  const totalSeconds = Math.max(0, Math.round(ms / 1000));
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  if (hours > 0) {
    return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  }
  if (minutes >= 10) {
    return `${minutes}m`;
  }
  if (minutes > 0) {
    return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  }
  return `${seconds}s`;
}

export function getFileDurationMs(version: MediaVersion): number | undefined {
  if (version.duration && version.duration > 0) {
    return version.duration;
  }
  const partSum = (version.parts || []).reduce(
    (sum, p) => sum + (p.duration && p.duration > 0 ? p.duration : 0),
    0
  );
  return partSum > 0 ? partSum : undefined;
}

export function evaluateMovieRuntime(
  fileDurationMs: number | undefined,
  posterDurationMs: number | undefined,
  siblingMaxDurationMs?: number
): { severity: PlaybackIssueSeverity; reason: string; expectedDurationMs?: number } | null {
  if (!fileDurationMs || fileDurationMs <= 0) return null;

  const expected = Math.max(posterDurationMs || 0, siblingMaxDurationMs || 0) || undefined;

  if (expected && expected >= 15 * 60_000) {
    if (fileDurationMs < expected * 0.7 && expected - fileDurationMs >= 10 * 60_000) {
      return {
        severity: fileDurationMs < 5 * 60_000 ? 'unplayable' : 'warning',
        expectedDurationMs: expected,
        reason: `Play length (${formatRuntimeMs(fileDurationMs)}) is much shorter than poster runtime (${formatRuntimeMs(expected)}) — likely a truncated file or sample.`,
      };
    }
    if (fileDurationMs > expected * 1.4 && fileDurationMs - expected >= 20 * 60_000) {
      return {
        severity: 'warning',
        expectedDurationMs: expected,
        reason: `Play length (${formatRuntimeMs(fileDurationMs)}) is much longer than poster runtime (${formatRuntimeMs(expected)}) — possible wrong file or bad container timestamps.`,
      };
    }
  } else if (fileDurationMs < 15 * 60_000) {
    return {
      severity: 'warning',
      expectedDurationMs: expected,
      reason: `Very short movie play length (${formatRuntimeMs(fileDurationMs)}) — may be a sample, trailer, or truncated file.`,
    };
  }

  return null;
}

export function inspectVideoHeader(
  buf: Buffer,
  filePath: string,
  container?: string
): HeaderCheckResult {
  if (!buf || buf.length < 16) {
    return {
      ok: false,
      code: 'empty_file',
      reason: `File stream returned only ${buf?.length ?? 0} bytes (expected video header).`,
    };
  }

  // Check if leading bytes are all zeros (often pre-allocated/corrupted sparse files)
  const zeroSampleLen = Math.min(buf.length, 64);
  let allZeros = true;
  for (let i = 0; i < zeroSampleLen; i++) {
    if (buf[i] !== 0) {
      allZeros = false;
      break;
    }
  }
  if (allZeros) {
    return {
      ok: false,
      code: 'corrupt_header',
      reason: 'File begins with null/zero bytes instead of a valid video header.',
    };
  }

  // Check for HTML/XML error payloads accidentally saved as media files
  const asciiPrefix = buf.subarray(0, 32).toString('utf8').trimStart().toLowerCase();
  if (
    asciiPrefix.startsWith('<!doctype') ||
    asciiPrefix.startsWith('<html') ||
    asciiPrefix.startsWith('<head') ||
    asciiPrefix.startsWith('<?xml')
  ) {
    return {
      ok: false,
      code: 'corrupt_header',
      reason: 'File contains HTML/XML text instead of video data.',
    };
  }

  // Check for unextracted archive headers
  if (buf[0] === 0x52 && buf[1] === 0x61 && buf[2] === 0x72 && buf[3] === 0x21) {
    return {
      ok: false,
      code: 'invalid_container',
      reason: 'File appears to be a RAR archive rather than a playable video.',
    };
  }
  if (buf[0] === 0x50 && buf[1] === 0x4b && buf[2] === 0x03 && buf[3] === 0x04) {
    return {
      ok: false,
      code: 'invalid_container',
      reason: 'File appears to be a ZIP archive rather than a playable video.',
    };
  }
  if (buf[0] === 0x37 && buf[1] === 0x7a && buf[2] === 0xbc && buf[3] === 0xaf) {
    return {
      ok: false,
      code: 'invalid_container',
      reason: 'File appears to be a 7-Zip archive rather than a playable video.',
    };
  }
  if (buf[0] === 0x1f && buf[1] === 0x8b) {
    return {
      ok: false,
      code: 'invalid_container',
      reason: 'File appears to be a GZIP archive rather than a playable video.',
    };
  }

  const ext = path.extname(filePath || '').toLowerCase();
  const fmt = (container || '').toLowerCase().trim();

  // MKV / WebM (EBML header: 1A 45 DF A3)
  if (ext === '.mkv' || ext === '.webm' || fmt === 'mkv' || fmt === 'matroska' || fmt === 'webm') {
    const valid = buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3;
    if (!valid) {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid MKV/WebM (EBML) container header — file may be corrupted or truncated.',
      };
    }
    return { ok: true };
  }

  // MP4 / M4V / MOV / 3GP (ISO BMFF atom at bytes 4..7)
  if (
    ext === '.mp4' ||
    ext === '.m4v' ||
    ext === '.mov' ||
    ext === '.3gp' ||
    fmt === 'mp4' ||
    fmt === 'mov' ||
    fmt === '3gp'
  ) {
    const atom = buf.subarray(4, 8).toString('ascii');
    if (!MP4_ATOMS.has(atom)) {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: `Invalid MP4/MOV container header (missing ISO BMFF atom; got "${atom.replace(/[^\x20-\x7e]/g, '?')}").`,
      };
    }
    return { ok: true };
  }

  // AVI (RIFF....AVI )
  if (ext === '.avi' || fmt === 'avi') {
    const riff = buf.subarray(0, 4).toString('ascii');
    const avi = buf.subarray(8, 12).toString('ascii');
    if (riff !== 'RIFF' || avi !== 'AVI ') {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid AVI container header (missing RIFF/AVI signature).',
      };
    }
    return { ok: true };
  }

  // FLV
  if (ext === '.flv' || fmt === 'flv') {
    if (buf.subarray(0, 3).toString('ascii') !== 'FLV') {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid FLV video header.',
      };
    }
    return { ok: true };
  }

  // WMV / ASF
  if (ext === '.wmv' || ext === '.asf' || fmt === 'asf') {
    const valid = buf[0] === 0x30 && buf[1] === 0x26 && buf[2] === 0xb2 && buf[3] === 0x75;
    if (!valid) {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid WMV/ASF container header.',
      };
    }
    return { ok: true };
  }

  // MPEG-TS / M2TS (sync byte 0x47 at offset 0 or 4, or recurring in first 192 bytes)
  if (ext === '.ts' || ext === '.m2ts' || ext === '.mts' || fmt === 'mpegts') {
    const validOffset = buf[0] === 0x47 || buf[4] === 0x47;
    if (!validOffset) {
      let foundStride = false;
      for (let i = 0; i < Math.min(buf.length, 192); i++) {
        if (buf[i] === 0x47 && i + 188 < buf.length && buf[i + 188] === 0x47) {
          foundStride = true;
          break;
        }
      }
      if (!foundStride) {
        return {
          ok: false,
          code: 'corrupt_header',
          reason: 'Invalid MPEG-TS stream header (missing 0x47 sync byte).',
        };
      }
    }
    return { ok: true };
  }

  // MPEG PS / VOB / MPG (start codes 00 00 01 BA/B3/E0/BB)
  if (
    ext === '.mpg' ||
    ext === '.mpeg' ||
    ext === '.vob' ||
    ext === '.m2v' ||
    fmt === 'mpeg'
  ) {
    const validStart =
      buf[0] === 0x00 &&
      buf[1] === 0x00 &&
      buf[2] === 0x01 &&
      (buf[3] === 0xba || buf[3] === 0xb3 || buf[3] === 0xe0 || buf[3] === 0xbb);
    if (!validStart) {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid MPEG/VOB container header (missing pack/sequence start code).',
      };
    }
    return { ok: true };
  }

  // OGG / OGV / OGM (OggS)
  if (ext === '.ogg' || ext === '.ogv' || ext === '.ogm' || fmt === 'ogg' || fmt === 'ogm') {
    if (buf.subarray(0, 4).toString('ascii') !== 'OggS') {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid OGG/OGM container header (missing OggS signature).',
      };
    }
    return { ok: true };
  }

  // Windows Recorded TV Show (.wtv)
  if (ext === '.wtv' || fmt === 'wtv') {
    const wtvMagic = [0xb7, 0xd8, 0x00, 0x20, 0x37, 0x49, 0xda, 0x11];
    const valid = wtvMagic.every((b, i) => buf[i] === b);
    if (!valid) {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid WTV container header.',
      };
    }
    return { ok: true };
  }

  // RealMedia (.rm / .rmvb)
  if (ext === '.rm' || ext === '.rmvb' || fmt === 'rm' || fmt === 'rmvb') {
    if (buf.subarray(0, 4).toString('ascii') !== '.RMF') {
      return {
        ok: false,
        code: 'corrupt_header',
        reason: 'Invalid RealMedia (.RMF) container header.',
      };
    }
    return { ok: true };
  }

  return { ok: true };
}

function buildIssue(params: {
  kind: 'item' | 'media';
  ratingKey: string;
  mediaId?: string;
  mediaType: 'movie' | 'episode';
  title: string;
  subtitle?: string;
  year?: number;
  thumb?: string;
  libraryKey: string;
  libraryTitle: string;
  version?: MediaVersion;
  videoCodec?: string;
  container?: string;
  fileDurationMs?: number;
  expectedDurationMs?: number;
  severity: PlaybackIssueSeverity;
  code: PlaybackIssueCode;
  reason: string;
  checkedAt: string;
}): PlaybackIssue {
  const id = `${params.kind}:${params.ratingKey}:${params.mediaId ?? ''}:${params.code}`;
  return {
    id,
    kind: params.kind,
    ratingKey: params.ratingKey,
    mediaId: params.mediaId,
    mediaType: params.mediaType,
    title: params.title,
    subtitle: params.subtitle,
    year: params.year,
    thumb: params.thumb,
    libraryKey: params.libraryKey,
    libraryTitle: params.libraryTitle,
    filePath: params.version?.filePath || '',
    size: params.version?.size || 0,
    videoResolution: params.version?.videoResolution || 'Unknown',
    videoCodec: params.version?.videoCodec,
    container: params.version?.container,
    fileDurationMs: params.fileDurationMs,
    expectedDurationMs: params.expectedDurationMs,
    severity: params.severity,
    code: params.code,
    reason: params.reason,
    checkedBy: 'metadata',
    checkedAt: params.checkedAt,
  };
}

function inspectVersionMetadata(
  mediaType: 'movie' | 'episode',
  itemMeta: {
    ratingKey: string;
    title: string;
    subtitle?: string;
    year?: number;
    thumb?: string;
    libraryKey: string;
    libraryTitle: string;
  },
  version: MediaVersion,
  hasMultipleVersions: boolean,
  checkedAt: string,
  posterDurationMs?: number,
  siblingMaxDurationMs?: number
): PlaybackIssue | null {
  const kind: 'item' | 'media' = hasMultipleVersions ? 'media' : 'item';
  const mediaId = hasMultipleVersions ? version.id : undefined;

  const missingPart = version.parts.find((p) => p.exists === false);
  if (missingPart) {
    return buildIssue({
      ...itemMeta,
      mediaType,
      kind,
      mediaId,
      version,
      severity: 'unplayable',
      code: 'missing_file',
      reason: 'File is marked missing or unavailable by Plex.',
      checkedAt,
    });
  }

  const inaccessiblePart = version.parts.find((p) => p.accessible === false);
  if (inaccessiblePart) {
    return buildIssue({
      ...itemMeta,
      mediaType,
      kind,
      mediaId,
      version,
      severity: 'unplayable',
      code: 'inaccessible',
      reason: 'File is marked inaccessible by Plex (check mount/permissions).',
      checkedAt,
    });
  }

  const hasEmptyPart = version.parts.some((p) => p.size === 0);
  if (version.size === 0 || hasEmptyPart) {
    return buildIssue({
      ...itemMeta,
      mediaType,
      kind,
      mediaId,
      version,
      severity: 'unplayable',
      code: 'empty_file',
      reason: '0-byte empty media file — cannot be played.',
      checkedAt,
    });
  }

  const ext = path.extname(version.filePath || '').toLowerCase();
  if (UNSUPPORTED_EXTENSIONS.has(ext)) {
    return buildIssue({
      ...itemMeta,
      mediaType,
      kind,
      mediaId,
      version,
      severity: 'unplayable',
      code: 'unsupported_format',
      reason: `Unsupported disc/archive format (${ext}) — Plex cannot play this directly.`,
      checkedAt,
    });
  }

  if (!version.videoCodec && (!version.duration || version.duration === 0)) {
    return buildIssue({
      ...itemMeta,
      mediaType,
      kind,
      mediaId,
      version,
      severity: 'warning',
      code: 'unanalyzed',
      reason: 'Plex has no video codec or duration metadata — file may be corrupt or unanalyzed.',
      checkedAt,
    });
  }

  if (mediaType === 'movie') {
    const fileDurationMs = getFileDurationMs(version);
    const runtimeIssue = evaluateMovieRuntime(
      fileDurationMs,
      posterDurationMs,
      siblingMaxDurationMs
    );
    if (runtimeIssue) {
      return buildIssue({
        ...itemMeta,
        mediaType,
        kind,
        mediaId,
        version,
        fileDurationMs,
        expectedDurationMs: runtimeIssue.expectedDurationMs,
        severity: runtimeIssue.severity,
        code: 'runtime_mismatch',
        reason: runtimeIssue.reason,
        checkedAt,
      });
    }
  }

  return null;
}

export function auditMetadataHealth(
  movies: MediaItem[],
  episodesByShowKey: Map<string, EpisodeItem[]>
): PlaybackIssue[] {
  const checkedAt = new Date().toISOString();
  const issues: PlaybackIssue[] = [];

  for (const movie of movies) {
    const meta = {
      ratingKey: movie.ratingKey,
      title: movie.title,
      subtitle: movie.libraryTitle,
      year: movie.year,
      thumb: movie.thumb,
      libraryKey: movie.libraryKey,
      libraryTitle: movie.libraryTitle,
    };

    if (movie.media.length === 0) {
      issues.push(
        buildIssue({
          ...meta,
          mediaType: 'movie',
          kind: 'item',
          severity: 'unplayable',
          code: 'no_media',
          reason: 'No video file attached to this Plex movie entry.',
          checkedAt,
        })
      );
      continue;
    }

    const multi = movie.media.length > 1;
    const siblingMaxDurationMs = Math.max(
      0,
      ...movie.media.map((v) => getFileDurationMs(v) || 0)
    );
    for (const version of movie.media) {
      const issue = inspectVersionMetadata(
        'movie',
        meta,
        version,
        multi,
        checkedAt,
        movie.duration,
        siblingMaxDurationMs
      );
      if (issue) issues.push(issue);
    }
  }

  for (const episodes of episodesByShowKey.values()) {
    for (const ep of episodes) {
      const epCode = `S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')}`;
      const meta = {
        ratingKey: ep.ratingKey,
        title: `${ep.showTitle} — ${epCode} ${ep.title}`,
        subtitle: `${ep.libraryTitle} • ${epCode}`,
        year: ep.showYear,
        thumb: ep.showThumb || ep.thumb,
        libraryKey: ep.libraryKey,
        libraryTitle: ep.libraryTitle,
      };

      if (ep.media.length === 0) {
        issues.push(
          buildIssue({
            ...meta,
            mediaType: 'episode',
            kind: 'item',
            severity: 'unplayable',
            code: 'no_media',
            reason: 'No video file attached to this Plex episode entry.',
            checkedAt,
          })
        );
        continue;
      }

      const multi = ep.media.length > 1;
      for (const version of ep.media) {
        const issue = inspectVersionMetadata('episode', meta, version, multi, checkedAt);
        if (issue) issues.push(issue);
      }
    }
  }

  return issues.sort((a, b) => {
    if (a.severity !== b.severity) return a.severity === 'unplayable' ? -1 : 1;
    return b.size - a.size || a.title.localeCompare(b.title);
  });
}
