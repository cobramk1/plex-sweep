import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { EpisodeItem, MediaItem } from '../../shared/types';
import { getBrowserPlaybackPlan } from '../../shared/codecs';
import { auditMetadataHealth, evaluateMovieRuntime, inspectVideoHeader } from '../playbackEngine';

describe('playbackEngine', () => {
  it('validates recognized video container headers', () => {
    const mkv = Buffer.concat([Buffer.from([0x1a, 0x45, 0xdf, 0xa3]), Buffer.alloc(32, 1)]);
    assert.equal(inspectVideoHeader(mkv, '/m/test.mkv', 'mkv').ok, true);

    const mp4 = Buffer.concat([
      Buffer.from([0x00, 0x00, 0x00, 0x18]),
      Buffer.from('ftypisom'),
      Buffer.alloc(24, 1),
    ]);
    assert.equal(inspectVideoHeader(mp4, '/m/test.mp4', 'mp4').ok, true);

    const avi = Buffer.concat([Buffer.from('RIFF'), Buffer.from([1, 2, 3, 4]), Buffer.from('AVI '), Buffer.alloc(20, 1)]);
    assert.equal(inspectVideoHeader(avi, '/m/test.avi', 'avi').ok, true);

    const ts = Buffer.concat([Buffer.from([0x47]), Buffer.alloc(32, 1)]);
    assert.equal(inspectVideoHeader(ts, '/m/test.ts', 'mpegts').ok, true);

    const mpg = Buffer.concat([Buffer.from([0x00, 0x00, 0x01, 0xba]), Buffer.alloc(24, 1)]);
    assert.equal(inspectVideoHeader(mpg, '/m/test.vob', 'mpeg').ok, true);

    const ogg = Buffer.concat([Buffer.from('OggS'), Buffer.alloc(24, 1)]);
    assert.equal(inspectVideoHeader(ogg, '/m/test.ogv', 'ogg').ok, true);

    const wtv = Buffer.concat([
      Buffer.from([0xb7, 0xd8, 0x00, 0x20, 0x37, 0x49, 0xda, 0x11]),
      Buffer.alloc(24, 1),
    ]);
    assert.equal(inspectVideoHeader(wtv, '/m/test.wtv', 'wtv').ok, true);

    const rm = Buffer.concat([Buffer.from('.RMF'), Buffer.alloc(24, 1)]);
    assert.equal(inspectVideoHeader(rm, '/m/test.rmvb', 'rmvb').ok, true);
  });

  it('picks Direct Play vs HLS Transcode accurately across Plex codecs', () => {
    assert.equal(
      getBrowserPlaybackPlan({ container: 'mp4', videoCodec: 'h264', audioCodec: 'aac' }).recommendedMode,
      'direct'
    );
    assert.equal(
      getBrowserPlaybackPlan({ container: 'webm', videoCodec: 'av1', audioCodec: 'opus' }).recommendedMode,
      'direct'
    );
    assert.equal(
      getBrowserPlaybackPlan({ container: 'mkv', videoCodec: 'hevc', audioCodec: 'truehd' }).recommendedMode,
      'transcode'
    );
    assert.equal(
      getBrowserPlaybackPlan({ container: 'mkv', videoCodec: 'vc1', audioCodec: 'dca' }).recommendedMode,
      'transcode'
    );
    assert.equal(
      getBrowserPlaybackPlan({ container: 'mpegts', videoCodec: 'mpeg2video', audioCodec: 'ac3' }).recommendedMode,
      'transcode'
    );
    assert.equal(
      getBrowserPlaybackPlan({ container: 'mp4', videoCodec: 'hevc', audioCodec: 'eac3' }).recommendedMode,
      'transcode'
    );

    const hevcMp4Direct = getBrowserPlaybackPlan({
      container: 'mp4',
      videoCodec: 'hevc',
      audioCodec: 'aac',
      browserSupportsHevc: true,
    });
    assert.equal(hevcMp4Direct.recommendedMode, 'direct');
    assert.equal(hevcMp4Direct.preferHevcHls, false);

    const hevcMkvHls = getBrowserPlaybackPlan({
      container: 'mkv',
      videoCodec: 'hevc',
      audioCodec: 'truehd',
      browserSupportsHevc: true,
    });
    assert.equal(hevcMkvHls.recommendedMode, 'transcode');
    assert.equal(hevcMkvHls.preferHevcHls, true);

    const av1Unsupported = getBrowserPlaybackPlan({
      container: 'mp4',
      videoCodec: 'av1',
      audioCodec: 'aac',
      browserSupportsAv1: false,
    });
    assert.equal(av1Unsupported.recommendedMode, 'transcode');
    assert.match(av1Unsupported.reason, /AV1/);

    const av1MkvUnsupported = getBrowserPlaybackPlan({
      container: 'mkv',
      videoCodec: 'av1',
      audioCodec: 'aac',
      browserSupportsAv1: false,
    });
    assert.equal(av1MkvUnsupported.recommendedMode, 'transcode');
    assert.match(av1MkvUnsupported.reason, /AV1/);
  });

  it('flags corrupt, truncated, HTML, archive, and invalid container headers', () => {
    assert.equal(inspectVideoHeader(Buffer.alloc(4, 1), '/m/short.mkv').code, 'empty_file');
    assert.equal(inspectVideoHeader(Buffer.alloc(64, 0), '/m/zero.mkv').code, 'corrupt_header');
    assert.equal(
      inspectVideoHeader(Buffer.from('<html><body>404 Not Found</body></html>'), '/m/bad.mp4').code,
      'corrupt_header'
    );
    assert.equal(
      inspectVideoHeader(Buffer.concat([Buffer.from('Rar!'), Buffer.alloc(32, 1)]), '/m/bad.mkv').code,
      'invalid_container'
    );
    assert.equal(
      inspectVideoHeader(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.alloc(32, 1)]), '/m/bad.mp4').code,
      'invalid_container'
    );
    assert.equal(
      inspectVideoHeader(Buffer.from('NOT_A_VALID_MKV_FILE_HEADER_DATA'), '/m/bad.mkv', 'mkv').code,
      'corrupt_header'
    );
  });

  it('audits metadata health across movies and episodes', () => {
    const movies: MediaItem[] = [
      {
        ratingKey: 'm-missing',
        type: 'movie',
        title: 'Missing',
        viewCount: 0,
        genres: [],
        guids: [],
        libraryKey: '1',
        libraryTitle: 'Movies',
        totalSize: 1000,
        highestResolution: '1080p',
        mediaCount: 1,
        hasDuplicates: false,
        media: [
          {
            id: 'v1',
            ratingKey: 'm-missing',
            videoResolution: '1080p',
            videoCodec: 'h264',
            duration: 6000,
            size: 1000,
            filePath: '/m/missing.mkv',
            parts: [{ id: 'p1', file: '/m/missing.mkv', size: 1000, exists: false }],
            libraryKey: '1',
            libraryTitle: 'Movies',
            itemTitle: 'Missing',
            qualityScore: 1,
          },
        ],
      },
      {
        ratingKey: 'm-inaccess',
        type: 'movie',
        title: 'Inaccessible',
        viewCount: 0,
        genres: [],
        guids: [],
        libraryKey: '1',
        libraryTitle: 'Movies',
        totalSize: 1000,
        highestResolution: '1080p',
        mediaCount: 1,
        hasDuplicates: false,
        media: [
          {
            id: 'v2',
            ratingKey: 'm-inaccess',
            videoResolution: '1080p',
            videoCodec: 'h264',
            duration: 6000,
            size: 1000,
            filePath: '/m/inaccess.mkv',
            parts: [{ id: 'p2', file: '/m/inaccess.mkv', size: 1000, accessible: false }],
            libraryKey: '1',
            libraryTitle: 'Movies',
            itemTitle: 'Inaccessible',
            qualityScore: 1,
          },
        ],
      },
      {
        ratingKey: 'm-empty',
        type: 'movie',
        title: 'Empty',
        viewCount: 0,
        genres: [],
        guids: [],
        libraryKey: '1',
        libraryTitle: 'Movies',
        totalSize: 0,
        highestResolution: '1080p',
        mediaCount: 1,
        hasDuplicates: false,
        media: [
          {
            id: 'v3',
            ratingKey: 'm-empty',
            videoResolution: '1080p',
            videoCodec: 'h264',
            duration: 6000,
            size: 0,
            filePath: '/m/empty.mkv',
            parts: [{ id: 'p3', file: '/m/empty.mkv', size: 0 }],
            libraryKey: '1',
            libraryTitle: 'Movies',
            itemTitle: 'Empty',
            qualityScore: 1,
          },
        ],
      },
      {
        ratingKey: 'm-nomedia',
        type: 'movie',
        title: 'No Media',
        viewCount: 0,
        genres: [],
        guids: [],
        libraryKey: '1',
        libraryTitle: 'Movies',
        totalSize: 0,
        highestResolution: 'Unknown',
        mediaCount: 0,
        hasDuplicates: false,
        media: [],
      },
      {
        ratingKey: 'm-iso',
        type: 'movie',
        title: 'ISO Disc',
        viewCount: 0,
        genres: [],
        guids: [],
        libraryKey: '1',
        libraryTitle: 'Movies',
        totalSize: 5000,
        highestResolution: '1080p',
        mediaCount: 1,
        hasDuplicates: false,
        media: [
          {
            id: 'v4',
            ratingKey: 'm-iso',
            videoResolution: '1080p',
            videoCodec: 'h264',
            duration: 6000,
            size: 5000,
            filePath: '/m/disc.iso',
            parts: [{ id: 'p4', file: '/m/disc.iso', size: 5000 }],
            libraryKey: '1',
            libraryTitle: 'Movies',
            itemTitle: 'ISO Disc',
            qualityScore: 1,
          },
        ],
      },
    ];

    const eps = new Map<string, EpisodeItem[]>();
    eps.set('s1', [
      {
        ratingKey: 'e-unanalyzed',
        showRatingKey: 's1',
        showTitle: 'Test Show',
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Pilot',
        viewCount: 0,
        libraryKey: '2',
        libraryTitle: 'TV',
        totalSize: 2000,
        highestResolution: 'Unknown',
        hasDuplicates: false,
        guids: [],
        media: [
          {
            id: 'ev1',
            ratingKey: 'e-unanalyzed',
            videoResolution: 'Unknown',
            size: 2000,
            filePath: '/tv/pilot.mkv',
            parts: [{ id: 'ep1', file: '/tv/pilot.mkv', size: 2000 }],
            libraryKey: '2',
            libraryTitle: 'TV',
            itemTitle: 'Pilot',
            qualityScore: 1,
          },
        ],
      },
    ]);

    const issues = auditMetadataHealth(movies, eps);
    assert.equal(issues.length, 6);
    assert.equal(issues.find((i) => i.ratingKey === 'm-missing')?.code, 'missing_file');
    assert.equal(issues.find((i) => i.ratingKey === 'm-inaccess')?.code, 'inaccessible');
    assert.equal(issues.find((i) => i.ratingKey === 'm-empty')?.code, 'empty_file');
    assert.equal(issues.find((i) => i.ratingKey === 'm-nomedia')?.code, 'no_media');
    assert.equal(issues.find((i) => i.ratingKey === 'm-iso')?.code, 'unsupported_format');
    const epIssue = issues.find((i) => i.ratingKey === 'e-unanalyzed');
    assert.equal(epIssue?.code, 'unanalyzed');
    assert.equal(epIssue?.severity, 'warning');
  });

  it('compares movie play length against poster runtime to flag truncated/sample/wrong files', () => {
    const MIN = 60_000;
    const truncSevere = evaluateMovieRuntime(3 * MIN, 120 * MIN);
    assert.ok(truncSevere);
    assert.equal(truncSevere.severity, 'unplayable');
    assert.match(truncSevere.reason, /much shorter/i);

    const truncWarn = evaluateMovieRuntime(50 * MIN, 130 * MIN);
    assert.ok(truncWarn);
    assert.equal(truncWarn.severity, 'warning');
    assert.match(truncWarn.reason, /much shorter/i);

    const shortNoPoster = evaluateMovieRuntime(12 * MIN, undefined);
    assert.ok(shortNoPoster);
    assert.equal(shortNoPoster.severity, 'warning');
    assert.match(shortNoPoster.reason, /Very short movie/i);

    const tooLong = evaluateMovieRuntime(220 * MIN, 110 * MIN);
    assert.ok(tooLong);
    assert.equal(tooLong.severity, 'warning');
    assert.match(tooLong.reason, /much longer/i);

    assert.equal(evaluateMovieRuntime(124 * MIN, 126 * MIN), null);
  });
});
