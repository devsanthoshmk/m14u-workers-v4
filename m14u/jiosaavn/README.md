# JioSaavn API

M14U tries the Vercel API first and falls back to Render when search or audio fails or times out. The services are grouped here but still deploy independently.

- [`jiosaavn-api/`](jiosaavn-api/README.md) — primary search and audio resolution on Vercel. Audio requests redirect to the Saavn CDN. [GitHub Actions](../../.github/workflows/deploy.yml) tests and deploys the service on `main` pushes and manual runs with automatic rollback on verification failure (automated upstream sync is disabled).
- [`render/`](render/README.md) — fallback search and audio on Render. The audio relay supports byte-range requests for seeking. The [Render Blueprint](../../render.yaml) sets `autoDeployTrigger: off`, and [GitHub Actions](../../.github/workflows/deploy.yml) manages deploys and rollback.

## Run the tests

From the repository root, use Node.js 24 to run both test suites without contacting the upstream APIs:

```bash
cd m14u/jiosaavn
node --test jiosaavn-api/search.test.mjs jiosaavn-api/audio.test.mjs render/web.test.mjs
```

## Deploy after the move

Sync the Blueprint or update the Render service root manually to `m14u/jiosaavn/render`. The Vercel Actions workflow already points at `m14u/jiosaavn/jiosaavn-api`; update the Vercel dashboard root too if a separate Vercel Git integration is enabled. The public API URLs are unchanged.

See [setup and smoke checks](../../docs/SETUP.md#vercel-jiosaavn-search) for local startup and deployment verification.
