import { isNative } from '@/lib/utils/platform';
import { useCatalogStore } from '@/stores/catalogStore';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import { selectCatalogSearchRoute, type CatalogSearchRoute } from './catalogRoute';

export function resolveCatalogSearchRoute(): CatalogSearchRoute {
  if (isNative()) {
    const fallback = useSaavnFallbackStore.getState();
    const fallbackProbe = fallback.enabled && fallback.mode === 'jiosaavn-fallback'
      ? () => { void fallback.maybeProbeRecovery(); }
      : undefined;
    return selectCatalogSearchRoute({ catalog: 'youtube', fallbackProbe });
  }

  const catalog = useCatalogStore.getState().provider === 'jiosaavn' ? 'jiosaavn' : 'open';
  return selectCatalogSearchRoute({ catalog });
}
