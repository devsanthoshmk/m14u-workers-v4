import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWebServer } from '../web.mjs';

const SAMPLE_ENCRYPTED =
  'ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyTWrUwuHXjMMcXND7DnB3C5v5B08HlbdfsVtiIilAEQnqtQKUDxHFlhw7tS9a8Gtq';
const SAMPLE_SONG = {
  id: 'track-01',
  title: 'Test &amp; Song',
  subtitle: 'Artist',
  header_desc: 'Desc',
  type: 'song',
  perma_url: 'https://www.jiosaavn.com/song/test/track-01',
  image: 'http://c.saavncdn.com/1/art_150x150.jpg',
  language: 'hindi',
  year: '2025',
  play_count: '100',
  explicit_content: '0',
  more_info: {
    album_id: 'alb-1',
    album: 'Album One',
    album_url: 'https://www.jiosaavn.com/album/a/alb-1',
    duration: '120',
    '320kbps': 'true',
    encrypted_media_url: SAMPLE_ENCRYPTED,
    artistMap: { primary_artists: [], featured_artists: [], artists: [] },
  },
};

async function startFixtureServer(t, options = {}) {
  let dist = null;
  if (options.withDist) {
    dist = await mkdtemp(join(tmpdir(), 'm14u-saavn-render-'));
    await mkdir(join(dist, 'assets'));
    await writeFile(join(dist, 'index.html'), '<main>SPA</main>');
    await writeFile(join(dist, 'assets/app.js'), 'export {};');
  }

  const server = createWebServer({
    dist,
    commitSha: 'test-sha',
    ...options,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(async () => {
    await new Promise((done) => server.close(done));
    if (dist) await rm(dist, { recursive: true, force: true });
  });
  const port = server.address().port;
  const reqFn = (path, init) => fetch(`http://127.0.0.1:${port}${path}`, init);
  reqFn.raw = (rawPath) =>
    new Promise((resolve, reject) => {
      const req = httpRequest({ host: '127.0.0.1', port, path: rawPath, method: 'GET' }, (res) => {
        res.resume();
        res.on('end', () => resolve({ status: res.statusCode }));
      });
      req.on('error', reject);
      req.end();
    });
  return reqFn;
}

test('serves /healthz without upstream I/O, optional dist static files, CORS preflight, and /api/version', async (t) => {
  let upstreamCalls = 0;
  const request = await startFixtureServer(t, {
    withDist: true,
    fetch: async () => {
      upstreamCalls++;
      return Response.json({});
    },
  });

  const health = await request('/healthz');
  assert.equal(health.status, 200);
  assert.deepEqual(await health.json(), { ok: true });
  assert.equal((await request('/healthz', { method: 'HEAD' })).status, 200);
  assert.equal(upstreamCalls, 0);

  assert.equal(await (await request('/album/123')).text(), '<main>SPA</main>');
  assert.match((await request('/assets/app.js')).headers.get('cache-control'), /immutable/);
  assert.equal((await request('/assets/missing.js')).status, 404);
  assert.equal((await request('/api/unknown')).status, 404);

  const preflight = await request('/api/audio/track-01', { method: 'OPTIONS' });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), '*');
  assert.equal(preflight.headers.get('access-control-allow-headers'), 'Range, If-Range, Content-Type');
  assert.match(preflight.headers.get('access-control-expose-headers'), /ETag/);

  const ver = await request('/api/version');
  assert.equal(ver.status, 200);
  assert.deepEqual(await ver.json(), {
    success: true,
    data: {
      contractVersion: 1,
      commit: 'test-sha',
      mode: 'relay',
      capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists'],
    },
  });

  const discoveryReq = await startFixtureServer(t, { enableDiscovery: true });
  const discoveryVer = await (await discoveryReq('/api/version')).json();
  assert.deepEqual(discoveryVer.data.capabilities, [
    'search',
    'audio',
    'version',
    'suggestions',
    'albums',
    'playlists',
    'artists',
    'trending',
    'browse',
  ]);
});

test('relays 206 range, If-Range ETag match/mismatch, 416, HEAD, truncated stream without Content-Length, and CDN allowlist', async (t) => {
  const strongEtag = '"abc123strong"';
  const request = await startFixtureServer(t, {
    fetch: async (url) => {
      const id = new URL(url).searchParams.get('pids');
      if (id === 'evil') {
        return Response.json({
          songs: [{ id: 'evil', more_info: { encrypted_media_url: 'ID2ieOjCrweBDYef8HfYDR+VfhSPp28iGllGvzQ+nF+QPNKUa/7R1A==' } }],
        });
      }
      return Response.json({ songs: [SAMPLE_SONG] });
    },
    fetchMedia: async (url, { method, redirect, headers }) => {
      assert.equal(redirect, 'error');
      assert.equal(headers['accept-encoding'], 'identity');
      assert.equal(headers.cookie, undefined);

      if (String(url).endsWith('_320.mp4') && headers.range === 'bytes=0-1') {
        return new Response('missing 320', { status: 404 });
      }
      if (String(url).endsWith('_96.mp4') && headers.range === 'bytes=0-1') {
        return new Response(new Uint8Array([9, 8]), {
          status: 206,
          headers: {
            'content-length': '2',
            'content-range': 'bytes 0-1/10',
            'accept-ranges': 'bytes',
            'content-type': 'audio/mp4',
            etag: strongEtag,
          },
        });
      }
      if (method === 'HEAD') {
        return new Response(null, {
          status: 200,
          headers: { 'content-length': '10', 'content-type': 'audio/mp4', 'accept-ranges': 'bytes', etag: strongEtag },
        });
      }
      if (headers.range === 'bytes=100-') {
        return new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'content-type': 'text/plain', 'content-range': 'bytes */10' },
        });
      }
      if (headers.range === 'bytes=101-') {
        return new Response('Missing Content-Range', {
          status: 416,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (headers.range === 'bytes=0-5') {
        return new Response(new Uint8Array([0, 1, 2]), {
          status: 206,
          headers: {
            'content-length': '3',
            'content-range': 'bytes 0-2/100',
            'content-type': 'audio/mp4',
          },
        });
      }
      if (headers.range === 'bytes=-4') {
        return new Response(new Uint8Array([6, 7, 8, 9]), {
          status: 206,
          headers: {
            'content-range': 'bytes 6-9/10',
            'content-type': 'audio/mp4',
          },
        });
      }
      if (headers.range === 'bytes=5-') {
        return new Response(new Uint8Array([5, 6, 7, 8, 9]), {
          status: 206,
          headers: {
            'content-length': '5',
            'content-range': 'bytes 5-9/10',
            'content-type': 'audio/mp4',
          },
        });
      }
      if (headers.range === 'bytes=3-5' && headers['if-range'] === '"trunc-no-cl"') {
        return new Response(
          new ReadableStream({
            start(controller) {
              controller.enqueue(new Uint8Array([3, 4]));
              controller.close();
            },
          }),
          {
            status: 206,
            headers: {
              'content-range': 'bytes 3-5/10',
              'content-type': 'audio/mp4',
            },
          },
        );
      }
      if (headers['if-range'] === '"stale"') {
        return new Response(new Uint8Array(10), {
          status: 200,
          headers: { 'content-length': '10', 'content-type': 'audio/mp4', etag: strongEtag },
        });
      }
      assert.equal(headers.range, 'bytes=3-5');
      assert.equal(headers['if-range'], strongEtag);
      return new Response(new Uint8Array([3, 4, 5]), {
        status: 206,
        headers: {
          'content-length': '3',
          'content-range': 'bytes 3-5/10',
          'accept-ranges': 'bytes',
          'content-type': 'audio/mp4',
          etag: strongEtag,
        },
      });
    },
  });

  // Strict raw path checks reject dot segments and encoded spaces
  assert.equal((await request.raw('/api/audio/./track-01')).status, 400);
  assert.equal((await request('/api/audio/%20track-01%20')).status, 400);

  // Candidate fallback (_320 404 -> _96 206) before sending headers
  const fallbackRes = await request('/api/audio/track-01', { headers: { range: 'bytes=0-1' } });
  assert.equal(fallbackRes.status, 206);
  assert.deepEqual(new Uint8Array(await fallbackRes.arrayBuffer()), new Uint8Array([9, 8]));

  // Matching If-Range strong ETag returns 206
  const rangeRes = await request('/api/audio/track-01', {
    headers: { range: 'bytes=3-5', 'if-range': strongEtag, cookie: 'secret=1' },
  });
  assert.equal(rangeRes.status, 206);
  assert.equal(rangeRes.headers.get('etag'), strongEtag);
  assert.equal(rangeRes.headers.get('content-range'), 'bytes 3-5/10');
  assert.equal(rangeRes.headers.get('x-content-type-options'), 'nosniff');
  assert.deepEqual(new Uint8Array(await rangeRes.arrayBuffer()), new Uint8Array([3, 4, 5]));

  // Suffix & open range requests pass Content-Range verification
  const suffixRes = await request('/api/audio/track-01', { headers: { range: 'bytes=-4' } });
  assert.equal(suffixRes.status, 206);
  assert.deepEqual(new Uint8Array(await suffixRes.arrayBuffer()), new Uint8Array([6, 7, 8, 9]));
  const openRes = await request('/api/audio/track-01', { headers: { range: 'bytes=5-' } });
  assert.equal(openRes.status, 206);
  assert.deepEqual(new Uint8Array(await openRes.arrayBuffer()), new Uint8Array([5, 6, 7, 8, 9]));

  // Mismatched 206 Content-Range (bytes 0-2/100 for bytes=0-5) rejected BEFORE sending headers (502)
  const mismatchRangeRes = await request('/api/audio/track-01', { headers: { range: 'bytes=0-5' } });
  assert.equal(mismatchRangeRes.status, 502);

  // Mismatched If-Range returns full 200 without synthetic seek
  const mismatchRes = await request('/api/audio/track-01', {
    headers: { range: 'bytes=3-5', 'if-range': '"stale"' },
  });
  assert.equal(mismatchRes.status, 200);
  assert.equal((await mismatchRes.arrayBuffer()).byteLength, 10);

  // HEAD returns headers and empty body
  const headRes = await request('/api/audio/track-01', { method: 'HEAD' });
  assert.equal(headRes.status, 200);
  assert.equal(headRes.headers.get('content-length'), '10');
  assert.equal(await headRes.text(), '');

  // 416 with text/plain + valid Content-Range is allowed; 416 missing Content-Range is rejected (502)
  const unsatisfiable = await request('/api/audio/track-01', { headers: { range: 'bytes=100-' } });
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */10');
  assert.equal((await request('/api/audio/track-01', { headers: { range: 'bytes=101-' } })).status, 502);

  // Truncated bytes=3-5 stream WITHOUT Content-Length aborts mid-transfer
  const truncRes = await request('/api/audio/track-01', {
    headers: { range: 'bytes=3-5', 'if-range': '"trunc-no-cl"' },
  });
  assert.equal(truncRes.status, 206);
  await assert.rejects(() => truncRes.arrayBuffer());

  // Non-allowlisted CDN host rejected before fetchMedia
  const evilRes = await request('/api/audio/evil');
  assert.equal(evilRes.status, 502);
  assert.equal((await evilRes.json()).message, 'No playable audio URL');
});

test('enforces 503 text/html non-retry, transport non-fallback, and separate cdnHeaderTimeoutMs vs transfer ceiling', async (t) => {
  let mediaCalls = [];
  const challengeReq = await startFixtureServer(t, {
    fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
    fetchMedia: async (url) => {
      mediaCalls.push(String(url));
      return new Response('<html><body>Just a moment...</body></html>', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      });
    },
  });
  assert.equal((await challengeReq('/api/audio/track-01')).status, 502);
  assert.equal(mediaCalls.length, 1, '503 text/html must neither retry nor fall back across bitrates');

  mediaCalls = [];
  const slowHeaderReq = await startFixtureServer(t, {
    cdnHeaderTimeoutMs: 25,
    mediaTransferCeilingMs: 500,
    fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
    fetchMedia: async (url, { signal }) => {
      mediaCalls.push(String(url));
      if (mediaCalls.length === 1) {
        return new Promise((_resolve, reject) => {
          signal.addEventListener('abort', () => reject(signal.reason), { once: true });
        });
      }
      assert.fail('must not fall back after header timeout');
    },
  });
  assert.equal((await slowHeaderReq('/api/audio/track-01')).status, 502);
  assert.equal(mediaCalls.length, 1);

  // Fast headers (<25ms) followed by slower body transfer (>40ms) succeeds within mediaTransferCeilingMs
  const slowBodyReq = await startFixtureServer(t, {
    cdnHeaderTimeoutMs: 25,
    mediaTransferCeilingMs: 500,
    fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
    fetchMedia: async () =>
      new Response(
        new ReadableStream({
          async start(controller) {
            controller.enqueue(new Uint8Array([1, 2]));
            await new Promise((r) => setTimeout(r, 45));
            controller.enqueue(new Uint8Array([3, 4]));
            controller.close();
          },
        }),
        { status: 200, headers: { 'content-length': '4', 'content-type': 'audio/mp4' } },
      ),
  });
  const slowBodyRes = await slowBodyReq('/api/audio/track-01');
  assert.equal(slowBodyRes.status, 200);
  assert.deepEqual(new Uint8Array(await slowBodyRes.arrayBuffer()), new Uint8Array([1, 2, 3, 4]));
});

test('preserves Render compatibility catalog routes, bounds, and share-link validation', async (t) => {
  const seenCalls = [];
  const request = await startFixtureServer(t, {
    fetch: async (url) => {
      const u = new URL(url);
      const op = u.searchParams.get('__call');
      seenCalls.push({ op, params: Object.fromEntries(u.searchParams) });
      if (op === 'search.getResults') {
        return Response.json({
          total: '42',
          start: '0',
          results: [{ ...SAMPLE_SONG, title: 'A &amp;amp; B' }],
        });
      }
      if (op === 'autocomplete.get') {
        return Response.json({
          topquery: {
            data: [
              {
                id: 'tq1',
                title: 'Top Song',
                image: 'http://c.saavncdn.com/tq_150x150.jpg',
                perma_url: 'https://www.jiosaavn.com/song/top/tq1',
                type: 'song',
                description: 'Desc',
                more_info: { album: 'Top Alb', language: 'hindi', primary_artists: 'Arijit', singers: 'Arijit' },
              },
            ],
            position: 0,
          },
          songs: {
            data: [
              {
                id: 'sq1',
                title: 'Search Song',
                image: 'http://c.saavncdn.com/sq_150x150.jpg',
                perma_url: 'https://www.jiosaavn.com/song/s/sq1',
                type: 'song',
                more_info: { album: 'Alb', language: 'hindi', primary_artists: 'Artist', singers: 'Artist' },
              },
            ],
            position: 1,
          },
          albums: {
            data: [
              {
                id: 'sa1',
                title: 'Search Album',
                image: 'http://c.saavncdn.com/sa_150x150.jpg',
                perma_url: 'https://www.jiosaavn.com/album/sa/sa1',
                type: 'album',
                more_info: { music: 'Composer', year: '2024', song_pids: 's1', language: 'hindi' },
              },
            ],
            position: 2,
          },
          artists: {
            data: [
              {
                id: 'sar1',
                title: 'Search Artist',
                image: 'http://c.saavncdn.com/sar_150x150.jpg',
                type: 'artist',
                description: 'Singer',
                position: 0,
              },
            ],
            position: 3,
          },
          playlists: {
            data: [
              {
                id: 'spl1',
                title: 'Search Playlist',
                image: 'http://c.saavncdn.com/spl_150x150.jpg',
                perma_url: 'https://www.jiosaavn.com/featured/pl/spl1',
                type: 'playlist',
                more_info: { language: 'hindi' },
              },
            ],
            position: 4,
          },
        });
      }
      if (op === 'search.getAlbumResults') {
        return Response.json({
          total: 1,
          start: 0,
          results: [
            {
              id: 'a1',
              title: 'Album One',
              header_desc: 'Desc',
              perma_url: 'https://www.jiosaavn.com/album/a/a1',
              year: '2024',
              type: 'album',
              play_count: '5',
              language: 'hindi',
              explicit_content: '0',
              image: 'http://c.saavncdn.com/a1_150x150.jpg',
              more_info: {
                artistMap: {
                  primary_artists: [
                    { id: 'ar1', name: 'Artist', role: 'singer', image: 'http://c.saavncdn.com/ar1_150x150.jpg', type: 'artist', perma_url: 'https://www.jiosaavn.com/artist/a/ar1' },
                  ],
                  featured_artists: [],
                  artists: [],
                },
              },
            },
          ],
        });
      }
      if (op === 'search.getArtistResults') {
        return Response.json({
          total: 1,
          start: 0,
          results: [
            {
              id: 'ar1',
              name: 'Artist',
              role: 'singer',
              image: 'http://c.saavncdn.com/ar1_150x150.jpg',
              type: 'artist',
              perma_url: 'https://www.jiosaavn.com/artist/a/ar1',
            },
          ],
        });
      }
      if (op === 'search.getPlaylistResults') {
        return Response.json({
          total: 1,
          start: 0,
          results: [
            {
              id: 'pl1',
              title: 'List',
              type: 'playlist',
              image: 'http://c.saavncdn.com/pl1_150x150.jpg',
              perma_url: 'https://www.jiosaavn.com/featured/list/pl1',
              explicit_content: '0',
              more_info: { song_count: '2', language: 'hindi' },
            },
          ],
        });
      }
      if (op === 'content.getAlbumDetails' || op === 'webapi.get') {
        if (u.searchParams.get('type') === 'artist') {
          return Response.json({
            artistId: 'ar1',
            name: 'Artist',
            type: 'artist',
            image: 'http://c.saavncdn.com/ar1_150x150.jpg',
            perma_url: 'https://www.jiosaavn.com/artist/a/ar1',
            topSongs: [SAMPLE_SONG],
            topAlbums: [{ id: 'a1', title: 'Album', type: 'album', perma_url: 'https://www.jiosaavn.com/album/a/a1', image: 'http://c.saavncdn.com/a1_150x150.jpg', more_info: { artistMap: {} } }],
          });
        }
        if (u.searchParams.get('type') === 'playlist') {
          return Response.json({
            id: 'pl1',
            title: 'Playlist',
            type: 'playlist',
            perma_url: 'https://www.jiosaavn.com/featured/pl/pl1',
            image: 'http://c.saavncdn.com/pl1_150x150.jpg',
            list: [SAMPLE_SONG],
            more_info: { artists: [{ id: 'ar1', name: 'Artist', role: 'singer', image: '', perma_url: '' }] },
          });
        }
        return Response.json({
          id: 'alb1',
          title: 'Album',
          type: 'album',
          perma_url: 'https://www.jiosaavn.com/album/a/alb1',
          image: 'http://c.saavncdn.com/alb1_150x150.jpg',
          list: [SAMPLE_SONG],
          more_info: {
            song_count: '1',
            artistMap: {
              primary_artists: [{ id: 'ar1', name: 'Artist', role: 'singer', image: '', perma_url: '' }],
              featured_artists: [],
              artists: [],
            },
          },
        });
      }
      if (op === 'playlist.getDetails') {
        return Response.json({
          id: 'pl1',
          title: 'Playlist',
          type: 'playlist',
          perma_url: 'https://www.jiosaavn.com/featured/pl/pl1',
          image: 'http://c.saavncdn.com/pl1_150x150.jpg',
          list: [SAMPLE_SONG],
          more_info: { artists: [{ id: 'ar1', name: 'Artist', role: 'singer', image: '', perma_url: '' }] },
        });
      }
      if (op === 'artist.getArtistPageDetails') {
        return Response.json({
          artistId: 'ar1',
          name: 'Artist',
          type: 'artist',
          image: 'http://c.saavncdn.com/ar1_150x150.jpg',
          perma_url: 'https://www.jiosaavn.com/artist/a/ar1',
          topSongs: [SAMPLE_SONG],
          topAlbums: [{ id: 'a1', title: 'Album', type: 'album', perma_url: 'https://www.jiosaavn.com/album/a/a1', image: 'http://c.saavncdn.com/a1_150x150.jpg', more_info: { artistMap: {} } }],
        });
      }
      if (op === 'artist.getArtistMoreSong') {
        return Response.json({ topSongs: { total: 1, songs: [SAMPLE_SONG] } });
      }
      if (op === 'artist.getArtistMoreAlbum') {
        return Response.json({
          topAlbums: {
            total: 1,
            albums: [
              {
                id: 'a1',
                title: 'Artist Album',
                type: 'album',
                perma_url: 'https://www.jiosaavn.com/album/a/a1',
                image: 'http://c.saavncdn.com/a1_150x150.jpg',
                more_info: { song_count: '1', artistMap: { primary_artists: [], featured_artists: [], artists: [] } },
              },
            ],
          },
        });
      }
      if (op === 'song.getDetails') {
        return Response.json({ songs: [SAMPLE_SONG] });
      }
      if (op === 'webradio.createEntityStation') {
        const entityId = JSON.parse(u.searchParams.get('entity_id') || '[]')[0];
        if (entityId === 'fail-station') return Response.json({});
        return Response.json({ stationid: entityId === 'empty-station' ? 'st-empty' : 'st-ok' });
      }
      if (op === 'webradio.getSong') {
        const sid = u.searchParams.get('stationid');
        if (sid === 'st-empty') return Response.json({ stationid: 'st-empty' });
        return Response.json({
          stationid: 'st-ok',
          0: { song: { ...SAMPLE_SONG, id: 'seed-1', title: 'Seed' } },
          1: { song: { ...SAMPLE_SONG, id: 'rec-1', title: 'First &amp; Rec' } },
          2: { song: { ...SAMPLE_SONG, id: 'rec-1', title: 'Dup Rec' } },
        });
      }
      return Response.json({});
    },
  });

  const songSearch = await request('/api/search/songs?query=believer');
  assert.equal(songSearch.status, 200);
  const songSearchJson = await songSearch.json();
  assert.equal(songSearchJson.meta, undefined);
  assert.equal(songSearchJson.data.total, '42');
  assert.equal(songSearchJson.data.start, '0');
  assert.equal(songSearchJson.data.results[0].name, 'A &amp;amp; B');
  assert.equal(songSearchJson.data.results[0].duration, 120);
  assert.deepEqual(Object.keys(songSearchJson.data.results[0].artists), ['primary', 'featured', 'all']);
  assert.equal(songSearchJson.data.results[0].downloadUrl.length, 5);
  assert.equal(seenCalls.at(-1).params.n, '10');

  const normSongSearch = await (await request('/api/search/songs?query=believer&format=normalized')).json();
  assert.deepEqual(normSongSearch.meta, { entitiesDecoded: true });
  assert.equal(normSongSearch.data.total, 42);
  assert.equal(normSongSearch.data.results[0].name, 'A &amp; B');

  // Legacy Render /api/songs/:id/suggestions parity vs format=normalized
  const failedStation = await request('/api/songs/fail-station/suggestions');
  assert.equal(failedStation.status, 500);
  assert.deepEqual(await failedStation.json(), { success: false, message: 'could not create station' });

  const emptyStation = await request('/api/songs/empty-station/suggestions');
  assert.equal(emptyStation.status, 200);
  assert.deepEqual(await emptyStation.json(), { success: true, data: [] });

  const legacySug = await (await request('/api/songs/seed-1/suggestions')).json();
  assert.deepEqual(legacySug.data.map((s) => s.id), ['seed-1', 'rec-1', 'rec-1']);
  assert.equal(legacySug.data[1].name, 'First &amp; Rec');

  const normSug = await (await request('/api/songs/seed-1/suggestions?format=normalized')).json();
  assert.deepEqual(normSug.meta, { entitiesDecoded: true });
  assert.deepEqual(normSug.data.map((s) => s.id), ['rec-1']);
  assert.equal(normSug.data[0].name, 'First & Rec');

  const globalSearchRes = await request('/api/search?query=test');
  assert.equal(globalSearchRes.status, 200);
  const globalSearch = await globalSearchRes.json();
  assert.equal(globalSearch.data.topQuery.results[0].id, 'tq1');
  assert.equal(globalSearch.data.songs.results[0].id, 'sq1');
  assert.equal(globalSearch.data.songs.results[0].url, 'https://www.jiosaavn.com/song/s/sq1');
  assert.equal(globalSearch.data.songs.results[0].image.length, 3);
  assert.equal(globalSearch.data.albums.results[0].id, 'sa1');
  assert.equal(globalSearch.data.artists.results[0].id, 'sar1');
  assert.equal(globalSearch.data.playlists.results[0].id, 'spl1');

  const albumSearchRes = await request('/api/search/albums?query=test');
  assert.equal(albumSearchRes.status, 200);
  const albumSearch = await albumSearchRes.json();
  assert.equal(albumSearch.data.total, 1);
  assert.equal(albumSearch.data.start, 0);
  assert.equal(albumSearch.data.results[0].id, 'a1');
  assert.equal(albumSearch.data.results[0].name, 'Album One');
  assert.equal(albumSearch.data.results[0].url, 'https://www.jiosaavn.com/album/a/a1');
  assert.equal(albumSearch.data.results[0].image.length, 3);
  assert.equal(albumSearch.data.results[0].artists.primary[0].id, 'ar1');

  const artistSearchRes = await request('/api/search/artists?query=test');
  assert.equal(artistSearchRes.status, 200);
  const artistSearch = await artistSearchRes.json();
  assert.equal(artistSearch.data.total, 1);
  assert.equal(artistSearch.data.start, 0);
  assert.equal(artistSearch.data.results[0].id, 'ar1');
  assert.equal(artistSearch.data.results[0].name, 'Artist');
  assert.equal(artistSearch.data.results[0].url, 'https://www.jiosaavn.com/artist/a/ar1');
  assert.equal(artistSearch.data.results[0].image.length, 3);

  const playlistSearchRes = await request('/api/search/playlists?query=test');
  assert.equal(playlistSearchRes.status, 200);
  const playlistSearch = await playlistSearchRes.json();
  assert.equal(playlistSearch.data.total, 1);
  assert.equal(playlistSearch.data.start, 0);
  assert.equal(playlistSearch.data.results[0].id, 'pl1');
  assert.equal(playlistSearch.data.results[0].name, 'List');
  assert.equal(playlistSearch.data.results[0].url, 'https://www.jiosaavn.com/featured/list/pl1');
  assert.equal(playlistSearch.data.results[0].image.length, 3);

  const albumRes = await request('/api/albums?id=alb1');
  assert.equal(albumRes.status, 200);
  const albumJson = await albumRes.json();
  assert.equal(albumJson.data.id, 'alb1');
  assert.equal(albumJson.data.name, 'Album');
  assert.equal(albumJson.data.url, 'https://www.jiosaavn.com/album/a/alb1');
  assert.equal(albumJson.data.image.length, 3);
  assert.equal(albumJson.data.artists.primary[0].id, 'ar1');
  assert.equal(albumJson.data.songs[0].id, 'track-01');

  const playlistRes = await request('/api/playlists?id=pl1');
  assert.equal(playlistRes.status, 200);
  const playlistJson = await playlistRes.json();
  assert.equal(playlistJson.data.id, 'pl1');
  assert.equal(playlistJson.data.name, 'Playlist');
  assert.equal(playlistJson.data.url, 'https://www.jiosaavn.com/featured/pl/pl1');
  assert.equal(playlistJson.data.image.length, 3);
  assert.equal(playlistJson.data.artists[0].id, 'ar1');
  assert.equal(playlistJson.data.songs[0].id, 'track-01');

  assert.equal((await request('/api/playlists')).status, 400);
  assert.equal((await request('/api/playlists?link=https://evil.com/featured/x/pl1')).status, 400);
  assert.equal(
    (await request('/api/playlists?link=https://www.jiosaavn.com/featured/hits/AMoxtXyKHoU_')).status,
    200,
  );

  for (const artistPath of ['/api/artists?id=ar1', '/api/artists/ar1']) {
    const artistRes = await request(artistPath);
    assert.equal(artistRes.status, 200);
    const artistJson = await artistRes.json();
    assert.equal(artistJson.data.id, 'ar1');
    assert.equal(artistJson.data.name, 'Artist');
    assert.equal(artistJson.data.url, 'https://www.jiosaavn.com/artist/a/ar1');
    assert.equal(artistJson.data.image.length, 3);
    assert.equal(artistJson.data.topSongs[0].id, 'track-01');
    assert.equal(artistJson.data.topAlbums[0].id, 'a1');
  }

  const artistSongsRes = await request('/api/artists/ar1/songs');
  assert.equal(artistSongsRes.status, 200);
  const artistSongs = await artistSongsRes.json();
  assert.equal(artistSongs.data.total, 1);
  assert.equal(artistSongs.data.songs[0].id, 'track-01');
  assert.equal(artistSongs.data.songs[0].name, 'Test &amp; Song');
  assert.equal(artistSongs.data.songs[0].image.length, 3);
  assert.equal(artistSongs.data.songs[0].url, 'https://www.jiosaavn.com/song/test/track-01');
  assert.deepEqual(Object.keys(artistSongs.data.songs[0].artists), ['primary', 'featured', 'all']);

  const artistAlbumsRes = await request('/api/artists/ar1/albums');
  assert.equal(artistAlbumsRes.status, 200);
  const artistAlbums = await artistAlbumsRes.json();
  assert.equal(artistAlbums.data.total, 1);
  assert.equal(artistAlbums.data.albums[0].id, 'a1');
  assert.equal(artistAlbums.data.albums[0].name, 'Artist Album');
  assert.equal(artistAlbums.data.albums[0].image.length, 3);
  assert.equal(artistAlbums.data.albums[0].url, 'https://www.jiosaavn.com/album/a/a1');
  assert.deepEqual(Object.keys(artistAlbums.data.albums[0].artists), ['primary', 'featured', 'all']);

  const songsByIdRes = await request('/api/songs?ids=track-01');
  assert.equal(songsByIdRes.status, 200);
  const songsById = await songsByIdRes.json();
  assert.equal(songsById.data[0].id, 'track-01');
  assert.equal(songsById.data[0].name, 'Test &amp; Song');
  assert.equal(songsById.data[0].url, 'https://www.jiosaavn.com/song/test/track-01');
  assert.equal(songsById.data[0].image.length, 3);
  assert.deepEqual(Object.keys(songsById.data[0].artists), ['primary', 'featured', 'all']);
  assert.equal((await request('/api/songs')).status, 400);

  // Upstream HTTP 200 { error } / { status: 'failure' } maps to 502 instead of 404 or 200 []
  const errorReq = await startFixtureServer(t, {
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'song.getDetails') return Response.json({ error: { code: 'API_ERROR', msg: 'failed' } });
      if (op === 'search.getAlbumResults') return Response.json({ status: 'failure' });
      return Response.json({ error: 'upstream error' });
    },
  });
  assert.equal((await errorReq('/api/audio/track-01')).status, 502);
  assert.equal((await errorReq('/api/songs/track-01')).status, 502);
  assert.equal((await errorReq('/api/search/albums?query=test')).status, 502);
  assert.equal((await errorReq('/api/albums?id=alb1')).status, 502);
});

test('aborts 404/410 CDN challenges, rejects bodyless GET 206/200, omits missing Render artists, and maps suggestions 404', async (t) => {
  // 1. 404 text/html and 410 Turnstile challenges abort immediately without bitrate fallback
  for (const [status, body, contentType] of [
    [404, '<html>Access Denied</html>', 'text/html'],
    [410, 'Verify you are human cf-turnstile', 'text/plain'],
  ]) {
    const mediaCalls = [];
    const req = await startFixtureServer(t, {
      fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
      fetchMedia: async (url) => {
        mediaCalls.push(String(url));
        return new Response(body, { status, headers: { 'content-type': contentType } });
      },
    });
    const res = await req('/api/audio/track-01');
    assert.equal(res.status, 502);
    assert.equal(mediaCalls.length, 1);
  }

  // 2. Bodyless GET 206 or 200 with positive Content-Length rejected with 502 before sending headers
  const bodylessReq = await startFixtureServer(t, {
    fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
    fetchMedia: async (_url, { headers }) => {
      if (headers.range) {
        return new Response(null, {
          status: 206,
          headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-9/100', 'content-length': '10' },
        });
      }
      return new Response(null, {
        status: 200,
        headers: { 'content-type': 'audio/mp4', 'content-length': '10' },
      });
    },
  });
  const bodyless206 = await bodylessReq('/api/audio/track-01', { headers: { range: 'bytes=0-9' } });
  assert.equal(bodyless206.status, 502);
  assert.deepEqual(await bodyless206.json(), { success: false, message: 'Audio CDN unavailable' });
  const bodyless200 = await bodylessReq('/api/audio/track-01');
  assert.equal(bodyless200.status, 502);

  // 3. Legacy Render search preserves untrimmed language, non-song rows, omits missing artist groups, and maps webradio.getSong 404 to 404
  const compatReq = await startFixtureServer(t, {
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'search.getResults') {
        return Response.json({
          total: 2,
          start: 0,
          results: [
            {
              id: 's-min',
              title: 'Minimal',
              type: 'song',
              perma_url: '',
              image: '',
              language: ' hindi ',
              more_info: { duration: '90', artistMap: { primary_artists: [] } },
            },
            {
              id: 'alb-row',
              title: 'Album Row',
              type: 'album',
              perma_url: '',
              image: '',
              language: ' tamil ',
            },
          ],
        });
      }
      if (op === 'webradio.createEntityStation') {
        return Response.json({ stationid: 'st-404' });
      }
      if (op === 'webradio.getSong') {
        return new Response(JSON.stringify({ error: 'missing' }), {
          status: 404,
          headers: { 'content-type': 'application/json' },
        });
      }
      return Response.json({});
    },
  });

  const searchJson = await (await compatReq('/api/search/songs?query=minimal')).json();
  assert.equal(searchJson.data.results.length, 2);
  assert.equal(searchJson.data.results[0].language, ' hindi ');
  assert.equal(searchJson.data.results[1].id, 'alb-row');
  assert.equal(searchJson.data.results[1].language, ' tamil ');
  assert.deepEqual(Object.keys(searchJson.data.results[0].artists), ['primary']);

  const normSearchJson = await (await compatReq('/api/search/songs?query=minimal&format=normalized')).json();
  assert.equal(normSearchJson.data.results.length, 1);
  assert.equal(normSearchJson.data.results[0].language, 'hindi');

  const sug404 = await compatReq('/api/songs/seed-1/suggestions');
  assert.equal(sug404.status, 404);
  assert.deepEqual(await sug404.json(), { success: false, message: 'no suggestions found for the given song' });

  const normSugErr = await compatReq('/api/songs/seed-1/suggestions?format=normalized');
  assert.equal(normSugErr.status, 502);
});

test('enforces exact legacy golden parity, format=normalized deltas, anonymous trending, and 502 schema drift rejection across all Render routes', async (t) => {
  const goldenSongRaw = {
    id: 'g-song-1',
    title: 'A &amp;amp; B &#039;26&#39;',
    type: 'song',
    year: '2025',
    perma_url: 'https://www.jiosaavn.com/song/ab/g-song-1',
    image: 'http://c.saavncdn.com/1/song_150x150.jpg',
    language: ' hindi ',
    play_count: '420',
    explicit_content: '1',
    more_info: {
      release_date: '2025-01-15',
      duration: '185',
      label: 'Label &amp; Co',
      has_lyrics: 'true',
      lyrics_id: 'lyr-1',
      copyright_text: 'Copyright &amp; 2025',
      album_id: 'g-alb-1',
      album: 'Album &amp; One',
      album_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
      encrypted_media_url: SAMPLE_ENCRYPTED,
      artistMap: {
        primary_artists: [
          {
            id: 'g-ar-1',
            name: 'Tom &amp; Jerry',
            role: 'singer',
            image: 'http://c.saavncdn.com/1/ar_50x50.jpg',
            type: 'artist',
            perma_url: 'https://www.jiosaavn.com/artist/tj/g-ar-1',
          },
        ],
        featured_artists: [],
        // artists omitted intentionally to verify missing-vs-empty artist group parity
      },
    },
  };

  const expectedImgs = (path) => [
    { quality: '50x50', url: `https://c.saavncdn.com/1/${path}_50x50.jpg` },
    { quality: '150x150', url: `https://c.saavncdn.com/1/${path}_150x150.jpg` },
    { quality: '500x500', url: `https://c.saavncdn.com/1/${path}_500x500.jpg` },
  ];
  const expectedLinks = [
    { quality: '12kbps', url: 'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_12.mp4' },
    { quality: '48kbps', url: 'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_48.mp4' },
    { quality: '96kbps', url: 'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_96.mp4' },
    { quality: '160kbps', url: 'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_160.mp4' },
    { quality: '320kbps', url: 'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_320.mp4' },
  ];
  const expectedArtist = (decode) => ({
    id: 'g-ar-1',
    name: decode ? 'Tom & Jerry' : 'Tom &amp; Jerry',
    role: 'singer',
    image: expectedImgs('ar'),
    type: 'artist',
    url: 'https://www.jiosaavn.com/artist/tj/g-ar-1',
  });
  const expectedSong = (decode) => ({
    id: 'g-song-1',
    name: decode ? "A &amp; B '26'" : 'A &amp;amp; B &#039;26&#39;',
    type: 'song',
    year: '2025',
    releaseDate: '2025-01-15',
    duration: 185,
    label: decode ? 'Label & Co' : 'Label &amp; Co',
    explicitContent: true,
    playCount: 420,
    language: decode ? 'hindi' : ' hindi ',
    hasLyrics: true,
    lyricsId: 'lyr-1',
    url: 'https://www.jiosaavn.com/song/ab/g-song-1',
    copyright: decode ? 'Copyright & 2025' : 'Copyright &amp; 2025',
    album: {
      id: 'g-alb-1',
      name: decode ? 'Album & One' : 'Album &amp; One',
      url: 'https://www.jiosaavn.com/album/one/g-alb-1',
    },
    artists: decode
      ? { primary: [expectedArtist(true)], featured: [], all: [] }
      : { primary: [expectedArtist(false)], featured: [] },
    image: expectedImgs('song'),
    downloadUrl: expectedLinks,
  });

  const trendingCalls = [];
  const req = await startFixtureServer(t, {
    enableDiscovery: true,
    fetch: async (url, init) => {
      const u = new URL(url);
      const op = u.searchParams.get('__call');
      if (op === 'search.getResults') {
        return Response.json({ total: '42', start: '0', results: [goldenSongRaw] });
      }
      if (op === 'autocomplete.get') {
        return Response.json({
          topquery: {
            data: [
              {
                id: 'tq1',
                title: 'A &amp;amp; B',
                image: 'http://c.saavncdn.com/1/tq_150x150.jpg',
                perma_url: 'https://www.jiosaavn.com/song/tq/tq1',
                type: 'song',
                description: 'Desc &amp; More',
                more_info: { album: 'Alb &amp; 1', language: ' hindi ', primary_artists: 'A &amp; B', singers: 'A &amp; B' },
              },
            ],
            position: 0,
          },
          songs: { data: [], position: 1 },
          albums: { data: [], position: 2 },
          artists: { data: [], position: 3 },
          playlists: { data: [], position: 4 },
        });
      }
      if (op === 'search.getAlbumResults') {
        return Response.json({
          total: 1,
          start: 0,
          results: [
            {
              id: 'g-alb-1',
              title: 'A &amp;amp; B Album',
              header_desc: 'Desc &amp; 1',
              perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
              year: '2025',
              type: 'album',
              play_count: '50',
              language: ' tamil ',
              explicit_content: '0',
              image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
              more_info: { artistMap: { primary_artists: goldenSongRaw.more_info.artistMap.primary_artists, featured_artists: [] } },
            },
          ],
        });
      }
      if (op === 'search.getArtistResults') {
        return Response.json({
          total: '7',
          start: '0',
          results: [goldenSongRaw.more_info.artistMap.primary_artists[0]],
        });
      }
      if (op === 'search.getPlaylistResults') {
        return Response.json({
          total: 1,
          start: 0,
          results: [
            {
              id: 'g-pl-1',
              title: 'Hits &amp; Mix',
              type: 'playlist',
              image: 'http://c.saavncdn.com/1/pl_150x150.jpg',
              perma_url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
              explicit_content: '1',
              more_info: { song_count: '10', language: ' hindi ' },
            },
          ],
        });
      }
      if (op === 'song.getDetails') {
        return Response.json({ songs: [goldenSongRaw] });
      }
      if (op === 'webapi.get' && u.searchParams.get('type') === 'song') {
        return Response.json({ songs: [goldenSongRaw] });
      }
      if (op === 'content.getAlbumDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'album')) {
        return Response.json({
          id: 'g-alb-1',
          title: 'A &amp;amp; B Album',
          header_desc: 'Desc &amp; 1',
          type: 'album',
          year: '2025',
          play_count: '50',
          language: ' tamil ',
          explicit_content: '0',
          perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
          image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
          list: [goldenSongRaw],
          more_info: { song_count: '1', artistMap: { primary_artists: goldenSongRaw.more_info.artistMap.primary_artists, featured_artists: [] } },
        });
      }
      if (op === 'playlist.getDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'playlist')) {
        return Response.json({
          id: 'g-pl-1',
          title: 'Hits &amp; Mix',
          header_desc: 'Best &amp; Hits',
          type: 'playlist',
          year: '2025',
          play_count: '99',
          language: ' hindi ',
          explicit_content: '0',
          perma_url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
          image: 'http://c.saavncdn.com/1/pl_150x150.jpg',
          list_count: '1',
          list: [goldenSongRaw],
          more_info: { artists: goldenSongRaw.more_info.artistMap.primary_artists },
        });
      }
      if (op === 'artist.getArtistPageDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'artist')) {
        return Response.json({
          artistId: 'g-ar-1',
          name: 'Tom &amp; Jerry',
          urls: { overview: 'https://www.jiosaavn.com/artist/tj/g-ar-1' },
          type: 'artist',
          follower_count: '12',
          image: 'http://c.saavncdn.com/1/ar_50x50.jpg',
          topSongs: [goldenSongRaw],
          topAlbums: [
            {
              id: 'g-alb-1',
              title: 'A &amp;amp; B Album',
              header_desc: 'Desc &amp; 1',
              type: 'album',
              perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
              image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
              more_info: { song_count: '1', artistMap: {} },
            },
          ],
          singles: [],
          similarArtists: [],
        });
      }
      if (op === 'artist.getArtistMoreSong') {
        return Response.json({ topSongs: { total: 1, songs: [goldenSongRaw] } });
      }
      if (op === 'artist.getArtistMoreAlbum') {
        return Response.json({
          topAlbums: {
            total: 1,
            albums: [
              {
                id: 'g-alb-1',
                title: 'A &amp;amp; B Album',
                header_desc: 'Desc &amp; 1',
                type: 'album',
                language: ' tamil ',
                perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
                image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
                more_info: { song_count: '1', artistMap: {} },
              },
            ],
          },
        });
      }
      if (op === 'webradio.createEntityStation') return Response.json({ stationid: 'st-g' });
      if (op === 'webradio.getSong') {
        return Response.json({ stationid: 'st-g', 0: { song: goldenSongRaw } });
      }
      if (op === 'content.getTrending') {
        const lang = u.searchParams.get('entity_language');
        trendingCalls.push({ op, lang, cookie: init?.headers?.cookie || null });
        if (!lang) return Response.json({ error: 'entity_language required' }, { status: 400 });
        return Response.json([{ ...goldenSongRaw, language: lang }]);
      }
      if (op === 'webapi.getLaunchData') {
        trendingCalls.push({ op, lang: null, cookie: init?.headers?.cookie || null });
        return Response.json({
          new_trending: [goldenSongRaw],
          top_playlists: [{ id: 'g-pl-1', title: 'Hits &amp; Mix', perma_url: '', image: '', language: 'hindi' }],
          new_albums: [{ id: 'g-alb-1', title: 'Album &amp; One', perma_url: '', image: '', language: 'hindi' }],
        });
      }
      return Response.json({});
    },
  });

  // Exact golden parity checks (legacy vs format=normalized)
  assert.deepEqual(await (await req('/api/search/songs?query=q')).json(), {
    success: true,
    data: { total: '42', start: '0', results: [expectedSong(false)] },
  });
  assert.deepEqual(await (await req('/api/search/songs?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: { total: 42, start: 0, results: [expectedSong(true)] },
  });

  assert.deepEqual(await (await req('/api/search?query=q')).json(), {
    success: true,
    data: {
      topQuery: {
        results: [
          {
            id: 'tq1',
            title: 'A &amp;amp; B',
            image: expectedImgs('tq'),
            album: 'Alb &amp; 1',
            url: 'https://www.jiosaavn.com/song/tq/tq1',
            type: 'song',
            language: ' hindi ',
            description: 'Desc &amp; More',
            primaryArtists: 'A &amp; B',
            singers: 'A &amp; B',
          },
        ],
        position: 0,
      },
      songs: { results: [], position: 1 },
      albums: { results: [], position: 2 },
      artists: { results: [], position: 3 },
      playlists: { results: [], position: 4 },
    },
  });
  assert.deepEqual(await (await req('/api/search?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: {
      topQuery: {
        results: [
          {
            id: 'tq1',
            title: 'A &amp; B',
            image: expectedImgs('tq'),
            album: 'Alb & 1',
            url: 'https://www.jiosaavn.com/song/tq/tq1',
            type: 'song',
            language: 'hindi',
            description: 'Desc & More',
            primaryArtists: 'A & B',
            singers: 'A & B',
          },
        ],
        position: 0,
      },
      songs: { results: [], position: 1 },
      albums: { results: [], position: 2 },
      artists: { results: [], position: 3 },
      playlists: { results: [], position: 4 },
    },
  });

  assert.deepEqual(await (await req('/api/search/albums?query=q')).json(), {
    success: true,
    data: {
      total: 1,
      start: 0,
      results: [
        {
          id: 'g-alb-1',
          name: 'A &amp;amp; B Album',
          description: 'Desc &amp; 1',
          url: 'https://www.jiosaavn.com/album/one/g-alb-1',
          year: 2025,
          type: 'album',
          playCount: 50,
          language: ' tamil ',
          explicitContent: false,
          artists: { primary: [expectedArtist(false)], featured: [] },
          image: expectedImgs('alb'),
        },
      ],
    },
  });
  assert.deepEqual(await (await req('/api/search/albums?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: {
      total: 1,
      start: 0,
      results: [
        {
          id: 'g-alb-1',
          name: 'A &amp; B Album',
          description: 'Desc & 1',
          url: 'https://www.jiosaavn.com/album/one/g-alb-1',
          year: 2025,
          type: 'album',
          playCount: 50,
          language: 'tamil',
          explicitContent: false,
          artists: { primary: [expectedArtist(true)], featured: [], all: [] },
          image: expectedImgs('alb'),
        },
      ],
    },
  });

  assert.deepEqual(await (await req('/api/search/artists?query=q')).json(), {
    success: true,
    data: { total: '7', start: '0', results: [expectedArtist(false)] },
  });
  assert.deepEqual(await (await req('/api/search/artists?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: { total: 7, start: 0, results: [expectedArtist(true)] },
  });

  assert.deepEqual(await (await req('/api/search/playlists?query=q')).json(), {
    success: true,
    data: {
      total: 1,
      start: 0,
      results: [
        {
          id: 'g-pl-1',
          name: 'Hits &amp; Mix',
          type: 'playlist',
          image: expectedImgs('pl'),
          url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
          songCount: 10,
          language: ' hindi ',
          explicitContent: true,
        },
      ],
    },
  });
  assert.deepEqual(await (await req('/api/search/playlists?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: {
      total: 1,
      start: 0,
      results: [
        {
          id: 'g-pl-1',
          name: 'Hits & Mix',
          type: 'playlist',
          image: expectedImgs('pl'),
          url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
          songCount: 10,
          language: 'hindi',
          explicitContent: true,
        },
      ],
    },
  });

  assert.deepEqual(await (await req('/api/songs?ids=g-song-1')).json(), { success: true, data: [expectedSong(false)] });
  assert.deepEqual(await (await req('/api/songs?ids=g-song-1&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: [expectedSong(true)],
  });
  assert.deepEqual(await (await req('/api/songs/g-song-1')).json(), { success: true, data: [expectedSong(false)] });
  assert.deepEqual(await (await req('/api/songs/g-song-1?format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: [expectedSong(true)],
  });
  assert.deepEqual(await (await req('/api/songs/other/suggestions')).json(), { success: true, data: [expectedSong(false)] });
  assert.deepEqual(await (await req('/api/songs/other/suggestions?format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: [expectedSong(true)],
  });

  assert.deepEqual(await (await req('/api/albums?id=g-alb-1')).json(), {
    success: true,
    data: {
      id: 'g-alb-1',
      name: 'A &amp;amp; B Album',
      description: 'Desc &amp; 1',
      type: 'album',
      year: 2025,
      playCount: 50,
      language: ' tamil ',
      explicitContent: false,
      url: 'https://www.jiosaavn.com/album/one/g-alb-1',
      songCount: 1,
      artists: { primary: [expectedArtist(false)], featured: [] },
      image: expectedImgs('alb'),
      songs: [expectedSong(false)],
    },
  });
  assert.deepEqual(await (await req('/api/albums?id=g-alb-1&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: {
      id: 'g-alb-1',
      name: 'A &amp; B Album',
      description: 'Desc & 1',
      type: 'album',
      year: 2025,
      playCount: 50,
      language: 'tamil',
      explicitContent: false,
      url: 'https://www.jiosaavn.com/album/one/g-alb-1',
      songCount: 1,
      artists: { primary: [expectedArtist(true)], featured: [], all: [] },
      image: expectedImgs('alb'),
      songs: [expectedSong(true)],
    },
  });

  assert.deepEqual(await (await req('/api/playlists?id=g-pl-1')).json(), {
    success: true,
    data: {
      id: 'g-pl-1',
      name: 'Hits &amp; Mix',
      description: 'Best &amp; Hits',
      type: 'playlist',
      year: 2025,
      playCount: 99,
      language: ' hindi ',
      explicitContent: false,
      url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
      songCount: 1,
      artists: [expectedArtist(false)],
      image: expectedImgs('pl'),
      songs: [expectedSong(false)],
    },
  });
  assert.deepEqual(await (await req('/api/playlists?id=g-pl-1&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: {
      id: 'g-pl-1',
      name: 'Hits & Mix',
      description: 'Best & Hits',
      type: 'playlist',
      year: 2025,
      playCount: 99,
      language: 'hindi',
      explicitContent: false,
      url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
      songCount: 1,
      artists: [expectedArtist(true)],
      image: expectedImgs('pl'),
      songs: [expectedSong(true)],
    },
  });

  for (const artistRoute of ['/api/artists?id=g-ar-1', '/api/artists/g-ar-1']) {
    assert.deepEqual(await (await req(artistRoute)).json(), {
      success: true,
      data: {
        id: 'g-ar-1',
        name: 'Tom &amp; Jerry',
        url: 'https://www.jiosaavn.com/artist/tj/g-ar-1',
        type: 'artist',
        followerCount: 12,
        fanCount: null,
        isVerified: null,
        dominantLanguage: null,
        dominantType: null,
        bio: null,
        dob: null,
        fb: null,
        twitter: null,
        wiki: null,
        availableLanguages: [],
        isRadioPresent: null,
        image: expectedImgs('ar'),
        topSongs: [expectedSong(false)],
        topAlbums: [
          {
            id: 'g-alb-1',
            name: 'A &amp;amp; B Album',
            description: 'Desc &amp; 1',
            type: 'album',
            year: null,
            playCount: null,
            language: '',
            explicitContent: false,
            url: 'https://www.jiosaavn.com/album/one/g-alb-1',
            songCount: 1,
            artists: {},
            image: expectedImgs('alb'),
            songs: null,
          },
        ],
        singles: [],
        similarArtists: [],
      },
    });
    assert.deepEqual(await (await req(`${artistRoute}${artistRoute.includes('?') ? '&' : '?'}format=normalized`)).json(), {
      success: true,
      meta: { entitiesDecoded: true },
      data: {
        id: 'g-ar-1',
        name: 'Tom & Jerry',
        url: 'https://www.jiosaavn.com/artist/tj/g-ar-1',
        type: 'artist',
        followerCount: 12,
        fanCount: null,
        isVerified: null,
        dominantLanguage: null,
        dominantType: null,
        bio: null,
        dob: null,
        fb: null,
        twitter: null,
        wiki: null,
        availableLanguages: [],
        isRadioPresent: null,
        image: expectedImgs('ar'),
        topSongs: [expectedSong(true)],
        topAlbums: [
          {
            id: 'g-alb-1',
            name: 'A &amp; B Album',
            description: 'Desc & 1',
            type: 'album',
            year: null,
            playCount: null,
            language: '',
            explicitContent: false,
            url: 'https://www.jiosaavn.com/album/one/g-alb-1',
            songCount: 1,
            artists: { primary: [], featured: [], all: [] },
            image: expectedImgs('alb'),
            songs: null,
          },
        ],
        singles: [],
        similarArtists: [],
      },
    });
  }

  assert.deepEqual(await (await req('/api/artists/g-ar-1/songs')).json(), {
    success: true,
    data: { total: 1, songs: [expectedSong(false)] },
  });
  assert.deepEqual(await (await req('/api/artists/g-ar-1/songs?format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: { total: 1, songs: [expectedSong(true)] },
  });
  assert.deepEqual(await (await req('/api/artists/g-ar-1/albums')).json(), {
    success: true,
    data: {
      total: 1,
      albums: [
        {
          id: 'g-alb-1',
          name: 'A &amp;amp; B Album',
          description: 'Desc &amp; 1',
          type: 'album',
          year: null,
          playCount: null,
          language: ' tamil ',
          explicitContent: false,
          url: 'https://www.jiosaavn.com/album/one/g-alb-1',
          songCount: 1,
          artists: {},
          image: expectedImgs('alb'),
          songs: null,
        },
      ],
    },
  });
  assert.deepEqual(await (await req('/api/artists/g-ar-1/albums?format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true },
    data: {
      total: 1,
      albums: [
        {
          id: 'g-alb-1',
          name: 'A &amp; B Album',
          description: 'Desc & 1',
          type: 'album',
          year: null,
          playCount: null,
          language: 'tamil',
          explicitContent: false,
          url: 'https://www.jiosaavn.com/album/one/g-alb-1',
          songCount: 1,
          artists: { primary: [], featured: [], all: [] },
          image: expectedImgs('alb'),
          songs: null,
        },
      ],
    },
  });

  // Anonymous trending uses no-cookie webapi.getLaunchData, parameterized trending uses content.getTrending
  const anonTrending = await req('/api/trending');
  assert.equal(anonTrending.status, 200);
  const anonTrendingJson = await anonTrending.json();
  assert.equal(anonTrendingJson.meta.entitiesDecoded, true);
  assert.equal(anonTrendingJson.data.songs[0].id, 'g-song-1');
  assert.deepEqual(trendingCalls, [{ op: 'webapi.getLaunchData', lang: null, cookie: null }]);

  // Schema drift & failure suppression regressions -> 502 across every compatibility route
  const driftReq = await startFixtureServer(t, {
    enableDiscovery: true,
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'webradio.createEntityStation') return Response.json({ stationid: 'st-drift' });
      return Response.json({ unexpected: [] });
    },
  });
  const failureIdReq = await startFixtureServer(t, {
    enableDiscovery: true,
    fetch: async () => Response.json({ status: 'failure', id: 'g-song-1' }),
  });

  const allRoutes = [
    '/api/search/songs?query=q',
    '/api/search?query=q',
    '/api/search/albums?query=q',
    '/api/search/artists?query=q',
    '/api/search/playlists?query=q',
    '/api/songs?ids=g-song-1',
    '/api/songs?link=https://www.jiosaavn.com/song/ab/g-song-1',
    '/api/songs/g-song-1',
    '/api/songs/g-song-1/suggestions',
    '/api/albums?id=g-alb-1',
    '/api/albums?link=https://www.jiosaavn.com/album/one/g-alb-1',
    '/api/playlists?id=g-pl-1',
    '/api/playlists?link=https://www.jiosaavn.com/featured/hits/g-pl-1',
    '/api/artists?id=g-ar-1',
    '/api/artists/g-ar-1',
    '/api/artists/g-ar-1/songs',
    '/api/artists/g-ar-1/albums',
    '/api/trending',
    '/api/audio/g-song-1',
  ];
  for (const route of allRoutes) {
    assert.equal((await driftReq(route)).status, 502, `Expected 502 for { unexpected: [] } on ${route}`);
    assert.equal((await failureIdReq(route)).status, 502, `Expected 502 for { status: 'failure', id: 'g-song-1' } on ${route}`);
  }

  // Malformed empty item objects inside results/songs/suggestions return 502 instead of blank IDs or 404
  const blankRowReq = await startFixtureServer(t, {
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'search.getResults' || op?.startsWith('search.')) return Response.json({ total: 1, start: 0, results: [{}] });
      if (op === 'autocomplete.get') return Response.json({ songs: { data: [{}] } });
      if (op === 'song.getDetails') return Response.json({ songs: [{}] });
      if (op === 'webapi.get') {
        const type = new URL(url).searchParams.get('type');
        if (type === 'song') return Response.json({ songs: [{}] });
        if (type === 'artist') return Response.json({ artistId: 'blank-1', similarArtists: [{}] });
        return Response.json({ id: 'blank-1', list: [{}] });
      }
      if (op === 'content.getAlbumDetails' || op === 'playlist.getDetails') {
        return Response.json({ id: 'blank-1', list: [{}] });
      }
      if (op === 'artist.getArtistPageDetails') return Response.json({ artistId: 'blank-1', topAlbums: [{}] });
      if (op === 'artist.getArtistMoreSong') return Response.json({ topSongs: { total: 1, songs: [{}] } });
      if (op === 'artist.getArtistMoreAlbum') return Response.json({ topAlbums: { total: 1, albums: [{}] } });
      if (op === 'webradio.createEntityStation') return Response.json({ stationid: 'st-blank' });
      if (op === 'webradio.getSong') return Response.json({ stationid: 'st-blank', 0: { song: {} } });
      return Response.json({ unexpected: [] });
    },
  });
  for (const blankRoute of [
    '/api/search/songs?query=blank',
    '/api/search?query=blank',
    '/api/search/albums?query=blank',
    '/api/search/artists?query=blank',
    '/api/search/playlists?query=blank',
    '/api/songs/blank-1',
    '/api/songs?ids=blank-1',
    '/api/songs?link=https://www.jiosaavn.com/song/blank/blank-1',
    '/api/albums?id=blank-1',
    '/api/albums?link=https://www.jiosaavn.com/album/blank/blank-1',
    '/api/playlists?id=blank-1',
    '/api/playlists?link=https://www.jiosaavn.com/featured/blank/blank-1',
    '/api/artists?id=blank-1',
    '/api/artists?link=https://www.jiosaavn.com/artist/blank/blank-1',
    '/api/artists/blank-1',
    '/api/artists/blank-1/songs',
    '/api/artists/blank-1/albums',
    '/api/songs/blank-1/suggestions',
    '/api/songs/blank-1/suggestions?format=normalized',
  ]) {
    assert.equal((await blankRowReq(blankRoute)).status, 502, `Expected 502 for empty item row on ${blankRoute}`);
  }

  // Valid empty payloads return 404 (entity lookups) or 200 empty (search results) instead of 502
  const emptyReq = await startFixtureServer(t, {
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op.startsWith('search.')) return Response.json({ total: 0, start: 0, results: [] });
      if (op === 'autocomplete.get') {
        return Response.json({
          topquery: { data: null, position: 0 },
          songs: { data: [], position: 1 },
          albums: {},
          artists: [],
          playlists: null,
        });
      }
      return Response.json({});
    },
  });
  const emptySearch = await emptyReq('/api/search?query=q');
  assert.equal(emptySearch.status, 200);
  assert.deepEqual((await emptySearch.json()).data.songs, { results: [], position: 1 });
  assert.equal((await emptyReq('/api/search/albums?query=q')).status, 200);
  assert.equal((await emptyReq('/api/search/artists?query=q')).status, 200);
  assert.equal((await emptyReq('/api/search/playlists?query=q')).status, 200);
  assert.equal((await emptyReq('/api/songs?ids=missing')).status, 404);
  assert.equal((await emptyReq('/api/songs/missing')).status, 404);
  assert.equal((await emptyReq('/api/albums?id=missing')).status, 404);
  assert.equal((await emptyReq('/api/playlists?id=missing')).status, 404);
  assert.equal((await emptyReq('/api/artists?id=missing')).status, 404);
  assert.equal((await emptyReq('/api/artists/missing')).status, 404);
  assert.equal((await emptyReq('/api/artists/missing/songs')).status, 404);
  assert.equal((await emptyReq('/api/artists/missing/albums')).status, 404);
});
