import assert from 'node:assert/strict';
import test from 'node:test';
import dispatcher from '../api/dispatch.js';
import { createRouter } from '../core/routes.mjs';
import { createVercelHandler } from '../core/vercel.mjs';
import {
  SAMPLE_ENCRYPTED,
  htmlJsonResponse,
  jsonResponse,
  makeLiveBrowseModules,
  makeLiveChannelDetails,
  makeLiveCharts,
  makeLiveLaunchData,
  makeLiveTrending,
} from './fixtures/live-scrubbed.mjs';

const audioHandler = createVercelHandler({ defaultPath: req => `/api/audio/${encodeURIComponent(req?.query?.id ?? '')}` });
const browseHandler = createVercelHandler({ defaultPath: '/api/browse' });
const searchSongsHandler = createVercelHandler({ defaultPath: '/api/search/songs' });
const songsIdHandler = createVercelHandler({ defaultPath: req => `/api/songs/${encodeURIComponent(req?.query?.id ?? '')}` });
const suggestionsHandler = createVercelHandler({ defaultPath: req => `/api/songs/${encodeURIComponent(req?.query?.id ?? '')}/suggestions` });
const trendingHandler = createVercelHandler({ defaultPath: '/api/trending' });
const versionHandler = createVercelHandler({ defaultPath: '/api/version' });

async function invoke(handler, { method = 'GET', query = {}, url = undefined } = {}) {
  const headers = {};
  let bodyText = '';
  let statusCode = 0;
  const res = {
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    status(code) {
      statusCode = code;
      return this;
    },
    end(chunk) {
      if (chunk !== undefined) bodyText += String(chunk);
      return this;
    },
  };
  await handler({ method, query, url }, res);
  return {
    status: statusCode,
    headers,
    bodyText,
    json() {
      return bodyText ? JSON.parse(bodyText) : null;
    },
  };
}

test('single dispatcher accepts original and rewritten multi-segment routes', async () => {
  const rewritten = await invoke(dispatcher, { url: '/api/dispatch?__m14u_path=version' });
  assert.equal(rewritten.status, 200);
  assert.ok(rewritten.json().data.capabilities.includes('catalog-search'));
  assert.ok(rewritten.json().data.capabilities.includes('lyrics'));
  assert.equal((await invoke(dispatcher, { url: '/api/search/albums' })).status, 400);
  assert.equal((await invoke(dispatcher, {
    url: '/api/dispatch?query=a&query=b',
    query: { __m14u_path: 'search/albums' },
  })).status, 400);
  assert.equal((await invoke(dispatcher, {
    url: '/api/dispatch?__m14u_path=..%2Fversion',
  })).status, 400);
});

test('serves /api/version and /api/search/songs with Vercel legacy defaults, format=normalized, and error parity', async (t) => {
  const ver = await invoke(versionHandler, { method: 'GET', url: '/api/version' });
  assert.equal(ver.status, 200);
  assert.equal(ver.headers['cache-control'], 'no-store');
  assert.deepEqual(ver.json(), {
    success: true,
    data: {
      contractVersion: 1,
      audioQualities: [96, 160, 320],
      commit: 'dev',
      mode: 'redirect',
      capabilities: ['search', 'audio', 'version'],
    },
  });

  const discoveryVer = await invoke(
    createVercelHandler({ defaultPath: '/api/version', commitSha: 'abc1234', enableDiscovery: true }),
    { method: 'GET', url: '/api/version' },
  );
  assert.equal(discoveryVer.status, 200);
  assert.deepEqual(discoveryVer.json(), {
    success: true,
    data: {
      contractVersion: 1,
      audioQualities: [96, 160, 320],
      commit: 'abc1234',
      mode: 'redirect',
      capabilities: ['search', 'audio', 'version', 'suggestions', 'trending', 'browse'],
    },
  });

  const verHead = await invoke(versionHandler, { method: 'HEAD', url: '/api/version' });
  assert.equal(verHead.status, 200);
  assert.equal(verHead.bodyText, '');

  const postSearch = await invoke(searchSongsHandler, { method: 'POST', url: '/api/search/songs?query=hi' });
  assert.equal(postSearch.status, 405);
  assert.equal(postSearch.headers.allow, 'GET, HEAD, OPTIONS');

  const badSearch = await invoke(searchSongsHandler, { method: 'GET', query: { query: 'hi', limit: '101' } });
  assert.equal(badSearch.status, 400);
  assert.equal(badSearch.json().message, 'Invalid search parameters');

  let seenN = null;
  t.mock.method(globalThis, 'fetch', async (url) => {
    seenN = new URL(url).searchParams.get('n');
    return Response.json({
      total: 1,
      start: 0,
      results: [
        {
          id: 's1',
          type: 'song',
          title: 'A &amp;amp; B &#039;26&#39;',
          perma_url: 'https://www.jiosaavn.com/song/ab/s1',
          image: 'https://c.saavncdn.com/x.jpg',
          language: 'hindi',
          more_info: {
            duration: '185',
            album: 'Hits &amp; More',
            artistMap: {
              primary_artists: [
                {
                  id: 'ar1',
                  name: 'Tom &amp; Jerry',
                  image: 'https://c.saavncdn.com/a.jpg',
                  perma_url: 'https://www.jiosaavn.com/artist/tom/ar1',
                },
              ],
            },
          },
        },
      ],
    });
  });

  const legacySearch = await invoke(searchSongsHandler, { method: 'GET', query: { query: 'test' } });
  assert.equal(legacySearch.status, 200);
  assert.equal(seenN, '20');
  const pagination = { page: 0, limit: 20, returnedCount: 1, total: 1, hasMore: false, nextPage: null };
  assert.deepEqual(legacySearch.json(), {
    success: true,
    meta: { pagination },
    data: {
      results: [
        {
          id: 's1',
          name: "A &amp; B '26&#39;",
          duration: '185',
          language: 'hindi',
          url: 'https://www.jiosaavn.com/song/ab/s1',
          image: [{ url: 'https://c.saavncdn.com/x.jpg' }],
          artists: {
            primary: [
              {
                id: 'ar1',
                artist_token: 'ar1',
                name: 'Tom & Jerry',
                image: 'https://c.saavncdn.com/a.jpg',
                perma_url: 'https://www.jiosaavn.com/artist/tom/ar1',
              },
            ],
          },
          album: { name: 'Hits & More' },
        },
      ],
    },
  });

  const normSearch = await invoke(searchSongsHandler, {
    method: 'GET',
    url: '/api/search/songs?query=test&format=normalized',
  });
  assert.equal(normSearch.status, 200);
  assert.deepEqual(normSearch.json().meta, { entitiesDecoded: true, pagination });
  assert.equal(normSearch.json().data.results[0].name, "A &amp; B '26'");
  assert.equal(normSearch.json().data.results[0].duration, 185);

  t.mock.method(globalThis, 'fetch', async () => new Response('<html>cf-chl</html>', { status: 200 }));
  const failedSearch = await invoke(searchSongsHandler, { method: 'GET', query: { query: 'test' } });
  assert.equal(failedSearch.status, 502);
  assert.equal(failedSearch.json().message, 'JioSaavn search unavailable');
});

test('resolves /api/audio/:id with strict path/ID reconciliation, probe validation, non-fallback on 403/transport, and HEAD', async (t) => {
  let probeCancelCount = 0;
  const fetchMock = t.mock.method(globalThis, 'fetch', async (url, init) => {
    const href = String(url);
    if (href.startsWith('https://www.jiosaavn.com/api.php')) {
      const pid = new URL(href).searchParams.get('pids');
      if (pid === 'mapped_id') {
        return Response.json({
          mapped_id: {
            id: 'mapped_id',
            more_info: { encrypted_media_url: SAMPLE_ENCRYPTED },
          },
        });
      }
      if (pid === 'mismatch_map') {
        return Response.json({
          mismatch_map: {
            id: 'other_id',
            more_info: { encrypted_media_url: SAMPLE_ENCRYPTED },
          },
        });
      }
      return Response.json({
        songs: [
          {
            id: 'A6Sj39O_',
            more_info: { '320kbps': true, encrypted_media_url: SAMPLE_ENCRYPTED },
          },
        ],
      });
    }
    assert.equal(init.headers.range, 'bytes=0-0');
    assert.equal(init.redirect, 'manual');
    if (href.endsWith('_320.mp4') || href.endsWith('_160.mp4')) {
      return new Response('missing', { status: 404 });
    }
    if (href.endsWith('_96.mp4')) {
      return new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(new Uint8Array([0]));
          },
          cancel() {
            probeCancelCount++;
          },
        }),
        {
          status: 206,
          headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/100' },
        },
      );
    }
    assert.fail(`Unexpected URL ${href}`);
  });

  // Strict raw path & framework/query ID reconciliation rejected before upstream calls
  assert.equal((await invoke(audioHandler, { url: '/api/audio/./demo' })).status, 400);
  assert.equal((await invoke(audioHandler, { url: '/api/audio/%20demo%20' })).status, 400);
  assert.equal((await invoke(audioHandler, { query: { id: 'other' }, url: '/api/audio/A6Sj39O_' })).status, 400);
  assert.equal((await invoke(audioHandler, { query: { id: 'other' }, url: '/api/audio/A6Sj39O_?id=other' })).status, 400);
  assert.equal(
    (await invoke(audioHandler, { query: { id: 'A6Sj39O_' }, url: '/api/audio/A6Sj39O_?id=A6Sj39O_&id=A6Sj39O_' })).status,
    400,
  );
  assert.equal(fetchMock.mock.callCount(), 0);

  // Framework query param without explicit ?id= in req.url succeeds and falls back _320 (404) -> _160 (404) -> _96 (206) -> 302
  const redirectRes = await invoke(audioHandler, {
    query: { id: 'A6Sj39O_' },
    url: '/api/audio/A6Sj39O_',
  });
  assert.equal(redirectRes.status, 302);
  assert.equal(redirectRes.headers['cache-control'], 'no-store');
  assert.equal(
    redirectRes.headers.location,
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_96.mp4',
  );
  assert.equal(redirectRes.bodyText, '');
  assert.equal(probeCancelCount, 1);
  assert.equal(redirectRes.headers['x-audio-quality'], '96kbps');

  const pinned = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_?quality=96' });
  assert.equal(pinned.status, 302);
  assert.equal(pinned.headers['x-audio-quality'], '96kbps');
  assert.equal((await invoke(audioHandler, { url: '/api/audio/A6Sj39O_?quality=320' })).status, 502);
  assert.equal((await invoke(audioHandler, { url: '/api/audio/A6Sj39O_?quality=160' })).status, 502);
  assert.equal((await invoke(audioHandler, { url: '/api/audio/mapped_id?quality=160' })).status, 404);
  assert.equal((await invoke(audioHandler, { url: '/api/audio/mapped_id?quality=320' })).status, 404);
  const callsBeforeInvalidQuality = fetchMock.mock.callCount();
  for (const query of ['quality=', 'quality=128', 'quality=96&quality=320']) {
    assert.equal((await invoke(audioHandler, { url: `/api/audio/A6Sj39O_?${query}` })).status, 400);
  }
  assert.equal(fetchMock.mock.callCount(), callsBeforeInvalidQuality);

  // ID-keyed map lookup succeeds when found.id matches and 404s when found.id mismatches
  assert.equal((await invoke(audioHandler, { url: '/api/audio/mapped_id' })).status, 302);
  assert.equal((await invoke(audioHandler, { url: '/api/audio/mismatch_map' })).status, 404);

  const headRes = await invoke(audioHandler, {
    method: 'HEAD',
    query: { id: 'A6Sj39O_' },
    url: '/api/audio/A6Sj39O_',
  });
  assert.equal(headRes.status, 302);
  assert.equal(headRes.bodyText, '');

  // ?quality=160 succeeds via _160.mp4 when song.getDetails sets 320kbps without 160kbps
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://www.jiosaavn.com/api.php')) {
      return Response.json({
        songs: [{ id: 'A6Sj39O_', more_info: { '320kbps': 'true', encrypted_media_url: SAMPLE_ENCRYPTED } }],
      });
    }
    assert.ok(href.endsWith('_160.mp4'), `Expected _160.mp4 probe, got ${href}`);
    return new Response(new Uint8Array([1]), {
      status: 206,
      headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/100' },
    });
  });
  const quality160Res = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_?quality=160' });
  assert.equal(quality160Res.status, 302);
  assert.equal(quality160Res.headers['x-audio-quality'], '160kbps');
  assert.equal(
    quality160Res.headers.location,
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_160.mp4',
  );

  // Reject 206 image/png with no Content-Range and never fall back on 403 or transport errors
  let probeUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://www.jiosaavn.com/api.php')) {
      return Response.json({
        songs: [{ id: 'A6Sj39O_', more_info: { '320kbps': true, encrypted_media_url: SAMPLE_ENCRYPTED } }],
      });
    }
    probeUrls.push(href);
    return new Response(new Uint8Array([1, 2, 3]), {
      status: 206,
      headers: { 'content-type': 'image/png' },
    });
  });
  assert.equal((await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' })).status, 502);
  assert.equal(probeUrls.length, 1);

  probeUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://www.jiosaavn.com/api.php')) {
      return Response.json({
        songs: [{ id: 'A6Sj39O_', more_info: { '320kbps': true, encrypted_media_url: SAMPLE_ENCRYPTED } }],
      });
    }
    probeUrls.push(href);
    return new Response('forbidden', { status: 403 });
  });
  assert.equal((await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' })).status, 502);
  assert.equal(probeUrls.length, 1);

  probeUrls = [];
  t.mock.method(globalThis, 'fetch', async (url) => {
    const href = String(url);
    if (href.startsWith('https://www.jiosaavn.com/api.php')) {
      return Response.json({
        songs: [{ id: 'A6Sj39O_', more_info: { '320kbps': true, encrypted_media_url: SAMPLE_ENCRYPTED } }],
      });
    }
    probeUrls.push(href);
    throw new TypeError('network reset');
  });
  assert.equal((await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' })).status, 502);
  assert.equal(probeUrls.length, 1);

  // Reject empty-body 206 and 200 audio probes without falling back
  for (const emptyInit of [
    { status: 206, headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/100' } },
    { status: 200, headers: { 'content-type': 'audio/mp4', 'content-length': '0' } },
  ]) {
    probeUrls = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      const href = String(url);
      if (href.startsWith('https://www.jiosaavn.com/api.php')) {
        return Response.json({
          songs: [{ id: 'A6Sj39O_', more_info: { '320kbps': true, encrypted_media_url: SAMPLE_ENCRYPTED } }],
        });
      }
      probeUrls.push(href);
      return new Response(new Uint8Array(0), emptyInit);
    });
    const emptyRes = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' });
    assert.equal(emptyRes.status, 502);
    assert.equal(probeUrls.length, 1);
  }

  // Upstream HTTP 200 { error } / { status: 'failure', id: 'song1' } / { unexpected: [] } returns 502 instead of 404
  for (const badBody of [
    { error: { msg: 'upstream error' } },
    { status: 'failure', id: 'A6Sj39O_' },
    { unexpected: [] },
  ]) {
    t.mock.method(globalThis, 'fetch', async () => Response.json(badBody));
    assert.equal((await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' })).status, 502);
    assert.equal((await invoke(songsIdHandler, { url: '/api/songs/A6Sj39O_' })).status, 502);
  }
});

test('enforces non-retry on 429/challenge, streaming body size cap, and timeout 504 on /api/audio/:id', async (t) => {
  let calls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    calls++;
    return new Response('too many', { status: 429 });
  });
  const rateRes = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' });
  assert.equal(rateRes.status, 502);
  assert.equal(calls, 1);

  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(256 * 1024));
    },
    cancel() {
      cancelled = true;
    },
  })));
  const bigRes = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' });
  assert.equal(bigRes.status, 502);
  assert.equal(bigRes.json().message, 'Upstream response too large');
  assert.equal(cancelled, true);

  t.mock.method(globalThis, 'fetch', async () => {
    const err = new Error('timed out');
    err.name = 'TimeoutError';
    throw err;
  });
  const timeoutRes = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' });
  assert.equal(timeoutRes.status, 504);
  assert.equal(timeoutRes.json().message, 'JioSaavn audio lookup timed out');
});

test('serves /api/songs/:id, enforces discovery gating by default, and supports enableDiscovery routes', async (t) => {
  const seenCookies = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const u = new URL(url);
    const op = u.searchParams.get('__call');
    seenCookies.push({ op, cookie: init.headers.cookie || null });

    if (op === 'song.getDetails') {
      return Response.json({
        songs: [
          { id: 'other-song', title: 'Other Track', type: 'song', perma_url: '', image: '' },
          { id: 'song-1', title: 'Track One', type: 'song', perma_url: 'https://www.jiosaavn.com/s/1', image: '' },
        ],
      });
    }
    if (op === 'webradio.createEntityStation') return Response.json({ stationid: 'st-1' });
    if (op === 'webradio.getSong') {
      return Response.json({
        stationid: 'st-1',
        0: { song: { id: 'song-1', title: 'Seed', type: 'song', perma_url: '', image: '' } },
        1: { song: { id: 'song-2', title: 'Next Track', type: 'song', perma_url: '', image: '' } },
      });
    }
    if (op === 'content.getTrending') {
      const lang = u.searchParams.get('entity_language');
      if (!lang) {
        return jsonResponse({ error: 'entity_language required' }, 400);
      }
      return htmlJsonResponse(makeLiveTrending({ language: lang }));
    }
    if (op === 'webapi.getLaunchData') {
      const cookieLang = (init.headers.cookie || '').includes('tamil') ? 'tamil' : 'hindi';
      return jsonResponse(makeLiveLaunchData({ language: cookieLang }));
    }
    if (op === 'content.getBrowseModules') {
      const cookieLang = (init.headers.cookie || '').includes('tamil') ? 'tamil' : 'hindi';
      return htmlJsonResponse(makeLiveBrowseModules({ language: cookieLang }));
    }
    if (op === 'channel.getDetails') {
      const cid = u.searchParams.get('channel_id');
      const cookieLang = (init.headers.cookie || '').includes('tamil') ? 'tamil' : 'hindi';
      return htmlJsonResponse(makeLiveChannelDetails({ channelId: cid, language: cookieLang }));
    }
    if (op === 'content.getCharts') {
      const cookieLang = (init.headers.cookie || '').includes('tamil') ? 'tamil' : 'hindi';
      return htmlJsonResponse(makeLiveCharts({ language: cookieLang }));
    }
    return jsonResponse({});
  });

  // /api/songs/:id returns ONLY [matchedSong] and rejects invalid/dot-segment IDs
  const songRes = await invoke(songsIdHandler, { url: '/api/songs/song-1' });
  assert.equal(songRes.status, 200);
  assert.deepEqual(songRes.json().data.map((s) => s.id), ['song-1']);
  assert.equal((await invoke(songsIdHandler, { url: '/api/songs/./song-1' })).status, 400);
  assert.equal((await invoke(songsIdHandler, { url: '/api/songs/missing-1' })).status, 404);

  // Default Vercel handlers disable discovery routes until enableDiscovery is enabled
  assert.equal((await invoke(suggestionsHandler, { url: '/api/songs/song-1/suggestions?limit=5' })).status, 404);
  assert.equal((await invoke(trendingHandler, { url: '/api/trending?language=tamil' })).status, 404);
  assert.equal((await invoke(browseHandler, { url: '/api/browse?language=tamil' })).status, 404);

  const discoverySuggestions = createVercelHandler({
    enableDiscovery: true,
    defaultPath: (req) => `/api/songs/${encodeURIComponent(req?.query?.id ?? '')}/suggestions`,
  });
  const discoveryTrending = createVercelHandler({ enableDiscovery: true, defaultPath: '/api/trending' });
  const discoveryBrowse = createVercelHandler({ enableDiscovery: true, defaultPath: '/api/browse' });

  const sugRes = await invoke(discoverySuggestions, { url: '/api/songs/song-1/suggestions?limit=5' });
  assert.equal(sugRes.status, 200);
  assert.deepEqual(sugRes.json().data.map((s) => s.id), ['song-2']);

  const trRes = await invoke(discoveryTrending, { url: '/api/trending?language=tamil' });
  assert.equal(trRes.status, 200);
  assert.equal(trRes.json().meta.entitiesDecoded, true);
  assert.equal(trRes.json().data.songs[0].id, 'tr_tamil_1');
  assert.equal(trRes.json().data.playlists[0].id, 'tr_tamil_pl1');
  assert.equal(trRes.json().data.playlists[0].language, null);

  const preAnonIndex = seenCookies.length;
  const anonTrRes = await invoke(discoveryTrending, { url: '/api/trending' });
  assert.equal(anonTrRes.status, 200);
  const anonTrJson = anonTrRes.json();
  assert.equal(anonTrJson.meta.entitiesDecoded, true);
  assert.deepEqual(anonTrJson.data.requestedLanguages, []);
  assert.deepEqual(anonTrJson.data.languages, []);
  assert.deepEqual(anonTrJson.data.songs.map((s) => s.id), ['launch_hindi_s1']);
  assert.equal(anonTrJson.data.songs[0].name, 'Anon & Song hindi');
  assert.deepEqual(anonTrJson.data.playlists.map((p) => p.id), ['launch_hindi_p1', 'hindi_fp_1']);
  assert.deepEqual(anonTrJson.data.albums.map((a) => a.id), ['launch_hindi_a1']);
  const anonCookies = seenCookies.slice(preAnonIndex);
  assert.equal(anonCookies.some((c) => c.op === 'content.getTrending'), false);
  assert.ok(anonCookies.some((c) => c.op === 'webapi.getLaunchData' && c.cookie === null));

  const brRes = await invoke(discoveryBrowse, { url: '/api/browse?language=tamil' });
  assert.equal(brRes.status, 200);
  const brData = brRes.json().data;
  assert.equal(brData.charts[0].id, 'tamil_chart_1');
  assert.equal(brData.charts[1].id, 'global_chart_untagged');
  assert.equal(brData.charts[1].language, null);
  assert.equal(brData.featuredPlaylists[0].id, 'tamil_fp_1');
  assert.equal(brData.moods.length, 1);
  assert.equal(brData.moods[0].items[0].id, 'ch_tamil_ch_mood_pl1');
  assert.equal(brData.genres.length, 1);
  assert.equal(brData.genres[0].items[0].id, 'ch_tamil_ch_genre_pl1');
  assert.ok(seenCookies.some((c) => c.op === 'webapi.getLaunchData' && c.cookie === 'L=tamil'));
  assert.ok(seenCookies.some((c) => c.op === 'channel.getDetails' && c.cookie === 'L=tamil'));

  // Invalid language returns 400
  assert.equal((await invoke(discoveryBrowse, { url: '/api/browse?language=invalid' })).status, 400);

  // Disabled capability returns 404
  const baselineOnly = createRouter({ mode: 'redirect', originProfile: 'vercel', capabilities: ['search', 'audio', 'version'] });
  assert.equal((await baselineOnly.handle({ method: 'GET', url: '/api/browse' })).status, 404);
  assert.equal((await baselineOnly.handle({ method: 'GET', url: '/api/albums?id=1' })).status, 404);
});

test('aborts 404/410 challenges without fallback and rejects arbitrary browse objects', async (t) => {
  for (const [status, body, contentType] of [
    [404, '<html><body>Access Denied</body></html>', 'text/html'],
    [410, 'Just a moment... cf-turnstile', 'text/plain'],
  ]) {
    const probeUrls = [];
    t.mock.method(globalThis, 'fetch', async (url) => {
      const href = String(url);
      if (href.startsWith('https://www.jiosaavn.com/api.php')) {
        return jsonResponse({
          songs: [{ id: 'A6Sj39O_', more_info: { '320kbps': true, encrypted_media_url: SAMPLE_ENCRYPTED } }],
        });
      }
      probeUrls.push(href);
      return new Response(body, { status, headers: { 'content-type': contentType } });
    });
    const res = await invoke(audioHandler, { url: '/api/audio/A6Sj39O_' });
    assert.equal(res.status, 502);
    assert.equal(probeUrls.length, 1, `status ${status} challenge must never fall back`);
  }

  t.mock.method(globalThis, 'fetch', async () => jsonResponse({ unexpected: [] }));
  const discoveryBrowse = createVercelHandler({ enableDiscovery: true, defaultPath: '/api/browse' });
  const discoveryTrending = createVercelHandler({ enableDiscovery: true, defaultPath: '/api/trending' });
  const discoverySuggestions = createVercelHandler({
    enableDiscovery: true,
    defaultPath: (req) => `/api/songs/${encodeURIComponent(req?.query?.id ?? '')}/suggestions`,
  });
  assert.equal((await invoke(discoveryBrowse, { url: '/api/browse?language=tamil' })).status, 502);
  assert.equal((await invoke(discoveryTrending, { url: '/api/trending?language=tamil' })).status, 502);
  assert.equal((await invoke(discoveryTrending, { url: '/api/trending' })).status, 502);
  assert.equal((await invoke(discoverySuggestions, { url: '/api/songs/song-1/suggestions' })).status, 502);

  // webradio.getSong empty-radio JSON error maps to 404 while generic upstream errors stay 502
  t.mock.method(globalThis, 'fetch', async (url) => {
    const op = new URL(url).searchParams.get('__call');
    if (op === 'webradio.createEntityStation') return jsonResponse({ stationid: 'st-empty' });
    if (op === 'webradio.getSong') {
      return jsonResponse({ stationid: 'st-empty', error: { msg: 'No new song found for current radio.' } });
    }
    return jsonResponse({});
  });
  const emptySug = await invoke(discoverySuggestions, {
    url: '/api/songs/song-1/suggestions?format=normalized',
    query: { id: 'song-1', format: 'normalized' },
  });
  assert.equal(emptySug.status, 404);
  assert.deepEqual(emptySug.json(), { success: false, message: 'no suggestions found for the given song' });

  t.mock.method(globalThis, 'fetch', async (url) => {
    const op = new URL(url).searchParams.get('__call');
    if (op === 'webradio.createEntityStation') return jsonResponse({ stationid: 'st-err' });
    if (op === 'webradio.getSong') {
      return jsonResponse({ stationid: 'st-err', error: 'upstream failure' });
    }
    return jsonResponse({});
  });
  const errSug = await invoke(discoverySuggestions, {
    url: '/api/songs/song-1/suggestions?format=normalized',
    query: { id: 'song-1', format: 'normalized' },
  });
  assert.equal(errSug.status, 502);
});
