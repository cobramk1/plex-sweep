import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { describe, it } from 'node:test';
import type { DuplicateGroup, EpisodeItem, MediaItem } from '../../shared/types';
import {
  computeDriveBreakdown,
  extractDriveRoot,
  formatShareLabel,
  probeDiskSpace,
} from '../storageEngine';

const GB = 1024 * 1024 * 1024;

describe('storageEngine', () => {
  it('extracts share-level drive roots across Linux, Unraid, macOS, Synology, Windows, and UNC paths', () => {
    assert.equal(extractDriveRoot('/mnt/disk1/Movies/Dune.mkv'), '/mnt/disk1');
    assert.equal(extractDriveRoot('/mnt/user/Movies/Dune.mkv'), '/mnt/user/Movies');
    assert.equal(extractDriveRoot('/mnt/user0/TV Shows/Andor/s01e01.mkv'), '/mnt/user0/TV Shows');
    assert.equal(extractDriveRoot('/mnt/remotes/NAS_TV/Show/ep.mkv'), '/mnt/remotes/NAS_TV');
    assert.equal(extractDriveRoot('/media/4k-movies/Interstellar/movie.mkv'), '/media/4k-movies');
    assert.equal(extractDriveRoot('/volume1/video/Shows/Andor/s01e01.mkv'), '/volume1/video');
    assert.equal(extractDriveRoot('/Volumes/External8TB/Films/Arrival.mkv'), '/Volumes/External8TB');
    assert.equal(extractDriveRoot('/run/media/liam/MediaDrive/Show/ep.mkv'), '/run/media/liam/MediaDrive');
    assert.equal(extractDriveRoot('D:\\Movies\\Blade Runner\\br.mkv'), 'D:\\');
    assert.equal(extractDriveRoot('\\\\nas\\media\\movies\\matrix.mkv'), '\\\\nas\\media');
    assert.equal(extractDriveRoot(''), 'Unknown');
  });

  it('aggregates movie, TV episode, and duplicate reclaimable space per share with clean labels', () => {
    const movies: MediaItem[] = [
      {
        ratingKey: 'm1',
        type: 'movie',
        title: 'Dune: Part Two',
        viewCount: 0,
        genres: [],
        guids: [],
        libraryKey: '1',
        libraryTitle: '4K Movies',
        totalSize: 70 * GB,
        highestResolution: '4K',
        mediaCount: 2,
        hasDuplicates: true,
        media: [
          {
            id: 'v1',
            ratingKey: 'm1',
            videoResolution: '4K',
            size: 58 * GB,
            filePath: '/mnt/user/4K_Movies/Dune2.2160p.mkv',
            parts: [{ id: 'p1', file: '/mnt/user/4K_Movies/Dune2.2160p.mkv', size: 58 * GB }],
            libraryKey: '1',
            libraryTitle: '4K Movies',
            itemTitle: 'Dune: Part Two',
            qualityScore: 5000000,
          },
          {
            id: 'v2',
            ratingKey: 'm1',
            videoResolution: '1080p',
            size: 12 * GB,
            filePath: '/mnt/user/Movies/Dune2.1080p.mkv',
            parts: [{ id: 'p2', file: '/mnt/user/Movies/Dune2.1080p.mkv', size: 12 * GB }],
            libraryKey: '2',
            libraryTitle: 'Movies',
            itemTitle: 'Dune: Part Two',
            qualityScore: 4000000,
          },
        ],
      },
    ];

    const eps = new Map<string, EpisodeItem[]>();
    eps.set('s1', [
      {
        ratingKey: 'e1',
        showRatingKey: 's1',
        showTitle: 'Severance',
        seasonNumber: 1,
        episodeNumber: 1,
        title: 'Pilot',
        viewCount: 0,
        libraryKey: '3',
        libraryTitle: 'TV Shows',
        totalSize: 10 * GB,
        highestResolution: '4K',
        hasDuplicates: false,
        guids: [],
        media: [
          {
            id: 'ev1',
            ratingKey: 'e1',
            videoResolution: '4K',
            size: 10 * GB,
            filePath: '/mnt/user/Movies/Severance.S01E01.mkv',
            parts: [{ id: 'ep1', file: '/mnt/user/Movies/Severance.S01E01.mkv', size: 10 * GB }],
            libraryKey: '3',
            libraryTitle: 'TV Shows',
            itemTitle: 'Severance S01E01',
            qualityScore: 5000000,
          },
        ],
      },
    ]);

    const duplicates: DuplicateGroup[] = [
      {
        groupId: 'g1',
        kind: 'multi-version',
        mediaType: 'movie',
        title: 'Dune: Part Two',
        reason: '2 merged versions',
        totalSize: 70 * GB,
        reclaimableSize: 12 * GB,
        entries: [
          {
            id: 'media:m1:v1',
            kind: 'media',
            ratingKey: 'm1',
            mediaId: 'v1',
            mediaType: 'movie',
            title: 'Dune: Part Two',
            libraryKey: '1',
            libraryTitle: '4K Movies',
            filePath: '/mnt/user/4K_Movies/Dune2.2160p.mkv',
            size: 58 * GB,
            videoResolution: '4K',
            qualityScore: 5000000,
            isRecommendedKeep: true,
          },
          {
            id: 'media:m1:v2',
            kind: 'media',
            ratingKey: 'm1',
            mediaId: 'v2',
            mediaType: 'movie',
            title: 'Dune: Part Two',
            libraryKey: '2',
            libraryTitle: 'Movies',
            filePath: '/mnt/user/Movies/Dune2.1080p.mkv',
            size: 12 * GB,
            videoResolution: '1080p',
            qualityScore: 4000000,
            isRecommendedKeep: false,
          },
        ],
      },
    ];

    const drives = computeDriveBreakdown(movies, eps, duplicates, {
      probeHostFs: false,
      demoMode: false,
    });

    assert.equal(drives.length, 2);
    assert.equal(drives[0].driveRoot, '/mnt/user/4K_Movies');
    assert.equal(drives[0].label, '4K Movies');
    assert.equal(drives[0].plexBytes, 58 * GB);
    assert.equal(drives[0].movieBytes, 58 * GB);
    assert.equal(drives[0].reclaimableBytes, 0);

    assert.equal(drives[1].driveRoot, '/mnt/user/Movies');
    assert.equal(drives[1].label, 'Movies');
    assert.equal(drives[1].plexBytes, 22 * GB);
    assert.equal(drives[1].movieBytes, 12 * GB);
    assert.equal(drives[1].showBytes, 10 * GB);
    assert.equal(drives[1].reclaimableBytes, 12 * GB);
    assert.equal(drives[1].duplicateFileCount, 1);

    // Custom label override
    const labeled = computeDriveBreakdown(movies, eps, duplicates, {
      probeHostFs: false,
      demoMode: false,
      driveLabels: { '/mnt/user/4K_Movies': 'Main 4K Array' },
    });
    assert.equal(labeled[0].label, 'Main 4K Array');
    assert.equal(labeled[0].customLabel, 'Main 4K Array');
  });

  it('formats human-readable drive labels and falls back to library name for UUID mounts', () => {
    assert.equal(formatShareLabel('/media/4k-movies'), '4K Movies');
    assert.equal(formatShareLabel('/mnt/user/tv_shows'), 'TV Shows');
    assert.equal(formatShareLabel('/mnt/remotes/NAS_TV'), 'NAS TV');
    assert.equal(formatShareLabel('/mnt/disk1'), 'Disk 1');
    assert.equal(formatShareLabel('D:\\'), 'Drive D');
    assert.equal(
      formatShareLabel('/mnt/550e8400-e29b-41d4-a716-446655440000', ['Movies', 'TV Shows']),
      'Movies & TV Shows'
    );
    assert.equal(
      formatShareLabel('/srv/dev-disk-by-uuid-b67119f1-eb2c-45a0-bcce-e1ed74c0a7ad', ['Movies']),
      'Movies (b67119)'
    );
    assert.equal(
      formatShareLabel('/srv/dev-disk-by-uuid-42F0439FF04397D5', ['Movies']),
      'Movies (42F043)'
    );
    assert.equal(
      formatShareLabel('/srv/dev-disk-by-uuid-42F0439FF04397D5'),
      'Disk 42F043'
    );
    assert.equal(formatShareLabel('/srv/dev-disk-by-label-MediaVault'), 'Mediavault');
    assert.equal(formatShareLabel('/srv/dev-disk-by-label-media_vault'), 'Media Vault');
  });

  it('probes disk capacity through HOST_FS_PREFIX fallback when direct path is absent', () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'plexsweep-hostfs-'));
    const mountedDir = path.join(tmpRoot, 'srv', 'dev-disk-by-uuid-TEST1234');
    try {
      fs.mkdirSync(mountedDir, { recursive: true });
      const stats = probeDiskSpace('/srv/dev-disk-by-uuid-TEST1234', tmpRoot);
      assert.ok(stats, 'Expected probeDiskSpace to resolve via hostFsPrefix');
      assert.ok(stats.total > 0, 'Expected total disk bytes > 0');
      assert.ok(stats.free >= 0, 'Expected free disk bytes >= 0');
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  });
});
