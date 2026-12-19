import assert from 'node:assert/strict';
import { after, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Capacitor } from '@capacitor/core';
import { createServer } from 'vite';

const storageMap = new Map();
globalThis.localStorage = {
    getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
    setItem: (key, value) => { storageMap.set(key, String(value)); },
    removeItem: (key) => { storageMap.delete(key); },
};

const server = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
});
after(() => server.close());

const {
    DISCOVERY_SLICE_MS,
    JIOSAAVN_DISCOVERY_LANGUAGES,
    getJioSaavnBrowse,
    getJioSaavnSuggestions,
    getJioSaavnTrending,
    getJioSaavnVersion,
    hasReleaseApprovalForHomeDiscovery,
    jioSaavnAudioUrl,
    jioSaavnFallbackAudioUrl,
    jioSaavnSearchOrigin,
    resetJioSaavnDiscoveryGateForTest,
    resetJioSaavnVersionCacheForTest,
    searchJioSaavn,
    setJioSaavnDiscoveryReleaseApprovalForTest,
} = await server.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
const { recommendSaavnTracks } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnDiscovery.ts');
const {
    getDiagnostics,
    getJioSaavnBrowseDiscovery,
    getJioSaavnForYou,
    getJioSaavnGlobalTop,
    getJioSaavnLanguagePicks,
    getJioSaavnShelves,
} = await server.ssrLoadModule('/web/src/services/homeDiscovery.ts');
const {
    BACKOFF_STEPS_MS,
    WINDOW_MS,
    configureSaavnFallbackForTest,
    findConfidentSaavnMatch,
    raceWithSignal,
    resetSaavnFallbackDepsForTest,
    useSaavnFallbackStore,
} = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallback.ts');

function makeCandidate(overrides = {}) {
    return {
        id: 'jiosaavn:abc123',
        title: 'Faded',
        author: 'Alan Walker',
        authorId: '',
        duration: '3:32',
        durationSec: 212,
        type: 'song',
        ...overrides,
    };
}

beforeEach(() => {
    storageMap.clear();
    resetJioSaavnVersionCacheForTest();
    resetJioSaavnDiscoveryGateForTest();
    resetSaavnFallbackDepsForTest();
    useSaavnFallbackStore.getState().reset();
});

const WORKER_ORIGIN = 'https://m14u-api.sanpro.workers.dev';
function canonicalMetadataPath(url) {
    return url.pathname.replace(/^\/api\/jiosaavn\//, '/api/');
}

const { initializeSaavnFallback } = await server.ssrLoadModule('/web/src/services/jiosaavn/saavnFallbackRuntime.ts');
initializeSaavnFallback(() => Capacitor.isNativePlatform());

test('anonymous Quick picks preserve trending and add bounded, unique chart tracks', async (t) => {
    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'quick-picks-test' });
    const song = (id) => ({ id, name: id, duration: 180, language: 'tamil' });
    const editorial = Array.from({ length: 5 }, (_, index) => song(`editorial-${index}`));
    const hits = [];
    let unavailable = true;
    let cancelBrowse = false;
    const request = new AbortController();
    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(input);
        const path = canonicalMetadataPath(url);
        hits.push({ path, params: url.searchParams });
        const envelope = (data) => Response.json({ success: true, meta: { entitiesDecoded: true }, data });
        if (path === '/api/version') return envelope({
            contractVersion: 1, commit: 'quick-picks-test', mode: 'redirect',
            capabilities: ['trending', 'browse', 'suggestions'],
        });
        if (path === '/api/trending') return envelope({ songs: editorial, albums: [], playlists: [] });
        if (path === '/api/browse') {
            if (cancelBrowse) request.abort();
            return envelope({
                charts: ['101', '101', '102', '103'].map(id => ({ id, name: `Chart ${id}` })),
                moods: [], genres: [], featuredPlaylists: [],
            });
        }
        if (path === '/api/playlists') {
            const id = url.searchParams.get('id');
            if (unavailable) return new Response(null, { status: 503 });
            return envelope({
                id, name: `Chart ${id}`, songs: [
                    editorial[0],
                    ...Array.from({ length: 23 }, (_, index) => song(`chart-${id}-${index}`)),
                ],
            });
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });

    const expected = editorial.map(row => `jiosaavn:${row.id}`);
    assert.deepEqual((await getJioSaavnGlobalTop()).map(track => track.id), expected);
    unavailable = false;
    hits.length = 0;
    const tracks = await getJioSaavnGlobalTop(undefined, request.signal);
    const ids = tracks.map(track => track.id);
    assert.deepEqual(ids.slice(0, 7), [...expected, 'jiosaavn:chart-101-0', 'jiosaavn:chart-102-0']);
    assert.equal(ids.length, 24);
    assert.equal(new Set(ids).size, 24);
    assert.equal(hits.find(hit => hit.path === '/api/browse').params.toString(), 'type=charts');
    assert.deepEqual(hits.filter(hit => hit.path === '/api/playlists').map(hit => [
        hit.params.get('id'), hit.params.get('page'), hit.params.get('limit'),
    ]), [['101', '0', '24'], ['102', '0', '24']]);
    assert.ok(hits.every(hit => hit.path !== '/api/search/songs'));

    hits.length = 0;
    const tamil = await getJioSaavnGlobalTop('tamil');
    assert.deepEqual(tamil.map(track => track.id), expected);
    assert.deepEqual(hits.map(hit => hit.path), ['/api/trending']);
    assert.equal(hits[0].params.get('languages'), 'tamil');

    hits.length = 0;
    cancelBrowse = true;
    await assert.rejects(getJioSaavnGlobalTop(undefined, request.signal), { name: 'AbortError' });
    assert.deepEqual(hits.map(hit => hit.path), ['/api/trending', '/api/browse']);
});

test('jiosaavn.ts preserves default isNative() guard and unlocks with { allowNative: true }', async (t) => {
    let nativeFlag = true;
    t.mock.method(Capacitor, 'isNativePlatform', () => nativeFlag);
    assert.equal(jioSaavnAudioUrl('jiosaavn:abc123'), null);
    assert.equal(jioSaavnFallbackAudioUrl('jiosaavn:abc123'), null);
    assert.equal(
        jioSaavnAudioUrl('jiosaavn:abc123', { allowNative: true }),
        'https://m14u-jiosaavn.vercel.app/api/audio/abc123',
    );
    assert.equal(
        jioSaavnFallbackAudioUrl('jiosaavn:abc123', { allowNative: true }),
        'https://m14u-jiosaavn.onrender.com/api/audio/abc123',
    );

    const controller = new AbortController();
    await assert.rejects(
        searchJioSaavn('Faded', controller.signal),
        /JioSaavn is only available on the website/,
    );

    t.mock.method(globalThis, 'fetch', async () => Response.json({
        success: true,
        data: {
            results: [
                {
                    id: 'abc123',
                    name: 'Faded (From &quot;Night&quot;) &amp; More &#039;Live&#039;',
                    duration: 212,
                    artists: { primary: [{ name: 'Alan &amp; Walker' }] },
                    album: { name: 'Faded &#39;EP&#39;' },
                },
            ],
        },
    }));

    const tracks = await searchJioSaavn('Faded', controller.signal, 5, { allowNative: true });
    assert.equal(tracks.length, 1);
    assert.equal(tracks[0].id, 'jiosaavn:abc123');
    assert.equal(tracks[0].title, 'Faded (From "Night") & More \'Live\'');
    assert.equal(tracks[0].author, 'Alan & Walker');
    assert.equal(tracks[0].album?.name, 'Faded \'EP\'');

    nativeFlag = false;
    assert.equal(
        jioSaavnAudioUrl('jiosaavn:abc123'),
        'https://m14u-jiosaavn.vercel.app/api/audio/abc123',
    );
    assert.equal(
        jioSaavnFallbackAudioUrl('jiosaavn:abc123'),
        'https://m14u-jiosaavn.onrender.com/api/audio/abc123',
    );
});

test('findConfidentSaavnMatch accepts clean matches and rejects mismatches', () => {
    const seed = { id: 'yt1', title: 'Faded (Official Video)', author: 'Alan Walker - Topic', durationSec: 212 };

    // Clean match within 15s
    const good = makeCandidate({ id: 'jiosaavn:good', durationSec: 220 });
    assert.equal(findConfidentSaavnMatch(seed, [good])?.id, 'jiosaavn:good');

    // Artist - Title YouTube format
    const dashSeed = { id: 'yt2', title: 'Alan Walker - Faded', author: 'Alan Walker', durationSec: 212 };
    assert.equal(findConfidentSaavnMatch(dashSeed, [good])?.id, 'jiosaavn:good');

    // Reject remix, live, cover, instrumental, sped-up, reverb when seed has none
    for (const badTitle of [
        'Faded (Remix)',
        'Faded (Live)',
        'Faded (Cover)',
        'Faded (Instrumental)',
        'Faded (Sped Up)',
        'Faded (Slowed + Reverb)',
    ]) {
        assert.equal(
            findConfidentSaavnMatch(seed, [makeCandidate({ title: badTitle })]),
            null,
            `Expected rejection for "${badTitle}"`,
        );
    }

    // Allow remix when seed itself requests remix
    const remixSeed = { id: 'yt3', title: 'Faded (Remix)', author: 'Alan Walker', durationSec: 212 };
    const remixCand = makeCandidate({ id: 'jiosaavn:remix', title: 'Faded (Remix)' });
    assert.equal(findConfidentSaavnMatch(remixSeed, [remixCand])?.id, 'jiosaavn:remix');

    // Reject duration mismatch > 15s
    assert.equal(
        findConfidentSaavnMatch(seed, [makeCandidate({ durationSec: 235 })]),
        null,
    );

    // Reject wrong artist or partial title
    assert.equal(
        findConfidentSaavnMatch(seed, [makeCandidate({ author: 'Different Artist' })]),
        null,
    );
    assert.equal(
        findConfidentSaavnMatch(seed, [makeCandidate({ title: 'Faded Away' })]),
        null,
    );
    assert.equal(
        findConfidentSaavnMatch({ id: 'yt4', title: 'Faded', author: 'Unknown', durationSec: 212 }, [good]),
        null,
    );
});

test('resolveTrackFallback returns matched stream on Android and respects offline/aborted/disabled guards', async () => {
    let nowMs = 1_000_000;
    let online = true;
    const searchCalls = [];

    configureSaavnFallbackForTest({
        now: () => nowMs,
        canFallback: () => true,
        isOnline: () => online,
        searchJioSaavn: async (query, _signal, _limit, options) => {
            searchCalls.push({ query, options });
            return [makeCandidate()];
        },
        jioSaavnAudioUrl: (id, options) => jioSaavnAudioUrl(id, options),
    });

    const seed = { id: 'yt_faded', title: 'Faded', author: 'Alan Walker', durationSec: 212 };
    const resolved = await useSaavnFallbackStore.getState().resolveTrackFallback(seed, { quality: '96' });
    assert.ok(resolved);
    assert.equal(resolved.matchedTrack.id, 'jiosaavn:abc123');
    assert.match(resolved.streamUrl, /\/api\/audio\/abc123[?]quality=96$/);
    assert.equal(resolved.mimeType, 'audio/mp4');
    assert.equal(searchCalls[0].options?.allowNative, true);
    assert.equal(useSaavnFallbackStore.getState().activeTrackNotice?.matchedTitle, 'Faded');

    // Offline guard
    online = false;
    assert.equal(await useSaavnFallbackStore.getState().resolveTrackFallback(seed), null);
    online = true;

    // Aborted guard
    const ac = new AbortController();
    ac.abort();
    assert.equal(await useSaavnFallbackStore.getState().resolveTrackFallback(seed, { signal: ac.signal }), null);

    // Already jiosaavn guard
    assert.equal(
        await useSaavnFallbackStore.getState().resolveTrackFallback({ ...seed, id: 'jiosaavn:abc123' }),
        null,
    );

    // Disabled guard
    useSaavnFallbackStore.getState().setEnabled(false);
    assert.equal(await useSaavnFallbackStore.getState().resolveTrackFallback(seed), null);
});

test('F3 circuit opens only on 3 distinct track failures within 5m when JioSaavn is reachable, and ignores duplicates/aborts/offline', async () => {
    let nowMs = 10_000;
    let online = true;
    let saavnShouldSucceed = false;

    configureSaavnFallbackForTest({
        now: () => nowMs,
        canFallback: () => true,
        isOnline: () => online,
        searchJioSaavn: async () => {
            if (!saavnShouldSucceed) throw new Error('JioSaavn unreachable');
            return [];
        },
    });

    const store = useSaavnFallbackStore.getState;

    // Aborted and offline failures (including plain string errors from native) are ignored
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', aborted: true }).opened, false);
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', error: new DOMException('Aborted', 'AbortError') }).opened, false);
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', error: 'Native resolver request failed' }).opened, false);
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', error: 'UnknownHostException: dns failed' }).opened, false);
    online = false;
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', error: new Error('fail') }).opened, false);
    online = true;
    assert.equal(store().recentFailures.length, 0);

    // 1st distinct failure
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', error: new Error('fail 1') }).opened, false);
    // Duplicate retry of t1 does not increment
    assert.equal(store().recordYouTubeFailure({ trackId: 't1', error: new Error('fail 1b') }).opened, false);
    assert.equal(store().recentFailures.length, 1);

    // Advance past 5m window -> t1 expires
    nowMs += WINDOW_MS + 1000;
    assert.equal(store().recordYouTubeFailure({ trackId: 't2', error: new Error('fail 2') }).opened, false);
    assert.equal(store().recentFailures.length, 1);

    // 2nd and 3rd distinct failures while JioSaavn is unreachable -> circuit stays in 'youtube'
    nowMs += 10_000;
    assert.equal(store().recordYouTubeFailure({ trackId: 't3', error: new Error('fail 3') }).opened, false);
    nowMs += 10_000;
    const thirdUnreachable = store().recordYouTubeFailure({ trackId: 't4', error: new Error('fail 4') });
    assert.equal(thirdUnreachable.opened, false);
    assert.equal(store().mode, 'youtube');
    assert.equal(store().recentFailures.length, 3);

    // Once JioSaavn responds (even with 0 matches), lastAlternateReachableAt is recorded and next failure opens circuit
    saavnShouldSucceed = true;
    await store().resolveTrackFallback({ id: 't4', title: 'No Match', author: 'Artist' });
    assert.equal(store().lastAlternateReachableAt, nowMs);

    nowMs += 1000;
    const fourthReachable = store().recordYouTubeFailure({ trackId: 't5', error: new Error('fail 5') });
    assert.equal(fourthReachable.opened, true);
    assert.equal(store().mode, 'jiosaavn-fallback');
    assert.equal(store().sessionBannerVisible, true);
    assert.equal(store().backoffStep, 0);
    assert.equal(store().cooldownUntil, nowMs + BACKOFF_STEPS_MS[0]);
});

test('half-open probe is single-flight, backs off 3m -> 6m -> 10m, and retryYouTube restores youtube', async () => {
    let nowMs = 1_000_000;
    let online = true;
    let hidden = false;
    let probeCalls = 0;
    let probeShouldSucceed = false;
    let releaseProbe;

    configureSaavnFallbackForTest({
        now: () => nowMs,
        canFallback: () => true,
        isOnline: () => online,
        isHidden: () => hidden,
        probeYouTubeHealth: () => {
            probeCalls += 1;
            return new Promise((resolve, reject) => {
                releaseProbe = () => (probeShouldSucceed ? resolve() : reject(new Error('YouTube still down')));
            });
        },
    });

    const store = useSaavnFallbackStore.getState;
    store().recordYouTubeFailure({ trackId: 't1', error: new Error('1') });
    store().recordYouTubeFailure({ trackId: 't2', error: new Error('2') });
    store().recordYouTubeFailure({ trackId: 't3', error: new Error('3'), alternateReachable: true });
    assert.equal(store().mode, 'jiosaavn-fallback');
    assert.equal(store().cooldownUntil, nowMs + 3 * 60_000);

    // Before cooldown: no probe
    assert.equal(await store().maybeProbeRecovery(), false);
    assert.equal(probeCalls, 0);

    // After 3m cooldown, but hidden: no probe
    nowMs += 3 * 60_000;
    hidden = true;
    assert.equal(await store().maybeProbeRecovery(), false);
    assert.equal(probeCalls, 0);
    hidden = false;

    // Single-flight concurrent probes -> only 1 probeYouTubeHealth call
    const p1 = store().maybeProbeRecovery();
    const p2 = store().maybeProbeRecovery();
    assert.equal(probeCalls, 1);
    assert.equal(store().probing, true);
    releaseProbe();
    assert.deepEqual(await Promise.all([p1, p2]), [false, false]);
    assert.equal(store().probing, false);
    assert.equal(store().backoffStep, 1);
    assert.equal(store().cooldownUntil, nowMs + 6 * 60_000);

    // 2nd probe fails -> backs off to 10m
    nowMs += 6 * 60_000;
    const p3 = store().maybeProbeRecovery();
    releaseProbe();
    assert.equal(await p3, false);
    assert.equal(store().backoffStep, 2);
    assert.equal(store().cooldownUntil, nowMs + 10 * 60_000);

    // Manual retryYouTube ignores cooldown and restores youtube on success
    probeShouldSucceed = true;
    const p4 = store().retryYouTube();
    releaseProbe();
    assert.equal(await p4, true);
    assert.equal(store().mode, 'youtube');
    assert.equal(store().sessionBannerVisible, false);
    assert.equal(store().cooldownUntil, null);
    assert.equal(store().backoffStep, 0);
    assert.equal(store().recentFailures.length, 0);
    assert.equal(store().sessionRestoredNotice, 'YouTube playback restored');
});

test('gateway reuses the primary JioSaavn client during an Android outage and restores YouTube', async t => {
    let native = false;
    let now = 60_000;
    let resolverUnavailable = true;
    const resolverUrl = 'https://resolver.test/native';
    const calls = [];
    const song = makeCandidate({ id: 'aaaaaaa0001' });
    let counter = 0;

    t.mock.method(Capacitor, 'isNativePlatform', () => native);
    t.mock.method(globalThis, 'fetch', async input => {
        const url = new URL(input, 'https://catalog.test');
        calls.push([url.pathname, url.searchParams.get('pagination')]);
        if (url.origin === 'https://resolver.test') {
            return new Response(null, { status: resolverUnavailable ? 503 : 200 });
        }
        if (url.pathname === '/api/music/search') {
            return Response.json({
                items: [{ id: song.id, title: song.title, author: song.author }],
                nextCursor: null, completeness: 'complete',
            });
        }
        assert.equal(url.pathname, '/api/search/songs');
        return Response.json({
            success: true,
            data: { results: [{ id: 'abc123', name: song.title, duration: song.durationSec,
                artists: { primary: [{ id: 'artist', name: song.author }] } }] },
            meta: { entitiesDecoded: true, pagination: { hasMore: false, total: 1 } },
        });
    });
    configureSaavnFallbackForTest({
        now: () => now,
        canFallback: () => native,
        isOnline: () => true,
        isHidden: () => false,
        probeYouTubeHealth: async signal => {
            const response = await fetch(resolverUrl, { signal });
            if (!response.ok) throw new Error(`Native media endpoint returned ${response.status}`);
        },
    });
    const { getAppMusicGateway } = await server.ssrLoadModule('/web/src/services/music/appCollections.ts');
    const { resolveAndRecordYouTubeFallback } = await server.ssrLoadModule('/web/src/lib/modules/playback/failover.ts');
    const primary = getAppMusicGateway();
    assert.equal(primary.provider, 'jiosaavn');
    native = true;
    const assertSearch = async provider => {
        const result = await getAppMusicGateway().search({ kind: 'song', query: `Routing probe ${counter++}` });
        assert.equal(result.ok, true, JSON.stringify(result));
        assert.equal(result.data.items[0].entity.ref.provider, provider);
    };
    const failPlayback = async id => {
        const signal = new AbortController().signal;
        const denied = await fetch(resolverUrl, { signal });
        assert.equal(denied.status, 503);
        return resolveAndRecordYouTubeFallback({
            song: { ...song, id }, error: new Error(`Native media endpoint returned ${denied.status}`),
            signal, isStale: () => false,
        });
    };

    await assertSearch('youtube');
    const first = await failPlayback(song.id);
    assert.equal(first.match?.matchedTrack.id, 'jiosaavn:abc123');
    assert.equal(useSaavnFallbackStore.getState().mode, 'youtube');
    await assertSearch('youtube');
    await failPlayback('aaaaaaa0002');
    await failPlayback('aaaaaaa0003');
    assert.equal(useSaavnFallbackStore.getState().mode, 'jiosaavn-fallback');
    assert.equal(getAppMusicGateway(), primary);
    await assertSearch('jiosaavn');
    assert.deepEqual(calls.at(-1), ['/api/search/songs', 'gateway-v1']);

    now += BACKOFF_STEPS_MS[0] + 1;
    resolverUnavailable = false;
    await useSaavnFallbackStore.getState().maybeProbeRecovery();
    assert.equal(useSaavnFallbackStore.getState().mode, 'youtube');
    await assertSearch('youtube');
    assert.equal(song.id, 'aaaaaaa0001');
    assert.equal(storageMap.has('m14u-web-catalog'), false);
});

test('C2: mid-probe reset() and setEnabled(false) abort probe, prevent stale commits, and preserve single-flight', async () => {
    let nowMs = 2_000_000;
    const probeSignals = [];
    const resolvers = [];

    configureSaavnFallbackForTest({
        now: () => nowMs,
        canFallback: () => true,
        isOnline: () => true,
        isHidden: () => false,
        probeYouTubeHealth: (signal) => {
            probeSignals.push(signal);
            return new Promise((resolve, reject) => {
                resolvers.push({ resolve, reject });
            });
        },
    });

    const store = useSaavnFallbackStore.getState;
    store().recordYouTubeFailure({ trackId: 'a1', error: new Error('1') });
    store().recordYouTubeFailure({ trackId: 'a2', error: new Error('2') });
    store().recordYouTubeFailure({ trackId: 'a3', error: new Error('3'), alternateReachable: true });
    assert.equal(store().mode, 'jiosaavn-fallback');

    // Start probe #1, then call setEnabled(false) mid-probe
    const p1 = store().retryYouTube();
    assert.equal(probeSignals[0].aborted, false);
    store().setEnabled(false);
    assert.equal(probeSignals[0].aborted, true);
    assert.equal(store().probing, false);
    assert.equal(store().enabled, false);

    // Settling probe #1 must NOT overwrite disabled state or set sessionRestoredNotice
    resolvers[0].resolve();
    assert.equal(await p1, false);
    assert.equal(store().enabled, false);
    assert.equal(store().mode, 'youtube');
    assert.equal(store().sessionRestoredNotice, null);

    // Re-enable, open circuit, start probe #2, then reset() mid-probe, then start probe #3
    store().setEnabled(true);
    store().recordYouTubeFailure({ trackId: 'b1', error: new Error('1') });
    store().recordYouTubeFailure({ trackId: 'b2', error: new Error('2') });
    store().recordYouTubeFailure({ trackId: 'b3', error: new Error('3'), alternateReachable: true });

    const p2 = store().retryYouTube();
    assert.equal(probeSignals[1].aborted, false);
    store().reset();
    assert.equal(probeSignals[1].aborted, true);
    assert.equal(store().probing, false);

    // Re-open circuit and start probe #3 while probe #2 has not yet settled
    store().recordYouTubeFailure({ trackId: 'c1', error: new Error('1') });
    store().recordYouTubeFailure({ trackId: 'c2', error: new Error('2') });
    store().recordYouTubeFailure({ trackId: 'c3', error: new Error('3'), alternateReachable: true });
    const p3 = store().retryYouTube();
    assert.equal(store().probing, true);

    // Probe #2 settles with error — MUST NOT clear probe #3's probing/single-flight or overwrite state
    resolvers[1].reject(new Error('stale probe error'));
    assert.equal(await p2, false);
    assert.equal(store().probing, true);
    assert.equal(store().lastError, '3');

    // Concurrent call while probe #3 is in flight must reuse probe #3 (single-flight)
    const p3Dup = store().retryYouTube();
    assert.equal(probeSignals.length, 3);
    resolvers[2].resolve();
    assert.deepEqual(await Promise.all([p3, p3Dup]), [true, true]);
    assert.equal(store().mode, 'youtube');
    assert.equal(store().probing, false);
});

test('M5: resolveTrackFallback aborts cleanly if fallback is disabled mid-search', async () => {
    let releaseSearch;
    configureSaavnFallbackForTest({
        now: () => 3_000_000,
        canFallback: () => true,
        isOnline: () => true,
        searchJioSaavn: () => new Promise((resolve) => {
            releaseSearch = () => resolve([makeCandidate()]);
        }),
        jioSaavnAudioUrl: (id, options) => (options?.allowNative ? `https://render.test/${id}` : null),
    });

    const pending = useSaavnFallbackStore.getState().resolveTrackFallback({
        id: 'yt_mid_disable',
        title: 'Faded',
        author: 'Alan Walker',
        durationSec: 212,
    });

    useSaavnFallbackStore.getState().setEnabled(false);
    releaseSearch();

    assert.equal(await pending, null);
    assert.equal(useSaavnFallbackStore.getState().activeTrackNotice, null);
    assert.equal(useSaavnFallbackStore.getState().lastAlternateReachableAt, null);
});

for (const [label, invalidate] of [
    ['reset', store => store.reset()],
    ['disable and re-enable', store => { store.setEnabled(false); store.setEnabled(true); }],
]) {
    test(`stale fallback search cannot update reachability or notice after ${label}`, async () => {
        let completeSearch;
        configureSaavnFallbackForTest({
            canFallback: () => true,
            isOnline: () => true,
            searchJioSaavn: () => new Promise(resolve => { completeSearch = resolve; }),
        });
        const state = useSaavnFallbackStore.getState;
        const pending = state().resolveTrackFallback({ id: 'yt1', title: 'Faded', author: 'Alan Walker' });
        invalidate(state());
        assert.equal(state().enabled, true);
        completeSearch([makeCandidate()]);

        assert.equal(await pending, null);
        assert.equal(state().lastAlternateReachableAt, null);
        assert.equal(state().activeTrackNotice, null);
    });
}

test('M4: raceWithSignal rejects stalled requests immediately when probe signal aborts', async () => {
    const stalled = new Promise(() => {});
    const ac = new AbortController();
    const raced = raceWithSignal(stalled, ac.signal);
    ac.abort(new DOMException('Probe timed out', 'TimeoutError'));
    await assert.rejects(raced, { name: 'TimeoutError' });
});

test('getStreamData extraction error triggers F3 when JioSaavn is reachable, and failed search clears lastAlternateReachableAt', async () => {
    let nowMs = 4_000_000;
    let saavnReachable = true;

    configureSaavnFallbackForTest({
        now: () => nowMs,
        canFallback: () => true,
        isOnline: () => true,
        searchJioSaavn: async () => {
            if (!saavnReachable) throw new Error('JioSaavn 503');
            return [makeCandidate()];
        },
        jioSaavnAudioUrl: (id, options) => (options?.allowNative ? `https://render.test/${id}` : null),
    });

    const store = useSaavnFallbackStore.getState;
    const ytErr = new Error('No audio stream provider responded with a playable stream');

    // Track 1: extraction fails, JioSaavn fallback succeeds -> lastAlternateReachableAt set
    assert.ok(await store().resolveTrackFallback({ id: 'yt1', title: 'Faded', author: 'Alan Walker', durationSec: 212 }));
    assert.equal(store().lastAlternateReachableAt, nowMs);
    assert.equal(store().recordYouTubeFailure({ trackId: 'yt1', error: ytErr }).opened, false);

    // Track 2: extraction fails, JioSaavn search fails -> lastAlternateReachableAt cleared
    nowMs += 5_000;
    saavnReachable = false;
    assert.equal(await store().resolveTrackFallback({ id: 'yt2', title: 'Faded', author: 'Alan Walker', durationSec: 212 }), null);
    assert.equal(store().lastAlternateReachableAt, null);
    assert.equal(store().recordYouTubeFailure({ trackId: 'yt2', error: ytErr }).opened, false);

    // Track 3: extraction fails while JioSaavn is still unreachable -> circuit stays 'youtube'
    nowMs += 5_000;
    const thirdUnreachable = store().recordYouTubeFailure({ trackId: 'yt3', error: ytErr });
    assert.equal(thirdUnreachable.opened, false);
    assert.equal(store().mode, 'youtube');
    assert.equal(store().recentFailures.length, 3);

    // Track 4: JioSaavn recovers -> resolveTrackFallback succeeds and next extraction failure opens F3
    nowMs += 5_000;
    saavnReachable = true;
    assert.ok(await store().resolveTrackFallback({ id: 'yt4', title: 'Faded', author: 'Alan Walker', durationSec: 212 }));
    assert.equal(store().lastAlternateReachableAt, nowMs);
    const fourthReachable = store().recordYouTubeFailure({ trackId: 'yt4', error: ytErr });
    assert.equal(fourthReachable.opened, true);
    assert.equal(store().mode, 'jiosaavn-fallback');
});

test('searchJioSaavn sends format=normalized and obeys meta.entitiesDecoded across mixed origins', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    const requested = [];
    let scenario = 'unified';

    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input));
        requested.push(url.href);
        if (scenario === 'unified') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    results: [
                        {
                            id: 'uni-1',
                            name: 'A &amp; B',
                            duration: '185',
                            language: 'Tamil',
                            artists: {},
                            album: { name: 'Rock &amp; Roll' },
                            image: [{ quality: '150x150', url: 'https://c.saavncdn.com/150.jpg' }, { quality: '500x500', url: 'https://c.saavncdn.com/500.jpg' }],
                        },
                        {
                            id: 'uni-2',
                            name: 'Solo Song',
                            duration: 210,
                            language: 'Hindi',
                        },
                    ],
                },
            });
        }
        if (scenario === 'legacy-render') {
            if (url.origin === jioSaavnSearchOrigin) {
                return new Response(null, { status: 502 });
            }
            return Response.json({
                success: true,
                data: {
                    results: [
                        {
                            id: 'ren-1',
                            name: 'A &amp;amp; B &#039;Live&#039;',
                            duration: '212',
                            album: { name: 'Quotes &quot;EP&quot;' },
                        },
                    ],
                },
            });
        }
        // legacy-vercel (no meta.entitiesDecoded, partial decoded text)
        return Response.json({
            success: true,
            data: {
                results: [
                    {
                        id: 'ver-1',
                        name: 'Decoded & Still &amp; Encoded',
                        duration: '95',
                        language: 'Gujarati',
                        artists: { primary: [{ name: 'Artist &amp; Co' }] },
                        album: { name: 'Album "One"' },
                    },
                ],
            },
        });
    });

    const ac = new AbortController();
    const unified = await searchJioSaavn('rock', ac.signal, 10);
    assert.match(requested[0], /format=normalized/);
    assert.equal(unified.length, 2);
    assert.equal(unified[0].title, 'A &amp; B'); // NOT double-decoded when meta.entitiesDecoded === true
    assert.equal(unified[0].album?.name, 'Rock &amp; Roll');
    assert.equal(unified[0].durationSec, 185);
    assert.equal(unified[0].duration, '3:05');
    assert.equal(unified[0].language, 'tamil');
    assert.equal(unified[0].author, '');
    assert.equal(unified[0].img, 'https://c.saavncdn.com/500.jpg');
    assert.equal(unified[1].author, '');
    assert.equal(unified[1].album, null);
    assert.equal(unified[1].durationSec, 210);
    assert.equal(unified[1].duration, '3:30');
    assert.equal(unified[1].language, 'hindi');

    scenario = 'legacy-render';
    const legacyRender = await searchJioSaavn('live', ac.signal);
    assert.equal(legacyRender[0].title, "A &amp; B 'Live'");
    assert.equal(legacyRender[0].album?.name, 'Quotes "EP"');
    assert.equal(legacyRender[0].durationSec, 212);
    assert.equal(legacyRender[0].duration, '3:32');
    assert.equal(legacyRender[0].language, undefined);
    assert.equal(legacyRender[0].author, '');

    scenario = 'legacy-vercel';
    const legacyVercel = await searchJioSaavn('album', ac.signal);
    assert.equal(legacyVercel[0].title, 'Decoded & Still & Encoded');
    assert.equal(legacyVercel[0].author, 'Artist & Co');
    assert.equal(legacyVercel[0].album?.name, 'Album "One"');
    assert.equal(legacyVercel[0].durationSec, 95);
    assert.equal(legacyVercel[0].duration, '1:35');
    assert.equal(legacyVercel[0].language, 'gujarati');
});

test('Home uses search before release approval even when both origins serve discovery, then supports both rollback orders', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    const hits = [];
    let primaryCaps = ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'];
    let secondaryCaps = ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'];
    let primaryTrendingStatus = 200;
    let primaryBrowseStatus = 200;
    const primaryTrendingPayload = {
        success: true,
        meta: { entitiesDecoded: true },
        data: {
            languages: ['tamil'],
            songs: [
                {
                    id: 'tr-pri-1',
                    name: 'Primary Trending &amp; Hit',
                    duration: 195,
                    language: 'tamil',
                    artists: { primary: [{ name: 'Primary Artist' }] },
                },
            ],
            playlists: [],
            albums: [],
        },
    };
    const secondaryTrendingPayload = {
        success: true,
        meta: { entitiesDecoded: true },
        data: {
            languages: ['tamil'],
            songs: [
                {
                    id: 'tr-1',
                    name: 'Trending &amp; Hit',
                    duration: 200,
                    language: 'tamil',
                    artists: { primary: [{ name: 'Anirudh' }] },
                },
            ],
            playlists: [
                {
                    id: 'pl-1',
                    name: 'Tamil &amp; Hits',
                    url: 'https://www.jiosaavn.com/featured/tamil-hits/pl-1',
                    image: [{ quality: '500x500', url: 'https://c.saavncdn.com/pl-500.jpg' }],
                    language: 'tamil',
                },
            ],
            albums: [],
        },
    };
    let primaryBrowsePayload = {
        success: true,
        meta: { entitiesDecoded: true },
        data: {
            languages: ['tamil'],
            charts: [{ id: 'ch-1', name: 'Top 50 &amp; More', url: 'https://www.jiosaavn.com/featured/top/ch-1', image: [], language: null }],
            moods: [{ id: 'm-1', name: 'Chill &amp; Vibe', items: [{ id: 'pl-2', name: 'Chill Mix', url: '', image: [], language: 'english' }] }],
            genres: [{ id: 'g-1', name: 'Pop', items: [{ id: 'pl-3', name: 'Pop Now', url: '', image: [], language: null }] }],
            featuredPlaylists: [{ id: 'fp-1', name: 'Featured &amp; Hits', url: 'https://www.jiosaavn.com/featured/hits/fp-1', image: [], language: 'tamil' }],
        },
    };
    let secondaryBrowsePayload = primaryBrowsePayload;

    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input));
        hits.push(url.href);
        if (canonicalMetadataPath(url) === '/api/version') {
            const caps = url.origin === jioSaavnSearchOrigin ? primaryCaps : secondaryCaps;
            if (!caps) return new Response(null, { status: 404 });
            return Response.json({
                success: true,
                data: { contractVersion: 1, commit: url.origin === jioSaavnSearchOrigin ? 'sha1-vercel' : 'sha1-render', mode: url.origin === jioSaavnSearchOrigin ? 'redirect' : 'metadata', capabilities: caps },
            });
        }
        if (canonicalMetadataPath(url) === '/api/trending') {
            if (url.origin === jioSaavnSearchOrigin) {
                if (primaryTrendingStatus !== 200) {
                    return Response.json({ success: false, message: 'Unavailable' }, { status: primaryTrendingStatus });
                }
                return Response.json(primaryTrendingPayload);
            }
            return Response.json(secondaryTrendingPayload);
        }
        if (canonicalMetadataPath(url) === '/api/browse') {
            if (url.origin === jioSaavnSearchOrigin) {
                if (primaryBrowseStatus !== 200) {
                    return Response.json({ success: false, message: 'Not found' }, { status: primaryBrowseStatus });
                }
                return Response.json(primaryBrowsePayload);
            }
            return Response.json(secondaryBrowsePayload);
        }
        if (canonicalMetadataPath(url).endsWith('/suggestions')) {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: [{ id: 'gate-sug-1', name: 'Gate Suggestion', duration: 200, language: 'tamil' }],
            });
        }
        if (canonicalMetadataPath(url) === '/api/search/songs') {
            const q = url.searchParams.get('query');
            if (q === 'hindi top songs') {
                return Response.json({ success: true, meta: { entitiesDecoded: true }, data: { results: [] } });
            }
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    results: [
                        { id: `sr-${(q || 'any').replace(/\s+/g, '-')}`, name: `Search ${q}`, duration: 180, language: q?.split(' ')[0] || 'english', artists: { primary: [{ name: 'Singer' }] } },
                    ],
                },
            });
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });

    const preApprovalShelves = await getJioSaavnShelves(['tamil', 'korean']);
    assert.equal(preApprovalShelves.length, 2);
    assert.equal(preApprovalShelves[0].tracks[0].title, 'Search tamil top songs');
    assert.equal(preApprovalShelves[1].tracks[0].title, 'Search korean top songs');
    assert.equal((await getJioSaavnBrowseDiscovery(['tamil'])).ok, false);
    const preApprovalForYou = await getJioSaavnForYou({
        recentTracks: [makeCandidate({ id: 'jiosaavn:seed-unapproved', title: 'Seed Song', author: 'Seed Artist' })],
        languages: ['tamil'],
    });
    assert.equal(preApprovalForYou.tracks[0].title, 'Search tamil top songs');
    assert.ok(hits.every(h => new URL(h).pathname === '/api/search/songs'));

    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'sha1-vercel' });
    hits.length = 0;
    const shelves = await getJioSaavnShelves(['tamil', 'korean']);
    assert.equal(shelves.length, 2);
    assert.equal(shelves[0].language, 'tamil');
    assert.equal(shelves[0].tracks[0].id, 'jiosaavn:tr-pri-1');
    assert.equal(shelves[0].tracks[0].title, 'Primary Trending &amp; Hit'); // entitiesDecoded respected
    // Unsupported discovery language ('korean') skips /api/trending?languages=korean and uses search directly
    assert.equal(shelves[1].language, 'korean');
    assert.equal(shelves[1].tracks[0].title, 'Search korean top songs');

    // 3a. Rollback order 1: Primary rolled back (404/503 on /api/trending or missing cap on /api/version) -> fails over to secondary
    resetJioSaavnVersionCacheForTest();
    hits.length = 0;
    primaryCaps = ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'];
    primaryTrendingStatus = 404;
    const globalTopPrimary404 = await getJioSaavnGlobalTop('tamil');
    assert.equal(globalTopPrimary404[0].id, 'jiosaavn:tr-1');
    assert.equal(hits.some(h => h.startsWith(`${jioSaavnSearchOrigin}/api/trending`)), true);
    assert.equal(hits.some(h => h.startsWith(`${WORKER_ORIGIN}/api/jiosaavn/trending`)), true);

    resetJioSaavnVersionCacheForTest();
    primaryTrendingStatus = 503;
    const globalTopPrimary503 = await getJioSaavnGlobalTop('tamil');
    assert.equal(globalTopPrimary503[0].id, 'jiosaavn:tr-1');

    resetJioSaavnVersionCacheForTest();
    hits.length = 0;
    primaryCaps = ['search', 'audio', 'version'];
    const globalTopPrimaryStale = await getJioSaavnGlobalTop('tamil');
    assert.equal(globalTopPrimaryStale[0].id, 'jiosaavn:tr-1');
    assert.equal(hits.some(h => h.startsWith(`${jioSaavnSearchOrigin}/api/trending`)), false);

    // 3b. Rollback order 2: Secondary rolled back (404/lacks discovery) while primary is healthy -> primary still serves discovery
    resetJioSaavnVersionCacheForTest();
    hits.length = 0;
    primaryCaps = ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'];
    primaryTrendingStatus = 200;
    secondaryCaps = null;
    const globalTopSecondaryRolledBack = await getJioSaavnGlobalTop('tamil');
    assert.equal(globalTopSecondaryRolledBack[0].id, 'jiosaavn:tr-pri-1');

    // 4. Both origins rolled back / empty discovery -> degrades to searchJioSaavn and treats authoritative empty [] without error
    resetJioSaavnVersionCacheForTest();
    primaryCaps = null;
    secondaryCaps = null;
    const degradedShelves = await getJioSaavnShelves(['hindi', 'tamil']);
    assert.deepEqual(degradedShelves[0], { language: 'hindi', label: 'Hindi', tracks: [] }); // no error on authoritative empty
    assert.equal(degradedShelves[1].tracks[0].title, 'Search tamil top songs');

    const degradedPicks = await getJioSaavnLanguagePicks(['tamil', 'hindi', 'punjabi', 'telugu']);
    assert.equal(degradedPicks.length, 2); // capped at 3 languages, 'hindi' returned []

    // 5. Browse discovery normalizes charts/moods/genres obeying entitiesDecoded and failing over cleanly
    resetJioSaavnVersionCacheForTest();
    primaryCaps = ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'];
    secondaryCaps = ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'];
    primaryBrowseStatus = 200;
    const browse = await getJioSaavnBrowseDiscovery(['tamil']);
    assert.equal(browse.ok, true);
    assert.equal(browse.charts[0].name, 'Top 50 &amp; More');
    assert.equal(browse.moods[0].name, 'Chill &amp; Vibe');
    assert.equal(browse.genres[0].items[0].name, 'Pop Now');

    // Primary browse 404 fails over cleanly to secondary after release approval
    primaryBrowseStatus = 404;
    const browseFailover = await getJioSaavnBrowseDiscovery(['tamil']);
    assert.equal(browseFailover.ok, true);
    assert.equal(browseFailover.charts[0].id, 'ch-1');

    // Partial Home browse keeps the populated lanes. Filtered browse still returns charts.
    primaryBrowseStatus = 200;
    const savedBrowsePayload = primaryBrowsePayload;
    for (const partialBrowse of [
        { ...savedBrowsePayload.data, moods: [] },
        { ...savedBrowsePayload.data, genres: [{ id: 'g-empty', name: 'Empty Genre', items: [] }] },
        { ...savedBrowsePayload.data, featuredPlaylists: [] },
    ]) {
        primaryBrowsePayload = { ...savedBrowsePayload, data: partialBrowse };
        secondaryBrowsePayload = primaryBrowsePayload;
        const partial = await getJioSaavnBrowseDiscovery(['tamil']);
        assert.equal(partial.ok, true);
        assert.equal(partial.charts[0].id, 'ch-1');
        assert.deepEqual(partial.moods.map(group => group.id), partialBrowse.moods.map(group => group.id));
        assert.deepEqual(partial.genres.map(group => [group.id, group.items.length]),
            partialBrowse.genres.map(group => [group.id, group.items.length]));
        assert.deepEqual(partial.featuredPlaylists.map(playlist => playlist.id),
            partialBrowse.featuredPlaylists.map(playlist => playlist.id));
        assert.equal((await getJioSaavnBrowse({ languages: ['tamil'], type: 'charts' }))?.charts[0].id, 'ch-1');
    }

    // Unusable empty browse across both origins degrades cleanly to ok: false
    resetJioSaavnVersionCacheForTest();
    primaryBrowsePayload = { success: true, meta: { entitiesDecoded: true }, data: { languages: [], charts: [], moods: [], genres: [], featuredPlaylists: [] } };
    secondaryBrowsePayload = { success: true, meta: { entitiesDecoded: true }, data: { languages: [], charts: [], moods: [], genres: [], featuredPlaylists: [] } };
    const emptyBrowse = await getJioSaavnBrowse(['tamil']);
    assert.equal(emptyBrowse, null);
});

test('recommendSaavnTracks uses /api/songs/:id/suggestions with exclusion and falls back when 404/partial', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    const hits = [];
    let mode = 'full';

    const makeWireSong = (id, name, artist = 'Seed Artist') => ({
        id,
        name,
        duration: 200,
        artists: { primary: [{ name: artist }] },
    });

    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input));
        hits.push(canonicalMetadataPath(url));
        if (canonicalMetadataPath(url) === '/api/version') {
            return Response.json({
                success: true,
                data: { contractVersion: 1, commit: 'sha2', mode: url.origin === jioSaavnSearchOrigin ? 'redirect' : 'metadata', capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'] },
            });
        }
        if (canonicalMetadataPath(url) === '/api/songs/seed-1/suggestions') {
            if (mode === 'full') {
                return Response.json({
                    success: true,
                    meta: { entitiesDecoded: true },
                    data: [
                        makeWireSong('seed-1', 'Seed Song'),
                        makeWireSong('seed-copy', 'Seed Song (From "Movie")'),
                        makeWireSong('excl-id', 'Should Exclude ID'),
                        makeWireSong('excl-ident', 'Excluded Identity', 'Other Artist'),
                        ...Array.from({ length: 8 }, (_, i) => makeWireSong(`sug-${i}`, `Suggested ${i}`)),
                    ],
                });
            }
            if (mode === 'partial') {
                return Response.json({
                    success: true,
                    meta: { entitiesDecoded: true },
                    data: [makeWireSong('sug-only', 'Suggested Only')],
                });
            }
            return Response.json({ success: false, message: 'no suggestions found for the given song' }, { status: 404 });
        }
        if (canonicalMetadataPath(url) === '/api/search/songs' && url.searchParams.get('query') === 'Seed Artist') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    results: Array.from({ length: 8 }, (_, i) => makeWireSong(`art-${i}`, `Artist Song ${i}`)),
                },
            });
        }
        throw new Error(`Unexpected fetch: ${url.href}`);
    });

    const ac = new AbortController();
    // 1. Full suggestions satisfy batch size without calling artist search or YouTube
    const full = await recommendSaavnTracks(
        {
            id: 'jiosaavn:seed-1',
            title: 'Seed Song',
            artist: 'Seed Artist',
            exclude: ['excluded identity|other artist'],
            excludeIds: ['jiosaavn:excl-id'],
        },
        ac.signal,
    );
    assert.equal(full.length, 8);
    assert.equal(full[0].id, 'jiosaavn:sug-0');
    assert.equal(hits.includes('/api/search/songs'), false);

    // 2. Partial suggestions top up seamlessly via artist search
    hits.length = 0;
    mode = 'partial';
    const partial = await recommendSaavnTracks(
        { id: 'jiosaavn:seed-1', title: 'Seed Song', artist: 'Seed Artist' },
        ac.signal,
    );
    assert.equal(partial.length, 8);
    assert.equal(partial[0].id, 'jiosaavn:sug-only');
    assert.equal(partial[1].id, 'jiosaavn:art-0');

    // 3. 404 suggestions fall back seamlessly to artist search
    hits.length = 0;
    mode = 'not-found';
    const fallback = await recommendSaavnTracks(
        { id: 'jiosaavn:seed-1', title: 'Seed Song', artist: 'Seed Artist' },
        ac.signal,
    );
    assert.equal(fallback.length, 8);
    assert.equal(fallback[0].id, 'jiosaavn:art-0');

    // 4. getJioSaavnForYou composes local seed + approved suggestions and filters history
    resetJioSaavnVersionCacheForTest();
    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'sha2' });
    mode = 'full';
    const forYou = await getJioSaavnForYou({
        recentTracks: [
            { id: 'jiosaavn:seed-1', title: 'Seed Song', author: 'Seed Artist', authorId: '', duration: '3:20', type: 'song' },
            { id: 'jiosaavn:sug-0', title: 'Suggested 0', author: 'Seed Artist', authorId: '', duration: '3:20', type: 'song' },
        ],
        languages: ['tamil'],
        limit: 4,
    });
    assert.equal(forYou.ok, true);
    assert.equal(forYou.seed?.id, 'jiosaavn:seed-1');
    assert.equal(forYou.tracks.length, 4);
    assert.equal(forYou.tracks.some(track => track.id === 'jiosaavn:sug-0'), false);
});

test('Saavn queue uses Worker suggestions before YouTube related tracks cross-matched to Saavn', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    let workerHasSuggestions = true;
    const calls = [];
    const makeSong = (id, name, artist) => ({ id, name, artists: { primary: [{ name: artist }] } });
    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input), 'https://app.test');
        const path = canonicalMetadataPath(url);
        const worker = url.pathname.startsWith('/api/jiosaavn/');
        calls.push([path, worker]);
        if (path === '/api/version') {
            return Response.json({ success: true, data: {
                contractVersion: 1,
                commit: worker ? 'worker-sha' : 'vercel-sha',
                mode: 'redirect',
                capabilities: ['search', 'version', 'trending', 'browse', 'suggestions'],
            } });
        }
        if (path === '/api/songs/seed/suggestions') {
            if (!worker || !workerHasSuggestions) {
                return Response.json({ success: false, message: 'no suggestions found for the given song' }, { status: 404 });
            }
            return Response.json({ success: true, data: Array.from({ length: 8 }, (_, i) =>
                makeSong(`related-${i}`, `Related Song ${i}`, 'Seed Artist'),
            ) });
        }
        if (path === '/api/search/songs') {
            const results = url.searchParams.get('query') === 'Related Song Related Artist'
                ? [makeSong('wrong-artist', 'Related Song', 'Another Artist'), makeSong('match', 'Related Song', 'Related Artist')]
                : [];
            return Response.json({ success: true, data: { results } });
        }
        if (path === '/api/search') {
            assert.equal(url.searchParams.get('catalog'), 'youtube');
            return Response.json([{ id: 'abcdefghijk', title: 'Seed Song', author: 'Seed Artist', type: 'song' }]);
        }
        if (path === '/api/up-next') {
            assert.equal(url.searchParams.get('id'), 'abcdefghijk');
            return Response.json([{ id: 'lmnopqrstuv', title: 'Related Song', author: 'Related Artist', type: 'song' }]);
        }
        throw new Error(`Unexpected fetch: ${url.href}`);
    });
    const seed = { id: 'jiosaavn:seed', title: 'Seed Song', artist: 'Seed Artist' };
    const signal = new AbortController().signal;
    const fromWorker = await recommendSaavnTracks(seed, signal);
    assert.equal(fromWorker.length, 8);
    assert.equal(fromWorker[0].id, 'jiosaavn:related-0');
    assert.deepEqual(calls.filter(([path]) => path.endsWith('/suggestions')), [
        ['/api/songs/seed/suggestions', false],
        ['/api/songs/seed/suggestions', true],
    ]);
    assert.ok(calls.every(([path]) => path !== '/api/search' && path !== '/api/up-next'));

    workerHasSuggestions = false;
    calls.length = 0;
    const fromYouTube = await recommendSaavnTracks(seed, signal);
    assert.deepEqual(fromYouTube.map(track => track.id), ['jiosaavn:match']);
    const sequence = calls.map(([path]) => path);
    assert.ok(sequence.indexOf('/api/search/songs') < sequence.indexOf('/api/search'));
    assert.ok(sequence.indexOf('/api/search') < sequence.indexOf('/api/up-next'));
});

test('getDiagnostics updates jiosaavn streamPrimary and discovery helpers enforce isNative()', async (t) => {
    let nativeFlag = false;
    t.mock.method(Capacitor, 'isNativePlatform', () => nativeFlag);

    const webDiag = getDiagnostics('jiosaavn');
    assert.equal(webDiag.streamPrimary, 'Vercel (302) → Cloudflare Worker (302) → Render (AAC byte-ranges)');
    assert.equal(webDiag.catalogName, 'JioSaavn');

    nativeFlag = true;
    const nativeDiag = getDiagnostics('jiosaavn');
    assert.equal(nativeDiag.platform, 'Android (Capacitor Native)');

    await assert.rejects(getJioSaavnTrending(), /JioSaavn is only available on the website/);
    await assert.rejects(getJioSaavnBrowse(), /JioSaavn is only available on the website/);
    await assert.rejects(getJioSaavnSuggestions('abc123'), /JioSaavn is only available on the website/);
    await assert.rejects(getJioSaavnBrowseDiscovery(['tamil']), /JioSaavn is only available on the website/);
    await assert.rejects(getJioSaavnForYou(), /JioSaavn is only available on the website/);

    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input));
        if (canonicalMetadataPath(url) === '/api/version') {
            return Response.json({
                success: true,
                data: {
                    contractVersion: 1,
                    commit: 'sha-nat',
                    mode: 'redirect',
                    capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/trending') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    songs: [{ id: 'nat-tr', name: 'Native Trending', duration: 180, language: 'tamil', artists: { primary: [{ name: 'Artist' }] } }],
                    playlists: [],
                    albums: [],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/browse') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    charts: [{ id: 'nat-ch', name: 'Native Chart', url: 'https://www.jiosaavn.com/featured/nat/nat-ch', language: 'tamil' }],
                    moods: [{ id: 'nat-m', name: 'Native Mood', items: [{ id: 'nat-mi', name: 'Mood Item', url: '', language: 'tamil' }] }],
                    genres: [{ id: 'nat-g', name: 'Native Genre', items: [{ id: 'nat-gi', name: 'Genre Item', url: '', language: 'tamil' }] }],
                    featuredPlaylists: [{ id: 'nat-fp', name: 'Native Featured', url: '', language: 'tamil' }],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/songs/abc123/suggestions') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: [{ id: 'nat-sug', name: 'Native Suggestion', duration: 200, language: 'tamil', artists: { primary: [{ name: 'Artist' }] } }],
            });
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });

    const natTrending = await getJioSaavnTrending({ languages: ['tamil'], options: { allowNative: true } });
    assert.equal(natTrending?.songs[0].id, 'jiosaavn:nat-tr');
    const natBrowse = await getJioSaavnBrowse({ languages: ['tamil'], options: { allowNative: true } });
    assert.equal(natBrowse?.charts[0].id, 'nat-ch');
    const natSuggestions = await getJioSaavnSuggestions('abc123', { options: { allowNative: true } });
    assert.equal(natSuggestions[0].id, 'jiosaavn:nat-sug');
});

test('discovery language filter preserves all 16 JioSaavn languages and handles unsupported languages consistently', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    const hits = [];
    let versionHasDiscovery = true;
    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'sha-lang' });

    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input));
        hits.push(`${canonicalMetadataPath(url)}${url.search}`);
        if (canonicalMetadataPath(url) === '/api/version') {
            return Response.json({
                success: true,
                data: {
                    contractVersion: 1,
                    commit: 'sha-lang',
                    mode: url.origin === jioSaavnSearchOrigin ? 'redirect' : 'metadata',
                    capabilities: versionHasDiscovery
                        ? ['search', 'audio', 'version', 'trending', 'browse', 'suggestions']
                        : ['search', 'audio', 'version'],
                },
            });
        }
        const reqLangs = (url.searchParams.get('languages') || '').split(',').filter(Boolean);
        const firstLang = reqLangs[0] || 'hindi';
        if (canonicalMetadataPath(url) === '/api/trending') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: reqLangs,
                    songs: [{ id: `tr-${firstLang}`, name: `Song ${firstLang}`, duration: 190, language: firstLang }],
                    playlists: [{ id: `pl-${firstLang}`, name: `List ${firstLang}`, url: '', language: firstLang }],
                    albums: [{ id: `al-${firstLang}`, name: `Album ${firstLang}`, url: '', language: firstLang }],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/browse') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: reqLangs,
                    charts: [{ id: `ch-${firstLang}`, name: `Chart ${firstLang}`, url: '', language: firstLang }],
                    moods: [{ id: `m-${firstLang}`, name: `Mood ${firstLang}`, items: [{ id: `mi-${firstLang}`, name: `Mood Item ${firstLang}`, url: '', language: firstLang }] }],
                    genres: [{ id: `g-${firstLang}`, name: `Genre ${firstLang}`, items: [{ id: `gi-${firstLang}`, name: `Genre Item ${firstLang}`, url: '', language: firstLang }] }],
                    featuredPlaylists: [{ id: `fp-${firstLang}`, name: `Featured ${firstLang}`, url: '', language: firstLang }],
                },
            });
        }
        if (canonicalMetadataPath(url).endsWith('/suggestions')) {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: [{ id: `sug-${firstLang}`, name: `Sug ${firstLang}`, duration: 205, language: firstLang }],
            });
        }
        if (canonicalMetadataPath(url) === '/api/search/songs') {
            const q = url.searchParams.get('query') || '';
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    results: [{ id: `sr-${q.replace(/\s+/g, '-')}`, name: `Search ${q}`, duration: 185, language: q.split(' ')[0] }],
                },
            });
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });

    // All 16 supported languages (including the 7 JioSaavn-only ones) are preserved on outbound queries & returned metadata
    const groups = [
        ['gujarati', 'bhojpuri', 'urdu'],
        ['haryanvi', 'rajasthani', 'odia'],
        ['assamese'],
    ];
    for (const group of groups) {
        const tr = await getJioSaavnTrending({ languages: group });
        assert.deepEqual(tr?.languages, group);
        assert.equal(tr?.songs[0].language, group[0]);
        assert.equal(tr?.playlists[0].language, group[0]);
        assert.equal(tr?.albums[0].language, group[0]);

        const br = await getJioSaavnBrowse({ languages: group });
        assert.deepEqual(br?.languages, group);
        assert.equal(br?.charts[0].language, group[0]);

        const sugs = await getJioSaavnSuggestions('seed-lang', { languages: group });
        assert.equal(sugs[0].language, group[0]);
    }
    assert.equal(JIOSAAVN_DISCOVERY_LANGUAGES.size, 16);

    // Explicit unsupported-only languages (e.g. 'korean') skip discovery consistently without sending unfiltered requests
    hits.length = 0;
    assert.equal(await getJioSaavnTrending({ languages: ['korean'] }), null);
    assert.equal(await getJioSaavnBrowse({ languages: ['korean'] }), null);
    assert.deepEqual(await getJioSaavnSuggestions('seed-lang', { languages: ['korean'] }), []);
    assert.equal(hits.some(h => h.startsWith('/api/trending') || h.startsWith('/api/browse') || h.includes('/suggestions')), false);

    // Mixed supported + unsupported filters to the supported subset consistently across all three
    hits.length = 0;
    const mixedTr = await getJioSaavnTrending({ languages: ['tamil', 'korean'] });
    const mixedBr = await getJioSaavnBrowse({ languages: ['tamil', 'korean'] });
    const mixedSug = await getJioSaavnSuggestions('seed-lang', { languages: ['tamil', 'korean'] });
    assert.deepEqual(mixedTr?.languages, ['tamil']);
    assert.deepEqual(mixedBr?.languages, ['tamil']);
    assert.equal(mixedSug[0].language, 'tamil');
    assert.equal(hits.filter(h => h.includes('languages=tamil')).length, 3);

    // Home discovery wrappers preserve JioSaavn-only languages ('gujarati') in outbound requests and search fallback
    hits.length = 0;
    const gujTop = await getJioSaavnGlobalTop('gujarati');
    assert.equal(gujTop[0].id, 'jiosaavn:tr-gujarati');
    assert.equal(hits.some(h => h === '/api/trending?languages=gujarati&type=songs'), true);
    assert.equal(hits.some(h => h === '/api/trending?type=songs'), false);

    hits.length = 0;
    const gujShelves = await getJioSaavnShelves(['gujarati', 'tamil']);
    assert.equal(gujShelves.length, 2);
    assert.equal(gujShelves[0].language, 'gujarati');
    assert.equal(gujShelves[0].tracks[0].id, 'jiosaavn:tr-gujarati');
    assert.equal(gujShelves[1].language, 'tamil');
    assert.equal(gujShelves[1].label, 'Tamil');
    assert.equal(hits.some(h => h === '/api/trending?languages=gujarati&type=songs'), true);
    assert.equal(hits.some(h => h === '/api/trending?type=songs'), false);

    hits.length = 0;
    const gujPicks = await getJioSaavnLanguagePicks(['gujarati']);
    assert.equal(gujPicks[0].id, 'jiosaavn:tr-gujarati');
    const gujBrowse = await getJioSaavnBrowseDiscovery(['gujarati']);
    assert.equal(gujBrowse.ok, true);
    assert.equal(gujBrowse.charts[0].id, 'ch-gujarati');
    assert.equal(hits.some(h => h === '/api/browse?languages=gujarati'), true);
    const gujForYou = await getJioSaavnForYou({
        recentTracks: [makeCandidate({ id: 'jiosaavn:seed-lang', title: 'Seed Song', author: 'Seed Artist' })],
        languages: ['gujarati'],
    });
    assert.equal(gujForYou.ok, true);
    assert.equal(gujForYou.tracks[0].id, 'jiosaavn:sug-gujarati');
    assert.equal(gujForYou.tracks[0].language, 'gujarati');
    assert.equal(hits.some(h => h === '/api/songs/seed-lang/suggestions?limit=20&format=normalized&languages=gujarati'), true);

    resetJioSaavnVersionCacheForTest();
    versionHasDiscovery = false;
    hits.length = 0;
    const gujSearchTop = await getJioSaavnGlobalTop('gujarati');
    const gujSearchShelves = await getJioSaavnShelves(['gujarati']);
    assert.equal(gujSearchTop[0].title, 'Search gujarati top songs');
    assert.equal(gujSearchShelves[0].language, 'gujarati');
    assert.equal(gujSearchShelves[0].tracks[0].title, 'Search gujarati top songs');
    assert.equal(hits.some(h => h.includes('query=gujarati+top+songs')), true);
});

test('/api/version cache handles 404 eviction, 60s TTL expiry, single-flight dedupe, and transient retry', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    let nowMs = 1_000_000;
    t.mock.method(Date, 'now', () => nowMs);

    const hits = [];
    let primaryVersionCalls = 0;
    let versionMode = 'deferred';
    let releaseVersion;
    let primarySuggestMode = 'valid-empty-404';
    let primaryTrending404 = false;

    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(String(input));
        hits.push(`${url.origin}${canonicalMetadataPath(url)}`);

        if (canonicalMetadataPath(url) === '/api/version') {
            if (url.origin === jioSaavnSearchOrigin) {
                primaryVersionCalls += 1;
                if (versionMode === 'deferred') {
                    return new Promise((resolve) => {
                        releaseVersion = () => resolve(Response.json({
                            success: true,
                            data: { contractVersion: 1, commit: 'v1', mode: 'redirect', capabilities: ['search', 'audio', 'version', 'suggestions', 'trending', 'browse'] },
                        }));
                    });
                }
                if (versionMode === '503') {
                    return new Response('unavailable', { status: 503 });
                }
                if (versionMode === 'throw') {
                    throw new Error('network reset');
                }
                if (versionMode === '404') {
                    return new Response(null, { status: 404 });
                }
                return Response.json({
                    success: true,
                    data: { contractVersion: 1, commit: 'v2', mode: 'redirect', capabilities: ['search', 'audio', 'version', 'suggestions', 'trending', 'browse'] },
                });
            }
            return Response.json({
                success: true,
                data: { contractVersion: 1, commit: 'sec', mode: 'relay', capabilities: ['search', 'audio', 'version', 'suggestions', 'trending', 'browse'] },
            });
        }
        if (canonicalMetadataPath(url) === '/api/songs/seed-evict/suggestions') {
            if (url.origin === jioSaavnSearchOrigin) {
                if (primarySuggestMode === 'valid-empty-404') {
                    return Response.json({ success: false, message: 'no suggestions found for the given song' }, { status: 404 });
                }
                if (primarySuggestMode === 'stalled-404') {
                    return new Response(
                        new ReadableStream({
                            start(controller) {
                                init?.signal?.addEventListener('abort', () => {
                                    controller.error(new DOMException('Aborted', 'AbortError'));
                                }, { once: true });
                            },
                            pull() {
                                return new Promise(() => {});
                            },
                        }),
                        { status: 404, headers: { 'content-type': 'application/json' } },
                    );
                }
                return new Response('<html>404 Not Found</html>', { status: 404, headers: { 'content-type': 'text/html' } });
            }
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: [{ id: 'sec-sug', name: 'Secondary Sug', duration: 180 }],
            });
        }
        if (canonicalMetadataPath(url) === '/api/trending') {
            if (url.origin === jioSaavnSearchOrigin && primaryTrending404 === 'stalled') {
                return new Response(
                    new ReadableStream({
                        start(controller) {
                            init?.signal?.addEventListener('abort', () => {
                                controller.error(new DOMException('Aborted', 'AbortError'));
                            }, { once: true });
                        },
                        pull() {
                            return new Promise(() => {});
                        },
                    }),
                    { status: 404, headers: { 'content-type': 'application/json' } },
                );
            }
            if (url.origin === jioSaavnSearchOrigin && primaryTrending404) {
                return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
            }
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    songs: [{ id: 'sec-tr', name: 'Secondary Trending', duration: 180 }],
                    playlists: [],
                    albums: [],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/browse') {
            if (url.origin === jioSaavnSearchOrigin) {
                return Response.json({ error: { code: 'NOT_FOUND' } }, { status: 404 });
            }
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    charts: [{ id: 'sec-ch', name: 'Secondary Chart', url: '' }],
                    moods: [{ id: 'sec-m', name: 'Secondary Mood', items: [{ id: 'sec-mi', name: 'Sec Mood Item', url: '' }] }],
                    genres: [{ id: 'sec-g', name: 'Secondary Genre', items: [{ id: 'sec-gi', name: 'Sec Genre Item', url: '' }] }],
                    featuredPlaylists: [{ id: 'sec-fp', name: 'Secondary Featured', url: '' }],
                },
            });
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });

    // 1. Overlapping /api/version single-flight deduplication
    const pA = getJioSaavnVersion(jioSaavnSearchOrigin);
    const pB = getJioSaavnVersion(jioSaavnSearchOrigin);
    assert.equal(primaryVersionCalls, 1);
    releaseVersion();
    const [resA, resB] = await Promise.all([pA, pB]);
    assert.equal(resA?.commit, 'v1');
    assert.equal(resB?.commit, 'v1');

    // 2. TTL expiry: cached before 60s, re-fetched after 60s
    versionMode = 'ok';
    nowMs += 59_000;
    const stillCached = await getJioSaavnVersion(jioSaavnSearchOrigin);
    assert.equal(stillCached?.commit, 'v1');
    assert.equal(primaryVersionCalls, 1);

    nowMs += 2_000;
    const refreshed = await getJioSaavnVersion(jioSaavnSearchOrigin);
    assert.equal(refreshed?.commit, 'v2');
    assert.equal(primaryVersionCalls, 2);

    // 3. Valid-seed empty suggestions 404 does NOT evict /api/version cache
    const sugValid404 = await getJioSaavnSuggestions('seed-evict');
    assert.equal(sugValid404[0].id, 'jiosaavn:sec-sug');
    await getJioSaavnVersion(jioSaavnSearchOrigin);
    assert.equal(primaryVersionCalls, 2);

    // 4. Platform/non-contract 404 on suggestions DOES evict /api/version cache -> second call re-probes primary
    primarySuggestMode = 'platform-404';
    const sugPlatform404 = await getJioSaavnSuggestions('seed-evict');
    assert.equal(sugPlatform404[0].id, 'jiosaavn:sec-sug');
    await getJioSaavnSuggestions('seed-evict');
    assert.equal(primaryVersionCalls, 3);

    // 5. Any 404 on /api/trending or /api/browse evicts /api/version cache -> next call re-probes primary
    primaryTrending404 = true;
    assert.equal(primaryVersionCalls, 3);
    const trEvict = await getJioSaavnTrending({ languages: ['tamil'] });
    assert.equal(trEvict?.songs[0].id, 'jiosaavn:sec-tr');
    assert.equal(primaryVersionCalls, 4);
    await getJioSaavnTrending({ languages: ['tamil'] });
    assert.equal(primaryVersionCalls, 5);
    const brEvict = await getJioSaavnBrowse({ languages: ['tamil'] });
    assert.equal(brEvict?.charts[0].id, 'sec-ch');
    assert.equal(primaryVersionCalls, 6);
    await getJioSaavnBrowse({ languages: ['tamil'] });
    assert.equal(primaryVersionCalls, 7);

    // 6. Transient probe errors (503 / network throw) are NEVER cached; 404 IS cached for 60s
    resetJioSaavnVersionCacheForTest();
    primaryVersionCalls = 0;
    versionMode = '503';
    assert.equal(await getJioSaavnVersion(jioSaavnSearchOrigin), null);
    versionMode = 'throw';
    assert.equal(await getJioSaavnVersion(jioSaavnSearchOrigin), null);
    versionMode = 'ok';
    assert.equal((await getJioSaavnVersion(jioSaavnSearchOrigin))?.commit, 'v2');
    assert.equal(primaryVersionCalls, 3);

    resetJioSaavnVersionCacheForTest();
    primaryVersionCalls = 0;
    versionMode = '404';
    assert.equal(await getJioSaavnVersion(jioSaavnSearchOrigin), null);
    versionMode = 'ok';
    assert.equal(await getJioSaavnVersion(jioSaavnSearchOrigin), null); // cached 404 within 60s
    assert.equal(primaryVersionCalls, 1);

    // 7. Stalled 404 response body on /api/trending or /api/songs/:id/suggestions still evicts versionCache and fails over to secondary before deadline
    resetJioSaavnVersionCacheForTest();
    primaryVersionCalls = 0;
    versionMode = 'ok';
    primaryTrending404 = 'stalled';
    const stalledTrending404Failover = await getJioSaavnTrending({ languages: ['tamil'], timeoutMs: 40 });
    assert.equal(stalledTrending404Failover?.songs[0].id, 'jiosaavn:sec-tr');
    assert.equal(primaryVersionCalls, 1);
    primaryTrending404 = false;
    const recoveredAfterStalledTrending404 = await getJioSaavnTrending({ languages: ['tamil'] });
    assert.equal(recoveredAfterStalledTrending404?.songs[0].id, 'jiosaavn:sec-tr');
    assert.equal(primaryVersionCalls, 2);

    primarySuggestMode = 'stalled-404';
    const stalledSug404Failover = await getJioSaavnSuggestions('seed-evict', { timeoutMs: 40 });
    assert.equal(stalledSug404Failover[0].id, 'jiosaavn:sec-sug');
    primarySuggestMode = 'valid-empty-404';
    const recoveredAfterStalledSug404 = await getJioSaavnSuggestions('seed-evict');
    assert.equal(recoveredAfterStalledSug404[0].id, 'jiosaavn:sec-sug');
    assert.equal(primaryVersionCalls, 3);
});

test('discovery enforces one shared 4.5s slice budget across /api/version and origin failover before falling back to search', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    assert.equal(DISCOVERY_SLICE_MS, 4500);

    const slowHangingFetch = (delayMs, signal) => new Promise((_resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('slow response')), delayMs);
        signal?.addEventListener('abort', () => {
            clearTimeout(timer);
            reject(new DOMException('Aborted', 'AbortError'));
        }, { once: true });
    });

    // Sub-test A: short custom slice bounds stalled /api/version probe immediately instead of waiting 2500ms/4000ms
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(String(input));
        if (canonicalMetadataPath(url) === '/api/version') {
            return slowHangingFetch(10_000, init?.signal);
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });
    const shortStart = performance.now();
    const shortResult = await getJioSaavnTrending({ languages: ['tamil'], timeoutMs: 80 });
    const shortElapsed = performance.now() - shortStart;
    assert.equal(shortResult, null);
    assert.ok(shortElapsed < 500, `Expected short slice to finish < 500ms, took ${shortElapsed}ms`);

    // Sub-test B: real Home getJioSaavnGlobalTop shares one 4500ms slice across version + primary + secondary failover before falling back to search
    const lifecycleController = new AbortController();
    let searchSignal = null;
    const subBTrendingOrigins = [];
    resetJioSaavnVersionCacheForTest();
    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'slow' });
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(String(input));
        if (canonicalMetadataPath(url) === '/api/version') {
            return Response.json({
                success: true,
                data: { contractVersion: 1, commit: 'slow', mode: url.origin === jioSaavnSearchOrigin ? 'redirect' : 'metadata', capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'] },
            });
        }
        if (canonicalMetadataPath(url) === '/api/trending') {
            subBTrendingOrigins.push(url.origin);
            return slowHangingFetch(15_000, init?.signal);
        }
        if (canonicalMetadataPath(url) === '/api/search/songs') {
            searchSignal = init?.signal ?? null;
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    results: [{ id: 'fb-1', name: 'Search Fallback Track', duration: 185, language: 'tamil' }],
                },
            });
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });


    const startedAt = performance.now();
    const tracks = await getJioSaavnGlobalTop('tamil', lifecycleController.signal);
    const elapsedMs = performance.now() - startedAt;
    assert.equal(tracks[0].id, 'jiosaavn:fb-1');
    assert.deepEqual(subBTrendingOrigins, [jioSaavnSearchOrigin, WORKER_ORIGIN]);
    assert.ok(searchSignal && searchSignal !== lifecycleController.signal, 'Expected outer bounded deadline combined with caller signal');
    assert.ok(elapsedMs >= 4300 && elapsedMs < 6000, `Expected single 4.5s slice + search fallback, took ${elapsedMs}ms`);

    // Sub-test C: Secondary discovery succeeds within remaining 4.5s slice after a fast primary failure
    resetJioSaavnVersionCacheForTest();
    setJioSaavnDiscoveryReleaseApprovalForTest({ vercelCommit: 'fast' });
    let searchHits = 0;
    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input));
        if (canonicalMetadataPath(url) === '/api/version') {
            return Response.json({
                success: true,
                data: { contractVersion: 1, commit: 'fast', mode: url.origin === jioSaavnSearchOrigin ? 'redirect' : 'metadata', capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'] },
            });
        }
        if (canonicalMetadataPath(url) === '/api/trending') {
            if (url.origin === jioSaavnSearchOrigin) {
                await new Promise(resolve => setTimeout(resolve, 15));
                return new Response('unavailable', { status: 503 });
            }
            await new Promise(resolve => setTimeout(resolve, 60));
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    songs: [{ id: 'sec-fast-1', name: 'Secondary Within Slice', duration: 200, language: 'tamil' }],
                    playlists: [],
                    albums: [],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/search/songs') {
            searchHits += 1;
            throw new Error('Search should not run when secondary discovery succeeds in slice');
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });
    const failoverStart = performance.now();
    const failoverTracks = await getJioSaavnGlobalTop('tamil', lifecycleController.signal);
    const failoverElapsed = performance.now() - failoverStart;
    assert.equal(failoverTracks[0].id, 'jiosaavn:sec-fast-1');
    assert.equal(searchHits, 0);
    assert.ok(failoverElapsed < 1000, `Expected secondary failover inside 4.5s slice, took ${failoverElapsed}ms`);

    // Sub-test D: Home outer deadline fires on stalled search independently of caller signal
    resetJioSaavnVersionCacheForTest();
    resetJioSaavnDiscoveryGateForTest();
    const origAbortTimeout = AbortSignal.timeout.bind(AbortSignal);
    const requestedOuterTimeouts = [];
    t.mock.method(AbortSignal, 'timeout', (ms) => {
        if (ms >= 10_000) {
            requestedOuterTimeouts.push(ms);
            return origAbortTimeout(60);
        }
        return origAbortTimeout(ms);
    });
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(String(input));
        if (canonicalMetadataPath(url) === '/api/version') {
            return new Response(null, { status: 404 });
        }
        if (canonicalMetadataPath(url) === '/api/search/songs') {
            return slowHangingFetch(10_000, init?.signal);
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });
    const callerAc = new AbortController();
    const outerStart = performance.now();
    await assert.rejects(
        getJioSaavnGlobalTop('tamil', callerAc.signal),
        err => err?.name === 'TimeoutError' || err?.name === 'AbortError',
    );
    const outerElapsed = performance.now() - outerStart;
    assert.equal(requestedOuterTimeouts.includes(15_000), true);
    assert.equal(callerAc.signal.aborted, false);
    assert.ok(outerElapsed < 1000, `Expected Home outer deadline to abort stalled search quickly, took ${outerElapsed}ms`);
});

test('fresh page load with release approval fails over stalled primary on /api/trending, /api/songs/:id/suggestions, and /api/version within 4.5s slice', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);

    const hangingFetch = (signal) => new Promise((_resolve, reject) => {
        signal?.addEventListener('abort', () => {
            reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
        }, { once: true });
    });

    const resetFreshPageWithApproval = () => {
        resetJioSaavnDiscoveryGateForTest();
        resetJioSaavnVersionCacheForTest();
        setJioSaavnDiscoveryReleaseApprovalForTest({
            vercelCommit: 'sub-budget-vercel',
        });
        assert.equal(hasReleaseApprovalForHomeDiscovery(), true);
    };

    let stallMode = 'primary-endpoint';
    let searchHits = 0;
    t.mock.method(globalThis, 'fetch', async (input, init) => {
        const url = new URL(String(input));
        if (canonicalMetadataPath(url) === '/api/version') {
            if (url.origin === jioSaavnSearchOrigin && stallMode === 'primary-version') {
                return hangingFetch(init?.signal);
            }
            return Response.json({
                success: true,
                data: {
                    contractVersion: 1,
                    commit: url.origin === jioSaavnSearchOrigin ? 'sub-budget-vercel' : 'sub-budget-render',
                    mode: url.origin === jioSaavnSearchOrigin ? 'redirect' : 'metadata',
                    capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/browse') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    charts: [{ id: 'ch-sub', name: 'Sub Chart', url: '' }],
                    moods: [{ id: 'm-sub', name: 'Sub Mood', items: [{ id: 'mi-sub', name: 'Sub Mood Item', url: '' }] }],
                    genres: [{ id: 'g-sub', name: 'Sub Genre', items: [{ id: 'gi-sub', name: 'Sub Genre Item', url: '' }] }],
                    featuredPlaylists: [{ id: 'fp-sub', name: 'Sub Featured', url: '' }],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/trending') {
            if (url.origin === jioSaavnSearchOrigin && stallMode === 'primary-endpoint') {
                return hangingFetch(init?.signal);
            }
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    languages: ['tamil'],
                    songs: [{
                        id: url.origin === jioSaavnSearchOrigin ? 'pri-tr' : 'sec-stalled-tr',
                        name: url.origin === jioSaavnSearchOrigin ? 'Primary Trending' : 'Secondary Trending',
                        duration: 190,
                        language: 'tamil',
                    }],
                    playlists: [],
                    albums: [],
                },
            });
        }
        if (canonicalMetadataPath(url) === '/api/songs/seed-stall/suggestions') {
            if (url.origin === jioSaavnSearchOrigin && stallMode === 'primary-endpoint') {
                return hangingFetch(init?.signal);
            }
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: [{
                    id: url.origin === jioSaavnSearchOrigin ? 'pri-sug' : 'sec-stalled-sug',
                    name: url.origin === jioSaavnSearchOrigin ? 'Primary Sug' : 'Secondary Sug',
                    duration: 200,
                    language: 'tamil',
                }],
            });
        }
        if (canonicalMetadataPath(url) === '/api/search/songs') {
            searchHits += 1;
            throw new Error('Search fallback should not run when secondary succeeds within 4.5s slice');
        }
        throw new Error(`Unexpected URL: ${url.href}`);
    });

    // 1. Fresh page state with approval and stalled primary /api/trending aborts at ~2.2s and Render succeeds inside 4.5s slice
    resetFreshPageWithApproval();
    stallMode = 'primary-endpoint';
    const trEndpointStart = performance.now();
    const trEndpointTracks = await getJioSaavnGlobalTop('tamil');
    const trEndpointElapsed = performance.now() - trEndpointStart;
    assert.equal(trEndpointTracks[0].id, 'jiosaavn:sec-stalled-tr');
    assert.equal(searchHits, 0);
    assert.ok(trEndpointElapsed >= 2000 && trEndpointElapsed < 4000, `Expected ~2.2s primary abort + secondary success, took ${trEndpointElapsed}ms`);

    // 2. Fresh page state + stalled primary /api/songs/:id/suggestions aborts at ~2.2s and Render succeeds inside 4.5s slice
    resetFreshPageWithApproval();
    const sugEndpointStart = performance.now();
    const sugEndpointTracks = await getJioSaavnSuggestions('seed-stall', { requireRolloutGate: true });
    const sugEndpointElapsed = performance.now() - sugEndpointStart;
    assert.equal(sugEndpointTracks[0].id, 'jiosaavn:sec-stalled-sug');
    assert.ok(sugEndpointElapsed >= 2000 && sugEndpointElapsed < 4000, `Expected ~2.2s primary abort + secondary success, took ${sugEndpointElapsed}ms`);

    // 3. Fresh page state + stalled primary /api/version aborts at ~2.2s on both /api/trending and /api/songs/:id/suggestions
    resetFreshPageWithApproval();
    stallMode = 'primary-version';
    const trVersionStart = performance.now();
    const trVersionTracks = await getJioSaavnGlobalTop('tamil');
    const trVersionElapsed = performance.now() - trVersionStart;
    assert.equal(trVersionTracks[0].id, 'jiosaavn:sec-stalled-tr');
    assert.ok(trVersionElapsed >= 2000 && trVersionElapsed < 4000, `Expected ~2.2s primary version abort + secondary success, took ${trVersionElapsed}ms`);

    resetFreshPageWithApproval();
    const sugVersionStart = performance.now();
    const sugVersionTracks = await getJioSaavnSuggestions('seed-stall', { requireRolloutGate: true });
    const sugVersionElapsed = performance.now() - sugVersionStart;
    assert.equal(sugVersionTracks[0].id, 'jiosaavn:sec-stalled-sug');
    assert.ok(sugVersionElapsed >= 2000 && sugVersionElapsed < 4000, `Expected ~2.2s primary version abort + secondary success, took ${sugVersionElapsed}ms`);
});

test('release approval requires VITE_JIOSAAVN_DISCOVERY=true plus the Vercel deployment commit and supports fresh-page rollback on either origin', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);

    const VERCEL_COMMIT = 'sha-vercel-verified';
    const RENDER_COMMIT = 'sha-render-verified';
    const commitDefines = {
        'import.meta.env.VITE_JIOSAAVN_VERCEL_COMMIT': JSON.stringify(VERCEL_COMMIT),
    };

    // The flag, both release commits and distinct origins are required.
    for (const [label, define] of [
        ['bare flag without commits', { 'import.meta.env.VITE_JIOSAAVN_DISCOVERY': JSON.stringify('true') }],
        ['commit pair without flag', { ...commitDefines, 'import.meta.env.VITE_JIOSAAVN_DISCOVERY': JSON.stringify('') }],
        [
            'flag with empty Vercel commit',
            {
                'import.meta.env.VITE_JIOSAAVN_DISCOVERY': JSON.stringify('true'),
                'import.meta.env.VITE_JIOSAAVN_VERCEL_COMMIT': JSON.stringify('   '),
            },
        ],
    ]) {
        const bareServer = await createServer({
            configFile: false,
            define,
            optimizeDeps: { noDiscovery: true },
            server: { middlewareMode: true, watch: null, ws: false },
            resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
        });
        try {
            const bareSaavn = await bareServer.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
            const bareHome = await bareServer.ssrLoadModule('/web/src/services/homeDiscovery.ts');
            bareSaavn.resetJioSaavnVersionCacheForTest();
            bareSaavn.resetJioSaavnDiscoveryGateForTest();
            assert.equal(bareSaavn.hasReleaseApprovalForHomeDiscovery(), false, label);

            const hits = [];
            t.mock.method(globalThis, 'fetch', async (input) => {
                const url = new URL(String(input));
                hits.push(`${url.origin}${canonicalMetadataPath(url)}`);
                if (canonicalMetadataPath(url).endsWith('/suggestions')) {
                if (scenario === 'render-no-suggestions' && isPrimary) {
                    return new Response('down', { status: 502 });
                }
                throw new Error(`Unexpected suggestions request to ${url.origin}`);
            }
            if (canonicalMetadataPath(url) === '/api/search/songs') {
                    return Response.json({
                        success: true,
                        meta: { entitiesDecoded: true },
                        data: { results: [{ id: 'bare-fb-1', name: 'Bare Flag Search Fallback', duration: 180, language: 'tamil' }] },
                    });
                }
                throw new Error(`Unexpected URL for ${label}: ${url.href}`);
            });

            const top = await bareHome.getJioSaavnGlobalTop('tamil');
            assert.equal(top[0].id, 'jiosaavn:bare-fb-1', label);
            assert.deepEqual(hits, [`${bareSaavn.jioSaavnSearchOrigin}/api/search/songs`], label);
        } finally {
            await bareServer.close();
        }
    }

    // Release approval enables fresh-page per-origin fallback on rollback.
    const envServer = await createServer({
        configFile: false,
        define: {
            ...commitDefines,
            'import.meta.env.VITE_JIOSAAVN_DISCOVERY': JSON.stringify('true'),
        },
        optimizeDeps: { noDiscovery: true },
        server: { middlewareMode: true, watch: null, ws: false },
        resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
    });
    try {
        const envSaavn = await envServer.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
        const envHome = await envServer.ssrLoadModule('/web/src/services/homeDiscovery.ts');

        const resetFreshPage = () => {
            envSaavn.resetJioSaavnVersionCacheForTest();
            envSaavn.resetJioSaavnDiscoveryGateForTest();
            assert.equal(envSaavn.hasReleaseApprovalForHomeDiscovery(), true);
        };

        let scenario = 'vercel-missing-suggestions';
        const hits = [];
        t.mock.method(globalThis, 'fetch', async (input) => {
            const url = new URL(String(input));
            hits.push(`${url.origin}${canonicalMetadataPath(url)}`);
            const isPrimary = url.origin === envSaavn.jioSaavnSearchOrigin;

            if (canonicalMetadataPath(url) === '/api/version') {
                if (scenario === 'vercel-404' && isPrimary) {
                    return new Response(null, { status: 404 });
                }
                if (scenario === 'render-404' && !isPrimary) {
                    return new Response(null, { status: 404 });
                }
                if (scenario === 'both-rolled-back') {
                    return Response.json({
                        success: true,
                        data: {
                            contractVersion: 1,
                            commit: 'sha-legacy-baseline',
                            mode: isPrimary ? 'redirect' : 'relay',
                            capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'],
                        },
                    });
                }
                if (scenario === 'vercel-legacy-commit' && isPrimary) {
                    return Response.json({
                        success: true,
                        data: {
                            contractVersion: 1,
                            commit: 'sha-legacy-baseline',
                            mode: 'redirect',
                            capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'],
                        },
                    });
                }
                if (scenario === 'render-legacy-commit' && !isPrimary) {
                    return Response.json({
                        success: true,
                        data: {
                            contractVersion: 1,
                            commit: 'sha-legacy-baseline',
                            mode: 'relay',
                            capabilities: ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'],
                        },
                    });
                }
                if (scenario === 'vercel-missing-suggestions' && isPrimary) {
                    return Response.json({
                        success: true,
                        data: {
                            contractVersion: 1,
                            commit: VERCEL_COMMIT,
                            mode: 'redirect',
                            capabilities: ['search', 'audio', 'version', 'trending', 'browse'],
                        },
                    });
                }
                return Response.json({
                    success: true,
                    data: {
                        contractVersion: 1,
                        commit: isPrimary ? VERCEL_COMMIT : RENDER_COMMIT,
                        mode: isPrimary && scenario === 'vercel-wrong-mode' ? 'relay' : isPrimary ? 'redirect' : 'metadata',
                        capabilities:
                            !isPrimary && scenario === 'render-no-suggestions'
                                ? ['search', 'audio', 'version', 'albums', 'playlists', 'artists', 'trending', 'browse']
                                : ['search', 'audio', 'version', 'trending', 'browse', 'suggestions'],
                    },
                });
            }
            if (canonicalMetadataPath(url) === '/api/trending') {
                if ((scenario === 'malformed-primary' || scenario === 'render-no-suggestions') && isPrimary) {
                    return Response.json({ success: true, data: { songs: 'not-an-array' } });
                }
                return Response.json({
                    success: true,
                    meta: { entitiesDecoded: true },
                    data: {
                        languages: ['tamil'],
                        songs: [{
                            id: isPrimary ? 'env-pri-1' : 'env-sec-1',
                            name: isPrimary ? 'Primary Approved' : 'Render Approved',
                            duration: 200,
                            language: 'tamil',
                        }],
                        playlists: [],
                        albums: [],
                    },
                });
            }
            if (canonicalMetadataPath(url) === '/api/browse') {
                if (scenario === 'render-no-suggestions' && isPrimary) {
                    return new Response('down', { status: 502 });
                }
                return Response.json({
                    success: true,
                    meta: { entitiesDecoded: true },
                    data: {
                        languages: ['tamil'],
                        charts: [{ id: isPrimary ? 'pri-ch' : 'sec-ch', name: 'Chart', url: '' }],
                        moods: [{ id: 'm-1', name: 'Mood', items: [{ id: 'mi-1', name: 'Mood Item', url: '' }] }],
                        genres: [{ id: 'g-1', name: 'Genre', items: [{ id: 'gi-1', name: 'Genre Item', url: '' }] }],
                        featuredPlaylists: [{ id: 'fp-1', name: 'Featured', url: '' }],
                    },
                });
            }
            if (canonicalMetadataPath(url).endsWith('/suggestions')) {
                if (scenario === 'render-no-suggestions' && isPrimary) {
                    return new Response('down', { status: 502 });
                }
                throw new Error(`Unexpected suggestions request to ${url.origin}`);
            }
            if (canonicalMetadataPath(url) === '/api/search/songs') {
                return Response.json({
                    success: true,
                    meta: { entitiesDecoded: true },
                    data: { results: [{ id: 'env-fb-1', name: 'Search Fallback', duration: 180, language: 'tamil' }] },
                });
            }
            throw new Error(`Unexpected URL: ${url.href}`);
        });

        // 1. Fresh page: Vercel missing 'suggestions' capability -> skipped via /api/version, Render serves Home discovery
        resetFreshPage();
        hits.length = 0;
        const missingSugTop = await envHome.getJioSaavnGlobalTop('tamil');
        assert.equal(missingSugTop[0].id, 'jiosaavn:env-sec-1');
        assert.equal(hits.includes(`${envSaavn.jioSaavnSearchOrigin}/api/trending`), false);

        // 2. Fresh page: Vercel rolled back (404 /api/version or legacy baseline commit) -> fails over to Render within 4.5s
        for (const vercelRollbackScenario of ['vercel-404', 'vercel-legacy-commit', 'vercel-wrong-mode']) {
            resetFreshPage();
            hits.length = 0;
            scenario = vercelRollbackScenario;
            const started = performance.now();
            const top = await envHome.getJioSaavnGlobalTop('tamil');
            const browse = await envHome.getJioSaavnBrowseDiscovery(['tamil']);
            assert.ok(performance.now() - started < envSaavn.DISCOVERY_SLICE_MS);
            assert.equal(top[0].id, 'jiosaavn:env-sec-1', vercelRollbackScenario);
            assert.equal(browse.ok, true, vercelRollbackScenario);
            assert.equal(browse.charts[0].id, 'sec-ch', vercelRollbackScenario);
            assert.equal(hits.includes(`${envSaavn.jioSaavnSearchOrigin}/api/trending`), false, vercelRollbackScenario);
            assert.equal(hits.includes(`${envSaavn.jioSaavnSearchOrigin}/api/browse`), false, vercelRollbackScenario);
        }

        // 3. Fresh page: Render rolled back (404 /api/version or legacy baseline commit) -> still serves Home discovery from Vercel
        for (const renderRollbackScenario of ['render-404', 'render-legacy-commit']) {
            resetFreshPage();
            hits.length = 0;
            scenario = renderRollbackScenario;
            const top = await envHome.getJioSaavnGlobalTop('tamil');
            const browse = await envHome.getJioSaavnBrowseDiscovery(['tamil']);
            assert.equal(top[0].id, 'jiosaavn:env-pri-1', renderRollbackScenario);
            assert.equal(browse.ok, true, renderRollbackScenario);
            assert.equal(browse.charts[0].id, 'pri-ch', renderRollbackScenario);
            assert.equal(hits.includes(`${WORKER_ORIGIN}/api/jiosaavn/trending`), false, renderRollbackScenario);
        }

        // 4. Fresh page: Both origins rolled back to legacy commit -> discovery never called; degrades cleanly to search
        resetFreshPage();
        hits.length = 0;
        scenario = 'both-rolled-back';
        const bothRolledBackTop = await envHome.getJioSaavnGlobalTop('tamil');
        assert.equal(bothRolledBackTop[0].id, 'jiosaavn:env-fb-1');
        assert.equal(hits.some(h => h.endsWith('/api/trending')), false);

        // 5. Fresh page: Vercel matches approved commit + capabilities but returns malformed payload -> fails over to Render
        resetFreshPage();
        scenario = 'malformed-primary';
        const malformedFailover = await envHome.getJioSaavnGlobalTop('tamil');
        assert.equal(malformedFailover[0].id, 'jiosaavn:env-sec-1');

        // 6. Render omits 'suggestions' -> trending & browse fail over to Render while getJioSaavnSuggestions skips Render cleanly
        resetFreshPage();
        hits.length = 0;
        scenario = 'render-no-suggestions';
        const noSugTop = await envHome.getJioSaavnGlobalTop('tamil');
        const noSugBrowse = await envHome.getJioSaavnBrowseDiscovery(['tamil']);
        const noSugList = await envSaavn.getJioSaavnSuggestions('seed1', { requireRolloutGate: true });
        assert.equal(noSugTop[0].id, 'jiosaavn:env-sec-1');
        assert.equal(noSugBrowse.ok, true);
        assert.equal(noSugBrowse.charts[0].id, 'sec-ch');
        assert.deepEqual(noSugList, []);
        assert.equal(hits.some(h => h.startsWith(WORKER_ORIGIN) && h.includes('/suggestions')), false);
    } finally {
        await envServer.close();
    }
});

test('recommendSaavnTracks skips YouTube fallback whenever JioSaavn suggestions or artist lookup yield usable tracks', async (t) => {
    t.mock.method(Capacitor, 'isNativePlatform', () => false);
    const { readJioSaavnTrackArtists } = await server.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (input) => {
        const url = new URL(String(input), 'https://app.test');
        const path = canonicalMetadataPath(url);
        calls.push(path);
        if (path === '/api/version') {
            return Response.json({
                success: true,
                data: {
                    contractVersion: 1,
                    commit: 'skip-yt-sha',
                    mode: 'redirect',
                    capabilities: ['search', 'version', 'trending', 'browse', 'suggestions'],
                },
            });
        }
        if (path === '/api/songs/seed-sparse/suggestions') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: [{ id: 'sug-1', name: 'Sparse Suggestion', artists: { primary: [{ id: 'ar-1', name: 'Seed Artist' }] } }],
            });
        }
        if (path === '/api/search/songs') {
            return Response.json({
                success: true,
                meta: { entitiesDecoded: true },
                data: {
                    results: [{ id: 'art-1', name: 'Sparse Artist Match', artists: { primary: [{ id: 'ar-1', name: 'Seed Artist' }] } }],
                },
            });
        }
        throw new Error(`Unexpected YouTube or extra fetch: ${url.href}`);
    });

    const tracks = await recommendSaavnTracks(
        { id: 'jiosaavn:seed-sparse', title: 'Seed Song', artist: 'Seed Artist' },
        new AbortController().signal,
    );
    assert.deepEqual(tracks.map(track => track.id), ['jiosaavn:sug-1', 'jiosaavn:art-1']);
    assert.equal(tracks[0].authorId, 'ar-1');
    assert.deepEqual(readJioSaavnTrackArtists(tracks[0]), [{ id: 'ar-1', name: 'Seed Artist' }]);
    assert.equal(calls.includes('/api/search'), false);
    assert.equal(calls.includes('/api/up-next'), false);
});
