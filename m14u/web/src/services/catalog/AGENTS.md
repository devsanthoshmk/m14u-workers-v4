# Catalog client

- Implement retrieval adapters behind the [application gateway facade](../music/README.md#application-entry-points). Use [`apiClient.ts`](apiClient.ts) for Worker requests. Keep dev browser catalog requests relative and leave Android on its configured endpoint. Keep direct JioSaavn search and audio in [the provider adapter](../jiosaavn/jiosaavn.ts).
- Keep provider selection in [`catalogRoute.ts`](catalogRoute.ts) and platform detection in [`catalogRuntime.ts`](catalogRuntime.ts). Android uses the YouTube catalog by default and routes to JioSaavn with `{ allowNative: true }` when F3 is active.
- Keep [`search.ts`](search.ts) cancellation-safe (`signal.throwIfAborted()` after async steps) and ensure `web-jiosaavn` enrichment never blocks or replaces primary search results.
- Read [Catalog metadata](../../../../../docs/ARCHITECTURE.md#catalog-metadata) before changing route contracts or fallback policy. Verify changes with `pnpm typecheck`, `pnpm lint`, and `pnpm test:ui`.
