import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EpisodeItem, MediaItem, MediaVersion } from '../../shared/types';
import {
  computeQualityScore,
  findMovieDuplicates,
  findShowDuplicates,
  selectDuplicatesByRule,
} from '../duplicateEngine';

const GB = 1024 * 1024 * 1024;

function makeVersion(overrides: Partial<MediaVersion>): MediaVersion {
  const base = {
    id: overrides.id || 'v1',
    ratingKey: overrides.ratingKey || 'r1',
    videoResolution: overrides.videoResolution || '1080p',
    height: overrides.height ?? 1080,
    videoCodec: overrides.videoCodec || 'h264',
    audioCodec: overrides.audioCodec || 'aac',
    audioChannels: overrides.audioChannels ?? 6,
    bitrate: overrides.bitrate ?? 8000,
    container: overrides.container || 'mkv',
    size: overrides.size ?? 8 * GB,
    filePath: overrides.filePath || '/media/movies/test.mkv',
    parts: [],
    addedAt: overrides.addedAt ?? 1700000000,
    libraryKey: overrides.libraryKey || '1',
    libraryTitle: overrides.libraryTitle || 'Movies',
    itemTitle: overrides.itemTitle || 'Test Movie',
    qualityScore: 0,
  };
  base.qualityScore = computeQualityScore(base);
  return base;
}

function makeMovie(overrides: Partial<MediaItem>): MediaItem {
  const media = overrides.media || [makeVersion({ ratingKey: overrides.ratingKey || 'm1' })];
  return {
    ratingKey: overrides.ratingKey || 'm1',
    type: 'movie',
    title: overrides.title || 'Test Movie',
    year: overrides.year ?? 2020,
    viewCount: 0,
    genres: [],
    guids: overrides.guids || [],
    libraryKey: overrides.libraryKey || '1',
    libraryTitle: overrides.libraryTitle || 'Movies',
    totalSize: media.reduce((s, m) => s + m.size, 0),
    highestResolution: media[0]?.videoResolution || '1080p',
    mediaCount: media.length,
    hasDuplicates: media.length > 1,
    media,
  };
}

describe('duplicateEngine', () => {
  it('ranks 4K above 1080p and uses bitrate as tie-breaker', () => {
    const score4k = computeQualityScore({
      videoResolution: '4K',
      height: 2160,
      bitrate: 15000,
      audioChannels: 6,
      videoCodec: 'hevc',
      size: 20 * GB,
    });
    const score1080High = computeQualityScore({
      videoResolution: '1080p',
      height: 1080,
      bitrate: 30000,
      audioChannels: 8,
      videoCodec: 'hevc',
      size: 30 * GB,
    });
    const score1080Low = computeQualityScore({
      videoResolution: '1080p',
      height: 1080,
      bitrate: 8000,
      audioChannels: 6,
      videoCodec: 'h264',
      size: 8 * GB,
    });

    assert.ok(score4k > score1080High, '4K should beat 1080p regardless of bitrate');
    assert.ok(score1080High > score1080Low, 'Higher bitrate 1080p should beat lower bitrate 1080p');
  });

  it('detects multi-version movie duplicates and marks best copy as recommended keep', () => {
    const movie = makeMovie({
      ratingKey: 'm-1',
      title: 'Dune',
      year: 2021,
      media: [
        makeVersion({
          id: 'v-1080',
          ratingKey: 'm-1',
          videoResolution: '1080p',
          height: 1080,
          bitrate: 9000,
          size: 10 * GB,
          filePath: '/movies/Dune.1080p.mkv',
        }),
        makeVersion({
          id: 'v-4k',
          ratingKey: 'm-1',
          videoResolution: '4K',
          height: 2160,
          videoCodec: 'hevc',
          bitrate: 45000,
          size: 50 * GB,
          filePath: '/movies/Dune.2160p.mkv',
        }),
      ],
    });

    const groups = findMovieDuplicates([movie]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].kind, 'multi-version');
    assert.equal(groups[0].entries.length, 2);
    assert.equal(groups[0].entries[0].mediaId, 'v-4k');
    assert.equal(groups[0].entries[0].isRecommendedKeep, true);
    assert.equal(groups[0].entries[1].isRecommendedKeep, false);
    assert.equal(groups[0].reclaimableSize, 10 * GB);
  });

  it('detects split/unmerged movie duplicates by GUID and by normalized title+year', () => {
    const a = makeMovie({
      ratingKey: 'm-a',
      title: 'The Matrix',
      year: 1999,
      guids: ['tmdb://603'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      media: [makeVersion({ id: 'va', ratingKey: 'm-a', videoResolution: '1080p', size: 12 * GB })],
    });
    const b = makeMovie({
      ratingKey: 'm-b',
      title: 'The Matrix',
      year: 1999,
      guids: ['tmdb://603'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      media: [makeVersion({ id: 'vb', ratingKey: 'm-b', videoResolution: '4K', height: 2160, size: 40 * GB })],
    });
    const c = makeMovie({
      ratingKey: 'm-c',
      title: 'Matrix',
      year: 1999,
      guids: [],
      libraryKey: '1',
      libraryTitle: 'Movies',
      media: [makeVersion({ id: 'vc', ratingKey: 'm-c', videoResolution: '720p', height: 720, size: 3 * GB })],
    });

    const groups = findMovieDuplicates([a, b, c]);
    assert.equal(groups.length, 1);
    assert.equal(groups[0].kind, 'split-item');
    assert.equal(groups[0].entries.length, 3);
    assert.equal(groups[0].entries[0].ratingKey, 'm-b');
    assert.equal(groups[0].entries[0].kind, 'item');
    assert.equal(groups[0].reclaimableSize, 15 * GB);
  });

  it('detects split TV shows and duplicate episodes', () => {
    const shows: MediaItem[] = [
      {
        ratingKey: 's-1',
        type: 'show',
        title: 'Andor',
        year: 2022,
        viewCount: 0,
        leafCount: 10,
        genres: [],
        guids: ['tmdb://83867'],
        libraryKey: '3',
        libraryTitle: 'TV Shows',
        totalSize: 50 * GB,
        highestResolution: '4K',
        mediaCount: 0,
        hasDuplicates: false,
        media: [],
      },
      {
        ratingKey: 's-2',
        type: 'show',
        title: 'Andor',
        year: 2022,
        viewCount: 0,
        leafCount: 5,
        genres: [],
        guids: ['tmdb://83867'],
        libraryKey: '3',
        libraryTitle: 'TV Shows',
        totalSize: 15 * GB,
        highestResolution: '1080p',
        mediaCount: 0,
        hasDuplicates: false,
        media: [],
      },
    ];

    const eps = new Map<string, EpisodeItem[]>();
    eps.set('s-1', [
      {
        ratingKey: 'e-1',
        showRatingKey: 's-1',
        showTitle: 'Andor',
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Kassa',
        viewCount: 0,
        libraryKey: '3',
        libraryTitle: 'TV Shows',
        totalSize: 12 * GB,
        highestResolution: '4K',
        hasDuplicates: true,
        guids: [],
        media: [
          makeVersion({ id: 'ev-1', ratingKey: 'e-1', videoResolution: '4K', height: 2160, size: 9 * GB }),
          makeVersion({ id: 'ev-2', ratingKey: 'e-1', videoResolution: '1080p', height: 1080, size: 3 * GB }),
        ],
      },
    ]);

    const groups = findShowDuplicates(shows, eps);
    assert.equal(groups.length, 2);
    const splitShow = groups.find((g) => g.mediaType === 'show');
    const dupEp = groups.find((g) => g.mediaType === 'episode');
    assert.ok(splitShow, 'Should detect split TV show');
    assert.ok(dupEp, 'Should detect duplicate episode');
    assert.equal(splitShow!.entries[0].ratingKey, 's-1');
    assert.equal(dupEp!.entries[0].mediaId, 'ev-1');
  });

  it('selectDuplicatesByRule always leaves at least one entry per group', () => {
    const movie = makeMovie({
      ratingKey: 'm-rules',
      title: 'Interstellar',
      year: 2014,
      media: [
        makeVersion({
          id: 'old-4k-huge',
          ratingKey: 'm-rules',
          videoResolution: '4K',
          height: 2160,
          size: 60 * GB,
          addedAt: 100,
        }),
        makeVersion({
          id: 'mid-1080',
          ratingKey: 'm-rules',
          videoResolution: '1080p',
          height: 1080,
          size: 12 * GB,
          addedAt: 200,
        }),
        makeVersion({
          id: 'new-720-small',
          ratingKey: 'm-rules',
          videoResolution: '720p',
          height: 720,
          size: 2 * GB,
          addedAt: 300,
        }),
      ],
    });
    const groups = findMovieDuplicates([movie]);

    const bestKeepDeletes = selectDuplicatesByRule(groups, 'keep_best_quality');
    assert.equal(bestKeepDeletes.length, 2);
    assert.ok(!bestKeepDeletes.some((e) => e.mediaId === 'old-4k-huge'));

    const largestKeepDeletes = selectDuplicatesByRule(groups, 'keep_largest');
    assert.equal(largestKeepDeletes.length, 2);
    assert.ok(!largestKeepDeletes.some((e) => e.mediaId === 'old-4k-huge'));

    const smallestKeepDeletes = selectDuplicatesByRule(groups, 'keep_smallest');
    assert.equal(smallestKeepDeletes.length, 2);
    assert.ok(!smallestKeepDeletes.some((e) => e.mediaId === 'new-720-small'));

    const newestKeepDeletes = selectDuplicatesByRule(groups, 'keep_newest');
    assert.equal(newestKeepDeletes.length, 2);
    assert.ok(!newestKeepDeletes.some((e) => e.mediaId === 'new-720-small'));
  });
});
