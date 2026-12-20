# Catalog Worker

This folder implements the Cloudflare catalog Worker (`m14u-api` in [`wrangler.toml`](../../../wrangler.toml)) and the local Vite dev middleware. It returns normalized catalog metadata and open-track stream URLs; it never relays audio bytes. The shared client that calls these routes lives in [`web/src/services/catalog/`](../services/catalog/README.md).

## Entry points and deployment coupling

- [`worker.ts`](worker.ts): Production Cloudflare Worker entry point. Routes `/api/jiosaavn/*` to [`handleJioSaavnWorker`](../../../jiosaavn/core/cloudflare.mjs) (`mode: 'redirect'`, `originProfile: 'cloudflare'`, `WORKER_CAPABILITIES`), strips `/api/` or `/` from other request paths, enforces deadlines and cache headers through [`providerBudget.ts`](providerBudget.ts), and delegates Open Audio / YouTube routes to [`catalogRoutes.ts`](catalogRoutes.ts).
- [`localAdapter.ts`](localAdapter.ts): Vite dev middleware calling `worker.fetch` for `/api/*` with `MUSIC_CATALOG` defaulting to `'open'`. [`localServices.mjs`](localServices.mjs) mounts the Vercel handler and Render audio-only HTTP handler at their [dev API paths](../../../../docs/SETUP.md#web-development). It hands the relay the original request and response so the relay owns byte ranges, backpressure, and disconnects.
- **Resolver static assets:** [`wrangler.toml`](../../../wrangler.toml) runs `node scripts/stage-resolver-assets.mjs` to bundle `./dist-worker-assets` via Workers Static Assets (`/resolvers/v2/*`, temporarily mirroring the signed resolver for `v1.3.1` APKs while new APKs fetch from Pages). The Worker only serves those signed assets statically without invoking `worker.ts`; Android executes them natively.
- **Provider groups:**
  - [`open/`](open/openCatalog.ts): Open Audio (`openCatalog.ts`, `archiveCatalog.ts`, `musicSearchFilter.ts`) for Audius, Openverse-Jamendo, Free To Use, Internet Archive, and Wikimedia Commons. Openverse calls send an identifying `User-Agent` header and an optional `OPENVERSE_ACCESS_TOKEN` bearer token.
  - [`youtube/`](youtube/utils.ts): Innertube and YouTube handlers (`utils.ts`, `getSearch.ts`, `getSearchSuggestions.ts`, `getUpNext.ts`, `getAlbum.ts`, `getArtist.ts`, `getChannel.ts`, `getPlaylist.ts`, `getGallery.ts`, `getSubFeed.ts`). These handlers import `youtubei.js/cf-worker` with per-request sessions (`enable_session_cache: false`) so Worker bundles avoid the browser shim.
- **JioSaavn metadata and audio failover:** The [primary Vercel service and Render audio fallback](../../../jiosaavn/README.md) are deployed separately, while `worker.ts` mounts `/api/jiosaavn/*` via [`jiosaavn/core/cloudflare.mjs`](../../../jiosaavn/core/cloudflare.mjs) (`handleJioSaavnWorker`) for metadata failover (`search`, `version`, `audio`, `trending`, `browse`, `suggestions`, `catalog-search`, `albums`, `playlists`, `artists`, `lyrics`, `feeds`, `channels`, `radio`, `podcasts`) on `m14u-api`'s existing `workers.dev` placement and route (no India egress guarantee). `GET` and `HEAD /api/jiosaavn/audio/:id` probe the CDN before returning a `302` to its validated URL. Browser JioSaavn queue refills live in client service [`services/music/saavnDiscovery.ts`](../services/music/saavnDiscovery.ts) (`recommendSaavnTracks`), calling Worker `/api/search` (`catalog=youtube&f=song`) and `/api/up-next` only when JioSaavn radio and direct artist search yield zero tracks. [`.github/workflows/deploy.yml`](../../../../.github/workflows/deploy.yml) deploys Pages and the Worker together atomically (verifying the built Pages bundle path after edge propagation plus `/api/jiosaavn/version` `mode: 'redirect'`, `contractVersion: 1`, `GITHUB_SHA` commit, and `/api/jiosaavn/search/songs` + `/api/jiosaavn/songs/:id/lyrics` when `requireJioSaavnFallback: true`, with automatic rollback if either deployment or live contract verification fails) so the client and Worker cannot drift out of sync.

## Routes (`catalogRoutes.ts`)

Both `/api/<route>` and `/<route>` map to `CATALOG_ROUTES`:

- **YouTube Music charts:** `music/charts` accepts an uppercase two-letter `region` and defaults to `ZZ` (Global). The response is `{ region, playlists }` with playlist `id`, `name`, `img`, and `type: "playlist"`. The chart handler browses `FEmusic_charts` with the requested region, returns the official video and language playlist entries in shelf order, and strips the `VL` browse prefix for playlist traversal. The response uses `Cache-Control: no-store`. It contains playlists, while ranked tracks, where available, are read through playlist traversal.
- **Search, discovery, and stream resolution:**
  - `search` (`?q=...`, optional `f`, `catalog=youtube`) -> [`openCatalog.ts`](open/openCatalog.ts) (`MUSIC_CATALOG=open`) or [`archiveCatalog.ts`](open/archiveCatalog.ts) (`MUSIC_CATALOG=archive`) for unfiltered/song queries; [`getSearch.ts`](youtube/getSearch.ts) (YouTube/Innertube) for `catalog=youtube` or non-song filters. When `MUSIC_CATALOG=open` yields no tracks from Audius, Openverse, or Free To Use (including when a provider fails), `searchOpen` falls back to [`searchArchive`](open/archiveCatalog.ts).
  - `search-suggestions` (`?q=...`, `music=true`, `catalog=youtube`) -> Open/Archive suggestions or [`getSearchSuggestions.ts`](youtube/getSearchSuggestions.ts).
  - `search-discovery` (`?catalog=youtube`) -> curated pool of 10 verified CC tracks across Free To Use, Audius, Internet Archive netlabels, and Openverse in `open` mode (empty for `catalog=youtube`). If any lookup fails, it returns the remaining tracks with `Cache-Control: no-store`. Open Audio song rows carry source tags when available.
  - `open-recommendations` (`?id=...`) -> Audius / Openverse–Jamendo queue recommendations. Other valid Open Audio references, including long Internet Archive IDs, return an empty list.
  - `stream` (`?id=...`) -> `resolveOpen` for `audius:`, `openverse:`, `freetouse:`, `archive:`, and `commons:` track IDs (`Cache-Control: no-store`).
  - `up-next` (`?id=<11-char YouTube ID>`) calls [`getUpNext.ts`](youtube/getUpNext.ts). Results carry their original YouTube IDs. Web JioSaavn [discovery and queue recommendations](../services/music/saavnDiscovery.ts) use it.
- **Browse and compatibility routes** (a handler's presence does not imply an active UI screen for every route):
  - `album`, `artist`, `channel`, `gallery`, `playlist` (`?id=...`, `all=true`) -> Innertube browse handlers used by [`web/src/lib/stores/list.ts`](../lib/stores/list.ts) and legacy links. `getChannel.ts` validates `UC...` channel IDs (`400` on malformed IDs or `INVALID_ARGUMENT` browse errors), browses via `MWEB`, skips `getVideos()` when a channel lacks a `videos` tab to read initial tab videos instead, and maps `RichItem`, `GridVideo`, `Video`, and `CompactVideo` nodes. `getPlaylist.ts` uses `yt.music.getPlaylist` (`YTMUSIC`) with an `MWEB` `/browse` fallback. Both handlers map missing channels and playlists to HTTP `404` (`TrackNotFound`).
  - `subfeed` (`?id=...`) -> compatibility handler ([`getSubFeed.ts`](youtube/getSubFeed.ts)).
- **JioSaavn failover (`/api/jiosaavn/*`):**
  - Forwarded by `worker.ts` to [`jiosaavn/core/cloudflare.mjs`](../../../jiosaavn/core/cloudflare.mjs) (`mode: 'redirect'`, `WORKER_CAPABILITIES`, rewriting `/api/jiosaavn/<path>` → `/api/<path>`) on the same `m14u-api` Worker and route, with no new deployment target. Serves `version`, `search/songs`, `songs*` (including `/lyrics`), `trending`, `browse`, `albums/new`, `playlists/featured`, `radio/stations`, `channels/:id`, `podcasts*`, and compatibility catalog routes plus the probed `audio/:id` redirect.
  - `/api/jiosaavn/songs/:id/suggestions` prefers native JioSaavn radio and falls back to searching for the seed artist when radio is empty or unavailable. It reports `meta.suggestionSource` as `radio` or `artist-search`.
  - `/api/jiosaavn/songs/:id/lyrics` probes `lyrics.getLyrics` with `lyrics_id` or the song ID even when song metadata says `has_lyrics: 'false'`; only its specific upstream failure maps to `404`. `/api/jiosaavn/podcasts`, `/podcasts/show`, and `/podcasts/episode` reuse `content.getBrowseModules` `top_shows` and `webapi.get` `type=show`/`type=episode`.

## Paged YouTube routes

`GET /api/music/song?id=<11-character video ID>` returns ordinary song/video metadata for direct lookup, without audio formats or editorial enrichment. It uses YouTube oEmbed for title, uploader and artwork; duration and music-artist identity remain unknown. The author is marked as an uploader rather than a credited performer.

| GET route | Required query parameters | Items |
| --- | --- | --- |
| `/api/music/search` | `q` (up to 160 characters), `f=song\|artist\|album\|playlist` | Filtered YouTube Music items. Playlist results use the playlist ID without its browse prefix. |
| `/api/music/playlist` | `id` (YouTube playlist ID) | YouTube Music tracks in playlist order, including duplicate occurrences, and a `playlist` object with ID, name and artwork. |
| `/api/music/artist-songs` | `id` (YouTube artist browse ID) | Songs from the artist's all-songs shelf when available. |

These routes select YouTube regardless of `MUSIC_CATALOG`. Optional `hl` and `gl` set the YouTube language and country (defaults `en` and `US`). To advance, repeat the same query or ID, filter and locale and set `cursor` to the last response's `nextCursor`. The existing `/api/search`, `/api/playlist` and `/api/artist` routes keep their current contracts.

Each response includes `items`, `pageCount` (the number of items returned), `nextCursor` (string or null), `total` (null or `{ value, accuracy, scope }`), and `completeness`:

- `partial` means another source page is available, including when every row on the current page was filtered out.
- `complete` means the selected source has exhausted its continuation.
- `unknown` means exhaustion could not be established, for example when only the artist's featured songs were available or YouTube returned a repeated continuation.

When YouTube Music supplies a usable English playlist track count, the response reports `accuracy: 'estimated'` and `scope: 'provider'` on each page. The count can include unavailable rows. Search totals and unrecognized track counts are null. The Worker can omit unavailable or unsupported playlist rows, so page counts describe the returned items.

Cursors carry a public anonymous YouTube continuation and visitor context. They are unsigned and validated as untrusted input. They bind to the route and request parameters, expire after 30 minutes, and allow up to 100 pages. Invalid, expired, and mismatched cursors produce HTTP 400. A follow-up fetches one YouTube Music continuation from a fixed upstream path using a fresh Innertube client. Playlist cursors also carry bounded display metadata, optional author, and the provider count so a continuation can return playlist details in the same response. Cursors issued by the previous YouTube WEB playlist routes require restarting from the first page. The routes use `Cache-Control: no-store`.

## Verify and docs

- Run `pnpm test:catalog` to verify Worker routes and Open Audio filtering/recommendations with mocked upstreams.
- Run `pnpm test:ui` for Vite adapter, browser origin, and failover coverage with offline fixtures.
- Canonical docs: [Catalog metadata](../../../../docs/ARCHITECTURE.md#catalog-metadata), [Hosting and Android tooling](../../../../docs/SETUP.md#hosting-and-android-tooling), [System guide](../../../../docs/README.md).

Opt-in music song rows preserve the complete linked `artists` array (`id`, `name`, `role`) alongside the first-credit compatibility fields. Provider names are retained without synthetic suffixes; legacy endpoints keep their existing mapper.


## Album track snapshots

`/api/album?id=…&trackContract=gateway-v1` adds `tracksComplete`, `tracksRowsOmitted`, and optional song artwork to the existing YouTube album response. The flag lets playlist import distinguish complete track snapshots from truncated or unmappable rows. The legacy response without the flag retains its prior shape. The paged `/api/music/playlist` route includes `rowsOmitted: true` when a non-continuation row could not be mapped to a song. Clients still receive the page cursor for browsing.
