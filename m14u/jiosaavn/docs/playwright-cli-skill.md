# Fallback Playwright CLI Guide (`saavn-inspect`)

Use this self-contained guide **only** when your current agent environment does not already provide a Playwright skill that supports network response-body inspection. It has no dependency on any home-directory wrapper or shared profile.

## 1. Feature-detect `playwright-cli` on `PATH`

Check that `playwright-cli` is available and supports network request and response-body inspection (`0.1.25+` exposes `requests`, `response-body <index>`, and `run-code`):

```bash
command -v playwright-cli
playwright-cli --version
playwright-cli --help
```

Confirm `requests`, `response-body`, and `run-code` appear in `--help` (and inspect `playwright-cli requests --help` or `playwright-cli response-body --help` if needed).

If `playwright-cli` is absent, older than `0.1.25`, or lacks `response-body`, skip straight to [Section 3](#3-fallback-to-inspect-jiosaavnmjs-for-bounded-redacted-capture).

## 2. Clean anonymous session workflow

Always isolate inspection in a dedicated ephemeral session (`-s=saavn-inspect`) and **omit** `--persistent` and `--profile` so the browser starts with a clean anonymous context (no saved cookies, history, or account state).

1. **Check for stale sessions and open the target URL:**

   ```bash
   playwright-cli list
   playwright-cli -s=saavn-inspect open https://www.jiosaavn.com/
   ```

2. **Snapshot and perform one isolated action at a time:**

   ```bash
   playwright-cli -s=saavn-inspect snapshot
   playwright-cli -s=saavn-inspect click <ref>
   # Or fill an input using a snapshot ref:
   playwright-cli -s=saavn-inspect fill <ref> "search term"
   playwright-cli -s=saavn-inspect press Enter
   ```

   Re-snapshot (`playwright-cli -s=saavn-inspect snapshot`) after navigation or major DOM changes so element refs stay current.

3. **List captured network requests:**

   ```bash
   playwright-cli -s=saavn-inspect requests
   # Optional URL filter (for example, api.php calls):
   playwright-cli -s=saavn-inspect requests --filter "api\.php"
   ```

   `requests` prints 1-based indices for requests since the last navigation (add `--all` to include earlier navigations in the session).

4. **Inspect response bodies only for bounded, known-public small text:**

   ```bash
   playwright-cli -s=saavn-inspect response-body <index>
   ```

   > **Safety warning:** `requests` can display full URL query strings, and `response-body <index>` prints raw text inline or saves binary payloads to disk. Use `response-body` **only** for selected, bounded, known-public small text responses (such as public `api.php` JSON) in a local session. Never dump unknown/untrusted bodies, authenticated endpoints, signed CDN URLs, live `encrypted_media_url` ciphertext, or `aac.saavncdn.com` audio payloads. For automated redaction and size bounds, use `inspect-jiosaavn.mjs`.

5. **Close the session when finished:**

   ```bash
   playwright-cli -s=saavn-inspect close
   ```

   **WAF / CAPTCHA stop rule:** If a recognizable challenge, CAPTCHA, or Akamai Edge `403 Access Denied` (`errors.edgesuite.net`) appears, stop automated capture immediately, run `playwright-cli -s=saavn-inspect close`, do **not** bypass challenges, rotate IPs, or replay challenge cookies, and switch to [Section 4](#4-manual-visible-devtools-capture--offline-har-sanitization).

## 3. Fallback to `inspect-jiosaavn.mjs` for bounded, redacted capture

When you need passive pre-navigation `requestfinished` capture, strict 1 MiB decoded-byte limits, a 20-second action deadline (3-second per-operation wait), DOM-to-API-to-audio correlation, or automated allowlist redaction before output, run the repository helper from `m14u/`:

```bash
node jiosaavn/scripts/inspect-jiosaavn.mjs [--url <https://www.jiosaavn.com/>] [--click-selector <css>] [--query <search>]
```

(Or `node scripts/inspect-jiosaavn.mjs` from `m14u/jiosaavn/`.)

Capture behavior & evidence semantics:
- **Interactive click-through (`clickPerformed: true`) vs navigation-only mode (`clickPerformed: false`):** After `goto`, `runLiveCapture` looks for a clickable candidate (`--click-selector` or default song/album/playlist selector, falling back to search input fill+Enter+click when supported), pins a concrete `ElementHandle` via `loc.elementHandle()` so identity extraction (`handle.evaluate`) and clicking (`handle.click`) operate on the exact same DOM node without re-resolving `.first()` across DOM reorders, and scopes `domSelection.actionStartMs`/`actionEndMs` and `actionWindow.clickStartMs`/`clickEndMs` around that click interaction. When no clickable element is present or a pinned interaction is unavailable, the report records `clickPerformed: false` with a navigation-only warning. If a pinned click succeeds but the element yields no identity, the report records `clickPerformed: true` and leaves click correlation and playback evidence unavailable.
- **Separated `replays` (`source: 'streamed-replay'`):** Compressed or lengthless allowlisted requests are replayed anonymously via bounded streaming into `report.replays` as separate corroborating evidence (including optional `corroboration`). Streamed replay payloads are **never** copied onto `report.requests` (`networkEvents`) and never overwrite browser-captured bodies or `report.correlation`.
- **Watchdog-safe & flush-safe report emission:** The redacted JSON report is emitted via `onReport` / awaited `flushStdout` before browser teardown (`context.close()` / `browser.close()`) and before `process.exit(...)`, so neither a stalled `browser.close()` nor piped stdout backpressure truncates or suppresses the report.

### Isolated optional Playwright bootstrap

Do **not** install Playwright into `m14u/package.json` or any runtime root. If `inspect-jiosaavn.mjs` cannot reuse an existing system Chrome/Edge channel and needs the isolated package under `jiosaavn/scripts/`:

```bash
npm --prefix jiosaavn/scripts ci --ignore-scripts
```

If an isolated Playwright browser download is permitted and needed after checking system Chrome/Edge channels:

```bash
npx --prefix jiosaavn/scripts playwright install chromium
```

If no permitted browser can launch, report the exact executable/version/launch error and escalate to the manual visible DevTools path below.

## 4. Manual visible DevTools capture & offline HAR sanitization

When headless automation is blocked (for example, by Akamai Edge `403` on HTML navigation) or no browser binary can launch in the environment:

1. Open a clean **visible** browser window (Guest or Incognito/Private profile with no signed-in accounts).
2. Open **DevTools -> Network** and filter by **Fetch/XHR** (use **Media** only to observe `aac.saavncdn.com` status/headers, never raw audio bytes).
3. Perform **one** isolated action at a time (initial load, language switch, search, or track click).
4. Inspect the selected request/response in DevTools and share only a minimal, sanitized extract (operation name, HTTP status, MIME type, safe parameter keys/public values, and verified field names/types).

### Offline HAR sanitization checklist

Never commit raw HAR files, Playwright traces, videos, or CLI capture artifacts to the repository, and never pass an unsanitized HAR into diagnostics. If a HAR export is needed for offline analysis, verify every item below before sharing or reading it:

- [ ] **Cookies:** Remove all `Cookie` and `Set-Cookie` request/response headers and empty every `cookies` array.
- [ ] **Auth & CSRF headers:** Remove `Authorization`, `Proxy-Authorization`, `X-CSRF-Token`, and any auth, session, or token headers.
- [ ] **Signed URLs & query parameters:** Strip signed URLs, signed query parameters, URL fragments (`#...`), and redirect targets (`Location`, `redirectURL`) carrying credentials or signatures; keep only allowlisted host/path and safe public query keys.
- [ ] **Nested tokens & secrets:** Redact session/location IDs and nested JSON or form-encoded values for sensitive keys such as `token`, `sig`, `k` (signing/key parameters), `t`, `policy`, `expires`, and `signature`.
- [ ] **Ciphertext:** Redact live `encrypted_media_url` ciphertext values (committed tests must use synthetic allowlisted fixtures only).
- [ ] **Audio/media payloads:** Omit all audio bodies (`aac.saavncdn.com` binary content and Base64 `response.content.text`).
- [ ] **Opaque correlation:** Replace sensitive or signed URLs with ephemeral opaque request keys when tracing request chains.
