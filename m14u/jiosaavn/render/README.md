# JioSaavn audio and fallback service (Render)

This folder is the standalone Node service deployed at `https://m14u-jiosaavn.onrender.com`. The [Render Blueprint](../../../render.yaml) sets `rootDir: m14u/jiosaavn/render`. This service acts as the **fallback** for both JioSaavn search and `/api/audio/:id` audio streaming when [Vercel](../jiosaavn-api/README.md) fails or times out, and preserves upstream API compatibility routes. See the [JioSaavn guide](../../../docs/jiosaavn/README.md) for how both services work together.

## Routes

- `GET /healthz`: Returns `{ ok: true }` for Render health checks.
- `GET|HEAD /api/audio/:id`: Validates catalog IDs (`/^[\w-]{1,64}$/`), looks up `/api/songs?ids=<id>` against the local upstream handler (with one transient 5xx retry), picks the highest-bitrate `https://aac.saavncdn.com` URL (without redirects, userinfo, or custom ports), and streams audio with CORS (`*`), `Range` / `If-Range`, `200`/`206`/`416`, and `HEAD` support. Caller-supplied URLs are never relayed.
- `OPTIONS /api/*`: Responds `204` with CORS preflight headers (`Access-Control-Allow-Origin: *`, `GET, HEAD, OPTIONS`).
- `GET|HEAD /api/*` (other paths): Forwards requests with `access-control-allow-origin: *` to the pinned `sumitkolhe/jiosaavn-api` handler built by [`build.sh`](build.sh).
  - The [app adapter](../../web/src/services/jiosaavn/jiosaavn.ts) (used by search, discovery, queue refills, and Android fallback) uses `GET /api/search/songs?query=...&limit=...` as its search fallback.
  - Upstream compatibility routes: other endpoints provided by `sumitkolhe/jiosaavn-api` (such as `/api/songs?ids=...`, used internally by `/api/audio/:id`) pass through on `/api/*`.
- Non-`/api/` paths: `createWebServer({ dist, saavn })` in [`web.mjs`](web.mjs) supports optional static SPA hosting, unused by [`start.mjs`](start.mjs) in production API-only mode (the web app is served by Cloudflare Pages).

## Callers and runtime

- The [app adapter](../../web/src/services/jiosaavn/jiosaavn.ts) and Android's [playback service](../../android/app/src/main/java/dev/m14u/app/PlaybackService.kt) try Vercel `/api/audio/:id` first and fall back to the Render `/api/audio/:id` byte-range relay by default. Android's native playback service has its own build settings (`JIOSAAVN_AUDIO_ORIGIN` and `JIOSAAVN_AUDIO_FALLBACK_ORIGIN`).
- If Vercel search or audio fails, the app adapter allows up to 60–65 seconds for Render to respond, to account for cold starts.
- **Build & entry:** [`build.sh`](build.sh) fetches pinned `sumitkolhe/jiosaavn-api` commit `fc6bd132193d1fc71c2ab3db373e78b92884f67c` into `node_modules/.m14u-saavn` and compiles `dist/server.js`; [`start.mjs`](start.mjs) starts `createWebServer` on `PORT || 10000`.

## Verify and docs

- From this directory, run `node --test web.test.mjs` to exercise `/healthz`, `/api/search/songs` forwarding, `/api/audio/:id` byte ranges/`HEAD`/`416`, and URL rejection.
- See [Render catalog service](../../../docs/SETUP.md#render-catalog-service) for local run steps and Render Blueprint setup.
