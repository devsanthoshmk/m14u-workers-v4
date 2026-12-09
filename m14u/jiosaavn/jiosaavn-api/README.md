# JioSaavn primary service (Vercel)

This folder is the standalone Vercel deployment (`https://m14u-jiosaavn.vercel.app`) for primary web JioSaavn **search** and **audio** resolution. Fallback search and the byte-range audio relay live in [`render/`](../render/README.md). See the [JioSaavn guide](../../../docs/jiosaavn/README.md) for how both services fit into M14U.

## How Vercel differs from Render

| Concern | `jiosaavn-api/` (Vercel) | `render/` (Render) |
| --- | --- | --- |
| Primary role | Fast primary web search + `302` `/api/audio/:id` CDN redirect | Fallback search + `/api/audio/:id` byte-range relay |
| Exposed routes | `GET /api/search/songs`, `GET\|HEAD /api/audio/:id` (`OPTIONS` preflight) | `GET /healthz`, `GET\|HEAD /api/audio/:id`, `GET\|HEAD /api/*` |
| Upstream source | `ODSkyler/jiosaavn-api` (`api/songs.js`) + `song.getDetails` DES audio resolver | `sumitkolhe/jiosaavn-api` (`dist/server.js`) |
| Audio / compatibility | Redirects validated IDs (`302`) to `https://aac.saavncdn.com/...` | Relays `aac.saavncdn.com` audio; forwards upstream `/api/*` routes |

Callers handle failover. The [app adapter](../../web/src/services/jiosaavn/jiosaavn.ts) (used by search, discovery, queue refills, and Android fallback), [player store](../../web/src/stores/playerStore.ts), and Android [`PlaybackService`](../../android/app/src/main/java/dev/m14u/app/PlaybackService.kt) try Vercel first and fall back to Render on errors or timeouts.

## Files and sync

- [`api/search/songs.js`](api/search/songs.js): Validates `query` (`<= 300` chars) and `limit` (`1..100`, default `20`), maps them to upstream `q`/`n`, and normalizes results to `{ success: true, data: { results } }`. Other upstream endpoints (including any unrestricted media proxy) are deliberately omitted.
- [`api/audio/[id].js`](api/audio/%5Bid%5D.js): Validates catalog IDs (`/^[\w-]{1,64}$/`), calls `song.getDetails`, decrypts `encrypted_media_url`, selects the highest allowed `https://aac.saavncdn.com` bitrate, and responds with `302` `Location`.
- [`sync-upstream.sh`](sync-upstream.sh): Manual helper that fetches only `api/songs.js`, `LICENSE`, and `REVISION` from `ODSkyler/jiosaavn-api` into `upstream/` (not run automatically in CI).
- [`vercel.json`](vercel.json) & [`package.json`](package.json): Configures Vercel (`bom1` region, `maxDuration: 15`, Node `24.x`).
- [Deployment workflow](../../../.github/workflows/deploy.yml): Runs on `workflow_dispatch` and on pushes to `main` that change `m14u/jiosaavn/jiosaavn-api/**` or the workflow. It tests the adapters, deploys to Vercel, verifies live search and audio redirect, and rolls back automatically if verification fails.

## Verify and docs

- From this directory, run `node --test search.test.mjs audio.test.mjs` to test search validation/mapping and audio ID validation/decryption/redirect with mocked `fetch`.
- See [Vercel JioSaavn service](../../../docs/SETUP.md#vercel-jiosaavn-search--redirect) for deployment secrets and manual workflow runs.
