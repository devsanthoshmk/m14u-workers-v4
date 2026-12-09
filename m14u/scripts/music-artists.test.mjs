import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { createServer } from 'vite';
const server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { middlewareMode: true, watch: null, ws: false } });
after(() => server.close());
const { createArtistSelection } = await server.ssrLoadModule('/web/src/services/music/artistSelection.ts');
const artists = ['one', 'two', 'three', 'four'].map(id => ({ provider: 'jiosaavn', kind: 'artist', id }));
const song = id => ({ ref: { provider: 'jiosaavn', kind: 'song', id }, name: id });
const page = (ids, nextCursor = null) => ({ ok: true, data: { items: ids.map(song), nextCursor, total: null, pageCount: ids.length, completeness: nextCursor ? 'partial' : 'complete' }, warnings: [] });

test('selected artists merge fairly, deduplicate candidates and resume independent positions', async () => {
  const calls = [];
  const select = createArtistSelection(async (ref, request) => {
    calls.push([ref.id, request.cursor]);
    return ref.id === 'one' ? page(request.cursor ? ['last'] : ['shared', 'first'], request.cursor ? null : 'next-one') : page(['shared', 'second']);
  });
  const first = await select(artists.slice(0, 2));
  assert.deepEqual(first.data.items.map(item => item.name), ['shared', 'first', 'second']);
  assert.equal(first.data.total, null);
  const second = await select(artists.slice(0, 2), { cursor: first.data.nextCursor });
  assert.deepEqual(second.data.items.map(item => item.name), ['last']);
  assert.deepEqual(calls, [['one', undefined], ['two', undefined], ['one', 'next-one']]);
  assert.equal(second.data.completeness, 'complete');
  const mismatch = await select(artists.slice(1, 3), { cursor: first.data.nextCursor });
  assert.equal(mismatch.error.code, 'invalid-input');
});

test('artist failures retain retry position without re-fetching completed artists', async () => {
  let first = true;
  const calls = [];
  const select = createArtistSelection(async ref => {
    calls.push(ref.id);
    if (ref.id === 'one' && first) return { ok: false, error: { code: 'unavailable', message: 'down' } };
    return page([ref.id]);
  });
  const partial = await select(artists.slice(0, 2));
  assert.equal(partial.data.failures.length, 1);
  assert.equal(partial.data.completeness, 'partial');
  first = false;
  const resumed = await select(artists.slice(0, 2), { cursor: partial.data.nextCursor });
  assert.deepEqual(resumed.data.items.map(item => item.name), ['one']);
  assert.deepEqual(calls, ['one', 'two', 'one']);
});

test('selected artist calls are bounded to three concurrent requests and honour cancellation', async () => {
  const pending = [];
  const controller = new AbortController();
  const select = createArtistSelection((ref, _request, context) => new Promise(resolve => pending.push({ ref, context, resolve })));
  const result = select(artists, {}, { signal: controller.signal });
  assert.equal(pending.length, 3);
  controller.abort();
  pending.forEach(call => call.resolve(page([call.ref.id])));
  assert.equal((await result).error.code, 'cancelled');
  assert.equal(pending.length, 3);
});
