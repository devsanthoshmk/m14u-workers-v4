# Render service

- Read [deployment and smoke checks](../../../docs/SETUP.md#render-catalog-service) when changing the service entry point or hosting. This is the legacy Render API root. The unified Render entry point lives one directory up.
- Preserve cross-origin search and audio, byte ranges, and HEAD behavior. Resolve media from validated catalog IDs and the allowed CDN; never relay client-supplied URLs. From `m14u/`, run `node --test jiosaavn/render/web.test.mjs`.
