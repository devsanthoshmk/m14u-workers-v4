import { catalogApi } from '@/services/catalog/apiClient';
import {
  jioSaavnAudioUrl,
  jioSaavnFallbackAudioUrl,
  jioSaavnSearchOrigin,
  jioSaavnWorkerApiBase,
  jioSaavnWorkerAudioUrl,
} from '@/services/jiosaavn/jiosaavn';
import type { resolveTrack } from '@/lib/modules/resolveTrack';

const appResolver: typeof resolveTrack = async (...args) => {
  const { resolveTrack } = await import('@/lib/modules/resolveTrack');
  return resolveTrack(...args);
};
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import type { TrackItem } from '@/types/music';
import { formatDuration } from '@/utils/format';
import { apiOrigin } from './composition';
import { fail, ok, validId, type Ref, type Song } from './domain';
import type { PlaybackPort } from './ports';

export function toPlayerTrack(song: Song): TrackItem {
  return {
    id: song.ref.provider === 'jiosaavn' ? `jiosaavn:${song.ref.id}` : song.ref.id,
    title: song.name,
    author: song.artists.map(credit => credit.name).join(', '),
    authorId: song.artists[0]?.ref?.id ?? '',
    duration: formatDuration(song.durationSeconds),
    durationSec: song.durationSeconds,
    type: 'song',
    albumId: song.album?.ref?.id,
    img: song.artwork ?? undefined,
    sourceUrl: song.sourceUrl ?? undefined,
    language: song.language ?? undefined,
    ...(song.tags && { tags: [...song.tags] }),
    licenseLabel: song.licenseLabel,
    licenseUrl: song.licenseUrl,
  };
}

export function appSongRef(trackId: string): Ref<'song'> | null {
  const provider = trackId.startsWith('jiosaavn:') ? 'jiosaavn' : trackId.includes(':') ? 'open-audio' : 'youtube';
  const id = provider === 'jiosaavn' ? trackId.slice('jiosaavn:'.length) : trackId;
  return validId(provider, 'song', id) ? { provider, kind: 'song', id } : null;
}

/** Existing application endpoints, evaluated only when the composition root constructs the facade. */
export function appMusicOrigins() {
  return {
    youtube: catalogApi.buildUrl,
    openAudio: catalogApi.buildUrl,
    jiosaavnPrimary: apiOrigin(`${jioSaavnSearchOrigin}/api`),
    jiosaavnWorker: apiOrigin(jioSaavnWorkerApiBase),
  };
}

export function createAppPlaybackPort(capabilities?: NativeCapabilities, resolver: typeof resolveTrack = appResolver): PlaybackPort {
  return {
    async resolve(ref, signal) {
      const id = ref.provider === 'jiosaavn' ? `jiosaavn:${ref.id}` : ref.id;
      const resolved = await resolver(id, { signal, capabilities });
      signal.throwIfAborted();
      if (resolved.kind === 'native') return ok({ kind: 'native', ref });
      const localAudioUrls = import.meta.env.M14U_LOCAL_SERVICES && ref.provider === 'jiosaavn'
        ? [jioSaavnAudioUrl(id), jioSaavnWorkerAudioUrl(id), jioSaavnFallbackAudioUrl(id)]
        : [];
      const sources = resolved.data.adaptiveFormats.flatMap(source => {
        if (!source.type.startsWith('audio/')) return [];
        const localAudioPath = source.url.replace(/\?quality=(96|160|320)$/, '');
        if (source.url.startsWith('/') && localAudioUrls.includes(localAudioPath)) {
          return [{ url: source.url, mimeType: source.type, expiresAtMs: null }];
        }
        let url: URL;
        try { url = new URL(source.url); } catch { return []; }
        if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return [];
        const expire = url.searchParams.get('expire');
        const expiresAtMs = expire && /^\d{1,12}$/.test(expire) ? Number(expire) * 1000 : null;
        return [{ url: source.url, mimeType: source.type, expiresAtMs }];
      });
      return sources.length ? ok({ kind: 'direct', ref, sources }) : fail('unavailable', 'No audio sources available');
    },
  };
}
