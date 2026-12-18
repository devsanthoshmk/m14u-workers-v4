import { createCachedMusicProvider } from './cache';
import { createMusicGateway, type GatewayOptions } from './gateway';
import { createJioSaavnMusicProvider } from './jiosaavn';
import { createYouTubeMusicProvider } from './youtube';
import { createOpenAudioMusicProvider } from './openAudio';
import type { MusicOrigin, MusicTransport, PlatformPolicy } from './ports';

export const webMusicPolicy: PlatformPolicy = {
  defaultProvider: 'jiosaavn',
  metadataProviders: ['jiosaavn'],
  playbackProviders: ['jiosaavn'],
};

export const androidMusicPolicy: PlatformPolicy = {
  defaultProvider: 'youtube',
  metadataProviders: ['youtube'],
  playbackProviders: ['youtube'],
};

export function jsonFetchTransport(fetcher: typeof fetch): MusicTransport {
  return async (url, signal) => {
    const response = await fetcher(url, { signal });
    const retryAfter = response.headers.get('retry-after') ?? undefined;
    const body: unknown = await response.json().catch(() => null);
    signal.throwIfAborted();
    return { status: response.status, body, retryAfter };
  };
}

export function apiOrigin(base: string): MusicOrigin {
  const prefix = base.replace(/\/+$/, '');
  return (path, query) => {
    const params = new URLSearchParams();
    for (const [name, value] of Object.entries(query)) {
      if (value !== undefined) params.set(name, String(value));
    }
    const search = params.toString();
    return `${prefix}/${path}${search ? `?${search}` : ''}`;
  };
}

interface HttpGatewayOptions extends Omit<GatewayOptions, 'providers'> {
  transport: MusicTransport;
  origins: {
    youtube: MusicOrigin;
    jiosaavnPrimary: MusicOrigin;
    jiosaavnWorker: MusicOrigin;
    openAudio?: MusicOrigin;
  };
  attemptTimeoutMs?: number;
  canReadJioSaavnLyrics?: () => boolean;
  cache?: NonNullable<Parameters<typeof createCachedMusicProvider>[1]>;
}

export function createHttpMusicProviders({ transport, origins, attemptTimeoutMs, cache, canReadJioSaavnLyrics }: Pick<
  HttpGatewayOptions, 'transport' | 'origins' | 'attemptTimeoutMs' | 'cache' | 'canReadJioSaavnLyrics'
>) {
  const http = { transport, attemptTimeoutMs };
  const youtube = createYouTubeMusicProvider({ ...http, origins: [origins.youtube] });
  const jiosaavn = createJioSaavnMusicProvider({ ...http, origins: [origins.jiosaavnPrimary, origins.jiosaavnWorker] }, canReadJioSaavnLyrics);
  const openAudio = origins.openAudio && createOpenAudioMusicProvider({ ...http, origins: [origins.openAudio] });
  return {
    youtube: cache ? createCachedMusicProvider(youtube, cache) : youtube,
    jiosaavn: cache ? createCachedMusicProvider(jiosaavn, cache) : jiosaavn,
    ...(openAudio ? { 'open-audio': cache
      ? { ...createCachedMusicProvider(openAudio, cache), featuredTracks: openAudio.featuredTracks }
      : openAudio } : {}),
  };
}

export function createHttpMusicGateway({ transport, origins, attemptTimeoutMs, cache, canReadJioSaavnLyrics, ...options }: HttpGatewayOptions) {
  return createMusicGateway({
    ...options,
    providers: createHttpMusicProviders({ transport, origins, attemptTimeoutMs, cache, canReadJioSaavnLyrics }),
  });
}
