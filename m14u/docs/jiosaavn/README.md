# JioSaavn

M14U uses two separately deployed JioSaavn services. This guide groups them in one place so you can find the right code without starting at the hosting configuration.

## Search on Vercel

Start in [`jiosaavn-api/`](../../jiosaavn-api/README.md) for provider search results and the search adapter. The [JioSaavn workflow](../../../.github/workflows/jiosaavn.yml) syncs and deploys that folder.

## Audio on Render

Start in [`render/`](../../render/README.md) for the audio endpoint, seeking, and the compatibility search route. The [Render Blueprint](../../../render.yaml) sets the service root to `m14u/render`.

## App and Worker callers

- The [JioSaavn app modules](../../web/src/services/jiosaavn/README.md) call the search service, build the audio URL, and handle discovery, queue refills, and Android fallback.
- [`saavnRecommendations.ts`](../../web/src/backend/saavnRecommendations.ts) implements the catalog Worker's JioSaavn recommendations using search metadata. It does not deliver audio.

Keep the service roots separate unless the Vercel workflow, Render service, and deployment settings can move together. See [Setup](../SETUP.md) for origin variables.
