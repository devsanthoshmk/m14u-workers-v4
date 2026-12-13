# Catalog API

- Follow the [gateway extension workflow](../../../../docs/MUSIC-GATEWAY-PLAN.md#adding-a-retrieval-route-or-explore-action) when adding catalog endpoints or source strategies.

- Keep JioSaavn core and router code in `jiosaavn/`; `worker.ts` mounts `/api/jiosaavn/*` metadata and audio redirect failover via `jiosaavn/core/cloudflare.mjs` (`mode: 'redirect'`) while `catalogRoutes.ts` serves Open Audio and YouTube.

- **Routing:** `worker.ts` serves `/api/jiosaavn/*` and catalog routes. For Vite development, reuse the Worker, Vercel, and Render handlers at the [dev API paths](README.md#entry-points-and-deployment-coupling). Preserve same-origin browser URLs and the audio-only relay profile. Run `pnpm test:ui` for dev routing and `pnpm test:catalog` for Worker changes. Preserve `catalog=youtube` for Android search and suggestions. `/api/stream` resolves open-track URLs without relaying audio bytes.
- **Upstream:** Keep Innertube clients request-local. Narrow parser nodes before reading their properties and validate loose endpoint payload fields separately. Retain fallback behavior when the upstream supplies a different renderer.
- **Workers:** For binding or runtime changes, consult [Workers best practices](https://developers.cloudflare.com/workers/best-practices/workers-best-practices/) and regenerate binding types after config changes. Use local or mocked upstreams to verify route contracts without deploying.

- **YouTube paging:** Keep the [opt-in page contract](README.md#paged-youtube-routes) compatible with existing clients. Validate cursor context before upstream I/O and keep continuation endpoints allowlisted. Verify first pages and direct continuations with fixtures through the Worker handler.

- Read [album track snapshots](README.md#album-track-snapshots) when changing YouTube album or playlist rows. Preserve legacy album payloads and report omissions to the gateway.
