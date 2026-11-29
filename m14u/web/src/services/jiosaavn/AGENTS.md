# JioSaavn client services

- Keep `jiosaavn.ts` (`searchJioSaavn`, `jioSaavnAudioUrl`, `jioSaavnFallbackAudioUrl`) blocked when `isNative()` is true unless `{ allowNative: true }` is explicitly passed (`saavnFallback.ts`, F3 outage-mode `catalog/search.ts`, and `getStreamData.ts` when `useSaavnFallbackStore.getState().enabled` is true).
- Keep `searchJioSaavn` (`GET /api/search/songs`) and `jioSaavnAudioUrl` / `jioSaavnFallbackAudioUrl` (`/api/audio/:id`) failing over from Vercel (`VITE_JIOSAAVN_API_URL`) to Render (`VITE_JIOSAAVN_FALLBACK_URL`), validating raw IDs (`/^[\w-]{1,64}$/`).
- Keep `saavnDiscovery.ts` enrichment non-blocking, and keep `saavnQueue.ts` refill sessions scoped to `queueId` and `useCatalogStore` provider `'jiosaavn'` (canceling on queue replacement or catalog switch) while deduplicating across both track IDs and normalized song identity keys.
- In `saavnFallback.ts`, preserve `useSaavnFallbackStore.getState()`, strict F1 matching in `findConfidentSaavnMatch` (symmetric qualifiers, normalized title, non-generic artist overlap, `<= 15s` duration difference), the F3 3-distinct-failure / 5-minute circuit breaker, single-flight recovery probing (`3m -> 6m -> 10m`), and `configureSaavnFallbackForTest` / `resetSaavnFallbackDepsForTest`.
- Verify changes with `pnpm typecheck`, `pnpm test:ui`, and `pnpm lint`.
