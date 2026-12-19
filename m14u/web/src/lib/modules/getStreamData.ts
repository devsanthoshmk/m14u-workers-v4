import type { ExplicitAudioQuality } from '@/lib/modules/playback/audioQuality';
import { usePlayerStore } from '@/stores/playerStore';
import type { AudioStream, StreamData } from '@/types/music';
import { catalogApi } from '@/services/catalog/apiClient';
import { isJioSaavnTrack, jioSaavnAudioUrl, jioSaavnFallbackAudioUrl, jioSaavnWorkerAudioUrl } from '@/services/jiosaavn/jiosaavn';
import { anyAbortSignal, timeoutAbortSignal } from './resolver/abortSignal';

const streamCache = new Map<string, { data: StreamData; timestamp: number; validUntil?: number }>();
const CACHE_TTL = 5 * 60 * 1000;

export class ForegroundResolverUnavailableError extends Error {
  constructor() {
    super('YouTube resolution is unavailable because no foreground resolver is enabled.');
  }
}

export interface StreamRuntime {
  allowSaavnFallback?: () => boolean;
  resolveYouTube?: (id: string, signal?: AbortSignal) => Promise<StreamData>;
}

let runtime: StreamRuntime = {};

export function configureStreamRuntime(selected: StreamRuntime): void {
  runtime = selected;
}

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

export default async function getStreamData(
  id: string,
  prefetch: boolean = false,
  signal?: AbortSignal,
  quality?: ExplicitAudioQuality,
): Promise<StreamData | Record<'error' | 'message', string>> {

  signal?.throwIfAborted();
  if (isJioSaavnTrack(id)) {
    const access = { allowNative: runtime.allowSaavnFallback?.(), quality };
    const url = jioSaavnAudioUrl(id, access);
    const fallbackUrl = jioSaavnFallbackAudioUrl(id, access);
    if (!url) {
      return { error: 'Playback unavailable', message: 'JioSaavn playback is unavailable here' };
    }
    const adaptiveFormats: AudioStream[] = [
      { url, type: 'audio/mp4', bitrate: quality ? `${quality}000` : '320000', encoding: 'aac' },
    ];
    const workerUrl = jioSaavnWorkerAudioUrl(id, { quality });
    if (workerUrl && workerUrl !== url && workerUrl !== fallbackUrl) {
      adaptiveFormats.push({ url: workerUrl, type: 'audio/mp4', bitrate: quality ? `${quality}000` : '320000', encoding: 'aac' });
    }
    if (fallbackUrl && fallbackUrl !== url) {
      adaptiveFormats.push({ url: fallbackUrl, type: 'audio/mp4', bitrate: quality ? `${quality}000` : '160000', encoding: 'aac' });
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

  if (runtime.resolveYouTube && /^[A-Za-z0-9_-]{11}$/.test(id)) {
    try {
      const data = await runtime.resolveYouTube(id, signal);
      signal?.throwIfAborted();
      const now = Date.now();
      const validUntil = computeStreamValidUntil(data.adaptiveFormats, now);
      if (validUntil <= now) throw new Error('Expired audio formats');
      streamCache.set(id, { data, timestamp: now, validUntil });
      return data;
    } catch (error) {
      signal?.throwIfAborted();
      if (prefetch) {
        return { error: 'Prefetch failed', message: error instanceof Error ? error.message : 'Android JS resolver unavailable' };
      }
      return { error: 'Playback unavailable', message: error instanceof ForegroundResolverUnavailableError
        ? error.message : 'Android could not resolve this YouTube track' };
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
