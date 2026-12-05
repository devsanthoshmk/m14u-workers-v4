# Scripts

## Checks

- Automated Node tests are wired into the project [`package.json`](../package.json) (`pnpm test:*` commands run from `m14u/`):
  - `pnpm test:ui` — [`ui-regressions.test.mjs`](ui-regressions.test.mjs), [`catalog-list.test.mjs`](catalog-list.test.mjs), [`resolver-core.test.mjs`](resolver-core.test.mjs), [`player-orchestration.test.mjs`](player-orchestration.test.mjs), and [`saavn-fallback.test.mjs`](saavn-fallback.test.mjs)
  - `pnpm test:catalog` — [`catalog-worker.test.mjs`](catalog-worker.test.mjs)
  - `pnpm test:resolver` — [`resolver-signing.test.mjs`](resolver-signing.test.mjs)
  - `pnpm test:resolver:smoke` — [`resolver-smoke.test.mjs`](resolver-smoke.test.mjs) (deterministic harness around [`resolver-smoke.mjs`](resolver-smoke.mjs); pass `--live` to `node scripts/resolver-smoke.mjs --live` for advisory live YouTube probing)
  - `pnpm test:deploy` — [`deploy-atomic.test.mjs`](deploy-atomic.test.mjs) (unit tests for the atomic CI/CD deploy and rollback scripts under `scripts/ci/`)
- [Manual console smoke check](manual/console-api-smoke.js) runs in `dev-browser`, not Node or CI. With the app already running at `http://localhost:5173`, run `dev-browser --browser m14u-test < scripts/manual/console-api-smoke.js` from `m14u/`.

## Build, resolver, and release
- [`build-resolver.mjs`](build-resolver.mjs) builds both the legacy v1 worker ([`resolver-worker.ts`](resolver-worker.ts)) and the v2 headless QuickJS bundle ([`resolver-headless.ts`](resolver-headless.ts) + [`resolver-headless-runtime.ts`](resolver-headless-runtime.ts), with `--v2`). [`stage-resolver-assets.mjs`](stage-resolver-assets.mjs) copies the published signed v2 files into `dist-worker-assets/` for the Worker's static assets. See [Live resolver setup](../../docs/LIVE-RESOLVER-SETUP.md).
- [`ci/`](ci/verify-live.mjs) provides the unified deployment and rollback runners invoked by [`.github/workflows/deploy.yml`](../../.github/workflows/deploy.yml): [`cloudflare-atomic.mjs`](ci/cloudflare-atomic.mjs) (ACID Pages + Worker deploy/rollback), [`vercel-atomic.mjs`](ci/vercel-atomic.mjs), [`render-atomic.mjs`](ci/render-atomic.mjs), and [`verify-live.mjs`](ci/verify-live.mjs). The live recommendation check validates the response shape and accepts an empty track array. `pnpm test:catalog` verifies recommendation generation with controlled provider data.
- [`android-update.sh`](android-update.sh) (`pnpm android:update`) builds, installs, and launches the debug APK on an attached USB device (supporting `--local [PORT]` for Vite loopback debugging). [`sign-android-release.sh`](sign-android-release.sh) handles APK signing when running the release steps locally. See the [Android guide](../../docs/CAPACITOR.md) and [release workflow](../../.github/workflows/build-apk.yml).

Read [AGENTS.md](AGENTS.md) before changing build or test scripts.
