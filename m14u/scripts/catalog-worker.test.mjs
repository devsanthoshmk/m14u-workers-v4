import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { createServer } from 'vite';
import { Innertube, Parser, YT, YTMusic, YTNodes } from 'youtubei.js';

const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, watch: null, ws: false },
});
after(() => server.close());
const { default: worker } = await server.ssrLoadModule('/web/src/backend/worker.ts');
const createInnertube = Innertube.create.bind(Innertube);

const request = (path, method = 'GET', env = {}) =>
  worker.fetch({ url: `https://catalog.example.test/api/${path}`, method }, env);

beforeEach(t => {
  t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected outbound fetch'); });
  t.mock.method(Innertube, 'create', () => { throw new Error('Unexpected Innertube setup'); });
});

test('music charts reads official regional playlists through the real Innertube client', async t => {
  const india = 'PL4fGSI1pDJn4WX22qg1Po7qKOwOb4H6Sk';
  const global = 'PL4fGSI1pDJn6O1LS0XSdF3RyO0Rq_LDeI';
  const img = 'https://i.ytimg.com/vi/abcdefghijk/default.jpg';
  const requests = [];
  const tile = (name, browseId) => {
    const navigationEndpoint = { browseEndpoint: {
      browseId, browseEndpointContextSupportedConfigs: {
        browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_PLAYLIST' },
      },
    } };
    return { musicTwoRowItemRenderer: {
      title: { runs: [{ text: name, navigationEndpoint }] },
      navigationEndpoint,
      thumbnailRenderer: { musicThumbnailRenderer: { thumbnail: { thumbnails: [
        { url: img, width: 120, height: 90 },
      ] } } },
    } };
  };
  const shelf = (title, contents) => ({ musicCarouselShelfRenderer: {
    header: { musicCarouselShelfBasicHeaderRenderer: { title: { runs: [{ text: title }] } } },
    contents,
  } });
  t.mock.method(Innertube, 'create', createInnertube);
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    assert.equal(url.hostname, 'www.youtube.com');
    if (url.pathname === '/youtubei/v1/config') return Response.json({});
    assert.equal(url.pathname, '/youtubei/v1/browse');
    const body = await new Request(input, init).json();
    assert.equal(body.context.client.clientName, 'WEB_REMIX');
    assert.equal(body.browseId, 'FEmusic_charts');
    const [region] = body.formData.selectedValues;
    requests.push(region);
    const playlist = region === 'IN' ? india : global;
    const result = [
      { musicShelfRenderer: { title: { runs: [{ text: 'Charts' }] }, contents: [] } },
      shelf('Top artists', [tile('Artist', 'UC1234567890123456789012')]),
      shelf(region === 'IN' ? 'Languages' : 'Video charts', [tile('Weekly Videos', `VL${playlist}`)]),
    ];
    return Response.json({ contents: { singleColumnBrowseResultsRenderer: {
      tabs: [{ tabRenderer: { content: { sectionListRenderer: { contents: result } } } }],
    } } });
  });

  const invalid = await request('music/charts?region=IND');
  assert.equal(invalid.status, 400);
  for (const [query, region, playlist] of [['?region=IN', 'IN', india], ['', 'ZZ', global]]) {
    const response = await request(`music/charts${query}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      region, playlists: [{ id: playlist, name: 'Weekly Videos', img, type: 'playlist' }],
    });
  }
  assert.deepEqual(requests, ['IN', 'ZZ']);
});

test('up-next validates the seed and returns only distinct recommendation identities', async t => {
  assert.equal((await request('up-next?id=invalid')).status, 400);
  const seed = 'abcdefghijk';
  const video = (id, title) => Object.assign(Object.create(YTNodes.PlaylistPanelVideo.prototype), {
    type: YTNodes.PlaylistPanelVideo.type, video_id: id, title, author: 'Singer',
  });
  t.mock.method(Innertube, 'create', async () => ({ music: { async getUpNext(id) {
    assert.equal(id, seed);
    return { contents: [video(seed, 'Seed'), video('12345678901', 'Similar'), video('12345678901', 'Duplicate')] };
  } } }));
  const response = await request(`up-next?id=${seed}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), [{ id: '12345678901', title: 'Similar', author: 'Singer' }]);
});

test('YouTube mode skips open discovery and serves YouTube song search on an Open Audio deployment', async (t) => {
  const result = await request('search-discovery?catalog=youtube', 'GET', { MUSIC_CATALOG: 'open' });
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { openCatalog: false, tracks: [] });

  const item = Object.assign(Object.create(YTNodes.MusicResponsiveListItem.prototype), {
    type: YTNodes.MusicResponsiveListItem.type,
    id: 'pIWaVJPl0-c',
    title: 'Faded',
    artists: [{ name: 'Alan Walker', channel_id: 'UC123' }],
    duration: { text: '3:32' },
  });
  t.mock.method(Innertube, 'create', async () => ({
    music: {
      async search(query, opts) {
        assert.equal(query, 'faded');
        assert.deepEqual(opts, { type: 'song' });
        return { songs: { contents: [item] } };
      },
    },
  }));
  const ytSearch = await request('search?q=faded&catalog=youtube&f=song', 'GET', { MUSIC_CATALOG: 'open' });
  assert.equal(ytSearch.status, 200);
  const songs = await ytSearch.json();
  assert.equal(songs.length, 1);
  assert.equal(songs[0].id, 'pIWaVJPl0-c');
  assert.equal(songs[0].author, 'Alan Walker - Topic');

  const retired = await request('saavn-recommendations?id=seed&title=Song&artist=Artist');
  assert.equal(retired.status, 404);
});

test('Open Audio queues only relevant, eligible tracks and tolerates a provider failure', async t => {
  const track = (id, fields = {}) => ({ id, title: `Track ${id}`, permalink: `/artist/${id}`, duration: 180,
    license: 'CC0', is_streamable: true, access: { stream: true }, user: { id: 'owner', name: 'Artist' }, ...fields });
  const seed = track('seed', { tags: 'lo-fi' });
  t.mock.method(globalThis, 'fetch', async input => {
    const { hostname, pathname } = new URL(input);
    if (hostname === 'api.openverse.org') return new Response(null, { status: 429 });
    assert.equal(hostname, 'api.audius.co');
    switch (pathname) {
      case '/v1/tracks/seed': return Response.json({ data: seed });
      case '/v1/tracks/seed/remixes': return Response.json({ data: { tracks: [track('mix'), track('gated', { access: { stream: false } })] } });
      case '/v1/tracks/seed/remixing': return Response.json({ data: [] });
      case '/v1/users/owner/tracks': return Response.json({ data: [seed, track('same'), track('mix')] });
      case '/v1/tracks/search': return Response.json({ data: [track('related', { tags: 'lo-fi', user: { id: 'other', name: 'Other Artist' } }),
        track('irrelevant', { tags: 'metal', user: { id: 'someone', name: 'Someone' } })] });
      default: throw new Error(`Unexpected provider path: ${pathname}`);
    }
  });
  const env = { MUSIC_CATALOG: 'open' };
  const response = await request('open-recommendations?id=audius:seed', 'GET', env);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const tracks = await response.json();
  assert.deepEqual(tracks.map(item => item.id), ['audius:mix', 'audius:same', 'audius:related']);
  assert.ok(tracks.every(item => !('url' in item) && !('adaptiveFormats' in item)));
  assert.deepEqual(await (await request('open-recommendations?id=freetouse:excluded', 'GET', env)).json(), []);
});

test('open search resolves the exact public MP3 with artwork, without Innertube', async t => {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    calls.push(url.pathname);
    assert.equal(url.origin, 'https://archive.org');
    if (url.pathname === '/advancedsearch.php') {
      assert.match(url.searchParams.get('q'), /title:"test"/);
      return Response.json({ response: { docs: [{ identifier: 'open-album', title: 'Test album' }] } });
    }
    assert.equal(url.pathname, '/metadata/open-album');
    return Response.json({
      metadata: { mediatype: 'audio', licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/', creator: 'Open Artist' },
      files: [
        { name: 'disc one/Track #1.mp3', title: 'Track One', length: '65.5' },
        { name: 'private.mp3', private: 'true' },
        { name: '../escape.mp3' },
        { name: 'notes.pdf' },
      ],
    });
  });
  const env = { MUSIC_CATALOG: 'archive' };
  const search = await request('search?q=test', 'GET', env);
  assert.equal(search.status, 200);
  const tracks = await search.json();
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].title, 'Track One');
  assert.equal(tracks[0].duration, '1:05');
  assert.equal(tracks[0].img, 'https://archive.org/services/img/open-album');
  const stream = await request(`stream?${new URLSearchParams({ id: tracks[0].id })}`, 'GET', env);
  assert.equal(stream.status, 200);
  assert.equal(stream.headers.get('Cache-Control'), 'no-store');
  const details = await stream.json();
  assert.equal(details.sourceUrl, 'https://archive.org/details/open-album');
  assert.equal(details.adaptiveFormats[0].url, 'https://archive.org/download/open-album/disc%20one/Track%20%231.mp3');
  const missing = await request('stream?id=archive:open-album:private.mp3', 'GET', env);
  assert.equal(missing.status, 404);
  const invalid = await request('stream?id=archive:evil.example:..%252Fescape.mp3', 'GET', env);
  assert.equal(invalid.status, 404);
  assert.equal(calls.length, 4);
});

test('stream rechecks Archive rights instead of trusting a track ID', async t => {
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    metadata: { mediatype: 'audio', licenseurl: 'https://unrelated.example/publicdomain/zero/1.0/' },
    files: [{ name: 'track.mp3' }],
  }));
  const response = await request('stream?id=archive:item:track.mp3');
  assert.equal(response.status, 404);
});

test('song search skips broad archives, survives an outage and preserves saved Commons playback', async t => {
  const audius = { id: 'aBc', title: 'Open Song', permalink: '/artist/open-song', license: 'Attribution CC BY',
    is_streamable: true, access: { stream: true } };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    calls.push(url.hostname);
    if (url.hostname === 'api.openverse.org') {
      assert.equal(url.searchParams.get('category'), 'music');
      return Response.json({ results: [] });
    }
    if (url.hostname === 'api.freetouse.com') return new Response(null, { status: 503 });
    if (url.hostname === 'commons.wikimedia.org') return Response.json({ query: { pages: [{
      pageid: 42, title: 'File:Piano.oga', imageinfo: [{ mime: 'application/ogg', url: 'https://upload.wikimedia.org/test.oga',
        extmetadata: { LicenseUrl: { value: 'https://creativecommons.org/licenses/by/4.0/' } } }],
    }] } });
    assert.equal(url.hostname, 'api.audius.co');
    return Response.json({ data: url.pathname.endsWith('/search')
      ? [audius, { ...audius, id: 'private', access: { stream: false } }] : audius });
  });
  const search = await request('search?q=piano', 'GET', { MUSIC_CATALOG: 'open' });
  assert.equal(search.headers.get('Cache-Control'), 'no-store');
  const results = await search.json();
  assert.deepEqual(results.map(track => track.id), ['audius:aBc']);
  assert.ok(!calls.includes('archive.org') && !calls.includes('commons.wikimedia.org'));
  assert.ok(results.every(track => !('url' in track)));
  const commons = await (await request('stream?id=commons:42')).json();
  assert.equal(commons.adaptiveFormats[0].type, 'audio/ogg');
  const audio = await (await request('stream?id=audius:aBc')).json();
  assert.equal(audio.adaptiveFormats[0].url, 'https://api.audius.co/v1/tracks/aBc/stream');
});

test('local validation, not found and CORS preflight keep their contracts', async () => {
  const invalid = await request('search');
  assert.equal(invalid.status, 400);
  assert.deepEqual(await invalid.json(), { error: 'Missing q parameter' });
  const missing = await request('nonexistent');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Not Found' });
  const preflight = await request('search', 'OPTIONS');
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'), '*');
});

test('provider errors that look like validation errors do not leak into responses or logs', async (t) => {
  t.mock.method(Innertube, 'create', async () => { throw new Error('Missing token: do-not-echo'); });
  const log = t.mock.method(console, 'error', () => {});
  const res = await request('album?id=test');
  assert.equal(res.status, 500);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(await res.json(), { error: 'Catalog operation failed' });
  assert.deepEqual(log.mock.calls.map(call => call.arguments), [[{ event: 'catalog_request_failed', route: 'album', status: 500 }]]);
});

function mockTimeouts(t) {
  const timers = [];
  t.mock.method(AbortSignal, 'timeout', delay => {
    const controller = new AbortController();
    timers.push({ delay, controller });
    return controller.signal;
  });
  return timers;
}

test('headers timeout aborts provider I/O and returns a safe 504', async (t) => {
  const timers = mockTimeouts(t);
  t.mock.method(console, 'error', () => {});
  t.mock.method(Innertube, 'create', async ({ fetch }) => ({ search: () => fetch('https://upstream.example.test') }));
  let started;
  const didStart = new Promise(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    started(signal);
  }));
  const pending = request('search?q=stall&f=playlist');
  const signal = await didStart;
  assert.deepEqual(timers.map(timer => timer.delay), [15_000, 5_000]);
  timers[1].controller.abort(new DOMException('private provider URL', 'TimeoutError'));
  assert.equal(signal.aborted, true);
  const res = await pending;
  assert.equal(res.status, 504);
  assert.deepEqual(await res.json(), { error: 'Catalog provider timed out' });
});

test('catalog deadline cancels a batch without launching queued lookups', async (t) => {
  const timers = mockTimeouts(t);
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'warn', () => {});
  t.mock.method(Innertube, 'create', async ({ fetch }) => ({ music: { getArtist: () => fetch('https://upstream.example.test') } }));
  const signals = [];
  let started;
  const didStart = new Promise(resolve => { started = resolve; });
  t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_, reject) => {
    signals.push(signal);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    if (signals.length === 3) started();
  }));
  const pending = request('gallery?id=a,b,c,d,e');
  await didStart;
  timers[0].controller.abort();
  const res = await pending;
  assert.equal(res.status, 504);
  assert.equal(signals.length, 3);
  assert.ok(signals.every(signal => signal.aborted));
});

test('a provider attempt includes consumption of its response body', async (t) => {
  const timers = mockTimeouts(t);
  t.mock.method(console, 'error', () => {});
  let reading;
  const didRead = new Promise(resolve => { reading = resolve; });
  t.mock.method(Innertube, 'create', async ({ fetch }) => ({ search: async () => (await fetch('https://upstream.example.test')).json() }));
  t.mock.method(globalThis, 'fetch', async (_url, { signal }) => new Response(new ReadableStream({
    start(controller) {
      signal.addEventListener('abort', () => controller.error(signal.reason), { once: true });
    },
    pull() { reading(); },
  }, { highWaterMark: 0 })));
  const pending = request('search?q=stall&f=playlist');
  await didRead;
  timers[1].controller.abort(new DOMException('private response metadata', 'TimeoutError'));
  const res = await pending;
  assert.equal(res.status, 504);
  assert.deepEqual(await res.json(), { error: 'Catalog provider timed out' });
});

for (const route of ['gallery', 'subfeed']) {
  test(`${route} serves partial results without caching after an individual timeout`, async (t) => {
    const timers = mockTimeouts(t);
    t.mock.method(console, 'warn', () => {});
    const video = {
      is: type => type === YTNodes.Video,
      as: () => ({ id: 'video', title: 'Video', author: { name: 'Author' }, view_count: '10 views', duration: { text: '3:00', seconds: 180 } }),
    };
    t.mock.method(Innertube, 'create', async ({ fetch }) => {
      const check = id => id === 'slow' ? fetch('https://upstream.example.test') : Promise.resolve();
      return {
        music: { getArtist: async id => { await check(id); return {}; } },
        getChannel: async id => ({ metadata: { title: 'Channel' }, getVideos: async () => {
          await check(id);
          return { videos: [video] };
        } }),
      };
    });
    let started;
    const didStart = new Promise(resolve => { started = resolve; });
    t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((_, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
      started();
    }));

    const pending = request(`${route}?id=ok,slow`);
    await didStart;
    timers[1].controller.abort(new DOMException('timed out', 'TimeoutError'));
    const partial = await pending;
    const healthy = await request(`${route}?id=ok`);
    assert.equal(partial.status, 200);
    assert.equal(partial.headers.get('Cache-Control'), 'no-store');
    assert.equal(healthy.headers.get('Cache-Control'), 's-maxage=86400, stale-while-revalidate=3600');
    const partialBody = await partial.json();
    assert.deepEqual(partialBody, await healthy.json());
    assert.equal(route === 'gallery' ? partialBody.userArtists[0].id : partialBody[0].authorId, 'ok');
  });
}

test('gallery preserves input order within its ID and concurrency caps', async (t) => {
  const ids = Array.from({ length: 20 }, (_, i) => `id${i}`);
  let active = 0;
  let peak = 0;
  t.mock.method(Innertube, 'create', async () => ({ music: { getArtist: async () => {
    peak = Math.max(peak, ++active);
    await Promise.resolve();
    active--;
    return {};
  } } }));
  const res = await request(`gallery?id=${ids.join(',')}`);
  assert.equal(res.status, 200);
  assert.equal(peak, 3);
  assert.deepEqual(await res.json(), {
    userArtists: ids.slice(0, 12).map(id => ({ id, name: '', img: '', type: 'artist' })),
    relatedArtists: [],
    relatedPlaylists: [],
  });
});

test('playlist continuation stops at its page budget and preserves payload and flags', async (t) => {
  let pages = 0;
  const title = { toString: () => 'Video' };
  const playlist = () => ({
    info: { title: 'Playlist', author: { name: 'Author' } },
    has_continuation: true,
    getContinuation: async () => { pages++; return playlist(); },
    items: [{
      is: type => type === YTNodes.PlaylistVideo,
      as: () => ({ id: `${pages}`, title, author: { name: 'Name', id: 'channel' }, duration: { text: '3:00' } }),
    }],
  });
  t.mock.method(Innertube, 'create', async () => ({ getPlaylist: async () => playlist() }));
  const first = await request('playlist?id=PL');
  assert.deepEqual(await first.json(), {
    id: 'PL', name: 'Playlist', author: 'Author', img: '', type: 'playlist', hasContinuation: true,
    items: [{ id: '0', title: 'Video', author: 'Name', authorId: 'channel', duration: '03:00', subtext: '', type: 'video' }],
  });
  assert.equal(pages, 0);
  const all = await request('playlist?id=PL&all=true');
  assert.equal(all.status, 200);
  const body = await all.json();
  assert.equal(pages, 12);
  assert.equal(body.hasContinuation, true);
  assert.deepEqual(body.items.map(item => item.id), Array.from({ length: 13 }, (_, i) => String(i)));
});

test('Openverse requests force format=json and recommendations check secondary tags and Openverse text search', async (t) => {
  const seedId = '1a799f3d-527d-47f8-b222-33d4c619f94c';
  const matchId = '60455d28-e4af-48a5-aadf-babccac345dc';
  const qMatchId = 'f102eb5d-b008-4a74-aa3d-1120fba29d08';
  const makeOv = (id, title, creator, tagNames) => ({
    id,
    title,
    creator,
    category: 'music',
    source: 'jamendo',
    url: `https://prod-1.storage.jamendo.com/?trackid=12345&format=mp32`,
    duration: 180000,
    license_url: 'https://creativecommons.org/licenses/by-sa/3.0/',
    foreign_landing_url: 'https://www.jamendo.com/track/12345',
    tags: tagNames.map(name => ({ name })),
  });
  const seed = makeOv(seedId, 'Jingle Jazz', 'Quantum Jazz', ['chase', 'instrumental']);
  const matchBySecondTag = makeOv(matchId, 'Instrumental Drift', 'Artist Two', ['instrumental']);
  const matchByQuery = makeOv(qMatchId, 'Chase Rhythm', 'Artist Three', ['chase']);

  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.hostname === 'api.audius.co') return Response.json({ data: [] });
    assert.equal(url.hostname, 'api.openverse.org');
    assert.equal(url.searchParams.get('format'), 'json');
    if (url.pathname === `/v1/audio/${seedId}/`) return Response.json(seed);
    if (url.searchParams.get('creator')) return Response.json({ results: [] });
    if (url.searchParams.get('tags') === 'chase') return Response.json({ results: [] });
    if (url.searchParams.get('q') === 'chase') return Response.json({ results: [matchByQuery] });
    if (url.searchParams.get('tags') === 'instrumental') return Response.json({ results: [matchBySecondTag] });
    throw new Error(`Unexpected Openverse query: ${url.search}`);
  });

  const env = { MUSIC_CATALOG: 'open' };
  const streamRes = await request(`stream?id=openverse:${seedId}`, 'GET', env);
  assert.equal(streamRes.status, 200);
  const recsRes = await request(`open-recommendations?id=openverse:${seedId}`, 'GET', env);
  assert.equal(recsRes.status, 200);
  const recs = await recsRes.json();
  assert.deepEqual(recs.map(item => item.id).sort(), [`openverse:${matchId}`, `openverse:${qMatchId}`].sort());
});

const pageRequest = (operation, params) => request(`music/${operation}?${new URLSearchParams(params)}`);
const anonymousSession = { context: { client: { visitorData: 'visitor%3D' } } };
const nextToken = continuation => [{ nextContinuationData: { continuation } }];
const sentinel = (type, token) => ({
  continuationItemRenderer: { continuationEndpoint: { continuationCommand: {
    request: `CONTINUATION_REQUEST_TYPE_${type}`, token,
  } } },
});
const musicRow = (kind, id) => {
  const title = { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: id }] } } };
  const subtitle = { musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: 'Singer' }] } } };
  const data = { flexColumns: [title, subtitle] };
  if (kind === 'song') {
    data.playlistItemData = { videoId: id };
    title.musicResponsiveListItemFlexColumnRenderer.text.runs[0].navigationEndpoint = {
      watchEndpoint: { videoId: id, watchEndpointMusicSupportedConfigs: {
        watchEndpointMusicConfig: { musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' },
      } },
    };
  } else data.navigationEndpoint = { browseEndpoint: { browseId: id, browseEndpointContextSupportedConfigs: {
    browseEndpointContextMusicConfig: { pageType: `MUSIC_PAGE_TYPE_${kind.toUpperCase()}` },
  } } };
  return { musicResponsiveListItemRenderer: data };
};

for (const filter of ['song', 'artist', 'album']) {
  test(`paged ${filter} search uses a fixed endpoint and rejects mismatched cursors before setup`, async t => {
    const calls = [];
    const setup = t.mock.method(Innertube, 'create', async options => ({
      session: anonymousSession,
      music: { async search(q, opts) {
        calls.push(q);
        assert.deepEqual(opts, { type: filter });
        assert.equal(options.location, 'IN');
        const shelf = Parser.parseItem({ musicShelfRenderer: {
          title: { simpleText: 'Localized shelf' }, contents: [musicRow(filter, 'initial')],
          continuations: nextToken('search-next%3D'),
        } }, YTNodes.MusicShelf);
        return { contents: [shelf], has_continuation: true };
      } },
      actions: { async execute(endpoint, args) {
        calls.push(endpoint);
        assert.equal(options.visitor_data, 'visitor%3D');
        assert.deepEqual(args, { client: 'YTMUSIC', continuation: 'search-next%3D' });
        return { success: true, data: { continuationContents: { musicShelfContinuation: {
          contents: [musicRow(filter, 'next-item')],
        } } } };
      } },
    }));
    const params = { q: 'Search', f: filter, hl: 'hi', gl: 'IN' };
    const response = await pageRequest('search', params);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    const first = await response.json();
    assert.equal(first.items[0].id, 'initial');
    assert.equal(first.completeness, 'partial');
    assert.equal(first.total, null);
    const cursor = first.nextCursor;
    assert.ok(cursor);
    const decoded = JSON.parse(Buffer.from(cursor, 'base64url').toString());
    const encodeCursor = data => Buffer.from(JSON.stringify(data)).toString('base64url');
    for (const invalid of [
      { ...decoded, expires: 1 },
      { ...decoded, token: 'https://example.test/youtubei/v1/browse' },
      { ...decoded, page: 100 },
      { ...decoded, v: 2 },
    ]) {
      assert.equal((await pageRequest('search', { ...params, cursor: encodeCursor(invalid) })).status, 400);
    }
    for (const mismatch of [{ q: 'different' }, { f: 'playlist' }, { hl: 'en' }, { gl: 'US' }, { cursor: '' },
      { cursor: 'x'.repeat(8193) }]) {
      assert.equal((await pageRequest('search', { ...params, cursor, ...mismatch })).status, 400);
    }
    assert.equal((await pageRequest('playlist', { id: 'PLfoo', cursor })).status, 400);
    assert.equal(setup.mock.callCount(), 1);
    const next = await (await pageRequest('search', { ...params, cursor })).json();
    assert.deepEqual(next.items.map(item => item.id), ['next-item']);
    assert.equal(next.pageCount, 1);
    assert.equal(next.nextCursor, null);
    assert.equal(next.completeness, 'complete');
    assert.deepEqual(calls, ['Search', '/search']);
  });
}

test('paged playlist search unwraps YouTube Music browse IDs and stops an upstream cursor cycle', async t => {
  const shelf = Parser.parseItem({ musicShelfRenderer: {
    title: { simpleText: 'Playlists' }, contents: [musicRow('playlist', 'VLPLinitial'), musicRow('artist', 'UCartist')],
    continuations: nextToken('first'),
  } }, YTNodes.MusicShelf);
  const commands = token => [{ appendContinuationItemsAction: {
    continuationItems: [musicRow('playlist', 'VLPLnext'), sentinel('SEARCH', token)],
  } }];
  t.mock.method(Innertube, 'create', async () => ({
    session: anonymousSession,
    music: { async search(q, options) {
      assert.equal(q, 'mix');
      assert.deepEqual(options, { type: 'playlist' });
      return { contents: [shelf], has_continuation: true };
    } },
    actions: { async execute(endpoint, { continuation, client }) {
      assert.equal(endpoint, '/search');
      assert.equal(client, 'YTMUSIC');
      return { success: true, data: { onResponseReceivedCommands: commands(continuation === 'first' ? 'second' : 'first') } };
    } },
  }));
  const params = { q: 'mix', f: 'playlist' };
  const page = await (await pageRequest('search', params)).json();
  assert.deepEqual(page.items.map(item => item.id), ['PLinitial']);
  assert.equal(page.total, null);
  const second = await (await pageRequest('search', { ...params, cursor: page.nextCursor })).json();
  assert.deepEqual(second.items.map(item => item.id), ['PLnext']);
  assert.equal(second.completeness, 'partial');
  const third = await (await pageRequest('search', { ...params, cursor: second.nextCursor })).json();
  assert.equal(third.nextCursor, null);
  assert.equal(third.completeness, 'unknown');
});

test('playlist paging preserves duplicate occurrences and continues across an unavailable page', async t => {
  const responseFor = contents => ({ contents: { sectionListRenderer: {
    contents: [
      { musicResponsiveHeaderRenderer: {
        title: { runs: [{ text: 'தமிழ் playlist' }] },
        secondSubtitle: { runs: [{ text: '12 tracks' }] },
      } },
      { musicPlaylistShelfRenderer: { contents } },
    ],
  } } });
  const calls = [];
  t.mock.method(Innertube, 'create', async () => ({
    session: anonymousSession,
    music: { async getPlaylist(id) {
      calls.push(id);
      return new YTMusic.Playlist({ data: responseFor([
        musicRow('song', 'duplicate'), musicRow('song', 'duplicate'), sentinel('BROWSE', 'p1'),
      ]) }, {});
    } },
    actions: { async execute(endpoint, { client, continuation }) {
      assert.equal(endpoint, '/browse');
      assert.equal(client, 'YTMUSIC');
      calls.push(continuation);
      return { success: true, data: { onResponseReceivedActions: [{ appendContinuationItemsAction: {
        continuationItems: continuation === 'p1' ? [musicRow('unknown', 'private'), sentinel('BROWSE', 'p2')] : [musicRow('song', 'last')],
      } }] } };
    } },
  }));
  const params = { id: 'PLexample' };
  const first = await (await pageRequest('playlist', params)).json();
  assert.deepEqual(first.items.map(item => item.id), ['duplicate', 'duplicate']);
  assert.deepEqual(first.total, { value: 12, accuracy: 'estimated', scope: 'provider' });
  assert.equal(first.playlist.name, 'தமிழ் playlist');
  assert.equal((await pageRequest('playlist', { id: 'PLdifferent', cursor: first.nextCursor })).status, 400);
  const decoded = JSON.parse(Buffer.from(first.nextCursor, 'base64url').toString());
  for (const playlist of [undefined, { ...decoded.playlist, img: 'javascript:alert(1)' }, { ...decoded.playlist, name: 'x'.repeat(251) }]) {
    const cursor = Buffer.from(JSON.stringify({ ...decoded, playlist })).toString('base64url');
    assert.equal((await pageRequest('playlist', { ...params, cursor })).status, 400);
  }
  const second = await (await pageRequest('playlist', { ...params, cursor: first.nextCursor })).json();
  assert.equal(second.pageCount, 0);
  assert.equal(second.completeness, 'partial');
  assert.deepEqual(second.playlist, first.playlist);
  const last = await (await pageRequest('playlist', { ...params, cursor: second.nextCursor })).json();
  assert.deepEqual(last.items.map(item => item.id), ['last']);
  assert.deepEqual(last.playlist, first.playlist);
  assert.deepEqual(last.total, first.total);
  assert.equal(last.completeness, 'complete');
  assert.deepEqual(calls, ['PLexample', 'p1', 'p2']);
});

test('artist-song paging uses the all-songs browse and resumes without reloading the artist', async t => {
  const calls = [];
  const body = shelf => ({ contents: { sectionListRenderer: { contents: [shelf] } } });
  const songs = new YTMusic.Artist({ data: body({ musicShelfRenderer: {
    title: { simpleText: 'लोकप्रिय गाने' }, contents: [musicRow('song', 'featured')],
    bottomEndpoint: { browseEndpoint: { browseId: 'VLartistSongs', params: 'provider-params' } },
  } }) }, {});
  t.mock.method(Innertube, 'create', async () => ({
    session: anonymousSession,
    music: { async getArtist(id) { calls.push(id); return songs; } },
    actions: { async execute(endpoint, args) {
      assert.equal(endpoint, '/browse');
      assert.equal(args.client, 'YTMUSIC');
      if (args.parse) {
        calls.push(args.browseId);
        assert.equal(args.params, 'provider-params');
        return Parser.parseResponse(body({ musicPlaylistShelfRenderer: {
          contents: [musicRow('song', 'initial')], continuations: nextToken('artist-next'),
        } }));
      }
      calls.push(args.continuation);
      return { success: true, data: { continuationContents: { musicPlaylistShelfContinuation: {
        contents: [musicRow('song', 'last')],
      } } } };
    } },
  }));
  const params = { id: 'UCartist', hl: 'hi' };
  const first = await (await pageRequest('artist-songs', params)).json();
  assert.deepEqual(first.items.map(item => item.id), ['initial']);
  assert.equal(first.total, null);
  const next = await (await pageRequest('artist-songs', { ...params, cursor: first.nextCursor })).json();
  assert.deepEqual(next.items.map(item => item.id), ['last']);
  assert.equal(next.completeness, 'complete');
  assert.deepEqual(calls, ['UCartist', 'VLartistSongs', 'artist-next']);
});

test('single YouTube song metadata retains identity without exposing formats or assuming performer credits', async t => {
  assert.equal((await request('music/song?id=bad')).status, 400);
  const id = 'abcdefghijk';
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    assert.equal(url.origin + url.pathname, 'https://www.youtube.com/oembed');
    assert.equal(url.searchParams.get('url'), `https://www.youtube.com/watch?v=${id}`);
    return Response.json({ title: 'Song', author_name: 'Uploader', thumbnail_url: 'https://img.test/cover.jpg', type: 'video' });
  });
  const response = await request(`music/song?id=${id}`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { id, title: 'Song', author: 'Uploader', authorId: '', authorRole: 'uploader',
    durationSec: null, img: 'https://img.test/cover.jpg', sourceUrl: `https://www.youtube.com/watch?v=${id}`, type: 'song' });
  t.mock.method(globalThis, 'fetch', async () => new Response(null, { status: 404 }));
  assert.equal((await request(`music/song?id=${id}`)).status, 404);
});

test('opt-in song search preserves every linked artist without legacy synthetic suffixes', async t => {
  const raw = musicRow('song', 'abcdefghijk');
  const endpoint = id => ({ browseEndpoint: { browseId: id, browseEndpointContextSupportedConfigs: {
    browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_ARTIST' },
  } } });
  raw.musicResponsiveListItemRenderer.flexColumns[1].musicResponsiveListItemFlexColumnRenderer.text.runs = [
    { text: 'Sachin-Jigar', navigationEndpoint: endpoint('UCfirst') }, { text: ' & ' },
    { text: 'Arijit Singh', navigationEndpoint: endpoint('UCsecond') },
  ];
  const shelf = Parser.parseItem({ musicShelfRenderer: { title: { simpleText: 'Songs' }, contents: [raw] } }, YTNodes.MusicShelf);
  t.mock.method(Innertube, 'create', async () => ({ session: anonymousSession, music: { search: async () => ({ contents: [shelf], has_continuation: false }) } }));
  const response = await pageRequest('search', { q: 'test', f: 'song' });
  assert.equal(response.status, 200);
  const item = (await response.json()).items[0];
  assert.equal(item.author, 'Sachin-Jigar');
  assert.deepEqual(item.artists, [{ id: 'UCfirst', name: 'Sachin-Jigar', role: null }, { id: 'UCsecond', name: 'Arijit Singh', role: null }]);
});

test('Open Audio recommendations accept long archive references without upstream requests', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => { throw new Error('Unexpected outbound fetch'); });
  const id = `archive:${'item-'.repeat(20)}:${'track%20'.repeat(65)}.mp3`;
  const response = await request(`open-recommendations?${new URLSearchParams({ id })}`, 'GET', { MUSIC_CATALOG: 'open' });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), []);
  assert.equal(fetch.mock.callCount(), 0);
});

test('channel uses MWEB browse, handles missing videos tab, maps GridVideo/RichItem/Video, and returns 404 on missing channel', async t => {
  const channelId = 'UC-9-kyTW8ZkZNDHQJ6FgpwQ';
  const avatarUrl = 'https://yt3.googleusercontent.com/avatar=s176';
  const requests = [];
  t.mock.method(Innertube, 'create', createInnertube);
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.pathname === '/youtubei/v1/config') return Response.json({});
    assert.equal(url.pathname, '/youtubei/v1/browse');
    const body = await new Request(input, init).json();
    requests.push({ browseId: body.browseId, clientName: body.context?.client?.clientName });
    if (body.browseId === 'UCmissingChannel000000000') {
      return Response.json({
        alerts: [{ alertRenderer: { type: 'ERROR', text: { simpleText: 'This channel does not exist.' } } }],
      });
    }
    return Response.json({
      metadata: {
        channelMetadataRenderer: {
          title: 'Music',
          avatar: { thumbnails: [{ url: avatarUrl, width: 176, height: 176 }] },
        },
      },
      contents: {
        singleColumnBrowseResultsRenderer: {
          tabs: [{
            tabRenderer: {
              title: 'Home',
              selected: true,
              endpoint: { browseEndpoint: { browseId: channelId }, commandMetadata: { webCommandMetadata: { url: `/channel/${channelId}/featured` } } },
              content: {
                sectionListRenderer: {
                  contents: [{
                    richGridRenderer: {
                      contents: [
                        {
                          richItemRenderer: {
                            content: {
                              videoRenderer: {
                                videoId: 'vidRich00001',
                                title: { runs: [{ text: 'Rich Video' }] },
                                lengthText: { simpleText: '3:15' },
                                shortViewCountText: { simpleText: '1.2M views' },
                                publishedTimeText: { simpleText: '1 day ago' },
                              },
                            },
                          },
                        },
                        {
                          richItemRenderer: {
                            content: {
                              gridVideoRenderer: {
                                videoId: 'vidGrid00002',
                                title: { simpleText: 'Grid Video' },
                                thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/vidGrid00002/hqdefault.jpg', width: 480, height: 360 }] },
                                thumbnailOverlays: [{ thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '4:05' } } }],
                                shortViewCountText: { simpleText: '50K views' },
                                publishedTimeText: { simpleText: '2 weeks ago' },
                              },
                            },
                          },
                        },
                      ],
                    },
                  }],
                },
              },
            },
          }],
        },
      },
    });
  });

  const res = await request(`channel?id=${channelId}`);
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), {
    id: channelId,
    name: 'Music',
    img: avatarUrl,
    type: 'channel',
    items: [
      { id: 'vidRich00001', title: 'Rich Video', author: 'Music', authorId: channelId, duration: '03:15', subtext: '1.2M views • 1 day ago', type: 'video' },
      { id: 'vidGrid00002', title: 'Grid Video', author: 'Music', authorId: channelId, duration: '04:05', subtext: '50K views • 2 weeks ago', type: 'video' },
    ],
  });
  assert.deepEqual(requests, [{ browseId: channelId, clientName: 'MWEB' }]);

  const missing = await request('channel?id=UCmissingChannel000000000');
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: 'Track unavailable' });
});

test('channel fallback checks has_videos before calling getVideos and falls back to initial videos', async t => {
  const video = Parser.parseItem({
    videoRenderer: {
      videoId: 'fallbackVid1',
      title: { runs: [{ text: 'Initial Tab Video' }] },
      lengthText: { simpleText: '2:30' },
      shortViewCountText: { simpleText: '900 views' },
    },
  }, YTNodes.Video);
  let getVideosCalled = false;
  t.mock.method(Innertube, 'create', async () => ({
    getChannel: async () => ({
      metadata: { title: 'Topic Channel', avatar: [] },
      has_videos: false,
      videos: [video],
      getVideos: async () => { getVideosCalled = true; throw new Error('Should not call getVideos'); },
    }),
  }));

  const res = await request('channel?id=UC-9-kyTW8ZkZNDHQJ6FgpwQ');
  assert.equal(res.status, 200);
  assert.equal(getVideosCalled, false);
  const body = await res.json();
  assert.equal(body.name, 'Topic Channel');
  assert.deepEqual(body.items.map(item => item.id), ['fallbackVid1']);
});

test('playlist uses YTMUSIC and falls back to MWEB browse or returns 404 when absent', async t => {
  const firstPage = new YTMusic.Playlist({
    data: {
      contents: {
        sectionListRenderer: {
          contents: [
            {
              musicResponsiveHeaderRenderer: {
                title: { runs: [{ text: 'Music Playlist' }] },
                straplineTextOne: { runs: [{ text: 'Curator' }] },
                thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: 'https://i.ytimg.com/vi/abc/hqdefault.jpg', width: 480 }] } } },
              },
            },
            {
              musicPlaylistShelfRenderer: {
                contents: [musicRow('song', 'ytmTrack0001')],
              },
            },
          ],
        },
      },
    },
  }, {});

  let mode = 'ytmusic';
  const browseClients = [];
  t.mock.method(Innertube, 'create', async () => ({
    music: {
      async getPlaylist() {
        if (mode === 'ytmusic') return firstPage;
        throw new Error('Request to https://www.youtube.com/youtubei/v1/browse failed with status code 400');
      },
    },
    actions: {
      async execute(_endpoint, args) {
        browseClients.push(args.client);
        if (mode === 'missing') {
          return Parser.parseResponse({
            alerts: [{ alertRenderer: { type: 'ERROR', text: { simpleText: 'The playlist does not exist.' } } }],
          });
        }
        return Parser.parseResponse({
          header: {
            playlistHeaderRenderer: {
              playlistId: 'PLmweb1',
              title: { simpleText: 'MWEB Playlist' },
              ownerText: { runs: [{ text: 'MWEB Author' }] },
              numVideosText: { runs: [{ text: '1 video' }] },
              viewCountText: { simpleText: '10 views' },
              descriptionText: { simpleText: '' },
              stats: [],
              briefStats: [],
              shareData: { canShare: true },
              editableDetails: { canDelete: false },
              isEditable: false,
              privacy: 'PUBLIC',
            },
          },
          contents: {
            singleColumnBrowseResultsRenderer: {
              tabs: [{
                tabRenderer: {
                  selected: true,
                  content: {
                    sectionListRenderer: {
                      contents: [{
                        itemSectionRenderer: {
                          contents: [{
                            playlistVideoListRenderer: {
                              contents: [{
                                playlistVideoRenderer: {
                                  videoId: 'mwebVid00001',
                                  title: { runs: [{ text: 'MWEB Video' }], accessibility: { accessibilityData: { label: 'MWEB Video' } } },
                                  shortBylineText: { runs: [{ text: 'Uploader', navigationEndpoint: { browseEndpoint: { browseId: 'UCup' } } }] },
                                  lengthText: { simpleText: '3:40' },
                                  lengthSeconds: '220',
                                  thumbnail: { thumbnails: [] },
                                  isPlayable: true,
                                },
                              }],
                            },
                          }],
                        },
                      }],
                    },
                  },
                },
              }],
            },
          },
        });
      },
    },
  }));

  const ytmRes = await request('playlist?id=PLytm1');
  assert.equal(ytmRes.status, 200);
  const ytmBody = await ytmRes.json();
  assert.equal(ytmBody.name, 'Music Playlist');
  assert.equal(ytmBody.author, 'Curator');
  assert.equal(ytmBody.items[0].id, 'ytmTrack0001');

  mode = 'mweb';
  const mwebRes = await request('playlist?id=PLmweb1');
  assert.equal(mwebRes.status, 200);
  const mwebBody = await mwebRes.json();
  assert.equal(mwebBody.name, 'MWEB Playlist');
  assert.equal(mwebBody.author, 'MWEB Author');
  assert.deepEqual(mwebBody.items.map(item => item.id), ['mwebVid00001']);
  assert.deepEqual(browseClients, ['MWEB']);

  mode = 'missing';
  const notFoundRes = await request('playlist?id=PLmissing');
  assert.equal(notFoundRes.status, 404);
  assert.deepEqual(await notFoundRes.json(), { error: 'Track unavailable' });
});

test('open search sends identifying Openverse headers and falls back to Archive for Bach when Openverse fails', async t => {
  const seenOpenverseHeaders = [];
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'api.audius.co') return Response.json({ data: [] });
    if (url.hostname === 'api.freetouse.com') return Response.json({ data: [] });
    if (url.hostname === 'api.openverse.org') {
      seenOpenverseHeaders.push(new Headers(init?.headers));
      return new Response(null, { status: 429 });
    }
    assert.equal(url.hostname, 'archive.org');
    if (url.pathname === '/advancedsearch.php') {
      return Response.json({ response: { docs: [{ identifier: 'bach-netlabel-01', title: 'Bach Prelude' }] } });
    }
    assert.equal(url.pathname, '/metadata/bach-netlabel-01');
    return Response.json({
      metadata: { mediatype: 'audio', licenseurl: 'https://creativecommons.org/publicdomain/mark/1.0/', creator: 'J. S. Bach' },
      files: [{ name: 'prelude.mp3', title: 'Prelude in C', length: '125' }],
    });
  });

  const res = await request('search?q=Bach', 'GET', {
    MUSIC_CATALOG: 'open',
    OPENVERSE_ACCESS_TOKEN: 'ov-secret-token',
  });
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('Cache-Control'), 'no-store');
  const tracks = await res.json();
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].id, 'archive:bach-netlabel-01:prelude.mp3');
  assert.equal(tracks[0].title, 'Prelude in C');
  assert.equal(seenOpenverseHeaders.length, 1);
  assert.match(seenOpenverseHeaders[0].get('User-Agent') || '', /^M14U\//);
  assert.equal(seenOpenverseHeaders[0].get('Accept'), 'application/json');
  assert.equal(seenOpenverseHeaders[0].get('Authorization'), 'Bearer ov-secret-token');
});

test('search-discovery in open mode resolves a rich CC pool and tolerates Openverse outage', async t => {
  let openverseFails = false;
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (url.hostname === 'api.audius.co') {
      const id = url.pathname.split('/').pop();
      return Response.json({
        data: {
          id,
          title: `Audius ${id}`,
          permalink: `/artist/${id}`,
          duration: 160,
          license: 'Attribution CC BY',
          is_streamable: true,
          access: { stream: true },
          user: { id: 'u1', name: 'Audius Artist' },
        },
      });
    }
    if (url.hostname === 'api.freetouse.com') {
      const id = url.pathname.split('/').pop();
      return Response.json({
        data: {
          id,
          title: `FreeToUse ${id}`,
          status: 1,
          is_premium: false,
          duration: 130,
          artists: [[1, { name: 'FTU Artist' }]],
          files: { mp3: `https://eu.data.freetouse.com/music/tracks/${id}.mp3` },
        },
      });
    }
    if (url.hostname === 'archive.org') {
      return Response.json({
        metadata: { mediatype: 'audio', licenseurl: 'https://creativecommons.org/publicdomain/zero/1.0/', creator: 'Archive Artist' },
        files: [
          { name: '01_Divide.mp3', title: 'Divide', length: '180' },
          { name: '01 - Спутник - волк.MP3', title: 'Volk', length: '210' },
        ],
      });
    }
    assert.equal(url.hostname, 'api.openverse.org');
    if (openverseFails) return new Response(null, { status: 429 });
    const id = url.pathname.split('/').filter(Boolean).pop();
    return Response.json({
      id,
      title: `Openverse ${id}`,
      creator: 'OV Artist',
      category: 'music',
      source: 'jamendo',
      url: 'https://prod-1.storage.jamendo.com/?trackid=355482&format=mp32',
      duration: 185000,
      license_url: 'https://creativecommons.org/licenses/by-sa/3.0/',
      foreign_landing_url: 'https://www.jamendo.com/track/355482',
    });
  });

  const healthy = await request('search-discovery', 'GET', { MUSIC_CATALOG: 'open' });
  assert.equal(healthy.status, 200);
  const healthyBody = await healthy.json();
  assert.equal(healthyBody.openCatalog, true);
  assert.ok(healthyBody.tracks.length >= 8);
  assert.ok(healthyBody.tracks.every(track => !('adaptiveFormats' in track) && !('url' in track)));

  openverseFails = true;
  const degraded = await request('search-discovery', 'GET', { MUSIC_CATALOG: 'open' });
  assert.equal(degraded.status, 200);
  assert.equal(degraded.headers.get('Cache-Control'), 'no-store');
  const degradedBody = await degraded.json();
  assert.equal(degradedBody.openCatalog, true);
  assert.ok(degradedBody.tracks.length >= 8);
  assert.ok(degradedBody.tracks.every(track => !track.id.startsWith('openverse:')));
});

test('channel rejects malformed IDs and maps INVALID_ARGUMENT browse errors to HTTP 400', async t => {
  const malformed = await request('channel?id=INVALID_CHANNEL_ID_XYZ');
  assert.equal(malformed.status, 400);
  assert.deepEqual(await malformed.json(), { error: 'Invalid channel ID' });

  t.mock.method(Innertube, 'create', async () => ({
    actions: {
      async execute() {
        throw new Error('Request contains an invalid argument.');
      },
    },
  }));
  const badArg = await request('channel?id=UCbadformat');
  assert.equal(badArg.status, 400);
  assert.deepEqual(await badArg.json(), { error: 'Invalid channel ID' });
});
