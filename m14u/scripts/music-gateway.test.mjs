import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer as createHttpServer } from 'node:http';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, ws: false },
  resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
});
after(() => vite.close());

const { createHttpMusicGateway, createMusicCollections, createMusicDiscovery, jsonFetchTransport,
  apiOrigin, webMusicPolicy, androidMusicPolicy, emptyLibrary } =
  await vite.ssrLoadModule('/web/src/services/music/index.ts');
const primary = 'https://vercel.test';
const mirror = 'https://worker.test';
const yt = 'https://catalog.test';
const song = { provider: 'jiosaavn', kind: 'song', id: 'song-a' };
const ytSong = { provider: 'youtube', kind: 'song', id: 'aaaaaaa0001' };

function fixture(handler, options = {}) {
  const calls = [];
  let snapshot = emptyLibrary();
  const repository = {
    read: async () => structuredClone(snapshot),
    update: async change => { snapshot = structuredClone(change(structuredClone(snapshot))); },
  };
  return {
    calls,
    gateway: createHttpMusicGateway({
      policy: webMusicPolicy,
      repository,
      origins: {
        youtube: apiOrigin(`${yt}/api`),
        jiosaavnPrimary: apiOrigin(`${primary}/api`),
        jiosaavnWorker: apiOrigin(`${mirror}/api/jiosaavn`),
      },
      transport: async (url, signal) => {
        const request = new URL(url);
        calls.push(request);
        return handler(request, signal);
      },
      ...options,
    }),
  };
}

function success(data, pagination, entitiesDecoded = true) {
  return { status: 200, body: { success: true, data, meta: { pagination, entitiesDecoded } } };
}
function failure(status, message) {
  return { status, body: { success: false, message } };
}
function data(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.data;
}

test('mood discovery interleaves languages and keeps partial songs when a live HTTP request fails', async t => {
  const queries = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const server = createHttpServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    const query = url.searchParams.get('q');
    assert.equal(url.pathname, '/youtube/api/music/search');
    assert.equal(url.searchParams.get('f'), 'song');
    queries.push(query);
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    await new Promise(resolve => setTimeout(resolve, 35));
    inFlight--;
    const ids = {
      'sad Tamil songs': ['aaaaaaa0001', 'aaaaaaa0002'],
      'sad Hindi songs': ['aaaaaaa0001', 'aaaaaaa0003'],
    }[query] ?? [];
    const status = query === 'sad English songs' ? 503 : 200;
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(status === 200 ? {
      items: ids.map(id => ({ id, title: id, author: 'Singer' })),
      nextCursor: null,
      completeness: 'complete',
    } : { error: 'Provider unavailable' }));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const gateway = createHttpMusicGateway({
    policy: androidMusicPolicy,
    repository: { read: async () => emptyLibrary(), update: async () => {} },
    origins: {
      youtube: apiOrigin(`${origin}/youtube/api`),
      jiosaavnPrimary: apiOrigin(`${origin}/saavn/api`),
      jiosaavnWorker: apiOrigin(`${origin}/mirror/api`),
    },
    transport: jsonFetchTransport(globalThis.fetch),
  });
  const result = data(await createMusicDiscovery(gateway).discoverSongs({
    mood: 'sad', languages: ['Tamil', 'English', 'Hindi', 'Bengali'], limit: 4,
  }));
  assert.deepEqual(result.items.map(item => item.ref.id), ['aaaaaaa0001', 'aaaaaaa0002', 'aaaaaaa0003']);
  assert.deepEqual(result.strategies, ['search']);
  assert.equal(result.status, 'partial');
  assert.equal(result.completeness, 'partial');
  assert.ok(result.nextCursor);
  assert.deepEqual(result.errors.map(error => [error.code, error.status]), [['unavailable', 503]]);
  assert.deepEqual(new Set(queries), new Set([
    'sad Tamil songs', 'sad English songs', 'sad Hindi songs', 'sad Tamil English Hindi songs',
  ]));
  assert.equal(maxInFlight, 2);
});

test('JioSaavn mood browse supplies real playlists and supplements sparse playlist songs with search', async () => {
  const playlist = { ref: { provider: 'jiosaavn', kind: 'playlist', id: 'mood-pl' } };
  const { gateway, calls } = fixture(url => {
    if (url.pathname === '/api/playlists') {
      assert.equal(url.searchParams.get('id'), playlist.ref.id);
      return success({ id: playlist.ref.id, name: 'Sad Tamil', songs: [{ id: 'song-a', name: 'Browse track' }] }, {
        hasMore: false,
      });
    }
    assert.equal(url.pathname, '/api/search/songs');
    assert.equal(url.searchParams.get('query'), 'sad Tamil songs');
    return success({ results: [{ id: 'song-a', name: 'Duplicate' }, { id: 'song-b', name: 'Search track' }] }, { hasMore: false });
  });
  const discovery = createMusicDiscovery(gateway, async languages => {
    assert.deepEqual(languages, ['Tamil']);
    return { ok: true, data: { moods: [{ id: 'sad', name: 'Sad', items: [{ entity: playlist }] }], genres: [] }, warnings: [] };
  });
  const playlists = data(await discovery.discoverPlaylists({ mood: 'sad', languages: ['Tamil'], limit: 1 }));
  assert.deepEqual(playlists, { items: [playlist], strategies: ['browse'], errors: [],
    status: 'ok', completeness: 'complete', nextCursor: null });
  assert.equal(calls.length, 0);
  const songs = data(await discovery.discoverSongs({ mood: 'sad', languages: ['Tamil'], limit: 2 }));
  assert.deepEqual(songs.items.map(item => item.name), ['Browse track', 'Search track']);
  assert.deepEqual(songs.strategies, ['browse', 'search']);
  assert.deepEqual(calls.map(url => url.pathname), ['/api/playlists', '/api/search/songs']);
});

test('Open Audio uses the same discovery intent and preserves source rights while missing playlists stay unsupported', async () => {
  const payload = { id: 'audius:abc123', title: 'Indie', author: 'Artist',
    sourceUrl: 'https://audius.co/artist/indie', licenseLabel: 'CC0', licenseUrl: 'https://creativecommons.org/publicdomain/zero/1.0/' };
  const { gateway, calls } = fixture(url => {
    if (url.pathname === '/api/stream') {
      assert.equal(url.searchParams.get('id'), payload.id);
      return { status: 200, body: { ...payload, adaptiveFormats: [{ url: 'https://audio.test/stream' }] } };
    }
    assert.equal(url.pathname, '/api/search');
    assert.equal(url.searchParams.get('q'), 'calm Tamil songs');
    return { status: 200, body: [payload] };
  }, {
    policy: { defaultProvider: 'open-audio', metadataProviders: ['open-audio'], playbackProviders: ['open-audio'] },
    origins: {
      openAudio: apiOrigin('https://open.test/api'),
      youtube: apiOrigin(`${yt}/api`),
      jiosaavnPrimary: apiOrigin(`${primary}/api`),
      jiosaavnWorker: apiOrigin(`${mirror}/api/jiosaavn`),
    },
  });
  const discovery = createMusicDiscovery(gateway);
  const input = { mood: 'calm', languages: ['Tamil'] };
  const result = data(await discovery.discoverSongs(input));
  assert.equal(result.items[0].ref.provider, 'open-audio');
  assert.equal(result.items[0].sourceUrl, 'https://audius.co/artist/indie');
  assert.equal(result.items[0].licenseLabel, 'CC0');
  const fetched = data(await gateway.getSong(result.items[0].ref));
  assert.deepEqual(fetched, result.items[0]);
  assert.equal(Object.hasOwn(fetched, 'adaptiveFormats'), false);
  const unsupported = data(await discovery.discoverPlaylists(input));
  assert.equal(unsupported.status, 'unsupported');
  assert.equal(unsupported.errors[0].code, 'unsupported');
  assert.equal(unsupported.nextCursor, null);
  assert.deepEqual(calls.map(url => [url.origin, url.pathname]), [
    ['https://open.test', '/api/search'], ['https://open.test', '/api/stream'],
  ]);
});

test('discovery resumes active searches without dropping rows beyond the merged limit', async () => {
  const { gateway, calls } = fixture(url => {
    const query = url.searchParams.get('q');
    const cursor = url.searchParams.get('cursor');
    const ids = query === 'Tamil songs' ? (cursor ? ['aaaaaaa0005'] : ['aaaaaaa0001', 'aaaaaaa0002'])
      : ['aaaaaaa0003', 'aaaaaaa0004'];
    return { status: 200, body: {
      items: ids.map(id => ({ id, title: id })),
      nextCursor: query === 'Tamil songs' && !cursor ? 'tamil-next' : null,
      completeness: query === 'Tamil songs' && !cursor ? 'partial' : 'complete',
    } };
  }, { policy: androidMusicPolicy });
  const { discoverSongs, discoverPlaylists } = createMusicDiscovery(gateway);
  const input = { languages: ['Tamil', 'Hindi'], limit: 2 };
  const first = data(await discoverSongs(input));
  assert.deepEqual(first.items.map(item => item.ref.id), ['aaaaaaa0001', 'aaaaaaa0003']);
  assert.equal(first.status, 'ok');
  assert.equal(first.completeness, 'partial');
  const second = data(await discoverSongs({ ...input, cursor: first.nextCursor }));
  assert.deepEqual(second.items.map(item => item.ref.id), ['aaaaaaa0002', 'aaaaaaa0004']);
  const last = data(await discoverSongs({ ...input, cursor: second.nextCursor }));
  assert.deepEqual(last.items.map(item => item.ref.id), ['aaaaaaa0005']);
  assert.equal(last.nextCursor, null);
  assert.equal(last.completeness, 'complete');
  assert.equal((await discoverPlaylists({ ...input, cursor: first.nextCursor })).error.code, 'invalid-input');
  assert.equal((await discoverSongs({ ...input, limit: 3, cursor: first.nextCursor })).error.code, 'invalid-input');
  assert.equal((await discoverSongs({ ...input, cursor: '{' })).error.code, 'invalid-input');
  assert.deepEqual(calls.map(url => [url.searchParams.get('q'), url.searchParams.get('cursor')]), [
    ['Tamil songs', null], ['Hindi songs', null], ['Tamil songs', null], ['Hindi songs', null], ['Tamil songs', 'tamil-next'],
  ]);
});

const page = (items = [], nextCursor = null) => ({
  ok: true, data: { items, nextCursor, completeness: nextCursor ? 'partial' : 'complete' }, warnings: [],
});
const unavailable = { ok: false, error: { code: 'unavailable', message: 'Test failure' } };

test('song discovery continues the original browse playlist without reading the browse feed again', async () => {
  const ref = { provider: 'jiosaavn', kind: 'playlist', id: 'mood-pl' };
  const first = { ref: song };
  const second = { ref: { ...song, id: 'song-b' } };
  const calls = [];
  const browse = async () => {
    calls.push('browse');
    return { ok: true, data: { moods: [{ id: 'sad', name: 'Sad', items: [{ entity: { ref, name: 'Sad' } }] }] }, warnings: [] };
  };
  const { discoverSongs } = createMusicDiscovery({
    getPlaylist: async (requested, { cursor }) => {
      assert.deepEqual(requested, ref);
      calls.push(cursor);
      return { ok: true, data: { tracks: cursor ? page([second]).data : page([first], 'track-next').data }, warnings: [] };
    },
  }, browse);
  const input = { mood: 'sad', limit: 1 };
  const initial = data(await discoverSongs(input));
  assert.deepEqual(initial.items, [first]);
  const next = data(await discoverSongs({ ...input, cursor: initial.nextCursor }));
  assert.deepEqual(next.items, [second]);
  assert.equal(next.completeness, 'complete');
  assert.equal(next.nextCursor, null);
  assert.deepEqual(calls, ['browse', undefined, 'track-next']);
});

test('playlist discovery reports a partial empty page and retries only its failed branch', async () => {
  let failHindi = true;
  const calls = [];
  const { discoverPlaylists } = createMusicDiscovery({
    search: async ({ query }) => {
      calls.push(query);
      return query === 'Hindi playlists' && failHindi ? unavailable : page();
    },
  });
  const input = { languages: ['Tamil', 'Hindi'] };
  const partial = data(await discoverPlaylists(input));
  assert.equal(partial.status, 'partial');
  assert.deepEqual(partial.items, []);
  assert.deepEqual(partial.errors, [unavailable.error]);
  failHindi = false;
  const clean = data(await discoverPlaylists({ ...input, cursor: partial.nextCursor }));
  assert.equal(clean.status, 'empty');
  assert.equal(clean.completeness, 'complete');
  assert.equal(clean.nextCursor, null);
  assert.deepEqual(calls, ['Tamil playlists', 'Hindi playlists', 'Tamil Hindi playlists', 'Hindi playlists']);
  failHindi = true;
  const failed = data(await discoverPlaylists({ languages: ['Hindi'] }));
  assert.equal(failed.status, 'failed');
  assert.deepEqual(failed.items, []);
  assert.deepEqual(failed.errors, [unavailable.error]);
});

test('recommendations search the artist then title after empty or failed related results', async () => {
  for (const related of [page([{ ref: song }]), unavailable]) {
    const calls = [];
    const candidate = { ref: { ...song, id: 'candidate' } };
    const { discoverRecommendations } = createMusicDiscovery({
      recommend: async () => related,
      search: async ({ query }) => {
        calls.push(query);
        return query === 'Artist' ? unavailable : page([candidate]);
      },
    });
    const result = data(await discoverRecommendations({ seed: { ref: song, artist: 'Artist', title: 'Title' } }));
    assert.deepEqual(result.items, [candidate]);
    assert.equal(result.status, 'partial');
    assert.deepEqual(calls, ['Artist', 'Title']);
  }
});

test('recommendations interleave up to three languages after empty seed searches or without a seed', async () => {
  for (const seed of [undefined, { ref: song, artist: 'Artist', title: 'Title' }]) {
    const calls = [];
    const { discoverRecommendations } = createMusicDiscovery({
      recommend: async () => page(),
      search: async ({ query }) => {
        calls.push(query);
        return query.endsWith('top music') ? page([{ ref: { ...song, id: query } }]) : page();
      },
    });
    const result = data(await discoverRecommendations({ seed, languages: ['Tamil', 'Hindi', 'English', 'Bengali'] }));
    const queries = ['Tamil top music', 'Hindi top music', 'English top music'];
    assert.deepEqual(calls, seed ? ['Artist', 'Title', ...queries] : queries);
    assert.deepEqual(result.items.map(item => item.ref.id), queries);
    assert.equal(result.status, 'ok');
  }
});

test('recommendations return the search error when related is empty and fallback yields no rows', async () => {
  const { discoverRecommendations } = createMusicDiscovery({
    recommend: async () => page(),
    search: async ({ query }) => query === 'Tamil top music' ? page() : unavailable,
  });
  assert.deepEqual(await discoverRecommendations({ seed: { ref: song }, languages: ['Tamil', 'Hindi'] }), unavailable);
});

test('application lyrics rejects wrong recording versions and uses the shared JioSaavn lookup', async t => {
  const { appMusic } = await vite.ssrLoadModule('/web/src/services/music/appCollections.ts');
  const requests = [];
  const candidate = (trackName, artistName = 'Singer') => ({
    trackName, artistName, duration: 180, instrumental: false, plainLyrics: 'Wrong lyrics',
    syncedLyrics: '[0:02.00]Wrong lyrics',
  });
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    requests.push(url.pathname);
    if (url.hostname === 'lrclib.net') {
      if (url.pathname === '/api/get') {
        assert.equal(url.searchParams.get('track_name'), 'Song');
        return Response.json(candidate('Song (Live)'));
      }
      assert.equal(url.pathname, '/api/search');
      return Response.json([candidate('Song (Remix)'), candidate('Song', 'Cover artist')]);
    }
    assert.equal(url.pathname, '/api/songs/verified/lyrics');
    assert.equal(url.searchParams.get('format'), 'normalized');
    return Response.json({ success: true, data: { id: 'verified', lyrics: 'Provider lyrics', copyright: 'Copyright' } });
  });
  const saavn = await appMusic.lyrics('Song', 'Singer', 'Album', 180, 'jiosaavn:verified');
  assert.deepEqual(saavn, {
    source: 'jiosaavn', unsynced: 'Provider lyrics', synced: null, instrumental: false, copyright: 'Copyright',
  });
  assert.deepEqual(requests, ['/api/get', '/api/search', '/api/songs/verified/lyrics']);
  requests.length = 0;
  const youtube = await appMusic.lyrics('Song', 'Singer', 'Album', 180, 'aaaaaaa0001');
  assert.equal(youtube.synced, null);
  assert.equal(youtube.unsynced, null);
  assert.deepEqual(requests, ['/api/get', '/api/search']);
});

test('Saavn mirrors preserve identity and a continuation stays with the origin that issued it', async () => {
  const { gateway, calls } = fixture(request => {
    if (request.origin === primary) return failure(404, 'Not found');
    const first = request.searchParams.get('page') === '0';
    return success({ results: [{ id: first ? song.id : 'song-b', name: 'R&amp;B' }] }, {
      page: first ? 0 : 2, limit: 1, returnedCount: 1, total: 2, hasMore: first, nextPage: first ? 2 : null,
    }, false);
  });
  const initial = await gateway.search({ query: 'R&B', kind: 'song', limit: 1 });
  const first = data(initial);
  assert.deepEqual(initial.warnings, ['origin-fallback']);
  assert.deepEqual(first.items[0].ref, song);
  assert.equal(first.items[0].name, 'R&B');
  assert.equal(first.total.value, 2);
  assert.equal(first.completeness, 'partial');

  const request = { query: 'R&B', kind: 'song', limit: 1, cursor: first.nextCursor };
  const changed = await gateway.search({ ...request, query: 'another query' });
  assert.equal(changed.error.code, 'invalid-input');
  assert.equal(calls.length, 2);
  const next = data(await gateway.search(request));
  assert.equal(calls.length, 3);
  assert.equal(calls[2].origin, mirror);
  assert.equal(calls[2].searchParams.get('page'), '2');
  assert.equal(next.nextCursor, null);
  assert.equal(next.completeness, 'complete');
});

test('actual absence is terminal and changing provider cannot rewrite a detail ref', async () => {
  const { gateway, calls } = fixture(() => failure(404, 'song not found'));
  assert.equal((await gateway.getSong(song)).error.code, 'not-found');
  assert.equal((await gateway.getSong(song, { provider: 'youtube' })).error.code, 'invalid-input');
  assert.equal(calls.length, 1);
  const wrongSong = fixture(() => success([{ id: 'different-song', name: 'A different song' }]));
  assert.equal((await wrongSong.gateway.getSong(song)).error.code, 'invalid-response');
});

test('artist songs and playlist use provider pagination and preserve zero, unknown totals and occurrences', async () => {
  const { gateway, calls } = fixture(request => {
    if (request.pathname.endsWith('/playlists')) {
      return success({
        id: 'playlist-a', name: 'Playlist', songCount: 30,
        songs: [{ id: song.id, name: 'Repeat' }, { id: song.id, name: 'Repeat' }],
      }, { page: 0, limit: 20, returnedCount: 2, hasMore: true, nextPage: 2, total: 30 });
    }
    return success({ songs: [] }, { page: 0, limit: null, returnedCount: 0, hasMore: false, nextPage: null, total: 0 });
  });
  const playlist = data(await gateway.getPlaylist({ provider: 'jiosaavn', kind: 'playlist', id: 'playlist-a' }));
  assert.equal(playlist.tracks.total.value, 30);
  assert.equal(playlist.tracks.pageCount, 2);
  assert.deepEqual(playlist.tracks.items.map(item => item.ref), [song, song]);
  const songs = data(await gateway.getArtistSongs({ provider: 'jiosaavn', kind: 'artist', id: 'artist-a' }));
  assert.equal(songs.total.value, 0);
  assert.equal(songs.completeness, 'complete');
  assert.equal(calls[1].searchParams.has('limit'), false);

  const legacy = fixture(() => success({ id: 'playlist-a', name: 'Playlist', songCount: 1, songs: [] }));
  const old = data(await legacy.gateway.getPlaylist(playlist.ref));
  assert.equal(old.tracks.total, null);
  assert.equal(old.tracks.completeness, 'unknown');
});

test('YouTube discovery sends language and mood query terms and scopes cursors to the request locale', async () => {
  const { gateway, calls } = fixture(() => ({
    status: 200,
    body: {
      items: [{ id: ytSong.id, title: 'Song', duration: '3:09', authorId: 'artist-a', author: 'Artist' }],
      nextCursor: 'youtube-token',
      total: { value: 8, accuracy: 'estimated', scope: 'provider' },
      completeness: 'partial',
    },
  }), { policy: androidMusicPolicy });
  const input = { language: 'Tamil', mood: 'sad', kind: 'song' };
  const context = { locale: { language: 'ta', region: 'IN' } };
  const discovery = data(await gateway.discover(input, context));
  assert.equal(discovery.strategy, 'query');
  assert.equal(discovery.page.items[0].language, null);
  assert.equal(discovery.page.items[0].durationSeconds, 189);
  assert.equal(discovery.page.total.accuracy, 'estimated');
  assert.equal(calls[0].pathname, '/api/music/search');
  assert.equal(calls[0].searchParams.get('q'), 'sad Tamil songs');
  assert.equal(calls[0].searchParams.get('f'), 'song');
  assert.equal(calls[0].searchParams.get('hl'), 'ta');

  const next = { ...input, cursor: discovery.page.nextCursor };
  assert.equal((await gateway.discover(next)).error.code, 'invalid-input');
  assert.equal(calls.length, 1);
  const repeated = await gateway.discover(next, context);
  assert.equal(calls[1].searchParams.get('cursor'), 'youtube-token');
  assert.deepEqual(repeated.warnings, ['pagination-stalled']);
  assert.equal(data(repeated).page.nextCursor, null);
  assert.equal((await gateway.search({ query: 'a'.repeat(161), kind: 'song' })).error.code, 'invalid-input');
  assert.equal((await gateway.getLyrics(ytSong)).error.code, 'unsupported');
});

test('album and song details, lyrics and recommendations normalize provider fields without playable URLs', async () => {
  const { gateway } = fixture(request => {
    if (request.pathname.endsWith('/lyrics')) return success({ id: song.id, lyrics: 'One\nTwo', copyright: 'Credit' });
    const item = {
      id: song.id, name: 'Song', duration: 123, album: { id: 'album-a', name: 'Album' },
      artists: { all: [{ id: 'artist-a', name: 'Artist', role: 'composer' }] },
      downloadUrl: [{ url: 'https://cdn.test/song.mp4' }],
    };
    if (request.pathname.endsWith('/albums')) return success({ id: 'album-a', name: 'Album', songCount: 1, songs: [item] });
    if (request.pathname.endsWith('/suggestions')) return success([item, { ...item, id: 'song-b' }]);
    return success([item]);
  });
  const normalized = data(await gateway.getSong(song));
  assert.deepEqual(normalized.artists, [{ name: 'Artist', ref: { provider: 'jiosaavn', kind: 'artist', id: 'artist-a' }, role: 'composer' }]);
  assert.equal(normalized.album.ref.id, 'album-a');
  assert.equal(normalized.durationSeconds, 123);
  assert.equal(Object.hasOwn(normalized, 'downloadUrl'), false);
  assert.equal(data(await gateway.getAlbum(normalized.album.ref)).tracks.total.value, 1);
  assert.deepEqual(data(await gateway.getLyrics(song)), { text: 'One\nTwo', copyright: 'Credit' });
  assert.equal(data(await gateway.recommend(song)).items[0].ref.id, 'song-b');
});

test('abort wins against a late fetch and the gateway never retries cancellation', async () => {
  let release;
  let attemptSignal;
  const started = new Promise(resolve => { release = resolve; });
  let late;
  const { gateway, calls } = fixture((_request, signal) => {
    attemptSignal = signal;
    return new Promise(resolve => { late = resolve; release(); });
  });
  const controller = new AbortController();
  const pending = gateway.search({ query: 'Song', kind: 'song' }, { signal: controller.signal });
  await started;
  controller.abort();
  late(success({ results: [{ id: song.id, name: 'Late' }] }));
  assert.equal((await pending).error.code, 'cancelled');
  assert.equal(attemptSignal.aborted, true);
  assert.equal(calls.length, 1);
});

test('attempt and operation deadlines bound stalled origins and preserve rate-limit details', async () => {
  const timed = fixture(request => request.origin === primary ? new Promise(() => {}) : success({ results: [] }), {
    attemptTimeoutMs: 5, timeoutMs: 200,
  });
  assert.deepEqual((await timed.gateway.search({ query: 'Song', kind: 'song' })).warnings, ['origin-fallback']);
  const allStalled = fixture(() => new Promise(() => {}), { attemptTimeoutMs: 100, timeoutMs: 5 });
  assert.equal((await allStalled.gateway.search({ query: 'Song', kind: 'song' })).error.code, 'timeout');
  assert.equal(allStalled.calls.length, 1);

  const limited = fixture(() => ({ status: 429, body: null, retryAfter: '30' }));
  const result = await limited.gateway.search({ query: 'Song', kind: 'song' });
  assert.equal(result.error.code, 'rate-limited');
  assert.equal(result.error.retryAfter, '30');
  assert.equal(limited.calls.length, 2);
});

test('playback respects policy and rejects a port that returns a different provider reference', async () => {
  const { gateway, calls } = fixture(() => { throw new Error('Unexpected metadata request'); }, {
    playback: { resolve: async () => ({ ok: true, data: { kind: 'native', ref: ytSong }, warnings: [] }) },
  });
  assert.equal((await gateway.resolvePlayback(ytSong)).error.code, 'unsupported');
  assert.equal((await gateway.resolvePlayback(song)).error.code, 'invalid-response');
  assert.equal(calls.length, 0);
});

test('library writes preserve order and occurrences while mixes filter by qualified identity', async () => {
  const { gateway } = fixture(() => success([{ id: song.id, name: 'Song', language: 'Tamil' }]));
  const item = data(await gateway.getSong(song));
  const other = { ...item, ref: ytSong };
  const collection = { id: 'mix', name: 'Evening', entries: [
    { occurrenceId: '1', song: item },
    { occurrenceId: '2', song: other },
    { occurrenceId: '3', song: item },
  ] };
  const library = gateway.library;
  assert.equal((await library.saveCollection(collection)).ok, true);
  await Promise.all([library.setLiked(song, true), library.recordPlay(song, 1)]);
  assert.deepEqual(data(await library.read()), {
    liked: [song], saved: [], history: [{ ref: song, playedAtMs: 1 }], collections: [collection],
  });
  const candidates = { items: [other, item, item], total: { value: 100, accuracy: 'exact', scope: 'provider' },
    pageCount: 3, nextCursor: 'later', completeness: 'partial' };
  const filtered = data(await library.filter(candidates, { collectionId: 'mix', likedOnly: true, history: 'played' }));
  assert.deepEqual(filtered.items.map(item => item.ref), [song, song]);
  assert.equal(filtered.total, null);
  assert.equal(filtered.nextCursor, 'later');
  assert.deepEqual(data(await library.mix(candidates.items, { collectionId: 'mix', language: 'tamil' })), [other, item]);
  assert.equal((await library.saveCollection({ ...collection, entries: [collection.entries[0], collection.entries[0]] })).error.code, 'invalid-input');

  const error = new Error('Disk full');
  const broken = fixture(() => {}, { repository: { read: async () => { throw error; }, update: async () => { throw error; } } });
  assert.equal((await broken.gateway.library.setLiked(song, true)).error.code, 'storage');
});

test('saved albums, artists and playlists work with snapshots from before saved references were added', async () => {
  let snapshot = { liked: [], history: [], collections: [] };
  const { gateway } = fixture(() => {}, { repository: {
    read: async () => snapshot,
    update: async change => { snapshot = change(snapshot); },
  } });
  const library = gateway.library;
  const album = { provider: 'jiosaavn', kind: 'album', id: 'album-a' };
  const artist = { provider: 'youtube', kind: 'artist', id: 'artist-a' };
  const playlist = { provider: 'youtube', kind: 'playlist', id: 'playlist-a' };
  assert.deepEqual(data(await library.read()).saved, []);
  await library.setSaved(album, true);
  await library.setSaved(artist, true);
  await library.setSaved(playlist, true);
  await library.setSaved(album, true);
  assert.deepEqual(data(await library.read()).saved, [album, artist, playlist]);
  await library.setSaved(artist, false);
  assert.deepEqual(data(await library.read()).saved, [album, playlist]);
  assert.equal((await library.setSaved(song, true)).error.code, 'invalid-input');
});

test('saved metadata hydration preserves the input order and bounds provider work', async () => {
  let inFlight = 0;
  let maxInFlight = 0;
  const { gateway, calls } = fixture(async request => {
    const id = request.pathname.split('/').at(-1);
    maxInFlight = Math.max(maxInFlight, ++inFlight);
    await new Promise(resolve => setImmediate(resolve));
    inFlight--;
    return id === 'artist-5' ? failure(404, 'Artist not found') : success({ id, name: id });
  });
  const collections = createMusicCollections(gateway, () => 'local');
  const refs = Array.from({ length: 14 }, (_, index) => ({
    provider: index === 1 ? 'youtube' : 'jiosaavn', kind: 'artist', id: `artist-${index}`,
  }));
  const rows = await collections.hydrateSaved(refs);
  assert.deepEqual(rows.map(row => row.ref), refs.slice(0, 12));
  assert.equal(maxInFlight, 3);
  assert.equal(calls.length, 11);
  assert.equal(rows[1].result.error.code, 'unsupported');
  assert.equal(rows[5].result.error.code, 'not-found');
  assert.equal(data(rows[11].result).entity.name, 'artist-11');
  const signal = AbortSignal.abort();
  assert.deepEqual((await collections.hydrateSaved(refs.slice(0, 2), { signal })).map(row => row.result.error.code),
    ['cancelled', 'cancelled']);
  assert.equal(calls.length, 11);
});

test('YouTube playlist details read metadata and song occurrences from one paged request', async () => {
  const playlist = { provider: 'youtube', kind: 'playlist', id: 'PL1234' };
  const { gateway, calls } = fixture(request => {
    assert.equal(request.pathname, '/api/music/playlist');
    const next = request.searchParams.has('cursor');
    return {
      status: 200,
      body: {
        playlist: { id: playlist.id, name: 'Playlist' },
        items: Array.from({ length: next ? 1 : 2 }, () => ({ id: ytSong.id, title: 'Song', type: 'video' })),
        total: null,
        nextCursor: next ? null : 'playlist-token',
        completeness: next ? 'complete' : 'partial',
      },
    };
  }, { policy: androidMusicPolicy });
  const first = data(await gateway.getPlaylist(playlist));
  assert.equal(first.name, 'Playlist');
  assert.deepEqual(first.tracks.items.map(item => item.ref), [ytSong, ytSong]);
  assert.equal(first.tracks.total, null);
  const next = data(await gateway.getPlaylist(playlist, { cursor: first.tracks.nextCursor }));
  assert.deepEqual(next.tracks.items.map(item => item.ref), [ytSong]);
  assert.equal(next.name, first.name);
  assert.deepEqual(calls.map(call => call.pathname), ['/api/music/playlist', '/api/music/playlist']);
  assert.equal(calls.at(-1).searchParams.get('cursor'), 'playlist-token');
  assert.equal(next.tracks.completeness, 'complete');
});

test('YouTube song details preserve identity and expose uploader and source metadata', async () => {
  const url = `https://www.youtube.com/watch?v=${ytSong.id}`;
  const { gateway, calls } = fixture(() => ({
    status: 200,
    body: {
      ...ytSong, title: 'Song', author: 'Channel name', authorId: 'channel-id', durationSec: 120,
      sourceUrl: url, type: 'song',
    },
  }), { policy: androidMusicPolicy });
  const track = data(await gateway.getSong(ytSong));
  assert.equal(calls[0].pathname, '/api/music/song');
  assert.equal(calls[0].searchParams.get('id'), ytSong.id);
  assert.deepEqual(track.ref, ytSong);
  assert.equal(track.sourceUrl, url);
  assert.equal(track.durationSeconds, 120);
  assert.deepEqual(track.artists, [{ name: 'Channel name', ref: null, role: 'uploader' }]);
});

test('all-invalid primary pages fail over while omissions preserve source exhaustion', async () => {
  const { gateway, calls } = fixture(request => success({ results: request.origin === primary ? [{}] : [{ id: song.id, name: 'Good' }, {}] },
    { page: 0, total: 2, hasMore: false, nextPage: null }));
  const response = await gateway.search({ query: 'test', kind: 'song' });
  assert.equal(calls.length, 2);
  assert.equal(data(response).items.length, 1);
  assert.equal(data(response).completeness, 'complete');
  assert.deepEqual(response.warnings, ['origin-fallback', 'rows-omitted']);
});

test('JioSaavn gateway clamps oversized search windows before continuation', async () => {
  const { gateway, calls } = fixture(() => success({ results: [{ id: song.id, name: 'Good' }] },
    { page: 0, limit: 40, total: 100, hasMore: true, nextPage: 2 }));
  const request = { query: 'test', kind: 'song', limit: 100 };
  const first = data(await gateway.search(request));
  await gateway.search({ ...request, cursor: first.nextCursor });
  assert.equal(calls[0].searchParams.get('limit'), '40');
  assert.equal(calls[1].searchParams.get('limit'), '40');
  assert.equal(calls[1].searchParams.get('page'), '2');
});

test('corrupt repository snapshots fail closed on reads and writes without overwriting', async () => {
  const { createMusicGateway } = await vite.ssrLoadModule('/web/src/services/music/index.ts');
  let snapshot = { liked: 'corrupt', history: [], collections: [] };
  let writes = 0;
  const gateway = createMusicGateway({ providers: {}, policy: webMusicPolicy, repository: {
    read: async () => snapshot,
    update: async change => { const next = change(snapshot); writes++; snapshot = next; },
  } });
  assert.equal((await gateway.library.read()).error.code, 'storage');
  assert.equal((await gateway.library.setLiked(song, true)).error.code, 'storage');
  assert.equal(writes, 0);
  snapshot = { liked: [], history: [], collections: [] };
  assert.deepEqual(data(await gateway.library.read()).saved, []);
  assert.equal((await gateway.library.setLiked(song, true)).ok, true);
});

test('app playback adapter handles native refs and filters invalid direct sources', async () => {
  const { createAppPlaybackPort } = await vite.ssrLoadModule('/web/src/services/music/appAdapters.ts');
  const native = createAppPlaybackPort(undefined, async (id, options) => {
    assert.equal(id, ytSong.id);
    assert.equal(options.signal.aborted, false);
    return { kind: 'native' };
  });
  assert.equal(data(await native.resolve(ytSong, new AbortController().signal)).kind, 'native');
  const direct = createAppPlaybackPort(undefined, async () => ({ kind: 'direct', data: { adaptiveFormats: [
    { url: 'https://cdn.test/audio?expire=1234', type: 'audio/mp4' },
    { url: 'https://', type: 'audio/mp4' },
    { url: 'http://cdn.test/audio', type: 'audio/mp4' },
    { url: 'https://cdn.test/video', type: 'video/mp4' },
  ] } }));
  const sources = data(await direct.resolve(song, new AbortController().signal)).sources;
  assert.equal(sources.length, 1);
  assert.equal(sources[0].expiresAtMs, 1234000);
});

test('playback preserves known resolver failure categories without leaking raw messages', async () => {
  const { createMusicGateway } = await vite.ssrLoadModule('/web/src/services/music/index.ts');
  const gateway = createMusicGateway({ providers: {}, policy: webMusicPolicy, repository: { read: async () => emptyLibrary(), update: async () => {} },
    playback: { resolve: async () => { const error = new Error('secret media URL'); error.name = 'BrowserUnsupportedPlaybackError'; throw error; } } });
  const result = await gateway.resolvePlayback(song);
  assert.equal(result.error.code, 'unsupported');
  assert.equal(result.error.message.includes('secret'), false);
});

test('snapshot validation rejects sparse arrays and invalid caller collections before storage', async () => {
  const { validateLibrarySnapshot } = await vite.ssrLoadModule('/web/src/services/music/libraryValidation.ts');
  for (const field of ['liked', 'saved', 'history', 'collections']) {
    assert.throws(() => validateLibrarySnapshot(structuredClone({ ...emptyLibrary(), [field]: new Array(1) })), /Corrupt/);
  }
  const fullSong = { kind: 'song', ref: song, name: 'Track', artists: [], artwork: null, sourceUrl: null, album: null,
    durationSeconds: 20, language: null, releaseDate: null, label: null };
  for (const track of [fullSong, { ...fullSong, artists: new Array(1) }]) {
    const snapshot = { ...emptyLibrary(), collections: [{ id: 'mix', name: 'Mix', entries: track === fullSong ? new Array(1) : [{ occurrenceId: 'one', song: track }] }] };
    assert.throws(() => validateLibrarySnapshot(structuredClone(snapshot)), /Corrupt/);
  }
  const { gateway } = fixture(() => { throw new Error('No network expected'); });
  const invalid = await gateway.library.saveCollection({ id: 'mix', name: 'Mix', entries: [{ occurrenceId: 'one', song: { ...fullSong, durationSeconds: 'bad' } }] });
  assert.equal(invalid.error.code, 'invalid-input');
  assert.deepEqual(data(await gateway.library.read()).collections, []);
});

test('application origins compose the configured catalog and independent Saavn metadata services', async () => {
  const { appMusicOrigins } = await vite.ssrLoadModule('/web/src/services/music/appAdapters.ts');
  const origins = appMusicOrigins();
  assert.ok(origins.youtube('music/search', { q: 'a b' }).endsWith('/api/music/search?q=a+b'));
  assert.match(origins.jiosaavnPrimary('songs/id', {}), /\/api\/songs\/id$/);
  assert.match(origins.jiosaavnWorker('songs/id', {}), /\/api\/jiosaavn\/songs\/id$/);
});

test('artist filtering retains a song credited to the second linked YouTube artist', async () => {
  const { gateway } = fixture(() => ({ status: 200, body: { items: [{ id: ytSong.id, title: 'Duet',
    artists: [{ id: 'UCfirst', name: 'First' }, { id: 'UCsecond', name: 'Second' }] }], nextCursor: null, total: null, completeness: 'complete' } }), { policy: androidMusicPolicy });
  const page = data(await gateway.search({ query: 'duet', kind: 'song' }));
  assert.equal(page.items[0].artists.length, 2);
  const filtered = data(await gateway.library.filter(page, { artists: [{ provider: 'youtube', kind: 'artist', id: 'UCsecond' }] }));
  assert.equal(filtered.items.length, 1);
});

test('Home artwork fallback has no broken URL and Open Audio skips featured playlist search', async t => {
  const { FALLBACK_OPEN_TRACKS } = await vite.ssrLoadModule('/web/src/services/homeDiscovery.ts');
  const { useCatalogStore } = await vite.ssrLoadModule('/web/src/stores/catalogStore.ts');
  const { loadHomeBrowseSections } = await vite.ssrLoadModule('/web/src/services/music/homeCollections.ts');
  const previous = useCatalogStore.getState().provider;
  t.after(() => useCatalogStore.setState({ provider: previous }));
  useCatalogStore.setState({ provider: 'open-audio' });
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected outbound fetch'); });
  assert.equal(FALLBACK_OPEN_TRACKS[0].img, undefined);
  const result = await loadHomeBrowseSections([], new AbortController().signal);
  assert.equal(result.providerPlaylists.error.code, 'unsupported');
  assert.equal(fetch.mock.callCount(), 0);
});

test('Android lyrics opt-out blocks JioSaavn lyrics even after a cached lookup', async t => {
  const { Capacitor } = await import('@capacitor/core');
  const { appMusic } = await vite.ssrLoadModule('/web/src/services/music/appCollections.ts');
  const { useSaavnFallbackStore } = await vite.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');
  const previous = useSaavnFallbackStore.getState().enabled;
  t.after(() => useSaavnFallbackStore.setState({ enabled: previous }));
  t.mock.method(Capacitor, 'isNativePlatform', () => true);
  const providerCalls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'lrclib.net') return Response.json([], { status: url.pathname === '/api/get' ? 404 : 200 });
    providerCalls.push(url.pathname);
    return Response.json({ success: true, data: { id: 'opt-out', lyrics: 'Provider lyrics' } });
  });
  useSaavnFallbackStore.setState({ enabled: true });
  assert.equal((await appMusic.lyrics('Song', 'Singer', '', 180, 'jiosaavn:opt-out')).source, 'jiosaavn');
  useSaavnFallbackStore.setState({ enabled: false });
  assert.equal((await appMusic.lyrics('Song', 'Singer', '', 180, 'jiosaavn:opt-out')).unsynced, null);
  assert.deepEqual(providerCalls, ['/api/songs/opt-out/lyrics']);
});

test('Open Audio unseeded recommendations read the featured feed and tag intent uses song search', async t => {
  const { appMusic } = await vite.ssrLoadModule('/web/src/services/music/appCollections.ts');
  const { useCatalogStore } = await vite.ssrLoadModule('/web/src/stores/catalogStore.ts');
  const previous = useCatalogStore.getState().provider;
  t.after(() => useCatalogStore.setState({ provider: previous }));
  useCatalogStore.setState({ provider: 'open-audio' });
  const track = { id: 'audius:featured', title: 'Still', author: 'Indie', type: 'song', tags: ['ambient'] };
  const requests = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    requests.push(url.pathname);
    if (url.pathname === '/api/search-discovery') return Response.json({ openCatalog: true, tracks: [track] });
    assert.equal(url.pathname, '/api/search');
    assert.equal(url.searchParams.get('q'), 'ambient');
    assert.equal(url.searchParams.get('f'), 'song');
    return Response.json([{ ...track, id: 'audius:other' }]);
  });
  const gateway = appMusic.collections();
  const feed = data(await gateway.discoverRecommendations({}));
  assert.deepEqual(feed.strategies, ['featured']);
  assert.deepEqual(feed.items.map(it => it.tags), [['ambient']]);
  const tagged = data(await gateway.discoverRecommendations({ seed: { tags: feed.items[0].tags } }));
  assert.deepEqual(tagged.items.map(it => it.ref.id), ['audius:other']);
  assert.deepEqual(requests, ['/api/search-discovery', '/api/search']);
});

test('Home category fallback uses all three entity kinds despite a YouTube chart failure', async t => {
  const { Capacitor } = await import('@capacitor/core');
  const { loadHomeBrowseSections } = await vite.ssrLoadModule('/web/src/services/music/homeCollections.ts');
  const { useSaavnFallbackStore } = await vite.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');
  const previous = useSaavnFallbackStore.getState().enabled;
  t.after(() => useSaavnFallbackStore.setState({ enabled: previous }));
  useSaavnFallbackStore.setState({ enabled: false });
  t.mock.method(Capacitor, 'isNativePlatform', () => true);
  const requests = [];
  const playlists = [
    { id: 'PLromance', title: 'Tamil romantic songs' },
    { id: 'PLromance', title: 'Tamil romantic playlists' },
    { id: 'PLforeign', title: 'Hindi romantic songs' },
    { id: 'PLunknown', title: 'Romantic songs' },
    { id: 'PLpodcast', title: 'Tamil romantic podcast' },
  ];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    if (url.pathname === '/api/music/charts') return new Response('{}', { status: 503 });
    assert.equal(url.pathname, '/api/music/search');
    const kind = url.searchParams.get('f');
    const query = url.searchParams.get('q');
    requests.push([kind, query]);
    const items = query === 'tamil romantic' ? {
      playlist: playlists,
      album: [{ id: 'MPREromance', title: 'Tamil romance hits' }],
      song: [{ id: 'romance0001', title: 'Love Song at Midnight' }, { id: 'romance0002', title: 'Tamil romanticized' },
        { id: 'romance0003', title: 'Love Song at Dawn', language: 'hi' }],
    }[kind] : [];
    return Response.json({ items, nextCursor: null, completeness: 'complete' });
  });

  const lanes = await loadHomeBrowseSections(['ta'], new AbortController().signal, false);
  assert.equal(lanes.charts.error.code, 'unavailable');
  assert.deepEqual(data(lanes.genres), []);
  const [mood] = data(lanes.moods);
  assert.equal(mood.name, 'Romance');
  assert.deepEqual(mood.items.map(({ entity }) => [entity.kind, entity.ref.id]), [
    ['playlist', 'PLromance'], ['playlist', 'PLunknown'], ['album', 'MPREromance'], ['song', 'romance0001'],
  ]);
  assert.equal(requests.length, 12);
  assert.equal(new Set(requests.map(request => request.join('|'))).size, requests.length);
});

test('Home searches JioSaavn when browse is gated and uses provider language metadata', async t => {
  const { loadHomeBrowseSections } = await vite.ssrLoadModule('/web/src/services/music/homeCollections.ts');
  const { useCatalogStore } = await vite.ssrLoadModule('/web/src/stores/catalogStore.ts');
  const { setJioSaavnDiscoveryReleaseApprovalForTest, resetJioSaavnDiscoveryGateForTest, resetJioSaavnVersionCacheForTest } =
    await vite.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
  const previous = useCatalogStore.getState().provider;
  t.after(() => {
    useCatalogStore.setState({ provider: previous });
    resetJioSaavnDiscoveryGateForTest();
    resetJioSaavnVersionCacheForTest();
  });
  setJioSaavnDiscoveryReleaseApprovalForTest(null);
  resetJioSaavnVersionCacheForTest();
  useCatalogStore.setState({ provider: 'jiosaavn' });
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    if (url.pathname.endsWith('/version')) return new Response('{}', { status: 404 });
    assert.match(url.pathname, /\/search\/(songs|albums|playlists)$/);
    const query = url.searchParams.get('query');
    const results = url.pathname.endsWith('/albums') && query === 'tamil hip hop'
      ? [{ id: 'tamil-album', name: 'Hip-hop classics', language: 'tamil' },
        { id: 'other-album', name: 'Tamil hip-hop classics', language: 'english' }]
      : url.pathname.endsWith('/playlists') && query === 'hindi pop music'
        ? [{ id: 'hindi-pop', name: 'Pop chart', language: 'hindi' }] : [];
    return Response.json(success({ results }, { hasMore: false }).body);
  });
  const lanes = await loadHomeBrowseSections(['Tamil', 'Hindi'], new AbortController().signal, false, 'genres');
  assert.equal(lanes.charts.error.code, 'unavailable');
  assert.deepEqual(data(lanes.genres).flatMap(group => group.items.map(item => item.entity.ref.id)), ['hindi-pop', 'tamil-album']);
});

test('Home keeps healthy JioSaavn browse lanes and searches only missing lanes', async t => {
  const { loadHomeBrowseSections } = await vite.ssrLoadModule('/web/src/services/music/homeCollections.ts');
  const { getJioSaavnBrowseDiscovery } = await vite.ssrLoadModule('/web/src/services/homeDiscovery.ts');
  const { useCatalogStore } = await vite.ssrLoadModule('/web/src/stores/catalogStore.ts');
  const { setJioSaavnDiscoveryReleaseApprovalForTest, resetJioSaavnDiscoveryGateForTest, resetJioSaavnVersionCacheForTest } =
    await vite.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
  const previous = useCatalogStore.getState().provider;
  t.after(() => {
    useCatalogStore.setState({ provider: previous });
    resetJioSaavnDiscoveryGateForTest();
    resetJioSaavnVersionCacheForTest();
  });
  useCatalogStore.setState({ provider: 'jiosaavn' });
  resetJioSaavnVersionCacheForTest();
  setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'partial-browse' });
  const requests = [];
  const browse = {
    charts: [{ id: 'chart', name: 'Malayalam chart' }],
    featuredPlaylists: [{ id: 'featured', name: 'Malayalam favourites' }],
    moods: [{ id: 'romance', name: 'Romance', items: [{ id: 'mood', name: 'Love songs' }] }],
  };
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    if (url.pathname.endsWith('/version')) return Response.json(success({
      commit: 'partial-browse', contractVersion: 1, mode: 'redirect', capabilities: ['browse'],
    }).body);
    if (url.pathname.endsWith('/browse')) return Response.json(success(browse).body);
    const query = url.searchParams.get('query');
    requests.push(query);
    const results = url.pathname.endsWith('/search/playlists')
      ? query === 'malayalam pop music' ? [{ id: 'pop', name: 'Malayalam Pop' }]
        : query === 'malayalam top charts' ? [{ id: 'search-chart', name: 'Malayalam charts' }] : []
      : [];
    return Response.json(success({ results }, { hasMore: false }).body);
  });
  const signal = new AbortController().signal;
  const raw = await getJioSaavnBrowseDiscovery(['malayalam'], signal);
  assert.equal(raw.ok, true);
  assert.deepEqual(raw.genres, []);
  let lanes = await loadHomeBrowseSections(['malayalam'], signal);
  assert.deepEqual(data(lanes.charts).map(item => item.entity.ref.id), ['chart']);
  assert.deepEqual(data(lanes.providerPlaylists).map(item => item.entity.ref.id), ['featured', 'chart']);
  assert.deepEqual(data(lanes.moods)[0].items.map(item => item.entity.ref.id), ['mood']);
  assert.deepEqual(data(lanes.genres)[0].items.map(item => item.entity.ref.id), ['pop']);
  assert.deepEqual([...new Set(requests)].sort(), ['malayalam hip hop', 'malayalam pop music']);
  assert.equal(requests.length, 6);

  browse.charts = [];
  browse.genres = [{ id: 'pop', name: 'Pop', items: [{ id: 'browse-pop', name: 'Pop music' }] }];
  requests.length = 0;
  lanes = await loadHomeBrowseSections(['malayalam'], signal);
  assert.deepEqual(data(lanes.charts).map(item => item.entity.ref.id), ['search-chart']);
  assert.deepEqual(data(lanes.providerPlaylists).map(item => item.entity.ref.id), ['featured']);
  assert.deepEqual(data(lanes.genres)[0].items.map(item => item.entity.ref.id), ['browse-pop']);
  assert.deepEqual(requests, ['malayalam top charts']);
});

test('Home category search retains a first-language failure after a clean empty second pass', async () => {
  const { searchHomeCategories } = await vite.ssrLoadModule('/web/src/services/music/homeCategorySearch.ts');
  const queries = [];
  const result = await searchHomeCategories(async ({ kind, query }) => {
    queries.push([kind, query]);
    return kind === 'song' && query === 'tamil romantic' ? unavailable : page();
  }, ['moods'], ['tamil', 'hindi'], new AbortController().signal);
  assert.ok(queries.some(([kind, query]) => kind === 'song' && query === 'hindi romantic'));
  assert.deepEqual(result.moods, unavailable);
});

test('JioSaavn artist details read topAlbums and prefer primary musical artist credits without duplicates', async () => {
  const { gateway } = fixture(request => {
    if (request.pathname === '/api/artists/artist-a') {
      return success({
        id: 'artist-a',
        name: 'A.R. Rahman',
        topAlbums: [{ id: 'al-1', name: 'Roja', year: '1992' }],
      });
    }
    if (request.pathname === '/api/songs/song-primary') {
      return success([{
        id: 'song-primary',
        name: 'Pudhu Vellai Mazhai',
        artists: {
          primary: [
            { id: 'artist-a', name: 'A.R. Rahman', role: 'music' },
            { id: 'artist-a', name: 'A.R. Rahman', role: 'singer' },
            { id: 'artist-b', name: 'sujatha', role: 'singer' },
            { id: 'artist-c', name: 'Sujatha', role: 'singer' },
          ],
          all: [
            { id: 'artist-a', name: 'A.R. Rahman', role: 'music' },
            { id: 'actor-1', name: 'Arvind Swamy', role: 'starring' },
          ],
        },
      }]);
    }
    if (request.pathname === '/api/songs/song-all-only') {
      return success([{
        id: 'song-all-only',
        name: 'All Credits Song',
        artists: {
          primary: [],
          all: [
            { id: 'actor-1', name: 'Lead Actor', role: 'Starring' },
            { id: 'actor-2', name: 'Co Actor', role: 'actor' },
            { id: 'artist-m', name: 'Composer', role: 'music' },
            { id: 'artist-m', name: 'Composer', role: 'singer' },
          ],
        },
      }]);
    }
    throw new Error(`Unexpected request: ${request.href}`);
  });

  const artist = data(await gateway.getArtist({ provider: 'jiosaavn', kind: 'artist', id: 'artist-a' }));
  assert.deepEqual(artist.albums?.map(album => [album.ref.id, album.name]), [['al-1', 'Roja']]);

  const primarySong = data(await gateway.getSong({ provider: 'jiosaavn', kind: 'song', id: 'song-primary' }));
  assert.deepEqual(primarySong.artists.map(credit => credit.name), ['A.R. Rahman', 'sujatha']);

  const allOnlySong = data(await gateway.getSong({ provider: 'jiosaavn', kind: 'song', id: 'song-all-only' }));
  assert.deepEqual(allOnlySong.artists, [
    { name: 'Composer', ref: { provider: 'jiosaavn', kind: 'artist', id: 'artist-m' }, role: 'music' },
  ]);
});

test('JioSaavn search caps up to 3 supported languages, scopes cursors by languages, and preserves YouTube locale', async () => {
  const { gateway, calls } = fixture(request => {
    const pageParam = request.searchParams.get('page');
    return success({
      results: [{ id: pageParam === '2' ? 'song-2' : 'song-1', name: 'Song' }],
    }, { page: Number(pageParam), hasMore: pageParam === '0', nextPage: pageParam === '0' ? 2 : null });
  });

  const initial = data(await gateway.search({
    query: 'melody',
    kind: 'song',
    languages: ['Tamil', 'korean', 'Hindi', 'Telugu', 'Malayalam'],
  }));
  assert.equal(calls[0].searchParams.get('languages'), 'tamil,hindi,telugu');
  assert.ok(initial.nextCursor);

  const mismatched = await gateway.search({
    query: 'melody',
    kind: 'song',
    languages: ['hindi'],
    cursor: initial.nextCursor,
  });
  assert.equal(mismatched.error.code, 'invalid-input');

  const continued = data(await gateway.search({
    query: 'melody',
    kind: 'song',
    languages: ['tamil', 'hindi', 'telugu'],
    cursor: initial.nextCursor,
  }));
  assert.equal(continued.items[0].ref.id, 'song-2');
  assert.equal(calls[1].searchParams.get('languages'), 'tamil,hindi,telugu');
  assert.equal(calls[1].searchParams.get('page'), '2');

  const ytFixture = fixture(() => ({
    status: 200,
    body: { items: [{ id: ytSong.id, title: 'YT Song' }], nextCursor: null, completeness: 'complete' },
  }), { policy: androidMusicPolicy });
  await ytFixture.gateway.search({ query: 'melody', kind: 'song', languages: ['tamil'] }, { locale: { language: 'ta', region: 'IN' } });
  assert.equal(ytFixture.calls[0].searchParams.get('hl'), 'ta');
  assert.equal(ytFixture.calls[0].searchParams.get('gl'), 'IN');
  assert.equal(ytFixture.calls[0].searchParams.has('languages'), false);
});

test('gateway.suggest deduplicates repeated trailing parenthetical and bracketed suffixes', async () => {
  const saavn = fixture(() => success({
    results: [
      { id: 's1', name: 'Believe (2024 Remaster) (2024 Remaster)' },
      { id: 's2', name: 'Believe (2024 Remaster)' },
      { id: 's3', name: 'Track [Live] [live]' },
      { id: 's4', name: 'Track (Live) (2024 Remaster)' },
    ],
  }, { hasMore: false }));
  assert.deepEqual(data(await saavn.gateway.suggest('Believe')), [
    'Believe (2024 Remaster)',
    'Track [Live]',
    'Track (Live) (2024 Remaster)',
  ]);

  const ytSuggest = fixture(() => ({
    status: 200,
    body: [
      'Believe (2024 Remaster) (2024 Remaster)',
      'Believe (2024 Remaster)',
    ],
  }), { policy: androidMusicPolicy });
  assert.deepEqual(data(await ytSuggest.gateway.suggest('Believe')), ['Believe (2024 Remaster)']);
});

test('application lyrics falls back to primary artist when comma-separated artist returns 404 or empty search', async t => {
  const { appMusic } = await vite.ssrLoadModule('/web/src/services/music/appCollections.ts');
  const requests = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === '/api/get') {
      if (url.searchParams.get('artist_name') === 'Primary Singer') {
        return Response.json({
          trackName: 'Duet Song',
          artistName: 'Primary Singer',
          duration: 180,
          instrumental: false,
          plainLyrics: 'Exact primary lyrics',
          syncedLyrics: null,
        });
      }
      return new Response(null, { status: 404 });
    }
    if (url.pathname === '/api/search') {
      if (url.searchParams.get('q') === 'Duet Song Primary Singer') {
        return Response.json([{
          trackName: 'Duet Song',
          artistName: 'Primary Singer',
          duration: 180,
          instrumental: false,
          plainLyrics: 'Searched primary lyrics',
          syncedLyrics: '[00:05.00]Searched primary lyrics',
        }]);
      }
      return Response.json([]);
    }
    throw new Error(`Unexpected URL: ${url.href}`);
  });

  const exactFallback = await appMusic.lyrics('Duet Song', 'Primary Singer, Featured Guest', 'Album', 180, 'aaaaaaa0001');
  assert.equal(exactFallback.unsynced, 'Exact primary lyrics');
  assert.equal(requests.length, 2);

  requests.length = 0;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname === '/api/get') return new Response(null, { status: 404 });
    if (url.searchParams.get('q') === 'Duet Song Primary Singer') {
      return Response.json([{
        trackName: 'Duet Song',
        artistName: 'Primary Singer',
        duration: 180,
        instrumental: false,
        plainLyrics: 'Searched primary lyrics',
        syncedLyrics: '[00:05.00]Searched primary lyrics',
      }]);
    }
    return Response.json([]);
  });

  const searchFallback = await appMusic.lyrics('Duet Song', 'Primary Singer, Featured Guest', 'Album', 180, 'aaaaaaa0001');
  assert.deepEqual(searchFallback.synced, [{ time: 5, text: 'Searched primary lyrics' }]);
  assert.equal(requests.length, 4);
});

test('Home artists lane derives real artist records from active-language trending songs without querying music artists', async t => {
  const { homeSectionLoaders } = await vite.ssrLoadModule('/web/src/services/music/homeCollections.ts');
  const { useCatalogStore } = await vite.ssrLoadModule('/web/src/stores/catalogStore.ts');
  const { setJioSaavnDiscoveryReleaseApprovalForTest, resetJioSaavnDiscoveryGateForTest, resetJioSaavnVersionCacheForTest } =
    await vite.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
  const previous = useCatalogStore.getState().provider;
  t.after(() => {
    useCatalogStore.setState({ provider: previous });
    resetJioSaavnDiscoveryGateForTest();
    resetJioSaavnVersionCacheForTest();
  });

  useCatalogStore.setState({ provider: 'jiosaavn' });
  setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'artists-lane-test' });
  resetJioSaavnVersionCacheForTest();
  const requests = [];
  let includeArtistIds = true;

  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    requests.push(`${url.pathname}${url.search}`);
    if (url.pathname.endsWith('/version')) {
      return Response.json(success({
        commit: 'artists-lane-test',
        contractVersion: 1,
        mode: 'redirect',
        capabilities: ['trending', 'browse', 'suggestions', 'artists'],
      }).body);
    }
    if (url.pathname.endsWith('/trending')) {
      return Response.json(success({
        songs: includeArtistIds ? [{
          id: 't-1',
          name: 'Tamil Hit',
          duration: 190,
          language: 'tamil',
          artists: {
            primary: [
              { id: 'ar-1', name: 'Anirudh', image: [{ url: 'https://cdn.test/anirudh.jpg' }] },
              { id: 'ar-2', name: 'Sid Sriram', image: [{ url: 'https://cdn.test/sid.jpg' }] },
            ],
          },
        }] : [{ id: 't-2', name: 'No ID Hit', duration: 190, language: 'tamil', primaryArtists: 'Unknown' }],
        playlists: [],
        albums: [],
      }).body);
    }
    if (url.pathname.endsWith('/artists/ar-1')) {
      return Response.json(success({
        id: 'ar-1',
        name: 'Anirudh Ravichander',
        image: [{ url: 'https://cdn.test/anirudh-full.jpg' }],
        topAlbums: [{ id: 'al-ani', name: 'Vikram' }],
      }).body);
    }
    if (url.pathname.endsWith('/artists/ar-2')) {
      return Response.json(success({
        id: 'ar-2',
        name: 'Sid Sriram',
        image: [{ url: 'https://cdn.test/sid-full.jpg' }],
      }).body);
    }
    if (url.pathname.endsWith('/search/artists')) {
      assert.equal(url.searchParams.get('query'), 'tamil top artists');
      return Response.json(success({
        results: [{ id: 'ar-fb', name: 'Fallback Artist' }],
      }, { hasMore: false }).body);
    }
    throw new Error(`Unexpected URL: ${url.href}`);
  });

  const derived = data(await homeSectionLoaders.artists(['tamil'], new AbortController().signal));
  assert.deepEqual(derived.map(item => [item.entity.ref.id, item.entity.name]), [
    ['ar-1', 'Anirudh Ravichander'],
    ['ar-2', 'Sid Sriram'],
  ]);
  assert.equal(derived[0].entity.albums?.[0].ref.id, 'al-ani');
  assert.equal(requests.some(req => req.includes('music+artists') || req.includes('music%20artists')), false);

  includeArtistIds = false;
  requests.length = 0;
  const fallback = data(await homeSectionLoaders.artists(['tamil'], new AbortController().signal));
  assert.deepEqual(fallback.map(item => item.entity.ref.id), ['ar-fb']);
});
