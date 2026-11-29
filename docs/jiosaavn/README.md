# JioSaavn

M14U uses two separately deployed JioSaavn services: **Vercel** is primary for both search and audio, and **Render** acts as fallback for both.

## Primary on Vercel

Start in [`jiosaavn/jiosaavn-api/`](../../m14u/jiosaavn/jiosaavn-api/README.md) for primary search (`/api/search/songs`) and primary audio resolution (`/api/audio/:id`, redirecting `302` to `https://aac.saavncdn.com/...`). The [JioSaavn workflow](../../.github/workflows/jiosaavn.yml) syncs and deploys that folder.

## Fallback on Render

Start in [`jiosaavn/render/`](../../m14u/jiosaavn/render/README.md) for the fallback audio relay (`/api/audio/:id` with byte-range streaming), fallback search route, and upstream compatibility routes. The [Render Blueprint](../../render.yaml) sets the service root to `m14u/jiosaavn/render`. See the [group README](../../m14u/jiosaavn/README.md) for tests and deployment paths.

## App and Worker callers

- The [JioSaavn app modules](../../m14u/web/src/services/jiosaavn/README.md) call Vercel first and fail over to Render for both search and audio playback, and handle discovery, queue refills, and Android fallback.
- [`saavnRecommendations.ts`](../../m14u/web/src/backend/saavnRecommendations.ts) implements the catalog Worker's JioSaavn recommendations using search metadata. It does not deliver audio.

Keep the service roots separate unless the Vercel workflow, Render service, and deployment settings can move together. See [Setup](../SETUP.md) for origin variables.
