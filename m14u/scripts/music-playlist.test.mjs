import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const vite = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, watch: null, ws: false },
  resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
});
after(() => vite.close());

const { default: worker } = await vite.ssrLoadModule('/web/src/backend/worker.ts');
const { androidMusicPolicy, apiOrigin, createHttpMusicGateway, createMusicCollections, emptyLibrary } =
  await vite.ssrLoadModule('/web/src/services/music/index.ts');

const playlistId = 'PLfixture123';
const name = 'தமிழ் Playlist';
const image = 'https://i.ytimg.com/vi/fixture.jpg';
const firstSong = 'abcdef12345';
const lastSong = 'abcdef54321';
const nextToken = 'test-next%3D';

const column = run => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [run] } } });
const sectionList = contents => ({ sectionListRenderer: { contents } });
const browseEndpoint = { browseEndpoint: { browseId: `VL${playlistId}`, browseEndpointContextSupportedConfigs: {
  browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_PLAYLIST' },
} } };
const shelf = { musicShelfRenderer: {
  title: { simpleText: 'Community playlists' },
  contents: [{ musicResponsiveListItemRenderer: {
    flexColumns: [column({ text: name })],
    navigationEndpoint: browseEndpoint,
  } }],
} };
const searchResponse = { contents: { tabbedSearchResultsRenderer: { tabs: [
  { tabRenderer: { selected: true, content: sectionList([shelf]) } },
] } } };
const song = id => ({ musicResponsiveListItemRenderer: {
  playlistItemData: { videoId: id },
  flexColumns: [
    column({ text: id, navigationEndpoint: { watchEndpoint: {
      videoId: id, watchEndpointMusicSupportedConfigs: { watchEndpointMusicConfig: { musicVideoType: 'MUSIC_VIDEO_TYPE_ATV' } },
    } } }),
    column({ text: 'Singer', navigationEndpoint: { browseEndpoint: { browseId: 'UCSinger', browseEndpointContextSupportedConfigs: { browseEndpointContextMusicConfig: { pageType: 'MUSIC_PAGE_TYPE_ARTIST' } } } } }),
  ],
} });
const header = { musicResponsiveHeaderRenderer: {
  title: { simpleText: name },
  secondSubtitle: { runs: [{ text: '3 tracks' }] },
  thumbnail: { musicThumbnailRenderer: { thumbnail: { thumbnails: [{ url: image, width: 120, height: 120 }] } } },
} };
const browseResponse = { contents: sectionList([
  header,
  { musicPlaylistShelfRenderer: { contents: [
    song(firstSong), song(firstSong), { continuationItemRenderer: { continuationEndpoint: {
      continuationCommand: { token: nextToken, request: 'CONTINUATION_REQUEST_TYPE_BROWSE' },
    } } },
  ] } },
]) };
const nextResponse = { onResponseReceivedActions: [
  { appendContinuationItemsAction: { continuationItems: [song(lastSong)] } },
] };

function resultData(result) {
  assert.equal(result.ok, true, JSON.stringify(result));
  return result.data;
}

test('YouTube playlist discovery and continuation use the same gateway, Worker and music upstream', async t => {
  const upstream = [];
  const routes = [];
  let snapshot = emptyLibrary();
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    const body = await request.json();
    assert.equal(url.hostname, 'www.youtube.com');
    assert.equal(body.context.client.clientName, 'WEB_REMIX');
    const operation = url.pathname.split('/').at(-1);
    upstream.push([operation, body.query ?? body.browseId ?? body.continuation]);
    if (operation === 'search') return Response.json(searchResponse);
    assert.equal(operation, 'browse');
    if (body.continuation) return Response.json(nextResponse);
    return Response.json(browseResponse);
  });

  const origin = apiOrigin('https://catalog.test/api');
  const gateway = createHttpMusicGateway({
    policy: androidMusicPolicy,
    repository: { read: async () => snapshot, update: async edit => { snapshot = edit(snapshot); } },
    origins: { youtube: origin, jiosaavnPrimary: origin, jiosaavnWorker: origin },
    transport: async (url, signal) => {
      routes.push(new URL(url).pathname);
      const response = await worker.fetch(new Request(url, { signal }), {});
      return { status: response.status, body: await response.json() };
    },
  });
  const discovery = resultData(await gateway.discover({ provider: 'youtube', kind: 'playlist', language: 'Tamil', mood: 'calm' }));
  const [playlist] = discovery.page.items;
  assert.equal(playlist.ref.id, playlistId);
  const first = resultData(await gateway.getPlaylist(playlist.ref));
  assert.equal(first.name, name);
  assert.equal(first.tracks.items[0].artists[0].name, 'Singer');
  assert.equal(first.artwork, image);
  assert.deepEqual(first.tracks.items.map(item => item.ref.id), [firstSong, firstSong]);
  assert.deepEqual(first.tracks.total, { value: 3, accuracy: 'estimated', scope: 'provider' });
  assert.ok(first.tracks.nextCursor);
  const last = resultData(await gateway.getPlaylist(playlist.ref, { cursor: first.tracks.nextCursor }));
  assert.equal(last.name, first.name);
  assert.equal(last.artwork, first.artwork);
  assert.deepEqual(last.tracks.total, first.tracks.total);
  assert.deepEqual(last.tracks.items.map(item => item.ref.id), [lastSong]);
  assert.equal(last.tracks.completeness, 'complete');
  assert.equal(last.tracks.nextCursor, null);
  assert.deepEqual(routes, ['/api/music/search', '/api/music/playlist', '/api/music/playlist']);
  assert.deepEqual(upstream, [['search', 'calm Tamil playlists'], ['browse', `VL${playlistId}`], ['browse', nextToken]]);

  let id = 0;
  const collections = createMusicCollections(gateway, () => String(++id));
  const destination = resultData(await collections.createPlaylist('Road trip'));
  const preview = resultData(await collections.details(playlist.ref));
  assert.deepEqual(preview.cover.slots.map(slot => slot.ref?.id ?? slot.state),
    [firstSong, firstSong, 'pending', 'pending']);
  const imported = resultData(await collections.importInto(destination.id, playlist.ref));
  assert.deepEqual([imported.added, imported.skipped], [2, 1]);
  assert.deepEqual(imported.playlist.entries.map(entry => entry.song.ref.id), [firstSong, lastSong]);
  assert.deepEqual(imported.playlist.cover.slots.map(slot => slot.ref?.id ?? slot.state),
    [firstSong, lastSong, 'empty', 'empty']);
});


test('JioSaavn album import preserves qualified identities and legacy duplicates through concurrent edits', async () => {
  const id = 'sameSong123';
  const oldSong = { kind: 'song', ref: { kind: 'song', provider: 'youtube', id }, name: 'Previously saved',
    artwork: null, sourceUrl: null, artists: [], album: null, durationSeconds: null, language: null, releaseDate: null, label: null };
  const row = { id, name: 'First song' };
  let snapshot = { ...emptyLibrary(), collections: [{
    id: 'destination', name: 'Existing', entries: [
      { occurrenceId: 'original-1', song: oldSong },
      { occurrenceId: 'original-2', song: oldSong },
    ],
  }] };
  const gateway = createHttpMusicGateway({
    policy: { defaultProvider: 'jiosaavn', metadataProviders: ['jiosaavn'], playbackProviders: [] },
    repository: { read: async () => snapshot, update: async edit => { snapshot = edit(snapshot); } },
    origins: { youtube: apiOrigin('https://yt.test/api'), jiosaavnPrimary: apiOrigin('https://saavn.test/api'),
      jiosaavnWorker: apiOrigin('https://worker.test/api') },
    transport: async url => {
      assert.equal(new URL(url).pathname, '/api/albums');
      return { status: 200, body: { success: true,
        data: { id: 'album1', name: 'Album', songCount: 3, songs: [row, row, { id: 'new', name: 'Second song' }] },
      } };
    },
  });
  let count = 0;
  const collections = createMusicCollections(gateway, () => `new-${++count}`);
  const album = { kind: 'album', provider: 'jiosaavn', id: 'album1' };
  const results = (await Promise.all([
    collections.importInto('destination', album), collections.importInto('destination', album),
  ])).map(resultData);
  assert.deepEqual(results.map(result => result.added).sort(), [0, 2]);
  const entries = snapshot.collections[0].entries;
  assert.deepEqual(entries.map(entry => [entry.occurrenceId, entry.song.ref.provider, entry.song.ref.id]), [
    ['original-1', 'youtube', id], ['original-2', 'youtube', id], ['new-1', 'jiosaavn', id], ['new-2', 'jiosaavn', 'new'],
  ]);

  resultData(await collections.editPlaylist('destination', { kind: 'move', occurrenceId: 'new-2', beforeOccurrenceId: 'original-1' }));
  resultData(await collections.editPlaylist('destination', { kind: 'remove', occurrenceId: 'original-1' }));
  const [updated] = resultData(await collections.userPlaylists());
  assert.deepEqual(updated.entries.map(entry => entry.occurrenceId), ['new-2', 'original-2', 'new-1']);
  assert.equal(updated.cover.slots[1].url, null);
});

test('source errors, unknown exhaustion and cancellation leave the destination untouched', async () => {
  let snapshot = { ...emptyLibrary(), collections: [{ id: 'destination', name: 'Original', entries: [] }] };
  const original = snapshot;
  let status = 429;
  let requests = 0;
  const controller = new AbortController();
  const origin = apiOrigin('https://yt.test/api');
  const gateway = createHttpMusicGateway({
    policy: androidMusicPolicy,
    repository: { read: async () => snapshot, update: async edit => { snapshot = edit(snapshot); } },
    origins: { youtube: origin, jiosaavnPrimary: origin, jiosaavnWorker: origin },
    transport: async url => {
      requests++;
      const page = new URL(url).searchParams.has('cursor');
      if (page && status === 0) controller.abort();
      if (page && status === 429) return { status, retryAfter: '12', body: {} };
      return { status: 200, body: {
        playlist: { id: playlistId, name }, items: [{ id: firstSong, title: 'Track' }],
        nextCursor: page ? null : 'next', completeness: page ? 'unknown' : 'partial',
      } };
    },
  });
  const collections = createMusicCollections(gateway, () => assert.fail('Must not allocate an occurrence'));
  const ref = { kind: 'playlist', provider: 'youtube', id: playlistId };
  const limited = await collections.importInto('destination', ref);
  assert.equal(limited.error.code, 'rate-limited');
  assert.equal(limited.error.retryAfter, '12');
  assert.equal(limited.progress.loadedCount, 1);
  assert.ok(limited.progress.cursor);
  status = 200;
  assert.equal((await collections.importInto('destination', ref)).error.code, 'invalid-response');
  status = 0;
  assert.equal((await collections.importInto('destination', ref, { signal: controller.signal })).error.code, 'cancelled');
  assert.equal(requests, 6);
  assert.equal(snapshot, original);
});

test('YouTube album track evidence is opt-in and distinguishes a snapshot from a truncated shelf', async t => {
  const albumId = 'MPREfixture';
  let truncated = false;
  t.mock.method(globalThis, 'fetch', async (input, init) => {
    const request = new Request(input, init);
    assert.equal((await request.json()).browseId, albumId);
    return Response.json({ contents: sectionList([header, { musicShelfRenderer: {
      contents: [song(firstSong), song(lastSong)],
      ...(truncated && { continuations: [{ nextContinuationData: { continuation: 'more' } }] }),
    } }]) });
  });
  const origin = apiOrigin('https://catalog.test/api');
  let snapshot = emptyLibrary();
  const gateway = createHttpMusicGateway({
    policy: androidMusicPolicy,
    repository: { read: async () => snapshot, update: async edit => { snapshot = edit(snapshot); } },
    origins: { youtube: origin, jiosaavnPrimary: origin, jiosaavnWorker: origin },
    transport: async (url, signal) => {
      const response = await worker.fetch(new Request(url, { signal }), {});
      return { status: response.status, body: await response.json() };
    },
  });
  const legacy = await worker.fetch(new Request(origin('album', { id: albumId })), {});
  assert.equal(legacy.status, 200);
  const legacyData = await legacy.json();
  assert.equal('tracksComplete' in legacyData, false);
  assert.equal('img' in legacyData.items[0], false);

  let next = 0;
  const collections = createMusicCollections(gateway, () => String(++next));
  const destination = resultData(await collections.createPlaylist('Albums'));
  const ref = { kind: 'album', provider: 'youtube', id: albumId };
  const imported = resultData(await collections.importInto(destination.id, ref));
  assert.deepEqual(imported.playlist.entries.map(entry => entry.song.ref.id), [firstSong, lastSong]);

  truncated = true;
  const before = snapshot;
  assert.equal((await collections.importInto(destination.id, ref)).error.code, 'invalid-response');
  assert.equal(snapshot, before);
});

test('song imports use song details and collection imports stop at the page budget', async () => {
  let requests = 0;
  let snapshot = emptyLibrary();
  const origin = apiOrigin('https://yt.test/api');
  const gateway = createHttpMusicGateway({
    policy: androidMusicPolicy,
    repository: { read: async () => snapshot, update: async change => { snapshot = change(snapshot); } },
    origins: { youtube: origin, jiosaavnPrimary: origin, jiosaavnWorker: origin },
    transport: async input => {
      const url = new URL(input);
      if (url.pathname === '/api/music/song') {
        assert.equal(url.searchParams.get('id'), firstSong);
        return { status: 200, body: { id: firstSong, name: 'Song', img: image } };
      }
      assert.equal(url.pathname, '/api/music/playlist');
      return { status: 200, body: {
        playlist: { id: playlistId, name },
        items: [{ id: lastSong, title: 'Song' }], nextCursor: String(++requests), completeness: 'partial',
      } };
    },
  });
  let id = 0;
  const collections = createMusicCollections(gateway, () => String(++id));
  const destination = resultData(await collections.createPlaylist('Songs'));
  const ref = { kind: 'song', provider: 'youtube', id: firstSong };
  assert.deepEqual(resultData(await collections.details(ref)).cover, { kind: 'image', shape: 'square', url: image });
  const single = resultData(await collections.importInto(destination.id, ref));
  assert.equal(single.added, 1);
  assert.equal(resultData(await collections.importInto(destination.id, ref)).skipped, 1);
  const before = snapshot;
  const limited = await collections.importInto(destination.id, { kind: 'playlist', provider: 'youtube', id: playlistId });
  assert.equal(limited.error.code, 'unsupported');
  assert.equal(limited.progress.loadedCount, 25);
  assert.ok(limited.progress.cursor);
  assert.equal(requests, 25);
  assert.equal(snapshot, before);
});
