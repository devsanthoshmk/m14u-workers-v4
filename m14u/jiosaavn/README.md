# Unified JioSaavn API (`m14u/jiosaavn/`)

Repository-owned, dependency-free Node (`22.x || 24.x`, ESM) service serving three runtime profiles from one shared core: the **Vercel** Mumbai (`bom1`) redirect + extended-catalog origin (`302` to `https://aac.saavncdn.com/...`), the **Cloudflare Worker** metadata and audio redirect failover (`core/cloudflare.mjs`, mounted at `/api/jiosaavn/*` on the existing `m14u-api` Worker), and the **Render** byte-range audio relay & compatibility catalog origin (audio-only by default through `start.mjs`; `M14U_RENDER_AUDIO_ONLY=false` restores metadata routes).

For repair workflows, exit codes, and browser capture escalation, start at [`AGENTS.md`](AGENTS.md).

## Unified layout

- [`core/`](core/) — shared upstream client (`client.mjs`), pure-JS DES-ECB decryption & strict CDN allowlist (`des.mjs`), legacy + normalized response normalizers (`normalize.mjs`), unified origin-aware router (`routes.mjs`), Vercel adapter (`vercel.mjs`), and Cloudflare Worker adapter (`cloudflare.mjs` + `cloudflare.d.mts`, exposing `handleJioSaavnWorker` with `mode: 'redirect'`, `originProfile: 'cloudflare'`, `WORKER_CAPABILITIES`, and `M14U_WORKER_COMMIT_SHA` as the reported `commit` that CI defines during `wrangler versions upload`).
- [`api/dispatch.js`](api/dispatch.js) — single wildcard-rewritten Vercel serverless entrypoint (`extendedCatalog: true`) configured by [`vercel.json`](vercel.json) (`bom1`, `functions["api/dispatch.js"].maxDuration: 15`, `rewrites: [{ "source": "/api/:path*", "destination": "/api/dispatch?__m14u_path=:path*" }]`; `.vercelignore` excludes tests/scripts/docs/legacy folders).
- [`web.mjs`](web.mjs) & [`start.mjs`](start.mjs) — Render HTTP server (`node:http`) with `/healthz`, streaming byte-range `/api/audio/:id` relay (`206`, `If-Range`, `416`, `HEAD`), `M14U_RENDER_AUDIO_ONLY` audio-only toggle (`AUDIO_RELAY_CAPABILITIES = ['audio', 'version']`; [`start.mjs`](start.mjs) enables audio-only by default unless `M14U_RENDER_AUDIO_ONLY=false`, while `createWebServer()` defaults to `M14U_RENDER_AUDIO_ONLY === 'true'`), and optional static `dist` mode.
- [`scripts/`](scripts/) — zero-dependency diagnostic CLI ([`diagnose-saavn.mjs`](scripts/diagnose-saavn.mjs)) and isolated optional Playwright capture helper ([`inspect-jiosaavn.mjs`](scripts/inspect-jiosaavn.mjs), with its own isolated [`scripts/package.json`](scripts/package.json) and `package-lock.json`).
- [`docs/`](docs/) — empirically verified [`jiosaavn-internals.md`](docs/jiosaavn-internals.md) and fallback [`playwright-cli-skill.md`](docs/playwright-cli-skill.md).
- [`test/`](test/) — offline unit & loopback integration suites (`core.test.mjs`, `vercel.test.mjs`, `render.test.mjs`, `scripts.test.mjs`).

## Local run & verification commands

From `m14u/`:

```bash
# Run all unit tests offline (core, Vercel, Render, scripts)
node --test jiosaavn/test/*.test.mjs

# Run deterministic offline diagnostics (DES vectors + Vercel in-process + Render loopback)
node jiosaavn/scripts/diagnose-saavn.mjs --local

# Run bounded live diagnostics across api.php, CDN, Vercel, and Render
node jiosaavn/scripts/diagnose-saavn.mjs

# Run live diagnostics against a started local origin (or add --live)
node jiosaavn/scripts/diagnose-saavn.mjs --live --origin http://127.0.0.1:10000

# Run the zero-mock live integration suite (requires network; separate from offline pnpm test)
pnpm test:live

# Start the unified Render server locally on PORT || 10000
node --conditions=production jiosaavn/start.mjs
```

From `m14u/jiosaavn/`, drop the leading `jiosaavn/` prefix (e.g., `node --test test/*.test.mjs`, `node --conditions=production start.mjs`; run `pnpm test:live` from `m14u/`).

`pnpm test:backend` runs the offline unified and legacy adapters together. `pnpm test:live:smoke` is the pre-deploy gate for live Vercel and Worker search/redirects, CDN byte ranges, and the Render audio-only relay.

Use the [repair runbook](docs/REPAIR.md) for diagnostic exit codes, upstream incident triage, and browser evidence.

### Zero-mock live integration (`pnpm test:live`)

Alongside `node jiosaavn/scripts/diagnose-saavn.mjs --live`, `pnpm test:live` (`node --test scripts/saavn-live.integration.mjs` via [`../scripts/saavn-live.integration.mjs`](../scripts/saavn-live.integration.mjs)) tests the unified Vercel router, Cloudflare Worker failover handler, Render server, and Vite SSR web discovery clients (including Vercel → Worker metadata failover) against live `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` without mocks, UI dev servers, or deploy tokens:

- **Expected evidence:** All 6 discovery categories (`trending`, `featuredPlaylist`, `chart`, `mood`, `genre`, `suggestions`), CDN `206` byte-range requests with matching strong `ETag` (and Render range relay), regional & `urdu` language controls, `channel.getDetails` browse enrichment, and catalog routes (`/api/songs`, `/api/albums`, `/api/playlists`, `/api/artists`, `/api/search/*`). The suite does not exercise `/api/songs/:id/lyrics` or `/api/podcasts*`; CI covers Worker lyrics with one fixed song ID and Vercel's `podcasts` capability plus a `/api/podcasts/show` episode probe, and independent production checks covered additional lyrics and podcast cases.
- **Triage (`[LIVE_EVIDENCE_UNAVAILABLE]` vs. contract failure):** `[LIVE_EVIDENCE_UNAVAILABLE]` indicates a blocked vantage or upstream throttling (e.g., Akamai `403` / `errors.edgesuite.net` or `429` rate limits) rather than a code defect; see [`AGENTS.md`](AGENTS.md) for escalation rules. Schema, DES, header, or client normalization errors fail as contract regressions.

## Route profiles & upstream payload validation

- **Extended catalog, feeds, radio, channels & podcasts (`CATALOG_CAPABILITIES`):** `catalog-search` (`/api/search`, `/api/search/{albums,artists,playlists}`), `albums` (`/api/albums`), `playlists` (`/api/playlists`), `artists` (`/api/artists*`), `lyrics` (`/api/songs/:id/lyrics`), `feeds` (`/api/albums/new`, `/api/playlists/featured` with `page` `1..1000` and `limit` `1..50`), `channels` (`/api/channels/:id`), `radio` (`/api/radio/stations`, normalizing `{ id, name, image, type: 'radio_station' }` with `more_info.query` fallback when `id` is blank), and `podcasts` (`/api/podcasts` from `content.getBrowseModules` `top_shows.shows`; `/api/podcasts/show` and `/api/podcasts/episode` via `webapi.get` `type=show`/`type=episode`, with `[A-Za-z0-9_,-]{1,64}` share tokens and bounded `season` `1..100` / `page` `1..1000` / `limit` `1..50`). Enabled on Vercel (`api/dispatch.js` sets `extendedCatalog: true`) and Cloudflare Worker (`WORKER_CAPABILITIES = ['search', 'audio', 'version', ...DISCOVERY_CAPABILITIES, ...CATALOG_CAPABILITIES]`, running on `m14u-api`'s existing `workers.dev` placement with no India egress guarantee).
- **Lyrics probing (`/api/songs/:id/lyrics`):** The route resolves song metadata first, then calls `lyrics.getLyrics` with `more_info.lyrics_id` when it is a safe ID and otherwise with the requested song ID, so `has_lyrics: 'false'` or a blank `lyrics_id` does not suppress the upstream probe. Only the upstream `Something went wrong please try again` failure on a song without `has_lyrics: 'true'` maps to `404`; blank lyrics text also returns `404`.
- **Worker song suggestions:** `GET /api/jiosaavn/songs/:id/suggestions` uses native JioSaavn radio first and returns `meta.suggestionSource: "radio"` when it finds tracks. Empty or unavailable radio triggers a seed lookup and a search for songs credited to the seed artist. That path returns `meta.suggestionSource: "artist-search"` and excludes the seed, duplicate IDs and titles, and tracks with conflicting requested languages.
- **Render compatibility vs. audio-only (`M14U_RENDER_AUDIO_ONLY`):** When audio-only is off (`createWebServer()` default unless `M14U_RENDER_AUDIO_ONLY=true`, or `start.mjs` with `M14U_RENDER_AUDIO_ONLY=false`), Render retains legacy compatibility routes (`search`, `audio`, `version`, `albums`, `playlists`, `artists`; `/api/songs/:id/suggestions` stays omitted from `BASE_RENDER_CAPABILITIES` and returns `404` because upstream `webradio.getSong` returns `"No new song found for current radio."` from Render's Singapore egress IP). When audio-only is active (`start.mjs` default when `M14U_RENDER_AUDIO_ONLY !== 'false'`; `deploy-render` gates on `deploy-cloudflare` whenever that job runs, so a full `unified` deploy verifies Pages + Worker first), Render uses `AUDIO_RELAY_CAPABILITIES` (`audio`, `version`), the candidate-live check requires exactly that capability set, and all metadata/catalog routes return `404`. `M14U_RENDER_AUDIO_ONLY=false` restores metadata routes for debugging or rollback.
- **Audio quality:** All unified audio adapters accept `quality=96|160|320` for exact bitrate selection. Omitted quality retains best-first playback. See the [audio quality contract](../../docs/jiosaavn/README.md#audio-quality-selection).
- **Catalog pagination:** Playlist details preserve JioSaavn's `list_count` in `data.songCount`, including zero. Playlist details, typed search, and artist song and album lists report the returned row count and continuation in `meta.pagination`. See the [catalog pagination contract](../../docs/jiosaavn/README.md#catalog-pagination).
- **Validation rules:** A malformed entity row in a result or nested catalog list returns `502`. A valid empty search returns `200` with empty results. A missing catalog entity, a song without lyrics on `/api/songs/:id/lyrics`, an invalid podcast token (`400`), and an absent podcast show/season/episode (`404`) all fail explicitly. See [upstream internals](docs/jiosaavn-internals.md) for the limits of the live language evidence and which lyrics/podcast payloads are still unverified.

## Legacy-folder cutover status

The legacy roots [`jiosaavn-api/`](jiosaavn-api/README.md) (Vercel) and [`render/`](render/README.md) (Render) remain temporarily alongside the unified implementation during staged production cutover:

1. **Unified code ready locally:** `core/`, `api/`, `web.mjs`, `start.mjs`, `scripts/`, `docs/`, and `test/` implement and test the unified contract.
2. **Transitional retention:** `jiosaavn-api/` and `render/` are kept intact until CI selectors, Render (`rootDir: m14u/jiosaavn`, `node --conditions=production start.mjs`), and Vercel (`--cwd jiosaavn`) complete staged cutover and rollback verification.
3. **Post-cutover cleanup:** Once both production origins serve the unified release with verified rollback targets, remove `jiosaavn-api/` and `render/`.

Opt-in typed search (`pagination=gateway-v1`) uses at most 40 rows per upstream page, including oversized accepted requests; see the [effective pagination window](../../docs/jiosaavn/README.md#catalog-pagination).
