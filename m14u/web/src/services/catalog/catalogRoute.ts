export type CatalogSearchRoute =
  | { kind: 'android-jiosaavn-fallback'; triggerRecoveryProbe: () => void }
  | { kind: 'android-youtube' }
  | { kind: 'web-jiosaavn' }
  | { kind: 'web-open-audio' };

type CatalogPreference =
  | { catalog: 'youtube'; fallbackProbe?: () => void }
  | { catalog: 'jiosaavn' | 'open' };

export function selectCatalogSearchRoute(preference: CatalogPreference): CatalogSearchRoute {
  if (preference.catalog === 'youtube') {
    return preference.fallbackProbe
      ? { kind: 'android-jiosaavn-fallback', triggerRecoveryProbe: preference.fallbackProbe }
      : { kind: 'android-youtube' };
  }
  return preference.catalog === 'jiosaavn' ? { kind: 'web-jiosaavn' } : { kind: 'web-open-audio' };
}
