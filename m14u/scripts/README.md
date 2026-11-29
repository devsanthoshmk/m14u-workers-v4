# Scripts

## Checks

- [Catalog checks](catalog-worker.test.mjs) and [player checks](player-orchestration.test.mjs) are wired into the root [`package.json`](../package.json). Start with the named `pnpm test:*` commands there.
- [Manual console smoke check](manual/console-api-smoke.js) runs in `dev-browser`, not Node or CI. With the app already running at `http://localhost:5173`, run `dev-browser --browser m14u-test < scripts/manual/console-api-smoke.js` from `m14u/`.

## Build and release
- [`build-resolver.mjs`](build-resolver.mjs) builds the resolver artifacts. [`stage-resolver-assets.mjs`](stage-resolver-assets.mjs) copies the published signed files into the Worker's static asset directory. See [Live resolver setup](../../docs/LIVE-RESOLVER-SETUP.md).
- [`sign-android-release.sh`](sign-android-release.sh) handles APK signing when running the release steps locally. See the [Android guide](../../docs/CAPACITOR.md) and [release workflow](../../.github/workflows/build-apk.yml).

Read [AGENTS.md](AGENTS.md) before changing build or test scripts.
