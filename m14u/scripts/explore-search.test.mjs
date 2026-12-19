import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Capacitor } from '@capacitor/core';
import { createServer } from 'vite';

const storage = new Map();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value),
  removeItem: key => storage.delete(key),
};
globalThis.window = {
  localStorage: globalThis.localStorage,
};

const vite = await createServer({
  configFile: false,
  server: { middlewareMode: true, watch: null, ws: false },
  resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
});
after(() => vite.close());

const { appMusic } = await vite.ssrLoadModule('/web/src/services/music/appCollections.ts');
const { searchWithResults, useSearchStore } = await vite.ssrLoadModule('/web/src/lib/stores/search.ts');
const { useListeningPreferences } = await vite.ssrLoadModule('/web/src/stores/listeningPreferences.ts');
const state = useSearchStore.getState;
const first = { id: 'aaaaaaa0001', title: 'First song', author: 'Singer', type: 'song' };
const second = { ...first, id: 'aaaaaaa0002', title: 'Second song' };
const token = 'provider+/=next';

function setup(t) {
  t.mock.method(Capacitor, 'isNativePlatform', () => true);
  t.after(() => {
    state().clearSearch();
    useListeningPreferences.getState().setLanguages([]);
  });
}

function response(items, nextCursor = null, completeness = 'complete') {
  return Response.json({ items, nextCursor, completeness });
}

test('Explore forwards locale and opaque cursors through the typed YouTube gateway', async t => {
  setup(t);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    calls.push(url);
    return url.searchParams.has('cursor') ? response([second]) : response([first], token, 'unknown');
  });

  const input = { query: 'Singer', filter: 'song', locale: { language: 'ta', region: 'IN' },
    signal: new AbortController().signal };
  const initial = await appMusic.explore(input);
  assert.equal(initial.completeness, 'partial');
  assert.ok(initial.nextCursor);
  assert.notEqual(initial.nextCursor, token);
  const next = await appMusic.explore({ ...input, cursor: initial.nextCursor });
  assert.deepEqual(next.items.map(item => item.id), [second.id]);
  assert.equal(next.nextCursor, null);
  assert.equal(next.completeness, 'complete');
  for (const url of calls) {
    assert.equal(url.pathname, '/api/music/search');
    assert.equal(url.searchParams.get('hl'), 'ta');
    assert.equal(url.searchParams.get('gl'), 'IN');
    assert.equal(url.searchParams.get('q'), 'Singer');
  }
  assert.equal(calls[1].searchParams.get('cursor'), token);
});

test('Load more preserves existing rows and retries the same page after a failure', async t => {
  setup(t);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    calls.push(url);
    if (!url.searchParams.has('cursor')) return response([first], token, 'unknown');
    if (calls.length === 2) return new Response(null, { status: 503 });
    return response([first, second]);
  });

  useListeningPreferences.getState().setLanguages(['tamil']);
  const results = await searchWithResults('Singer', 'song', { source: 'ui' });
  assert.deepEqual(results.map(item => item.id), [first.id]);
  const cursor = state().nextCursor;
  const generation = state().searchGeneration;
  await state().loadMore();
  assert.equal(calls.length, 1);
  await Promise.all([state().loadMore('ui'), state().loadMore('ui')]);
  assert.equal(calls.length, 2);
  assert.ok(state().loadMoreError);
  assert.equal(state().nextCursor, cursor);
  assert.deepEqual(state().results.map(item => item.id), [first.id]);

  await state().loadMore('ui');
  assert.equal(state().loadMoreError, null);
  assert.equal(state().nextCursor, null);
  assert.equal(state().completeness, 'complete');
  assert.equal(state().searchGeneration, generation);
  assert.deepEqual(state().results.map(item => item.id), [first.id, second.id]);
  assert.deepEqual(calls.map(url => url.searchParams.get('hl')), ['ta', 'ta', 'ta']);
  assert.deepEqual(calls.map(url => url.searchParams.get('cursor')), [null, token, token]);
});

test('Clearing the UI search aborts its continuation and discards late results', async t => {
  setup(t);
  let pageSignal;
  let finishPage;
  let startPage;
  const started = new Promise(resolve => { startPage = resolve; });
  t.mock.method(globalThis, 'fetch', async (input, { signal }) => {
    const url = new URL(input, 'https://catalog.test');
    if (!url.searchParams.has('cursor')) return response([first], token, 'unknown');
    pageSignal = signal;
    return new Promise(resolve => {
      finishPage = resolve;
      startPage();
    });
  });

  await state().search('Singer', 'song', { source: 'ui' });
  const pending = state().loadMore('ui');
  await started;
  state().clearUiSearch();
  assert.ok(pageSignal.aborted);
  finishPage(response([second]));
  await pending;
  assert.deepEqual(state().results, []);
  assert.equal(state().nextCursor, null);
  assert.equal(state().isLoadingMore, false);
  assert.equal(state().loadMoreError, null);
});

test('Web JioSaavn search forwards up to 3 supported languages and skips YouTube enrichment when >= 5 results return', async t => {
  const { useCatalogStore } = await vite.ssrLoadModule('/web/src/stores/catalogStore.ts');
  const { registerConsoleAPI } = await vite.ssrLoadModule('/web/src/lib/testing/console-api.ts');
  t.mock.method(Capacitor, 'isNativePlatform', () => false);
  const previousProvider = useCatalogStore.getState().provider;
  t.after(() => {
    state().clearSearch();
    useListeningPreferences.getState().setLanguages([]);
    useCatalogStore.setState({ provider: previousProvider });
    delete globalThis.window.m14u;
  });

  useCatalogStore.getState().choose('jiosaavn');
  useListeningPreferences.getState().setLanguages(['tamil', 'korean', 'hindi', 'telugu', 'malayalam']);
  const requests = [];
  let resultCount = 5;

  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input, 'https://catalog.test');
    requests.push(url);
    if (url.pathname === '/api/search/songs') {
      const results = Array.from({ length: resultCount }, (_, i) => ({
        id: `saavn-${i}`,
        name: `Track ${i}`,
        duration: 180,
        language: 'tamil',
        image: [{ quality: '500x500', url: `https://cdn.test/img-${i}.jpg` }],
        artists: { primary: [{ id: `ar-${i}`, name: 'Singer' }] },
      }));
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true, pagination: { hasMore: false, total: resultCount } },
        data: { results },
      });
    }
    if (url.pathname === '/api/search') {
      return Response.json([]);
    }
    throw new Error(`Unexpected fetch: ${url.href}`);
  });

  registerConsoleAPI();
  assert.equal(window.m14u.catalog(), 'jiosaavn');
  assert.ok(window.m14u.help().includes('catalog(provider?)'));

  const dense = await window.m14u.search('melody');
  assert.equal(dense.length, 5);
  assert.equal(dense[0].img, 'https://cdn.test/img-0.jpg');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, '/api/search/songs');
  assert.equal(requests[0].searchParams.get('languages'), 'tamil,hindi,telugu');
  assert.equal(requests.some(url => url.pathname === '/api/search'), false);

  requests.length = 0;
  resultCount = 2;
  const sparse = await searchWithResults('sparse melody', 'song', { source: 'ui' });
  assert.equal(sparse.length, 2);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests[0].pathname, '/api/search/songs');
  assert.equal(requests[1].pathname, '/api/search');
  assert.equal(requests[1].searchParams.get('catalog'), 'youtube');
});
