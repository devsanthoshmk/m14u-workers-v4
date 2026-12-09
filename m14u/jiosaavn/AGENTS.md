# JioSaavn Agent Repair Playbook

Start here when diagnosing, capturing, or repairing the unified JioSaavn service under `m14u/jiosaavn/`. Keep [`docs/jiosaavn-internals.md`](docs/jiosaavn-internals.md) and [`docs/playwright-cli-skill.md`](docs/playwright-cli-skill.md) open alongside [`README.md`](README.md).

## Commands (`m14u/` vs `m14u/jiosaavn/`)

| Purpose | From `m14u/` | From `m14u/jiosaavn/` |
| --- | --- | --- |
| Run all unit tests (offline) | `node --test jiosaavn/test/*.test.mjs` | `node --test test/*.test.mjs` |
| Run offline diagnostics (`--local`) | `node jiosaavn/scripts/diagnose-saavn.mjs --local` | `node scripts/diagnose-saavn.mjs --local` |
| Run live read-only diagnostics | `node jiosaavn/scripts/diagnose-saavn.mjs` | `node scripts/diagnose-saavn.mjs` |
| Run zero-mock live integration suite | `pnpm test:live` | `pnpm --dir .. test:live` |
| Start local Render server | `node --conditions=production jiosaavn/start.mjs` | `node --conditions=production start.mjs` |
| Probe started local server | `node jiosaavn/scripts/diagnose-saavn.mjs --live --origin http://127.0.0.1:10000` | `node scripts/diagnose-saavn.mjs --live --origin http://127.0.0.1:10000` |
| Run isolated browser capture | `node jiosaavn/scripts/inspect-jiosaavn.mjs` | `node scripts/inspect-jiosaavn.mjs` |

Add `--json` to `diagnose-saavn.mjs` for redacted JSON output instead of TSV.

## Step 1 — First five minutes

1. Run `node --test jiosaavn/test/*.test.mjs` (all core, Vercel, Render, and script unit tests run offline with zero packages).
2. Run `node jiosaavn/scripts/diagnose-saavn.mjs --local` to verify DES-ECB known-answer vectors, in-process Vercel handler paths (`302`, `400`, search, `format=normalized`), and an ephemeral loopback Render server (`/healthz`, `/api/version`, `/api/audio/:id` `206` + `If-Range` + `416` + `HEAD`, and discovery routes).
3. Run `node jiosaavn/scripts/diagnose-saavn.mjs` to execute the offline DES fixture followed by bounded read-only probes (`8s` probe deadline, separate Render warm allowance, `60s` total cap, max 1 retry except `429` honoring `Retry-After` only up to `5s` when it fits the remaining budget) across `api.php`, `aac.saavncdn.com`, `https://m14u-jiosaavn.vercel.app`, and `https://m14u-jiosaavn.onrender.com` (checking `/api/version` first and skipping search/discovery on audio-only Render or legacy builds).
4. Run `pnpm test:live` from `m14u/` (`node --test scripts/saavn-live.integration.mjs`, alongside `node jiosaavn/scripts/diagnose-saavn.mjs --live`) to verify the local unified Vercel (`api/dispatch.js`), Render, and Cloudflare Worker (`core/cloudflare.mjs` `/api/jiosaavn/*`) loopback listeners plus Vite SSR web discovery failover directly against real `https://www.jiosaavn.com/api.php` and `https://aac.saavncdn.com` (kept separate from offline `pnpm test` and CI `--network none` gates):
   - **Expected evidence:** Worker audio `GET` and `HEAD` return `302` to the allowed CDN and a follow-up range returns playable audio bytes. All 6 discovery categories (`trending`, `featuredPlaylist`, `chart`, `mood`, `genre`, `suggestions`) with playlist click-through and audio coverage; CDN `HEAD` `200` / `GET` `Range` `206` with matching strong `ETag` (plus Render byte-range relay); regional & `urdu` language controls (clean anonymous, `hindi`, `tamil`, multilingual, regional differentiation, and `urdu` Hindi-fallback filtering); `channel.getDetails` enrichment for `browse_discover` mood/genre modules; and catalog routes (`/api/songs`, `/api/songs/:id`, `/api/albums`, `/api/playlists`, `/api/artists`, `/api/artists/:id`, `/api/artists/:id/songs`, `/api/artists/:id/albums`, and `/api/search/*`).
   - **Blocked-vantage triage:** `[LIVE_EVIDENCE_UNAVAILABLE]` marks an environment/network block (such as Akamai Edge `403` / `errors.edgesuite.net`, HTTP `429` rate limits, or upstream challenge/network unavailability from the runner IP) rather than a contract failure. Schema drift, DES decryption failures, missing `entitiesDecoded`, invalid headers/status codes, or failing Vite SSR client behavior fail the suite directly and require contract fixes + offline regression tests.

For a release-gate change, run `pnpm test:backend` and `pnpm test:live:smoke` from `m14u/`. The latter is required for scheduled deploys and manual dry runs and fails if search or playback evidence is missing.

### Exit codes (precedence order: `1 > 4 > 3 > 2 > 5 > 6 > 0`)

| Code | Meaning | Typical `faultCode` values |
| --- | --- | --- |
| `1` | Local invariant/fixture or CLI config failure | `LOCAL_INVARIANT_FAILED`, `CLI_CONFIG_ERROR` |
| `4` | Confirmed env restriction, rate limit, or challenge | `CHALLENGE_DETECTED`, `RATE_LIMITED`, `ENV_RESTRICTED` |
| `3` | Media/DES stage failure | `MISSING_CIPHERTEXT`, `MALFORMED_CIPHERTEXT`, `DECRYPT_OR_HOST_VALIDATION_FAILED`, `BITRATE_REWRITE_OR_FALLBACK_FAILED`, `CDN_FETCH_REJECTED` |
| `2` | Confirmed upstream metadata/schema/cookie regression | `CATALOG_MISS`, `SCHEMA_DRIFT`, `UPSTREAM_HTTP_ERROR`, `UPSTREAM_INVALID_JSON`, `COOKIE_REGRESSION` |
| `5` | Origin unreachable, timed out, or outdated | `ORIGIN_UNREACHABLE`, `ORIGIN_OUTDATED`, `ORIGIN_TIMEOUT` |
| `6` | Insufficient evidence (e.g. bare `403`/isolated CDN `404`) | `INSUFFICIENT_EVIDENCE` |
| `0` | All requested gates healthy | `OK` |

## Step 2 — Browser evidence when live capture is needed

1. **Agent's own Playwright skill:** Use it only if it supports network response-body inspection in a clean anonymous context.
2. **Repo fallback (`playwright-cli` / `inspect-jiosaavn.mjs`):** Otherwise follow [`docs/playwright-cli-skill.md`](docs/playwright-cli-skill.md) (`playwright-cli -s=saavn-inspect open`, `requests`, `response-body <index>` for bounded known-public small text, then `close`), or run `node jiosaavn/scripts/inspect-jiosaavn.mjs` for automated passive `requestfinished` capture, `20s` action deadline, `3s` op wait cap, `1 MiB` decoded cap + streamed replay, DOM-to-API-to-audio correlation, and strict allowlist redaction. Identity and click must come from the same pinned element. A click without element identity leaves click correlation and playback evidence unavailable.
3. **Isolated Playwright install (only when needed):** Bootstrap only under `scripts/` (`npm --prefix jiosaavn/scripts ci --ignore-scripts`, and `npx --prefix jiosaavn/scripts playwright install chromium` if system Chrome/Edge fails and environment permits). Never install Playwright into `m14u/package.json` or runtime roots.

## Step 3 — Repair branches

- **DES / ciphertext failure (`MISSING_CIPHERTEXT`, `MALFORMED_CIPHERTEXT`, `DECRYPT_OR_HOST_VALIDATION_FAILED`):**
  - Compare live `song.getDetails` with [`docs/jiosaavn-internals.md`](docs/jiosaavn-internals.md).
  - If `encrypted_media_url` is absent/renamed on a playable track, identify the new field/endpoint via browser capture.
  - If valid ciphertext fails `decryptMediaUrl` or `validateAllowedCdnUrl` while `--local` DES fixtures pass, inspect the **loaded public** JS chunk referenced by the player action (bounded excerpt + sanitized path/revision). Only update [`core/des.mjs`](core/des.mjs) after a second repeatable anonymous example and a new offline regression fixture in [`test/core.test.mjs`](test/core.test.mjs).
- **Bitrate / fallback failure (`BITRATE_REWRITE_OR_FALLBACK_FAILED`):**
  - If the original decrypted URL works (`200`/`206` `audio/*`) while rewritten `_320`/`_160` fails, update candidate selection only; never rewrite signed query-bearing URLs or break original-URL fallback.
- **Schema / cookie regression (`SCHEMA_DRIFT`, `CATALOG_MISS`, `COOKIE_REGRESSION`):**
  - Retry a known control query once before concluding catalog-wide failure. Update [`core/client.mjs`](core/client.mjs), [`core/normalize.mjs`](core/normalize.mjs), or [`core/routes.mjs`](core/routes.mjs) with paired `hindi`/`tamil`/no-cookie fixture evidence and parity tests.
- **Lyrics / podcast regression:** `/api/songs/:id/lyrics` probes `lyrics.getLyrics` with `lyrics_id` or the song ID even when `has_lyrics` is `'false'`, mapping only the exact upstream `Something went wrong please try again` failure (or blank text) to `404`. `/api/podcasts*` reuse `content.getBrowseModules` `top_shows` and `webapi.get` `type=show|episode`. Neither payload is covered by `pnpm test:live`; keep fixtures in [`test/core.test.mjs`](test/core.test.mjs) and record any new live evidence in [`docs/jiosaavn-internals.md`](docs/jiosaavn-internals.md).
- **Single-vantage CDN failure (`CDN_FETCH_REJECTED` vs `INSUFFICIENT_EVIDENCE`):**
  - Compare `local-cdn`, `vercel-public`, and `render-public` in the diagnostic output before changing request logic; a bare `403` or isolated CDN `404` with healthy deployed origins is an unconfirmed environment differential.

## Step 4 — Verification & documentation

Keep the Worker suggestions fixtures covering radio success, empty radio, and radio errors. Artist-search fallback must use the actual seed artist credit and exclude the seed and duplicate songs.

1. Re-run `node --test jiosaavn/test/*.test.mjs` and `node jiosaavn/scripts/diagnose-saavn.mjs --local` from `m14u/`.
2. Re-run `node jiosaavn/scripts/diagnose-saavn.mjs` (or `--live --origin ...` against a local `start.mjs` process) and `pnpm test:live` from `m14u/` (when network access permits) to confirm cross-origin and live upstream recovery.
3. Record any newly proven upstream operations, parameter names, `Cookie: L=` findings, or schema changes in [`docs/jiosaavn-internals.md`](docs/jiosaavn-internals.md).

## Browser / WAF / geo escalation rules

- If any automated probe or browser session encounters a CAPTCHA, Cloudflare/WAF interstitial, or Akamai Edge `403 Access Denied` (`errors.edgesuite.net`), **stop immediately**, close the context/session (`playwright-cli -s=saavn-inspect close`), and report exit code `4`.
- **Never** rotate IPs, replay challenge cookies, automate challenge completion, or commit raw HARs/traces/screenshots/ciphertext.
- Note that headless HTML navigation to `www.jiosaavn.com` may return Akamai `403` even when `api.php` returns `200`; do not infer `api.php` failure from a headless HTML `403`.
- When browser launch fails or automated capture is blocked, escalate to the user for a clean visible browser DevTools `Fetch/XHR` + `Media` metadata extract following [`docs/playwright-cli-skill.md#4-manual-visible-devtools-capture--offline-har-sanitization`](docs/playwright-cli-skill.md#4-manual-visible-devtools-capture--offline-har-sanitization).
