# Setup and configuration

## Web development

Use Node.js 22 (22.12 or later) and pnpm. From the repository root:

```bash
cd m14u
pnpm install --frozen-lockfile
pnpm dev
```

Vite’s dev middleware handles relative `/api` calls by default. It still needs access to upstream services. `pnpm preview` serves a built bundle and does not mount the dev API middleware.

Run the project commands in the rest of this guide from `m14u/` unless a section specifies another directory.

Default song search mixes Audius, Openverse's Jamendo music index, and non-premium Free To Use tracks (`MUSIC_CATALOG=open`). Free To Use is subject to its separate [license](https://freetouse.com/license), including creator credit and noncommercial restrictions. Saved Archive and Commons tracks still resolve for playback. Set `MUSIC_CATALOG=archive` for Archive only or `MUSIC_CATALOG=youtube` to restore YouTube search. See the [provider research](research/open-music-api-research.md).

## Build-time environment

Vite exposes `VITE_*` values to client code. Treat them as public, and rebuild after changing them. Use `.env.local` for local overrides or set variables in the build environment. See [`.env.production`](../m14u/.env.production) for the checked-in production API URL.

| Variable | Purpose |
| --- | --- |
| `VITE_API_URL` | Catalog API origin. When unset, the client uses relative `/api` URLs. The packaged Android app needs a reachable API origin because it does not run the Vite middleware. |
| `VITE_JIOSAAVN_API_URL` | Optional override for primary JioSaavn search and audio. Defaults to `https://m14u-jiosaavn.vercel.app`. Android uses `JIOSAAVN_AUDIO_ORIGIN` for audio. |
| `VITE_JIOSAAVN_FALLBACK_URL` | Optional override for the Render search and audio fallback. Defaults to `https://m14u-jiosaavn.onrender.com`. Android uses `JIOSAAVN_AUDIO_FALLBACK_ORIGIN` for audio fallback. |
| `VITE_YOUTUBE_JS_RESOLVER` | Compatibility toggle for the foreground YouTube resolver on APKs without native resolver ownership. On by default. |
| `VITE_RESOLVER_MANIFEST_URL`, `VITE_RESOLVER_PUBLIC_KEY` | Enable the optional **v1** foreground Web Worker live resolver. See [signing and setup](LIVE-RESOLVER-SETUP.md#v1-foreground-web-worker-resolver-legacy). |

### Vercel JioSaavn search

The [`jiosaavn/jiosaavn-api/`](../m14u/jiosaavn/jiosaavn-api/) directory is deployed as a standalone Vercel project. It is the **primary** origin for both JioSaavn search (`/api/search/songs`) and JioSaavn audio (`/api/audio/:id`, redirecting `302` to `https://aac.saavncdn.com/...`). The website and Android fallback try Vercel first and fail over to Render if primary search or audio fails or times out.

The unified [deployment workflow](../.github/workflows/deploy.yml) runs on `main` pushes under `m14u/jiosaavn/jiosaavn-api/` (and via `workflow_dispatch` with `target: all` or `vercel`). It tests the adapter, captures the previous production deployment, deploys to Vercel, and verifies live search and `/api/audio/:id` (automatically rolling back to the previous deployment if verification fails). Automated upstream sync is disabled (`sync-upstream.sh` remains available for manual updates if needed). It deliberately does not publish other upstream routes, including the unrestricted media proxy. To enable deployments, set the repository Actions secret `VERCEL_TOKEN` with access to the project, and keep Vercel dashboard Git auto-deploy disabled so GitHub Actions is the sole deployer.

### Render catalog service

Deploy the same repository on Render with root directory `m14u/jiosaavn/render`, build command `bash build.sh`, start command `node --conditions=production start.mjs`, and health check `/healthz`. See the [root Render Blueprint](../render.yaml), which sets `autoDeployTrigger: off` so Render deployments are driven by GitHub Actions instead of independent dashboard auto-deploys. If using a different Render hostname, set `VITE_JIOSAAVN_FALLBACK_URL` and rebuild the website. Deploy the catalog Worker before shipping an APK that requests `catalog=youtube`.

The [deployment workflow](../.github/workflows/deploy.yml) triggers Render deploys on `main` pushes under `m14u/jiosaavn/render/` or `render.yaml` (and via `workflow_dispatch` with `target: render`), polls until `live`, verifies `/healthz`, `/api/search/songs`, CORS `OPTIONS`, and `/api/audio/:id` `206` byte ranges, and rolls back to the previous live commit if post-deploy checks fail. Set the repository Actions secrets `RENDER_API_KEY` and `RENDER_SERVICE_ID` (and disable auto-deploy in the Render dashboard).

To run Render locally, use Node.js 22.20.0 (the deployed version), run `bash jiosaavn/render/build.sh`, then `node --conditions=production jiosaavn/render/start.mjs`. Set `VITE_JIOSAAVN_API_URL=http://localhost:10000` in `.env.local` and restart Vite. Check `/healthz`; `node --test jiosaavn/render/web.test.mjs` exercises search forwarding, CORS preflight, and audio range handling with mocks.

Before retiring the old deployment, verify live search, playback, and seeking on the website. Switch back to Open Audio and check that JioSaavn tracks no longer appear in Search, Home, or Favorites and that the current track and queue remain intact. Verify YouTube search and playback on an Android device.

## Hosting and Android tooling

Deploy `dist/` to Cloudflare Pages (`m14u`) and host the metadata API separately using the Worker in [`wrangler.toml`](../m14u/wrangler.toml) (`m14u-api`). Check the API origin from the deployed web app and packaged Android WebView.

**GitHub Actions is the single production deployer (disable dashboard auto-deploys):** Disable Cloudflare Workers Builds and Cloudflare Pages Git auto-deploys in the Cloudflare dashboard, and set the repository Actions secrets `CLOUDFLARE_API_TOKEN` (with Workers Scripts Edit, Workers Routes/Assets, and Cloudflare Pages Edit permissions) and `CLOUDFLARE_ACCOUNT_ID`.

When `main` changes under `m14u/web/`, `m14u/public/`, `m14u/scripts/`, `m14u/wrangler.toml`, `m14u/package.json`, or `m14u/.env.production` (or after `Sync youtubei.js and sign v2 resolver` commits a signed v2 bundle), [`.github/workflows/deploy.yml`](../.github/workflows/deploy.yml) runs `validate` first (lint, typecheck, all test suites, `pnpm build`, and `wrangler deploy --dry-run`), and then runs [`scripts/ci/cloudflare-atomic.mjs`](../m14u/scripts/ci/cloudflare-atomic.mjs):

1. Captures the currently live Pages deployment ID and Worker version ID.
2. Uploads the candidate Worker version (`wrangler versions upload`) at 0% traffic.
3. Deploys Pages (`wrangler pages deploy dist`) and promotes the Worker version to 100% (`wrangler versions deploy`).
4. Runs [`scripts/ci/verify-live.mjs`](../m14u/scripts/ci/verify-live.mjs) against `https://m14u.pages.dev` and `https://m14u-api.sanpro.workers.dev` to verify the live JS bundle references no retired Worker routes, resolver manifests match, and the Worker catalog smoke checks pass. Open Audio recommendations may return an empty track array when the live seed has no eligible matches. The catalog tests verify recommendation generation with controlled provider data.
5. **Atomic rollback:** If Worker promotion or live verification fails after Pages or Worker changed, CI automatically rolls back **both** Pages and the Worker to their pre-deploy IDs and fails the run.

[`public/_redirects`](../m14u/public/_redirects) supplies the SPA fallback (`/* /index.html 200`). [`public/_headers`](../m14u/public/_headers) controls caching for `/resolvers/v2/manifest.json` (`no-store, no-cache`) and `/resolvers/v2/*/resolver.js` (`immutable`). On a hosted Pages preview, `/`, `/search?q=lofi`, and an unmatched SPA path returned `200` HTML with `Cache-Control: public, max-age=0, must-revalidate`. The hosted HTML responses in that check omitted `ETag`. A stale chunk at a preview branch alias can still come from the edge cache, so use an uncached request when checking missing-chunk recovery after updating the alias. The uncached missing chunk returned the same revalidating HTML, and the route’s **Reload** button recovered the deep link on the updated build. Keep `/assets/*` free of immutable cache overrides because the SPA fallback can return HTML for those URLs. Set any optional `VITE_*` overrides as repository secrets for the CI build.

After both deployments finish, verify `/api/search?q=Bach`, then use a returned ID in `/api/stream?id=…` and play it in the Pages UI. The Worker returns details and a direct MP3 or Ogg URL; it does not relay audio bytes.

For Android, use JDK 21 and an Android SDK with the compile platform in [`android/variables.gradle`](../m14u/android/variables.gradle) installed. Set your SDK path through Android Studio or `ANDROID_HOME`. Use the checked-in Gradle wrapper via `pnpm android:build`; see [Android build and smoke checks](CAPACITOR.md#build-and-verify).

To enable the native Android resolver in an APK build, set `RESOLVER_V2_PUBLIC_KEYS` and optionally `RESOLVER_V2_MANIFEST_URL` as Gradle properties or environment variables. New APKs default to `https://m14u.pages.dev/resolvers/v2/manifest.json`; Workers Static Assets temporarily mirrors the signed bundle for `v1.3.1` APKs pinned to `workers.dev`. Before releasing, verify that the manifest and bundle at the configured origin match the APK's pinned public keys. See [live resolver setup](LIVE-RESOLVER-SETUP.md#v2-headless-service-resolver-api-26).
