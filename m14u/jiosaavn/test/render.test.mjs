import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createWebServer } from '../web.mjs';
import {
  GOLDEN_SONG_RAW,
  SAMPLE_ENCRYPTED,
  createGoldenCatalogFetch,
  createLiveCdnResponder,
  makeLiveSongRaw,
} from './fixtures/live-scrubbed.mjs';

const SAMPLE_SONG = makeLiveSongRaw({ title: 'Test &amp; Song', duration: '120' });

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
      audioQualities: [96, 160, 320],
      commit: 'test-sha',
      mode: 'relay',
      capabilities: ['search', 'audio', 'version', 'albums', 'playlists', 'artists'],
    },
  });
  assert.equal((await request('/api/songs/seed-1/suggestions')).status, 404);

  const discoveryReq = await startFixtureServer(t, { enableDiscovery: true });
  const discoveryVer = await (await discoveryReq('/api/version')).json();
  assert.deepEqual(discoveryVer.data.capabilities, [
    'search',
    'audio',
    'version',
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

      if ((String(url).endsWith('_320.mp4') || String(url).endsWith('_160.mp4')) && headers.range === 'bytes=0-1') {
        return new Response('missing high bitrate', { status: 404 });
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
      if (headers.range === 'bytes=102-') {
        return new Response(null, {
          status: 416,
          headers: { 'content-type': 'audio/mp4', 'content-length': '0' },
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

  // Candidate fallback (_320 404 -> _160 404 -> _96 206) before sending headers
  const fallbackRes = await request('/api/audio/track-01', { headers: { range: 'bytes=0-1' } });
  assert.equal(fallbackRes.status, 206);
  assert.equal(fallbackRes.headers.get('x-audio-quality'), '96kbps');
  assert.deepEqual(new Uint8Array(await fallbackRes.arrayBuffer()), new Uint8Array([9, 8]));

  const pinned = await request('/api/audio/track-01?quality=96', { headers: { range: 'bytes=0-1' } });
  assert.equal(pinned.status, 206);
  assert.equal(pinned.headers.get('x-audio-quality'), '96kbps');
  assert.match(pinned.headers.get('access-control-expose-headers'), /X-Audio-Quality/);
  assert.equal((await pinned.arrayBuffer()).byteLength, 2);
  const missing = await request('/api/audio/track-01?quality=320', { headers: { range: 'bytes=0-1' } });
  assert.equal(missing.status, 502);
  const missing160 = await request('/api/audio/track-01?quality=160', { headers: { range: 'bytes=0-1' } });
  assert.equal(missing160.status, 502);
  assert.equal((await request('/api/audio/track-01?quality=bogus')).status, 400);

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

  // 416 with text/plain + valid Content-Range or audio/* without Content-Range is allowed; non-audio 416 missing Content-Range is rejected (502)
  const unsatisfiable = await request('/api/audio/track-01', { headers: { range: 'bytes=100-' } });
  assert.equal(unsatisfiable.status, 416);
  assert.equal(unsatisfiable.headers.get('content-range'), 'bytes */10');
  assert.equal((await request('/api/audio/track-01', { headers: { range: 'bytes=101-' } })).status, 502);
  assert.equal((await request('/api/audio/track-01', { headers: { range: 'bytes=102-' } })).status, 416);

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

  // Live aac.saavncdn.com backend variations: Azure Blob (stale If-Range -> 200, out-of-range -> 200)
  // vs CDN PoP (ignores If-Range -> 206 with strong ETag, out-of-range -> 416 audio/mp4 content-length: 0 without Content-Range)
  const azureReq = await startFixtureServer(t, {
    fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
    fetchMedia: createLiveCdnResponder({ backend: 'azure', outOfRangeMode: '200', etag: '"az-etag"' }),
  });
  const azStale = await azureReq('/api/audio/track-01', { headers: { range: 'bytes=512-1023', 'if-range': '"stale"' } });
  assert.equal(azStale.status, 200);
  assert.equal((await azStale.arrayBuffer()).byteLength, 4096);
  const azOor = await azureReq('/api/audio/track-01', { headers: { range: 'bytes=9000-9999' } });
  assert.equal(azOor.status, 200);
  assert.equal((await azOor.arrayBuffer()).byteLength, 4096);

  const popReq = await startFixtureServer(t, {
    fetch: async () => Response.json({ songs: [SAMPLE_SONG] }),
    fetchMedia: createLiveCdnResponder({ backend: 'pop', outOfRangeMode: '416-audio-no-cr', etag: '"pop-etag"' }),
  });
  const popStale = await popReq('/api/audio/track-01', { headers: { range: 'bytes=512-1023', 'if-range': '"stale"' } });
  assert.equal(popStale.status, 206);
  assert.equal(popStale.headers.get('etag'), '"pop-etag"');
  assert.equal((await popStale.arrayBuffer()).byteLength, 512);
  const pop416 = await popReq('/api/audio/track-01', { headers: { range: 'bytes=9000-9999' } });
  assert.equal(pop416.status, 416);
  assert.equal(pop416.headers.get('content-range'), null);
  assert.equal(pop416.headers.get('content-length'), '0');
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
    capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists'],
    fetch: createGoldenCatalogFetch({
      includeAutocompleteSections: true,
      onSearchParams: (entry) => seenCalls.push(entry),
    }),
  });

  const songSearch = await request('/api/search/songs?query=believer');
  assert.equal(songSearch.status, 200);
  const songSearchJson = await songSearch.json();
  assert.equal(songSearchJson.meta.entitiesDecoded, undefined);
  assert.equal(songSearchJson.data.total, '42');
  assert.equal(songSearchJson.data.start, '0');
  assert.equal(songSearchJson.data.results[0].name, 'A &amp;amp; B &#039;26&#039;');
  assert.equal(songSearchJson.data.results[0].duration, 185);
  assert.deepEqual(Object.keys(songSearchJson.data.results[0].artists), ['primary', 'featured']);
  assert.equal(songSearchJson.data.results[0].downloadUrl.length, 5);
  assert.equal(seenCalls.at(-1).params.n, '10');

  const normSongSearch = await (await request('/api/search/songs?query=believer&format=normalized')).json();
  assert.equal(normSongSearch.meta.entitiesDecoded, true);
  assert.equal(normSongSearch.data.total, 42);
  assert.equal(normSongSearch.data.results[0].name, "A &amp; B '26'");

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
  assert.equal(albumSearch.data.results[0].id, 'g-alb-1');
  assert.equal(albumSearch.data.results[0].name, 'A &amp;amp; B Album');
  assert.equal(albumSearch.data.results[0].url, 'https://www.jiosaavn.com/album/one/g-alb-1');
  assert.equal(albumSearch.data.results[0].image.length, 3);
  assert.equal(albumSearch.data.results[0].artists.primary[0].id, 'g-ar-1');

  const artistSearchRes = await request('/api/search/artists?query=test');
  assert.equal(artistSearchRes.status, 200);
  const artistSearch = await artistSearchRes.json();
  assert.equal(artistSearch.data.total, '7');
  assert.equal(artistSearch.data.start, '0');
  assert.equal(artistSearch.data.results[0].id, 'g-ar-1');
  assert.equal(artistSearch.data.results[0].name, 'Tom &amp; Jerry');
  assert.equal(artistSearch.data.results[0].url, 'https://www.jiosaavn.com/artist/tj/g-ar-1');
  assert.equal(artistSearch.data.results[0].image.length, 3);

  const playlistSearchRes = await request('/api/search/playlists?query=test');
  assert.equal(playlistSearchRes.status, 200);
  const playlistSearch = await playlistSearchRes.json();
  assert.equal(playlistSearch.data.total, 1);
  assert.equal(playlistSearch.data.start, 0);
  assert.equal(playlistSearch.data.results[0].id, 'g-pl-1');
  assert.equal(playlistSearch.data.results[0].name, 'Hits &amp; Mix');
  assert.equal(playlistSearch.data.results[0].url, 'https://www.jiosaavn.com/featured/hits/g-pl-1');
  assert.equal(playlistSearch.data.results[0].image.length, 3);

  const albumRes = await request('/api/albums?id=g-alb-1');
  assert.equal(albumRes.status, 200);
  const albumJson = await albumRes.json();
  assert.equal(albumJson.data.id, 'g-alb-1');
  assert.equal(albumJson.data.name, 'A &amp;amp; B Album');
  assert.equal(albumJson.data.url, 'https://www.jiosaavn.com/album/one/g-alb-1');
  assert.equal(albumJson.data.image.length, 3);
  assert.equal(albumJson.data.artists.primary[0].id, 'g-ar-1');
  assert.equal(albumJson.data.songs[0].id, 'g-song-1');

  const playlistRes = await request('/api/playlists?id=g-pl-1');
  assert.equal(playlistRes.status, 200);
  const playlistJson = await playlistRes.json();
  assert.equal(playlistJson.data.id, 'g-pl-1');
  assert.equal(playlistJson.data.name, 'Hits &amp; Mix');
  assert.equal(playlistJson.data.url, 'https://www.jiosaavn.com/featured/hits/g-pl-1');
  assert.equal(playlistJson.data.image.length, 3);
  assert.equal(playlistJson.data.artists[0].id, 'g-ar-1');
  assert.equal(playlistJson.data.songs[0].id, 'g-song-1');

  assert.equal((await request('/api/playlists')).status, 400);
  assert.equal((await request('/api/playlists?link=https://evil.com/featured/x/pl1')).status, 400);
  assert.equal(
    (await request('/api/playlists?link=https://www.jiosaavn.com/featured/hits/AMoxtXyKHoU_')).status,
    200,
  );

  for (const artistPath of ['/api/artists?id=g-ar-1', '/api/artists/g-ar-1']) {
    const artistRes = await request(artistPath);
    assert.equal(artistRes.status, 200);
    const artistJson = await artistRes.json();
    assert.equal(artistJson.data.id, 'g-ar-1');
    assert.equal(artistJson.data.name, 'Tom &amp; Jerry');
    assert.equal(artistJson.data.url, 'https://www.jiosaavn.com/artist/tj/g-ar-1');
    assert.equal(artistJson.data.image.length, 3);
    assert.equal(artistJson.data.topSongs[0].id, 'g-song-1');
    assert.equal(artistJson.data.topAlbums[0].id, 'g-alb-1');
  }

  const artistSongsRes = await request('/api/artists/g-ar-1/songs');
  assert.equal(artistSongsRes.status, 200);
  const artistSongs = await artistSongsRes.json();
  assert.equal(artistSongs.data.total, 1);
  assert.equal(artistSongs.data.songs[0].id, 'g-song-1');
  assert.equal(artistSongs.data.songs[0].name, 'A &amp;amp; B &#039;26&#039;');
  assert.equal(artistSongs.data.songs[0].image.length, 3);
  assert.equal(artistSongs.data.songs[0].url, 'https://www.jiosaavn.com/song/ab/g-song-1');
  assert.deepEqual(Object.keys(artistSongs.data.songs[0].artists), ['primary', 'featured']);

  const artistAlbumsRes = await request('/api/artists/g-ar-1/albums');
  assert.equal(artistAlbumsRes.status, 200);
  const artistAlbums = await artistAlbumsRes.json();
  assert.equal(artistAlbums.data.total, 1);
  assert.equal(artistAlbums.data.albums[0].id, 'g-alb-1');
  assert.equal(artistAlbums.data.albums[0].name, 'A &amp;amp; B Album');
  assert.equal(artistAlbums.data.albums[0].image.length, 3);
  assert.equal(artistAlbums.data.albums[0].url, 'https://www.jiosaavn.com/album/one/g-alb-1');
  assert.deepEqual(Object.keys(artistAlbums.data.albums[0].artists), []);

  const songsByIdRes = await request('/api/songs?ids=g-song-1');
  assert.equal(songsByIdRes.status, 200);
  const songsById = await songsByIdRes.json();
  assert.equal(songsById.data[0].id, 'g-song-1');
  assert.equal(songsById.data[0].name, 'A &amp;amp; B &#039;26&#039;');
  assert.equal(songsById.data[0].url, 'https://www.jiosaavn.com/song/ab/g-song-1');
  assert.equal(songsById.data[0].image.length, 3);
  assert.deepEqual(Object.keys(songsById.data[0].artists), ['primary', 'featured']);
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

  // 3. Legacy Render search preserves untrimmed language, non-song rows, omits missing artist groups, and maps webradio.getSong 404 to 404 when suggestions is enabled
  const compatReq = await startFixtureServer(t, {
    capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists'],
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
    name: decode ? "A &amp; B '26'" : GOLDEN_SONG_RAW.title,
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
    capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists', 'trending', 'browse'],
    fetch: createGoldenCatalogFetch({
      songRaw: GOLDEN_SONG_RAW,
      onTrendingCall: (entry) => trendingCalls.push(entry),
    }),
  });

  // Exact golden parity checks (legacy vs format=normalized)
  assert.deepEqual(await (await req('/api/search/songs?query=q')).json(), {
    success: true,
    meta: { pagination: { page: 0, limit: 10, returnedCount: 1, total: 42, hasMore: true, nextPage: 2 } },
    data: { total: '42', start: '0', results: [expectedSong(false)] },
  });
  assert.deepEqual(await (await req('/api/search/songs?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: 10, returnedCount: 1, total: 42, hasMore: true, nextPage: 2 } },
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
    meta: { pagination: { page: 0, limit: 10, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: 10, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { pagination: { page: 0, limit: 10, returnedCount: 1, total: 7, hasMore: false, nextPage: null } },
    data: { total: '7', start: '0', results: [expectedArtist(false)] },
  });
  assert.deepEqual(await (await req('/api/search/artists?query=q&format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: 10, returnedCount: 1, total: 7, hasMore: false, nextPage: null } },
    data: { total: 7, start: 0, results: [expectedArtist(true)] },
  });

  assert.deepEqual(await (await req('/api/search/playlists?query=q')).json(), {
    success: true,
    meta: { pagination: { page: 0, limit: 10, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: 10, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { pagination: { page: 0, limit: 10, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: 10, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { pagination: { page: 0, limit: null, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
    data: { total: 1, songs: [expectedSong(false)] },
  });
  assert.deepEqual(await (await req('/api/artists/g-ar-1/songs?format=normalized')).json(), {
    success: true,
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: null, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
    data: { total: 1, songs: [expectedSong(true)] },
  });
  assert.deepEqual(await (await req('/api/artists/g-ar-1/albums')).json(), {
    success: true,
    meta: { pagination: { page: 0, limit: null, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    meta: { entitiesDecoded: true, pagination: { page: 0, limit: null, returnedCount: 1, total: 1, hasMore: false, nextPage: null } },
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
    capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists', 'trending', 'browse'],
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'webradio.createEntityStation') return Response.json({ stationid: 'st-drift' });
      return Response.json({ unexpected: [] });
    },
  });
  const failureIdReq = await startFixtureServer(t, {
    capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists', 'trending', 'browse'],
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
    capabilities: ['search', 'audio', 'version', 'suggestions', 'albums', 'playlists', 'artists'],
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

test('audio-only release accepts audio requests and rejects every metadata family', async (t) => {
  const request = await startFixtureServer(t, {
    audioOnly: true,
    enableDiscovery: true,
    fetch: async () => { throw new Error('Unexpected upstream request'); },
  });
  const version = await request('/api/version').then(response => response.json());
  assert.deepEqual(version.data.capabilities, ['audio', 'version']);
  for (const route of [
    '/api/search/songs?query=music',
    '/api/search?query=music',
    '/api/songs?ids=fixture',
    '/api/songs/fixture',
    '/api/songs/fixture/lyrics',
    '/api/albums?id=fixture',
    '/api/browse',
    '/api/trending',
  ]) {
    const response = await request(route);
    await response.body?.cancel();
    assert.equal(response.status, 404, route);
  }
  const validation = await request('/api/audio/malformed!');
  await validation.body?.cancel();
  assert.equal(validation.status, 400);
});
