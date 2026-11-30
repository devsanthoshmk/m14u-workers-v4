# Catalog stores

- Covers `search.ts` (`useSearchStore`) and `list.ts` (`useListStore`, loading albums, artists, playlists, channels, and galleries). Separate loading, cancellation, and result state from provider requests and payload mapping.
- Search and suggestion requests have separate cancellation lanes. Clear and catalog changes invalidate both; guard writes after body parsing and on errors so stale responses cannot repopulate the store. Android requests `catalog=youtube` by default, switching to `searchJioSaavn(..., { allowNative: true })` when `useSaavnFallbackStore` opens F3 `'jiosaavn-fallback'` mode (`services/catalog/policy.ts`).
