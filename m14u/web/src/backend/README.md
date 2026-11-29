# Catalog Worker

This folder implements the Cloudflare catalog Worker (`m14u-api` in [`wrangler.toml`](../../../wrangler.toml)) and the local Vite dev middleware. It returns normalized catalog metadata and open-track stream URLs; it never relays audio bytes. The shared client that calls these routes lives in [`web/src/services/catalog/`](../services/catalog/README.md).

## Entry points and deployment coupling

- [`worker.ts`](worker.ts): Production Cloudflare Worker entry point. Strips `/api/` or `/` from request paths, enforces deadlines and cache headers through [`providerBudget.ts`](providerBudget.ts), and delegates to [`catalogRoutes.ts`](catalogRoutes.ts).
- [`localAdapter.ts`](localAdapter.ts): Vite dev middleware mounted by `vite.config.ts` for `/api/*` requests, calling the same `worker.fetch` handler with `MUSIC_CATALOG` defaulting to `'open'`.
- **Resolver static assets:** [`wrangler.toml`](../../../wrangler.toml) runs `node scripts/stage-resolver-assets.mjs` to bundle `./dist-worker-assets` via Workers Static Assets (`/resolvers/v2/*` for Android's headless resolver). The Worker only serves those signed assets; Android executes them natively.
- **JioSaavn split:** Primary JioSaavn search ([`jiosaavn-api/`](../../../jiosaavn-api/README.md)) and audio relay ([`render/`](../../../render/README.md)) are deployed separately (see the [JioSaavn guide](../../../docs/jiosaavn/README.md)). Only [`saavnRecommendations.ts`](saavnRecommendations.ts) lives here to compute web JioSaavn queue refills from Worker YouTube Music metadata and Vercel/Render search lookups.

## Routes (`catalogRoutes.ts`)

Both `/api/<route>` and `/<route>` map to `CATALOG_ROUTES`:

- **Search, discovery, and stream resolution:**
  - `search` (`?q=...`, optional `f`, `catalog=youtube`) -> [`openCatalog.ts`](openCatalog.ts) (`MUSIC_CATALOG=open`) or [`archiveCatalog.ts`](archiveCatalog.ts) (`MUSIC_CATALOG=archive`) for unfiltered/song queries; [`getSearch.ts`](getSearch.ts) (YouTube/Innertube) for `catalog=youtube` or non-song filters.
  - `search-suggestions` (`?q=...`, `music=true`, `catalog=youtube`) -> Open/Archive suggestions or [`getSearchSuggestions.ts`](getSearchSuggestions.ts).
  - `search-discovery` (`?catalog=youtube`) -> featured Open Audio tracks in `open` mode (empty for `catalog=youtube`).
  - `open-recommendations` (`?id=...`) -> Audius / Openverse–Jamendo queue recommendations.
  - `saavn-recommendations` (`?id=...&title=...&artist=...&exclude=...`) -> [`saavnRecommendations.ts`](saavnRecommendations.ts).
  - `stream` (`?id=...`) -> `resolveOpen` for `audius:`, `openverse:`, `freetouse:`, `archive:`, and `commons:` track IDs (`Cache-Control: no-store`).
  - `up-next` (`?id=<11-char YouTube ID>`) calls [`getUpNext.ts`](getUpNext.ts). Web JioSaavn [discovery](../services/jiosaavn/saavnDiscovery.ts) and [recommendations](saavnRecommendations.ts) use it.
- **Browse and compatibility routes** (a handler's presence does not imply an active UI screen for every route):
  - `album`, `artist`, `channel`, `gallery`, `playlist` (`?id=...`, `all=true`) -> Innertube browse handlers used by [`web/src/lib/stores/list.ts`](../lib/stores/list.ts) and legacy links.
  - `similar` (`?title=...&artist=...&limit=...`, optional `LASTFM_API_KEY`) and `subfeed` (`?id=...`) -> compatibility handlers ([`getSimilar.ts`](getSimilar.ts), [`getSubFeed.ts`](getSubFeed.ts)).
  - Outside this Worker, [`netlify/edge-functions/search-suggestions.ts`](../../../netlify/edge-functions/search-suggestions.ts) still serves `/search-suggestions` for Netlify edge compatibility.

## Verify and docs

- Run `pnpm test:catalog` to verify Worker routes, Open Audio filtering/recommendations, and JioSaavn recommendations with mocked upstreams.
- Canonical docs: [Catalog metadata](../../../docs/ARCHITECTURE.md#catalog-metadata), [Hosting and Android tooling](../../../docs/SETUP.md#hosting-and-android-tooling), [System guide](../../../docs/README.md).
