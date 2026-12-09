import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
const server = await createServer({
  configFile: false,
  optimizeDeps: { noDiscovery: true },
  resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
  server: { middlewareMode: true, watch: null, ws: false },
});
after(() => server.close());
const { createIndexedDbLibrary } = await server.ssrLoadModule('/web/src/services/music/indexedDb.ts');
const { emptyLibrary } = await server.ssrLoadModule('/web/src/services/music/library.ts');

// Event-order fixture for the concrete adapter, independent of repository mocks.
function fixture() {
  let snapshot;
  let blocked = false;
  let abortWrite = false;
  let opens = 0;
  let closes = 0;
  const db = { close() { closes++; }, transaction() {
    const tx = { error: null, abort() { queueMicrotask(() => tx.onabort()); }, objectStore() { return {
      get() { const request = {}; queueMicrotask(() => { request.result = structuredClone(snapshot); request.onsuccess(); queueMicrotask(() => {
        if (abortWrite) { tx.error = new Error('quota'); tx.onabort(); } else tx.oncomplete();
      }); }); return request; },
      put(value) { if (!abortWrite) snapshot = structuredClone(value); },
    }; } };
    return tx;
  } };
  const factory = { open() { opens++; const request = {}; queueMicrotask(() => {
    request.result = db;
    if (blocked) request.onblocked(); else request.onsuccess();
  }); return request; } };
  return { factory, repository: createIndexedDbLibrary(factory), db, get opens() { return opens; }, get closes() { return closes; },
    set snapshot(value) { snapshot = value; }, get snapshot() { return snapshot; },
    set blocked(value) { blocked = value; }, set abortWrite(value) { abortWrite = value; } };
}

test('IndexedDB adapter opens lazily, closes for version change and reopens', async () => {
  const f = fixture();
  assert.equal(f.opens, 0);
  assert.deepEqual(await f.repository.read(), emptyLibrary());
  assert.equal(f.opens, 1);
  f.db.onversionchange();
  assert.equal(f.closes, 1);
  await f.repository.read();
  assert.equal(f.opens, 2);
});

test('blocked opens reject and can be retried instead of hanging', async () => {
  const f = fixture();
  f.blocked = true;
  await assert.rejects(f.repository.read(), /blocked/);
  f.blocked = false;
  assert.deepEqual(await f.repository.read(), emptyLibrary());
});

test('transaction aborts reject and damaged snapshots are never overwritten', async () => {
  const f = fixture();
  f.abortWrite = true;
  await assert.rejects(f.repository.update(snapshot => snapshot), /quota/);
  f.abortWrite = false;
  f.snapshot = { liked: 'corrupt', history: [], collections: [] };
  await assert.rejects(f.repository.read(), /Corrupt/);
  await assert.rejects(f.repository.update(() => emptyLibrary()), /Corrupt/);
  assert.equal(f.snapshot.liked, 'corrupt');
  f.snapshot = { liked: [], history: [], collections: [] };
  assert.deepEqual((await f.repository.read()).saved, []);
});

test('app library revisions follow successful saves, playlist writes and unsaves', async t => {
  const f = fixture();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'indexedDB');
  Object.defineProperty(globalThis, 'indexedDB', { configurable: true, value: f.factory });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'indexedDB', original);
    else delete globalThis.indexedDB;
  });
  const { appSavedLibrary, appUserPlaylists } = await server.ssrLoadModule('/web/src/services/music/appCollections.ts');
  const ref = { provider: 'youtube', kind: 'artist', id: 'artist-one' };
  const start = appSavedLibrary.revision();
  const observed = [];
  const unsubscribe = appSavedLibrary.subscribe(() => {
    observed.push([appUserPlaylists.revision(), f.snapshot.saved.length, f.snapshot.collections.length]);
  });
  t.after(unsubscribe);

  assert.equal((await appSavedLibrary.setSaved(ref, true)).ok, true);
  f.abortWrite = true;
  assert.equal((await appSavedLibrary.setSaved(ref, false)).error.code, 'storage');
  assert.equal(appSavedLibrary.revision(), start + 1);
  f.abortWrite = false;
  const created = await appUserPlaylists.create('A local playlist');
  assert.equal(created.ok, true);
  const library = await appSavedLibrary.read();
  assert.deepEqual(library.data, { saved: [ref], playlists: [created.data] });
  assert.equal((await appSavedLibrary.setSaved(ref, false)).ok, true);
  assert.deepEqual((await appSavedLibrary.read()).data.saved, []);
  assert.deepEqual(observed, [[start + 1, 1, 0], [start + 2, 1, 1], [start + 3, 0, 1]]);
});

test('an abort between the IndexedDB put and commit rolls back the playlist transaction', async () => {
  const controller = new AbortController();
  const original = emptyLibrary();
  let stored = original;
  let pending;
  const repository = createIndexedDbLibrary({
    open() {
      const opening = {};
      opening.result = {
        transaction() {
          let aborted = false;
          const tx = {
            abort() {
              aborted = true;
              queueMicrotask(() => tx.onabort());
            },
            objectStore() {
              return {
                get() {
                  const request = { result: original };
                  queueMicrotask(() => {
                    request.onsuccess();
                    if (!aborted) {
                      stored = pending;
                      tx.oncomplete();
                    }
                  });
                  return request;
                },
                put(value) {
                  pending = value;
                  controller.abort();
                },
              };
            },
          };
          return tx;
        },
      };
      queueMicrotask(() => opening.onsuccess());
      return opening;
    },
  });
  await assert.rejects(repository.update(snapshot => ({
    ...snapshot, collections: [{ id: 'one', name: 'Playlist', entries: [] }],
  }), controller.signal), /aborted/);
  assert.equal(stored, original);
  assert.equal(pending.collections.length, 1);
});
