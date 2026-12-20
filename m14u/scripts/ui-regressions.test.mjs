import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Capacitor } from '@capacitor/core';
import { createServer } from 'vite';
import { fileURLToPath } from 'node:url';

let playbackAudio;
class FakeAudio extends EventTarget {
    constructor() {
        super();
        playbackAudio ??= this;
    }
    src = '';
    currentTime = 0;
    paused = true;
    played = { length: 0 };
    getAttribute() { return this.src || null; }
    removeAttribute() { this.src = ''; }
    load() { this.played = { length: 0 }; }
    pause() { this.paused = true; }
    async play() { this.paused = false; }
}

globalThis.Audio = FakeAudio;
globalThis.document = { activeElement: null };
globalThis.localStorage = { getItem: () => null, setItem: () => {} };

test('music language ranking is bounded, stable, and preserves exact and non-song results', async () => {
    const { rankSongsByLanguage } = await import('../web/src/lib/utils/musicLanguage.ts');
    const results = [
        { title: 'Another track', type: 'song' },
        { title: 'Exact match', type: 'song', language: 'english' },
        { title: 'Album', type: 'album', language: 'Tamil' },
        { title: 'Preferred', type: 'song', language: 'ta-IN' },
        { title: 'Lower relevance', type: 'song', language: 'Tamil' },
    ];
    assert.deepEqual(rankSongsByLanguage(results, 'tamil', 'exact match'), [results[3], results[1], results[2], results[0], results[4]]);
    assert.equal(rankSongsByLanguage(results, ''), results);
});

test('multi-language ranking applies equal bounded ranking with no cap and preserves relative order', async () => {
    const { rankSongsByLanguage, normalizeMusicLanguages } = await import('../web/src/lib/utils/musicLanguage.ts');
    assert.deepEqual(normalizeMusicLanguages(['ta-IN', 'Korean', 'ta', 'unknown', 'hi']), ['tamil', 'korean', 'hindi']);
    assert.deepEqual(normalizeMusicLanguages('tamil, telugu, korean'), ['tamil', 'telugu', 'korean']);
    assert.deepEqual(normalizeMusicLanguages(''), []);

    const items = [
        { title: 'Item 0', type: 'song', language: 'french' },
        { title: 'Exact match', type: 'song', language: 'german' },
        { title: 'Item 2 (Korean)', type: 'song', language: 'ko' },
        { title: 'Item 3 (Tamil)', type: 'song', language: 'tamil' },
        { title: 'Item 4 (Album)', type: 'album', language: 'tamil' },
        { title: 'Item 5 (Hindi)', type: 'song', language: 'hindi' },
        { title: 'Item 6 (Telugu)', type: 'song', language: 'telugu' },
        { title: 'Item 7', type: 'song', language: 'spanish' },
    ];
    const ranked = rankSongsByLanguage(items, ['tamil', 'korean'], 'exact match');
    assert.deepEqual(ranked, [
        items[2], // Korean boosted to slot 0
        items[1], // Exact match untouched at index 1
        items[3], // Tamil boosted to slot 2
        items[0], // French moved to slot 3
        items[4], // Album untouched at index 4
        items[5],
        items[6],
        items[7],
    ]);

    // Bounded ranking with no cap across many languages
    const rankedMany = rankSongsByLanguage(items, ['french', 'korean', 'tamil', 'hindi', 'telugu', 'spanish'], 'exact match');
    assert.equal(rankedMany.length, items.length);
    assert.deepEqual(rankSongsByLanguage(items, []), items);
});
const server = await createServer({
    configFile: false,
    define: {
        'import.meta.env.VITE_JIOSAAVN_API_URL': JSON.stringify('https://saavn.example.test'),
        'import.meta.env.VITE_YOUTUBE_JS_RESOLVER': JSON.stringify('false'),
        'import.meta.env.VITE_RESOLVER_MANIFEST_URL': JSON.stringify(''),
        'import.meta.env.VITE_RESOLVER_PUBLIC_KEY': JSON.stringify(''),
    },
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
    plugins: [{
        name: 'stub-stream-provider',
        enforce: 'pre',
        transform: (code, id) => (id.endsWith('/src/stores/playerStore.ts') || id.endsWith('/src/lib/modules/resolveTrack.ts'))
            ? code.replace("'@/lib/modules/getStreamData'", "'virtual:stub-stream'") : undefined,
        resolveId: id => id === 'virtual:stub-stream' ? '\0stub-stream' : undefined,
        load: id => id === '\0stub-stream'
            ? 'export default (...args) => globalThis.resolveTestStream(...args); export function prefetchNextSong() {}'
            : undefined,
    }],
});
after(() => server.close());
const { getSuggestionsWithResults, searchWithResults, useSearchStore } = await server.ssrLoadModule('/web/src/lib/stores/search.ts');
const { getAndroidRecommendations, getOpenAudioFeatured, FALLBACK_OPEN_TRACKS } = await server.ssrLoadModule('/web/src/services/homeDiscovery.ts');
const { useListeningPreferences } = await server.ssrLoadModule('/web/src/stores/listeningPreferences.ts');
const { matchesCatalog, useCatalogStore } = await server.ssrLoadModule('/web/src/stores/catalogStore.ts');
const { usePlayerStore } = await server.ssrLoadModule('/web/src/stores/playerStore.ts');
const { initializePlayback } = await server.ssrLoadModule('/web/src/playbackRuntime.ts');
const { initializeSaavnFallback } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallbackRuntime.ts');
const { isNative: hasNativeRuntime } = await server.ssrLoadModule('/web/src/lib/utils/platform.ts');
initializeSaavnFallback(hasNativeRuntime);
await initializePlayback();
const { registerConsoleAPI } = await server.ssrLoadModule('/web/src/lib/testing/console-api.ts');
const { trackArtworkUrls } = await server.ssrLoadModule('/web/src/utils/trackArtwork.ts');
const { toTrackItem, trackDurationSeconds } = await server.ssrLoadModule('/web/src/utils/trackMetadata.ts');

test('LRCLIB rejects version mismatches from exact lookup and search', async (t) => {
    const { getLyrics } = await server.ssrLoadModule('/web/src/services/lyrics.ts');
    const studio = {
        trackName: 'Blue Skies', artistName: 'The Echoes', albumName: 'Daybreak', duration: 180,
        instrumental: false, syncedLyrics: null, plainLyrics: 'Studio lyrics',
    };
    const cover = { ...studio, albumName: 'Acoustic Covers', instrumental: true };
    const wrongVersions = [
        { ...studio, trackName: 'Blue Skies (From "Remix Sessions")' },
        ...['Karaoke', 'Lo-Fi', 'Live', 'Slowed & Reverb', 'Mashup'].map(albumName => ({ ...studio, albumName })),
    ].map(row => ({ ...row, syncedLyrics: '[00:10.00] Wrong version' }));
    const requests = [];
    t.mock.method(globalThis, 'fetch', async input => {
        const path = new URL(input).pathname;
        requests.push(path);
        return Response.json(path === '/api/get' ? cover : [...wrongVersions, studio]);
    });

    const lyrics = await getLyrics(studio.trackName, studio.artistName, studio.albumName, studio.duration);

    assert.deepEqual(requests, ['/api/get', '/api/search']);
    assert.deepEqual(lyrics, { synced: null, unsynced: 'Studio lyrics', instrumental: false, source: 'lrclib' });
});

test('LRCLIB accepts matching qualifiers during exact lookup and search', async (t) => {
    const { getLyrics } = await server.ssrLoadModule('/web/src/services/lyrics.ts');
    const remix = {
        trackName: 'Blue Skies - Acoustic Remix', artistName: 'The Echoes', albumName: 'Daybreak Remixes',
        duration: 180, instrumental: false, syncedLyrics: '[00:10.00] Remix lyrics', plainLyrics: null,
    };
    const requests = [];
    let exact = remix;
    t.mock.method(globalThis, 'fetch', async input => {
        const path = new URL(input).pathname;
        requests.push(path);
        return Response.json(path === '/api/get' ? exact : [remix]);
    });
    const lookup = () => getLyrics('Blue Skies (Acoustic Remix)', remix.artistName, remix.albumName, remix.duration);

    assert.deepEqual((await lookup()).synced, [{ time: 10, text: 'Remix lyrics' }]);
    assert.deepEqual(requests, ['/api/get']);

    exact = { ...remix, albumName: 'Daybreak Remixes (Live)' };
    assert.deepEqual((await lookup()).synced, [{ time: 10, text: 'Remix lyrics' }]);
    assert.deepEqual(requests, ['/api/get', '/api/get', '/api/search']);
});

test('LRCLIB falls back to primary artist on multi-credit artist strings', async (t) => {
    const { getLyrics } = await server.ssrLoadModule('/web/src/services/lyrics.ts');
    const row = {
        trackName: 'Munbe Vaa', artistName: 'A.R. Rahman', albumName: 'Sillunu Oru Kaadhal',
        duration: 240, instrumental: false, syncedLyrics: '[00:05.00] Munbe vaa', plainLyrics: null,
    };
    const requests = [];
    let failPrimaryGet = false;
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input);
        requests.push({ pathname: url.pathname, artist: url.searchParams.get('artist_name'), q: url.searchParams.get('q') });
        if (url.pathname === '/api/get') {
            if (!failPrimaryGet && url.searchParams.get('artist_name') === 'A.R. Rahman') return Response.json(row);
            return new Response(null, { status: 404 });
        }
        if (url.pathname === '/api/search') {
            return Response.json(url.searchParams.get('q') === 'Munbe Vaa A.R. Rahman' ? [row] : []);
        }
        throw new Error(`Unexpected fetch: ${url.href}`);
    });

    const exact = await getLyrics('Munbe Vaa', 'A.R. Rahman, Shreya Ghoshal', 'Sillunu Oru Kaadhal', 240);
    assert.deepEqual(exact.synced, [{ time: 5, text: 'Munbe vaa' }]);
    assert.deepEqual(requests.map(r => [r.pathname, r.artist]), [
        ['/api/get', 'A.R. Rahman, Shreya Ghoshal'],
        ['/api/get', 'A.R. Rahman'],
    ]);

    requests.length = 0;
    failPrimaryGet = true;
    const searched = await getLyrics('Munbe Vaa', 'A.R. Rahman, Shreya Ghoshal', 'Sillunu Oru Kaadhal', 240);
    assert.deepEqual(searched.synced, [{ time: 5, text: 'Munbe vaa' }]);
    assert.deepEqual(requests, [
        { pathname: '/api/get', artist: 'A.R. Rahman, Shreya Ghoshal', q: null },
        { pathname: '/api/get', artist: 'A.R. Rahman', q: null },
        { pathname: '/api/search', artist: null, q: 'Munbe Vaa A.R. Rahman, Shreya Ghoshal' },
        { pathname: '/api/search', artist: null, q: 'Munbe Vaa A.R. Rahman' },
    ]);
});

test('track metadata normalizes legacy IDs and preserves catalog duration labels', () => {
    const legacy = { type: 'SONG', videoId: 'legacy', name: 'Track', artist: { name: 'Artist', artistId: 'artist' }, duration: 63 };
    const track = toTrackItem(legacy);
    assert.equal(track.id, 'legacy');
    assert.equal(track.title, 'Track');
    assert.equal(track.duration, '1:03');
    assert.equal(trackDurationSeconds(track), 63);
    const catalog = { type: 'song', id: 'catalog', duration: '1:02:03' };
    assert.equal(toTrackItem(catalog), catalog);
    assert.equal(trackDurationSeconds(catalog), 3723);
    assert.equal(trackDurationSeconds({ ...catalog, duration: '2M views' }), undefined);
});

test('catalog filtering skips saved tracks without usable IDs', () => {
    const ids = [undefined, null, 42, '', 'legacy-youtube-id', 'jiosaavn:track-01'];
    assert.deepEqual(ids.filter(id => matchesCatalog('open-audio', id)), ['legacy-youtube-id']);
    assert.deepEqual(ids.filter(id => matchesCatalog('jiosaavn', id)), ['jiosaavn:track-01']);
});

test('media artwork prefers a full-size cover and keeps fallbacks', () => {
    const img = 'https://lh3.googleusercontent.com/cover=w60-h60-l90-rj';
    const largest = 'https://example.test/large.jpg';
    const urls = trackArtworkUrls({ id: 'dQw4w9WgXcQ', img, thumbnails: [
        { url: img, width: 60 }, { url: largest, width: 800 },
    ] });
    assert.deepEqual(urls.slice(0, 3), [
        'https://lh3.googleusercontent.com/cover=w800-h800', largest,
        'https://i.ytimg.com/vi/dQw4w9WgXcQ/maxresdefault.jpg',
    ]);
    assert.equal(urls.at(-1), img);
    assert.equal(urls.filter(url => url === img).length, 1);

    const saavnImg = 'https://c.saavncdn.com/343/Voicenotes-English-2018-20190607043050-150x150.jpg';
    assert.deepEqual(trackArtworkUrls({ id: 'jiosaavn:PX3J3pID', img: saavnImg }), [
        'https://c.saavncdn.com/343/Voicenotes-English-2018-20190607043050-500x500.jpg',
        saavnImg,
    ]);
});
const player = usePlayerStore.getState;
const tracks = ['A', 'B', 'C'].map(id => ({ id, title: id, type: 'song' }));
const stream = { adaptiveFormats: [{ type: 'audio/webm', url: 'https://example.test/audio', bitrate: 1 }] };
globalThis.resolveTestStream = async () => stream;

test('web catalog defaults to jiosaavn when no saved preference exists', () => {
    assert.equal(useCatalogStore.getState().provider, 'jiosaavn');
});

const flushSearch = () => new Promise(resolve => setImmediate(resolve));
const searchTracks = tracks.map(track => ({ ...track, id: `audius:${track.id}`, author: 'Singer', duration: '3:00' }));

test('changing listening language replaces an in-flight search', async (t) => {
    useCatalogStore.getState().choose('open-audio');
    const requests = [];
    t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise(resolve => requests.push({ signal, resolve })));
    const { search, clearSearch } = useSearchStore.getState();
    const { setLanguage } = useListeningPreferences.getState();
    t.after(() => { clearSearch(); setLanguage(''); useCatalogStore.getState().choose('jiosaavn'); });
    const previous = search('music');
    await flushSearch();
    setLanguage('Tamil');
    await flushSearch();
    assert.equal(requests[0].signal.aborted, true);
    const tamil = { ...searchTracks[1], language: 'ta' };
    requests[1].resolve(Response.json([searchTracks[0], tamil]));
    requests[0].resolve(Response.json(searchTracks));
    await previous;
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(useSearchStore.getState().results.map(track => track.id), [tamil.id, searchTracks[0].id]);
});

test('multi-language preferences manage selection, migration, and search triggering', async (t) => {
    const { setLanguages, setLanguage } = useListeningPreferences.getState();
    t.after(() => { setLanguages([]); });

    setLanguages(['Tamil', 'Telugu']);
    assert.deepEqual(useListeningPreferences.getState().languages, ['tamil', 'telugu']);
    assert.equal(useListeningPreferences.getState().language, 'tamil');

    setLanguage('Hindi');
    assert.deepEqual(useListeningPreferences.getState().languages, ['hindi']);
    assert.equal(useListeningPreferences.getState().language, 'hindi');

    setLanguage('');
    assert.deepEqual(useListeningPreferences.getState().languages, []);
    assert.equal(useListeningPreferences.getState().language, '');
});

test('console API supports musicLanguages multi-select and preserves musicLanguage compatibility', async (t) => {
    globalThis.window = {};
    t.after(() => { delete globalThis.window; });
    registerConsoleAPI();
    const api = window.m14u;
    t.after(() => { api.musicLanguages([]); });

    assert.deepEqual(api.musicLanguages(['tamil', 'korean']), ['tamil', 'korean']);
    assert.deepEqual(api.musicLanguages(), ['tamil', 'korean']);
    assert.equal(api.musicLanguage(), 'tamil');

    assert.equal(api.musicLanguage('telugu'), 'telugu');
    assert.deepEqual(api.musicLanguages(), ['telugu']);

    assert.throws(() => api.musicLanguages(['invalid_lang']), /Unknown listening language/);
    assert.deepEqual(api.musicLanguages([]), []);
    assert.equal(api.musicLanguage(), '');

    assert.equal(api.globalTopFilter('tamil'), 'tamil');
    assert.equal(api.globalTopFilter(), 'tamil');
    assert.equal(api.globalTopFilter('all'), '');
    assert.equal(api.globalTopFilter(), '');
    assert.throws(() => api.globalTopFilter('invalid_lang'), /Unknown listening language/);
});

test('console catalog() returns current provider and search() preserves img when present', async (t) => {
    globalThis.window = {};
    const { choose } = useCatalogStore.getState();
    choose('open-audio');
    t.after(() => {
        choose('jiosaavn');
        delete globalThis.window;
    });
    registerConsoleAPI();
    const api = window.m14u;
    assert.equal(api.catalog(), 'open-audio');
    assert.equal(api.catalog('jiosaavn'), 'jiosaavn');
    assert.equal(api.catalog(), 'jiosaavn');
    choose('open-audio');
    assert.equal(api.catalog(), 'open-audio');

    t.mock.method(globalThis, 'fetch', async () => Response.json([
        { id: 'audius:with-art', title: 'Cover Song', author: 'Artist', duration: '2:15', img: 'https://cdn.test/cover.jpg', type: 'song' },
        { id: 'audius:no-art', title: 'Plain Song', author: 'Artist', duration: '3:00', type: 'song' },
    ]));
    const results = await api.search('cover');
    assert.deepEqual(results, [
        { id: 'audius:with-art', title: 'Cover Song', author: 'Artist', duration: '2:15', img: 'https://cdn.test/cover.jpg' },
        { id: 'audius:no-art', title: 'Plain Song', author: 'Artist', duration: '3:00' },
    ]);
});

test('switching providers cancels the previous search and normalizes JioSaavn results', async (t) => {
    const requests = [];
    t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise(resolve => requests.push({ url, signal, resolve })));
    const { choose } = useCatalogStore.getState();
    choose('open-audio');
    t.after(() => { choose('jiosaavn'); });
    const state = useSearchStore.getState;
    const previous = state().search('route switch');
    await flushSearch();
    choose('jiosaavn');
    assert.equal(requests[0].signal.aborted, true);
    assert.deepEqual(state().results, []);
    const next = state().search('route switch');
    await flushSearch();
    const primaryRequest = requests.find(request => request.url.startsWith('https://saavn.example.test'));
    assert.equal(requests.some(request => request.url.includes('catalog=youtube')), false);
    const saavn = new URL(primaryRequest.url);
    assert.equal(saavn.origin + saavn.pathname, 'https://saavn.example.test/api/search/songs');
    assert.equal(saavn.searchParams.get('query'), 'route switch');
    assert.equal(saavn.searchParams.get('format'), 'normalized');
    assert.equal(saavn.searchParams.get('pagination'), 'gateway-v1');
    primaryRequest.resolve(Response.json({ success: true, data: { results: [{ id: 'track-01', name: 'Song', language: 'Tamil' }] } }));
    await next;
    await flushSearch();
    const seedRequest = requests.find(request => request.url.includes('catalog=youtube'));
    assert.ok(seedRequest);
    assert.match(seedRequest.url, /catalog=youtube&f=song$/);
    requests[0].resolve(Response.json(searchTracks));
    await previous;
    assert.deepEqual(state().results.map(track => track.id), ['jiosaavn:track-01']);
    assert.equal(state().results[0].language, 'tamil');
    choose('open-audio');
    assert.equal(seedRequest.signal.aborted, true);
    seedRequest.resolve(Response.json([]));
    assert.deepEqual(state().results, []);
    const back = state().search('route switch');
    await flushSearch();
    const open = new URL(requests[3].url, 'https://catalog.test');
    assert.equal(open.pathname, '/api/search');
    assert.equal(open.searchParams.get('q'), 'route switch');
    assert.equal(open.searchParams.get('f'), 'song');
    requests[3].resolve(Response.json(searchTracks));
    await back;
    assert.deepEqual(state().results.map(track => track.id), searchTracks.map(track => track.id));
});

test('JioSaavn discovery queues only catalog matches and ignores late alternatives after Clear', { timeout: 5000 }, async (t) => {
    const { choose } = useCatalogStore.getState();
    choose('jiosaavn');
    t.after(() => choose('open-audio'));
    const state = useSearchStore.getState;
    const seed = { id: 'abcdefghijk', title: 'Missing Song', author: 'Singer - Topic' };
    const similar = { id: '12345678901', title: 'Similar Song', author: 'Singer' };
    const saavn = results => Response.json({ success: true, data: { results } });
    const primary = [{ id: 'primary', name: 'Different Song', primaryArtists: 'Other Singer' }];
    let hold = false;
    let useArtistFallback = false;
    let release;
    const available = () => saavn([
        { id: 'wrong', name: similar.title, primaryArtists: 'Other Singer' },
        { id: 'correct', name: similar.title, primaryArtists: similar.author },
    ]);
    const flush = () => new Promise(resolve => setImmediate(resolve));
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input, 'https://example.test');
        if (url.pathname === '/api/search') return Response.json([seed]);
        if (url.pathname === '/api/up-next') return Response.json(useArtistFallback ? [] : [seed, similar]);
        if (url.searchParams.get('query') === seed.title) return saavn(primary);
        if (url.searchParams.get('query') === 'Singer') return saavn([
            { id: 'other', name: 'Other Song', primaryArtists: 'Singer' },
            { id: 'unrelated', name: 'Unrelated Song', primaryArtists: 'Other Singer' },
        ]);
        if (url.searchParams.get('query') === 'Similar Song Singer') {
            if (hold) return new Promise(resolve => { release = () => resolve(available()); });
            return available();
        }
        return saavn([]);
    });
    await state().search(seed.title);
    await flush();
    assert.equal(state().discovery.song.title, seed.title);
    assert.deepEqual(state().discovery.alternatives.map(track => track.id), ['jiosaavn:correct']);
    hold = true;
    const results = await searchWithResults(seed.title);
    await flush();
    assert.deepEqual(results.map(track => track.id), ['jiosaavn:primary']);
    assert.deepEqual(state().results, results);
    assert.equal(state().isLoading, false);
    assert.equal(state().error, null);
    assert.equal(state().discovery.song.title, seed.title);
    assert.deepEqual(state().discovery.alternatives, []);
    assert.equal(state().discovery.loading, true);
    release();
    await flush();
    assert.deepEqual(state().discovery.alternatives.map(track => track.id), ['jiosaavn:correct']);
    assert.equal(state().discovery.loading, false);
    assert.deepEqual(state().results, results);
    assert.equal(state().isLoading, false);
    assert.equal(state().error, null);

    release = undefined;
    await state().search(seed.title);
    await flush();
    assert.equal(state().discovery.loading, true);
    state().clearSearch();
    release();
    await flush();
    assert.equal(state().discovery, null);
    assert.deepEqual(state().results, []);
    useArtistFallback = true;
    await state().search(seed.title);
    await flush();
    assert.equal(state().discovery.sameArtist, true);
    assert.deepEqual(state().discovery.alternatives.map(track => track.id), ['jiosaavn:other']);
});

test('Android Explore preserves mixed ranking and routes a specific entity filter through typed search', async t => {
    t.mock.method(Capacitor, 'isNativePlatform', () => true);
    t.after(() => useSearchStore.getState().clearSearch());
    const requests = [];
    const song = { id: 'aaaaaaa0001', title: 'Single', author: 'Singer', type: 'song' };
    const album = { id: 'MPRE-album', name: 'Album', author: 'Singer', type: 'album' };
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input, 'https://catalog.test');
        requests.push(url);
        if (url.pathname === '/api/search') return Response.json([album, song]);
        if (url.pathname === '/api/music/search') {
            return Response.json({ items: [album], nextCursor: null, completeness: 'complete' });
        }
        return new Response(null, { status: 404 });
    });
    const mixed = await searchWithResults('Singer', 'all', { source: 'ui' });
    assert.deepEqual(mixed.map(item => [item.type, item.id]), [['album', album.id], ['song', song.id]]);
    assert.equal(requests[0].pathname, '/api/search');
    assert.equal(requests[0].searchParams.get('catalog'), 'youtube');
    const albums = await searchWithResults('Singer', 'album', { source: 'ui' });
    assert.deepEqual(albums.map(item => [item.type, item.id]), [['album', album.id]]);
    assert.equal(requests[1].pathname, '/api/music/search');
    assert.equal(requests[1].searchParams.get('f'), 'album');
});

test('console load.playlist keeps its return and state contracts through typed list loading', async t => {
    globalThis.window = {};
    registerConsoleAPI();
    const consoleApi = window.m14u;
    const { useListStore } = await server.ssrLoadModule('/web/src/lib/stores/list.ts');
    t.after(() => {
        useListStore.getState().clearList();
        delete globalThis.window;
    });
    const id = 'PL-console-fixture';
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input, 'https://catalog.test');
        assert.equal(url.pathname, '/api/music/playlist');
        assert.equal(url.searchParams.get('id'), id);
        return Response.json({
            playlist: { id, name: 'Console playlist', author: 'Singer' },
            items: [{ id: 'aaaaaaa0001', title: 'Single', author: 'Singer', type: 'song' }],
            nextCursor: null, completeness: 'complete',
        });
    });
    assert.equal(await consoleApi.load.playlist(id, true), undefined);
    const list = consoleApi.state.list().currentList;
    assert.equal(list.id, id);
    assert.equal(list.name, 'Console playlist');
    assert.deepEqual(list.items.map(item => item.id), ['aaaaaaa0001']);
    assert.equal(list.hasContinuation, false);
});

test('catalog views keep saved JioSaavn and Open Audio tracks separate', () => {
    const ids = ['jiosaavn:track-01', 'audius:track-02'];
    assert.deepEqual(ids.filter(id => matchesCatalog('open-audio', id)), ['audius:track-02']);
    assert.deepEqual(ids.filter(id => matchesCatalog('jiosaavn', id)), ['jiosaavn:track-01']);
});

test('search ignores late success and failure, including after Clear', async (t) => {
    useCatalogStore.getState().choose('open-audio');
    t.after(() => { useCatalogStore.getState().choose('jiosaavn'); });
    const requests = [];
    t.mock.method(globalThis, 'fetch', () => new Promise((resolve, reject) => requests.push({ resolve, reject })));
    const state = useSearchStore.getState;
    const old = state().search('old');
    await flushSearch();
    const latest = state().search('latest');
    await flushSearch();
    requests[1].resolve(Response.json(searchTracks));
    await latest;
    requests[0].reject(new Error('old request failed'));
    await old;
    assert.deepEqual(state().results.map(track => track.id), searchTracks.map(track => track.id));
    assert.equal(state().error, null);
    const pending = state().search('clear me');
    await flushSearch();
    state().clearSearch();
    requests[2].resolve(Response.json(searchTracks));
    await pending;
    assert.deepEqual(state().results, []);
    assert.equal(state().isLoading, false);
});

test('suggestions ignore stale failures and responses after Clear', async (t) => {
    useCatalogStore.getState().choose('open-audio');
    t.after(() => { useCatalogStore.getState().choose('jiosaavn'); });
    const requests = [];
    t.mock.method(globalThis, 'fetch', () => new Promise((resolve, reject) => requests.push({ resolve, reject })));
    const state = useSearchStore.getState;
    const stale = state().getSuggestions('a');
    await flushSearch();
    const latest = state().getSuggestions('ab');
    await flushSearch();
    requests[1].resolve(Response.json(['abc']));
    await latest;
    requests[0].reject(new Error('old request failed'));
    await stale;
    assert.deepEqual(state().suggestions, ['abc']);
    const cleared = state().getSuggestions('abc');
    await flushSearch();
    state().clearSearch();
    requests[2].resolve(Response.json(['abcd']));
    await cleared;
    assert.deepEqual(state().suggestions, []);
});

test('console play uses only its own current search results across overlaps and Clear', async (t) => {
    useCatalogStore.getState().choose('open-audio');
    globalThis.window = {};
    t.after(() => { delete globalThis.window; useCatalogStore.getState().choose('jiosaavn'); });
    registerConsoleAPI();
    const api = window.m14u;
    const played = [];
    t.mock.method(player(), 'playSong', async track => { played.push(track.id); });
    const requests = [];
    t.mock.method(globalThis, 'fetch', () => new Promise(resolve => requests.push(resolve)));

    const old = api.play('same query');
    await flushSearch();
    const oldRejected = assert.rejects(old, /play: no song found for "same query"/);
    const latest = api.play('same query');
    await flushSearch();
    requests[1](Response.json([{ type: 'album', id: 'album' }, searchTracks[1]]));
    await latest;
    requests[0](Response.json([searchTracks[0]]));
    await oldRejected;
    assert.deepEqual(played, [searchTracks[1].id]);

    const cleared = api.play('clear me');
    await flushSearch();
    const clearedRejected = assert.rejects(cleared, /play: no song found for "clear me"/);
    api.clearSearch();
    const fresh = api.search('fresh');
    await flushSearch();
    requests[3](Response.json([searchTracks[2]]));
    await fresh;
    requests[2](Response.json([searchTracks[0]]));
    await clearedRejected;
    assert.deepEqual(played, [searchTracks[1].id]);
    assert.deepEqual(useSearchStore.getState().results.map(track => track.id), [searchTracks[2].id]);
});

for (const [command, payload, expected] of [
    ['search', [searchTracks[1]], [{ id: searchTracks[1].id, title: 'B', author: 'Singer', duration: '3:00' }]],
    ['suggest', ['latest suggestion'], ['latest suggestion']],
]) {
    test(`console ${command} returns only its own results across overlap and Clear`, async (t) => {
        useCatalogStore.getState().choose('open-audio');
        globalThis.window = {};
        t.after(() => { delete globalThis.window; useCatalogStore.getState().choose('jiosaavn'); });
        registerConsoleAPI();
        const api = window.m14u;
        const requests = [];
        t.mock.method(globalThis, 'fetch', () => new Promise(resolve => requests.push(resolve)));

        const stale = api[command](`overlap ${command}`);
        await flushSearch();
        const latest = api[command](`overlap ${command}`);
        await flushSearch();
        requests[1](Response.json(payload));
        assert.deepEqual(await latest, expected);
        requests[0](Response.json(payload));
        assert.deepEqual(await stale, []);

        const cleared = api[command](`clear ${command}`);
        await flushSearch();
        api.clearSearch();
        const fresh = api[command](`fresh ${command}`);
        await flushSearch();
        requests[3](Response.json(payload));
        assert.deepEqual(await fresh, expected);
        requests[2](Response.json(payload));
        assert.deepEqual(await cleared, []);
    });
}

test('Open Audio selection plays first, appends unique recommendations, and ignores a cleared queue', async t => {
    const { playCatalogSelection } = await server.ssrLoadModule('/web/src/services/catalogPlayback.ts');
    useCatalogStore.getState().choose('open-audio');
    globalThis.resolveTestStream = async () => stream;
    const seed = { ...tracks[0], id: 'audius:seed' };
    const related = { ...tracks[1], id: 'audius:related' };
    const requests = [];
    t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise(resolve => requests.push({ url, signal, resolve })));

    const pending = playCatalogSelection([tracks[2], seed], 1);
    assert.match(requests[0].url, /\/api\/open-recommendations\?id=audius%3Aseed$/);
    assert.equal(player().currentSong.id, seed.id);
    assert.deepEqual(player().queue.map(row => row.song.id), [seed.id]);
    player().addToQueue(tracks[2]);
    requests[0].resolve(Response.json([seed, related, related]));
    await pending;
    assert.deepEqual(player().queue.map(row => row.song.id), [seed.id, tracks[2].id, related.id]);

    const jamendo = { ...tracks[2], id: 'openverse:f102eb5d-b008-4a74-aa3d-1120fba29d08' };
    const excluded = { ...tracks[1], id: 'freetouse:excluded' };
    const fallback = playCatalogSelection([seed, excluded, jamendo, jamendo], 0);
    requests[1].resolve(Response.json([]));
    await fallback;
    assert.deepEqual(player().queue.map(row => row.song.id), [seed.id, jamendo.id]);

    const stale = playCatalogSelection([seed], 0);
    player().clearQueue();
    assert.equal(requests[2].signal.aborted, true);
    requests[2].resolve(Response.json([related]));
    await stale;
    assert.deepEqual(player().queue, []);
});

test('JioSaavn catalog queues collapse compilation copies without replacing the selected release', async () => {
    globalThis.resolveTestStream = async () => stream;
    const attention = { ...tracks[0], id: 'jiosaavn:attention', title: 'Attention', author: 'Charlie Puth' };
    const duplicateSeed = { ...attention, id: 'jiosaavn:attention-copy' };
    const floor = { ...tracks[1], id: 'jiosaavn:floor', title: 'On The Floor', author: 'Jennifer Lopez, Pitbull' };
    const copies = Array.from({ length: 22 }, (_, i) => ({ ...floor, id: `jiosaavn:compilation-${i}`, author: 'Pitbull, Jennifer Lopez' }));
    const list = [duplicateSeed, attention, floor, ...copies];
    await player().setQueue(list, 1);
    assert.equal(player().currentSong.id, attention.id);
    assert.equal(player().queueIndex, 0);
    assert.deepEqual(player().queue.map(row => row.song.id), [attention.id, floor.id]);

    await player().setQueue(list, 0, true);
    assert.deepEqual(player().originalQueue.map(row => row.song.id), [duplicateSeed.id, floor.id]);
    assert.equal(player().queue.length, 2);
    player().clearQueue();
});

test('JioSaavn recommendations preserve symmetric artist credits, dedupe IDs across batches, fall back when artist search fails, and keep partial tracks on enrichment timeout', async t => {
    const { recommendSaavnTracks } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnDiscovery.ts');
    const saavnSong = (id, name, artist = 'Sabrina Carpenter') => ({ id, name, artists: { primary: [{ name: artist }] } });
    const saavnOk = results => Response.json({ success: true, data: { results } });
    const requests = [];
    let mode = 'fast';

    t.mock.method(globalThis, 'fetch', async (input, init = {}) => {
        const url = new URL(input, 'https://example.test');
        if (url.pathname.endsWith('/version')) {
            return new Response(null, { status: 404 });
        }
        requests.push({ url: url.href, pathname: url.pathname.replace(/^\/api\/jiosaavn\//, '/api/'), search: Object.fromEntries(url.searchParams) });
        if (mode === 'fast' && url.hostname === 'saavn.example.test' && url.pathname === '/api/search/songs') {
            if (url.searchParams.get('query') === 'Sabrina Carpenter') {
                return saavnOk([
                    saavnSong('copy', 'Espresso (From “Soundtrack”)'),
                    saavnSong('one', 'Taste (From "Soundtrack")'),
                    saavnSong('copy2', 'TASTE'),
                    saavnSong('localized', 'Taste (From "Soundtrack (Telugu)")'),
                    saavnSong('quotes', "Taste (From ''Soundtrack'')"),
                    saavnSong('other', 'Unrelated', 'Another Artist'),
                    saavnSong('two', 'Please Please Please'),
                    saavnSong('live', 'Taste (Live)'),
                ]);
            }
            if (url.searchParams.get('query') === 'Simon & Garfunkel') {
                return saavnOk([
                    saavnSong('mrs', 'Mrs. Robinson', 'Simon & Garfunkel'),
                    saavnSong('bridge', 'Bridge Over Troubled Water', 'Simon & Garfunkel'),
                ]);
            }
        }
        if (mode === 'artist-fail-recover') {
            if (url.pathname.endsWith('/search/songs') && url.searchParams.get('query') === 'Chappell Roan') {
                return new Response(null, { status: 503 });
            }
            if (url.pathname === '/api/search') {
                return Response.json([{ id: 'yt-seed-111', title: 'Good Luck Babe', author: 'Chappell Roan - Topic, Guest', type: 'song' }]);
            }
            if (url.pathname === '/api/up-next') {
                return Response.json([
                    { id: 'yt-seed-111', title: 'Good Luck Babe', author: 'Chappell Roan' },
                    { id: 'yt-rel-2222', title: 'Hot To Go', author: 'Chappell Roan, Guest' },
                ]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Hot To Go Chappell Roan, Guest') {
                return saavnOk([saavnSong('hottogo', 'Hot To Go', 'Chappell Roan')]);
            }
        }
        if (mode === 'artist-skips-yt') {
            if (url.hostname === 'saavn.example.test' && url.pathname === '/api/search/songs' && url.searchParams.get('query') === 'Artist A') {
                return saavnOk([
                    ...Array.from({ length: 6 }, (_, i) => saavnSong(`art-${i}`, `Artist Track ${i}`, 'Artist A')),
                    saavnSong('shared-id', 'Artist Track Shared', 'Artist A'),
                    saavnSong('queued-id', 'Already Queued Under Old Title', 'Artist A'),
                ]);
            }
        }
        if (mode === 'multi-batch-dedupe') {
            if (url.hostname === 'saavn.example.test' && url.pathname === '/api/search/songs' && url.searchParams.get('query') === 'Artist A') {
                return saavnOk([]);
            }
            if (url.pathname === '/api/search') {
                return Response.json([{ id: 'yt-seed-333', title: 'Seed Song', author: 'Artist A - Topic', type: 'song' }]);
            }
            if (url.pathname === '/api/up-next') {
                return Response.json([
                    { id: 'yt-rel-1', title: 'Batch 1 Hit', author: 'Artist A' },
                    { id: 'yt-rel-2', title: 'Batch 1 Queued ID', author: 'Artist A' },
                    { id: 'yt-rel-3', title: 'Batch 1 Duplicate ID', author: 'Artist A' },
                    { id: 'yt-rel-4', title: 'Batch 2 Hit', author: 'Artist A' },
                ]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Batch 1 Hit Artist A') {
                return saavnOk([saavnSong('shared-id', 'Batch 1 Hit', 'Artist A')]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Batch 1 Queued ID Artist A') {
                return saavnOk([saavnSong('queued-id', 'Batch 1 Queued ID', 'Artist A')]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Batch 1 Duplicate ID Artist A') {
                return saavnOk([saavnSong('shared-id', 'Batch 1 Duplicate ID', 'Artist A')]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Batch 2 Hit Artist A') {
                return saavnOk([saavnSong('b2-hit', 'Batch 2 Hit', 'Artist A')]);
            }
        }
        if (mode === 'stall-in-batch') {
            if (url.hostname === 'saavn.example.test' && url.pathname === '/api/search/songs' && url.searchParams.get('query') === 'Artist B') {
                return saavnOk([]);
            }
            if (url.pathname === '/api/search') {
                return Response.json([{ id: 'yt-seed-444', title: 'Seed B', author: 'Artist B - Topic', type: 'song' }]);
            }
            if (url.pathname === '/api/up-next') {
                return Response.json([
                    { id: 'yt-b-1', title: 'Sibling 1', author: 'Artist B' },
                    { id: 'yt-b-2', title: 'Stalled Sibling', author: 'Artist B' },
                    { id: 'yt-b-3', title: 'Sibling 2', author: 'Artist B' },
                    { id: 'yt-b-4', title: 'Batch 2 Never Started', author: 'Artist B' },
                ]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Sibling 1 Artist B') {
                return saavnOk([saavnSong('sib-1', 'Sibling 1', 'Artist B')]);
            }
            if (url.hostname === 'saavn.example.test' && url.searchParams.get('query') === 'Sibling 2 Artist B') {
                return saavnOk([saavnSong('sib-2', 'Sibling 2', 'Artist B')]);
            }
            if (url.searchParams.get('query') === 'Stalled Sibling Artist B') {
                onStalledStarted?.();
                return new Promise((_resolve, reject) => {
                    init.signal?.addEventListener('abort', () => reject(init.signal.reason), { once: true });
                });
            }
        }
        throw new Error(`Unexpected fetch: ${url.href}`);
    });
    let onStalledStarted = null;

    const controller = new AbortController();
    const fastPath = await recommendSaavnTracks(
        { id: 'seed', title: 'Espresso', artist: 'Sabrina Carpenter' },
        controller.signal,
    );
    assert.deepEqual(fastPath.map(song => song.id), ['jiosaavn:one', 'jiosaavn:two', 'jiosaavn:live']);
    assert.deepEqual(requests[0].search, { query: 'Sabrina Carpenter', limit: '20', format: 'normalized' });

    const excluded = await recommendSaavnTracks(
        { id: 'seed', title: 'Espresso', artist: 'Sabrina Carpenter', exclude: ['taste|sabrina carpenter'] },
        controller.signal,
    );
    assert.deepEqual(excluded.map(song => song.id), ['jiosaavn:two', 'jiosaavn:live']);

    // Symmetric ampersand artist credit (e.g. Simon & Garfunkel) stays intact.
    const bandMatches = await recommendSaavnTracks(
        { id: 'scarborough', title: 'Scarborough Fair', artist: 'Simon & Garfunkel' },
        controller.signal,
    );
    assert.deepEqual(bandMatches.map(song => song.id), ['jiosaavn:mrs', 'jiosaavn:bridge']);

    // Both origins failing artist search still runs YouTube search + Up Next enrichment.
    mode = 'artist-fail-recover';
    requests.length = 0;
    const recovered = await recommendSaavnTracks(
        { id: 'seed2', title: 'Good Luck Babe', artist: 'Chappell Roan - Topic, Guest' },
        controller.signal,
    );
    assert.deepEqual(recovered.map(song => song.id), ['jiosaavn:hottogo']);
    assert.deepEqual(requests.map(r => r.pathname), [
        '/api/search/songs',
        '/api/search/songs',
        '/api/search',
        '/api/up-next',
        '/api/search/songs',
    ]);
    assert.deepEqual(requests[2].search, { q: 'Good Luck Babe Chappell Roan', catalog: 'youtube', f: 'song' });
    assert.deepEqual(requests[3].search, { id: 'yt-seed-111' });
    assert.deepEqual(requests[4].search, { query: 'Hot To Go Chappell Roan, Guest', limit: '5', format: 'normalized' });

    // Usable JioSaavn artist-search results return directly without triggering YouTube fallback.
    mode = 'artist-skips-yt';
    requests.length = 0;
    const artistOnly = await recommendSaavnTracks(
        { id: 'seed3', title: 'Seed Song', artist: 'Artist A', excludeIds: ['jiosaavn:queued-id'] },
        controller.signal,
    );
    assert.deepEqual(artistOnly.map(song => song.id), [
        'jiosaavn:art-0', 'jiosaavn:art-1', 'jiosaavn:art-2', 'jiosaavn:art-3',
        'jiosaavn:art-4', 'jiosaavn:art-5', 'jiosaavn:shared-id',
    ]);
    assert.equal(requests.some(r => r.pathname === '/api/search' || r.pathname === '/api/up-next'), false);

    // When JioSaavn yields zero tracks, YouTube fallback deduplicates IDs across batches and honors excludeIds.
    mode = 'multi-batch-dedupe';
    requests.length = 0;
    const deduped = await recommendSaavnTracks(
        { id: 'seed3', title: 'Seed Song', artist: 'Artist A', excludeIds: ['jiosaavn:queued-id'] },
        controller.signal,
    );
    assert.deepEqual(deduped.map(song => song.id), ['jiosaavn:shared-id', 'jiosaavn:b2-hit']);
    assert.ok(requests.some(r => r.search.query === 'Batch 2 Hit Artist A'));

    // Stalled sibling during enrichment retains fulfilled siblings in the same batch and stops launching batch 2.
    mode = 'stall-in-batch';
    requests.length = 0;
    const timeouts = [];
    t.mock.method(AbortSignal, 'timeout', delay => {
        const c = new AbortController();
        timeouts.push({ delay, controller: c });
        return c.signal;
    });
    let resolveStalled;
    const stalledStarted = new Promise(resolve => { resolveStalled = resolve; });
    onStalledStarted = () => resolveStalled();
    const partialPromise = recommendSaavnTracks(
        { id: 'seed4', title: 'Seed B', artist: 'Artist B' },
        controller.signal,
    );
    await stalledStarted;
    await new Promise(resolve => setImmediate(resolve));
    const enrichTimer = timeouts.find(entry => entry.delay === 15_000);
    assert.ok(enrichTimer);
    enrichTimer.controller.abort(new DOMException('Enrichment timed out', 'TimeoutError'));
    const partial = await partialPromise;
    assert.deepEqual(partial.map(song => song.id), ['jiosaavn:sib-1', 'jiosaavn:sib-2']);
    assert.equal(requests.some(r => r.search.query === 'Batch 2 Never Started Artist B'), false);
});

test('JioSaavn refills only near the queue end and cancels on Clear, catalog switch, and queue replacement', async t => {
    const { startSaavnQueue } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnQueue.ts');
    useCatalogStore.getState().choose('jiosaavn');
    globalThis.resolveTestStream = async () => stream;
    const make = n => ({ id: `jiosaavn:s${n}`, title: `Song ${n}`, author: 'Artist', type: 'song' });
    const saavnRow = (id, name, artist = 'Artist') => ({ id, name, artists: { primary: [{ name: artist }] } });
    const requests = [];
    t.mock.method(globalThis, 'fetch', (url, { signal }) => {
        if (new URL(String(url), 'https://example.test').pathname.endsWith('/version')) {
            return Promise.resolve(new Response(null, { status: 404 }));
        }
        return new Promise(resolve => requests.push({ url, signal, resolve }));
    });
    const flush = () => new Promise(resolve => setImmediate(resolve));
    const initial = startSaavnQueue(make(0));
    await flush();
    requests[0].resolve(Response.json({
        success: true,
        data: {
            results: [
                saavnRow('seed-copy', 'Song 0'),
                saavnRow('s1', 'Song 1'),
                saavnRow('compilation-copy', 'Song 1'),
                ...Array.from({ length: 7 }, (_, i) => saavnRow(`s${i + 2}`, `Song ${i + 2}`)),
            ],
        },
    }));
    await initial;
    assert.equal(requests.length, 1);
    assert.match(requests[0].url, /\/api\/search\/songs\?query=Artist&limit=20&format=normalized$/);
    assert.deepEqual(player().queue.map(row => row.song.id), Array.from({ length: 9 }, (_, i) => make(i).id));
    await player().playFromQueue(4);
    await flush();
    assert.equal(requests.length, 1);
    await player().playFromQueue(5);
    await flush();
    assert.equal(requests.length, 2);
    assert.match(requests[1].url, /\/api\/search\/songs\?query=Artist&limit=20&format=normalized$/);
    requests[1].resolve(Response.json({
        success: true,
        data: {
            results: [
                saavnRow('copy', 'Song 0 (From "Scene")', 'Guest, Artist'),
                saavnRow('s1-dup', 'Song 1'),
                ...Array.from({ length: 8 }, (_, i) => saavnRow(`s${i + 9}`, `Song ${i + 9}`)),
            ],
        },
    }));
    await flush();
    assert.equal(player().queue.at(-1).song.id, 'jiosaavn:s16');
    assert.equal(player().queue.length, 17);

    // 1. Clear cancels in-flight refill.
    await player().playFromQueue(13);
    await flush();
    player().clearQueue();
    assert.equal(requests[2].signal.aborted, true);
    requests[2].resolve(Response.json({ success: true, data: { results: [saavnRow('s17', 'Song 17')] } }));
    await flush();
    assert.deepEqual(player().queue, []);

    // 2. Single JioSaavn artist-search track skips YouTube fallback; zero JioSaavn tracks triggers fallback and cancels on catalog switch.
    const artistSession = startSaavnQueue(make(20));
    await flush();
    requests[3].resolve(Response.json({ success: true, data: { results: [saavnRow('s21', 'Song 21')] } }));
    await artistSession;
    await flush();
    assert.equal(requests.length, 4);
    assert.deepEqual(player().queue.map(row => row.song.id), ['jiosaavn:s20', 'jiosaavn:s21']);

    const switchSession = startSaavnQueue(make(22));
    await flush();
    requests[4].resolve(Response.json({ success: true, data: { results: [] } }));
    await flush();
    assert.match(requests[5].url, /\/api\/search\?q=Song\+22\+Artist&catalog=youtube&f=song$/);
    assert.equal(requests[5].signal.aborted, false);
    useCatalogStore.getState().choose('open-audio');
    assert.equal(requests[5].signal.aborted, true);
    requests[5].resolve(Response.json([]));
    await switchSession;
    assert.deepEqual(player().queue.map(row => row.song.id), ['jiosaavn:s22']);

    // 3. Replacing the queue cancels the old refill session.
    useCatalogStore.getState().choose('jiosaavn');
    const replaceSession = startSaavnQueue(make(30));
    await flush();
    assert.equal(requests[6].signal.aborted, false);
    await player().setQueue([make(99)], 0);
    assert.equal(requests[6].signal.aborted, true);
    requests[6].resolve(Response.json({ success: true, data: { results: [saavnRow('s31', 'Song 31')] } }));
    await replaceSession;
    assert.deepEqual(player().queue.map(row => row.song.id), ['jiosaavn:s99']);
    player().clearQueue();
    useCatalogStore.getState().choose('open-audio');
});

test('Clear cancels pending stream resolution and permits a fresh selection', async () => {
    let complete;
    globalThis.resolveTestStream = () => new Promise(resolve => { complete = resolve; });
    const pending = player().setQueue(tracks);
    player().clearQueue();
    complete(stream);
    await pending;
    assert.equal(player().currentSong, null);
    assert.equal(playbackAudio.src, '');
    assert.equal(player().isBuffering, false);
    globalThis.resolveTestStream = async () => stream;
    await player().setQueue(tracks, 1);
    assert.equal(player().currentSong.id, 'B');
    assert.equal(playbackAudio.paused, false);
});

test('queue protects active rows, clears a sole active row, and shuffles before playing', async (t) => {
    for (const index of [0, 1, 2]) {
        await player().setQueue(tracks, index);
        player().removeFromQueue(player().queue[index].queueId);
        assert.equal(player().queueIndex, index);
        assert.equal(player().queue.length, 3);
        assert.equal(player().currentSong.id, tracks[index].id);
    }
    await player().setQueue([tracks[0]]);
    player().removeFromQueue(player().queue[0].queueId);
    assert.equal(player().currentSong, null);
    t.mock.method(Math, 'random', () => 0);
    await player().setQueue(tracks, 0, true);
    assert.notEqual(player().currentSong.id, 'A');
    assert.deepEqual(player().queue.map(item => item.song.id).sort(), ['A', 'B', 'C']);
    await player().setQueue(tracks);
    assert.deepEqual(player().queue.map(item => item.song.id), ['A', 'B', 'C']);
});

test('end-of-song stops before repeat or advance, and history records once', async () => {
    await player().setQueue(tracks);
    const audio = playbackAudio;
    audio.played = { length: 1, start: () => 0, end: () => 6 };
    audio.dispatchEvent(new Event('timeupdate'));
    const entry = player().listeningHistory[0];
    assert.equal(entry.song.id, 'A');
    assert.equal(entry.listenedDuration, 6);
    player().setRepeatMode('one');
    player().startSleepTimer('end_of_song');
    player()._onTrackEnded();
    assert.equal(audio.paused, true);
    assert.equal(player().queueIndex, 0);
    assert.equal(player().sleepTimer.isActive, false);
    assert.equal(player().listeningHistory[0], entry);
    await player().next();
    assert.equal(player().currentSong.id, 'B');
});

test('catalog settings modal can be opened and closed', () => {
    useCatalogStore.getState().openSettings();
    assert.equal(useCatalogStore.getState().dialog, 'settings');
    useCatalogStore.getState().closeDialog();
    assert.equal(useCatalogStore.getState().dialog, null);
});

test('panel widths clamp to bounds and reset via store and console API', async (t) => {
    const { useUIStore, PANEL_WIDTHS } = await server.ssrLoadModule('/web/src/stores/uiStore.ts');
    globalThis.window = {};
    t.after(() => { delete globalThis.window; });
    registerConsoleAPI();
    const api = window.m14u;

    assert.equal(api.panels.setSidebarWidth(100), PANEL_WIDTHS.SIDEBAR_MIN);
    assert.equal(api.panels.setSidebarWidth(999), PANEL_WIDTHS.SIDEBAR_MAX);
    assert.equal(api.panels.setSidebarWidth(260), 260);

    assert.equal(api.panels.setRightPanelWidth(100), PANEL_WIDTHS.RIGHT_MIN);
    assert.equal(api.panels.setRightPanelWidth(999), PANEL_WIDTHS.RIGHT_MAX);
    assert.equal(api.panels.setRightPanelWidth(420), 420);

    assert.deepEqual(api.panels.state(), {
        queue: useUIStore.getState().isQueueOpen,
        lyrics: useUIStore.getState().isLyricsOpen,
        sidebar: useUIStore.getState().isSidebarOpen,
        sidebarWidth: 260,
        rightPanelWidth: 420,
    });

    assert.deepEqual(api.panels.resetWidths(), {
        sidebarWidth: PANEL_WIDTHS.SIDEBAR_DEFAULT,
        rightPanelWidth: PANEL_WIDTHS.RIGHT_DEFAULT,
    });
});

test('console API exposes m14u.fallback status, setEnabled, retryYouTube, reset, and help() docs', async (t) => {
    const {
        useSaavnFallbackStore,
        configureSaavnFallbackForTest,
        resetSaavnFallbackDepsForTest,
    } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');

    globalThis.window = {};
    registerConsoleAPI();
    const api = window.m14u;
    api.log.enable();
    t.after(() => {
        resetSaavnFallbackDepsForTest();
        useSaavnFallbackStore.getState().reset();
        api.log.clear();
        api.log.disable();
        api.clearErrors();
        delete globalThis.window;
    });

    const helpCmds = api.help();
    for (const cmd of ['fallback.status()', 'fallback.retryYouTube()', 'fallback.setEnabled(enabled)', 'fallback.reset()']) {
        assert.equal(helpCmds.includes(cmd), true, `Expected help() to include ${cmd}`);
    }

    assert.deepEqual(api.fallback.status(), {
        enabled: true,
        mode: 'youtube',
        cooldownUntil: null,
        backoffStep: 0,
        probing: false,
        recentFailureCount: 0,
        activeTrackNotice: null,
        sessionBannerVisible: false,
        lastError: null,
    });

    assert.equal(api.fallback.setEnabled(false), false);
    assert.equal(api.fallback.status().enabled, false);
    assert.throws(() => api.fallback.setEnabled('yes'), /fallback\.setEnabled: expected boolean/);
    assert.equal(api.lastError()?.name, 'fallback.setEnabled');
    assert.equal(api.fallback.setEnabled(true), true);

    let probeCalls = 0;
    configureSaavnFallbackForTest({
        now: () => 100_000,
        canFallback: () => true,
        isOnline: () => true,
        probeYouTubeHealth: async () => { probeCalls += 1; },
    });

    const store = useSaavnFallbackStore.getState;
    store().recordYouTubeFailure({ trackId: 'yt-1', error: new Error('YouTube fail 1'), alternateReachable: true });
    store().recordYouTubeFailure({ trackId: 'yt-2', error: new Error('YouTube fail 2'), alternateReachable: true });
    store().recordYouTubeFailure({ trackId: 'yt-3', error: new Error('YouTube fail 3'), alternateReachable: true });

    const openStatus = api.fallback.status();
    assert.equal(openStatus.mode, 'jiosaavn-fallback');
    assert.equal(openStatus.recentFailureCount, 3);
    assert.equal(openStatus.sessionBannerVisible, true);
    assert.equal(openStatus.backoffStep, 0);
    assert.equal(typeof openStatus.cooldownUntil, 'number');
    assert.equal(openStatus.lastError, 'YouTube fail 3');

    assert.equal(await api.fallback.retryYouTube(), true);
    assert.equal(probeCalls, 1);

    const restoredStatus = api.fallback.status();
    assert.equal(restoredStatus.mode, 'youtube');
    assert.equal(restoredStatus.sessionBannerVisible, false);
    assert.equal(restoredStatus.recentFailureCount, 0);
    assert.equal(store().sessionRestoredNotice, 'YouTube playback restored');

    api.fallback.reset();
    assert.equal(store().sessionRestoredNotice, null);

    const actionNames = api.log.get().filter(entry => entry.type === 'ACTION').map(entry => entry.name);
    assert.equal(actionNames.includes('fallback.setEnabled'), true);
    assert.equal(actionNames.includes('fallback.retryYouTube'), true);
    assert.equal(actionNames.includes('fallback.reset'), true);
});

test('AndroidFallbackNotice renders only on native and displays F1 toast, F3 banner, probing state, and restored notice', async (t) => {
    const {
        useSaavnFallbackStore,
        configureSaavnFallbackForTest,
        resetSaavnFallbackDepsForTest,
    } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');
    const { AndroidFallbackNotice } = await server.ssrLoadModule('/web/src/components/player/AndroidFallbackNotice.tsx');

    let nativePlatform = false;
    t.mock.method(Capacitor, 'isNativePlatform', () => nativePlatform);
    const origSyncExternalStore = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap));
    t.after(() => {
        resetSaavnFallbackDepsForTest();
        useSaavnFallbackStore.getState().reset();
    });

    configureSaavnFallbackForTest({
        now: () => 50_000,
        canFallback: () => true,
        isOnline: () => true,
        searchJioSaavn: async () => [{
            id: 'jiosaavn:faded-1',
            title: 'Faded',
            author: 'Alan Walker',
            durationSec: 212,
            type: 'song',
        }],
        jioSaavnAudioUrl: (id, options) => (options?.allowNative ? `https://saavn.test/${id}` : null),
    });

    const store = useSaavnFallbackStore.getState;
    await store().resolveTrackFallback({ id: 'yt-faded', title: 'Faded', author: 'Alan Walker', durationSec: 212 });
    store().recordYouTubeFailure({ trackId: 'yt-1', error: new Error('fail 1') });
    store().recordYouTubeFailure({ trackId: 'yt-2', error: new Error('fail 2') });
    store().recordYouTubeFailure({ trackId: 'yt-3', error: new Error('fail 3') });

    // Non-native web renders nothing
    assert.equal(renderToStaticMarkup(createElement(AndroidFallbackNotice)), '');

    // Native renders both F3 banner and F1 toast
    nativePlatform = true;
    const html = renderToStaticMarkup(createElement(AndroidFallbackNotice));
    assert.match(html, /YouTube playback is temporarily unavailable — using JioSaavn for now/);
    assert.match(html, /Retry YouTube/);
    assert.match(html, /YouTube only/);
    assert.match(html, /Dismiss YouTube outage banner/);
    assert.match(html, /YouTube unavailable — playing JioSaavn match:/);
    assert.match(html, /Faded/);
    assert.match(html, /Dismiss fallback match notice/);
    assert.match(html, /bottom-3/);

    const nowPlayingHtml = renderToStaticMarkup(createElement(AndroidFallbackNotice, { variant: 'toast', isNowPlaying: true }));
    assert.match(nowPlayingHtml, /top-14/);

    // Probing state swaps button label to Checking…
    useSaavnFallbackStore.setState({ probing: true });
    const probingHtml = renderToStaticMarkup(createElement(AndroidFallbackNotice, { variant: 'banner' }));
    assert.match(probingHtml, /Checking…/);
    assert.doesNotMatch(probingHtml, /YouTube unavailable — playing JioSaavn match:/);

    // Restored notice toast
    useSaavnFallbackStore.setState({
        mode: 'youtube',
        probing: false,
        sessionBannerVisible: false,
        activeTrackNotice: null,
        sessionRestoredNotice: 'YouTube playback restored',
    });
    const restoredHtml = renderToStaticMarkup(createElement(AndroidFallbackNotice, { variant: 'toast' }));
    assert.match(restoredHtml, /YouTube playback restored/);
});

test('web JioSaavn playback fails over from Vercel through Cloudflare to Render on play/error, aborts cleanly on pause/clear, and notices use bufferingSince + Why link on web only', async (t) => {
    const { usePlayerStore } = await server.ssrLoadModule('/web/src/stores/playerStore.ts');
    const { default: realGetStreamData } = await server.ssrLoadModule('/web/src/lib/modules/getStreamData.ts');
    const { PlaybackError } = await server.ssrLoadModule('/web/src/components/player/PlaybackError.tsx');
    const { SlowLoadingNotice } = await server.ssrLoadModule('/web/src/components/player/SlowLoadingNotice.tsx');
    const { MOBILE_APP_URL, MOBILE_APP_WHY_URL } = await server.ssrLoadModule('/web/src/utils/constants.ts');

    let nativePlatform = false;
    t.mock.method(Capacitor, 'isNativePlatform', () => nativePlatform);
    const origSyncExternalStore = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap));

    const prevResolver = globalThis.resolveTestStream;
    globalThis.resolveTestStream = realGetStreamData;
    const player = usePlayerStore.getState();
    const audio = playbackAudio;
    const origPlay = audio.play;
    const origPause = audio.pause;
    let mode = 'throw-primary';
    let attemptedSrcs = [];
    let pendingReject = null;
    let onPlayCalled = null;

    audio.play = function () {
        attemptedSrcs.push(this.src);
        onPlayCalled?.();
        if (mode === 'throw-primary' && this.src.includes('saavn.example.test')) {
            return Promise.reject(new Error('Primary audio unavailable'));
        }
        if (mode === 'media-error-primary' && this.src.includes('/api/jiosaavn/audio/')) {
            return Promise.reject(new Error('Worker audio unavailable'));
        }
        if (mode === 'media-error-primary' && this.src.includes('saavn.example.test')) {
            return new Promise(() => {
                queueMicrotask(() => {
                    this.error = { code: 2, message: 'Network error' };
                    this.dispatchEvent(new Event('error'));
                });
            });
        }
        if (mode === 'pending-pause') {
            return new Promise((_, reject) => { pendingReject = reject; });
        }
        this.error = null;
        this.paused = false;
        return Promise.resolve();
    };
    audio.pause = function () {
        this.paused = true;
        if (pendingReject) {
            const rej = pendingReject;
            pendingReject = null;
            const abortErr = new Error('play interrupted by pause');
            abortErr.name = 'AbortError';
            rej(abortErr);
        }
    };
    t.after(() => {
        globalThis.resolveTestStream = prevResolver;
        audio.play = origPlay;
        audio.pause = origPause;
        audio.error = null;
        player.clearQueue();
    });

    // 1. Primary play() rejection fails over to Cloudflare
    await player.playSong({ id: 'jiosaavn:saavn1', title: 'Test Song', author: 'Artist', type: 'song' });
    assert.deepEqual(attemptedSrcs, [
        'https://saavn.example.test/api/audio/saavn1',
        'https://m14u-api.sanpro.workers.dev/api/jiosaavn/audio/saavn1',
    ]);
    assert.equal(usePlayerStore.getState().error, null);

    // 2. Primary HTMLAudioElement 'error' event fails over to Render cleanly
    mode = 'media-error-primary';
    attemptedSrcs = [];
    await player.playSong({ id: 'jiosaavn:saavn2', title: 'Test Song 2', author: 'Artist', type: 'song' });
    assert.deepEqual(attemptedSrcs, [
        'https://saavn.example.test/api/audio/saavn2',
        'https://m14u-api.sanpro.workers.dev/api/jiosaavn/audio/saavn2',
        'https://m14u-jiosaavn.onrender.com/api/audio/saavn2',
    ]);
    assert.equal(usePlayerStore.getState().error, null);

    // 3. Pause during pending primary play() must NOT fail over to Render; subsequent resume() cleanly retries
    mode = 'pending-pause';
    attemptedSrcs = [];
    const playCalled = new Promise(resolve => { onPlayCalled = resolve; });
    const pendingPlay = player.playSong({ id: 'jiosaavn:saavn3', title: 'Test Song 3', author: 'Artist', type: 'song' });
    await playCalled;
    onPlayCalled = null;
    player.pause();
    await pendingPlay;
    assert.deepEqual(attemptedSrcs, ['https://saavn.example.test/api/audio/saavn3']);
    assert.equal(usePlayerStore.getState().error, null);
    assert.equal(usePlayerStore.getState().isBuffering, false);

    mode = 'succeed';
    attemptedSrcs = [];
    await player.resume();
    assert.deepEqual(attemptedSrcs, ['https://saavn.example.test/api/audio/saavn3']);
    assert.equal(usePlayerStore.getState().error, null);

    // 3b. clearQueue during pending primary play() cancels failover and never touches Render
    mode = 'pending-pause';
    attemptedSrcs = [];
    const clearPlayCalled = new Promise(resolve => { onPlayCalled = resolve; });
    const clearedPlay = player.playSong({ id: 'jiosaavn:saavn-clear', title: 'Clear Song', author: 'Artist', type: 'song' });
    await clearPlayCalled;
    onPlayCalled = null;
    player.clearQueue();
    await clearedPlay;
    assert.deepEqual(attemptedSrcs, ['https://saavn.example.test/api/audio/saavn-clear']);
    assert.equal(usePlayerStore.getState().error, null);
    assert.equal(usePlayerStore.getState().bufferingSince, null);

    // 3c. Mid-track errors retry from the next source in sequence
    mode = 'succeed';
    attemptedSrcs = [];
    await player.playSong({ id: 'jiosaavn:saavn4', title: 'Track 4', author: 'Artist', type: 'song' });
    audio.currentSrc = 'https://saavn.example.test/api/audio/saavn4';
    audio.error = { code: 2, message: 'Mid-stream drop' };
    audio.dispatchEvent(new Event('error'));
    assert.equal(usePlayerStore.getState().error, 'Network error - check your connection');

    attemptedSrcs = [];
    await player.retryPlayback();
    assert.deepEqual(attemptedSrcs, ['https://m14u-api.sanpro.workers.dev/api/jiosaavn/audio/saavn4']);
    assert.equal(usePlayerStore.getState().error, null);

    audio.error = { code: 2, message: 'Mid-stream drop' };
    audio.dispatchEvent(new Event('error'));
    attemptedSrcs = [];
    await player.retryPlayback();
    assert.deepEqual(attemptedSrcs, ['https://m14u-jiosaavn.onrender.com/api/audio/saavn4']);
    assert.equal(usePlayerStore.getState().error, null);

    // 3d. Selecting a new song resets bufferingSince so Track B does not inherit Track A's clock
    usePlayerStore.setState({ isBuffering: true, bufferingSince: 1_000 });
    await player.playSong({ id: 'jiosaavn:saavn5', title: 'Track 5', author: 'Artist', type: 'song' });
    assert.equal(usePlayerStore.getState().bufferingSince, null);
    mode = 'pending-pause';
    const track6Pending = player.playSong({ id: 'jiosaavn:saavn6', title: 'Track 6', author: 'Artist', type: 'song' });
    usePlayerStore.setState({ bufferingSince: 1_000 });
    const track7PlayCalled = new Promise(resolve => { onPlayCalled = resolve; });
    const track7Pending = player.playSong({ id: 'jiosaavn:saavn7', title: 'Track 7', author: 'Artist', type: 'song' });
    assert.ok((usePlayerStore.getState().bufferingSince ?? 0) > 1_000);
    await track7PlayCalled;
    onPlayCalled = null;
    player.clearQueue();
    await Promise.all([track6Pending, track7Pending]);

    // 3e. Overlapping resume() deadlines: older resume timer must NOT pause newer resume or set error
    mode = 'succeed';
    await player.playSong({ id: 'jiosaavn:saavn8', title: 'Track 8', author: 'Artist', type: 'song' });
    player.pause();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    t.after(() => t.mock.timers.reset());
    let resumeCount = 0;
    let firstResumeResolve = null;
    audio.play = function () {
        resumeCount++;
        if (resumeCount === 1) {
            return new Promise(resolve => { firstResumeResolve = resolve; });
        }
        this.paused = false;
        return Promise.resolve();
    };
    const r1 = player.resume();
    const r2 = player.resume();
    await r2;
    assert.equal(audio.paused, false);
    t.mock.timers.tick(45_000);
    await r1;
    firstResumeResolve?.();
    assert.equal(audio.paused, false);
    assert.equal(usePlayerStore.getState().error, null);

    // 3f. Render-first Retry gets 65s timeout (survives 15s cold start without timing out at 10s)
    t.mock.timers.reset();
    t.mock.timers.enable({ apis: ['setTimeout'] });
    audio.play = function () {
        if (this.src.includes('saavn.example.test')) {
            return Promise.reject(new Error('Primary audio unavailable'));
        }
        return origPlay.call(this);
    };
    await player.playSong({ id: 'jiosaavn:saavn9', title: 'Track 9', author: 'Artist', type: 'song' });
    assert.match(audio.src, /api\/jiosaavn\/audio\/saavn9$/);
    audio.error = { code: 2, message: 'Mid-stream drop' };
    audio.dispatchEvent(new Event('error'));
    assert.equal(usePlayerStore.getState().error, 'Network error - check your connection');

    attemptedSrcs = [];
    audio.play = function () {
        attemptedSrcs.push(this.src);
        return new Promise(resolve => {
            setTimeout(() => {
                this.paused = false;
                resolve();
            }, 15_000);
        });
    };
    const retryPromise = player.retryPlayback();
    // Allow resolveTrack/preferredStream microtasks to schedule the candidate timer
    for (let k = 0; k < 5; k++) await Promise.resolve();
    t.mock.timers.tick(10_500);
    // Still waiting on Render at 10.5s (no premature failover to Vercel)
    assert.deepEqual(attemptedSrcs, ['https://m14u-jiosaavn.onrender.com/api/audio/saavn9']);
    t.mock.timers.tick(5_000);
    await retryPromise;
    assert.deepEqual(attemptedSrcs, ['https://m14u-jiosaavn.onrender.com/api/audio/saavn9']);
    assert.equal(usePlayerStore.getState().error, null);
    t.mock.timers.reset();

    // 4. SlowLoadingNotice triggers naturally from bufferingSince (>4s) without forceSlow, showing status + web links on web only
    usePlayerStore.setState({
        isBuffering: true,
        bufferingSince: Date.now() - 5000,
        status: 'Audio source unavailable. Trying another server…',
        error: null,
    });
    const webSlowHtml = renderToStaticMarkup(createElement(SlowLoadingNotice, { variant: 'page' }));
    assert.match(webSlowHtml, /Trying another server/);
    assert.match(webSlowHtml, /playing hard to extract/);
    assert.ok(webSlowHtml.includes(MOBILE_APP_URL));
    assert.ok(webSlowHtml.includes(MOBILE_APP_WHY_URL));
    assert.match(webSlowHtml, />Why\?</);

    nativePlatform = true;
    const nativeSlowHtml = renderToStaticMarkup(createElement(SlowLoadingNotice, { variant: 'page' }));
    assert.match(nativeSlowHtml, /playing hard to extract/);
    assert.doesNotMatch(nativeSlowHtml, /M14U mobile app/);
    assert.doesNotMatch(nativeSlowHtml, />Why\?</);

    // 5. PlaybackError shows Why? link on web only
    usePlayerStore.setState({ error: 'This song is playing hard to extract — it took unusually long to load.', isBuffering: false });
    nativePlatform = false;
    const webErrHtml = renderToStaticMarkup(createElement(PlaybackError));
    assert.match(webErrHtml, /playing hard to extract/);
    assert.ok(webErrHtml.includes(MOBILE_APP_WHY_URL));
    assert.match(webErrHtml, />Why\?</);

    nativePlatform = true;
    const nativeErrHtml = renderToStaticMarkup(createElement(PlaybackError));
    assert.match(nativeErrHtml, /playing hard to extract/);
    assert.doesNotMatch(nativeErrHtml, />Why\?</);
});

test('Android APK update notice handles missing and outdated versions and remembers dismissal', async (t) => {
    const { AndroidAppUpdateNotice } = await server.ssrLoadModule('/web/src/components/layout/AndroidAppUpdateNotice.tsx');
    const { CatalogDialog } = await server.ssrLoadModule('/web/src/components/layout/CatalogDialog.tsx');
    const { useAndroidAppUpdateStore } = await server.ssrLoadModule('/web/src/stores/androidAppUpdateStore.ts');
    const { DEFAULT_V2_CAPABILITIES } = await server.ssrLoadModule('/web/src/lib/utils/platform.ts');
    const previousWindow = globalThis.window;
    const previousStorage = Object.getOwnPropertyDescriptor(globalThis, 'sessionStorage');
    const previousDialog = useCatalogStore.getState().dialog;
    const storage = new Map();
    globalThis.window = {};
    Object.defineProperty(globalThis, 'sessionStorage', {
        configurable: true,
        value: { setItem: (key, value) => storage.set(key, value) },
    });
    t.after(() => {
        globalThis.window = previousWindow;
        if (previousStorage) Object.defineProperty(globalThis, 'sessionStorage', previousStorage);
        else delete globalThis.sessionStorage;
        useAndroidAppUpdateStore.setState({ dismissed: false });
        useCatalogStore.setState({ dialog: previousDialog });
    });

    let native = false;
    t.mock.method(Capacitor, 'isNativePlatform', () => native);
    t.mock.method(Capacitor, 'getPlatform', () => native ? 'android' : 'web');
    const originalSubscribe = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, snapshot) => originalSubscribe(sub, snapshot, snapshot));

    const current = { ...DEFAULT_V2_CAPABILITIES, versionCode: 7, versionName: '2.0.0' };
    const old = { ...DEFAULT_V2_CAPABILITIES, versionCode: 6 };
    const notice = capabilities => renderToStaticMarkup(createElement(AndroidAppUpdateNotice, { capabilities }));
    const assertLinks = html => {
        assert.match(html, /href="https:\/\/apps\.obtainium\.imranr\.dev\/redirect\?r=obtainium:\/\/add\/https:\/\/github\.com\/devsanthoshmk\/m14u-workers-v4" target="_blank" rel="noopener noreferrer"/);
        assert.match(html, /href="https:\/\/github\.com\/devsanthoshmk\/m14u-workers-v4\/releases\/latest\/download\/m14u\.apk" target="_blank" rel="noopener noreferrer"/);
    };

    assert.equal(notice(old), '');
    native = true;
    assert.equal(notice(null), '');
    assert.equal(notice(current), '');
    assertLinks(notice(DEFAULT_V2_CAPABILITIES));
    assertLinks(notice(old));
    assert.match(notice(old), /aria-label="Dismiss Android app update"/);

    registerConsoleAPI();
    window.m14u.androidUpdate.dismiss();
    assert.equal(notice(old), '');
    assert.equal(storage.get('m14u-android-update-dismissed-7'), '1');

    useCatalogStore.setState({ dialog: 'settings' });
    const settings = renderToStaticMarkup(createElement(CatalogDialog, { androidCapabilities: current }));
    assert.match(settings, /Android App Updates/);
    assert.match(settings, /Installed version: 2\.0\.0 \(build 7\)/);
    assertLinks(settings);
});

test('Android Settings reports unavailable YouTube and the current JioSaavn fallback setting', async (t) => {
    const { CatalogDialog } = await server.ssrLoadModule('/web/src/components/layout/CatalogDialog.tsx');
    const { DEFAULT_V2_CAPABILITIES } = await server.ssrLoadModule('/web/src/lib/utils/platform.ts');
    const { useSaavnFallbackStore } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');
    const previousDialog = useCatalogStore.getState().dialog;
    const enabled = useSaavnFallbackStore.getState().enabled;
    t.after(() => {
        useCatalogStore.setState({ dialog: previousDialog });
        useSaavnFallbackStore.setState({ enabled });
    });

    t.mock.method(Capacitor, 'isNativePlatform', () => true);
    t.mock.method(Capacitor, 'getPlatform', () => 'android');
    const originalSubscribe = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, snapshot) => originalSubscribe(sub, snapshot, snapshot));
    useCatalogStore.setState({ dialog: 'settings' });
    const settings = androidCapabilities => renderToStaticMarkup(createElement(CatalogDialog, { androidCapabilities }));

    useSaavnFallbackStore.setState({ enabled: false });
    assert.match(settings(DEFAULT_V2_CAPABILITIES), /YouTube resolver unavailable\.<\/span>/);
    useSaavnFallbackStore.setState({ enabled: true });
    assert.match(settings(DEFAULT_V2_CAPABILITIES), /YouTube resolver unavailable\. JioSaavn fallback is enabled\./);
    assert.match(settings({ ...DEFAULT_V2_CAPABILITIES, nativeYouTube: true }), /Native signed resolver/);
});

test('browser audio compatibility check warns on incompatible web browsers, blocks unplayable formats cleanly, and never misclassifies other errors', async (t) => {
    const {
        BROWSER_UNSUPPORTED_PLAYBACK_ERROR,
        canBrowserPlayAudioStream,
        getBrowserAudioCompatibility,
        isBrowserUnsupportedPlaybackError,
    } = await server.ssrLoadModule('/web/src/lib/utils/browserAudioSupport.ts');
    const { usePlayerStore } = await server.ssrLoadModule('/web/src/stores/playerStore.ts');
    const { BrowserCompatibilityNotice } = await server.ssrLoadModule('/web/src/components/player/BrowserCompatibilityNotice.tsx');
    const { PlaybackError } = await server.ssrLoadModule('/web/src/components/player/PlaybackError.tsx');
    const { MOBILE_APP_URL } = await server.ssrLoadModule('/web/src/utils/constants.ts');

    let nativePlatform = false;
    t.mock.method(Capacitor, 'isNativePlatform', () => nativePlatform);
    const origSyncExternalStore = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap));

    // 1. Probe helper distinguishes missing AAC-LC support even when bare audio/mp4 returns 'maybe'
    const noAacProbe = (mime) => {
        if (mime === 'audio/mp4') return 'maybe';
        if (mime === 'audio/mpeg') return 'probably';
        return '';
    };
    const incompatible = getBrowserAudioCompatibility(noAacProbe);
    assert.equal(incompatible.canProbe, true);
    assert.equal(incompatible.aacMp4, false);
    assert.equal(incompatible.mp3, true);
    assert.equal(incompatible.supported, false);
    assert.equal(canBrowserPlayAudioStream({ type: 'audio/mp4', encoding: 'aac' }, noAacProbe), false);
    assert.equal(canBrowserPlayAudioStream({ type: 'audio/mpeg', encoding: 'mp3' }, noAacProbe), true);

    const aacProbe = (mime) => (mime.includes('mp4a.40.2') || mime === 'audio/mpeg' ? 'probably' : '');
    const compatible = getBrowserAudioCompatibility(aacProbe);
    assert.equal(compatible.supported, true);
    assert.equal(compatible.aacMp4, true);
    assert.equal(canBrowserPlayAudioStream({ type: 'audio/mp4', encoding: 'aac' }, aacProbe), true);

    // 2. Startup compatibility banner shows on web when incompatible, never on compatible web or native Android
    const incompatibleBanner = renderToStaticMarkup(createElement(BrowserCompatibilityNotice, { compatibility: incompatible }));
    assert.match(incompatibleBanner, /not compatible with audio playback/i);
    assert.match(incompatibleBanner, /search and browse songs/i);
    assert.match(incompatibleBanner, /Install App/);
    assert.ok(incompatibleBanner.includes(MOBILE_APP_URL));

    assert.equal(renderToStaticMarkup(createElement(BrowserCompatibilityNotice, { compatibility: compatible })), '');
    nativePlatform = true;
    assert.equal(renderToStaticMarkup(createElement(BrowserCompatibilityNotice, { compatibility: incompatible })), '');
    nativePlatform = false;

    // 3. playSong fails with exact browser unsupported error when browser rejects stream format, without touching audio.play
    const player = usePlayerStore.getState();
    const audio = playbackAudio;
    const prevResolver = globalThis.resolveTestStream;
    const origPlay = audio.play;
    const origCanPlayType = audio.canPlayType;
    let attemptedPlay = 0;

    t.after(() => {
        globalThis.resolveTestStream = prevResolver;
        audio.play = origPlay;
        if (origCanPlayType) audio.canPlayType = origCanPlayType;
        else delete audio.canPlayType;
        audio.error = null;
        player.clearQueue();
    });

    audio.play = function () {
        attemptedPlay++;
        this.paused = false;
        return Promise.resolve();
    };
    audio.canPlayType = noAacProbe;
    globalThis.resolveTestStream = async (id) => ({
        title: id,
        adaptiveFormats: [
            { url: 'https://saavn.example.test/api/audio/saavn-noaac', type: 'audio/mp4', bitrate: '320000', encoding: 'aac' },
            { url: 'https://m14u-jiosaavn.onrender.com/api/audio/saavn-noaac', type: 'audio/mp4', bitrate: '160000', encoding: 'aac' },
        ],
    });

    await player.playSong({ id: 'jiosaavn:saavn-noaac', title: 'No AAC', author: 'Artist', type: 'song' });
    assert.equal(attemptedPlay, 0);
    assert.equal(usePlayerStore.getState().error, BROWSER_UNSUPPORTED_PLAYBACK_ERROR);
    assert.equal(isBrowserUnsupportedPlaybackError(usePlayerStore.getState().error), true);

    const unsupportedErrHtml = renderToStaticMarkup(createElement(PlaybackError));
    assert.match(unsupportedErrHtml, /This browser is not supported for audio playback/);
    assert.match(unsupportedErrHtml, /Install M14U app/);
    assert.doesNotMatch(unsupportedErrHtml, />Retry</);

    // 4. Open Audio MP3 still plays in a MP3-capable / AAC-less browser, while compatible browsers never get browser-unsupported for runtime code 4 or network errors
    globalThis.resolveTestStream = async () => ({
        title: 'MP3 Track',
        adaptiveFormats: [
            { url: 'https://open.example.test/track.mp3', type: 'audio/mpeg', bitrate: '128000', encoding: 'mp3' },
        ],
    });
    await player.playSong({ id: 'audius:mp3track', title: 'MP3 Track', author: 'Artist', type: 'song' });
    assert.equal(attemptedPlay, 1);
    assert.equal(usePlayerStore.getState().error, null);

    audio.canPlayType = aacProbe;
    audio.play = function () {
        return new Promise(() => {
            queueMicrotask(() => {
                this.error = { code: 4, message: 'HTTP 404' };
                this.dispatchEvent(new Event('error'));
            });
        });
    };
    globalThis.resolveTestStream = async () => ({
        title: 'Broken Stream',
        adaptiveFormats: [
            { url: 'https://saavn.example.test/api/audio/broken', type: 'audio/mp4', bitrate: '320000', encoding: 'aac' },
        ],
    });
    await player.playSong({ id: 'jiosaavn:broken', title: 'Broken Stream', author: 'Artist', type: 'song' });
    assert.equal(usePlayerStore.getState().error, 'Unsupported format');
    assert.equal(isBrowserUnsupportedPlaybackError(usePlayerStore.getState().error), false);

    const genericErrHtml = renderToStaticMarkup(createElement(PlaybackError));
    assert.match(genericErrHtml, /Unsupported format/);
    assert.match(genericErrHtml, />Retry</);
});

test('UI search cleanup and blank helpers preserve console search ownership across lanes', async (t) => {
    useCatalogStore.getState().choose('open-audio');
    globalThis.window = {};
    t.after(() => {
        useSearchStore.getState().clearSearch();
        useListeningPreferences.getState().setLanguages([]);
        useCatalogStore.getState().choose('jiosaavn');
        usePlayerStore.getState().clearQueue();
        delete globalThis.window;
    });

    registerConsoleAPI();
    const api = window.m14u;
    const consoleTrack = { id: 'audius:console-1', title: 'Console Track', author: 'Console Artist', type: 'song' };
    const altTrack = { id: 'jiosaavn:alt-1', title: 'Alt Track', author: 'Alt Artist', type: 'song' };
    const requests = [];

    t.mock.method(globalThis, 'fetch', async (url, init = {}) => {
        const str = String(url);
        if (str.includes('/api/search-suggestions')) {
            return new Promise((resolve) => {
                requests.push({ kind: 'suggest', signal: init.signal, resolve });
            });
        }
        return Response.json([consoleTrack]);
    });

    // 1. Console search populates results; blank UI search and clearUiSearch preserve console state
    const consoleResults = await api.search('believer');
    assert.equal(consoleResults.length, 1);
    assert.equal(useSearchStore.getState().searchOwner, 'console');
    useSearchStore.setState({
        discovery: { song: { title: 'Seed', author: 'Artist' }, alternatives: [altTrack], loading: false },
    });

    await searchWithResults('', 'all', { source: 'ui' });
    useSearchStore.getState().clearUiSearch();
    assert.equal(useSearchStore.getState().searchOwner, 'console');
    assert.equal(useSearchStore.getState().query, 'believer');
    assert.equal(useSearchStore.getState().results.length, 1);

    const prevResolver = globalThis.resolveTestStream;
    t.after(() => { globalThis.resolveTestStream = prevResolver; });
    globalThis.resolveTestStream = async () => ({
        title: 'Console Audio',
        adaptiveFormats: [{ url: 'https://open.example.test/console.mp3', type: 'audio/mpeg', bitrate: 128000 }],
    });

    await api.playSearchResult(0);
    assert.equal(usePlayerStore.getState().currentSong?.id, consoleTrack.id);
    await api.playAlternative(0);
    assert.equal(usePlayerStore.getState().currentSong?.id, altTrack.id);

    // 2. Concurrent UI search + UI/console suggestions: blank UI search (clearUiSearchLane) preserves UI suggestions
    const pendingUiSuggest = getSuggestionsWithResults('ui', { source: 'ui' });
    await searchWithResults('ui-temp', 'all', { source: 'ui' });
    assert.equal(useSearchStore.getState().searchOwner, 'ui');
    assert.equal(useSearchStore.getState().suggestionsOwner, 'ui');
    await searchWithResults('', 'all', { source: 'ui' });
    assert.equal(requests[0].signal.aborted, false);
    assert.equal(useSearchStore.getState().searchOwner, null);
    assert.equal(useSearchStore.getState().suggestionsOwner, 'ui');
    requests[0].resolve(Response.json(['ui suggestion']));
    await pendingUiSuggest;
    assert.deepEqual(useSearchStore.getState().suggestions, ['ui suggestion']);

    requests.length = 0;
    const pendingConsoleSuggest = getSuggestionsWithResults('con', { source: 'console' });
    await searchWithResults('ui-query', 'all', { source: 'ui' });
    const genBeforeClear = useSearchStore.getState().searchGeneration;
    assert.equal(useSearchStore.getState().searchOwner, 'ui');
    assert.equal(useSearchStore.getState().suggestionsOwner, 'console');

    await getSuggestionsWithResults('', { source: 'ui' });
    useSearchStore.getState().clearUiSearch();
    assert.equal(requests[0].signal.aborted, false);
    assert.equal(useSearchStore.getState().searchOwner, null);
    assert.equal(useSearchStore.getState().suggestionsOwner, 'console');
    assert.ok(useSearchStore.getState().searchGeneration > genBeforeClear);

    requests[0].resolve(Response.json(['console suggestion']));
    await pendingConsoleSuggest;
    assert.deepEqual(useSearchStore.getState().suggestions, ['console suggestion']);

    // 2b. Global clearSearch clears uiDebounce and both owners
    useSearchStore.getState().setUiDebounce('lofi', useSearchStore.getState().searchGeneration);
    assert.deepEqual(useSearchStore.getState().uiDebounce, {
        term: 'lofi',
        generation: useSearchStore.getState().searchGeneration,
    });
    useSearchStore.getState().clearSearch();
    assert.equal(useSearchStore.getState().uiDebounce, null);
    assert.equal(useSearchStore.getState().searchOwner, null);
    assert.equal(useSearchStore.getState().suggestionsOwner, null);

    // 3. Preference change preserves active searchOwner and resets suggestionsOwner; global clearSearch resets both
    await searchWithResults('tamil hits', 'all', { source: 'ui' });
    assert.equal(useSearchStore.getState().searchOwner, 'ui');
    useListeningPreferences.getState().setLanguages(['tamil']);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(useSearchStore.getState().searchOwner, 'ui');
    assert.equal(useSearchStore.getState().suggestionsOwner, null);

    // 4. Console takeover increments searchGeneration even when console already owns the lane
    await api.search('first-console');
    const genConsole1 = useSearchStore.getState().searchGeneration;
    await api.search('second-console');
    const genConsole2 = useSearchStore.getState().searchGeneration;
    assert.equal(useSearchStore.getState().searchOwner, 'console');
    assert.ok(genConsole2 > genConsole1);

    useSearchStore.getState().clearSearch();
    assert.equal(useSearchStore.getState().searchOwner, null);
    assert.equal(useSearchStore.getState().suggestionsOwner, null);
    assert.deepEqual(useSearchStore.getState().results, []);
});

test('Console searchMore logs continuation failures and retries the console-owned page', async t => {
    t.mock.method(Capacitor, 'isNativePlatform', () => true);
    globalThis.window = {};
    const state = useSearchStore.getState;
    const first = { id: 'aaaaaaa0001', title: 'First song', author: 'Singer', type: 'song' };
    const second = { ...first, id: 'aaaaaaa0002', title: 'Second song' };
    const token = 'provider+/=next';
    t.mock.method(console, 'log', () => {});
    registerConsoleAPI();
    const api = window.m14u;
    t.after(() => {
        api.clearErrors();
        state().clearSearch();
        delete globalThis.window;
    });

    const cursors = [];
    t.mock.method(globalThis, 'fetch', async input => {
        const cursor = new URL(input, 'https://catalog.test').searchParams.get('cursor');
        cursors.push(cursor);
        if (!cursor) return Response.json({ items: [first], nextCursor: token, completeness: 'unknown' });
        if (cursors.length === 3) return new Response(null, { status: 503 });
        return Response.json({ items: [first, second], nextCursor: null, completeness: 'complete' });
    });

    await state().search('UI search', 'song', { source: 'ui' });
    await api.searchMore();
    assert.deepEqual(cursors, [null]);

    assert.ok(api.help().includes('searchMore()'));
    assert.deepEqual((await api.search('Console search', 'song')).map(item => item.id), [first.id]);
    const cursor = state().nextCursor;
    assert.ok(cursor);
    await assert.rejects(api.searchMore(), /could not load more results for "Console search"/);
    assert.equal(api.lastError().name, 'searchMore');
    assert.equal(state().nextCursor, cursor);
    assert.deepEqual(state().results.map(item => item.id), [first.id]);

    await api.searchMore();
    assert.deepEqual(state().results.map(item => item.id), [first.id, second.id]);
    assert.equal(state().nextCursor, null);
    await api.searchMore();
    assert.deepEqual(cursors, [null, null, token, token]);
});

test('home discovery loaders distinguish fallback/aborts from cacheable successes', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => true);
    const requestedUrls = [];
    const seed = { id: 'dQw4w9WgXcQ', title: 'Seed', author: 'Artist', type: 'song' };
    const fallbackPage = {
        items: [{ id: '12345678901', title: 'Fallback', author: 'Artist', type: 'song' }],
        nextCursor: null,
        completeness: 'complete',
    };

    // 1. Aborted upNext never enters Step 2 fallback search (both rejection and empty-result abort cases)
    const abortOnReject = new AbortController();
    t.mock.method(globalThis, 'fetch', async (url) => {
        requestedUrls.push(String(url));
        if (String(url).includes('/api/up-next')) {
            abortOnReject.abort();
            throw new DOMException('Aborted', 'AbortError');
        }
        return Response.json([]);
    });

    const abortedRes = await getAndroidRecommendations(seed, [], abortOnReject.signal);
    assert.equal(abortedRes.ok, false);
    assert.equal(requestedUrls.length, 1);

    requestedUrls.length = 0;
    const abortOnEmpty = new AbortController();
    t.mock.method(globalThis, 'fetch', async (url) => {
        requestedUrls.push(String(url));
        if (String(url).includes('/api/up-next')) {
            abortOnEmpty.abort();
            return Response.json([]);
        }
        return Response.json(fallbackPage);
    });

    const abortedEmptyRes = await getAndroidRecommendations(seed, [], abortOnEmpty.signal);
    assert.equal(abortedEmptyRes.ok, false);
    assert.equal(requestedUrls.length, 1);

    // 2. Non-aborted Android fallback returning tracks is cacheable (ok: true)
    t.mock.method(globalThis, 'fetch', async (url) => {
        if (String(url).includes('/api/up-next')) return Response.json([]);
        assert.equal(new URL(url, 'https://catalog.test').pathname, '/api/music/search');
        return Response.json(fallbackPage);
    });
    const fallbackOk = await getAndroidRecommendations(seed, []);
    assert.equal(fallbackOk.ok, true);
    assert.equal(fallbackOk.tracks.length, 1);

    // 3. Open Audio returns ok: false with fallback tracks on failure, ok: true on valid discovery
    t.mock.method(globalThis, 'fetch', async () => { throw new Error('offline'); });
    const openFail = await getOpenAudioFeatured();
    assert.equal(openFail.ok, false);
    assert.deepEqual(openFail.tracks, FALLBACK_OPEN_TRACKS);

    const openTrack = { id: 'audius:open-1', title: 'Open Track', author: 'Indie', type: 'song' };
    t.mock.method(globalThis, 'fetch', async () => Response.json({ openCatalog: true, tracks: [openTrack] }));
    const openOk = await getOpenAudioFeatured();
    assert.equal(openOk.ok, true);
    assert.deepEqual(openOk.tracks, [openTrack]);
});

test('uiStore and console API support homeFilters and mutually exclusive History panel', async (t) => {
    const { useUIStore } = await server.ssrLoadModule('/web/src/stores/uiStore.ts');
    globalThis.window = {};
    t.after(() => {
        useUIStore.getState().clearHomeFilters();
        useUIStore.getState().setQueueOpen(false);
        useUIStore.getState().setLyricsOpen(false);
        useUIStore.getState().setHistoryOpen(false);
        delete globalThis.window;
    });
    registerConsoleAPI();
    const api = window.m14u;

    assert.deepEqual(api.homeFilters(['liked', 'trending', 'liked']), ['liked', 'trending']);
    assert.deepEqual(api.homeFilters(), ['liked', 'trending']);
    assert.throws(() => api.homeFilters(['mood']), /Unknown home filter/);
    assert.deepEqual(api.homeFilters([]), []);

    api.panels.openHistory();
    assert.equal(useUIStore.getState().isHistoryOpen, true);
    assert.equal(useUIStore.getState().isQueueOpen, false);
    assert.equal(useUIStore.getState().isLyricsOpen, false);

    api.panels.openQueue();
    assert.equal(useUIStore.getState().isQueueOpen, true);
    assert.equal(useUIStore.getState().isHistoryOpen, false);

    api.panels.toggleHistory();
    assert.equal(useUIStore.getState().isHistoryOpen, true);
    assert.equal(useUIStore.getState().isQueueOpen, false);
    api.panels.closeHistory();
    assert.equal(useUIStore.getState().isHistoryOpen, false);

    const helpCmds = api.help();
    assert.equal(helpCmds.includes('homeFilters(filters?)'), true);
    assert.equal(helpCmds.includes('panels.toggleHistory()'), true);
    assert.equal(helpCmds.includes('panels.openHistory()'), true);
    assert.equal(helpCmds.includes('panels.closeHistory()'), true);
});

test('MobileNav renders 3-action floating capsule (Home, Explore, Library) and separate More circle without mic', async () => {
    const { MemoryRouter } = await import('react-router-dom');
    const { MobileNav } = await server.ssrLoadModule('/web/src/components/layout/MobileNav.tsx');
    const origSyncExternalStore = React.useSyncExternalStore;
    const html = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(MobileNav)),
    );
    void origSyncExternalStore;
    assert.match(html, /aria-label="Mobile navigation"/);
    assert.match(html, /aria-label="Home"/);
    assert.match(html, /aria-label="Explore"/);
    assert.match(html, /aria-label="Library"/);
    assert.match(html, /aria-label="More"/);
    assert.doesNotMatch(html, /microphone|voice search/i);
});

test('boot-registered music commands use the active catalog and return typed entities without changing legacy list state', async t => {
    globalThis.window = {};
    t.after(() => { delete globalThis.window; useCatalogStore.getState().choose('jiosaavn'); });
    registerConsoleAPI();
    const api = window.m14u;
    const legacyList = api.state.list();
    useCatalogStore.getState().choose('jiosaavn');
    const fetch = t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input);
        assert.equal(url.pathname, '/api/search/artists');
        assert.equal(url.searchParams.get('query'), 'singer');
        return Response.json({
            success: true,
            data: { results: [{ id: 'artist1', name: 'Singer' }] },
            meta: { pagination: { hasMore: false, total: 1 } },
        });
    });
    const result = await api.music.search({ kind: 'artist', query: 'singer' });
    assert.equal(result.ok, true, JSON.stringify(result));
    assert.deepEqual(result.data.items[0].entity.ref, { kind: 'artist', provider: 'jiosaavn', id: 'artist1' });
    assert.deepEqual(result.data.items[0].cover, { kind: 'image', shape: 'round', url: null });
    assert.equal(api.state.list(), legacyList);
    useCatalogStore.getState().choose('open-audio');
    assert.equal((await api.music.search({ kind: 'artist', query: 'singer' })).error.code, 'unsupported');
    assert.equal(fetch.mock.callCount(), 1);
    assert.equal(api.lastError().name, 'music.search');
});

test('Home collection console commands load real detail, page covers twice at most, and keep playing rows in source order', async t => {
    globalThis.window = {};
    t.after(() => { delete globalThis.window; useCatalogStore.getState().choose('jiosaavn'); });
    useCatalogStore.getState().choose('jiosaavn');
    registerConsoleAPI();
    const { music } = window.m14u;
    const requests = [];
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input);
        requests.push(url);
        assert.equal(url.pathname, '/api/playlists');
        assert.equal(url.searchParams.get('id'), 'fixture-home');
        const page = Number(url.searchParams.get('page'));
        const songs = (page === 0 ? ['a', 'a'] : ['b', 'c']).map(id => ({ id, name: id }));
        return Response.json({ success: true, data: { id: 'fixture-home', name: 'Home collection', songs },
            meta: { pagination: { hasMore: true, nextPage: page + 1, total: 25 } } });
    });
    const ref = { provider: 'jiosaavn', kind: 'playlist', id: 'fixture-home' };
    const cover = await music.homeCover(ref);
    assert.equal(cover.ok, true);
    assert.deepEqual(cover.data.slots.map(slot => slot.ref.id), ['a', 'a', 'b', 'c']);
    assert.deepEqual(requests.map(url => url.searchParams.get('limit')), ['4', '4']);
    const details = await music.homeDetails({ kind: 'provider', ref });
    assert.equal(details.ok, true);
    assert.deepEqual(details.data.tracks.map(song => song.ref.id), ['a', 'a']);
    assert.ok(details.data.nextCursor);
    const page = await music.tracks(ref, { cursor: details.data.nextCursor });
    assert.equal(page.ok, true);
    const queue = t.mock.method(usePlayerStore.getState(), 'setQueue', async () => {});
    const played = await music.playTracks([...details.data.tracks, ...page.data.items], 2);
    assert.equal(played.ok, true, JSON.stringify(played));
    const [rows, index] = queue.mock.calls[0].arguments;
    assert.equal(index, 2);
    assert.deepEqual(rows.map(song => song.id), ['jiosaavn:a', 'jiosaavn:a', 'jiosaavn:b', 'jiosaavn:c']);
});

test('audio quality console, Settings and persisted UI state share one preference', async (t) => {
    const originalSubscribe = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, snapshot) => originalSubscribe(sub, snapshot, snapshot));
    const previousPlayer = usePlayerStore.getState();
    const previousDialog = useCatalogStore.getState().dialog;
    const stored = new Map();
    t.mock.method(localStorage, 'getItem', key => stored.get(key) ?? null);
    t.mock.method(localStorage, 'setItem', (key, value) => stored.set(key, value));
    const previousWindow = globalThis.window;
    globalThis.window = {};
    registerConsoleAPI();
    const api = window.m14u;
    t.after(() => {
        api.audioQuality('auto');
        usePlayerStore.setState(previousPlayer);
        useCatalogStore.setState({ dialog: previousDialog });
        globalThis.window = previousWindow;
    });

    assert.equal(api.audioQuality(), 'auto');
    assert.equal(api.audioQuality('160'), '160');
    assert.equal(api.state.ui().audioQuality, '160');
    assert.throws(() => api.audioQuality('128'), /Audio quality must be/);

    const { useUIStore } = await server.ssrLoadModule('/web/src/stores/uiStore.ts');
    await useUIStore.persist.rehydrate();
    assert.equal(useUIStore.getState().audioQuality, '160');
    useCatalogStore.getState().openSettings();
    const { CatalogDialog } = await server.ssrLoadModule('/web/src/components/layout/CatalogDialog.tsx');
    const settings = renderToStaticMarkup(createElement(CatalogDialog, { androidCapabilities: null }));
    assert.match(settings, /Audio Quality/);
    assert.match(settings, /<option value="160" selected="">160 kbps<\/option>/);

    const { MemoryRouter } = await import('react-router-dom');
    const { NowPlayingPage } = await server.ssrLoadModule('/web/src/pages/NowPlayingPage.tsx');
    usePlayerStore.setState({
        currentSong: { id: 'youtube1234', title: 'Track', author: 'Artist', type: 'song' },
        playbackTrackId: 'jiosaavn:abc123',
        activeAudioQuality: 'auto',
        audioQualityAutoFallback: true,
    });
    const nowPlaying = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/now-playing'] },
        createElement(NowPlayingPage)));
    assert.match(nowPlaying, /aria-label="Stereo Audio"/);
    assert.match(nowPlaying, /JioSaavn Fallback · Auto/);

    const { AudioQualitySelect } = await server.ssrLoadModule('/web/src/components/player/AudioQualitySelect.tsx');
    const playbackSelector = renderToStaticMarkup(createElement(AudioQualitySelect, {
        activeQuality: usePlayerStore.getState().activeAudioQuality,
        autoFallback: usePlayerStore.getState().audioQualityAutoFallback,
    }));
    assert.match(playbackSelector, /Playing quality<\/span><span[^>]*>Auto<\/span>/);
    assert.match(playbackSelector, /Playing in Auto\. Your quality preference is still saved\./);
    assert.match(playbackSelector, /<option value="160" selected="">160 kbps<\/option>/);
    assert.doesNotMatch(settings, /Playing quality|Playing in Auto/);
});

test('theme console uses the store and reports explicit and resolved preferences', t => {
    const oldDocument = globalThis.document;
    globalThis.document = {
        documentElement: { dataset: {}, classList: { toggle() {} }, style: {} },
        querySelector: () => null,
    };
    globalThis.window = { matchMedia: () => ({ matches: true }) };
    registerConsoleAPI();
    const api = window.m14u;
    t.after(() => {
        api.theme('system');
        delete globalThis.window;
        globalThis.document = oldDocument;
    });
    assert.deepEqual(api.theme('system'), { preference: 'system', resolved: 'dark' });
    assert.deepEqual(api.toggleTheme(), { preference: 'light', resolved: 'light' });
    assert.deepEqual(api.theme('dark'), { preference: 'dark', resolved: 'dark' });
    assert.throws(() => api.theme('other'), /Theme must be/);
});

test('Home song references and generated mix reuse current catalog and actual recent history', async t => {
    globalThis.window = {};
    const history = usePlayerStore.getState().listeningHistory;
    t.after(() => {
        delete globalThis.window;
        delete globalThis.indexedDB;
        useCatalogStore.getState().choose('jiosaavn');
        usePlayerStore.setState({ listeningHistory: history });
    });
    let stored;
    globalThis.indexedDB = {
        open() {
            const request = {
                result: { transaction() {
                    const tx = { objectStore() {
                        return {
                            get() {
                                const read = { result: stored };
                                queueMicrotask(() => { read.onsuccess(); tx.oncomplete(); });
                                return read;
                            },
                            put(snapshot) { stored = structuredClone(snapshot); },
                        };
                    } };
                    return tx;
                } },
            };
            queueMicrotask(() => request.onsuccess());
            return request;
        },
    };
    const row = id => ({ song: { id, title: id, author: 'Artist', authorId: '', duration: '2:00', type: 'song' } });
    usePlayerStore.setState({ listeningHistory: [
        row('jiosaavn:new'), row('abcdef12345'), row('jiosaavn:new'), row('jiosaavn:old'),
    ] });
    useCatalogStore.getState().choose('jiosaavn');
    registerConsoleAPI();
    const { music } = window.m14u;
    assert.deepEqual(await music.homeSongRef(row('jiosaavn:new').song), { provider: 'jiosaavn', kind: 'song', id: 'new' });
    assert.equal(await music.homeSongRef(row('abcdef12345').song), null);
    const result = await music.homeSection('mixes');
    assert.equal(result.ok, true, JSON.stringify(result));
    const [mix] = result.data;
    assert.equal(mix.generated, true);
    assert.deepEqual(mix.tracks.map(song => song.ref.id), ['new', 'old']);
    const detail = await music.homeDetails({ kind: 'mix', id: mix.id });
    assert.deepEqual(detail.data.tracks, mix.tracks);
    assert.deepEqual(detail.data.occurrences, []);
    useCatalogStore.getState().choose('open-audio');
    assert.deepEqual((await music.homeSection('mixes')).data, []);
    assert.equal((await music.homeSection('moods')).error.code, 'unsupported');
    const { appUserPlaylists } = await server.ssrLoadModule('/web/src/services/music/appCollections.ts');
    const observed = [];
    const stop = appUserPlaylists.subscribe(() => observed.push(appUserPlaylists.revision()));
    t.after(stop);
    const created = await music.createPlaylist('Local only');
    assert.equal(created.ok, true);
    assert.equal((await music.editPlaylist(created.data.id, { kind: 'rename', name: 'New name' })).ok, true);
    assert.equal((await music.homeSection('userPlaylists')).data[0].name, 'New name');
    assert.equal(observed.length, 2);
    assert.equal(observed[1], observed[0] + 1);

});


test('CollectionArtwork preserves round artists and 2x2 row-major collage slots without leaking metadata artwork', async () => {
    const { CollectionArtwork } = await server.ssrLoadModule('/web/src/components/home/CollectionArtwork.tsx');
    const roundHtml = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: { kind: 'image', shape: 'round', url: 'https://example.test/artist.jpg' },
        seed: 'artist-1',
        alt: 'Nadia Sen',
    }));
    assert.match(roundHtml, /rounded-full/);
    assert.match(roundHtml, /artist\.jpg/);

    const collageHtml = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: {
            kind: 'collage',
            shape: 'square',
            slots: [
                { state: 'track', ref: { provider: 'jiosaavn', kind: 'song', id: 's1' }, url: 'https://example.test/c1.jpg' },
                { state: 'track', ref: { provider: 'jiosaavn', kind: 'song', id: 's2' }, url: 'https://example.test/c2.jpg' },
                { state: 'pending' },
                { state: 'empty' },
            ],
        },
        seed: 'pl-1',
    }));
    assert.match(collageHtml, /grid-cols-2 grid-rows-2/);
    assert.equal(collageHtml.match(/c1\.jpg/g)?.length, 1);
    assert.equal(collageHtml.match(/c2\.jpg/g)?.length, 1);
    assert.match(collageHtml, /animate-pulse/);
    assert.doesNotMatch(collageHtml, /metadata-leak/);
});

test('YouTube playlist presentation keeps the provider cover when available', async () => {
    const { entityArtwork } = await server.ssrLoadModule('/web/src/services/music/artwork.ts');
    const { normalizeEntity } = await server.ssrLoadModule('/web/src/services/music/normalize.ts');
    const url = 'https://i.ytimg.com/playlist-cover.jpg';
    const playlist = normalizeEntity('youtube', 'playlist', { id: 'PLfixture', name: 'Pop playlist', img: url });
    assert.deepEqual(entityArtwork(playlist), { kind: 'image', shape: 'square', url });
    assert.equal(entityArtwork({ ...playlist, artwork: null }).kind, 'collage');
});

test('Home browse follows the active catalog and searches missing mood and genre lanes', async (t) => {
    const { loadHomeBrowseSections, homeSectionLoaders } = await server.ssrLoadModule('/web/src/services/music/homeCollections.ts');
    const { useCatalogStore } = await server.ssrLoadModule('/web/src/stores/catalogStore.ts');
    const { useSaavnFallbackStore } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');
    const {
        setJioSaavnDiscoveryReleaseApprovalForTest,
        resetJioSaavnDiscoveryGateForTest,
        resetJioSaavnVersionCacheForTest,
    } = await server.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
    const catalog = useCatalogStore.getState().provider;
    const fallback = useSaavnFallbackStore.getState();
    t.after(() => {
        useCatalogStore.setState({ provider: catalog });
        useSaavnFallbackStore.setState({ enabled: fallback.enabled, mode: fallback.mode, cooldownUntil: fallback.cooldownUntil });
        resetJioSaavnDiscoveryGateForTest();
        resetJioSaavnVersionCacheForTest();
    });

    let native = false;
    const chartRegions = [];
    const playlist = { id: 'PLhomeChart', name: 'Global chart' };
    const saavnPlaylist = { id: '12345', title: 'JioSaavn playlist' };
    const category = { id: 'category', name: 'Category', items: [saavnPlaylist] };
    const youtubeItems = {
        playlist: { id: 'PLhomeCategory' },
        album: { id: 'MPhomeCategory' },
        song: { id: 'category123' },
    };
    t.mock.method(Capacitor, 'isNativePlatform', () => native);
    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(input, 'https://m14u.test');
        if (url.pathname.endsWith('/music/charts')) {
            chartRegions.push(url.searchParams.get('region'));
            return Response.json({ region: 'ZZ', playlists: [playlist] });
        }
        if (url.pathname.endsWith('/music/search')) {
            const query = url.searchParams.get('q');
            const kind = url.searchParams.get('f');
            assert.match(query, /^tamil (romantic|workout|pop music|hip hop)$/);
            assert.ok(Object.hasOwn(youtubeItems, kind), kind);
            const items = ['tamil romantic', 'tamil pop music'].includes(query)
                ? [{ ...youtubeItems[kind], name: query, title: query }]
                : [];
            return Response.json({ items, nextCursor: null, completeness: 'complete' });
        }
        if (/\/search\/(playlists|albums|songs)$/.test(url.pathname)) {
            return Response.json({ success: true, data: { results: [] } });
        }
        if (url.pathname.endsWith('/version')) {
            return Response.json({
                success: true,
                data: {
                    mode: 'redirect', commit: 'fixture', contractVersion: 1,
                    capabilities: ['trending', 'browse', 'suggestions'],
                },
            });
        }
        assert.ok(url.pathname.endsWith('/browse'), url.href);
        return Response.json({
            success: true,
            data: { charts: [saavnPlaylist], featuredPlaylists: [saavnPlaylist], moods: [category], genres: [category] },
        });
    });
    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'fixture' });
    resetJioSaavnVersionCacheForTest();
    const signal = new AbortController().signal;
    const load = () => loadHomeBrowseSections(['tamil'], signal, false);

    useCatalogStore.setState({ provider: 'open-audio' });
    let lanes = await load();
    for (const key of ['charts', 'moods', 'genres']) {
        assert.equal(lanes[key].error?.code, 'unsupported');
    }
    assert.equal((await homeSectionLoaders.artists(['tamil'], signal)).error?.code, 'unsupported');
    assert.equal((await homeSectionLoaders.albums(['tamil'], signal)).error?.code, 'unsupported');

    native = true;
    useSaavnFallbackStore.setState({ enabled: false, mode: 'youtube' });
    lanes = await load();
    assert.deepEqual(chartRegions, ['ZZ']);
    assert.equal(lanes.charts.data?.[0].entity.ref.provider, 'youtube');
    for (const [key, id] of [['moods', 'romance'], ['genres', 'pop']]) {
        assert.equal(lanes[key].ok, true, JSON.stringify(lanes[key]));
        assert.deepEqual(lanes[key].data.map(group => group.id), [id]);
        assert.deepEqual(lanes[key].data[0].items.map(({ entity }) => entity.ref),
            Object.entries(youtubeItems).map(([kind, item]) => ({ provider: 'youtube', kind, id: item.id })));
    }

    useCatalogStore.setState({ provider: 'jiosaavn' });
    native = false;
    setJioSaavnDiscoveryReleaseApprovalForTest(null);
    lanes = await load();
    assert.equal(lanes.charts.error?.code, 'unavailable');
    assert.deepEqual(lanes.moods.data, []);
    assert.deepEqual(lanes.genres.data, []);

    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'fixture' });
    for (const isNative of [false, true]) {
        native = isNative;
        useSaavnFallbackStore.setState({ enabled: isNative, mode: 'jiosaavn-fallback', cooldownUntil: Date.now() + 60_000 });
        lanes = await load();
        assert.equal(lanes.charts.data?.[0].entity.ref.provider, 'jiosaavn');
        assert.equal(lanes.providerPlaylists.data?.length, 1);
        assert.equal(lanes.moods.data?.[0].items.length, 1);
        assert.equal(lanes.genres.data?.[0].items.length, 1);
    }
});

test('GeneratedMixesShelf and HomeCollectionSheet label generated mixes honestly and omit local edit controls on mixes', async () => {
    const { GeneratedMixesShelf, BrowseCategoriesShelf } = await server.ssrLoadModule('/web/src/components/home/CollectionShelves.tsx');
    const { HomeCollectionSheet } = await server.ssrLoadModule('/web/src/components/home/HomeCollectionSheet.tsx');
    const song = {
        kind: 'song',
        ref: { provider: 'jiosaavn', kind: 'song', id: 's1' },
        name: 'Monsoon',
        artwork: null,
        sourceUrl: null,
        artists: [{ name: 'Nadia Sen', ref: null, role: null }],
        album: null,
        durationSeconds: 180,
        language: 'english',
        releaseDate: null,
        label: null,
    };
    const mixProps = {
        status: 'ready',
        mixes: [{
            id: 'recent-history-mix',
            name: 'Your Recent Mix',
            tracks: [song],
            cover: { kind: 'collage', shape: 'square', slots: [{ state: 'empty' }, { state: 'empty' }, { state: 'empty' }, { state: 'empty' }] },
            generated: true,
        }],
        onRetry: () => {},
        onSelectMix: () => {},
    };
    const mixHtml = renderToStaticMarkup(createElement(GeneratedMixesShelf, mixProps));
    const emptyMix = renderToStaticMarkup(createElement(GeneratedMixesShelf, { ...mixProps, status: 'empty', mixes: [] }));
    assert.equal(emptyMix, '');
    assert.match(mixHtml, /Recent listens mix/);
    assert.match(mixHtml, /Your Recent Mix/);
    assert.match(mixHtml, /Generated/);

    const browseHtml = renderToStaticMarkup(createElement(BrowseCategoriesShelf, {
        headingId: 'moods-test',
        title: 'Moods',
        subtitle: 'Curated mood playlists',
        status: 'ready',
        categories: [{
            id: 'chill',
            name: 'Chill',
            items: [{
                entity: { kind: 'playlist', ref: { provider: 'jiosaavn', kind: 'playlist', id: 'p1' }, name: 'Evening Tide', artwork: null, sourceUrl: null, description: null, tracks: null },
                cover: { kind: 'collage', shape: 'square', slots: [{ state: 'pending' }, { state: 'pending' }, { state: 'pending' }, { state: 'pending' }] },
            }],
        }],
        onRetry: () => {},
        onSelect: () => {},
    }));
    assert.match(browseHtml, /Evening Tide/);

    const sheetMixHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'mix', id: 'recent-history-mix' },
            status: 'ready',
            name: 'Your Recent Mix',
            cover: { kind: 'collage', shape: 'square', slots: [{ state: 'empty' }, { state: 'empty' }, { state: 'empty' }, { state: 'empty' }] },
            tracks: [song],
            occurrences: [],
            nextCursor: null,
            completeness: 'complete',
            error: null,
            loadingMore: false,
            rowsOmitted: false,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.match(sheetMixHtml, /Generated mix/);
    assert.doesNotMatch(sheetMixHtml, /Save to library/);
    assert.doesNotMatch(sheetMixHtml, /Move Monsoon up/);
    assert.doesNotMatch(sheetMixHtml, /Rename/);
    assert.match(sheetMixHtml, /Add Monsoon to playlist/);

    const sheetPartialHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'jiosaavn', kind: 'playlist', id: 'pl-9' } },
            status: 'ready',
            name: 'Large Playlist',
            cover: { kind: 'collage', shape: 'square', slots: [{ state: 'empty' }, { state: 'empty' }, { state: 'empty' }, { state: 'empty' }] },
            tracks: [song],
            occurrences: [],
            nextCursor: 'page:2',
            completeness: 'partial',
            error: null,
            loadingMore: false,
            rowsOmitted: true,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.match(sheetPartialHtml, /Partial/);
    assert.match(sheetPartialHtml, /Load more/);
    assert.match(sheetPartialHtml, /Play loaded/);

    // No-cursor partial/unknown selection must still say Play loaded, not Play all
    const noCursorPartialHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'jiosaavn', kind: 'album', id: 'alb-9' } },
            status: 'ready',
            name: 'Partial Album',
            cover: { kind: 'collage', shape: 'square', slots: [{ state: 'empty' }, { state: 'empty' }, { state: 'empty' }, { state: 'empty' }] },
            tracks: [song],
            occurrences: [],
            nextCursor: null,
            completeness: 'unknown',
            error: null,
            loadingMore: false,
            rowsOmitted: true,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.match(noCursorPartialHtml, /Play loaded/);
    assert.doesNotMatch(noCursorPartialHtml, /Play all/);

    // Ready detail with empty tracks and track-fetch error offers Retry rather than empty-collection state
    const trackErrorHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'jiosaavn', kind: 'artist', id: 'art-9' } },
            status: 'ready',
            name: 'Artist Failure',
            cover: { kind: 'image', shape: 'round', url: null },
            tracks: [],
            occurrences: [],
            nextCursor: null,
            completeness: 'unknown',
            error: { code: 'unavailable', message: 'Artist tracks timed out' },
            loadingMore: false,
            rowsOmitted: false,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.match(trackErrorHtml, /Artist tracks timed out/);
    assert.match(trackErrorHtml, /Try again/);

    // Empty local playlist helper accurately states artist track import rather than whole-artist import
    const emptyLocalHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'local', id: 'loc-1' },
            status: 'ready',
            name: 'Empty Local',
            cover: { kind: 'collage', shape: 'square', slots: [{ state: 'empty' }, { state: 'empty' }, { state: 'empty' }, { state: 'empty' }] },
            tracks: [],
            occurrences: [],
            nextCursor: null,
            completeness: 'complete',
            error: null,
            loadingMore: false,
            rowsOmitted: false,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.match(emptyLocalHtml, /individual tracks/);
});

test('AppShell renders accessible theme toggle alongside History and Settings without topbar Panel button', async () => {
    const { MemoryRouter } = await import('react-router-dom');
    const { AppShell, DESKTOP_SIDE_PANEL_BREAKPOINT } = await server.ssrLoadModule('/web/src/components/layout/AppShell.tsx');
    assert.equal(DESKTOP_SIDE_PANEL_BREAKPOINT, 1024);
    const html = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(AppShell, null, createElement('div', null, 'Home'))),
    );
    assert.match(html, /Switch to dark mode|Switch to light mode/);
    assert.match(html, /Open History/);
    assert.doesNotMatch(html, />Panel<\/span>/);
    assert.match(html, /data-sidebar-divider="faded"[^>]*var\(--border-strong\)/);
});

test('TrackArtworkFallback, resolvePresentationArtworkUrl, and CollectionArtwork handle missing, generic upstream placeholder, and genuine covers cleanly', async () => {
    const { TrackArtworkFallback, TrackArtwork } = await server.ssrLoadModule('/web/src/components/song/TrackArtwork.tsx');
    const { CollectionArtwork } = await server.ssrLoadModule('/web/src/components/home/CollectionArtwork.tsx');
    const { resolvePresentationArtworkUrl, compactTrackArtworkUrls } = await server.ssrLoadModule('/web/src/utils/trackArtwork.ts');

    // Presentation artwork helper rejects blank/evidenced HTTP-200 JioSaavn generic placeholders only
    assert.equal(resolvePresentationArtworkUrl(null), null);
    assert.equal(resolvePresentationArtworkUrl('   '), null);
    assert.equal(resolvePresentationArtworkUrl('https://www.jiosaavn.com/_i/3.0/artist-default-music.png'), null);
    assert.equal(resolvePresentationArtworkUrl('https://www.jiosaavn.com/_i/3.0/artist-default-film.png?size=500'), null);
    assert.equal(
        resolvePresentationArtworkUrl('https://c.saavncdn.com/artists/Kishore_Kumar_500x500.jpg'),
        'https://c.saavncdn.com/artists/Kishore_Kumar_500x500.jpg',
    );
    assert.equal(
        resolvePresentationArtworkUrl('https://example.test/broken-404.jpg'),
        'https://example.test/broken-404.jpg',
    );
    assert.deepEqual(
        compactTrackArtworkUrls(
            {
                id: 'jiosaavn:placeholder-test',
                title: 'Placeholder Test',
                author: 'Artist',
                authorId: 'a1',
                duration: '3:00',
                type: 'song',
                img: 'https://www.jiosaavn.com/_i/3.0/artist-default-music.png',
            },
            150,
        ),
        [],
    );

    // Deterministic seeded fallback uses branding/mark.svg and valid CSS token (not hsl(var(--primary)))
    const fallbackA = renderToStaticMarkup(createElement(TrackArtworkFallback, { seed: 'seed-amber-test' }));
    const fallbackB = renderToStaticMarkup(createElement(TrackArtworkFallback, { seed: 'seed-amber-test' }));
    assert.equal(fallbackA, fallbackB);
    assert.match(fallbackA, /branding\/mark\.svg/);
    assert.match(fallbackA, /data-artwork-fallback="m14u-mark"/);
    assert.doesNotMatch(fallbackA, /hsl\(var\(--primary\)\)/);

    // Missing/empty sources or generic upstream placeholder fall back to TrackArtworkFallback
    const missingTrack = renderToStaticMarkup(createElement(TrackArtwork, {
        seed: 'missing-track',
        sources: ['', 'https://www.jiosaavn.com/_i/3.0/artist-default-music.png'],
        className: 'size-full',
    }));
    assert.match(missingTrack, /branding\/mark\.svg/);

    // Evidenced generic JioSaavn artist placeholder (HTTP 200 PNG) renders round-framed seeded M14U mark
    const placeholderArtist = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: { kind: 'image', shape: 'round', url: 'https://www.jiosaavn.com/_i/3.0/artist-default-music.png' },
        seed: 'artist:tamil-nambi',
        alt: 'Tamil Nambi',
    }));
    assert.match(placeholderArtist, /rounded-full/);
    assert.match(placeholderArtist, /branding\/mark\.svg/);
    assert.doesNotMatch(placeholderArtist, /artist-default-music\.png/);

    // Genuine artist image URL stays rendered as an image
    const realArtist = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: { kind: 'image', shape: 'round', url: 'https://c.saavncdn.com/artists/Kishore_Kumar_500x500.jpg' },
        seed: 'artist:kishore-kumar',
        alt: 'Kishore Kumar',
    }));
    assert.match(realArtist, /Kishore_Kumar_500x500\.jpg/);
    assert.doesNotMatch(realArtist, /branding\/mark\.svg/);

    // Round artist with missing URL uses round-framed seeded M14U mark
    const missingArtist = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: { kind: 'image', shape: 'round', url: null },
        seed: 'artist-missing',
        alt: 'Missing Artist',
    }));
    assert.match(missingArtist, /rounded-full/);
    assert.match(missingArtist, /branding\/mark\.svg/);

    // Collage uses seeded M14U mark for missing-track, empty, and unknown tiles while keeping pending shimmer distinct
    const track = { state: 'track', ref: { provider: 'jiosaavn', kind: 'song', id: 's1' }, url: 'https://example.test/cover.jpg' };
    const renderSlots = slots => renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: { kind: 'collage', shape: 'square', slots },
        seed: 'pl-states',
    }));
    const repeated = renderSlots(Array(4).fill(track));
    assert.equal(repeated.match(/<img /g)?.length, 1);
    assert.doesNotMatch(repeated, /grid-cols-2/);

    const missing = renderSlots([{ ...track, url: null }, { state: 'empty' }, { state: 'unknown' }, { state: 'empty' }]);
    assert.equal(missing.match(/data-artwork-fallback="m14u-mark"/g)?.length, 1);
    assert.doesNotMatch(missing, /grid-cols-2|lucide-(?:music|disc)/);
});

test('PlayerBar exposes Lyrics and Up next while History lives in desktop sidebar', async (t) => {
    const { MemoryRouter } = await import('react-router-dom');
    const { PlayerBar } = await server.ssrLoadModule('/web/src/components/player/PlayerBar.tsx');
    const origSyncExternalStore = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap));
    usePlayerStore.setState({
        currentSong: {
            id: 'jiosaavn:test-1',
            title: 'Test Song Title',
            author: 'Test Artist',
            authorId: 'a1',
            duration: '3:21',
            type: 'song',
        },
        isPlaying: false,
    });
    try {
        const html = renderToStaticMarkup(
            createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(PlayerBar)),
        );
        assert.match(html, /aria-label="Lyrics"/);
        assert.match(html, /aria-label="Up next"/);
        assert.doesNotMatch(html, /aria-label="History"/);
    } finally {
        usePlayerStore.setState({ currentSong: null, isPlaying: false });
    }
});

test('AppShell ignores preview=home-fixtures query and renders normal chrome without preview banner', async () => {
    const { MemoryRouter } = await import('react-router-dom');
    const { AppShell } = await server.ssrLoadModule('/web/src/components/layout/AppShell.tsx');
    const html = renderToStaticMarkup(
        createElement(
            MemoryRouter,
            { initialEntries: ['/?preview=home-fixtures'] },
            createElement(AppShell, null, createElement('div', null, 'Normal Home')),
        ),
    );
    assert.match(html, /Normal Home/);
    assert.doesNotMatch(html, /Local UI Preview/);
    assert.doesNotMatch(html, /Reset fixtures/);
    assert.doesNotMatch(html, /Exit preview/);
});

test('SongCard, VolumeControl, and HomeCollectionSheet expose normal-path touch/keyboard parity and wrapped titles', async () => {
    const { SongCard } = await server.ssrLoadModule('/web/src/components/song/SongCard.tsx');
    const { VolumeControl } = await server.ssrLoadModule('/web/src/components/player/VolumeControl.tsx');
    const { HomeCollectionSheet } = await server.ssrLoadModule('/web/src/components/home/HomeCollectionSheet.tsx');

    const cardHtml = renderToStaticMarkup(
        createElement(SongCard, {
            song: {
                id: 'jiosaavn:wrap-1',
                title: 'காதல் ரோஜாவே (Kadhal Rojave) — Remastered Extended Collector Studio Edition',
                author: 'A. R. Rahman, S. P. Balasubrahmanyam',
                authorId: 'ar-1',
                duration: '5:04',
                type: 'song',
            },
            index: 0,
        }),
    );
    assert.match(cardHtml, /line-clamp-2 break-words/);
    assert.match(cardHtml, /touch-only:opacity-100/);
    assert.match(cardHtml, /can-hover:hover:bg-card/);

    const volumeHtml = renderToStaticMarkup(createElement(VolumeControl));
    assert.match(volumeHtml, /group-focus-within:w-24/);
    assert.match(volumeHtml, /touch-only:w-20/);

    const sheetHtml = renderToStaticMarkup(
        createElement(HomeCollectionSheet, {
            selection: {
                target: { kind: 'local', id: 'wrap' },
                status: 'ready',
                name: 'Long Multilingual Title That Should Wrap Rather Than Clip In Collection Sheet Header',
                cover: { kind: 'image', shape: 'square', url: null },
                tracks: [],
                occurrences: [],
                nextCursor: null,
                completeness: 'complete',
                error: null,
                loadingMore: false,
                rowsOmitted: false,
            },
            userPlaylists: [],
            onClose: () => {},
            onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
            onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
            onLoadMore: async () => {},
            onRetrySelection: () => {},
            onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
            onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
            onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
            onOpenLocalPlaylist: () => {},
        }),
    );
    assert.match(sheetHtml, /id="home-collection-title"[^>]*break-words/);
    assert.doesNotMatch(sheetHtml, /id="home-collection-title"[^>]*truncate/);
});


test('desktop sidebar has six ordered direct navigation actions without More or recent songs', async () => {
    const { MemoryRouter } = await import('react-router-dom');
    const { Sidebar } = await server.ssrLoadModule('/web/src/components/layout/Sidebar.tsx');
    const html = renderToStaticMarkup(createElement(MemoryRouter, { initialEntries: ['/queue'] },
        createElement(Sidebar, { onSelect() {}, onExplore() {} })));
    const navigation = html.match(/<nav[^>]*aria-label="App sections"[^>]*>(.*?)<\/nav>/)?.[1];
    assert.ok(navigation);
    const labels = [...navigation.matchAll(/<span>([^<]+)<\/span>/g)].map(match => match[1]);
    assert.deepEqual(labels, ['Home', 'Explore', 'Library', 'Queue', 'History', 'Settings']);
    assert.match(navigation, /aria-current="page"[^>]*href="\/queue"|href="\/queue"[^>]*aria-current="page"/);
    assert.doesNotMatch(html, /Recent listens|More navigation|Shortcuts &amp; Guide/);
    assert.match(html, /Liked songs/);
});

test('getQuickPicksLayout and computeShelfScrollState adapt across sparse, medium, and dense counts at 320-1920 widths', async () => {
    const {
        getQuickPicksLayout,
        computeShelfScrollState,
        QUICK_PICKS_GAP,
        QUICK_PICKS_MIN_DESKTOP_COL_WIDTH,
        QUICK_PICKS_MAX_DESKTOP_COLS,
        QUICK_PICKS_MAX_SINGLE_COL_WIDTH,
        QUICK_PICKS_MAX_COL_WIDTH,
    } = await server.ssrLoadModule('/web/src/pages/quickPicksLayout.ts');

    // Initial unmeasured (width=0) stays uncramped across all viewports
    assert.equal(getQuickPicksLayout(0, 0).mode, 'empty');
    assert.deepEqual(getQuickPicksLayout(1, 0), { mode: 'grid', columns: 1, maxGridWidth: QUICK_PICKS_MAX_SINGLE_COL_WIDTH });
    assert.deepEqual(getQuickPicksLayout(3, 0), { mode: 'grid', columns: 1, maxGridWidth: QUICK_PICKS_MAX_SINGLE_COL_WIDTH });
    assert.equal(getQuickPicksLayout(5, 0).mode, 'shelf');
    assert.equal(getQuickPicksLayout(24, 0).mode, 'shelf');

    // Invariant: for every measured width >= 656 and every count 1..30, grid columns <= maxFitCols and >= 320px/col
    for (const width of [656, 748, 960, 992, 1024, 1304, 1644, 1920]) {
        const maxFitCols = Math.min(
            QUICK_PICKS_MAX_DESKTOP_COLS,
            Math.floor((width + QUICK_PICKS_GAP) / (QUICK_PICKS_MIN_DESKTOP_COL_WIDTH + QUICK_PICKS_GAP)),
        );
        for (let count = 1; count <= 30; count++) {
            const layout = getQuickPicksLayout(count, width);
            if (layout.mode === 'grid') {
                assert.ok(layout.columns <= maxFitCols, `count=${count} width=${width} cols=${layout.columns} > maxFitCols=${maxFitCols}`);
                const effectiveWidth = layout.maxGridWidth ? Math.min(width, layout.maxGridWidth) : width;
                const colWidth = (effectiveWidth - (layout.columns - 1) * QUICK_PICKS_GAP) / layout.columns;
                assert.ok(colWidth >= QUICK_PICKS_MIN_DESKTOP_COL_WIDTH - 1, `count=${count} width=${width} colWidth=${colWidth}`);
            }
        }
    }

    // 0 tracks -> empty, no scroll overflow
    assert.equal(getQuickPicksLayout(0, 1644).mode, 'empty');
    assert.equal(getQuickPicksLayout(0, 296).mode, 'empty');

    // 1 track -> compact single column capped against silly stretching on wide screens
    for (const width of [296, 408, 613, 748, 1304, 1644]) {
        const layout = getQuickPicksLayout(1, width);
        assert.equal(layout.mode, 'grid', `1 track at ${width}px should be grid`);
        assert.equal(layout.columns, 1);
        if (width >= 580) {
            assert.equal(layout.maxGridWidth, QUICK_PICKS_MAX_SINGLE_COL_WIDTH);
        }
    }

    // 2 tracks -> 1 col on narrow (320 / 1024-panel-open), 2 cols on >= 580px
    assert.deepEqual(getQuickPicksLayout(2, 296), { mode: 'grid', columns: 1, maxGridWidth: undefined });
    assert.deepEqual(getQuickPicksLayout(2, 408), { mode: 'grid', columns: 1, maxGridWidth: undefined });
    assert.deepEqual(getQuickPicksLayout(2, 613), { mode: 'grid', columns: 2, maxGridWidth: undefined });
    assert.equal(getQuickPicksLayout(2, 748).columns, 2);
    assert.equal(getQuickPicksLayout(2, 1644).columns, 2);
    assert.equal(getQuickPicksLayout(2, 1644).maxGridWidth, 2 * QUICK_PICKS_MAX_SINGLE_COL_WIDTH + 16);

    // 5 tracks -> mobile/narrow shelf scroll; 2 cols at 1024 closed; 3 cols x 2 rows at 1920 (no 6th-corner gap)
    assert.equal(getQuickPicksLayout(5, 296).mode, 'shelf');
    assert.equal(getQuickPicksLayout(5, 408).mode, 'shelf');
    assert.equal(getQuickPicksLayout(5, 613).mode, 'shelf');
    assert.deepEqual(getQuickPicksLayout(5, 748), { mode: 'grid', columns: 2, maxGridWidth: 2 * QUICK_PICKS_MAX_SINGLE_COL_WIDTH + 16 });
    assert.deepEqual(getQuickPicksLayout(5, 1304), {
        mode: 'grid',
        columns: 3,
        maxGridWidth: 3 * QUICK_PICKS_MAX_COL_WIDTH + 32,
    });
    assert.deepEqual(getQuickPicksLayout(5, 1644), {
        mode: 'grid',
        columns: 3,
        maxGridWidth: 3 * QUICK_PICKS_MAX_COL_WIDTH + 32,
    });

    // 6 tracks -> mobile/narrow shelf; 2x3 at 1024 closed; 3x2 at 1920
    assert.equal(getQuickPicksLayout(6, 296).mode, 'shelf');
    assert.equal(getQuickPicksLayout(6, 613).mode, 'shelf');
    assert.equal(getQuickPicksLayout(6, 408).mode, 'shelf');
    assert.equal(getQuickPicksLayout(6, 748).mode, 'grid');
    assert.equal(getQuickPicksLayout(6, 748).columns, 2);
    assert.equal(getQuickPicksLayout(6, 1304).columns, 3);
    assert.equal(getQuickPicksLayout(6, 1644).columns, 3);

    // 7/8/9 tracks -> shelf at 1024 closed (748px, cap=6); 3 cols at 1920 open (1304px); 4/4/3 cols at 1920 closed (1644px)
    for (const count of [7, 8, 9]) {
        assert.equal(getQuickPicksLayout(count, 296).mode, 'shelf');
        assert.equal(getQuickPicksLayout(count, 408).mode, 'shelf');
        assert.equal(getQuickPicksLayout(count, 613).mode, 'shelf');
        assert.equal(getQuickPicksLayout(count, 748).mode, 'shelf');
        assert.deepEqual(getQuickPicksLayout(count, 1304), {
            mode: 'grid',
            columns: 3,
            maxGridWidth: 3 * QUICK_PICKS_MAX_COL_WIDTH + 32,
        });
    }
    assert.deepEqual(getQuickPicksLayout(7, 1644), { mode: 'grid', columns: 4, maxGridWidth: undefined });
    assert.deepEqual(getQuickPicksLayout(8, 1644), { mode: 'grid', columns: 4, maxGridWidth: undefined });
    assert.deepEqual(getQuickPicksLayout(9, 1644), {
        mode: 'grid',
        columns: 3,
        maxGridWidth: 3 * QUICK_PICKS_MAX_COL_WIDTH + 32,
    });

    // 24 tracks -> 3-row horizontal shelf across all viewports
    for (const width of [296, 408, 613, 748, 1304, 1644]) {
        assert.equal(getQuickPicksLayout(24, width).mode, 'shelf', `24 tracks at ${width}px should be shelf`);
    }

    // Scroll arrow state hides when no overflow and disables at boundaries
    assert.deepEqual(computeShelfScrollState(0, 748, 748), { hasOverflow: false, canPrev: false, canNext: false });
    assert.deepEqual(computeShelfScrollState(0, 1644, 3100), { hasOverflow: true, canPrev: false, canNext: true });
    assert.deepEqual(computeShelfScrollState(400, 1644, 3100), { hasOverflow: true, canPrev: true, canNext: true });
    assert.deepEqual(computeShelfScrollState(1456, 1644, 3100), { hasOverflow: true, canPrev: true, canNext: false });
});

test('HomePage SSR renders Quick picks section without no-op scroll arrows while loading', async () => {
    const { MemoryRouter } = await import('react-router-dom');
    const { HomePage } = await server.ssrLoadModule('/web/src/pages/HomePage.tsx');
    const origSyncExternalStore = React.useSyncExternalStore;
    const origWindow = globalThis.window;
    globalThis.window = {
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        location: { search: '' },
    };
    const origUseSync = React.useSyncExternalStore;
    React.useSyncExternalStore = (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap);
    try {
        const html = renderToStaticMarkup(
            createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(HomePage, { isActive: true })),
        );
        assert.match(html, /id="heading-quick-picks"[^>]*>.*Quick picks/);
        assert.doesNotMatch(html, /aria-label="Scroll Quick picks left"/);
        assert.doesNotMatch(html, /aria-label="Scroll Quick picks right"/);
    } finally {
        React.useSyncExternalStore = origUseSync;
        globalThis.window = origWindow;
    }
});

test('SongCard removes artwork license overlay and renders a single metadata license badge', async () => {
    const { SongCard } = await server.ssrLoadModule('/web/src/components/song/SongCard.tsx');
    const html = renderToStaticMarkup(
        createElement(SongCard, {
            song: {
                id: 'audius:open-license-1',
                title: 'Open Horizon',
                author: 'Indie Creator',
                authorId: 'ic-1',
                duration: '3:15',
                type: 'song',
                licenseLabel: 'CC BY-SA 4.0',
                licenseUrl: 'https://creativecommons.org/licenses/by-sa/4.0/',
            },
            index: 0,
        }),
    );
    assert.equal(html.match(/>CC BY-SA 4\.0</g)?.length, 1);
    assert.doesNotMatch(html, /bottom-2 left-2[^>]*>CC BY-SA 4\.0/);
    assert.match(html, /href="https:\/\/creativecommons\.org\/licenses\/by-sa\/4\.0\/"[^>]*>.*CC BY-SA 4\.0/);
});

test('HomeCollectionSheet deduplicates error banners and places Save to library inside the Action Bar', async () => {
    const { HomeCollectionSheet } = await server.ssrLoadModule('/web/src/components/home/HomeCollectionSheet.tsx');
    const song = {
        kind: 'song',
        ref: { provider: 'jiosaavn', kind: 'song', id: 's1' },
        name: 'Monsoon',
        artwork: null,
        sourceUrl: null,
        artists: [{ name: 'Nadia Sen', ref: null, role: null }],
        album: null,
        durationSeconds: 180,
        language: 'english',
        releaseDate: null,
        label: null,
    };

    const failedHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'youtube', kind: 'channel', id: 'UC_fail' } },
            status: 'error',
            name: 'Channel Failure',
            cover: { kind: 'image', shape: 'square', url: null },
            tracks: [],
            occurrences: [],
            nextCursor: null,
            completeness: 'unknown',
            error: { code: 'unavailable', message: 'Channel fetch failed once' },
            loadingMore: false,
            rowsOmitted: false,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.equal(failedHtml.match(/Channel fetch failed once/g)?.length, 1);
    assert.match(failedHtml, /Try again/);

    const readyTrackErrorHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'jiosaavn', kind: 'artist', id: 'art-fail' } },
            status: 'ready',
            name: 'Artist Failure',
            cover: { kind: 'image', shape: 'round', url: null },
            tracks: [],
            occurrences: [],
            nextCursor: null,
            completeness: 'unknown',
            error: { code: 'unavailable', message: 'Artist tracks timed out' },
            loadingMore: false,
            rowsOmitted: false,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    assert.equal(readyTrackErrorHtml.match(/Artist tracks timed out/g)?.length, 1);

    const readyPlaylistHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'jiosaavn', kind: 'playlist', id: 'pl-1' } },
            status: 'ready',
            name: 'Evening Mix',
            cover: { kind: 'collage', shape: 'square', slots: [{ state: 'empty' }, { state: 'empty' }, { state: 'empty' }, { state: 'empty' }] },
            tracks: [song],
            occurrences: [],
            nextCursor: null,
            completeness: 'complete',
            error: null,
            loadingMore: false,
            rowsOmitted: false,
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    const actionBarMatch = readyPlaylistHtml.match(/<div class="flex flex-wrap items-center gap-2">[\s\S]*?<\/div>/);
    assert.ok(actionBarMatch);
    assert.match(actionBarMatch[0], /Play all/);
    assert.match(actionBarMatch[0], /Import to playlist/);
    assert.match(actionBarMatch[0], /Save to library/);
    assert.match(readyPlaylistHtml, /rounded-\[8px\] border border-border bg-surface/);
    assert.match(readyPlaylistHtml, /size-full rounded-\[8px\] object-cover/);

    const artistSheetHtml = renderToStaticMarkup(createElement(HomeCollectionSheet, {
        selection: {
            target: { kind: 'provider', ref: { provider: 'jiosaavn', kind: 'artist', id: '459320' } },
            status: 'ready',
            name: 'Arijit Singh',
            cover: { kind: 'image', shape: 'round', url: null },
            tracks: [],
            occurrences: [],
            nextCursor: null,
            completeness: 'complete',
            error: null,
            loadingMore: false,
            rowsOmitted: false,
            openRelated: async () => {},
            albums: [{
                kind: 'album',
                ref: { provider: 'jiosaavn', kind: 'album', id: 'alb-1' },
                name: 'Sample Album',
                artwork: 'https://c.saavncdn.com/1/album.jpg',
                artists: [],
                sourceUrl: null,
                description: null,
                tracks: null,
            }],
            gallery: {
                userArtists: [],
                relatedArtists: [{
                    kind: 'artist',
                    ref: { provider: 'jiosaavn', kind: 'artist', id: 'rel-1' },
                    name: 'Related Artist',
                    artwork: 'https://c.saavncdn.com/1/artist.jpg',
                    description: null,
                    sourceUrl: null,
                }],
                relatedPlaylists: [],
            },
        },
        userPlaylists: [],
        onClose: () => {},
        onPlay: async () => ({ ok: true, data: undefined, warnings: [] }),
        onPlayRow: async () => ({ ok: true, data: undefined, warnings: [] }),
        onLoadMore: async () => {},
        onRetrySelection: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onEditPlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onImportInto: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
        onOpenLocalPlaylist: () => {},
    }));
    const albumBtn = artistSheetHtml.match(/aria-label="Open album Sample Album"[\s\S]*?<\/button>/);
    const artistBtn = artistSheetHtml.match(/aria-label="Open artist Related Artist"[\s\S]*?<\/button>/);
    assert.ok(albumBtn && artistBtn);
    assert.match(albumBtn[0], /rounded-\[8px\]/);
    assert.doesNotMatch(albumBtn[0], /rounded-full/);
    assert.match(artistBtn[0], /rounded-full/);
});

test('AppShell suppresses topbar search on /search and renders compact mobile catalog badge', async () => {
    const { MemoryRouter } = await import('react-router-dom');
    const { AppShell } = await server.ssrLoadModule('/web/src/components/layout/AppShell.tsx');

    const homeHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(AppShell, null, createElement('div', null, 'Home'))),
    );
    assert.match(homeHtml, /aria-label="Search tracks and artists"/);
    assert.match(homeHtml, /Active catalog: JioSaavn/);

    const searchHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/search'] }, createElement(AppShell, null, createElement('div', null, 'Search'))),
    );
    assert.doesNotMatch(searchHtml, /aria-label="Search tracks and artists"/);
});

test('CollectionArtwork pending shimmer uses gradient + music note distinct from m14u-mark', async () => {
    const { CollectionArtwork } = await server.ssrLoadModule('/web/src/components/home/CollectionArtwork.tsx');
    const pendingCoverHtml = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: null,
        seed: 'pending-cover',
    }));
    assert.match(pendingCoverHtml, /animate-pulse/);
    assert.match(pendingCoverHtml, /bg-gradient-to-br/);
    assert.match(pendingCoverHtml, /<svg[^>]*viewBox="0 0 24 24"/);
    assert.doesNotMatch(pendingCoverHtml, /data-artwork-fallback="m14u-mark"/);
    assert.doesNotMatch(pendingCoverHtml, /lucide-(?:music|disc)/);

    const pendingSlotHtml = renderToStaticMarkup(createElement(CollectionArtwork, {
        cover: {
            kind: 'collage',
            shape: 'square',
            slots: [{ state: 'pending' }, { state: 'pending' }, { state: 'pending' }, { state: 'pending' }],
        },
        seed: 'pending-collage',
    }));
    assert.equal(pendingSlotHtml.match(/data-slot-state="pending"/g)?.length, 1);
    assert.match(pendingSlotHtml, /bg-gradient-to-br/);
    assert.doesNotMatch(pendingSlotHtml, /data-artwork-fallback="m14u-mark"/);
});

test('PlayerBar, ProgressBar, and NowPlayingPage align scrubber, favorite, Radio, shortcut contrast, Track ID, and openLyrics tab sync', async (t) => {
    const { MemoryRouter } = await import('react-router-dom');
    const { ProgressBar } = await server.ssrLoadModule('/web/src/components/player/ProgressBar.tsx');
    const { PlayerBar } = await server.ssrLoadModule('/web/src/components/player/PlayerBar.tsx');
    const { NowPlayingPage } = await server.ssrLoadModule('/web/src/pages/NowPlayingPage.tsx');
    const { useUIStore } = await server.ssrLoadModule('/web/src/stores/uiStore.ts');

    const origSyncExternalStore = React.useSyncExternalStore;
    t.mock.method(React, 'useSyncExternalStore', (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap));
    t.after(() => {
        usePlayerStore.setState({ currentSong: null, playbackTrackId: null, favorites: [], isPlaying: false });
        useUIStore.getState().setLyricsOpen(false);
        useUIStore.getState().setQueueOpen(false);
    });

    const jioSong = {
        id: 'jiosaavn:track-101',
        title: 'Teal Accent Song',
        author: 'Artist',
        authorId: 'a1',
        duration: '3:30',
        type: 'song',
    };
    usePlayerStore.setState({
        currentSong: jioSong,
        playbackTrackId: jioSong.id,
        favorites: [{ song: jioSong, addedAt: 1 }],
        isPlaying: false,
        duration: 210,
        currentTime: 30,
    });

    const progressHtml = renderToStaticMarkup(createElement(ProgressBar));
    assert.match(progressHtml, /bg-primary/);
    assert.match(progressHtml, /border-primary/);
    assert.doesNotMatch(progressHtml, /var\(--progress-accent\)/);

    const playerBarHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(PlayerBar)),
    );
    assert.match(playerBarHtml, /fill-primary text-primary/);
    assert.doesNotMatch(playerBarHtml, /(?:bg|border|text|fill)-\[var\(--progress-accent\)\]/);

    useUIStore.getState().setQueueOpen(true);
    const queueTabHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/now-playing'] }, createElement(NowPlayingPage)),
    );
    assert.match(queueTabHtml, /role="tab"[^>]*aria-selected="true"[^>]*>.*Up Next/);
    assert.match(queueTabHtml, /role="tab"[^>]*aria-selected="false"[^>]*>.*Synced Lyrics/);

    useUIStore.getState().setLyricsOpen(true);
    const lyricsTabHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/now-playing'] }, createElement(NowPlayingPage)),
    );
    assert.match(lyricsTabHtml, /role="tab"[^>]*aria-selected="true"[^>]*>.*Synced Lyrics/);
    assert.match(lyricsTabHtml, /role="tab"[^>]*aria-selected="false"[^>]*>.*Up Next/);
    assert.match(lyricsTabHtml, /text-foreground\/75[^>]*>\[Space\] Play/);
    assert.doesNotMatch(lyricsTabHtml, /text-muted-foreground\/60/);
    assert.doesNotMatch(lyricsTabHtml, /(?:bg|border|text|fill)-\[var\(--progress-accent\)\]/);
    const { isEligibleYouTubeTrackId } = await server.ssrLoadModule('/web/src/lib/modules/playback/failover.ts');
    assert.equal(isEligibleYouTubeTrackId('jiosaavn:track-101'), false);
    assert.equal(isEligibleYouTubeTrackId('audius:open-1'), false);
    assert.equal(isEligibleYouTubeTrackId('youtube1234'), true);
});

test('Sidebar favorites check, UserPlaylistsShelf empty state, artwork placeholder variants, and Open Audio Home polish', async (t) => {
    const { MemoryRouter } = await import('react-router-dom');
    const { Sidebar } = await server.ssrLoadModule('/web/src/components/layout/Sidebar.tsx');
    const { UserPlaylistsShelf } = await server.ssrLoadModule('/web/src/components/home/CollectionShelves.tsx');
    const { HomePage } = await server.ssrLoadModule('/web/src/pages/HomePage.tsx');
    const { resolvePresentationArtworkUrl } = await server.ssrLoadModule('/web/src/utils/trackArtwork.ts');
    const { useCatalogStore } = await server.ssrLoadModule('/web/src/stores/catalogStore.ts');
    const { useListeningPreferences } = await server.ssrLoadModule('/web/src/stores/listeningPreferences.ts');

    const prevProvider = useCatalogStore.getState().provider;
    const prevLangs = useListeningPreferences.getState().languages;
    const origSyncExternalStore = React.useSyncExternalStore;
    const origWindow = globalThis.window;
    globalThis.window = {
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        location: { search: '' },
    };
    t.mock.method(React, 'useSyncExternalStore', (sub, getSnap) => origSyncExternalStore(sub, getSnap, getSnap));
    t.after(() => {
        usePlayerStore.setState({ favorites: [], listeningHistory: [] });
        useCatalogStore.setState({ provider: prevProvider });
        useListeningPreferences.setState({ languages: prevLangs });
        globalThis.window = origWindow;
    });

    assert.equal(resolvePresentationArtworkUrl('https://jiosaavn.com/_i/3.0/artist-default-music.png'), null);
    assert.equal(resolvePresentationArtworkUrl('https://c.saavncdn.com/_i/3.0/artist-default-film_500x500.png?v=1'), null);
    assert.equal(resolvePresentationArtworkUrl('//www.jiosaavn.com/_i/3.0/artist-default-music.png'), null);

    usePlayerStore.setState({
        favorites: [{
            song: { id: 'jiosaavn:fav-1', title: 'Fav', author: 'Singer', authorId: 'a1', duration: '3:00', type: 'song' },
            addedAt: 1,
        }],
    });
    const sidebarHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(Sidebar, { onSelect() {}, onExplore() {} })),
    );
    assert.doesNotMatch(sidebarHtml, /Find music to save here/);

    const emptyPlaylistsHtml = renderToStaticMarkup(createElement(UserPlaylistsShelf, {
        status: 'ready',
        playlists: [],
        onRetry: () => {},
        onSelectPlaylist: () => {},
        onCreatePlaylist: async () => ({ ok: false, error: { code: 'unsupported', message: 'nope' } }),
    }));
    assert.match(emptyPlaylistsHtml, /New playlist/);
    assert.doesNotMatch(emptyPlaylistsHtml, /Create playlist/);

    useCatalogStore.setState({ provider: 'open-audio' });
    useListeningPreferences.setState({ languages: ['tamil', 'english'] });
    usePlayerStore.setState({ listeningHistory: [] });
    const openHomeHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(HomePage, { isActive: true })),
    );
    assert.doesNotMatch(openHomeHtml, /title="Change listening languages"/);
    assert.doesNotMatch(openHomeHtml, /line-clamp-2">Freely licensed music from independent creators/);

    useCatalogStore.setState({ provider: 'jiosaavn' });
    const jioEmptyHistoryHtml = renderToStaticMarkup(
        createElement(MemoryRouter, { initialEntries: ['/'] }, createElement(HomePage, { isActive: true })),
    );
    assert.match(jioEmptyHistoryHtml, /Explore more music/);
    assert.match(jioEmptyHistoryHtml, /recently\u00A0played\u00A0list\./);
});
