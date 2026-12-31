import assert from 'node:assert/strict';
import http, { type Server } from 'http';
import { after, before, describe, it } from 'node:test';
import { normalizePlexUrl } from '../config';
import { parsePlexResources, PlexClient, PlexRequestError } from '../plexClient';

let mockServer: Server;
let baseUrl: string;
let mockAllowMediaDeletion = false;
let flakyAttempts = 0;
let busy503Attempts = 0;

const allMovies = [
  { ratingKey: '1', title: 'Movie One', year: 2020, Media: [{ id: '10', videoResolution: '1080', Part: [{ id: '100', file: '/m/1.mkv', size: 1000 }] }] },
  { ratingKey: '2', title: 'Movie Two', year: 2021, Media: [{ id: '20', videoResolution: '4k', Part: [{ id: '200', file: '/m/2.mkv', size: 2000 }] }] },
  { ratingKey: '3', title: 'Movie Three', year: 2022, Media: [{ id: '30', videoResolution: '720', Part: [{ id: '300', file: '/m/3.mkv', size: 500 }] }] },
];

const allShows = [
  { ratingKey: 's1', title: 'Show Alpha', year: 2023 },
];

const allEpisodes = [
  { ratingKey: 'e1', grandparentRatingKey: 's1', grandparentTitle: 'Show Alpha', parentIndex: 1, index: 1, title: 'Pilot', Media: [{ id: 'em1', videoResolution: '1080', Part: [{ id: 'ep1', file: '/tv/1.mkv', size: 400 }] }] },
  { ratingKey: 'e2', grandparentRatingKey: 's1', grandparentTitle: 'Show Alpha', parentIndex: 1, index: 2, title: 'Second', Media: [{ id: 'em2', videoResolution: '1080', Part: [{ id: 'ep2', file: '/tv/2.mkv', size: 450 }] }] },
  { ratingKey: 'e3', grandparentRatingKey: 's1', grandparentTitle: 'Show Alpha', parentIndex: 1, index: 3, title: 'Third', Media: [{ id: 'em3', videoResolution: '4k', Part: [{ id: 'ep3', file: '/tv/3.mkv', size: 900 }] }] },
];

function paginate<T>(items: T[], url: URL): { Metadata: T[]; size: number; totalSize: number } {
  const start = Number(url.searchParams.get('X-Plex-Container-Start') || '0');
  const requestedSize = Number(url.searchParams.get('X-Plex-Container-Size') || '500');
  // Simulate a server that returns at most 2 items per page
  const pageSize = Math.min(requestedSize, 2);
  const slice = items.slice(start, start + pageSize);
  return {
    Metadata: slice,
    size: slice.length,
    totalSize: items.length,
  };
}

before(async () => {
  mockServer = http.createServer((req, res) => {
    const url = new URL(req.url || '/', 'http://127.0.0.1');

    if (url.pathname === '/library/parts/mismatch/file.mkv') {
      const header = Buffer.alloc(65536);
      header[0] = 0x1a;
      header[1] = 0x45;
      header[2] = 0xdf;
      header[3] = 0xa3;
      res.writeHead(200, {
        'Content-Type': 'video/x-matroska',
        'Content-Length': '500000000',
      });
      res.write(header);
      // Wait briefly before ending so the client cancels/destroys mid-stream
      setTimeout(() => {
        if (!res.destroyed) res.end();
      }, 20);
      return;
    }

    if (url.pathname === '/library/parts/busy503/file.mkv') {
      busy503Attempts += 1;
      if (busy503Attempts === 1) {
        res.writeHead(503, { 'Content-Type': 'text/html' });
        res.end('<html><body>503 Service Unavailable</body></html>');
        return;
      }
      const header = Buffer.alloc(65536);
      header[0] = 0x1a;
      header[1] = 0x45;
      header[2] = 0xdf;
      header[3] = 0xa3;
      res.writeHead(206, {
        'Content-Type': 'video/x-matroska',
        'Content-Length': String(header.length),
      });
      res.end(header);
      return;
    }

    if (url.pathname === '/library/parts/range500/file.mkv') {
      if (req.headers.accept !== '*/*') {
        res.writeHead(400, { 'Content-Type': 'text/plain' });
        res.end('Expected Accept: */*');
        return;
      }
      if (req.headers.range) {
        res.writeHead(500, { 'Content-Type': 'text/html' });
        res.end('<html><body>500 Internal Server Error</body></html>');
        return;
      }
      const header = Buffer.alloc(65536);
      header[0] = 0x1a;
      header[1] = 0x45;
      header[2] = 0xdf;
      header[3] = 0xa3;
      res.writeHead(200, {
        'Content-Type': 'video/x-matroska',
        'Content-Length': '500000000',
      });
      res.end(header);
      return;
    }

    if (url.pathname === '/video/:/transcode/universal/decision') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          MediaContainer: {
            generalDecisionCode: 1000,
            generalDecisionText: 'Direct play OK',
          },
        })
      );
      return;
    }

    if (url.pathname.startsWith('/flaky')) {
      flakyAttempts += 1;
      if (flakyAttempts === 1) {
        req.socket.destroy();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ MediaContainer: { Directory: [{ key: '1', title: 'Movies', type: 'movie' }] } }));
      return;
    }

    if (url.pathname.startsWith('/drop')) {
      req.socket.destroy();
      return;
    }

    if (url.pathname === '/slow-headers/library/sections/1/all') {
      if (url.searchParams.get('includeGuids') === '1') {
        const t = setTimeout(() => {
          if (!res.destroyed && !res.writableEnded) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ MediaContainer: { Metadata: [], size: 0, totalSize: 0 } }));
          }
        }, 600);
        req.on('close', () => clearTimeout(t));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          MediaContainer: {
            size: 1,
            totalSize: 1,
            Metadata: [
              {
                ratingKey: '99',
                title: 'Fallback Movie',
                year: 2024,
                guid: 'plex://movie/abc',
                Media: [{ id: '990', videoResolution: '1080', Part: [{ id: '9900', file: '/m/99.mkv', size: 1234 }] }],
              },
            ],
          },
        })
      );
      return;
    }

    if (url.pathname === '/stall-body/library/sections') {
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Length': '50000',
      });
      res.write(Buffer.alloc(120, 0x41));
      req.on('close', () => {
        if (!res.destroyed) res.destroy();
      });
      return;
    }

    if (url.pathname.startsWith('/slow')) {
      setTimeout(() => {
        if (url.pathname === '/:/prefs') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          MediaContainer: {
            Setting: [{ id: 'allowMediaDeletion', value: mockAllowMediaDeletion }],
          },
        })
      );
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Bad Request</title></head><body><h1>400 Bad Request</h1></body></html>');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ MediaContainer: {} }));
      }, 600);
      return;
    }

    if (url.pathname === '/:/prefs') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(
        JSON.stringify({
          MediaContainer: {
            Setting: [{ id: 'allowMediaDeletion', value: mockAllowMediaDeletion }],
          },
        })
      );
      return;
    }

    if (req.method === 'DELETE') {
      res.writeHead(400, { 'Content-Type': 'text/html' });
      res.end('<html><head><title>Bad Request</title></head><body><h1>400 Bad Request</h1></body></html>');
      return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });

    if (url.pathname === '/library/sections/1/all') {
      res.end(JSON.stringify({ MediaContainer: paginate(allMovies, url) }));
      return;
    }

    if (url.pathname === '/library/sections/2/all') {
      if (url.searchParams.get('type') === '4') {
        res.end(JSON.stringify({ MediaContainer: paginate(allEpisodes, url) }));
      } else {
        res.end(JSON.stringify({ MediaContainer: paginate(allShows, url) }));
      }
      return;
    }

    if (url.pathname === '/') {
      res.end(JSON.stringify({ MediaContainer: { friendlyName: 'MockPlex', version: '1.41' } }));
      return;
    }

    if (url.pathname === '/library/sections') {
      res.end(
        JSON.stringify({
          MediaContainer: {
            Directory: [
              { key: '1', title: 'Movies', type: 'movie' },
              { key: '2', title: 'TV Shows', type: 'show' },
            ],
          },
        })
      );
      return;
    }

    res.end(JSON.stringify({ MediaContainer: { Metadata: [], size: 0, totalSize: 0 } }));
  });

  await new Promise<void>((resolve) => {
    mockServer.listen(0, '127.0.0.1', () => {
      const addr = mockServer.address();
      if (addr && typeof addr === 'object') {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

after(async () => {
  if (mockServer) {
    await new Promise<void>((resolve, reject) =>
      mockServer.close((err) => (err ? reject(err) : resolve()))
    );
  }
});

describe('PlexClient pagination and timeouts', () => {
  it('collects all pages for movies and TV episodes and emits progress callbacks', async () => {
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    const movieUpdates: Array<{ fetched: number; total?: number }> = [];
    const movies = await client.getMoviesInSection(
      {
        key: '1',
        title: 'Movies',
        type: 'movie',
        itemCount: 0,
        totalSize: 0,
      },
      (info) => movieUpdates.push(info)
    );
    assert.equal(movies.length, 3);
    assert.deepEqual(
      movies.map((m) => m.title),
      ['Movie One', 'Movie Two', 'Movie Three']
    );
    assert.deepEqual(movieUpdates, [
      { fetched: 2, total: 3 },
      { fetched: 3, total: 3 },
    ]);

    const tvUpdates: Array<{ phase: 'shows' | 'episodes'; fetched: number; total?: number }> = [];
    const { shows, episodes } = await client.getShowsAndEpisodesInSection(
      {
        key: '2',
        title: 'TV Shows',
        type: 'show',
        itemCount: 0,
        totalSize: 0,
      },
      (info) => tvUpdates.push(info)
    );
    assert.equal(shows.length, 1);
    assert.equal(episodes.length, 3);
    assert.equal(shows[0].totalSize, 1750);
    assert.equal(shows[0].highestResolution, '4K');
    assert.deepEqual(tvUpdates, [
      { phase: 'shows', fetched: 1, total: 1 },
      { phase: 'episodes', fetched: 2, total: 3 },
      { phase: 'episodes', fetched: 3, total: 3 },
    ]);
  });

  it('returns an actionable error message when a Plex request times out', async () => {
    const slowClient = new PlexClient(`${baseUrl}/slow`, 'token', 'client-id', 120);
    const result = await slowClient.testConnection();
    assert.equal(result.ok, false);
    assert.ok(result.error, 'Should return an error message');
    assert.match(result.error!, /timed out/i);
    assert.match(result.error!, /LAN IP/i);
    assert.ok(result.error!.includes(baseUrl), 'Error message should include Plex URL');
  });

  it('diagnoses 400 Bad Request delete when allowMediaDeletion is disabled', async () => {
    mockAllowMediaDeletion = false;
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    await assert.rejects(
      () => client.deleteMetadataItem('123'),
      (err: Error) => {
        assert.match(err.message, /Allow media deletion.*disabled/i);
        assert.ok(!err.message.includes('<html>'), 'Should not leak raw HTML');
        return true;
      }
    );
  });

  it('diagnoses 400 Bad Request delete when allowMediaDeletion is enabled', async () => {
    mockAllowMediaDeletion = true;
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    await assert.rejects(
      () => client.deleteMediaVersion('123', '456'),
      (err: Error) => {
        assert.match(err.message, /read-write permissions/i);
        assert.ok(!err.message.includes('<html>'), 'Should not leak raw HTML');
        return true;
      }
    );
  });

  it('retries automatically on transient UND_ERR_SOCKET disconnects', async () => {
    flakyAttempts = 0;
    const client = new PlexClient(`${baseUrl}/flaky`, 'token', 'client-id');
    const libs = await client.getLibraries();
    assert.equal(flakyAttempts, 2);
    assert.equal(libs.length, 1);
    assert.equal(libs[0].title, 'Movies');
  });

  it('returns an actionable message when Plex persistently drops the socket', async () => {
    const client = new PlexClient(`${baseUrl}/drop`, 'token', 'client-id');
    const result = await client.testConnection();
    assert.equal(result.ok, false);
    assert.ok(result.error);
    assert.match(result.error!, /closed the connection unexpectedly/i);
    assert.match(result.error!, /Secure connections/i);
  });

  it('probes 64KB cleanly when Plex sends a full-file Content-Length header', async () => {
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    const result = await client.probePartStream('/library/parts/mismatch/file.mkv', 65536);
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.ok(result.buffer);
    assert.equal(result.buffer!.length, 65536);
    assert.equal(result.buffer![0], 0x1a);
    assert.equal(result.buffer![1], 0x45);
    assert.equal(result.buffer![2], 0xdf);
    assert.equal(result.buffer![3], 0xa3);
  });

  it('retries probePartStream once on HTTP 503 Service Unavailable', async () => {
    busy503Attempts = 0;
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    const result = await client.probePartStream('/library/parts/busy503/file.mkv', 65536);
    assert.equal(busy503Attempts, 2);
    assert.equal(result.ok, true);
    assert.equal(result.status, 206);
    assert.ok(result.buffer);
    assert.equal(result.buffer!.length, 65536);
  });

  it('extracts server accessToken and prioritizes local HTTP connections in parsePlexResources', () => {
    const parsed = parsePlexResources([
      {
        name: 'Non-Server Device',
        provides: 'player',
        accessToken: 'ignore-me',
        connections: [],
      },
      {
        name: 'omvnas',
        provides: 'server',
        clientIdentifier: 'abc-123',
        productVersion: '1.43.3',
        owned: true,
        accessToken: '  srv-token-xyz  ',
        connections: [
          { uri: 'https://relay.plex.direct/', local: false, relay: true, protocol: 'https' },
          { uri: 'https://192-168-1-12.plex.direct:32400/', local: true, relay: false, protocol: 'https' },
          { uri: 'http://192.168.1.12:32400/', local: true, relay: false, protocol: 'http' },
          { uri: 'https://public.example:32400', local: false, relay: false, protocol: 'https' },
        ],
      },
    ]);

    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].name, 'omvnas');
    assert.equal(parsed[0].accessToken, 'srv-token-xyz');
    assert.deepEqual(
      parsed[0].connections.map((c) => c.uri),
      [
        'http://192.168.1.12:32400',
        'https://192-168-1-12.plex.direct:32400',
        'https://public.example:32400',
        'https://relay.plex.direct',
      ]
    );
  });

  it('normalizes pasted Plex API/UI paths and query tokens while keeping proxy prefixes', () => {
    assert.equal(
      normalizePlexUrl('https://192-168-1-12.ff139c8db4fa46629b7989cf2eb402ab.plex.direct:32400/library/sections'),
      'https://192-168-1-12.ff139c8db4fa46629b7989cf2eb402ab.plex.direct:32400'
    );
    assert.equal(
      normalizePlexUrl('https://192.168.1.12:32400/library/sections?X-Plex-Token=secret123'),
      'https://192.168.1.12:32400'
    );
    assert.equal(
      normalizePlexUrl('192.168.1.12:32400/web/index.html#!/server/xyz'),
      'http://192.168.1.12:32400'
    );
    assert.equal(
      normalizePlexUrl('https://plex.example.com/plex/'),
      'https://plex.example.com/plex'
    );
    assert.equal(
      normalizePlexUrl('https://plex.example.com/plex/library/sections'),
      'https://plex.example.com/plex'
    );
  });

  it('logs waiting_headers diagnostics and automatically falls back without includeGuids=1', async () => {
    const client = new PlexClient(`${baseUrl}/slow-headers`, 'token', 'client-id', 150);
    const warnings: Array<{ message: string; details?: string }> = [];
    const movies = await client.getMoviesInSection(
      {
        key: '1',
        title: 'Movies',
        type: 'movie',
        itemCount: 0,
        totalSize: 0,
      },
      undefined,
      (message, details) => warnings.push({ message, details })
    );

    assert.equal(warnings.length, 1);
    assert.match(warnings[0].message, /includeGuids=1/i);
    assert.ok(warnings[0].details && /Phase:\s*waiting_headers/.test(warnings[0].details));
    assert.equal(movies.length, 1);
    assert.equal(movies[0].title, 'Fallback Movie');
    assert.deepEqual(movies[0].guids, ['plex://movie/abc']);
  });

  it('reports reading_body phase with bytes received when Plex stalls mid-response', async () => {
    const client = new PlexClient(`${baseUrl}/stall-body`, 'token', 'client-id', 150);
    await assert.rejects(
      () => client.getLibraries(),
      (err: unknown) => {
        assert.ok(err instanceof PlexRequestError, 'Should reject with PlexRequestError');
        assert.equal(err.phase, 'reading_body');
        assert.match(err.diagnostics, /120 bytes received/);
        assert.match(err.diagnostics, /Content-Length:\s*50000/);
        return true;
      }
    );
  });

  it('sends Accept: */* and retries without Range when Plex returns HTTP 500 on a Range probe', async () => {
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    const result = await client.probePartStream('/library/parts/range500/file.mkv', 65536);
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.ok(result.buffer);
    assert.equal(result.buffer!.length, 65536);
    assert.equal(result.buffer![0], 0x1a);
    assert.equal(result.buffer![1], 0x45);
    assert.equal(result.buffer![2], 0xdf);
    assert.equal(result.buffer![3], 0xa3);
  });

  it('parses playable decision code from Plex universal decision endpoint', async () => {
    const client = new PlexClient(baseUrl, 'token', 'client-id');
    const decision = await client.checkPlaybackDecision('42', 0);
    assert.equal(decision.playable, true);
    assert.equal(decision.code, 1000);
  });
});
