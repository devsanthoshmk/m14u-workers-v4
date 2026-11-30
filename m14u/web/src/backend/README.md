# Catalog Worker

This folder implements the Cloudflare catalog Worker (`m14u-api` in [`wrangler.toml`](../../../wrangler.toml)) and the local Vite dev middleware. It returns normalized catalog metadata and open-track stream URLs; it never relays audio bytes. The shared client that calls these routes lives in [`web/src/services/catalog/`](../services/catalog/README.md).

## Entry points and deployment coupling

- [`worker.ts`](worker.ts): Production Cloudflare Worker entry point. Strips `/api/` or `/` from request paths, enforces deadlines and cache headers through [`providerBudget.ts`](providerBudget.ts), and delegates to [`catalogRoutes.ts`](catalogRoutes.ts).
- [`localAdapter.ts`](localAdapter.ts): Vite dev middleware mounted by `vite.config.ts` for `/api/*` requests, calling the same `worker.fetch` handler with `MUSIC_CATALOG` defaulting to `'open'`.
- **Resolver static assets:** [`wrangler.toml`](../../../wrangler.toml) runs `node scripts/stage-resolver-assets.mjs` to bundle `./dist-worker-assets` via Workers Static Assets (`/resolvers/v2/*`, temporarily mirroring the signed resolver for `v1.3.1` APKs while new APKs fetch from Pages). The Worker only serves those signed assets statically without invoking `worker.ts`; Android executes them natively.
- **Provider groups:**
  - [`open/`](open/openCatalog.ts): Open Audio (`openCatalog.ts`, `archiveCatalog.ts`, `musicSearchFilter.ts`) for Audius, Openverse–Jamendo, Free To Use, Internet Archive, and Wikimedia Commons.
  - [`youtube/`](youtube/utils.ts): Innertube / YouTube & Last.fm handlers (`utils.ts`, `getSearch.ts`, `getSearchSuggestions.ts`, `getUpNext.ts`, `getAlbum.ts`, `getArtist.ts`, `getChannel.ts`, `getPlaylist.ts`, `getGallery.ts`, `getSubFeed.ts`, `getSimilar.ts`).
- **JioSaavn split:** The [primary Vercel service and Render fallback](../../../jiosaavn/README.md) are deployed separately, and browser JioSaavn queue refills live in client service [`services/jiosaavn/saavnDiscovery.ts`](../services/jiosaavn/saavnDiscovery.ts) (`recommendSaavnTracks`), calling Worker `/api/search` (`catalog=youtube&f=song`) and `/api/up-next` only when direct JioSaavn artist search returns fewer than 8 tracks. Because Pages and Workers auto-deploy independently from `main`, deploy Pages first and wait for it to finish before deploying a Worker without `/api/saavn-recommendations` (already-open browser tabs from before the Pages deploy will still hit `404` on `/api/saavn-recommendations` until reloaded).

## Routes (`catalogRoutes.ts`)

Both `/api/<route>` and `/<route>` map to `CATALOG_ROUTES`:

- **Search, discovery, and stream resolution:**
  - `search` (`?q=...`, optional `f`, `catalog=youtube`) -> [`openCatalog.ts`](open/openCatalog.ts) (`MUSIC_CATALOG=open`) or [`archiveCatalog.ts`](open/archiveCatalog.ts) (`MUSIC_CATALOG=archive`) for unfiltered/song queries; [`getSearch.ts`](youtube/getSearch.ts) (YouTube/Innertube) for `catalog=youtube` or non-song filters.
  - `search-suggestions` (`?q=...`, `music=true`, `catalog=youtube`) -> Open/Archive suggestions or [`getSearchSuggestions.ts`](youtube/getSearchSuggestions.ts).
  - `search-discovery` (`?catalog=youtube`) -> featured Open Audio tracks in `open` mode (empty for `catalog=youtube`).
  - `open-recommendations` (`?id=...`) -> Audius / Openverse–Jamendo queue recommendations.
  - `stream` (`?id=...`) -> `resolveOpen` for `audius:`, `openverse:`, `freetouse:`, `archive:`, and `commons:` track IDs (`Cache-Control: no-store`).
  - `up-next` (`?id=<11-char YouTube ID>`) calls [`getUpNext.ts`](youtube/getUpNext.ts). Web JioSaavn [discovery and queue recommendations](../services/jiosaavn/saavnDiscovery.ts) use it.
- **Browse and compatibility routes** (a handler's presence does not imply an active UI screen for every route):
  - `album`, `artist`, `channel`, `gallery`, `playlist` (`?id=...`, `all=true`) -> Innertube browse handlers used by [`web/src/lib/stores/list.ts`](../lib/stores/list.ts) and legacy links.
  - `similar` (`?title=...&artist=...&limit=...`, optional `LASTFM_API_KEY`) and `subfeed` (`?id=...`) -> compatibility handlers ([`getSimilar.ts`](youtube/getSimilar.ts), [`getSubFeed.ts`](youtube/getSubFeed.ts)).

## Verify and docs

- Run `pnpm test:catalog` to verify Worker routes and Open Audio filtering/recommendations with mocked upstreams.
- Canonical docs: [Catalog metadata](../../../../docs/ARCHITECTURE.md#catalog-metadata), [Hosting and Android tooling](../../../../docs/SETUP.md#hosting-and-android-tooling), [System guide](../../../../docs/README.md).
