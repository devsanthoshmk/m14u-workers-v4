import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';

const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false } });
after(() => server.close());
const { createCachedMusicProvider } = await server.ssrLoadModule('/web/src/services/music/cache.ts');
const request = { query: 'Tamil', kind: 'song' };
const result = label => ({ ok: true, data: { items: [{ name: label }], nextCursor: null, pageCount: 1, total: null, completeness: 'complete' }, warnings: [] });
const tick = () => new Promise(resolve => setImmediate(resolve));

function fixture(options) {
  const calls = [];
  const cache = createCachedMusicProvider({ search: (input, signal) => new Promise(resolve => calls.push({ input, signal, resolve })) }, options);
  return { cache, calls };
}

test('shared metadata requests survive one subscriber cancelling and isolate returned values', async () => {
  const { cache, calls } = fixture();
  const a = new AbortController();
  const b = new AbortController();
  const first = cache.search(request, a.signal);
  const second = cache.search(request, b.signal);
  await tick();
  assert.equal(calls.length, 1);
  a.abort();
  assert.equal((await first).error.code, 'cancelled');
  assert.equal(calls[0].signal.aborted, false);
  calls[0].resolve(result('Original'));
  const value = await second;
  value.data.items[0].name = 'Changed';
  const cached = await cache.search(request, new AbortController().signal);
  assert.equal(cached.data.items[0].name, 'Original');
  assert.equal(calls.length, 1);
});

test('abandoning the last subscriber aborts transport and cannot cache late completion', async () => {
  const { cache, calls } = fixture();
  const controller = new AbortController();
  const pending = cache.search(request, controller.signal);
  await tick();
  controller.abort();
  assert.equal((await pending).error.code, 'cancelled');
  assert.equal(calls[0].signal.aborted, true);
  const replacement = cache.search(request, new AbortController().signal);
  await tick();
  assert.equal(calls.length, 2);
  calls[0].resolve(result('Abandoned'));
  calls[1].resolve(result('Replacement'));
  assert.equal((await replacement).data.items[0].name, 'Replacement');
  assert.equal((await cache.search(request, new AbortController().signal)).data.items[0].name, 'Replacement');
});

test('cache expires and evicts least recently used entries without caching errors', async () => {
  let now = 0;
  let calls = 0;
  const cache = createCachedMusicProvider({ search: async input => {
    calls++;
    return input.query === 'error' ? { ok: false, error: { code: 'unavailable', message: 'Failure' } } : result(input.query);
  } }, { now: () => now, ttlMs: 10, maxEntries: 1 });
  const search = query => cache.search({ ...request, query }, new AbortController().signal);
  await search('one');
  await search('one');
  assert.equal(calls, 1);
  now = 10;
  await search('one');
  assert.equal(calls, 2);
  await search('two');
  await search('one');
  assert.equal(calls, 4);
  await search('error');
  await search('error');
  assert.equal(calls, 6);
});

test('bounded in-flight work rejects excess requests and releases capacity on cancellation', async () => {
  const { cache, calls } = fixture({ maxInFlight: 1 });
  const controller = new AbortController();
  const pending = cache.search(request, controller.signal);
  await tick();
  const excess = await cache.search({ ...request, query: 'other' }, new AbortController().signal);
  assert.equal(excess.error.code, 'unavailable');
  assert.equal(calls.length, 1);
  controller.abort();
  await pending;
  const next = cache.search({ ...request, query: 'other' }, new AbortController().signal);
  await tick();
  calls[1].resolve(result('other'));
  assert.equal((await next).ok, true);
});

test('locale and page parameters cannot reuse another request cache entry', async () => {
  let calls = 0;
  const cache = createCachedMusicProvider({ search: async () => result(String(++calls)) });
  const signal = new AbortController().signal;
  assert.equal((await cache.search({ ...request, locale: { language: 'en', region: 'US' } }, signal)).data.items[0].name, '1');
  assert.equal((await cache.search({ ...request, locale: { language: 'ta', region: 'IN' } }, signal)).data.items[0].name, '2');
  assert.equal((await cache.search({ ...request, locale: { language: 'en', region: 'US' }, cursor: 'next' }, signal)).data.items[0].name, '3');
  assert.equal((await cache.search({ ...request, locale: { language: 'en', region: 'US' } }, signal)).data.items[0].name, '1');
});
