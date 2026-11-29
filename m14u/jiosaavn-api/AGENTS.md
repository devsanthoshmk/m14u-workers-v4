# JioSaavn search service (Vercel)

- Expose only [`api/search/songs.js`](api/search/songs.js) (`GET /api/search/songs?query=...&limit=...` returning `{ success: true, data: { results } }`). Keep other upstream routes—especially any media proxy—out of this deployment; audio delivery belongs in [`render/`](../render/README.md).
- Keep `jiosaavn-api/` self-contained as an independent Vercel deployment root (`vercel.json`, Node `24.x`) compatible with [the JioSaavn workflow](../../.github/workflows/jiosaavn.yml).
- Verify edits to `api/search/songs.js` or `sync-upstream.sh` with `node --test jiosaavn-api/search.test.mjs`.
- Read [Vercel JioSaavn search](../docs/SETUP.md#vercel-jiosaavn-search) and the [JioSaavn guide](../docs/jiosaavn/README.md) before changing search query parameters, response fields, or origin configuration (`VITE_JIOSAAVN_API_URL`).
