import type {
  DuplicateEntry,
  DuplicateGroup,
  DuplicateKeepRule,
  EpisodeItem,
  MediaItem,
  MediaVersion,
} from '../shared/types';

export function resolutionRank(res?: string, height?: number): number {
  const normalized = (res || '').toLowerCase().trim();
  if (normalized === '4k' || normalized === '2160' || normalized === '2160p' || (height && height >= 2000)) {
    return 5;
  }
  if (normalized === '1080' || normalized === '1080p' || (height && height >= 1000)) {
    return 4;
  }
  if (normalized === '720' || normalized === '720p' || (height && height >= 680)) {
    return 3;
  }
  if (normalized === '576' || normalized === '576p' || normalized === '480' || normalized === '480p' || normalized === 'sd' || (height && height >= 400)) {
    return 2;
  }
  return 1;
}

export function formatResolutionLabel(res?: string, height?: number): string {
  const rank = resolutionRank(res, height);
  if (rank === 5) return '4K';
  if (rank === 4) return '1080p';
  if (rank === 3) return '720p';
  if (rank === 2) {
    const normalized = (res || '').toLowerCase();
    if (normalized === '576' || normalized === '576p') return '576p';
    if (normalized === '480' || normalized === '480p') return '480p';
    return 'SD';
  }
  return res ? res.toUpperCase() : 'Unknown';
}

export function computeQualityScore(
  version: Pick<
    MediaVersion,
    'videoResolution' | 'height' | 'bitrate' | 'audioChannels' | 'videoCodec' | 'size'
  >
): number {
  const resRank = resolutionRank(version.videoResolution, version.height);
  const bitrateScore = Math.min(Math.round((version.bitrate || 0) / 100), 999);
  const audioScore = Math.min((version.audioChannels || 0) * 10, 99);
  const codec = (version.videoCodec || '').toLowerCase();
  const codecBonus = codec.includes('av1') ? 15 : codec.includes('hevc') || codec.includes('h265') || codec.includes('x265') ? 10 : 0;
  const sizeGbScore = Math.min(Math.round((version.size || 0) / (1024 * 1024 * 1024)), 999);

  // Hierarchical deterministic score: resolution dominates, then bitrate, audio, codec, size.
  return resRank * 1_000_000 + bitrateScore * 1_000 + (audioScore + codecBonus) * 10 + Math.min(sizeGbScore, 9);
}

export function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .replace(/^(the|a|an)\s+/i, '')
    .replace(/[’'`]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function getPreferredGuid(guids: string[]): string | null {
  if (!guids || guids.length === 0) return null;
  const prefixes = ['tmdb://', 'imdb://', 'tvdb://'];
  for (const prefix of prefixes) {
    const match = guids.find((g) => g.toLowerCase().startsWith(prefix));
    if (match) return match.toLowerCase();
  }
  return guids[0]?.toLowerCase() || null;
}

function makeItemGroupKey(item: { title: string; year?: number; guids: string[] }): string {
  const guid = getPreferredGuid(item.guids);
  if (guid) return `guid:${guid}`;
  return `title:${normalizeTitle(item.title)}:${item.year ?? 'na'}`;
}

function versionToDuplicateEntry(
  mediaType: 'movie' | 'episode',
  title: string,
  version: MediaVersion,
  options: {
    kind: 'media' | 'item';
    year?: number;
    thumb?: string;
    subtitle?: string;
  }
): DuplicateEntry {
  return {
    id: `${options.kind}:${version.ratingKey}:${options.kind === 'media' ? version.id : ''}`,
    kind: options.kind,
    ratingKey: version.ratingKey,
    mediaId: options.kind === 'media' ? version.id : undefined,
    mediaType,
    title,
    subtitle: options.subtitle,
    year: options.year,
    thumb: options.thumb,
    libraryKey: version.libraryKey,
    libraryTitle: version.libraryTitle,
    filePath: version.filePath,
    size: version.size,
    videoResolution: formatResolutionLabel(version.videoResolution, version.height),
    videoCodec: version.videoCodec,
    audioCodec: version.audioCodec,
    audioChannels: version.audioChannels,
    bitrate: version.bitrate,
    container: version.container,
    addedAt: version.addedAt,
    qualityScore: version.qualityScore || computeQualityScore(version),
    isRecommendedKeep: false,
  };
}

function finalizeGroup(
  base: Omit<DuplicateGroup, 'totalSize' | 'reclaimableSize'>
): DuplicateGroup {
  const entries = [...base.entries].sort((a, b) => {
    if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
    if (b.size !== a.size) return b.size - a.size;
    return (b.addedAt || 0) - (a.addedAt || 0);
  });

  if (entries.length > 0) {
    entries[0] = { ...entries[0], isRecommendedKeep: true };
    for (let i = 1; i < entries.length; i++) {
      entries[i] = { ...entries[i], isRecommendedKeep: false };
    }
  }

  const totalSize = entries.reduce((sum, e) => sum + e.size, 0);
  const keepSize = entries[0]?.size ?? 0;
  const reclaimableSize = Math.max(0, totalSize - keepSize);

  return {
    ...base,
    entries,
    totalSize,
    reclaimableSize,
  };
}

export function findMovieDuplicates(movies: MediaItem[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];
  const handledRatingKeys = new Set<string>();

  // First group split/unmerged items by external GUID or normalized title + year
  const buckets = new Map<string, MediaItem[]>();
  const secondaryBuckets = new Map<string, MediaItem[]>();

  for (const movie of movies) {
    const key = makeItemGroupKey(movie);
    const list = buckets.get(key) || [];
    list.push(movie);
    buckets.set(key, list);

    const titleKey = `title:${normalizeTitle(movie.title)}:${movie.year ?? 'na'}`;
    const tList = secondaryBuckets.get(titleKey) || [];
    tList.push(movie);
    secondaryBuckets.set(titleKey, tList);
  }

  // Merge GUID-less or differing-GUID title+year collisions into unified buckets
  const mergedClusters: MediaItem[][] = [];
  const visited = new Set<string>();

  for (const movie of movies) {
    if (visited.has(movie.ratingKey)) continue;
    const clusterMap = new Map<string, MediaItem>();
    const queue: MediaItem[] = [movie];

    while (queue.length > 0) {
      const current = queue.shift()!;
      if (visited.has(current.ratingKey)) continue;
      visited.add(current.ratingKey);
      clusterMap.set(current.ratingKey, current);

      const gKey = makeItemGroupKey(current);
      const tKey = `title:${normalizeTitle(current.title)}:${current.year ?? 'na'}`;
      for (const candidate of [...(buckets.get(gKey) || []), ...(secondaryBuckets.get(tKey) || [])]) {
        if (!visited.has(candidate.ratingKey)) {
          queue.push(candidate);
        }
      }
    }

    mergedClusters.push(Array.from(clusterMap.values()));
  }

  for (const cluster of mergedClusters) {
    if (cluster.length > 1) {
      const representative = cluster[0];
      const entries: DuplicateEntry[] = [];

      for (const movie of cluster) {
        handledRatingKeys.add(movie.ratingKey);
        if (movie.media.length > 1) {
          for (const version of movie.media) {
            entries.push(
              versionToDuplicateEntry('movie', movie.title, version, {
                kind: 'media',
                year: movie.year,
                thumb: movie.thumb,
                subtitle: `${movie.libraryTitle} • Split entry`,
              })
            );
          }
        } else if (movie.media.length === 1) {
          entries.push(
            versionToDuplicateEntry('movie', movie.title, movie.media[0], {
              kind: 'item',
              year: movie.year,
              thumb: movie.thumb,
              subtitle: movie.libraryTitle,
            })
          );
        } else {
          entries.push({
            id: `item:${movie.ratingKey}:`,
            kind: 'item',
            ratingKey: movie.ratingKey,
            mediaType: 'movie',
            title: movie.title,
            subtitle: movie.libraryTitle,
            year: movie.year,
            thumb: movie.thumb,
            libraryKey: movie.libraryKey,
            libraryTitle: movie.libraryTitle,
            filePath: '',
            size: movie.totalSize,
            videoResolution: movie.highestResolution,
            addedAt: movie.addedAt,
            qualityScore: 0,
            isRecommendedKeep: false,
          });
        }
      }

      const uniqueLibraries = new Set(cluster.map((m) => m.libraryKey));
      const sameGuid =
        cluster.every((m) => getPreferredGuid(m.guids)) &&
        new Set(cluster.map((m) => getPreferredGuid(m.guids))).size === 1;
      const reason =
        uniqueLibraries.size > 1
          ? `Found across ${uniqueLibraries.size} libraries`
          : sameGuid
            ? 'Unmerged duplicate entries (same metadata ID)'
            : 'Unmerged duplicate entries (matching title & year)';

      groups.push(
        finalizeGroup({
          groupId: `movie-split-${cluster.map((m) => m.ratingKey).sort().join('-')}`,
          kind: 'split-item',
          mediaType: 'movie',
          title: representative.title,
          year: representative.year,
          thumb: representative.thumb,
          reason,
          entries,
        })
      );
      continue;
    }

    const single = cluster[0];
    if (single.media.length > 1) {
      handledRatingKeys.add(single.ratingKey);
      const entries = single.media.map((version) =>
        versionToDuplicateEntry('movie', single.title, version, {
          kind: 'media',
          year: single.year,
          thumb: single.thumb,
          subtitle: single.libraryTitle,
        })
      );

      groups.push(
        finalizeGroup({
          groupId: `movie-multi-${single.ratingKey}`,
          kind: 'multi-version',
          mediaType: 'movie',
          title: single.title,
          year: single.year,
          thumb: single.thumb,
          reason: `${single.media.length} merged versions in Plex`,
          entries,
        })
      );
    }
  }

  return groups.sort((a, b) => b.reclaimableSize - a.reclaimableSize);
}

export function findShowDuplicates(
  shows: MediaItem[],
  episodesByShowKey: Map<string, EpisodeItem[]>
): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];

  // 1. Unmerged / Split TV Shows
  const showBuckets = new Map<string, MediaItem[]>();
  for (const show of shows) {
    const key = makeItemGroupKey(show);
    const list = showBuckets.get(key) || [];
    list.push(show);
    showBuckets.set(key, list);
  }

  for (const cluster of showBuckets.values()) {
    if (cluster.length <= 1) continue;
    const representative = cluster[0];
    const entries: DuplicateEntry[] = cluster.map((show) => ({
      id: `item:${show.ratingKey}:`,
      kind: 'item',
      ratingKey: show.ratingKey,
      mediaType: 'show',
      title: show.title,
      subtitle: `${show.leafCount ?? 0} episodes • ${show.libraryTitle}`,
      year: show.year,
      thumb: show.thumb,
      libraryKey: show.libraryKey,
      libraryTitle: show.libraryTitle,
      filePath: `${show.libraryTitle} / ${show.title} (${show.year ?? 'n/a'})`,
      size: show.totalSize,
      videoResolution: show.highestResolution || 'Series',
      addedAt: show.addedAt,
      // Prefer more complete series, then larger total disk size
      qualityScore: (show.leafCount ?? 0) * 100_000 + Math.round(show.totalSize / (1024 * 1024)),
      isRecommendedKeep: false,
    }));

    const uniqueLibs = new Set(cluster.map((s) => s.libraryKey));
    groups.push(
      finalizeGroup({
        groupId: `show-split-${cluster.map((s) => s.ratingKey).sort().join('-')}`,
        kind: 'split-item',
        mediaType: 'show',
        title: representative.title,
        showTitle: representative.title,
        year: representative.year,
        thumb: representative.thumb,
        reason:
          uniqueLibs.size > 1
            ? `Split TV show across ${uniqueLibs.size} libraries`
            : `${cluster.length} separate entries for the same TV show`,
        entries,
      })
    );
  }

  // 2. Duplicate Episodes (multi-version or split episodes matching show + season + episode)
  const allEpisodes: EpisodeItem[] = [];
  for (const list of episodesByShowKey.values()) {
    allEpisodes.push(...list);
  }

  const episodeBuckets = new Map<string, EpisodeItem[]>();
  for (const ep of allEpisodes) {
    const showKey = normalizeTitle(ep.showTitle);
    const epKey = `${showKey}::S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')}`;
    const list = episodeBuckets.get(epKey) || [];
    list.push(ep);
    episodeBuckets.set(epKey, list);
  }

  for (const [epKey, cluster] of episodeBuckets.entries()) {
    const totalMediaCopies = cluster.reduce((sum, ep) => sum + Math.max(ep.media.length, 1), 0);
    if (totalMediaCopies <= 1) continue;

    const rep = cluster[0];
    const epCode = `S${String(rep.seasonNumber).padStart(2, '0')}E${String(rep.episodeNumber).padStart(2, '0')}`;
    const displayTitle = `${rep.showTitle} — ${epCode} ${rep.title}`;
    const entries: DuplicateEntry[] = [];

    for (const ep of cluster) {
      if (ep.media.length > 1) {
        for (const version of ep.media) {
          entries.push(
            versionToDuplicateEntry('episode', displayTitle, version, {
              kind: 'media',
              year: ep.showYear,
              thumb: ep.showThumb || ep.thumb,
              subtitle: `${ep.libraryTitle} • ${epCode}`,
            })
          );
        }
      } else if (ep.media.length === 1) {
        entries.push(
          versionToDuplicateEntry('episode', displayTitle, ep.media[0], {
            kind: cluster.length > 1 ? 'item' : 'media',
            year: ep.showYear,
            thumb: ep.showThumb || ep.thumb,
            subtitle: `${ep.libraryTitle} • ${epCode}`,
          })
        );
      }
    }

    if (entries.length <= 1) continue;

    groups.push(
      finalizeGroup({
        groupId: `ep-${cluster.length > 1 ? 'split' : 'multi'}-${epKey.replace(/[^a-z0-9]+/gi, '-')}`,
        kind: cluster.length > 1 ? 'split-item' : 'multi-version',
        mediaType: 'episode',
        title: displayTitle,
        showTitle: rep.showTitle,
        seasonNumber: rep.seasonNumber,
        episodeNumber: rep.episodeNumber,
        year: rep.showYear,
        thumb: rep.showThumb || rep.thumb,
        reason:
          cluster.length > 1
            ? `${cluster.length} separate episode entries for ${epCode}`
            : `${entries.length} merged versions for ${epCode}`,
        entries,
      })
    );
  }

  return groups.sort((a, b) => b.reclaimableSize - a.reclaimableSize);
}

/**
 * Selects redundant entries across duplicate groups according to `rule`,
 * always leaving at least one copy unselected per group.
 */
export function selectDuplicatesByRule(
  groups: DuplicateGroup[],
  rule: DuplicateKeepRule
): DuplicateEntry[] {
  const toDelete: DuplicateEntry[] = [];

  for (const group of groups) {
    if (group.entries.length <= 1) continue;

    const sorted = [...group.entries].sort((a, b) => {
      switch (rule) {
        case 'keep_best_quality':
          if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
          return b.size - a.size;
        case 'keep_largest':
          if (b.size !== a.size) return b.size - a.size;
          return b.qualityScore - a.qualityScore;
        case 'keep_smallest':
          if (a.size !== b.size) return a.size - b.size;
          return b.qualityScore - a.qualityScore;
        case 'keep_newest':
          if ((b.addedAt || 0) !== (a.addedAt || 0)) return (b.addedAt || 0) - (a.addedAt || 0);
          return b.qualityScore - a.qualityScore;
      }
    });

    // Keep index 0, mark the rest for deletion
    for (let i = 1; i < sorted.length; i++) {
      toDelete.push(sorted[i]);
    }
  }

  return toDelete;
}
