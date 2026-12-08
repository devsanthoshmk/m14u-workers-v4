import { usePlayerStore } from '@/stores/playerStore';
import type { AudioStream, StreamData } from '@/types/music';
import { isNative } from '@/lib/utils/platform';
import { catalogApi } from '@/services/catalog/apiClient';
import { isJioSaavnTrack, jioSaavnAudioUrl, jioSaavnFallbackAudioUrl, jioSaavnWorkerAudioUrl } from '@/services/jiosaavn/jiosaavn';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import { anyAbortSignal, timeoutAbortSignal } from './resolver/abortSignal';

const streamCache = new Map<string, { data: StreamData; timestamp: number; validUntil?: number }>();
const CACHE_TTL = 5 * 60 * 1000;

export function computeStreamValidUntil(formats: AudioStream[], now: number = Date.now()): number {
  const playable = formats.filter(
    (stream): stream is AudioStream => Boolean(stream?.type?.startsWith('audio/') && stream.url),
  );
  if (!playable.length) throw new Error('No playable audio streams');
  return Math.min(now + CACHE_TTL, ...playable.map(stream => {
    try {
      const expiry = Number(new URL(stream.url).searchParams.get('expire'));
      return Number.isFinite(expiry) && expiry > 0 ? expiry * 1000 - 30_000 : now + 60_000;
    } catch {
      return now + 60_000;
    }
  }));
}

function cacheValid(entry: { timestamp: number; validUntil?: number }) {
  return Date.now() < (entry.validUntil ?? entry.timestamp + CACHE_TTL);
}

async function withDeadline<T>(ms: number, parent: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) {
  const stop = new AbortController();
  const timeout = timeoutAbortSignal(ms);
  const combined = anyAbortSignal([stop.signal, timeout.signal, parent]);
  const signal = combined.signal;
  let onAbort = () => {};
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([deadline, run(signal)]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    combined.cleanup();
    timeout.cleanup();
    stop.abort();
  }
}

export default async function getStreamData(
  id: string,
  prefetch: boolean = false,
  signal?: AbortSignal
): Promise<StreamData | Record<'error' | 'message', string>> {

  signal?.throwIfAborted();
  if (isJioSaavnTrack(id)) {
    const native = isNative();
    const allowNative = native && useSaavnFallbackStore.getState().enabled;
    const access = allowNative ? { allowNative: true } : undefined;
    const url = jioSaavnAudioUrl(id, access);
    const fallbackUrl = jioSaavnFallbackAudioUrl(id, access);
    if (!url) {
      return { error: 'Playback unavailable', message: 'JioSaavn playback is unavailable here' };
    }
    const adaptiveFormats: AudioStream[] = [
      { url, type: 'audio/mp4', bitrate: '320000', encoding: 'aac' },
    ];
    const workerUrl = jioSaavnWorkerAudioUrl(id);
    if (workerUrl && workerUrl !== url && workerUrl !== fallbackUrl) {
      adaptiveFormats.push({ url: workerUrl, type: 'audio/mp4', bitrate: '320000', encoding: 'aac' });
    }
    if (fallbackUrl && fallbackUrl !== url) {
      adaptiveFormats.push({ url: fallbackUrl, type: 'audio/mp4', bitrate: '160000', encoding: 'aac' });
    }
    return { title: '', adaptiveFormats };
  }
  const cached = streamCache.get(id);
  if (cached && cacheValid(cached)) {
    return cached.data;
  }
  if (cached) streamCache.delete(id);

  if (/^(archive|commons|audius|openverse|freetouse):/.test(id)) {
    const timeout = timeoutAbortSignal(7000);
    const combined = signal ? anyAbortSignal([signal, timeout.signal]) : undefined;
    try {
      const data = await catalogApi.stream(id, combined ? combined.signal : timeout.signal);
      signal?.throwIfAborted();
      if (!data.adaptiveFormats?.some(stream => stream.type.startsWith('audio/') && stream.url)) {
        throw new Error('No playable audio');
      }
      streamCache.set(id, { data, timestamp: Date.now() });
      return data;
    } catch {
      signal?.throwIfAborted();
      return { error: 'Playback unavailable', message: 'The music API could not provide playable audio for this track' };
    } finally {
      combined?.cleanup();
      timeout.cleanup();
    }
  }

  if (isNative() && /^[A-Za-z0-9_-]{11}$/.test(id)) {
    try {
      const { data, path } = await withDeadline(6500, signal, async nativeSignal => {
        const candidates: Promise<{ data: StreamData; path: string }>[] = [];
        if (import.meta.env.VITE_YOUTUBE_JS_RESOLVER !== 'false') {
          candidates.push((async () => {
            const [{ resolveYouTubeStreams, configureYouTubeEvaluator }, { capacitorFetch, evaluatePlayerScript }] = await Promise.all([
              import('./resolver/core'), import('./resolver/capacitorTransport'),
            ]);
            configureYouTubeEvaluator(evaluatePlayerScript);
            return { data: await resolveYouTubeStreams(id, { fetch: capacitorFetch, signal: nativeSignal }), path: 'Server JS' };
          })());
        }
        if (import.meta.env.VITE_RESOLVER_MANIFEST_URL && import.meta.env.VITE_RESOLVER_PUBLIC_KEY) {
          candidates.push((async () => {
            const { resolveWithLiveBundle } = await import('./liveResolver');
            const data = await resolveWithLiveBundle(id, nativeSignal);
            if (!data) throw new Error('No live resolver result');
            return { data, path: 'signed live bundle' };
          })());
        }
        return Promise.any(candidates);
      });
      signal?.throwIfAborted();
      const now = Date.now();
      const validUntil = computeStreamValidUntil(data.adaptiveFormats, now);
      if (validUntil <= now) throw new Error('Expired audio formats');
      streamCache.set(id, { data, timestamp: now, validUntil });
      console.info(`Android resolver succeeded: ${path}`);
      return data;
    } catch (error) {
      signal?.throwIfAborted();
      if (prefetch) {
        return { error: 'Prefetch failed', message: error instanceof Error ? error.message : 'Android JS resolver unavailable' };
      }
      console.warn('Android JS resolver unavailable, falling back to NewPipe');
    }
    try {
      const { default: StreamExtractor } = await import('@/plugins/StreamExtractor');
      const data = await withDeadline(6500, signal, () => StreamExtractor.getStreamData({ videoId: id }));
      signal?.throwIfAborted();
      if (!data.adaptiveFormats?.some(stream => stream.type.startsWith('audio/') && stream.url)) {
        throw new Error('Native extractor returned no audio streams');
      }
      streamCache.set(id, { data, timestamp: Date.now() });
      console.info('Android resolver succeeded: NewPipe');
      return data;
    } catch {
      signal?.throwIfAborted();
      return { error: 'Playback unavailable', message: 'Android could not resolve this YouTube track' };
    }
  }

  return { error: 'Playback unavailable', message: 'This track is not playable on this platform' };
}

export function prefetchNextSong() {
  const state = usePlayerStore.getState();
  const nextIndex = state.queueIndex + 1;
  if (nextIndex < state.queue.length) {
    const nextSong = state.queue[nextIndex]?.song;
    const cached = nextSong && streamCache.get(nextSong.id);
    if (nextSong && (!cached || !cacheValid(cached))) {
      void getStreamData(nextSong.id, true).catch(() => {});
    }
  }
}
