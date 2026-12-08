# JioSaavn

M14U uses three JioSaavn runtime profiles built from one shared core: **Vercel** (Mumbai `bom1`, single wildcard-rewritten [`api/dispatch.js`](../../m14u/jiosaavn/api/dispatch.js)) is primary for metadata and audio (`302` redirect to `https://aac.saavncdn.com/...`), **Cloudflare Worker `m14u-api`** (`workers.dev`, `/api/jiosaavn/*` via [`core/cloudflare.mjs`](../../m14u/jiosaavn/core/cloudflare.mjs)) serves metadata failover on the existing Worker placement (no India egress guarantee), and **Render** serves `/api/audio/:id` byte-range relay fallback. Unified [`start.mjs`](../../m14u/jiosaavn/start.mjs) makes Render audio-only by default (`M14U_RENDER_AUDIO_ONLY !== 'false'`); CI deploys Render only after Pages + Worker verify, and `M14U_RENDER_AUDIO_ONLY=false` is the override that restores Render metadata routes.

For repair workflows, exit codes, and browser capture escalation, start at the [JioSaavn repair playbook](../../m14u/jiosaavn/AGENTS.md) and [`jiosaavn-internals.md`](../../m14u/jiosaavn/docs/jiosaavn-internals.md).

## Unified service (`m14u/jiosaavn/`) vs. `prepare`-phase legacy roots

The repository now includes a single, dependency-free Node (`22.x || 24.x`, ESM) unified service under [`m14u/jiosaavn/`](../../m14u/jiosaavn/README.md):

- **Unified code (`m14u/jiosaavn/`):** [`core/`](../../m14u/jiosaavn/core/) (`client.mjs`, `des.mjs`, `normalize.mjs`, `routes.mjs`, `vercel.mjs`, `cloudflare.mjs` + `cloudflare.d.mts`), [`api/dispatch.js`](../../m14u/jiosaavn/api/dispatch.js) + [`vercel.json`](../../m14u/jiosaavn/vercel.json) (wildcard rewrite `/api/:path*` → `/api/dispatch?__m14u_path=:path*`, `bom1`, `maxDuration: 15`, `extendedCatalog: true`), [`web.mjs`](../../m14u/jiosaavn/web.mjs) & [`start.mjs`](../../m14u/jiosaavn/start.mjs) (Render HTTP server with `M14U_RENDER_AUDIO_ONLY` toggle), [`scripts/`](../../m14u/jiosaavn/scripts/) (`diagnose-saavn.mjs`, `inspect-jiosaavn.mjs`), and [`test/`](../../m14u/jiosaavn/test/).
- **Live legacy roots during `prepare`:** [`jiosaavn/jiosaavn-api/`](../../m14u/jiosaavn/jiosaavn-api/README.md) (Vercel) and [`jiosaavn/render/`](../../m14u/jiosaavn/render/README.md) (Render) remain intact and continue serving production traffic while `JIOSAAVN_MIGRATION_MODE=prepare`. They are retired only after staged Vercel and Render cutover with rollback verification succeed.

## Unified contracts & discovery

- **`GET /api/version`:** Returns `{ success: true, data: { contractVersion: 1, commit, mode: "redirect" | "relay" | "metadata", capabilities } }` with `Cache-Control: no-store`. Legacy builds return `404`.
- **Search & entity decoding (`format=normalized`):** `/api/search/songs` and `/api/songs/:id/suggestions` accept `format=normalized`, returning `meta: { entitiesDecoded: true }` for updated web clients while preserving legacy-compatible payloads for older cached bundles.
- **Song, lyrics, feeds, radio, channels, podcasts & discovery routes:** Unified core serves `/api/songs`, `/api/songs/:id`, `/api/songs/:id/suggestions` (Vercel when `M14U_ENABLE_DISCOVERY=true`), `/api/songs/:id/lyrics` (`lyrics`), `/api/trending` & `/api/browse` (language-filtered via `language` or `languages` CSV, max 3 supported languages such as `hindi`, `tamil`), `/api/albums/new` & `/api/playlists/featured` (`feeds`, paginated `page` `1..1000` & `limit` `1..50`), `/api/radio/stations` (`radio`), `/api/channels/:id` (`channels`), `/api/podcasts`, `/api/podcasts/show`, `/api/podcasts/episode` (`podcasts`), plus `/api/search`, `/api/search/{albums,artists,playlists}` (`catalog-search`), `/api/albums`, `/api/playlists`, and `/api/artists*`.
  - **Lyrics:** `/api/songs/:id/lyrics` resolves the song first and calls `lyrics.getLyrics` with `more_info.lyrics_id` when that is a safe ID, otherwise with the requested song ID. A song whose metadata reports `has_lyrics: 'false'` or blank `lyrics_id` is still probed, so upstream lyrics still return; only the upstream `Something went wrong please try again` failure on such a song maps to `404` (`lyrics not found`). Blank lyrics text also returns `404`.
  - **Podcasts:** `/api/podcasts` maps `content.getBrowseModules` `top_shows.shows` with a derived share token; `/api/podcasts/show?token=…&season=…&page=…&limit=…` and `/api/podcasts/episode?token=…` use `webapi.get` with `type=show` / `type=episode`. Tokens must match `[A-Za-z0-9_,-]{1,64}`, show pagination is bounded (`season` `1..100`, `page` `1..1000`, `limit` `1..50`), and absent shows/seasons/episodes return `404`.
  - **Vercel (`api/dispatch.js`):** Enables `extendedCatalog: true` (`CATALOG_CAPABILITIES`: `catalog-search`, `albums`, `playlists`, `artists`, `lyrics`, `feeds`, `channels`, `radio`, `podcasts`) alongside `search`, `audio`, `version` (and `suggestions`, `trending`, `browse` when `M14U_ENABLE_DISCOVERY=true`).
  - **Cloudflare Worker (`m14u-api` `/api/jiosaavn/*`):** Uses `WORKER_CAPABILITIES` (`search`, `version`, `trending`, `browse`, plus `CATALOG_CAPABILITIES`) with `mode: "metadata"` and `M14U_WORKER_COMMIT_SHA` as its reported commit on the existing Worker placement (no India egress guarantee); omits `audio` and `suggestions`.
  - **Render (`start.mjs` / `web.mjs`):** Retains compatibility routes plus `/healthz` when audio-only is off; [`start.mjs`](../../m14u/jiosaavn/start.mjs) enables `audioOnly: process.env.M14U_RENDER_AUDIO_ONLY !== 'false'`, so the deployed default is `AUDIO_RELAY_CAPABILITIES` (`audio`, `version`) with `404` on every metadata/catalog route. `M14U_RENDER_AUDIO_ONLY=false` returns Render to `BASE_RENDER_CAPABILITIES` etc.; `createWebServer()` used directly defaults to `M14U_RENDER_AUDIO_ONLY === 'true'` (metadata on).
- **Catalog payload validation:** Malformed rows in upstream compatibility result lists, including nested album, playlist, or artist lists, return `502`. Valid empty search results return `200` and absent catalog entities return `404`.
- **Audio wire contract:** Vercel serves `GET`/`HEAD /api/audio/:id` as a `302` to validated `https://aac.saavncdn.com/...` (`bom1`, `maxDuration: 15`); Render proxies `/api/audio/:id` with `200`/`206`/`416`, `Range`/`If-Range` forwarding, `HEAD`, and strong `ETag` preservation.

## Staged rollout & atomic rollback (`JIOSAAVN_MIGRATION_MODE`)

The [unified deploy workflow](../../.github/workflows/deploy.yml) gates JioSaavn production mutations through `JIOSAAVN_MIGRATION_MODE`:

1. `prepare` (default): JioSaavn deploys stay disabled while `jiosaavn-api/` and `render/` continue serving.
2. `render-cutover`: Enables Render deploy with profile `unified-baseline` after updating Render service settings to `rootDir: m14u/jiosaavn`, `buildCommand: node --check start.mjs`, `startCommand: node --conditions=production start.mjs`, and `healthCheckPath: /healthz`. Rollback uses Render `POST /v1/services/{id}/rollback` (artifact restore + new deploy ID polling; does not reset persistent dashboard/Blueprint `rootDir`/`buildCommand`/`startCommand` settings).
3. `vercel-cutover`: Enables unified Vercel deploy (`--cwd jiosaavn`) via staged `vercel@54.4.1 deploy --prod --skip-domain --yes`, `/v4/aliases` + `/v13/deployments` verification, and `vercel promote` / `vercel rollback`.
4. `unified`: Both Vercel and Render deploy from `m14u/jiosaavn/`. The workflow runs `validate` → Vercel → Cloudflare (Pages + Worker) → Render, so Render's audio-only default lands only after `/api/jiosaavn/*` is live. Candidate-live checks wait for `/api/version` commit convergence on Vercel, and for the Worker's `M14U_WORKER_COMMIT_SHA` plus the built Pages bundle path after edge propagation on Cloudflare. Verify the `discovery` profile on production Vercel before approving `VITE_JIOSAAVN_VERCEL_COMMIT` for Home in the Pages build; `M14U_RENDER_AUDIO_ONLY=false` is the temporary override when Render metadata must return. See [Setup](../SETUP.md#unified-jiosaavn-service--rollout-gate-jiosaavn_migration_mode).

## Diagnostics & local checks

From `m14u/`:

```bash
node --test jiosaavn/test/*.test.mjs
node jiosaavn/scripts/diagnose-saavn.mjs --local
node jiosaavn/scripts/diagnose-saavn.mjs
```

Offline suites prove route contracts with fixtures only. `pnpm test:live` exercises search, trending, browse, suggestions, catalog, and audio, but not `/api/songs/:id/lyrics` or `/api/podcasts*`. CI covers live Worker lyrics with one fixed song ID and Vercel's `podcasts` capability plus a `/api/podcasts/show` episode list; independent production checks also exercised podcast routes and positive and negative lyrics cases. See [`jiosaavn-internals.md`](../../m14u/jiosaavn/docs/jiosaavn-internals.md).

## App and Worker callers

- The [JioSaavn app modules](../../m14u/web/src/services/jiosaavn/README.md) call Vercel first and fail over to Worker `m14u-api` (`/api/jiosaavn/*`) for metadata (search, trending, browse, lyrics) and to Render (`/api/audio/:id`) for audio playback, check `/version` capabilities before requesting `trending`, `browse`, or `suggestions` (Vercel only), and handle queue refills (`recommendSaavnTracks` + `startSaavnQueue`) and Android fallback.
- The [catalog Worker](../../m14u/web/src/backend/README.md) (`worker.ts`) mounts `/api/jiosaavn/*` via [`core/cloudflare.mjs`](../../m14u/jiosaavn/core/cloudflare.mjs) (`handleJioSaavnWorker`, metadata-only).

See [Setup](../SETUP.md) for origin variables, Render/Vercel provider settings, and CI secrets.
