# Shared catalog client

This folder owns catalog requests and search routing for the browser and Android WebView. The search and list stores call the [application gateway facade](../music/README.md#application-entry-points). The Explore client maps typed search results, applies language ranking, and manages nonblocking enrichment. The [catalog Worker](../../backend/README.md) handles those requests. The [JioSaavn adapter](../jiosaavn/README.md) talks to its own services for search and audio.

## Worker client vs direct JioSaavn calls

- [`apiClient.ts`](apiClient.ts) (`catalogApi`, `requestCatalogJson`, `buildCatalogApiUrl`) is the shared HTTP client for the Cloudflare Worker's `/api/*` endpoints. It prefixes paths with `API_BASE_URL` (`VITE_API_URL` in [`web/src/utils/constants.ts`](../../utils/constants.ts)), defaulting to relative `/api/*` for same-origin hosting. The [Vite dev browser](../../../../../docs/SETUP.md#web-development) always uses relative `/api/*`.
- **What goes through `catalogApi`:** Open Audio and YouTube `search` / `search-suggestions`, `search-discovery`, `open-recommendations`, `stream`, `up-next`, and list endpoints (`album`, `artist`, `playlist`, `channel`, `gallery`) called by [`web/src/lib/stores/list.ts`](../../lib/stores/list.ts).
- JioSaavn search and queue refills call [Vercel primary and Cloudflare Worker `/api/jiosaavn/*` metadata failover](../../../../../docs/jiosaavn/README.md) via `searchJioSaavn` (`jiosaavn.ts`), browser audio playback tries `jioSaavnAudioUrl` (Vercel), `jioSaavnWorkerAudioUrl` (Cloudflare), then `jioSaavnFallbackAudioUrl` (Render), and discovery/refills call the Worker's YouTube Music endpoints (`/api/search?q=...&catalog=youtube&f=song` and `/api/up-next`) only when needed.

## Modules

- [`policy.ts`](policy.ts) exports `resolveCatalogSearchRoute`. [`catalogRuntime.ts`](catalogRuntime.ts) reads runtime preferences and sends them to [`catalogRoute.ts`](catalogRoute.ts), which selects one of four routes.
  - `android-jiosaavn-fallback` — native F3 outage fallback (`useSaavnFallbackStore`) selects the same typed JioSaavn adapter as web and triggers a recovery probe.
  - `android-youtube` — Android default routes to `catalogApi` with `catalog=youtube`.
  - `web-jiosaavn` — web default (`useCatalogStore`) searches JioSaavn directly and runs optional parallel discovery.
  - `web-open-audio` — web Open Audio (`useCatalogStore`) searches the Worker's `MUSIC_CATALOG=open` catalog.
- [`search.ts`](search.ts) (`createCatalogSearchClient`): Executes the captured gateway route, forwards optional `languages` on typed search requests, applies `rankSongsByLanguage`, awaits primary results first, and starts nonblocking `enrichSaavnSearch` (`saavnDiscovery.ts`) on `web-jiosaavn` song searches only when the first page has fewer than 5 songs, reporting enrichment pending or settled status via `onEnrichmentStateChange`.
- [`types.ts`](types.ts) & [`index.ts`](index.ts): Shared search client types and barrel exports.

## Explore pages

`appMusic.explore` returns ranked `items`, `nextCursor`, and `completeness`. Typed search forwards the requested `locale`, `languages`, and `cursor` to the gateway. Use `loadNext(signal)` when present to reuse the same gateway, query, filter, and locale. The cursor stays opaque to callers. Typed YouTube search applies the locale. The blended YouTube route returns its existing mixed results in one response. Suggestions use a separate request and the existing provider endpoints.

The store uses the first listening language as the default search locale, forwards all selected listening languages for provider search, and ranks each page using all selected languages. The first JioSaavn song page starts nonblocking YouTube discovery only when primary results are empty or have fewer than 5 songs. Load more appends new rows in page order, keeps existing rows on failure, and retries from the same cursor.

## Main callers and docs

- Start at the [search store](../../lib/stores/search.ts), [list store](../../lib/stores/list.ts), or [JioSaavn app modules](../jiosaavn/README.md) to trace callers.
- Canonical docs: [Catalog metadata](../../../../../docs/ARCHITECTURE.md#catalog-metadata), [System guide](../../../../../docs/README.md).
