# Setup and configuration

## Web development

Use Node.js 22 (22.12 or later) and pnpm. From the repository root:

```bash
cd m14u
pnpm install --frozen-lockfile
pnpm dev
```

Vite serves the web app and its backend adapters on the same host and port. They need access to real upstream services, including JioSaavn's API and audio CDN. Use `pnpm dev --host` to open the same app from another device on the LAN.

| Dev API base | Local adapter |
| --- | --- |
| `/api` | Cloudflare catalog Worker |
| `/__local/vercel/api` | JioSaavn Vercel metadata and audio redirect primary |
| `/api/jiosaavn` | JioSaavn Cloudflare Worker metadata and audio redirect failover |
| `/__local/render/api` | JioSaavn Render byte-range audio relay |

The dev browser uses these paths even when the environment specifies hosted API URLs. Home discovery checks the local Vercel commit (`vite-local`), redirect mode, and discovery capabilities before loading data, with local Worker failover. Render serves audio and version only. All three JioSaavn profiles run inside Vite.

`pnpm preview` serves a built bundle using its configured URLs and release flags. The Android app retains its existing provider configuration, including when using the Vite UI with `pnpm android:update --local`.

Run the project commands in the rest of this guide from `m14u/` unless a section specifies another directory.

Default song search mixes Audius, Openverse's Jamendo music index, and non-premium Free To Use tracks (`MUSIC_CATALOG=open`). When those providers return no tracks, search falls back to Internet Archive CC0 and Public Domain Mark tracks. Set `OPENVERSE_ACCESS_TOKEN` as an optional Worker secret if Openverse rate-limits anonymous Workers egress. Free To Use is subject to its separate [license](https://freetouse.com/license), including creator credit and noncommercial restrictions. Saved Archive and Commons tracks still resolve for playback. Set `MUSIC_CATALOG=archive` for Archive only or `MUSIC_CATALOG=youtube` to restore YouTube search. See the [provider research](research/open-music-api-research.md).

## Build-time environment

Vite exposes `VITE_*` values to client code. Treat them as public, and rebuild after changing them. Use `.env.local` for local overrides or set variables in the build environment. See [`.env.production`](../m14u/.env.production) for the checked-in production API URL.

| Variable | Purpose |
| --- | --- |
| `VITE_API_URL` | Catalog API origin. When unset, the client uses relative `/api` URLs. The packaged Android app needs a reachable API origin because it does not run the Vite middleware. |
| `VITE_JIOSAAVN_API_URL` | Optional override for primary JioSaavn metadata and audio. Defaults to `https://m14u-jiosaavn.vercel.app`. Android uses `JIOSAAVN_AUDIO_ORIGIN` for audio. |
| `VITE_JIOSAAVN_FALLBACK_URL` | Optional override for the Render `/api/audio/:id` audio fallback. Defaults to `https://m14u-jiosaavn.onrender.com`. Android uses `JIOSAAVN_AUDIO_FALLBACK_ORIGIN` for audio fallback. |
| `VITE_JIOSAAVN_WORKER_URL` | Optional override for Cloudflare Worker JioSaavn metadata and audio redirect failover (`${origin}/api/jiosaavn/*`). Defaults to `https://m14u-api.sanpro.workers.dev`. |
| `VITE_JIOSAAVN_DISCOVERY` | Set to `true` after Vercel discovery passes verification and `VITE_JIOSAAVN_VERCEL_COMMIT` is approved. CI passes the repository variable to release builds. |
| `VITE_JIOSAAVN_VERCEL_COMMIT` | Approved commit SHA for the primary Vercel redirect + discovery origin. Required with `VITE_JIOSAAVN_DISCOVERY=true` before enabling Home discovery. CI passes the repository variable to release builds. |
| `VITE_YOUTUBE_JS_RESOLVER` | Compatibility toggle for the foreground YouTube resolver on APKs without native resolver ownership. On by default. |
| `VITE_RESOLVER_MANIFEST_URL`, `VITE_RESOLVER_PUBLIC_KEY` | Enable the optional **v1** foreground Web Worker live resolver. See [signing and setup](LIVE-RESOLVER-SETUP.md#v1-foreground-web-worker-resolver-legacy). |

### Unified JioSaavn service & rollout gate (`JIOSAAVN_MIGRATION_MODE`)

[`m14u/jiosaavn/`](../m14u/jiosaavn/README.md) holds the unified, dependency-free Node (`22.x || 24.x`) JioSaavn core, Vercel `api/` entrypoints, Cloudflare Worker adapter (`core/cloudflare.mjs`), Render HTTP server (`start.mjs`, `web.mjs`), diagnostic tools (`diagnose-saavn.mjs`, `inspect-jiosaavn.mjs`), and offline test suites alongside the legacy deployment roots (`m14u/jiosaavn/jiosaavn-api/` and `m14u/jiosaavn/render/`). See the [JioSaavn repair runbook](../m14u/jiosaavn/docs/REPAIR.md) for cold-start triage.

[`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) gates JioSaavn production deployments through repository variable `JIOSAAVN_MIGRATION_MODE` (via [`scripts/ci/detect-targets.mjs`](../m14u/scripts/ci/detect-targets.mjs)):

| `JIOSAAVN_MIGRATION_MODE` | Vercel target & profile | Render target & profile | Notes |
| --- | --- | --- | --- |
| `prepare` (default) | Disabled (`jiosaavn/jiosaavn-api`, `legacy`) | Disabled (`legacy`) | CI leaves existing deployments in place. |
| `render-cutover` | Disabled (`legacy`) | Enabled (`unified-baseline`) | Operator updates Render settings to `m14u/jiosaavn` before dispatch. |
| `vercel-cutover` | Enabled (`jiosaavn`, `unified-baseline`) | Disabled (`unified-baseline`) | Stages and promotes unified Vercel `m14u/jiosaavn/`. |
| `unified` | Enabled (`jiosaavn`, `unified-baseline`) | Enabled (`unified-baseline`) | Both origins deploy from `m14u/jiosaavn/`; Render runs audio-only by default (`M14U_RENDER_AUDIO_ONLY=false` restores metadata). `verify_profile=discovery` tests `/api/trending`, `/api/browse`, `/api/songs/:id/suggestions`, and discovery track `/api/audio/:id`. |

The table describes CI permissions and target profiles. Before a deployment, cutover, or rollback, check the effective GitHub Actions repository variable `JIOSAAVN_MIGRATION_MODE` and the workflow plan, including any dispatch override. Separately confirm the deployed Vercel alias and Render service settings and serving deploy ID. The checked-in [Render Blueprint](../render.yaml) describes the unified service configuration. Record which origins and profiles were verified before reporting live state.

Manual `workflow_dispatch` accepts `migration_mode` (`inherit` or a non-broadening override) and `verify_profile` (`auto`, `legacy`, `unified-baseline`, `discovery`; `legacy` is rejected when targeting unified JioSaavn). Both `render-cutover` and `vercel-cutover` keep JioSaavn `push` deployments disabled and reject `target: all` or dispatches targeting the closed origin—dispatch explicitly to `target: render` (in `render-cutover`) or `target: vercel` (in `vercel-cutover`). Jobs run `plan` → `validate` → `deploy-vercel` → `deploy-cloudflare` → `deploy-render`; `deploy-cloudflare` requires a successful `deploy-vercel`, and `deploy-render` gates on each of those jobs when it runs. `deploy-vercel`/`deploy-cloudflare`/`deploy-render` each re-check `refs/heads/main` freshness before host mutation. That ordering is what makes Render's audio-only default safe in a full `unified` deploy: metadata failover on the Worker is live and verified before Render stops serving metadata.

The release pipeline requires the offline music gateway suite (`pnpm test:music`) and the backend suites for unified and legacy adapters (`pnpm test:backend`). Runs with a planned production deploy and manual dry runs additionally require `pnpm test:live:smoke`, which checks live normalized search and CDN redirects through the local Vercel and Worker adapters, plus playable byte ranges through the CDN and the Render audio-only relay. If the runner cannot verify upstream behavior, the gate fails before production changes. Host-specific candidate and production checks follow. Test-only changes run offline CI without selecting a deploy target.

**Discovery rollout (`M14U_ENABLE_DISCOVERY=true`):** Unified [`core/vercel.mjs`](../m14u/jiosaavn/core/vercel.mjs) and [`web.mjs`](../m14u/jiosaavn/web.mjs) keep `/api/trending`, `/api/browse`, and Vercel `/api/songs/:id/suggestions` gated off (`404` and omitted from `/api/version` capabilities) until `M14U_ENABLE_DISCOVERY=true` is configured in the origin's runtime environment. Render's `BASE_RENDER_CAPABILITIES` omits `suggestions` (`search`, `audio`, `version`, `albums`, `playlists`, `artists`) because JioSaavn's upstream `webradio.getSong` returns `"No new song found for current radio."` from Render's Singapore region, and audio-only mode (the unified `start.mjs` default, active unless `M14U_RENDER_AUDIO_ONLY=false`) turns off all Render metadata/discovery routes (`AUDIO_RELAY_CAPABILITIES`: `['audio', 'version']`). For browser Home discovery, Vercel requires `VITE_JIOSAAVN_DISCOVERY=true` plus matching `VITE_JIOSAAVN_VERCEL_COMMIT` (`mode: 'redirect'`, `['trending', 'browse', 'suggestions']`), while Cloudflare failover goes to the existing Worker at `/api/jiosaavn/*` (`mode: 'redirect'`), which serves discovery, radio suggestions with same-artist search fallback, and CDN audio redirects. The Worker uses the existing `m14u-api` placement without a guarantee of Indian outbound egress. During rollout, set `M14U_ENABLE_DISCOVERY=true` on Vercel (and Render before audio-only cutover when running `verify_profile=discovery`), dispatch with `verify_profile=discovery`, keep Home on search until the staged Vercel candidate passes verification (including playback from a supported client network when the runner reports a CDN 403), then set `VITE_JIOSAAVN_VERCEL_COMMIT` to the verified production SHA, set `VITE_JIOSAAVN_DISCOVERY=true`, and rebuild/deploy Pages + Worker (`VITE_JIOSAAVN_WORKER_URL`). Render's unified [`start.mjs`](../m14u/jiosaavn/start.mjs) is already audio-only by default (`M14U_RENDER_AUDIO_ONLY !== 'false'`), so no Render variable needs staging; the workflow's `deploy-cloudflare` → `deploy-render` order keeps Render's metadata routes until the Pages + Worker release is live and verified, and `M14U_RENDER_AUDIO_ONLY=false` is the temporary override that brings Render metadata back.

From `m14u/`, run the offline unified tests and local diagnostics without any extra packages:

```bash
node --test jiosaavn/test/*.test.mjs
node jiosaavn/scripts/diagnose-saavn.mjs --local
```

For live incident triage, run `node jiosaavn/scripts/diagnose-saavn.mjs` from `m14u/`.

To run the zero-mock live integration suite against real `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` locally, run from `m14u/`:

```bash
pnpm test:live
```

`pnpm test:live` (`node --test scripts/saavn-live.integration.mjs`) requires outbound network access, needs no UI dev server (`pnpm dev`) or deploy tokens (`VERCEL_TOKEN`, `RENDER_API_KEY`), and spins up ephemeral loopback HTTP listeners for the unified Vercel router and Render server, mounts the Cloudflare Worker adapter (`handleJioSaavnWorker`) for metadata failover checks, and loads web client modules through Vite SSR. It stays strictly separate from offline `pnpm test` and CI's `node:24` read-only `--network none` Docker deployment gates.

### Vercel JioSaavn search & redirect

The legacy Vercel deployment root is [`jiosaavn/jiosaavn-api/`](../m14u/jiosaavn/jiosaavn-api/). At `vercel-cutover` / `unified`, CI deploys [`m14u/jiosaavn/`](../m14u/jiosaavn/README.md) (`Node 24.x`, [`vercel.json`](../m14u/jiosaavn/vercel.json) pinned to `bom1` with `functions["api/dispatch.js"].maxDuration: 15`, wildcard rewrite `{ "source": "/api/:path*", "destination": "/api/dispatch?__m14u_path=:path*" }` routing all `/api/*` paths through the single [`api/dispatch.js`](../m14u/jiosaavn/api/dispatch.js) entrypoint with `extendedCatalog: true`, and `.vercelignore` excluding `test/`, `scripts/`, `docs/`, and legacy `jiosaavn-api/` + `render/`). Both expose **primary** JioSaavn search (`/api/search/songs`, supporting `format=normalized` on unified builds) and primary audio resolution (`/api/audio/:id`, redirecting `302` to `https://aac.saavncdn.com/...`), while unified `api/dispatch.js` also advertises capabilities at `/api/version` and serves `/api/songs`, `/api/songs/:id`, `/api/songs/:id/suggestions`, `/api/songs/:id/lyrics`, `/api/trending`, `/api/browse`, `/api/albums/new`, `/api/playlists/featured`, `/api/radio/stations`, `/api/channels/:id`, `/api/podcasts`, `/api/podcasts/show`, `/api/podcasts/episode`, `/api/search`, `/api/search/{albums,artists,playlists}`, `/api/albums`, `/api/playlists`, and `/api/artists*`. CI's Vercel verification requires the `podcasts` capability and a non-empty `/api/podcasts/show` episode list in addition to the album/catalog checks.

The unified [deployment workflow](../.github/workflows/deploy.yml) runs `node:24` read-only `--network none` Docker container tests, then runs [`scripts/ci/vercel-atomic.mjs`](../m14u/scripts/ci/vercel-atomic.mjs):

1. Inspects the live production pointer via `GET /v4/aliases/{hostname}?teamId=...` (verifying `projectId` and `deploymentId`) and `GET /v13/deployments/{id}?teamId=...`.
2. Stages an immutable production build with `vercel@54.4.1 deploy --cwd <vercel_dir> --prod --skip-domain --yes` (ensure any nested Vercel dashboard Root Directory is cleared before cutting over to `--cwd jiosaavn`).
3. Verifies the staged deployment (using `VERCEL_PROTECTION_BYPASS` only on the staged candidate when protected, never on the public domain or in artifacts) and confirms the production alias has not moved.
4. Promotes via `vercel promote <candidateId>`, polls `/v4/aliases/{hostname}`, and verifies the public domain (`verify-live.mjs`). The candidate-live and rollback-previous checks retry the cache-busted `/api/version` until `data.commit` equals `GITHUB_SHA` (12 attempts, 4s apart) so a public edge still serving the prior revision cannot pass or fail the deploy early. On failure after promotion, runs `vercel rollback <previousId>` and re-verifies the prior profile.

To enable deployments, set repository Actions secrets `VERCEL_TOKEN` (and optional `VERCEL_PROTECTION_BYPASS` if Vercel deployment protection is enabled on staged URLs), and keep Vercel dashboard Git auto-deploy disabled. Automated upstream sync remains disabled.

### Render catalog service

The legacy Render service configuration uses `rootDir: m14u/jiosaavn/render` with `buildCommand: bash build.sh`, `startCommand: node --conditions=production start.mjs`, `healthCheckPath: /healthz`, and `NODE_VERSION: 22.20.0`. At `render-cutover` / `unified`, **before changing Render dashboard/Blueprint settings**, record the live Render deploy ID, profile, and watermark: `pre_config_deploy_id` and `pre_config_profile` (not `none`) are **required on every `render-cutover` `workflow_dispatch` (`target: render`)** (with optional `pre_config_watermark`), regardless of whether updating settings triggers an automatic deploy; then confirm the Render service matches the unified [root Blueprint](../render.yaml), which specifies `rootDir: m14u/jiosaavn`, `buildCommand: node --check start.mjs`, `startCommand: node --conditions=production start.mjs`, `healthCheckPath: /healthz`, and `NODE_VERSION: 22.20.0` (with Blueprint Auto Sync and dashboard auto-deploy off). On both the settings-adoption path and the triggered-deploy path, `render-atomic.mjs` re-verifies `refs/heads/main` freshness and checks effective service settings against the target profile. It reads the service via `GET /v1/services/{serviceId}` and looks up the direct service `NODE_VERSION: 22.20.0` pin through paginated `GET /v1/services/{serviceId}/env-vars`. Missing or mismatched settings leave the cutover unresolved. Set the Node pin directly on the service. [Render service API](https://api-docs.render.com/reference/retrieve-service) · [Render environment-variable API](https://api-docs.render.com/reference/get-env-vars-for-service) · [Node version precedence](https://render.com/docs/node-version). If using a different Render hostname, set `VITE_JIOSAAVN_FALLBACK_URL` and rebuild the website. Deploy the catalog Worker before shipping an APK that requests `catalog=youtube`.

The [deployment workflow](../.github/workflows/deploy.yml) triggers Render deploys via `POST /v1/services/{serviceId}/deploys` with explicit `commitId` (`github.sha`), polls until `live`, and verifies `/healthz`, `/api/version` (on unified profiles), and `/api/audio/:id` `206` byte ranges. Unified [`start.mjs`](../m14u/jiosaavn/start.mjs) runs audio-only by default (`M14U_RENDER_AUDIO_ONLY !== 'false'`), so on non-legacy profiles [`render-atomic.mjs`](../m14u/scripts/ci/render-atomic.mjs) sets `requireRenderAudioOnly` for the candidate-live check: `/api/version` must advertise exactly `['audio', 'version']`, and [`verify-live.mjs`](../m14u/scripts/ci/verify-live.mjs) asserts `404` on `/api/search/songs`, `/api/songs/:id`, and `/api/browse` before the byte-range relay checks. `M14U_RENDER_AUDIO_ONLY=false` is the override that restores metadata routes; with it, the verifier also runs `/api/search/songs`, `HEAD` + CORS `OPTIONS`, and (on `discovery`) `/api/trending` + `/api/browse` with three clean, cache-bypassed anonymous, Hindi, and Tamil controls plus a multilingual sample, per-category playlist click-throughs, and category audio. [`render.yaml`](../render.yaml) still sets only `NODE_VERSION: 22.20.0`, so audio-only is [`start.mjs`](../m14u/jiosaavn/start.mjs)'s default rather than a Blueprint variable. Render rolls back via [`scripts/ci/render-atomic.mjs`](../m14u/scripts/ci/render-atomic.mjs):

- **Artifact rollback & persistent-settings warning:** Rollback calls `POST /v1/services/{serviceId}/rollback` with the prior live `deployId` and polls the **new** returned deploy ID until `live`, then verifies the previous profile. Render reuses the selected artifact and its runtime start/env/health settings for that rollback deploy, **but does not reset persistent dashboard/Blueprint settings (`rootDir`, `buildCommand`, `startCommand`) or auto-deploy flags**. Before the next normal deploy after a rollback across a `rootDir` cutover, restore persistent settings with CI paused and Blueprint Auto Sync off.

Set repository Actions secrets `RENDER_API_KEY` and `RENDER_SERVICE_ID` (and keep dashboard auto-deploy and Blueprint Auto Sync off).

To run the unified Render server locally on Node.js `22.20.0`, run `node --conditions=production jiosaavn/start.mjs` from `m14u/` and probe it with `node jiosaavn/scripts/diagnose-saavn.mjs --live --origin http://127.0.0.1:10000` (for the legacy Render root, use `bash jiosaavn/render/build.sh` then `node --conditions=production jiosaavn/render/start.mjs` and `node --test jiosaavn/render/web.test.mjs`). Set `VITE_JIOSAAVN_FALLBACK_URL=http://localhost:10000` (or `VITE_JIOSAAVN_API_URL=http://localhost:10000` when testing primary) in `.env.local` and restart Vite.

Before retiring the old deployment, verify live search, playback, and seeking on the website. Switch back to Open Audio and check that JioSaavn tracks no longer appear in Search, Home, or Favorites and that the current track and queue remain intact. Verify YouTube search and playback on an Android device.

## Hosting and Android tooling

Deploy `dist/` to Cloudflare Pages (`m14u`) and host the catalog + JioSaavn metadata failover API separately using the Worker in [`wrangler.toml`](../m14u/wrangler.toml) (`m14u-api`, exposing Open Audio/YouTube routes plus `/api/jiosaavn/*` on the existing Worker placement with no India egress guarantee). Check the API origin from the deployed web app and packaged Android WebView.

**GitHub Actions is the single production deployer (disable dashboard auto-deploys):** Disable Cloudflare Workers Builds and Cloudflare Pages Git auto-deploys in the Cloudflare dashboard, and set the repository Actions secrets `CLOUDFLARE_API_TOKEN` (with Workers Scripts Edit, Workers Routes/Assets, and Cloudflare Pages Edit permissions) and `CLOUDFLARE_ACCOUNT_ID`.

When `main` changes under `m14u/web/`, `m14u/public/`, `m14u/jiosaavn/core/`, `m14u/scripts/`, `m14u/wrangler.toml`, `m14u/package.json`, or `m14u/.env.production` (or after `Sync youtubei.js and sign v2 resolver` commits a signed v2 bundle), [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) runs `validate` first (lint, typecheck, offline suites, live JioSaavn smoke, `pnpm build`, and `wrangler deploy --dry-run`), and then runs [`scripts/ci/cloudflare-atomic.mjs`](../m14u/scripts/ci/cloudflare-atomic.mjs):

1. Downloads the immutable Pages artifact by the ID emitted by validation directly into `m14u/dist` (`merge-multiple: true`) and requires `dist/index.html` before deployment, checks main freshness, and captures the live Pages deployment ID and Worker version ID.
2. Uploads the candidate Worker version (`wrangler versions upload`) at 0% traffic, passing `--define process.env.M14U_WORKER_COMMIT_SHA:<GITHUB_SHA>` so `/api/jiosaavn/version` can report the revision it is serving.
3. Reads the exact candidate version ID from the upload’s structured output and checks main freshness again. After both checks pass, it deploys Pages and promotes that Worker version to 100%.
4. Reads the built `dist/index.html` for the expected main `/assets/*.js` path, then runs [`scripts/ci/verify-live.mjs`](../m14u/scripts/ci/verify-live.mjs) (`requireJioSaavnFallback: true`, `expectedPagesBundlePath`, and `expectedWorkerCommit` from [`cloudflare-atomic.mjs`](../m14u/scripts/ci/cloudflare-atomic.mjs)) against `https://m14u.pages.dev` and `https://m14u-api.sanpro.workers.dev`. Because the Pages edge can serve the previous revision for a few seconds, the bundle check retries the cache-busted Pages root (12 attempts, 3s apart) until the served HTML names the built bundle path, then fetches that exact bundle cache-busted and asserts it targets `https://m14u-api.sanpro.workers.dev` and references no retired Worker routes. It also verifies resolver manifests match and that `/api/jiosaavn/version` reports `mode: 'redirect'`, `contractVersion: 1`, the `GITHUB_SHA` commit, and `search`/`trending`/`browse`/`lyrics`/`catalog-search`/`audio`/`suggestions` capabilities (8 cache-busted attempts, 3s apart), then probes `/api/jiosaavn/search/songs` for tracks and `/api/jiosaavn/songs/:id/lyrics` for non-empty text, and sends `HEAD /api/jiosaavn/audio/:id` to verify a `302` to the allowed CDN. Open Audio recommendations may return an empty track array when the live seed has no eligible matches. The catalog tests verify recommendation generation with controlled provider data.
5. **Atomic rollback:** If Worker promotion or live verification fails after Pages or Worker changed, CI automatically rolls back **both** Pages and the Worker to their pre-deploy IDs and fails the run.

[`public/_redirects`](../m14u/public/_redirects) supplies the SPA fallback (`/* /index.html 200`). [`public/_headers`](../m14u/public/_headers) controls caching for `/resolvers/v2/manifest.json` (`no-store, no-cache`) and `/resolvers/v2/*/resolver.js` (`immutable`). On a hosted Pages preview, `/`, `/search?q=lofi`, and an unmatched SPA path returned `200` HTML with `Cache-Control: public, max-age=0, must-revalidate`. The hosted HTML responses in that check omitted `ETag`. A stale chunk at a preview branch alias can still come from the edge cache, so use an uncached request when checking missing-chunk recovery after updating the alias. The uncached missing chunk returned the same revalidating HTML, and the route’s **Reload** button recovered the deep link on the updated build. Keep `/assets/*` free of immutable cache overrides because the SPA fallback can return HTML for those URLs. Set any optional `VITE_*` overrides as repository secrets for the CI build.

After both deployments finish, verify `/api/search?q=Bach`, then use a returned ID in `/api/stream?id=…` and play it in the Pages UI. The Worker returns details and a direct MP3 or Ogg URL; it does not relay audio bytes.

For Android, use JDK 21 and an Android SDK with the compile platform in [`android/variables.gradle`](../m14u/android/variables.gradle) installed. Set your SDK path through Android Studio or `ANDROID_HOME`. Use the checked-in Gradle wrapper via `pnpm android:build`; see [Android build and smoke checks](CAPACITOR.md#build-and-verify).

To enable the native Android resolver in an APK build, set `RESOLVER_V2_PUBLIC_KEYS` and optionally `RESOLVER_V2_MANIFEST_URL` as Gradle properties or environment variables. New APKs default to `https://m14u.pages.dev/resolvers/v2/manifest.json`; Workers Static Assets temporarily mirrors the signed bundle for `v1.3.1` APKs pinned to `workers.dev`. Before releasing, verify that the manifest and bundle at the configured origin match the APK's pinned public keys. See [live resolver setup](LIVE-RESOLVER-SETUP.md#v2-headless-service-resolver-api-26).
