# JioSaavn

M14U uses three JioSaavn runtime profiles built from one shared core: **Vercel** (Mumbai `bom1`, single wildcard-rewritten [`api/dispatch.js`](../../m14u/jiosaavn/api/dispatch.js)) is primary for metadata and audio (`302` redirect to `https://aac.saavncdn.com/...`), **Cloudflare Worker `m14u-api`** (`workers.dev`, `/api/jiosaavn/*` via [`core/cloudflare.mjs`](../../m14u/jiosaavn/core/cloudflare.mjs)) serves metadata and audio redirect failover on the existing Worker placement (no India egress guarantee), and **Render** serves `/api/audio/:id` byte-range relay fallback. Unified [`start.mjs`](../../m14u/jiosaavn/start.mjs) makes Render audio-only by default (`M14U_RENDER_AUDIO_ONLY !== 'false'`); CI deploys Render only after Pages + Worker verify, and `M14U_RENDER_AUDIO_ONLY=false` is the override that restores Render metadata routes.

For repair workflows, exit codes, and browser capture escalation, start at the [JioSaavn repair runbook](../../m14u/jiosaavn/docs/REPAIR.md) and [`jiosaavn-internals.md`](../../m14u/jiosaavn/docs/jiosaavn-internals.md).

## Unified service and legacy deployment roots

The repository now includes a single, dependency-free Node (`22.x || 24.x`, ESM) unified service under [`m14u/jiosaavn/`](../../m14u/jiosaavn/README.md):

- **Unified code (`m14u/jiosaavn/`):** [`core/`](../../m14u/jiosaavn/core/) (`client.mjs`, `des.mjs`, `normalize.mjs`, `routes.mjs`, `vercel.mjs`, `cloudflare.mjs` + `cloudflare.d.mts`), [`api/dispatch.js`](../../m14u/jiosaavn/api/dispatch.js) + [`vercel.json`](../../m14u/jiosaavn/vercel.json) (wildcard rewrite `/api/:path*` → `/api/dispatch?__m14u_path=:path*`, `bom1`, `maxDuration: 15`, `extendedCatalog: true`), [`web.mjs`](../../m14u/jiosaavn/web.mjs) & [`start.mjs`](../../m14u/jiosaavn/start.mjs) (Render HTTP server with `M14U_RENDER_AUDIO_ONLY` toggle), [`scripts/`](../../m14u/jiosaavn/scripts/) (`diagnose-saavn.mjs`, `inspect-jiosaavn.mjs`), and [`test/`](../../m14u/jiosaavn/test/).
- **Legacy roots:** [Vercel](../../m14u/jiosaavn/jiosaavn-api/README.md) and [Render](../../m14u/jiosaavn/render/README.md) support the legacy deployment profiles. Follow the [rollout checks in Setup](../SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode) to confirm the effective gate and serving revisions.

## Unified contracts & discovery

- **`GET /api/version`:** Returns `{ success: true, data: { contractVersion: 1, commit, mode: "redirect" | "relay" | "metadata", capabilities } }` with `Cache-Control: no-store`. Legacy builds return `404`.
- **Search & entity decoding (`format=normalized`):** `/api/search/songs` and `/api/songs/:id/suggestions` accept `format=normalized`, returning `meta.entitiesDecoded: true` for updated web clients while preserving legacy-compatible payloads for older cached bundles. `/api/search/songs` and `/api/search/{albums,artists,playlists}` also accept `language` or `languages` CSV (up to 3 supported languages) and forward it as `Cookie: L=` upstream.
- **Song, lyrics, feeds, radio, channels, podcasts & discovery routes:** Unified core serves `/api/songs`, `/api/songs/:id`, `/api/songs/:id/suggestions` (Worker and Vercel with `M14U_ENABLE_DISCOVERY=true`), `/api/songs/:id/lyrics` (`lyrics`), `/api/trending` & `/api/browse` (language-filtered via `language` or `languages` CSV, max 3 supported languages such as `hindi`, `tamil`), `/api/albums/new` & `/api/playlists/featured` (`feeds`, paginated `page` `1..1000` & `limit` `1..50`), `/api/radio/stations` (`radio`), `/api/channels/:id` (`channels`), `/api/podcasts`, `/api/podcasts/show`, `/api/podcasts/episode` (`podcasts`), plus `/api/search`, `/api/search/{albums,artists,playlists}` (`catalog-search`), `/api/albums`, `/api/playlists`, and `/api/artists*`.
  - **Lyrics:** `/api/songs/:id/lyrics` resolves the song first and calls `lyrics.getLyrics` with `more_info.lyrics_id` when that is a safe ID, otherwise with the requested song ID. A song whose metadata reports `has_lyrics: 'false'` or blank `lyrics_id` is still probed, so upstream lyrics still return; only the upstream `Something went wrong please try again` failure on such a song maps to `404` (`lyrics not found`). Blank lyrics text also returns `404`.
  - **Podcasts:** `/api/podcasts` maps `content.getBrowseModules` `top_shows.shows` with a derived share token; `/api/podcasts/show?token=…&season=…&page=…&limit=…` and `/api/podcasts/episode?token=…` use `webapi.get` with `type=show` / `type=episode`. Tokens must match `[A-Za-z0-9_,-]{1,64}`, show pagination is bounded (`season` `1..100`, `page` `1..1000`, `limit` `1..50`), and absent shows/seasons/episodes return `404`.
  - **Vercel (`api/dispatch.js`):** Enables `extendedCatalog: true` (`CATALOG_CAPABILITIES`: `catalog-search`, `albums`, `playlists`, `artists`, `lyrics`, `feeds`, `channels`, `radio`, `podcasts`) alongside `search`, `audio`, `version` (and `suggestions`, `trending`, `browse` when `M14U_ENABLE_DISCOVERY=true`).
  - **Cloudflare Worker (`m14u-api` `/api/jiosaavn/*`):** Uses `WORKER_CAPABILITIES` (`search`, `audio`, `version`, plus discovery and catalog capabilities) with `mode: "redirect"` and `M14U_WORKER_COMMIT_SHA` as its reported commit on the existing Worker placement. Its suggestions route returns native radio songs or falls back to searching for the seed artist and reports `meta.suggestionSource` as `radio` or `artist-search`. Artist search excludes the seed and merges duplicate titles that differ only by punctuation, spacing, or a trailing film credit.
  - **Render (`start.mjs` / `web.mjs`):** Retains compatibility routes plus `/healthz` when audio-only is off; [`start.mjs`](../../m14u/jiosaavn/start.mjs) enables `audioOnly: process.env.M14U_RENDER_AUDIO_ONLY !== 'false'`, so the deployed default is `AUDIO_RELAY_CAPABILITIES` (`audio`, `version`) with `404` on every metadata/catalog route. `M14U_RENDER_AUDIO_ONLY=false` returns Render to `BASE_RENDER_CAPABILITIES` etc.; `createWebServer()` used directly defaults to `M14U_RENDER_AUDIO_ONLY === 'true'` (metadata on).
- **Catalog payload validation:** Invalid search parameters return `400` before contacting JioSaavn. Valid empty search results return `200` and recognized absent catalog entities return `404`. Malformed rows in upstream compatibility result lists, including nested album, playlist, or artist lists, return `502`. An upstream timeout during song search returns `504`. The app can try the Worker after a primary origin failure; a valid empty search completes the request.
- **Audio wire contract:** Vercel serves `GET`/`HEAD /api/audio/:id` as a `302` to validated `https://aac.saavncdn.com/...` (`bom1`, `maxDuration: 15`). The Worker serves the same probed redirect at `/api/jiosaavn/audio/:id`. Render proxies `/api/audio/:id` with `200`/`206`/`416`, `Range`/`If-Range` forwarding, `HEAD`, and strong `ETag` preservation.

## Catalog pagination

Playlist details, typed search (`/api/search/{songs,albums,artists,playlists}`), and the artist song and album lists (`/api/artists/:id/{songs,albums}`) include `meta.pagination` in both response formats. Playlist details use the same contract for ID and share-link lookups. Existing search and artist `data.total` and search `data.start` retain their legacy values and types. Use the pagination total for new consumers.

| Field | Meaning |
| --- | --- |
| `page` | Effective request page, defaulting to `0`. Accepted values are `0..1000`. |
| `limit` | Effective request limit for playlists and typed search. Artist lists have an upstream-controlled page size and report `null`. |
| `returnedCount` | Number of entries in this response after route normalization and slicing. |
| `total` | Provider-reported nonnegative integer, including `0`, or `null` when unavailable. Playlist details expose the same total in `data.songCount`. |
| `hasMore` | Boolean when the total and page window or the upstream artist `last_page` flag establish continuation. Otherwise `null`. |
| `nextPage` | The next accepted request page if continuation is known or possible. `null` at the end or when the request page bound is reached. |

Opt-in typed search (`pagination=gateway-v1`) accepts requested limits through 100 but clamps the effective upstream window to 40 rows to avoid skipped results at the provider cap. `meta.pagination.limit` reports the effective window; playlist limits are independent. Requests without this opt-in keep their legacy limit and offset semantics, including continuation after an upgrade.

Keep the same query, limit, and sort when following `nextPage`. Typed search and playlist details treat pages `0` and `1` as the first page. Their first continuation is `2`. Typed search routes preserve `meta.pagination.page: 0` when `page` is omitted or `0`, pass `p >= 1` upstream so JioSaavn does not compute negative `start` offsets, and clamp any negative upstream `start` value to `0`. Artist song and album lists advance from `0` to `1`. A non-null `nextPage` with `hasMore: null` lets the client probe for another page.

## Audio quality selection

Omit `quality` to use the default best-first order. For a typical track, the server checks 320 kbps and 160 kbps when JioSaavn advertises `320kbps` or `160kbps` (live `song.getDetails` omits the `160kbps` flag on some tracks that still have `_160.mp4` on the CDN), then falls back to the original file, usually 96 kbps.

Pass an exact bitrate in kbps with `?quality=96`, `?quality=160`, or `?quality=320`. All three origins honor it:

| Origin | Example path | Success |
| --- | --- | --- |
| Vercel | `/api/audio/aRZbUYD7?quality=96` | `302` to JioSaavn’s CDN |
| Cloudflare Worker | `/api/jiosaavn/audio/aRZbUYD7?quality=96` | `302` to JioSaavn’s CDN |
| Render | `/api/audio/aRZbUYD7?quality=96` | `200` audio or `206` for a valid range |

The `/version` response advertises `data.audioQualities` on audio-enabled origins. This lists supported request values. Availability varies by track. Invalid, empty, or repeated quality values return `400`. An unavailable bitrate in song metadata returns `404`. If the CDN cannot serve the selected file, existing upstream error handling applies. Explicit requests never silently change bitrate.

In M14U, choose Audio Quality in Settings or open the Stereo Audio control in Now Playing while JioSaavn is active. Auto is the default. The browser tries its audio origins at the requested bitrate, then tries Auto if those loads fail. The app keeps the saved preference for the next track. YouTube and Open Audio use their own stream selection.

A client can use buffer depth, stalls, or measured throughput to pick the next bitrate. To recover from an origin or playback failure at the same bitrate, keep the query parameter and try the next origin. Vercel and the Worker may point to the same CDN, while Render relays the bytes. To change bitrate, load the new URL and seek to the saved **playback time**. Each bitrate is a different file, so do not carry byte offsets or `If-Range` validators across a bitrate switch.

Successful redirect responses and Render `200`/`206` responses include `X-Audio-Quality`. Browser fetches that follow a cross-origin redirect see the final CDN response. Clients using an explicit bitrate can use their requested value to track the selection.

## Staged rollout & atomic rollback (`JIOSAAVN_MIGRATION_MODE`)

The [unified deploy workflow](../../.github/workflows/deploy.yml) gates JioSaavn production mutations through `JIOSAAVN_MIGRATION_MODE`:

1. `prepare` (default): CI disables JioSaavn production deploys and leaves existing deployments in place.
2. `render-cutover`: Enables Render deploy with profile `unified-baseline` after updating Render service settings to `rootDir: m14u/jiosaavn`, `buildCommand: node --check start.mjs`, `startCommand: node --conditions=production start.mjs`, and `healthCheckPath: /healthz`. Rollback uses Render `POST /v1/services/{id}/rollback` (artifact restore + new deploy ID polling; does not reset persistent dashboard/Blueprint `rootDir`/`buildCommand`/`startCommand` settings).
3. `vercel-cutover`: Enables unified Vercel deploy (`--cwd jiosaavn`) via staged `vercel@54.4.1 deploy --prod --skip-domain --yes`, `/v4/aliases` + `/v13/deployments` verification, and `vercel promote` / `vercel rollback`.
4. `unified`: Both Vercel and Render deploy from `m14u/jiosaavn/`. The workflow runs `validate` → Vercel → Cloudflare (Pages + Worker) → Render, so Render's audio-only default lands only after `/api/jiosaavn/*` is live. Candidate-live checks wait for `/api/version` commit convergence on Vercel, and for the Worker's `M14U_WORKER_COMMIT_SHA` plus the built Pages bundle path after edge propagation on Cloudflare. Verify the `discovery` profile on production Vercel before approving `VITE_JIOSAAVN_VERCEL_COMMIT` for Home in the Pages build; `M14U_RENDER_AUDIO_ONLY=false` is the temporary override when Render metadata must return. See [Setup](../SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode).

## Diagnostics & local checks

For the browser UI, [`pnpm dev`](../SETUP.md#web-development) mounts all three profiles on the Vite server. The adapters use the real JioSaavn API and CDN.

From `m14u/`:

```bash
node --test jiosaavn/test/*.test.mjs
node jiosaavn/scripts/diagnose-saavn.mjs --local
node jiosaavn/scripts/diagnose-saavn.mjs
```

Run `pnpm test:backend` for offline route contracts. The deployment workflow requires `pnpm test:live:smoke` for live normalized search and playback through the local Vercel, Worker, and Render audio-only adapters. The full `pnpm test:live` suite also exercises trending, browse, suggestions, catalog, and the discovery client. Deployed-origin checks cover live Worker lyrics and Vercel's `podcasts` capability plus a `/api/podcasts/show` episode list. Independent production checks exercised additional podcast routes and positive and negative lyrics cases. See [`jiosaavn-internals.md`](../../m14u/jiosaavn/docs/jiosaavn-internals.md).

## App and Worker callers

- The [JioSaavn app modules](../../m14u/web/src/services/jiosaavn/README.md) call Vercel first and fail over to Worker `m14u-api` (`/api/jiosaavn/*`) for metadata (search, trending, browse, suggestions, lyrics) and browser audio redirects, with Render (`/api/audio/:id`) as the final browser audio fallback, check `/version` capabilities before requesting `trending`, `browse`, or `suggestions`, and handle queue refills (`recommendSaavnTracks` + `startSaavnQueue`) and Android fallback.
- The [catalog Worker](../../m14u/web/src/backend/README.md) (`worker.ts`) mounts `/api/jiosaavn/*` via [`core/cloudflare.mjs`](../../m14u/jiosaavn/core/cloudflare.mjs) (`handleJioSaavnWorker`, metadata and audio redirects).

See [Setup](../SETUP.md) for origin variables, Render/Vercel provider settings, and CI secrets.
