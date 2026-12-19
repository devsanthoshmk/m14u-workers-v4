import { fail, refKey, type Result } from './domain';
import type { MusicProvider } from './ports';

interface CacheOptions {
  ttlMs?: number;
  maxEntries?: number;
  maxInFlight?: number;
  now?: () => number;
}

interface Flight {
  controller: AbortController;
  promise: Promise<Result<unknown>>;
  subscribers: number;
}

/** Cache metadata only. Instances belong to one configured provider/context. */
export function createCachedMusicProvider(provider: MusicProvider, options: CacheOptions = {}): MusicProvider {
  const { ttlMs = 30_000, maxEntries = 100, maxInFlight = 8, now = Date.now } = options;
  if (!Number.isFinite(ttlMs) || ttlMs < 0 || !Number.isSafeInteger(maxEntries) || maxEntries < 0 ||
      !Number.isSafeInteger(maxInFlight) || maxInFlight < 1) {
    throw new Error('Invalid music cache limits');
  }
  const cache = new Map<string, { expires: number; result: Result<unknown> }>();
  const flights = new Map<string, Flight>();

  async function load<T>(key: string, signal: AbortSignal, run: (signal: AbortSignal) => Promise<Result<T>>): Promise<Result<T>> {
    if (signal.aborted) return fail('cancelled', 'Music request cancelled');
    for (const [cachedKey, entry] of cache) if (entry.expires <= now()) cache.delete(cachedKey);
    const cached = cache.get(key);
    if (cached) {
      cache.delete(key);
      cache.set(key, cached);
      return structuredClone(cached.result) as Result<T>;
    }

    let flight = flights.get(key);
    if (!flight) {
      if (flights.size >= maxInFlight) return fail('unavailable', 'Too many music requests in flight');
      const controller = new AbortController();
      flight = { controller, subscribers: 0, promise: Promise.resolve(fail('unavailable', 'Music request failed')) };
      const current = flight;
      flights.set(key, current);
      current.promise = Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return run(controller.signal);
      }).then(result => {
        // A port may ignore cancellation. Never cache its abandoned completion.
        if (result.ok && !controller.signal.aborted && ttlMs > 0 && maxEntries > 0) {
          cache.set(key, { result: structuredClone(result), expires: now() + ttlMs });
          while (cache.size > maxEntries) cache.delete(cache.keys().next().value!);
        }
        return result;
      }).catch(() => fail('unavailable', 'Music request failed')).finally(() => {
        if (flights.get(key) === current) flights.delete(key);
      });
    }
    const current = flight;
    current.subscribers++;
    return new Promise<Result<T>>(resolve => {
      let settled = false;
      const finish = (result: Result<unknown>) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener('abort', cancel);
        current.subscribers--;
        if (current.subscribers === 0 && flights.get(key) === current) {
          flights.delete(key);
          current.controller.abort();
        }
        resolve(structuredClone(result) as Result<T>);
      };
      const cancel = () => finish(fail('cancelled', 'Music request cancelled'));
      signal.addEventListener('abort', cancel, { once: true });
      if (signal.aborted) cancel();
      void current.promise.then(result => finish(signal.aborted ? fail('cancelled', 'Music request cancelled') : result));
    });
  }

  const { searchBlended, suggest } = provider;
  const chartPlaylists = provider.chartPlaylists;
  return {
    search: (request, signal) => load(JSON.stringify(['search', request.kind, request.query, request.cursor, request.limit, request.locale?.language, request.locale?.region, request.languages]), signal,
      shared => provider.search(request, shared)),
    ...(provider.channel && { channel: provider.channel }),
    ...(provider.gallery && { gallery: provider.gallery }),
    ...(searchBlended && {
      searchBlended: (query, filter, signal) => load(JSON.stringify(['searchBlended', query, filter]), signal,
        shared => searchBlended(query, filter, shared)),
    }),
    ...(suggest && {
      suggest: (query, signal) => load(JSON.stringify(['suggest', query]), signal, shared => suggest(query, shared)),
    }),
    details: (ref, page, signal) => load(JSON.stringify(['details', refKey(ref), page.cursor, page.limit, page.locale?.language, page.locale?.region]), signal,
      shared => provider.details(ref, page, shared)),
    artistSongs: (ref, page, signal) => load(JSON.stringify(['artistSongs', refKey(ref), page.cursor, page.limit, page.locale?.language, page.locale?.region]), signal,
      shared => provider.artistSongs(ref, page, shared)),
    ...(chartPlaylists && {
      chartPlaylists: (region, signal) => load(JSON.stringify(['chartPlaylists', region]), signal,
        shared => chartPlaylists(region, shared)),
    }),
    ...(provider.featured && {
      featured: (signal: AbortSignal) => load('featured', signal, provider.featured!),
    }),
    recommend: (ref, signal) => load(JSON.stringify(['recommend', refKey(ref)]), signal, shared => provider.recommend(ref, shared)),
    lyrics: (ref, signal) => load(JSON.stringify(['lyrics', refKey(ref)]), signal, shared => provider.lyrics(ref, shared)),
  };
}
