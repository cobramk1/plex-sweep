import assert from 'node:assert/strict';
import fs from 'fs';
import type { Server } from 'http';
import os from 'os';
import path from 'path';
import { after, before, describe, it } from 'node:test';
import { createApp } from '../app';
import { resetDemoStore } from '../demoData';
import { invalidateCache } from '../service';

let server: Server;
let baseUrl: string;
let tempConfigDir: string;

before(async () => {
  tempConfigDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plexsweep-test-'));
  process.env.CONFIG_DIR = tempConfigDir;
  resetDemoStore();
  invalidateCache();

  const app = createApp();
  await new Promise<void>((resolve) => {
    server = app.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
  }
  if (tempConfigDir) {
    fs.rmSync(tempConfigDir, { recursive: true, force: true });
  }
});

describe('PlexSweep API', () => {
  it('GET /api/health returns ok and unconfigured initially', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; configured: boolean };
    assert.equal(body.status, 'ok');
    assert.equal(body.configured, false);
  });

  it('masks plexToken in settings responses and enables Demo Mode', async () => {
    const res = await fetch(`${baseUrl}/api/settings`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        plexToken: 'super-secret-plex-token-9876',
        demoMode: true,
      }),
    });
    assert.equal(res.status, 200);
    const body = (await res.json()) as Record<string, unknown>;
    assert.equal(body.configured, true);
    assert.equal(body.demoMode, true);
    assert.equal(body.hasToken, true);
    assert.equal(body.tokenPreview, '••••9876');
    assert.equal('plexToken' in body, false);
    assert.ok(!JSON.stringify(body).includes('super-secret-plex-token'));
  });

  it('filters movies and shows via GET /api/library/items', async () => {
    const moviesRes = await fetch(`${baseUrl}/api/library/items?type=movie&duplicatesOnly=true`);
    assert.equal(moviesRes.status, 200);
    const moviesData = (await moviesRes.json()) as { items: Array<{ title: string }>; total: number };
    assert.ok(moviesData.total >= 5, 'Should return duplicate movies in demo store');

    const showsRes = await fetch(`${baseUrl}/api/library/items?type=show&search=severance`);
    assert.equal(showsRes.status, 200);
    const showsData = (await showsRes.json()) as { items: Array<{ title: string }>; total: number };
    assert.equal(showsData.total, 1);
    assert.equal(showsData.items[0].title, 'Severance');
  });

  it('GET /api/duplicates detects movie, show, and episode duplicates', async () => {
    const res = await fetch(`${baseUrl}/api/duplicates`);
    assert.equal(res.status, 200);
    const data = (await res.json()) as {
      counts: { all: number; movie: number; show: number; episode: number };
      totalReclaimableBytes: number;
    };
    assert.ok(data.counts.movie >= 5);
    assert.ok(data.counts.show >= 1);
    assert.ok(data.counts.episode >= 3);
    assert.ok(data.totalReclaimableBytes > 0);
  });

  it('POST /api/delete supports dryRun without mutating library, then real bulk delete', async () => {
    const dupBefore = (await (await fetch(`${baseUrl}/api/duplicates`)).json()) as {
      groups: Array<{
        groupId: string;
        entries: Array<{
          kind: 'media' | 'item';
          ratingKey: string;
          mediaId?: string;
          mediaType: 'movie' | 'show' | 'episode';
          title: string;
          libraryTitle: string;
          filePath: string;
          size: number;
          isRecommendedKeep: boolean;
        }>;
      }>;
    };

    const movieGroup = dupBefore.groups.find((g) => g.entries[0].mediaType === 'movie')!;
    const redundantCopy = movieGroup.entries.find((e) => !e.isRecommendedKeep)!;

    // 1. Dry run
    const dryRes = await fetch(`${baseUrl}/api/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: true,
        targets: [
          {
            kind: redundantCopy.kind,
            ratingKey: redundantCopy.ratingKey,
            mediaId: redundantCopy.mediaId,
            mediaType: redundantCopy.mediaType,
            title: redundantCopy.title,
            libraryTitle: redundantCopy.libraryTitle,
            filePath: redundantCopy.filePath,
            size: redundantCopy.size,
          },
        ],
      }),
    });
    assert.equal(dryRes.status, 200);
    const dryData = (await dryRes.json()) as { dryRun: boolean; succeeded: number; failed: number };
    assert.equal(dryData.dryRun, true);
    assert.equal(dryData.succeeded, 1);
    assert.equal(dryData.failed, 0);

    // 2. Real bulk delete: redundant duplicate copy + a whole movie + a whole show
    const moviesBefore = (await (await fetch(`${baseUrl}/api/library/items?type=movie`)).json()) as {
      total: number;
    };
    const showsBefore = (await (await fetch(`${baseUrl}/api/library/items?type=show`)).json()) as {
      total: number;
    };

    const realRes = await fetch(`${baseUrl}/api/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: false,
        targets: [
          {
            kind: redundantCopy.kind,
            ratingKey: redundantCopy.ratingKey,
            mediaId: redundantCopy.mediaId,
            mediaType: redundantCopy.mediaType,
            title: redundantCopy.title,
            libraryTitle: redundantCopy.libraryTitle,
            filePath: redundantCopy.filePath,
            size: redundantCopy.size,
          },
          {
            kind: 'item',
            ratingKey: 'm-112',
            mediaType: 'movie',
            title: 'Ex Machina',
            libraryTitle: 'Movies',
            size: 3000000000,
          },
          {
            kind: 'item',
            ratingKey: 's-206',
            mediaType: 'show',
            title: 'Silo',
            libraryTitle: 'TV Shows',
            size: 15000000000,
          },
        ],
      }),
    });
    assert.equal(realRes.status, 200);
    const realData = (await realRes.json()) as { dryRun: boolean; succeeded: number; failed: number };
    assert.equal(realData.dryRun, false);
    assert.equal(realData.succeeded, 3);
    assert.equal(realData.failed, 0);

    const moviesAfter = (await (await fetch(`${baseUrl}/api/library/items?type=movie`)).json()) as {
      total: number;
    };
    const showsAfter = (await (await fetch(`${baseUrl}/api/library/items?type=show`)).json()) as {
      total: number;
    };
    assert.equal(moviesAfter.total, moviesBefore.total - 1);
    assert.equal(showsAfter.total, showsBefore.total - 1);

    const auditRes = await fetch(`${baseUrl}/api/audit`);
    const auditData = (await auditRes.json()) as { entries: Array<{ dryRun: boolean }> };
    assert.equal(auditData.entries.length, 4);
    assert.equal(auditData.entries.filter((e) => e.dryRun).length, 1);
  });

  it('rejects SSRF attempts on GET /api/plex/image', async () => {
    const badPaths = [
      'http://evil.example/image.jpg',
      'https://169.254.169.254/latest/meta-data/',
      '//evil.example/image.jpg',
      '/library/../../etc/passwd',
      '/etc/passwd',
    ];

    for (const p of badPaths) {
      const res = await fetch(`${baseUrl}/api/plex/image?path=${encodeURIComponent(p)}`);
      assert.equal(res.status, 400, `Expected 400 for SSRF path: ${p}`);
    }
  });

  it('exposes drive space breakdown and error logs with token redaction', async () => {
    const dashRes = await fetch(`${baseUrl}/api/dashboard`);
    assert.equal(dashRes.status, 200);
    const dash = (await dashRes.json()) as {
      drives: Array<{ driveRoot: string; plexBytes: number }>;
      errorCount: number;
    };
    assert.ok(Array.isArray(dash.drives) && dash.drives.length > 0, 'Demo dashboard should include drives');

    // Trigger a delete error so it gets recorded in errors.json
    const failDel = await fetch(`${baseUrl}/api/delete`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dryRun: false,
        targets: [
          {
            kind: 'item',
            ratingKey: 'missing-key-xyz?X-Plex-Token=secret-token-1234',
            mediaType: 'movie',
            title: 'Nonexistent Movie',
            libraryTitle: 'Movies',
            size: 1000,
          },
        ],
      }),
    });
    assert.equal(failDel.status, 200);

    const logsRes = await fetch(`${baseUrl}/api/logs`);
    assert.equal(logsRes.status, 200);
    const logs = (await logsRes.json()) as {
      entries: Array<{ source: string; endpoint?: string; message: string }>;
      errorCount: number;
    };
    assert.ok(logs.errorCount >= 1);
    assert.equal(logs.entries[0].source, 'delete');
    assert.ok(
      !JSON.stringify(logs).includes('secret-token-1234'),
      'Error logs must redact X-Plex-Token values'
    );

    const txtRes = await fetch(`${baseUrl}/api/logs/export?format=txt`);
    assert.equal(txtRes.status, 200);
    assert.match(txtRes.headers.get('content-type') || '', /text\/plain/);
    assert.match(txtRes.headers.get('content-disposition') || '', /attachment/);
    const txtBody = await txtRes.text();
    assert.match(txtBody, /PLEXSWEEP ERROR REPORT/);
    assert.match(txtBody, /FAILED DELETIONS/);
    assert.ok(!txtBody.includes('super-secret-plex-token-9876'), 'Export must never leak active plexToken');
    assert.ok(!txtBody.includes('secret-token-1234'), 'Export must never leak query token');

    const jsonRes = await fetch(`${baseUrl}/api/logs/export?format=json`);
    assert.equal(jsonRes.status, 200);
    assert.match(jsonRes.headers.get('content-type') || '', /application\/json/);
    const jsonBody = (await jsonRes.json()) as {
      errorLogs: unknown[];
      failedDeletions: unknown[];
      settings: Record<string, unknown>;
    };
    assert.ok(Array.isArray(jsonBody.errorLogs) && jsonBody.errorLogs.length >= 1);
    assert.ok(Array.isArray(jsonBody.failedDeletions) && jsonBody.failedDeletions.length >= 1);
    assert.equal('plexToken' in jsonBody.settings, false);

    const clearRes = await fetch(`${baseUrl}/api/logs`, { method: 'DELETE' });
    assert.equal(clearRes.status, 200);
    const afterClear = (await (await fetch(`${baseUrl}/api/logs`)).json()) as { total: number };
    assert.equal(afterClear.total, 0);
  });

  it('detects missing and corrupt demo videos via playback health check endpoints', async () => {
    const initialRes = await fetch(`${baseUrl}/api/health-check`);
    assert.equal(initialRes.status, 200);
    const initial = (await initialRes.json()) as {
      issues: Array<{ ratingKey: string; code: string }>;
      unplayableCount: number;
    };
    assert.ok(
      initial.issues.some((i) => i.ratingKey === 'm-113' && i.code === 'missing_file'),
      'Metadata audit should immediately detect Tenet (m-113) as missing'
    );

    const startRes = await fetch(`${baseUrl}/api/health-check/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'movie', libraryKey: 'all', includeDecision: false }),
    });
    assert.equal(startRes.status, 202);

    // Wait for fast demo scan to finish
    let done: { running: boolean; issues: Array<{ ratingKey: string; code: string }> } | null = null;
    for (let i = 0; i < 40; i++) {
      await new Promise((r) => setTimeout(r, 40));
      const poll = (await (await fetch(`${baseUrl}/api/health-check`)).json()) as {
        running: boolean;
        issues: Array<{ ratingKey: string; code: string }>;
      };
      if (!poll.running) {
        done = poll;
        break;
      }
    }
    assert.ok(done, 'Demo deep playback scan should finish quickly');
    assert.ok(
      done!.issues.some((i) => i.ratingKey === 'm-114' && i.code === 'corrupt_header'),
      'Deep scan should detect 2001 (m-114) corrupt header'
    );

    const singleBad = (await (
      await fetch(`${baseUrl}/api/health-check/item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ratingKey: 'm-114' }),
      })
    ).json()) as { ok: boolean };
    assert.equal(singleBad.ok, false);

    const singleGood = (await (
      await fetch(`${baseUrl}/api/health-check/item`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ratingKey: 'm-106' }),
      })
    ).json()) as { ok: boolean };
    assert.equal(singleGood.ok, true);
  });

  it('validates ratingKey and handles Demo Mode cleanly on GET /api/plex/stream', async () => {
    const badRes = await fetch(`${baseUrl}/api/plex/stream?ratingKey=${encodeURIComponent('../etc/passwd')}`);
    assert.equal(badRes.status, 400);

    const demoRes = await fetch(`${baseUrl}/api/plex/stream?ratingKey=m-106&mode=direct`);
    assert.equal(demoRes.status, 400);
    const demoBody = (await demoRes.json()) as { error: string };
    assert.match(demoBody.error, /Demo Mode/i);

    // SSRF guard on HLS transcode proxy
    const badHlsPaths = [
      'http://evil.example/seg.ts',
      '/library/metadata/1',
      '/video/:/transcode/universal/../../etc/passwd',
    ];
    for (const p of badHlsPaths) {
      const r = await fetch(`${baseUrl}/api/plex/hls/proxy?path=${encodeURIComponent(p)}`);
      assert.equal(r.status, 400, `Expected 400 for unsafe HLS proxy path: ${p}`);
    }
  });

  it('exposes live scan progress on GET /api/library/progress across library refresh', async () => {
    const beforeRes = await fetch(`${baseUrl}/api/library/progress`);
    assert.equal(beforeRes.status, 200);
    const before = (await beforeRes.json()) as {
      scanning: boolean;
      stage: string;
      percent: number;
      updatedAt: string;
    };
    assert.equal(typeof before.scanning, 'boolean');
    assert.equal(typeof before.percent, 'number');
    assert.ok(before.updatedAt);

    const refreshRes = await fetch(`${baseUrl}/api/library/refresh`, { method: 'POST' });
    assert.equal(refreshRes.status, 200);

    const afterRes = await fetch(`${baseUrl}/api/library/progress`);
    assert.equal(afterRes.status, 200);
    const after = (await afterRes.json()) as {
      scanning: boolean;
      stage: string;
      percent: number;
      message: string;
    };
    assert.equal(after.scanning, false);
    assert.equal(after.stage, 'complete');
    assert.equal(after.percent, 100);
    assert.ok(after.message.length > 0);
  });

  it('filters movies and TV shows by driveRoot and returns drive facets', async () => {
    const dash = (await (await fetch(`${baseUrl}/api/dashboard`)).json()) as {
      drives: Array<{ driveRoot: string; movieFileCount: number; episodeFileCount: number }>;
    };
    const movieDrive = dash.drives.find((d) => d.movieFileCount > 0)!;
    const showDrive = dash.drives.find((d) => d.episodeFileCount > 0)!;
    assert.ok(movieDrive, 'Expected at least one demo drive with movies');
    assert.ok(showDrive, 'Expected at least one demo drive with TV episodes');

    const movieRes = await fetch(
      `${baseUrl}/api/library/items?type=movie&driveRoot=${encodeURIComponent(movieDrive.driveRoot)}`
    );
    assert.equal(movieRes.status, 200);
    const movieData = (await movieRes.json()) as {
      items: Array<{ media: Array<{ filePath: string }> }>;
      total: number;
      facets: { drives?: Array<{ driveRoot: string; label: string }> };
    };
    assert.ok(movieData.total > 0, 'Expected movies on movieDrive');
    assert.ok(
      Array.isArray(movieData.facets.drives) && movieData.facets.drives.length > 0,
      'Expected facets.drives to be populated'
    );
    for (const m of movieData.items) {
      assert.ok(
        m.media.some((v) => v.filePath.startsWith(movieDrive.driveRoot)),
        `Expected movie to have a file under ${movieDrive.driveRoot}`
      );
    }

    const showRes = await fetch(
      `${baseUrl}/api/library/items?type=show&driveRoot=${encodeURIComponent(showDrive.driveRoot)}`
    );
    assert.equal(showRes.status, 200);
    const showData = (await showRes.json()) as { total: number };
    assert.ok(showData.total > 0, 'Expected TV shows on showDrive');

    const emptyRes = await fetch(
      `${baseUrl}/api/library/items?type=movie&driveRoot=${encodeURIComponent('/nonexistent/drive')}`
    );
    assert.equal(emptyRes.status, 200);
    const emptyData = (await emptyRes.json()) as { total: number };
    assert.equal(emptyData.total, 0);
  });

  it('dismisses manually verified playback issues and can restore them', async () => {
    const beforeDash = (await (await fetch(`${baseUrl}/api/dashboard`)).json()) as {
      unplayableCount: number;
    };
    const beforeHealth = (await (await fetch(`${baseUrl}/api/health-check`)).json()) as {
      issues: Array<{ kind: 'item' | 'media'; ratingKey: string; mediaId?: string }>;
    };
    assert.ok(
      beforeHealth.issues.some((i) => i.ratingKey === 'm-113'),
      'Expected m-113 to be present before dismissal'
    );

    const dismissRes = await fetch(`${baseUrl}/api/health-check/dismiss`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'item', ratingKey: 'm-113' }),
    });
    assert.equal(dismissRes.status, 200);
    const afterDismiss = (await dismissRes.json()) as {
      issues: Array<{ ratingKey: string }>;
      dismissedCount: number;
    };
    assert.ok(afterDismiss.dismissedCount >= 1);
    assert.ok(
      !afterDismiss.issues.some((i) => i.ratingKey === 'm-113'),
      'Expected m-113 to be cleared after dismissal'
    );

    const afterDash = (await (await fetch(`${baseUrl}/api/dashboard`)).json()) as {
      unplayableCount: number;
    };
    assert.equal(afterDash.unplayableCount, beforeDash.unplayableCount - 1);

    const restoreRes = await fetch(`${baseUrl}/api/health-check/dismiss`, {
      method: 'DELETE',
    });
    assert.equal(restoreRes.status, 200);
    const afterRestore = (await restoreRes.json()) as {
      issues: Array<{ ratingKey: string }>;
      dismissedCount: number;
    };
    assert.equal(afterRestore.dismissedCount, 0);
    assert.ok(
      afterRestore.issues.some((i) => i.ratingKey === 'm-113'),
      'Expected m-113 to reappear after restore'
    );
  });
});
