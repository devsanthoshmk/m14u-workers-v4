# Android live resolver setup

M14U supports signed ECDSA P-256 (`prime256v1`) stream-resolver bundles for Android. Keep private signing keys strictly outside the repository, `dist/`, and any Cloudflare Pages or static hosting directory; never pass private keys into `VITE_*` variables or Gradle `BuildConfig`.

Test audible playback (including progressive and byte-range media opens) on an Android device before publishing any bundle: a valid signature or returned URL alone does not guarantee Media3 playback succeeds.

## v2 headless service resolver (API 26+)

The v2 resolver runs inside `PlaybackService` on Android API 26+ using `AndroidX JavaScriptSandbox` ([`ResolverEngine.kt`](../m14u/android/app/src/main/java/dev/m14u/app/ResolverEngine.kt)), executing [`scripts/resolver-headless.ts`](../m14u/scripts/resolver-headless.ts) (`VISIONOS` primary + inlined QuickJS WASM `Player` fallback) with a bounded HTTPS `ResolverHttpBroker` (`www.youtube.com` and `youtubei.googleapis.com` only, public DNS checks, no redirects, no DOM/Capacitor bridge/credentials).

### Hosting layout and cache headers

New APKs default to `https://m14u.pages.dev/resolvers/v2/manifest.json`, served from Cloudflare Pages. Workers Static Assets temporarily mirrors the same signed files staged by [`stage-resolver-assets.mjs`](../m14u/scripts/stage-resolver-assets.mjs) for `v1.3.1` APKs pinned to `https://m14u-api.sanpro.workers.dev`. Neither host executes the Android bundle.

- Manifest: `/resolvers/v2/manifest.json` (`Cache-Control: no-store, no-cache`)
- Artifact: `/resolvers/v2/<version>/resolver.js` (`Cache-Control: public, max-age=31536000, immutable`)

### Pinning public keys in the APK

Configure Gradle properties or environment variables (see [`android/app/build.gradle`](../m14u/android/app/build.gradle)):

- `RESOLVER_V2_PUBLIC_KEYS`: Pinned key map in JSON (`{"key-1":"<base64-SPKI-DER>"}`) or `key=value` list (`key-1=<base64-SPKI-DER>, key-2=<base64-SPKI-DER>`). Key IDs match `[A-Za-z0-9_-]{1,48}`, and values are base64-encoded X.509 DER SPKI EC P-256 public keys. Leaving this empty disables headless v2 and selects foreground WebView resolution.
- `RESOLVER_V2_MANIFEST_URL`: Optional HTTPS manifest URL (defaults to `https://m14u.pages.dev/resolvers/v2/manifest.json`; must use `https://` on port 443 with path `/resolvers/v2/manifest.json` and no query, fragment, or userinfo).

[GitHub Actions](../.github/workflows/build-apk.yml) forwards `RESOLVER_V2_PUBLIC_KEYS` and `RESOLVER_V2_MANIFEST_URL` from repository `vars` or `secrets` via `ORG_GRADLE_PROJECT_*`.

### Building and signing v2

```sh
node scripts/build-resolver.mjs --v2 <VERSION> /private/path/key.pem /output/dir/resolvers/v2 <KEY_ID>
```

[`scripts/build-resolver.mjs`](../m14u/scripts/build-resolver.mjs) compiles `scripts/resolver-headless.ts` into a single self-contained IIFE bundle (at most `3,000,000` bytes with inline QuickJS WASM), writes `/output/dir/resolvers/v2/<VERSION>/resolver.js`, and atomically writes `/output/dir/resolvers/v2/manifest.json`. The ECDSA-SHA256 IEEE-P1363 signature covers:

```text
m14u-resolver-v2\n<version>\nandroidx-js-1\n<keyId>\n/resolvers/v2/<version>/resolver.js\n<byteLength>\n<sha256Hex>
```

[`ResolverBundleRepository.kt`](../m14u/android/app/src/main/java/dev/m14u/app/ResolverBundleRepository.kt) refreshes asynchronously off the playback path (15-minute minimum interval with exponential backoff), verifies the pinned signature and SHA-256 on download and disk read in `noBackupFilesDir/resolver-v2`, enforces a monotonic high-water version mark, promotes a candidate only after a real `upstream.open()` succeeds, and quarantines repeated faults back to the last-known-good bundle. To roll back, publish known-good bytes under a higher integer `<VERSION>`.

### Smoke testing and automated CI sync/signing

- **Deterministic smoke gate (`pnpm test:resolver:smoke`):** [`scripts/resolver-smoke.mjs`](../m14u/scripts/resolver-smoke.mjs) (tested via [`scripts/resolver-smoke.test.mjs`](../m14u/scripts/resolver-smoke.test.mjs) and run in [`build-apk.yml`](../.github/workflows/build-apk.yml) and [`youtubei-sync.yml`](../.github/workflows/youtubei-sync.yml)) validates both the foreground [`resolver/core.ts`](../m14u/web/src/lib/modules/resolver/core.ts) + QuickJS WASM path and the compiled `< 3,000,000` byte [`scripts/resolver-headless.ts`](../m14u/scripts/resolver-headless.ts) IIFE inside a bare `node:vm` named-data HTTP isolate against `VISIONOS` happy paths, `VISIONOS` fallback to `Player.create` (`sigFunction`/`nFunction` deciphering), and `sabr=1` / non-`.googlevideo.com` / `enhanced_except_` rejections.
- **Advisory live probe (`node scripts/resolver-smoke.mjs --live`):** Fetches `/iframe_api` and live player JS, exercises QuickJS WASM cipher extraction, resolves controlled tracks (`pIWaVJPl0-c`, `60ItHLz5WEA`), and sends a `Range: bytes=0-1023` `.googlevideo.com` reachability request while redacting signed URLs and distinguishing `bot_check_ip` runner blocks from `decipher_regression` or `schema_error`.
- **Two-job CI workflow ([`youtubei-sync.yml`](../.github/workflows/youtubei-sync.yml)):**
  - `sync-and-test` runs on a daily schedule, `workflow_dispatch`, and qualifying `main` pushes. It runs `pnpm lint`, `pnpm typecheck`, `pnpm test:ui`, `pnpm test:music`, `pnpm test:catalog`, `pnpm test:resolver`, `pnpm test:resolver:smoke`, and `pnpm build` on pushes, manual runs, and scheduled runs that detect a dependency update. Scheduled runs without an update run only `pnpm test:resolver:smoke` for deterministic validation. When a scheduled or manual run finds a newer npm `youtubei.js` release (`dist-tags.latest`), it updates `package.json` and `pnpm-lock.yaml` before validation and opens or updates the `chore/youtubei-sync` PR after validation succeeds. Major bumps carry the `[MAJOR]` flag. Scheduled and manual runs also run the separate advisory `--live` smoke probe (`continue-on-error: true`, reporting redacted results in `$GITHUB_STEP_SUMMARY`).
  - `sign-v2-bundle` runs after the checks pass on `main` pushes or manual runs when the signing key and key ID are configured. It checks the remote and checked-in manifest versions, signs using a temporary key file under `$RUNNER_TEMP`, verifies the result, and uploads the signed workflow artifact. When the digest or key changes, it commits the signed files under `public/resolvers/v2/` for Cloudflare Pages and the temporary Workers Static Assets mirror. It does not deploy directly. Keep `RESOLVER_V2_PRIVATE_KEY` strictly in GitHub Actions secrets; never commit it or pass it into Vite or APK `BuildConfig`.

Before releasing an APK, verify that Pages serves the signed-asset directory, that the live manifest and bundle match the APK's pinned public key, and that an empty-cache installation can download and use the bundle. Only retire the temporary Workers Static Assets mirror (`stage-resolver-assets.mjs` / `[assets]` in `wrangler.toml`) when `v1.3.1` APKs pinned to `workers.dev` no longer need it.

## v1 foreground Web Worker resolver (legacy)

Only APKs that do not advertise `nativeYouTube` use the foreground resolver path. On capable APKs the native service owns both active playback and the recovery probe, without exposing resolver code or resolved URLs to the WebView.

The legacy v1 resolver runs a signed JavaScript bundle ([`scripts/resolver-worker.ts`](../m14u/scripts/resolver-worker.ts)) in a foreground browser `Web Worker` ([`web/src/lib/modules/liveResolver.ts`](../m14u/web/src/lib/modules/liveResolver.ts)) without Capacitor bridge access. On native Android without `nativeYouTube`, [`getStreamData.ts`](../m14u/web/src/lib/modules/getStreamData.ts) races the foreground JS path (`core.ts` + `capacitorTransport.ts`) against the optional signed v1 live bundle, checking for bundle updates at most once every 15 minutes and caching the last-working bundle in `localStorage`. The v1 Web Worker is a bundle format that runs in the WebView. APK 1.4.0 removed the v1 queue bridge and NewPipe. See [older Android support](CAPACITOR.md#newpipe-removal-and-older-android) for the effect on background playback and possible mitigations.

1. Keep the P-256 private key outside the repository and hosting directory.
2. Set `VITE_RESOLVER_PUBLIC_KEY` to the base64-encoded DER SPKI public key and `VITE_RESOLVER_MANIFEST_URL` to the HTTPS URL serving `resolver.json`. The host must allow CORS from the loaded WebView origin (`https://m14u.pages.dev` in production). Without both variables, the v1 live worker is disabled.
3. Build and sign `resolver.json` (canonical signed message: `m14u-resolver-v1\n<version>\n<code>`):

```sh
node scripts/build-resolver.mjs <VERSION> /private/path/key.pem /output/path/resolver.json
```

Publish **only** `resolver.json` to the configured URL. To update or roll back, publish a bundle with a higher integer version. The v1 worker uses the browser build of `youtubei.js` and is subject to WebView CORS rules without native HTTP access.
