import { isNative } from '@/lib/utils/platform';
import { useCatalogStore } from '@/stores/catalogStore';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';

export type CatalogSearchRoute =
  | { kind: 'android-jiosaavn-fallback'; triggerRecoveryProbe: () => void }
  | { kind: 'android-youtube' }
  | { kind: 'web-jiosaavn' }
  | { kind: 'web-open-audio' };

export function resolveCatalogSearchRoute(): CatalogSearchRoute {
  if (isNative()) {
    const fallback = useSaavnFallbackStore.getState();
    if (fallback.enabled && fallback.mode === 'jiosaavn-fallback') {
      return {
        kind: 'android-jiosaavn-fallback',
        triggerRecoveryProbe: () => {
          void fallback.maybeProbeRecovery();
        },
      };
    }
    return { kind: 'android-youtube' };
  }

  return useCatalogStore.getState().provider === 'jiosaavn'
    ? { kind: 'web-jiosaavn' }
    : { kind: 'web-open-audio' };
}
