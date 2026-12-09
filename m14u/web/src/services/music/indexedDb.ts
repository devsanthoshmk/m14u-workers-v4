import { validateLibrarySnapshot } from './libraryValidation';
import { emptyLibrary, type LibraryRepository, type LibrarySnapshot } from './library';

const STORE = 'library';
const KEY = 'snapshot';

export function createIndexedDbLibrary(factory: Pick<IDBFactory, 'open'>, name = 'm14u-music-gateway'): LibraryRepository {
  // Open lazily so importing the gateway works without a browser.
  let opening: Promise<IDBDatabase> | undefined;
  function database() {
    opening ??= new Promise<IDBDatabase>((resolve, reject) => {
      const request = factory.open(name, 1);
      let blocked = false;
      request.onupgradeneeded = () => request.result.createObjectStore(STORE);
      request.onsuccess = () => {
        const db = request.result;
        if (blocked) {
          db.close();
          return;
        }
        const close = () => {
          db.close();
          opening = undefined;
        };
        db.onversionchange = close;
        db.onclose = close;
        resolve(db);
      };
      request.onerror = () => reject(request.error);
      request.onblocked = () => {
        blocked = true;
        reject(new Error('Music library database is blocked'));
      };
    }).catch(error => {
      opening = undefined;
      throw error;
    });
    return opening;
  }

  async function transaction<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore, snapshot: LibrarySnapshot) => T, signal?: AbortSignal) {
    signal?.throwIfAborted();
    const db = await database();
    signal?.throwIfAborted();
    return new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const cancel = () => {
        try { tx.abort(); } catch { /* The transaction already committed or aborted. */ }
      };
      signal?.addEventListener('abort', cancel, { once: true });
      const cleanup = () => signal?.removeEventListener('abort', cancel);
      const store = tx.objectStore(STORE);
      const request = store.get(KEY);
      let result: T;
      request.onsuccess = () => {
        try {
          result = run(store, request.result === undefined ? emptyLibrary() : validateLibrarySnapshot(request.result));
        } catch (error) {
          tx.abort();
          reject(error);
        }
      };
      tx.oncomplete = () => {
        cleanup();
        resolve(result);
      };
      tx.onabort = () => {
        cleanup();
        reject(tx.error ?? new Error('Music library transaction aborted'));
      };
    });
  }

  return {
    read: () => transaction('readonly', (_store, snapshot) => snapshot),
    update: (change, signal) => transaction('readwrite', (store, snapshot) => {
      store.put(validateLibrarySnapshot(change(snapshot)), KEY);
    }, signal),
  };
}
