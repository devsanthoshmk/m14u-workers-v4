import { catalogApi } from '@/services/catalog/apiClient';
import { jioSaavnSearchOrigin } from '@/services/jiosaavn/jiosaavn';
import type { resolveTrack } from '@/lib/modules/resolveTrack';

const appResolver: typeof resolveTrack = async (...args) => {
  const { resolveTrack } = await import('@/lib/modules/resolveTrack');
  return resolveTrack(...args);
};
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import { apiOrigin } from './composition';
import { fail, ok } from './domain';
import type { PlaybackPort } from './ports';

/** Existing application endpoints, evaluated only when the composition root constructs the facade. */
export function appMusicOrigins() {
  const worker = import.meta.env.VITE_JIOSAAVN_WORKER_URL?.trim() || 'https://m14u-api.sanpro.workers.dev';
  return {
    youtube: catalogApi.buildUrl,
    jiosaavnPrimary: apiOrigin(`${jioSaavnSearchOrigin}/api`),
    jiosaavnWorker: apiOrigin(`${worker.replace(/\/+$/, '')}/api/jiosaavn`),
  };
}

export function createAppPlaybackPort(capabilities?: NativeCapabilities, resolver: typeof resolveTrack = appResolver): PlaybackPort {
  return {
    async resolve(ref, signal) {
      const id = ref.provider === 'jiosaavn' ? `jiosaavn:${ref.id}` : ref.id;
      const resolved = await resolver(id, { signal, capabilities });
      signal.throwIfAborted();
      if (resolved.kind === 'native') return ok({ kind: 'native', ref });
      const sources = resolved.data.adaptiveFormats.flatMap(source => {
        if (!source.type.startsWith('audio/')) return [];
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
