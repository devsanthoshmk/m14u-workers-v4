# JioSaavn service (Vercel)

- Expose [`api/search/songs.js`](api/search/songs.js) (`GET /api/search/songs?query=...&limit=...` returning `{ success: true, data: { results } }`) and [`api/audio/[id].js`](api/audio/%5Bid%5D.js) (`GET|HEAD /api/audio/:id` resolving validated catalog IDs and redirecting `302` to `https://aac.saavncdn.com/...`). Keep other upstream routes—especially any unrestricted media proxy—out of this deployment.
- Keep this folder self-contained as an independent Vercel deployment root (`vercel.json`, Node `24.x`) compatible with [the deployment workflow](../../../.github/workflows/deploy.yml).
- Verify edits to `api/search/songs.js`, `api/audio/[id].js`, or `sync-upstream.sh` from `m14u/` with `node --test jiosaavn/jiosaavn-api/{search,audio}.test.mjs`.
- Read [Vercel JioSaavn service](../../../docs/SETUP.md#vercel-jiosaavn-search--redirect) and the [JioSaavn guide](../../../docs/jiosaavn/README.md) before changing query parameters, response fields, or origin configuration (`VITE_JIOSAAVN_API_URL`).
