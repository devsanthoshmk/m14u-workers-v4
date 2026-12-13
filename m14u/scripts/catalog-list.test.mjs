import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const origin = 'https://catalog.example.test';
const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, watch: null, ws: false },
  resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
  define: {
    'import.meta.env.VITE_API_URL': JSON.stringify(`${origin}/`),
    'import.meta.env.VITE_JIOSAAVN_API_URL': JSON.stringify('https://saavn.example.test'),
  },
});
after(() => server.close());
const { useListStore } = await server.ssrLoadModule('/web/src/lib/stores/list.ts');
const state = useListStore.getState;

function mockRequests(t) {
  state().clearList();
  const requests = [];
  t.mock.method(globalThis, 'fetch', (url, { signal }) => new Promise((resolve, reject) => {
    requests.push({ url, signal, resolve, reject });
  }));
  return requests;
}

const song = { id: 'aaaaaaa0001', title: 'Song', author: 'Singer', type: 'song' };
const anotherSong = { ...song, id: 'aaaaaaa0002', title: 'Second song' };
const response = body => Response.json(body);
const flush = () => new Promise(resolve => setImmediate(resolve));

function playlistPage(id, items, nextCursor = null) {
  return { playlist: { id, name: 'Playlist', img: 'https://example.test/art.jpg', author: 'Singer' },
    items, nextCursor, completeness: nextCursor ? 'partial' : 'complete' };
}

test('catalog album and artist load via typed details and preserve console list fields', async t => {
  const requests = mockRequests(t);
  const album = { id: 'ALBUM', name: 'Album', type: 'album' };
  for (const [kind, id, load, fields] of [
    ['album', 'ALBUM', () => state().loadAlbum('ALBUM'), { author: 'Singer', year: '2024', tracksComplete: true }],
    ['artist', 'ARTIST', () => state().loadArtist('ARTIST'), { albums: [album] }],
  ]) {
    const pending = load();
    await flush();
    const request = requests.at(-1);
    const url = new URL(request.url);
    assert.equal(url.origin, origin);
    assert.equal(url.pathname, `/api/${kind}`);
    assert.deepEqual(Object.fromEntries(url.searchParams), kind === 'album' ? { id, trackContract: 'gateway-v1' } : { id });
    request.resolve(response({ id, name: 'List', items: [song], img: 'https://example.test/art.jpg', ...fields }));
    await pending;
    const list = state().currentList;
    assert.equal(list.id, id);
    assert.equal(list.type, kind);
    assert.equal(list.name, 'List');
    assert.deepEqual(list.items.map(item => item.id), [song.id]);
    if (kind === 'album') {
      assert.equal(list.author, fields.author);
      assert.equal(list.year, fields.year);
    } else assert.deepEqual(list.albums.map(item => item.id), [album.id]);
    assert.equal(state().isLoading, false);
    assert.equal(state().error, null);
  }
});

test('playlist traverses typed pages for all=true and preserves repeated track occurrences', async t => {
  const requests = mockRequests(t);
  const id = 'PL-fixture';
  const firstOnly = state().loadPlaylist(id);
  await flush();
  requests[0].resolve(response(playlistPage(id, [song, song], 'next-token')));
  await firstOnly;
  assert.equal(state().currentList.hasContinuation, true);
  assert.deepEqual(state().currentList.items.map(item => item.id), [song.id, song.id]);

  const all = state().loadPlaylist(id, true);
  await flush();
  const url = new URL(requests[0].url);
  assert.equal(url.pathname, '/api/music/playlist');
  assert.equal(url.searchParams.get('id'), id);
  const continuation = new URL(requests[1].url);
  assert.equal(continuation.pathname, url.pathname);
  assert.equal(continuation.searchParams.get('id'), id);
  assert.equal(continuation.searchParams.get('cursor'), 'next-token');
  requests[1].resolve(response(playlistPage(id, [anotherSong, song])));
  await all;
  assert.equal(state().currentList.hasContinuation, false);
  assert.deepEqual(state().currentList.items.map(item => item.id), [song.id, song.id, anotherSong.id, song.id]);
});

test('a qualified JioSaavn list loads through its original provider and follows numeric continuation', async t => {
  const requests = mockRequests(t);
  const id = 'jiosaavn:regional';
  const pending = state().loadPlaylist(id, true);
  const page = (track, paging) => response({
    success: true,
    data: { id: 'regional', name: 'Regional playlist', songs: [{ id: track, name: track, primaryArtists: 'Singer' }],
      songCount: 2 },
    meta: { entitiesDecoded: true, pagination: paging },
  });
  await flush();
  const primary = new URL(requests[0].url);
  assert.equal(primary.origin, 'https://saavn.example.test');
  assert.equal(primary.pathname, '/api/playlists');
  assert.equal(primary.searchParams.get('id'), 'regional');
  assert.equal(primary.searchParams.get('page'), '0');
  requests[0].resolve(page('first', { hasMore: true, nextPage: 3, total: 2 }));
  await flush();
  const continuation = new URL(requests[1].url);
  assert.equal(continuation.origin, primary.origin);
  assert.equal(continuation.searchParams.get('page'), '3');
  requests[1].resolve(page('second', { hasMore: false, total: 2 }));
  await pending;
  assert.equal(state().currentList.id, id);
  assert.equal(state().currentList.hasContinuation, false);
  assert.deepEqual(state().currentList.items.map(item => item.id), ['jiosaavn:first', 'jiosaavn:second']);
});

test('gallery keeps its list shape and exposes the returned artist and playlist entries', async (t) => {
  const [user, related, playlist] = [
    { id: 'user', name: 'User artist', type: 'artist' },
    { id: 'related', name: 'Related artist', type: 'artist' },
    { id: 'playlist', name: 'Related playlist', type: 'playlist' },
  ];
  const requests = mockRequests(t);
  const pending = state().loadGallery(['UC_artist_one', 'UC_artist_two']);
  await flush();
  const [request] = requests;
  assert.equal(request.url, `${origin}/api/gallery?id=UC_artist_one%2CUC_artist_two`);
  request.resolve(response({ userArtists: [user], relatedArtists: [related], relatedPlaylists: [playlist] }));
  await pending;
  assert.deepEqual(state().currentList, {
    id: 'gallery', name: 'Your Library', type: 'playlist', items: [], albums: [user, related, playlist].map(item => ({ ...item, img: '' })),
  });
});

test('new loads and Clear invalidate previous responses, including pending JSON and errors', async (t) => {
  const requests = mockRequests(t);
  const album = state().loadAlbum('old');
  await flush();
  let resolveBody;
  requests[0].resolve({ status: 200, headers: new Headers(), json: () => new Promise((resolve) => { resolveBody = resolve; }) });
  await Promise.resolve();

  const artist = state().loadArtist('intermediate');
  await flush();
  const playlist = state().loadPlaylist('latest');
  await flush();
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(requests[1].signal.aborted, true);
  requests[1].reject(new Error('stale error'));
  resolveBody({ name: 'Stale album' });
  await Promise.all([album, artist]);
  assert.equal(state().currentList, null);
  assert.equal(state().error, null);
  assert.equal(state().isLoading, true);
  requests[2].resolve(response(playlistPage('latest', [song])));
  await playlist;
  assert.equal(state().currentList.name, 'Playlist');
  assert.equal(state().isLoading, false);

  for (const finish of [
    (request) => request.resolve({ ok: true, json: async () => ({ name: 'Late channel' }) }),
    (request) => request.reject(new Error('late error')),
  ]) {
    const channel = state().loadChannel('late');
    await flush();
    const request = requests.at(-1);
    state().clearList();
    assert.equal(request.signal.aborted, true);
    assert.equal(state().isLoading, false);
    finish(request);
    await channel;
    assert.equal(state().currentList, null);
    assert.equal(state().error, null);
    assert.equal(state().isLoading, false);
  }
});

test('channel compatibility uses the existing route and preserves its list shape', async t => {
  const requests = mockRequests(t);
  const pending = state().loadChannel('UC_fixture');
  await flush();
  assert.equal(requests[0].url, `${origin}/api/channel?id=UC_fixture`);
  requests[0].resolve(response({ id: 'UC_fixture', name: 'Channel', img: 'https://example.test/channel.jpg', items: [song] }));
  await pending;
  const list = state().currentList;
  assert.equal(list.type, 'channel');
  assert.equal(list.name, 'Channel');
  assert.deepEqual(list.items.map(item => item.id), [song.id]);
});
