# JioSaavn search (Vercel)

This folder is the standalone Vercel deployment (`https://m14u-jiosaavn.vercel.app`) for primary web JioSaavn **search**. Audio streaming and search failover live in [`render/`](../render/README.md). See the [JioSaavn guide](../docs/jiosaavn/README.md) for how both services fit into M14U.

## How Vercel search differs from Render

| Concern | `jiosaavn-api/` (Vercel) | `render/` (Render) |
| --- | --- | --- |
| Primary role | Fast primary web search | `/api/audio/:id` byte-range relay + search fallback |
| Exposed routes | `GET /api/search/songs` only (`OPTIONS` preflight) | `GET /healthz`, `GET\|HEAD /api/audio/:id`, `GET\|HEAD /api/*` |
| Upstream source | `ODSkyler/jiosaavn-api` (`api/songs.js` only) | `sumitkolhe/jiosaavn-api` (`dist/server.js`) |
| Audio / compatibility | None (no `/api/audio/*`, no `/api/songs`, no redirect to Render) | Relays `aac.saavncdn.com` audio; forwards upstream `/api/*` routes |

Callers handle failover. The [app adapter](../web/src/services/jiosaavn/jiosaavn.ts) and [Worker recommendations](../web/src/backend/saavnRecommendations.ts) try Vercel `/api/search/songs` first and fall back to Render on errors or timeouts.

## Files and sync

- [`api/search/songs.js`](api/search/songs.js): Validates `query` (`<= 300` chars) and `limit` (`1..100`, default `20`), maps them to upstream `q`/`n`, and normalizes results to `{ success: true, data: { results } }`. Other upstream endpoints (including any unrestricted media proxy) are deliberately omitted.
- [`sync-upstream.sh`](sync-upstream.sh): Fetches only `api/songs.js`, `LICENSE`, and `REVISION` from `ODSkyler/jiosaavn-api` into `upstream/`.
- [`vercel.json`](vercel.json) & [`package.json`](package.json): Configures Vercel (`bom1` region, `maxDuration: 15`, Node `24.x`).
- [JioSaavn workflow](../../.github/workflows/jiosaavn.yml): Runs hourly and on pushes to `main` that change `m14u/jiosaavn-api/**` or the workflow. It syncs upstream, tests the adapter, deploys to Vercel, verifies live search, and commits revision changes.

## Verify and docs

- Run `node --test jiosaavn-api/search.test.mjs` to test parameter validation, response mapping, and `502` error handling with mocked `fetch`.
- See [Vercel JioSaavn search](../docs/SETUP.md#vercel-jiosaavn-search) for deployment secrets and manual workflow runs.
