# Build and update scripts

- `android-update.sh` installs on and launches an attached USB device (supporting `--local [PORT]` for Vite loopback debugging). Use `pnpm android:build` for build-only verification.
- **Resolver:** Read [live resolver setup](../../docs/LIVE-RESOLVER-SETUP.md) before changing the resolver entries, builder, or staging script.
  - **v1 (legacy foreground worker):** Keep `resolver-worker.ts` as a single self-contained browser Worker entry; one request yields stream data or `null`, with no Capacitor bridge. Match the manifest fields, signed bytes, and code size limit in `web/src/lib/modules/liveResolver.ts`.
  - **v2 (headless `androidx-js-1` bundle):** Keep `build-resolver.mjs --v2` compiling `resolver-headless.ts` + `resolver-headless-runtime.ts` (with inlined QuickJS WASM) under `3,000,000` bytes, signing canonical `m14u-resolver-v2\n...` manifest fields (`version`, `abi`, `keyId`, `artifactPath`, `byteLength`, `sha256Hex`, `signature`), and keep `stage-resolver-assets.mjs` staging `/resolvers/v2/` into `dist-worker-assets/` for Workers Static Assets. Verify changes with `pnpm test:resolver` and `pnpm test:resolver:smoke`.
