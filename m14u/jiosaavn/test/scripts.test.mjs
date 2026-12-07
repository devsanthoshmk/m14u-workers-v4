import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import vm from 'node:vm';
import {
  classifySongMediaResolution,
  computeExitCode,
  DEFAULT_CONTROL_SONG_ID,
  executeBoundedProbe,
  formatReport,
  parseCliArgs,
  redactDiagnosticString,
  RENDER_PUBLIC_ORIGIN,
  runDefaultDiagnosticSuite,
  runLocalDiagnosticSuite,
  VERCEL_PUBLIC_ORIGIN,
} from '../scripts/diagnose-saavn.mjs';
import {
  classifyStreamPlayback,
  correlateCapturedEvents,
  correlateMediaPlayback,
  createCaptureCoordinator,
  flushStdout,
  readBoundedCaptureResponse,
  redactCaptureReport,
  replayAllowlistedRequest,
  runLiveCapture,
} from '../scripts/inspect-jiosaavn.mjs';

const execFileAsync = promisify(execFile);
const THIS_DIR = dirname(fileURLToPath(import.meta.url));
const SAAVN_ROOT = resolve(THIS_DIR, '..');
const M14U_ROOT = resolve(SAAVN_ROOT, '..');

const SAMPLE_ENCRYPTED =
  'ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyTWrUwuHXjMMcXND7DnB3C5v5B08HlbdfsVtiIilAEQnqtQKUDxHFlhw7tS9a8Gtq';

test('diagnose-saavn --local runs end-to-end offline and exits 0 cleanly', async () => {
  const { stdout } = await execFileAsync(
    process.execPath,
    ['jiosaavn/scripts/diagnose-saavn.mjs', '--local', '--json'],
    { cwd: M14U_ROOT, timeout: 15_000 },
  );
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.mode, 'local');
  assert.equal(parsed.exitCode, 0);
  assert.ok(parsed.rows.some((r) => r.stage === 'des_fixture' && r.faultCode === 'OK'));
  assert.ok(parsed.rows.some((r) => r.stage === 'vercel_in_process' && r.faultCode === 'OK'));
  assert.ok(parsed.rows.some((r) => r.stage === 'render_loopback' && r.faultCode === 'OK'));

  const direct = await runLocalDiagnosticSuite();
  assert.equal(direct.exitCode, 0);
});

test('diagnose-saavn exit code precedence (1 > 4 > 3 > 2 > 5 > 6 > 0) and CLI validation', () => {
  assert.equal(computeExitCode([{ faultCode: 'OK' }]), 0);
  assert.equal(computeExitCode([{ faultCode: 'INSUFFICIENT_EVIDENCE' }, { faultCode: 'ORIGIN_TIMEOUT' }]), 5);
  assert.equal(computeExitCode([{ faultCode: 'ORIGIN_TIMEOUT' }, { faultCode: 'CATALOG_MISS' }]), 2);
  assert.equal(computeExitCode([{ faultCode: 'CATALOG_MISS' }, { faultCode: 'MISSING_CIPHERTEXT' }]), 3);
  assert.equal(computeExitCode([{ faultCode: 'MISSING_CIPHERTEXT' }, { faultCode: 'CHALLENGE_DETECTED' }]), 4);
  assert.equal(computeExitCode([{ faultCode: 'CHALLENGE_DETECTED' }, { faultCode: 'LOCAL_INVARIANT_FAILED' }]), 1);

  assert.throws(() => parseCliArgs(['--local', '--live']), /cannot be combined/);
  assert.throws(() => parseCliArgs(['--live', '--origin', 'https://example.com']), /loopback/);
  assert.deepEqual(parseCliArgs(['--live', '--origin=http://127.0.0.1:10000', '--song-id=abc_1']), {
    local: false,
    live: true,
    origin: 'http://127.0.0.1:10000',
    json: false,
    help: false,
    songId: 'abc_1',
    query: 'tum hi ho',
  });
});

test('classifySongMediaResolution distinguishes catalog miss, DES/host failure, bitrate fallback, and CDN rejection', async () => {
  const miss = await classifySongMediaResolution({ payload: { songs: [] }, songId: 's1' });
  assert.equal(miss.faultCode, 'CATALOG_MISS');
  assert.equal(miss.exitCode, 2);

  const noCipher = await classifySongMediaResolution({
    payload: { songs: [{ id: 's1', more_info: {} }] },
    songId: 's1',
  });
  assert.equal(noCipher.faultCode, 'MISSING_CIPHERTEXT');
  assert.equal(noCipher.exitCode, 3);

  const malformed = await classifySongMediaResolution({
    payload: { songs: [{ id: 's1', more_info: { encrypted_media_url: 'not-base64!' } }] },
    songId: 's1',
  });
  assert.equal(malformed.faultCode, 'MALFORMED_CIPHERTEXT');

  // Valid Base64 + 8-byte multiple that fails PKCS#7/DES decrypt
  const badDecrypt = await classifySongMediaResolution({
    payload: { songs: [{ id: 's1', more_info: { encrypted_media_url: 'AAAAAAAAAAA=' } }] },
    songId: 's1',
  });
  assert.equal(badDecrypt.faultCode, 'DECRYPT_OR_HOST_VALIDATION_FAILED');
  assert.equal(badDecrypt.exitCode, 3);

  // _320 fails 404 while original _96 succeeds 206 -> BITRATE_REWRITE_OR_FALLBACK_FAILED
  const rewriteFail = await classifySongMediaResolution({
    payload: {
      songs: [
        {
          id: 's1',
          more_info: { '320kbps': 'true', encrypted_media_url: SAMPLE_ENCRYPTED },
        },
      ],
    },
    songId: 's1',
    probeCandidate: async (candidate) =>
      candidate.quality === '320kbps'
        ? { ok: false, status: 404, contentType: 'text/plain' }
        : { ok: true, status: 206, contentType: 'audio/mp4' },
  });
  assert.equal(rewriteFail.faultCode, 'BITRATE_REWRITE_OR_FALLBACK_FAILED');
  assert.equal(rewriteFail.exitCode, 3);

  // Isolated bare 403 on single candidate marks isolatedCdnFailure (exit 6)
  const bare403 = await classifySongMediaResolution({
    payload: { songs: [{ id: 's1', more_info: { encrypted_media_url: SAMPLE_ENCRYPTED } }] },
    songId: 's1',
    probeCandidate: async () => ({
      ok: false,
      status: 403,
      contentType: 'text/plain',
      bareForbiddenOrNotFound: true,
    }),
  });
  assert.equal(bare403.faultCode, 'CDN_FETCH_REJECTED');
  assert.equal(bare403.isolatedCdnFailure, true);
  assert.equal(bare403.exitCode, 6);
});

test('diagnose-saavn handles HTML challenge stop, 429 Retry-After, cross-vantage 6, and secret redaction', async () => {
  // 1. HTML challenge stops immediately without retry (exit 4)
  let challengeCalls = 0;
  const challengeProbe = await executeBoundedProbe({
    fetchImpl: async () => {
      challengeCalls += 1;
      return new Response('<!DOCTYPE html><html><title>Just a moment...</title></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    },
    budgetEndMs: Date.now() + 10_000,
    url: 'https://www.jiosaavn.com/api.php',
  });
  assert.equal(challengeCalls, 1);
  assert.equal(challengeProbe.faultCode, 'CHALLENGE_DETECTED');

  // 2. 429 Retry-After honored once inside budget, and stops with retryAfterSec when persistent
  let rateCalls = 0;
  let sleptMs = 0;
  const rateProbe = await executeBoundedProbe({
    fetchImpl: async () => {
      rateCalls += 1;
      return new Response('Too Many Requests', {
        status: 429,
        headers: { 'retry-after': '2', 'content-type': 'text/plain' },
      });
    },
    sleep: async (ms) => {
      sleptMs += ms;
    },
    budgetEndMs: Date.now() + 10_000,
    url: 'https://www.jiosaavn.com/api.php',
  });
  assert.equal(rateCalls, 2);
  assert.equal(sleptMs, 2000);
  assert.equal(rateProbe.faultCode, 'RATE_LIMITED');
  assert.equal(rateProbe.retryAfterSec, 2);

  // 3. Multi-vantage: local-cdn bare 403 + healthy Vercel & Render => INSUFFICIENT_EVIDENCE (6)
  const song = {
    id: DEFAULT_CONTROL_SONG_ID,
    title: 'Control',
    type: 'song',
    more_info: { encrypted_media_url: SAMPLE_ENCRYPTED },
  };
  const multiSuite = await runDefaultDiagnosticSuite({
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.startsWith('https://www.jiosaavn.com/api.php')) {
        if (href.includes('search.getResults')) return Response.json({ results: [song] });
        return Response.json({ songs: [song] });
      }
      if (href.startsWith('https://aac.saavncdn.com/')) {
        return new Response('Forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
      if (href.startsWith(VERCEL_PUBLIC_ORIGIN)) {
        if (href.endsWith('/api/version')) {
          return Response.json({
            success: true,
            data: { contractVersion: 1, commit: 'v1', mode: 'redirect', capabilities: ['search', 'audio', 'version'] },
          });
        }
        if (href.includes('/api/search/songs')) return Response.json({ success: true, data: { results: [song] } });
        return new Response(null, {
          status: 302,
          headers: { location: 'https://aac.saavncdn.com/492/track_96.mp4?token=secret123' },
        });
      }
      if (href.startsWith(RENDER_PUBLIC_ORIGIN)) {
        if (href.endsWith('/api/version')) {
          return Response.json({
            success: true,
            data: { contractVersion: 1, commit: 'r1', mode: 'relay', capabilities: ['search', 'audio', 'version'] },
          });
        }
        if (href.includes('/api/search/songs')) return Response.json({ success: true, data: { results: [song] } });
        return new Response(new Uint8Array([1, 2]), {
          status: 206,
          headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1/10' },
        });
      }
      throw new Error(`Unexpected URL: ${href}`);
    },
  });
  assert.equal(multiSuite.exitCode, 6);
  assert.ok(multiSuite.rows.some((r) => r.vantage === 'local-cdn' && r.faultCode === 'INSUFFICIENT_EVIDENCE'));

  // 4. Redaction strips cookies, auth, tokens, L=, signed URLs, and CDN paths
  const dirty =
    'Cookie: L=hindi; session=xyz Authorization: Bearer secretTok https://aac.saavncdn.com/abc/track.mp4?sig=abc&expires=999#frag encrypted_media_url=SECRET';
  const clean = redactDiagnosticString(dirty);
  assert.doesNotMatch(clean, /secretTok|abc\/track|sig=abc|expires=999|#frag|SECRET|session=xyz/);
  assert.match(clean, /https:\/\/aac\.saavncdn\.com\/\[REDACTED_PATH\]/);

  const jsonReport = formatReport(
    {
      mode: 'test',
      exitCode: 2,
      rows: [{ stage: 's', vantage: 'v', operation: 'op', faultCode: 'SCHEMA_DRIFT', detail: dirty }],
    },
    { json: true },
  );
  assert.doesNotMatch(jsonReport, /secretTok|sig=abc|SECRET/);
});

test('inspect-jiosaavn bounds stalled response.text() reads and cleans up action deadline without hanging', async () => {
  const lateRejects = [];
  const stalledRes = {
    url: () => 'https://www.jiosaavn.com/api.php?__call=song.getDetails',
    headers: () => ({ 'content-type': 'application/json', 'content-length': '42' }),
    text: () =>
      new Promise((_, reject) => {
        lateRejects.push(reject);
      }),
  };

  let trackedOpen = 0;
  const direct = await readBoundedCaptureResponse(stalledRes, {
    timeoutMs: 30,
    onUnfinished: () => {
      trackedOpen += 1;
      return { resolve: () => { trackedOpen -= 1; } };
    },
  });
  assert.equal(direct.ok, false);
  assert.equal(direct.reason, 'READ_TIMEOUT');
  assert.equal(direct.timedOut, true);
  assert.equal(trackedOpen, 1);

  // Also verify coordinator detaches listeners, closes on deadline, and captures unfinishedReads
  const listeners = new Map();
  const fakePage = {
    on: (ev, fn) => listeners.set(ev, fn),
    off: (ev, fn) => {
      if (listeners.get(ev) === fn) listeners.delete(ev);
    },
  };
  const coordinator = createCaptureCoordinator({ actionDeadlineMs: 40, opTimeoutMs: 25 });
  coordinator.attachPage(fakePage);
  assert.equal(listeners.size, 4);

  const req = {
    url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults',
    method: () => 'GET',
    resourceType: () => 'xhr',
    headers: () => ({}),
    response: async () => stalledRes,
  };
  listeners.get('request')(req);
  listeners.get('response')({
    request: () => req,
    status: () => 200,
    headers: () => ({ 'content-type': 'application/json', 'content-length': '42' }),
    fromCache: () => false,
  });
  listeners.get('requestfinished')(req);

  const settled = await coordinator.settle();
  assert.equal(settled.unfinishedReads, 1);
  assert.equal(coordinator.unfinishedReads, 1);
  assert.equal(listeners.size, 0);

  // Trigger late rejections to ensure no UnhandledPromiseRejection occurs and counters settle
  for (const reject of lateRejects) reject(new Error('closed late'));
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(trackedOpen, 0);
  assert.equal(coordinator.unfinishedReads, 0);
});

test('inspect-jiosaavn flags missing content-length / gzip for replay and cancels >1 MiB streams', async () => {
  const missingLen = await readBoundedCaptureResponse({
    url: () => 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData',
    headers: () => ({ 'content-type': 'application/json' }),
    text: async () => '{}',
  });
  assert.equal(missingLen.ok, false);
  assert.equal(missingLen.reason, 'MISSING_CONTENT_LENGTH');
  assert.equal(missingLen.needsReplay, true);

  const gzipped = await readBoundedCaptureResponse({
    url: () => 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData',
    headers: () => ({ 'content-type': 'application/json', 'content-encoding': 'gzip', 'content-length': '100' }),
    text: async () => '{}',
  });
  assert.equal(gzipped.ok, false);
  assert.equal(gzipped.reason, 'COMPRESSED_BODY');
  assert.equal(gzipped.needsReplay, true);

  // Streamed replay cancels immediately when chunks exceed maxBytes (1 MiB)
  let cancelled = false;
  let pulls = 0;
  const bigStream = new ReadableStream({
    pull(controller) {
      pulls += 1;
      controller.enqueue(new Uint8Array(600 * 1024));
    },
    cancel() {
      cancelled = true;
    },
  });
  const replay = await replayAllowlistedRequest(
    {
      url: 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData&token=secret',
      method: 'GET',
      hadBrowserCookies: true,
    },
    {
      languages: ['hindi'],
      fetchImpl: async () =>
        new Response(bigStream, { status: 200, headers: { 'content-type': 'application/json' } }),
    },
  );
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'OVER_1MB_LIMIT');
  assert.equal(replay.cancelled, true);
  assert.equal(cancelled, true);
  assert.ok(pulls <= 3);
  assert.doesNotMatch(replay.publicUrl, /secret/);
  assert.ok(replay.diffsFromOriginal.includes('omitted_browser_cookies'));

  // Rejects media CDN host and unsafe POST replay
  const cdnReject = await replayAllowlistedRequest({ url: 'https://aac.saavncdn.com/1/a.mp4', method: 'GET' });
  assert.equal(cdnReject.reason, 'DISALLOWED_REPLAY_HOST');
  const postReject = await replayAllowlistedRequest({ url: 'https://www.jiosaavn.com/api.php', method: 'POST' });
  assert.equal(postReject.reason, 'UNSAFE_REPLAY_METHOD');
});

test('inspect-jiosaavn correlates entities, detects ambiguous ties, verifies stream, and redacts report', () => {
  const events = [
    {
      requestKey: 'req_1',
      operation: 'search.getResults',
      startMs: 50,
      json: {
        results: [
          {
            id: 'songA',
            type: 'song',
            title: 'Same Title',
            perma_url: 'https://www.jiosaavn.com/song/same-title/songA',
            more_info: { artistMap: { primary_artists: [{ name: 'Arijit Singh' }] } },
          },
          {
            id: 'songB',
            type: 'song',
            title: 'Same Title',
            perma_url: 'https://www.jiosaavn.com/song/same-title/songB',
            more_info: { artistMap: { primary_artists: [{ name: 'Arijit Singh' }] } },
          },
        ],
      },
    },
  ];

  // Exact ID match succeeds
  const exact = correlateCapturedEvents(
    { id: 'songB', type: 'song', actionStartMs: 10, actionEndMs: 100 },
    events,
  );
  assert.equal(exact.status, 'matched');
  assert.equal(exact.matchType, 'id');
  assert.equal(exact.candidate.id, 'songB');

  // Title + non-generic artist tie across two songs emits 'ambiguous'
  const tie = correlateCapturedEvents(
    { title: 'Same Title', artist: 'Arijit Singh', type: 'song', actionStartMs: 10, actionEndMs: 100 },
    events,
  );
  assert.equal(tie.status, 'ambiguous');
  assert.equal(tie.candidates.length, 2);

  // Stream verification distinguishes verified CDN playback vs blob without network corroboration
  const verified = classifyStreamPlayback(
    {
      currentSrc: 'https://aac.saavncdn.com/123/track_96.mp4',
      events: ['canplay', 'playing'],
      currentTimeStart: 0,
      currentTimeEnd: 1.4,
      duration: 210,
    },
    [
      {
        startMs: 60,
        url: 'https://aac.saavncdn.com/123/track_96.mp4?token=sig',
        status: 206,
        contentType: 'audio/mp4',
        requestRange: 'bytes=0-1023',
        contentRange: 'bytes 0-1023/5000',
      },
    ],
    { startMs: 10, endMs: 100 },
  );
  assert.equal(verified.playable, true);
  assert.equal(verified.status, 'verified');

  const blobInconclusive = classifyStreamPlayback(
    { currentSrc: 'blob:https://www.jiosaavn.com/uuid', events: ['canplay', 'playing'], currentTimeStart: 0, currentTimeEnd: 1 },
    [],
    { startMs: 10, endMs: 100 },
  );
  assert.equal(blobInconclusive.playable, false);
  assert.equal(blobInconclusive.status, 'inconclusive');

  // Positive-allowlist redaction strips cookies, tokens, signed URLs, and ciphertext
  const redacted = redactCaptureReport({
    mode: 'capture',
    targetUrl: 'https://www.jiosaavn.com/search?q=tum&token=secretTok#frag',
    requests: [
      {
        requestKey: 'req_1',
        url: 'https://aac.saavncdn.com/492/secret_track.mp4?sig=xyz&expires=123',
        status: 206,
        contentType: 'audio/mp4',
        requestRange: 'bytes=0-1',
        contentRange: 'bytes 0-1/10',
      },
    ],
    domSelection: {
      title: 'Safe Title',
      encrypted_media_url: SAMPLE_ENCRYPTED,
      cookie: 'L=hindi; secret=1',
      token: 'tok123',
    },
    warnings: ['Authorization: Bearer secretBearer token=inlineTok'],
  });
  const serialized = JSON.stringify(redacted);
  assert.doesNotMatch(serialized, /secretTok|secret_track|sig=xyz|expires=123|#frag|secret=1|tok123|secretBearer|inlineTok/);
  assert.doesNotMatch(serialized, new RegExp(SAMPLE_ENCRYPTED));
  assert.match(serialized, /https:\/\/aac\.saavncdn\.com\/\[REDACTED_PATH\]/);
});

test('scripts/package.json and scripts/package-lock.json are valid matching JSON', async () => {
  const pkg = JSON.parse(await readFile(resolve(SAAVN_ROOT, 'scripts/package.json'), 'utf8'));
  const lock = JSON.parse(await readFile(resolve(SAAVN_ROOT, 'scripts/package-lock.json'), 'utf8'));
  assert.equal(pkg.name, lock.name);
  assert.equal(pkg.private, true);
  assert.equal(pkg.dependencies.playwright, lock.packages[''].dependencies.playwright);
  assert.equal(lock.packages['node_modules/playwright'].version, pkg.dependencies.playwright);
});

test('diagnose-saavn enforces 429 text/html challenge stop, Retry-After 8s skip, stalled 200 timeout, empty control miss, lookup parity, and total budget cap', async () => {
  // 1. 429 text/html stops as CHALLENGE_DETECTED without sleeping or retrying
  let html429Calls = 0;
  let html429Slept = 0;
  const html429Probe = await executeBoundedProbe({
    fetchImpl: async () => {
      html429Calls += 1;
      return new Response('<html><body>cf-chl challenge</body></html>', {
        status: 429,
        headers: { 'content-type': 'text/html', 'retry-after': '2' },
      });
    },
    sleep: async (ms) => {
      html429Slept += ms;
    },
    budgetEndMs: Date.now() + 20_000,
    url: 'https://www.jiosaavn.com/api.php',
  });
  assert.equal(html429Calls, 1);
  assert.equal(html429Slept, 0);
  assert.equal(html429Probe.faultCode, 'CHALLENGE_DETECTED');

  // 2. Retry-After 8s exceeds 5s max retry allowance: skip sleep/retry immediately and report retryAfterSec: 8
  let rate8Calls = 0;
  let rate8Slept = 0;
  const rate8Probe = await executeBoundedProbe({
    fetchImpl: async () => {
      rate8Calls += 1;
      return new Response('rate limit', {
        status: 429,
        headers: { 'content-type': 'text/plain', 'retry-after': '8' },
      });
    },
    sleep: async (ms) => {
      rate8Slept += ms;
    },
    budgetEndMs: Date.now() + 30_000,
    url: 'https://www.jiosaavn.com/api.php',
  });
  assert.equal(rate8Calls, 1);
  assert.equal(rate8Slept, 0);
  assert.equal(rate8Probe.faultCode, 'RATE_LIMITED');
  assert.equal(rate8Probe.retryAfterSec, 8);

  // 3. Stalled 200 body timeout fails as ORIGIN_TIMEOUT (never ok: true) with non-blocking cancel
  let cancelCalled = false;
  const stalled200 = await executeBoundedProbe({
    fetchImpl: async () =>
      new Response(
        new ReadableStream({
          pull() {
            return new Promise(() => {});
          },
          cancel() {
            cancelCalled = true;
            return new Promise(() => {});
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    budgetEndMs: Date.now() + 10_000,
    probeTimeoutMs: 25,
    url: 'https://www.jiosaavn.com/api.php',
  });
  assert.equal(stalled200.ok, false);
  assert.equal(stalled200.faultCode, 'ORIGIN_TIMEOUT');
  assert.equal(cancelCalled, true);

  // 4. Lookup parity: unrelated songs[] must not hide valid payload[id], and untagged payload[id] is rejected
  const keyedMatch = await classifySongMediaResolution({
    payload: {
      songs: [{ title: 'Untagged' }],
      s1: { id: 's1', more_info: { encrypted_media_url: SAMPLE_ENCRYPTED } },
    },
    songId: 's1',
  });
  assert.equal(keyedMatch.faultCode, 'OK');
  const untaggedKey = await classifySongMediaResolution({
    payload: {
      s1: { title: 'Missing id field', more_info: { encrypted_media_url: SAMPLE_ENCRYPTED } },
    },
    songId: 's1',
  });
  assert.equal(untaggedKey.faultCode, 'CATALOG_MISS');

  // 5. Two empty control searches fail as CATALOG_MISS (exit 2)
  const emptySearchSuite = await runDefaultDiagnosticSuite({
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('search.getResults')) return Response.json({ results: [] });
      if (href.includes('song.getDetails')) {
        return Response.json({ songs: [{ id: DEFAULT_CONTROL_SONG_ID, more_info: { encrypted_media_url: SAMPLE_ENCRYPTED } }] });
      }
      if (href.startsWith('https://aac.saavncdn.com/')) {
        return new Response(new Uint8Array([1]), { status: 206, headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/10' } });
      }
      if (href.endsWith('/api/version')) {
        return Response.json({
          success: true,
          data: { contractVersion: 1, commit: 'v1', mode: href.startsWith(VERCEL_PUBLIC_ORIGIN) ? 'redirect' : 'relay', capabilities: ['search', 'audio', 'version'] },
        });
      }
      if (href.includes('/api/search/songs')) return Response.json({ success: true, data: { results: [] } });
      if (href.startsWith(VERCEL_PUBLIC_ORIGIN)) {
        return new Response(null, { status: 302, headers: { location: 'https://aac.saavncdn.com/492/track_96.mp4' } });
      }
      return new Response(new Uint8Array([1, 2]), { status: 206, headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1/10' } });
    },
  });
  assert.equal(emptySearchSuite.exitCode, 2);
  assert.ok(emptySearchSuite.rows.some((r) => r.stage === 'upstream_search' && r.faultCode === 'CATALOG_MISS'));
  assert.ok(emptySearchSuite.rows.some((r) => r.vantage === 'vercel-public' && r.stage === 'origin_search' && r.faultCode === 'CATALOG_MISS'));

  // 6. Challenge on api.php halts automated probing immediately without calling song.getDetails or origins
  const seenAfterChallenge = [];
  const challengeHalted = await runDefaultDiagnosticSuite({
    fetchImpl: async (url) => {
      seenAfterChallenge.push(String(url));
      return new Response('<html><body>Attention Required! | Cloudflare</body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html' },
      });
    },
  });
  assert.equal(challengeHalted.exitCode, 4);
  assert.equal(seenAfterChallenge.length, 1);

  // 7. Non-challenge 403 on api.php still checks public origins, while total budget cap stops remaining probes
  let clock = 1_000_000;
  const budgetSeen = [];
  const budgetRes = await runDefaultDiagnosticSuite({
    now: () => clock,
    totalBudgetMs: 2000,
    probeTimeoutMs: 800,
    fetchImpl: async (url) => {
      budgetSeen.push(String(url));
      clock += 600;
      if (String(url).startsWith('https://www.jiosaavn.com/api.php')) {
        return new Response('forbidden', { status: 403, headers: { 'content-type': 'text/plain' } });
      }
      return Response.json({
        success: true,
        data: { contractVersion: 1, commit: 'v1', mode: 'redirect', capabilities: ['search', 'audio', 'version'] },
      });
    },
  });
  assert.ok(budgetSeen.some((u) => u.startsWith(VERCEL_PUBLIC_ORIGIN)), 'non-challenge 403 should still check public origin');
  assert.ok(budgetRes.rows.some((r) => r.faultCode === 'ORIGIN_TIMEOUT'));
  assert.ok(clock - 1_000_000 <= 2500, 'dynamic budget should prevent running beyond totalBudgetMs');
});

test('inspect-jiosaavn runLiveCapture wires DOM selection, replay JSON, correlation, strict playback, CDN redaction, coordinator close, and concurrency cap', async () => {
  // 1. correlateMediaPlayback rejects unrelated/pre-existing CDN requests
  const unrelatedPlayback = correlateMediaPlayback(
    {
      currentSrc: 'https://aac.saavncdn.com/123/selected_96.mp4',
      events: ['canplay', 'playing'],
      currentTimeStart: 0,
      currentTimeEnd: 1.5,
    },
    [
      {
        startMs: 50,
        url: 'https://aac.saavncdn.com/999/unrelated_96.mp4?token=abc',
        status: 206,
        contentType: 'audio/mp4',
      },
    ],
    { startMs: 10, endMs: 100 },
  );
  assert.equal(unrelatedPlayback.playable, false);
  assert.equal(unrelatedPlayback.status, 'unverified');
  assert.equal(unrelatedPlayback.reason, 'UNRELATED_CDN_REQUEST');

  // 2. Coordinator close() resolves queued pending promises immediately & caps concurrent live reads <= 2
  const listeners = new Map();
  const fakePage = {
    on: (ev, fn) => listeners.set(ev, fn),
    off: (ev, fn) => {
      if (listeners.get(ev) === fn) listeners.delete(ev);
    },
  };
  let liveReads = 0;
  let peakLiveReads = 0;
  const resolvers = [];
  const capCoordinator = createCaptureCoordinator({
    actionDeadlineMs: 5000,
    opTimeoutMs: 20,
    maxConcurrentReads: 2,
    maxBodiesPerAction: 8,
  });
  capCoordinator.attachPage(fakePage);

  for (let i = 0; i < 4; i++) {
    const req = {
      url: () => `https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=s${i}`,
      method: () => 'GET',
      resourceType: () => 'xhr',
      headers: () => ({}),
      response: async () => ({
        url: () => `https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=s${i}`,
        headers: () => ({ 'content-type': 'application/json', 'content-length': '10' }),
        text: () => {
          liveReads += 1;
          peakLiveReads = Math.max(peakLiveReads, liveReads);
          return new Promise((resolve) => {
            resolvers.push(() => {
              liveReads -= 1;
              resolve('{}');
            });
          });
        },
      }),
    };
    listeners.get('request')(req);
    listeners.get('response')({
      request: () => req,
      status: () => 200,
      headers: () => ({ 'content-type': 'application/json', 'content-length': '10' }),
      fromCache: () => false,
    });
    listeners.get('requestfinished')(req);
  }

  // Wait past opTimeoutMs (20ms): queued reads 3 & 4 must NOT start while reads 1 & 2 are still unsettled
  await new Promise((r) => setTimeout(r, 45));
  assert.equal(peakLiveReads, 2);

  // Calling close() + settle() while items 3 & 4 are still queued must settle immediately without hanging
  capCoordinator.close();
  const capSettled = await capCoordinator.settle();
  assert.equal(capSettled.events.length, 4);
  assert.equal(capSettled.events[2].bodyStatus, 'CLOSED_SKIPPED');
  while (resolvers.length) resolvers.shift()();

  // 3. End-to-end runLiveCapture with mocked Playwright browser/page:
  //    browser-captured identity search feeds correlation, while gzipped launch request triggers separated streamed-replay
  const mockListeners = new Map();
  let browserClosed = false;
  const searchPayloadText = JSON.stringify({
    results: [
      {
        id: 'song-live-1',
        type: 'song',
        title: 'Tum Hi',
        perma_url: 'https://www.jiosaavn.com/song/tum-hi/song-live-1',
        more_info: { artistMap: { primary_artists: [{ name: 'Arijit Singh' }] } },
      },
    ],
  });
  const mockPage = {
    on: (ev, fn) => mockListeners.set(ev, fn),
    off: (ev, fn) => {
      if (mockListeners.get(ev) === fn) mockListeners.delete(ev);
    },
    addInitScript: async () => {},
    goto: async () => {
      // Request 1: identity-encoded search JSON captured directly by browser
      const apiReq = {
        url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=tum',
        method: () => 'GET',
        resourceType: () => 'xhr',
        headers: () => ({ cookie: 'L=hindi' }),
        response: async () => ({
          url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=tum',
          headers: () => ({
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(searchPayloadText, 'utf8')),
          }),
          text: async () => searchPayloadText,
        }),
      };
      mockListeners.get('request')(apiReq);
      mockListeners.get('response')({
        request: () => apiReq,
        status: () => 200,
        headers: () => ({
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(searchPayloadText, 'utf8')),
        }),
        fromCache: () => false,
      });
      mockListeners.get('requestfinished')(apiReq);

      // Request 2: gzipped launch JSON -> triggers separated streamed-replay without mutating browser event
      const launchReq = {
        url: () => 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData',
        method: () => 'GET',
        resourceType: () => 'xhr',
        headers: () => ({ cookie: 'L=hindi' }),
      };
      mockListeners.get('request')(launchReq);
      mockListeners.get('response')({
        request: () => launchReq,
        status: () => 200,
        headers: () => ({ 'content-type': 'application/json', 'content-encoding': 'gzip' }),
        fromCache: () => false,
      });
      mockListeners.get('requestfinished')(launchReq);

      // Request 3: CDN audio request with secret path & query token
      const cdnReq = {
        url: () => 'https://aac.saavncdn.com/492/secret_audio_path_96.mp4?sig=secretSig',
        method: () => 'GET',
        resourceType: () => 'media',
        headers: () => ({ range: 'bytes=0-1023' }),
      };
      mockListeners.get('request')(cdnReq);
      mockListeners.get('response')({
        request: () => cdnReq,
        status: () => 206,
        headers: () => ({ 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1023/9000' }),
        fromCache: () => false,
      });
      mockListeners.get('requestfinished')(cdnReq);

      return { status: () => 200 };
    },
    evaluate: async (fn) => {
      const src = String(fn);
      if (src.includes('innerText')) return 'Home Trending';
      return {
        domSelection: {
          id: 'song-live-1',
          type: 'song',
          url: 'https://www.jiosaavn.com/song/tum-hi/song-live-1',
          title: 'Tum Hi',
          artist: 'Arijit Singh',
        },
        mediaState: {
          currentSrc: 'https://aac.saavncdn.com/492/secret_audio_path_96.mp4',
          events: ['canplay', 'playing'],
          currentTimeStart: 0,
          currentTimeEnd: 2.1,
          duration: 240,
        },
      };
    },
  };
  const mockPlaywright = {
    chromium: {
      executablePath: () => '/usr/bin/chromium',
      launch: async () => ({
        version: () => '134.0',
        newContext: async () => ({
          newPage: async () => mockPage,
          close: async () => {},
        }),
        close: async () => {
          browserClosed = true;
        },
      }),
    },
  };

  const report = await runLiveCapture({
    targetUrl: 'https://www.jiosaavn.com/',
    actionDeadlineMs: 2000,
    playwrightImpl: mockPlaywright,
    fetchImpl: async () =>
      Response.json({
        new_trending: [{ id: 'launch-1', type: 'song', title: 'Launch Song' }],
      }),
  });

  assert.equal(browserClosed, true);
  assert.equal(report.exitCode, 0);
  assert.equal(report.clickPerformed, false);
  assert.equal(report.domSelection.id, 'song-live-1');
  assert.equal(report.correlation.status, 'matched');
  assert.equal(report.correlation.matchType, 'id');
  assert.equal(report.correlation.candidate.id, 'song-live-1');
  assert.equal(report.playback.playable, true);
  assert.equal(report.playback.status, 'verified');
  assert.equal(report.replays.length, 1);
  assert.equal(report.replays[0].source, 'streamed-replay');
  assert.equal(report.replays[0].ok, true);
  const launchEvent = report.requests.find((r) => r.operation === 'webapi.getLaunchData');
  assert.equal(launchEvent.bodyStatus, 'COMPRESSED_BODY');

  const cdnEntry = report.requests.find((r) => r.host === 'aac.saavncdn.com');
  assert.equal(cdnEntry.pathname, '[REDACTED_CDN_PATH]');
  assert.equal(cdnEntry.operation, '[REDACTED_CDN_PATH]');
  assert.doesNotMatch(JSON.stringify(report), /secret_audio_path|secretSig/);
});

test('diagnose-saavn halts on stalled 429/403/503 text/html as CHALLENGE_DETECTED before probeTimeoutMs and preserves ORIGIN_TIMEOUT on stalled 200 CDN probe', async () => {
  const makeStalledStream = (onCancel) =>
    new ReadableStream({
      pull() {
        return new Promise(() => {});
      },
      cancel() {
        onCancel?.();
      },
    });

  // 1. Stalled 429, 403, and 503 text/html responses return CHALLENGE_DETECTED immediately (<< probeTimeoutMs) and halt before Render
  const song = {
    id: DEFAULT_CONTROL_SONG_ID,
    title: 'Control',
    type: 'song',
    more_info: { encrypted_media_url: SAMPLE_ENCRYPTED },
  };
  const probeTimeoutMs = 500;
  for (const status of [429, 403, 503]) {
    let stalledCancelled = false;
    const seenUrls = [];
    const startedAtMs = Date.now();
    const stalledChallengeSuite = await runDefaultDiagnosticSuite({
      probeTimeoutMs,
      fetchImpl: async (url) => {
        const href = String(url);
        seenUrls.push(href);
        if (href.includes('search.getResults')) return Response.json({ results: [song] });
        if (href.includes('song.getDetails')) return Response.json({ songs: [song] });
        if (href.startsWith('https://aac.saavncdn.com/')) {
          return new Response(new Uint8Array([1]), {
            status: 206,
            headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/10' },
          });
        }
        if (href.startsWith(VERCEL_PUBLIC_ORIGIN)) {
          return new Response(
            makeStalledStream(() => {
              stalledCancelled = true;
            }),
            {
              status,
              headers: {
                'content-type': 'text/html; charset=utf-8',
                ...(status === 429 ? { 'retry-after': '1' } : {}),
              },
            },
          );
        }
        throw new Error(`Should have halted before ${href}`);
      },
    });
    const elapsedMs = Date.now() - startedAtMs;
    assert.equal(stalledCancelled, true, `expected stalled ${status} body stream to be cancelled`);
    assert.equal(stalledChallengeSuite.exitCode, 4);
    assert.ok(
      elapsedMs < probeTimeoutMs / 2,
      `expected stalled ${status} text/html early classification << ${probeTimeoutMs}ms, got ${elapsedMs}ms`,
    );
    assert.ok(
      stalledChallengeSuite.rows.some((r) => r.vantage === 'vercel-public' && r.faultCode === 'CHALLENGE_DETECTED'),
    );
    assert.equal(
      seenUrls.some((u) => u.startsWith(RENDER_PUBLIC_ORIGIN)),
      false,
    );
  }

  // 2. Stalled 200 CDN probe preserves ORIGIN_TIMEOUT in local_cdn row (never overwritten to CDN_FETCH_REJECTED)
  const cdnTimeoutSuite = await runDefaultDiagnosticSuite({
    probeTimeoutMs: 30,
    fetchImpl: async (url) => {
      const href = String(url);
      if (href.includes('search.getResults')) return Response.json({ results: [song] });
      if (href.includes('song.getDetails')) return Response.json({ songs: [song] });
      if (href.startsWith('https://aac.saavncdn.com/')) {
        return new Response(makeStalledStream(), {
          status: 200,
          headers: { 'content-type': 'text/plain' },
        });
      }
      if (href.endsWith('/api/version')) {
        return Response.json({
          success: true,
          data: {
            contractVersion: 1,
            commit: 'ok',
            mode: href.startsWith(VERCEL_PUBLIC_ORIGIN) ? 'redirect' : 'relay',
            capabilities: ['search', 'audio', 'version'],
          },
        });
      }
      if (href.includes('/api/search/songs')) return Response.json({ success: true, data: { results: [song] } });
      if (href.startsWith(VERCEL_PUBLIC_ORIGIN)) {
        return new Response(null, { status: 302, headers: { location: 'https://aac.saavncdn.com/492/track_96.mp4' } });
      }
      return new Response(new Uint8Array([1, 2]), {
        status: 206,
        headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1/10' },
      });
    },
  });
  const localCdnRow = cdnTimeoutSuite.rows.find((r) => r.stage === 'local_cdn');
  assert.equal(localCdnRow?.faultCode, 'ORIGIN_TIMEOUT');
  assert.equal(cdnTimeoutSuite.exitCode, 5);
});

test('inspect-jiosaavn requires entity corroboration for blob: playback and fires watchdog on stalled browser.close()', async () => {
  // 1. blob: playback with unrelated in-window CDN URL returns inconclusive (playable: false)
  const domSelection = { id: 'song-blob-1', type: 'song', title: 'Control', actionStartMs: 10, actionEndMs: 200 };
  const apiEvents = [
    {
      requestKey: 'req_song',
      startMs: 20,
      json: {
        songs: [
          {
            id: 'song-blob-1',
            type: 'song',
            title: 'Control',
            more_info: { encrypted_media_url: SAMPLE_ENCRYPTED },
          },
        ],
      },
    },
    {
      requestKey: 'req_unrelated_cdn',
      startMs: 50,
      url: 'https://aac.saavncdn.com/999/unrelated_track_96.mp4?token=sig',
      status: 206,
      contentType: 'audio/mp4',
    },
  ];
  const correlation = correlateCapturedEvents(domSelection, apiEvents);
  assert.equal(correlation.status, 'matched');

  const blobUnrelated = correlateMediaPlayback(
    {
      currentSrc: 'blob:https://www.jiosaavn.com/blob-uuid',
      events: ['canplay', 'playing'],
      currentTimeStart: 0,
      currentTimeEnd: 1.8,
    },
    apiEvents,
    { startMs: 10, endMs: 200 },
    { domSelection, correlation },
  );
  assert.equal(blobUnrelated.playable, false);
  assert.equal(blobUnrelated.status, 'inconclusive');
  assert.equal(blobUnrelated.isBlob, true);

  // Matching entity's decrypted track path stem verifies blob: playback
  const blobMatched = correlateMediaPlayback(
    {
      currentSrc: 'blob:https://www.jiosaavn.com/blob-uuid',
      events: ['canplay', 'playing'],
      currentTimeStart: 0,
      currentTimeEnd: 1.8,
    },
    [
      apiEvents[0],
      {
        requestKey: 'req_matched_cdn',
        startMs: 55,
        url: 'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_320.mp4?token=sig',
        status: 206,
        contentType: 'audio/mp4',
      },
    ],
    { startMs: 10, endMs: 200 },
    { domSelection, correlation },
  );
  assert.equal(blobMatched.playable, true);
  assert.equal(blobMatched.status, 'verified');

  // 2. Stalled browser.close() emits report via onReport BEFORE teardown hang and triggers watchdog cleanup
  let watchdogCount = 0;
  let emittedBeforeClose = false;
  let closeStarted = false;
  let emittedReport = null;
  const listeners = new Map();
  const stalledClosePlaywright = {
    chromium: {
      executablePath: () => '/usr/bin/chromium',
      launch: async () => ({
        version: () => '134.0',
        newContext: async () => ({
          newPage: async () => ({
            on: (ev, fn) => listeners.set(ev, fn),
            off: (ev, fn) => {
              if (listeners.get(ev) === fn) listeners.delete(ev);
            },
            addInitScript: async () => {},
            goto: async () => ({ status: () => 200 }),
            evaluate: async (fn) => (String(fn).includes('innerText') ? 'Home' : null),
          }),
          close: async () => {},
        }),
        close: () => {
          closeStarted = true;
          return new Promise(() => {});
        },
      }),
    },
  };

  const watchdogReport = await runLiveCapture({
    targetUrl: 'https://www.jiosaavn.com/',
    actionDeadlineMs: 100,
    watchdogTimeoutMs: 40,
    playwrightImpl: stalledClosePlaywright,
    onReport: (r) => {
      emittedBeforeClose = !closeStarted;
      emittedReport = r;
    },
    onWatchdogTimeout: () => {
      watchdogCount += 1;
    },
  });
  assert.equal(watchdogCount, 1);
  assert.equal(emittedBeforeClose, true, 'report must emit before browser.close() can stall');
  assert.equal(emittedReport.clickPerformed, false);
  assert.equal(watchdogReport.exitCode, 0);
});

test('inspect-jiosaavn addInitScript records redacted blob: MediaSource provenance and correlates playback', async () => {
  const listeners = new Map();
  const docListeners = new Map();
  const audioEl = {
    currentSrc: '',
    src: '',
    currentTime: 0,
    duration: 210,
  };

  class MockSourceBuffer {
    appendBuffer() {}
  }
  class MockMediaSource {
    addSourceBuffer() {
      return new MockSourceBuffer();
    }
  }
  const MockURL = class extends URL {};
  let blobSeq = 0;
  MockURL.createObjectURL = () => `blob:https://www.jiosaavn.com/live-mse-uuid-${++blobSeq}`;

  const signedSegmentUrl = 'https://aac.saavncdn.com/492/mse_segment_track_96.mp4?sig=superSecretMseSig&expires=9999';
  const sandbox = {
    URL: MockURL,
    MediaSource: MockMediaSource,
    SourceBuffer: MockSourceBuffer,
    ArrayBuffer,
    WeakMap,
    Number,
    Array,
    String,
    window: {
      location: { href: 'https://www.jiosaavn.com/' },
      __m14uDomSelection: {
        id: 'song-mse-1',
        type: 'song',
        url: 'https://www.jiosaavn.com/song/mse-song/song-mse-1',
        title: 'MSE Song',
        artist: 'Artist',
      },
      fetch: async () => ({
        url: signedSegmentUrl,
        arrayBuffer: async () => new ArrayBuffer(16),
      }),
    },
    document: {
      body: { innerText: 'Home MSE Player' },
      addEventListener: (ev, fn) => docListeners.set(ev, fn),
      querySelector: (sel) => (sel === 'audio, video' ? audioEl : null),
    },
  };
  sandbox.fetch = sandbox.window.fetch;
  vm.createContext(sandbox);

  const mockPage = {
    on: (ev, fn) => listeners.set(ev, fn),
    off: (ev, fn) => {
      if (listeners.get(ev) === fn) listeners.delete(ev);
    },
    addInitScript: async (fn) => {
      vm.runInContext(`(${fn.toString()})()`, sandbox);
      sandbox.fetch = sandbox.window.fetch;
    },
    goto: async () => {
      const searchText = JSON.stringify({
        results: [
          {
            id: 'song-mse-1',
            type: 'song',
            title: 'MSE Song',
            perma_url: 'https://www.jiosaavn.com/song/mse-song/song-mse-1',
            more_info: { artistMap: { primary_artists: [{ name: 'Artist' }] } },
          },
        ],
      });
      const apiReq = {
        url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=mse',
        method: () => 'GET',
        resourceType: () => 'xhr',
        headers: () => ({}),
        response: async () => ({
          url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=mse',
          headers: () => ({
            'content-type': 'application/json',
            'content-length': String(Buffer.byteLength(searchText, 'utf8')),
          }),
          text: async () => searchText,
        }),
      };
      listeners.get('request')(apiReq);
      listeners.get('response')({
        request: () => apiReq,
        status: () => 200,
        headers: () => ({
          'content-type': 'application/json',
          'content-length': String(Buffer.byteLength(searchText, 'utf8')),
        }),
        fromCache: () => false,
      });
      listeners.get('requestfinished')(apiReq);

      const ms = new sandbox.MediaSource();
      const blobUrl = sandbox.URL.createObjectURL(ms);
      audioEl.currentSrc = blobUrl;
      const sb = ms.addSourceBuffer('audio/mp4');
      const res = await sandbox.window.fetch(signedSegmentUrl);
      const buf = await res.arrayBuffer();
      sb.appendBuffer(buf);

      docListeners.get('canplay')?.({ target: audioEl });
      audioEl.currentTime = 1.5;
      docListeners.get('playing')?.({ target: audioEl });

      const cdnReq = {
        url: () => signedSegmentUrl,
        method: () => 'GET',
        resourceType: () => 'media',
        headers: () => ({ range: 'bytes=0-1023' }),
      };
      listeners.get('request')(cdnReq);
      listeners.get('response')({
        request: () => cdnReq,
        status: () => 206,
        headers: () => ({ 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1023/5000' }),
        fromCache: () => false,
      });
      listeners.get('requestfinished')(cdnReq);

      return { status: () => 200 };
    },
    evaluate: async (fn) => JSON.parse(JSON.stringify(vm.runInContext(`(${fn.toString()})()`, sandbox))),
  };

  const report = await runLiveCapture({
    targetUrl: 'https://www.jiosaavn.com/',
    actionDeadlineMs: 2000,
    playwrightImpl: {
      chromium: {
        executablePath: () => '/usr/bin/chromium',
        launch: async () => ({
          version: () => '134.0',
          newContext: async () => ({
            newPage: async () => mockPage,
            close: async () => {},
          }),
          close: async () => {},
        }),
      },
    },
    fetchImpl: async () =>
      Response.json({
        results: [
          {
            id: 'song-mse-1',
            type: 'song',
            title: 'MSE Song',
            perma_url: 'https://www.jiosaavn.com/song/mse-song/song-mse-1',
            more_info: { artistMap: { primary_artists: [{ name: 'Artist' }] } },
          },
        ],
      }),
  });

  assert.equal(report.exitCode, 0);
  assert.equal(report.playback.playable, true);
  assert.equal(report.playback.status, 'verified');
  assert.equal(report.playback.isBlob, true);
  assert.equal(report.domSelection.mediaSourceProvenance.length, 1);
  assert.equal(report.domSelection.mediaSourceProvenance[0].blobUrl, 'blob:[REDACTED]');
  assert.deepEqual(report.domSelection.mediaSourceProvenance[0].sourceUrls, ['https://aac.saavncdn.com/[REDACTED_PATH]']);
  assert.deepEqual(report.domSelection.mediaSourceProvenance[0].segmentUrls, ['https://aac.saavncdn.com/[REDACTED_PATH]']);
  assert.doesNotMatch(JSON.stringify(report), /superSecretMseSig|live-mse-uuid|mse_segment_track/);

  // Negative check: unrelated fetch + untracked buffer passed to appendBuffer must NOT corroborate the blob.
  const ms2 = new sandbox.MediaSource();
  const blobUrl2 = sandbox.URL.createObjectURL(ms2);
  audioEl.currentSrc = blobUrl2;
  const sb2 = ms2.addSourceBuffer('audio/mp4');
  await sandbox.window.fetch('https://aac.saavncdn.com/999/unrelated_prefetch_96.mp4');
  sb2.appendBuffer(new ArrayBuffer(8));
  const untrackedState = JSON.parse(JSON.stringify(vm.runInContext('window.__m14uMediaState', sandbox)));
  const entry2 = untrackedState.mediaSourceProvenance.find((item) => item.blobUrl === blobUrl2);
  assert.deepEqual(entry2?.segmentUrls ?? [], []);
  const untrackedPlayback = correlateMediaPlayback(
    { ...untrackedState, currentSrc: blobUrl2, currentTimeStart: 0, currentTimeEnd: 1.2 },
    [
      {
        url: 'https://aac.saavncdn.com/999/unrelated_prefetch_96.mp4',
        method: 'GET',
        resourceType: 'media',
        status: 206,
        contentType: 'audio/mp4',
        startMs: 10,
        endMs: 20,
      },
    ],
    { startMs: 0, endMs: 500 },
    { domSelection: { id: 'song-mse-1', mediaSourceProvenance: [entry2] }, correlation: report.correlation },
  );
  assert.equal(untrackedPlayback.playable, false);
  assert.equal(untrackedPlayback.status, 'inconclusive');
});

test('inspect-jiosaavn scopes the pinned-element click action window and keeps separated replays from overwriting browser correlation', async () => {
  // 1. Real click-through scopes actionStartMs/actionEndMs around click, ignoring pre-click navigation requests
  let clock = 100;
  const listeners = new Map();
  let clicked = false;
  const clickPage = {
    on: (ev, fn) => listeners.set(ev, fn),
    off: (ev, fn) => {
      if (listeners.get(ev) === fn) listeners.delete(ev);
    },
    addInitScript: async () => {},
    goto: async () => {
      // Pre-click navigation request (startMs = 110) must NOT match post-click correlation
      const prePayload = JSON.stringify({
        results: [{ id: 'clicked-song-1', type: 'song', title: 'Pre Song', perma_url: 'https://www.jiosaavn.com/song/pre/clicked-song-1' }],
      });
      const preReq = {
        url: () => 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData',
        method: () => 'GET',
        resourceType: () => 'xhr',
        headers: () => ({}),
        response: async () => ({
          url: () => 'https://www.jiosaavn.com/api.php?__call=webapi.getLaunchData',
          headers: () => ({ 'content-type': 'application/json', 'content-length': String(prePayload.length) }),
          text: async () => prePayload,
        }),
      };
      clock = 110;
      listeners.get('request')(preReq);
      listeners.get('response')({
        request: () => preReq,
        status: () => 200,
        headers: () => ({ 'content-type': 'application/json', 'content-length': String(prePayload.length) }),
        fromCache: () => false,
      });
      listeners.get('requestfinished')(preReq);
      clock = 150;
      return { status: () => 200 };
    },
    locator: () => ({
      first: () => ({
        elementHandle: async () => ({
          evaluate: async (fn) => fn({
            dataset: { songId: 'clicked-song-1', type: 'song', title: 'Clicked Song', artist: 'Artist' },
          }),
          click: async () => {
            clicked = true;
            clock = 210;
            const postPayload = JSON.stringify({
              songs: [{ id: 'clicked-song-1', type: 'song', title: 'Clicked Song', perma_url: 'https://www.jiosaavn.com/song/clicked/clicked-song-1' }],
            });
            const clickApiReq = {
              url: () => 'https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=clicked-song-1',
              method: () => 'GET',
              resourceType: () => 'xhr',
              headers: () => ({}),
              response: async () => ({
                url: () => 'https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=clicked-song-1',
                headers: () => ({ 'content-type': 'application/json', 'content-length': String(postPayload.length) }),
                text: async () => postPayload,
              }),
            };
            listeners.get('request')(clickApiReq);
            listeners.get('response')({
              request: () => clickApiReq,
              status: () => 200,
              headers: () => ({ 'content-type': 'application/json', 'content-length': String(postPayload.length) }),
              fromCache: () => false,
            });
            listeners.get('requestfinished')(clickApiReq);

            const clickCdnReq = {
              url: () => 'https://aac.saavncdn.com/492/clicked_track_96.mp4?token=abc',
              method: () => 'GET',
              resourceType: () => 'media',
              headers: () => ({ range: 'bytes=0-1023' }),
            };
            clock = 225;
            listeners.get('request')(clickCdnReq);
            listeners.get('response')({
              request: () => clickCdnReq,
              status: () => 206,
              headers: () => ({ 'content-type': 'audio/mp4', 'content-range': 'bytes 0-1023/4000' }),
              fromCache: () => false,
            });
            listeners.get('requestfinished')(clickCdnReq);
            clock = 250;
          },
        }),
      }),
    }),
    evaluate: async (fn) => {
      if (String(fn).includes('innerText')) return 'Home';
      return {
        hasCandidate: true,
        domSelection: {
          id: 'clicked-song-1',
          type: 'song',
          url: 'https://www.jiosaavn.com/song/clicked/clicked-song-1',
          title: 'Clicked Song',
          artist: 'Artist',
        },
        mediaState: clicked
          ? {
              currentSrc: 'https://aac.saavncdn.com/492/clicked_track_96.mp4',
              events: ['canplay', 'playing'],
              currentTimeStart: 0,
              currentTimeEnd: 1.5,
              duration: 180,
            }
          : null,
      };
    },
  };

  const clickReport = await runLiveCapture({
    targetUrl: 'https://www.jiosaavn.com/',
    actionDeadlineMs: 2000,
    now: () => clock,
    playwrightImpl: {
      chromium: {
        executablePath: () => '/usr/bin/chromium',
        launch: async () => ({
          version: () => '134.0',
          newContext: async () => ({
            newPage: async () => clickPage,
            close: async () => {},
          }),
          close: async () => {},
        }),
      },
    },
  });
  assert.equal(clickReport.clickPerformed, true);
  assert.equal(clickReport.actionWindow.clickPerformed, true);
  assert.equal(clickReport.actionWindow.clickStartMs, 150);
  assert.equal(clickReport.actionWindow.clickEndMs, 250);
  assert.equal(clickReport.domSelection.actionStartMs, 150);
  assert.equal(clickReport.domSelection.actionEndMs, 250);
  assert.equal(clickReport.correlation.status, 'matched');
  assert.equal(clickReport.correlation.candidate.operation, 'song.getDetails');
  assert.equal(clickReport.playback.playable, true);

  // 2. Separated replay: when browser only captured gzipped response, correlation stays 'unmatched'
  //    while replays[0] records source: 'streamed-replay' and separate corroboration
  const gzipListeners = new Map();
  const gzipPage = {
    on: (ev, fn) => gzipListeners.set(ev, fn),
    off: (ev, fn) => {
      if (gzipListeners.get(ev) === fn) gzipListeners.delete(ev);
    },
    addInitScript: async () => {},
    goto: async () => {
      const gzipReq = {
        url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=only-gzip',
        method: () => 'GET',
        resourceType: () => 'xhr',
        headers: () => ({}),
      };
      gzipListeners.get('request')(gzipReq);
      gzipListeners.get('response')({
        request: () => gzipReq,
        status: () => 200,
        headers: () => ({ 'content-type': 'application/json', 'content-encoding': 'gzip' }),
        fromCache: () => false,
      });
      gzipListeners.get('requestfinished')(gzipReq);
      return { status: () => 200 };
    },
    evaluate: async (fn) =>
      String(fn).includes('innerText')
        ? 'Home'
        : {
            domSelection: {
              id: 'gzip-song-1',
              type: 'song',
              url: 'https://www.jiosaavn.com/song/x/gzip-song-1',
              title: 'Gzip Song',
            },
            mediaState: null,
          },
  };

  const gzipReport = await runLiveCapture({
    targetUrl: 'https://www.jiosaavn.com/',
    actionDeadlineMs: 2000,
    playwrightImpl: {
      chromium: {
        executablePath: () => '/usr/bin/chromium',
        launch: async () => ({
          version: () => '134.0',
          newContext: async () => ({
            newPage: async () => gzipPage,
            close: async () => {},
          }),
          close: async () => {},
        }),
      },
    },
    fetchImpl: async () =>
      Response.json({
        results: [{ id: 'gzip-song-1', type: 'song', title: 'Gzip Song' }],
      }),
  });
  assert.equal(gzipReport.requests[0].bodyStatus, 'COMPRESSED_BODY');
  assert.equal(gzipReport.correlation.status, 'unmatched');
  assert.equal(gzipReport.replays.length, 1);
  assert.equal(gzipReport.replays[0].source, 'streamed-replay');
  assert.equal(gzipReport.replays[0].corroboration.status, 'matched');
});

test('inspect-jiosaavn preserves pre-click element identity on DOM reorder and flushes large piped stdout before exit', async () => {
  // 1. Click attribution: if the result list reorders upon click, domSelection preserves the exact clicked element
  let clock = 100;
  let reordered = false;
  let selectionUnavailable = false;
  const listeners = new Map();
  const clickedEl = {
    tagName: 'DIV',
    dataset: { songId: 'clicked-first', type: 'song', title: 'First Track', artist: 'First Artist' },
    getAttribute: () => null,
    querySelector: (q) =>
      q === 'a[href]'
        ? { href: 'https://www.jiosaavn.com/song/first/clicked-first', getAttribute: () => null, textContent: 'First Track' }
        : null,
    textContent: 'First Track',
  };
  const reorderedSelection = {
    id: 'reordered-other',
    type: 'song',
    url: 'https://www.jiosaavn.com/song/other/reordered-other',
    title: 'Reordered Track',
    artist: 'Other Artist',
  };

  const reorderPage = {
    on: (ev, fn) => listeners.set(ev, fn),
    off: (ev, fn) => {
      if (listeners.get(ev) === fn) listeners.delete(ev);
    },
    addInitScript: async () => {},
    goto: async () => {
      clock = 120;
      return { status: () => 200 };
    },
    locator: () => ({
      first: () => ({
        count: async () => 1,
        elementHandle: async () => {
          const handleEl = reordered ? reorderedSelection : clickedEl;
          return {
            evaluate: async (fn) => (selectionUnavailable ? null : fn(handleEl)),
            click: async () => {
              reordered = true;
              clock = 210;
              const payload = JSON.stringify({
                songs: [
                  { id: 'clicked-first', type: 'song', title: 'First Track', perma_url: 'https://www.jiosaavn.com/song/first/clicked-first' },
                ],
              });
              const req = {
                url: () => 'https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=clicked-first',
                method: () => 'GET',
                resourceType: () => 'xhr',
                headers: () => ({}),
                response: async () => ({
                  url: () => 'https://www.jiosaavn.com/api.php?__call=song.getDetails&pids=clicked-first',
                  headers: () => ({ 'content-type': 'application/json', 'content-length': String(payload.length) }),
                  text: async () => payload,
                }),
              };
              listeners.get('request')(req);
              listeners.get('response')({
                request: () => req,
                status: () => 200,
                headers: () => ({ 'content-type': 'application/json', 'content-length': String(payload.length) }),
                fromCache: () => false,
              });
              listeners.get('requestfinished')(req);
              clock = 240;
            },
            dispose: async () => {},
          };
        },
      }),
    }),
    evaluate: async (fn, arg) => {
      if (String(fn).includes('innerText')) return 'Home';
      const mediaState = reordered
        ? {
            currentSrc: 'https://aac.saavncdn.com/492/first_96.mp4',
            events: ['playing'],
            currentTimeStart: 0,
            currentTimeEnd: 1.2,
            duration: 180,
          }
        : null;
      if (arg && typeof arg === 'object' && arg.mediaOnly) {
        return { mediaState };
      }
      return {
        hasCandidate: true,
        domSelection: reordered ? reorderedSelection : null,
        mediaState,
      };
    },
  };

  const captureReorderedPage = () => runLiveCapture({
    targetUrl: 'https://www.jiosaavn.com/',
    actionDeadlineMs: 2000,
    now: () => clock,
    playwrightImpl: {
      chromium: {
        executablePath: () => '/usr/bin/chromium',
        launch: async () => ({
          version: () => '134.0',
          newContext: async () => ({
            newPage: async () => reorderPage,
            close: async () => {},
          }),
          close: async () => {},
        }),
      },
    },
  });
  const reorderReport = await captureReorderedPage();
  assert.equal(reorderReport.clickPerformed, true);
  assert.equal(reorderReport.domSelection.id, 'clicked-first');
  assert.equal(reorderReport.domSelection.title, 'First Track');
  assert.equal(reorderReport.domSelection.url, 'https://www.jiosaavn.com/song/first/clicked-first');
  assert.equal(reorderReport.correlation.status, 'matched');
  assert.equal(reorderReport.correlation.candidate.operation, 'song.getDetails');

  // Pinned element evaluation may fail after the navigation snapshot.
  selectionUnavailable = true;
  clock = 100;
  const unattributedReport = await captureReorderedPage();
  assert.equal(unattributedReport.clickPerformed, true);
  assert.equal(unattributedReport.domSelection, null);
  assert.equal(unattributedReport.correlation, null);
  assert.equal(unattributedReport.playback, null);

  // 2. Piped stdout flush under stalled browser teardown & >256 KiB JSON report via real child process
  const inspectUrl = new URL('../scripts/inspect-jiosaavn.mjs', import.meta.url).href;
  const childScript = `
    import { runLiveCapture, flushStdout } from ${JSON.stringify(inspectUrl)};
    const listeners = new Map();
    const bigText = 'x'.repeat(2500);
    const bigPage = {
      on: (ev, fn) => listeners.set(ev, fn),
      off: (ev, fn) => { if (listeners.get(ev) === fn) listeners.delete(ev); },
      addInitScript: async () => {},
      goto: async () => {
        for (let i = 0; i < 500; i++) {
          const payload = JSON.stringify({ results: [{ id: 'song-' + i, type: 'song', title: 'Track ' + i }] });
          const req = {
            url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=' + i,
            method: () => 'GET',
            resourceType: () => 'xhr',
            headers: () => ({}),
            response: async () => ({
              url: () => 'https://www.jiosaavn.com/api.php?__call=search.getResults&q=' + i,
              headers: () => ({ 'content-type': 'application/json', 'content-length': String(payload.length) }),
              text: async () => payload,
            }),
          };
          listeners.get('request')(req);
          listeners.get('response')({
            request: () => req,
            status: () => 200,
            headers: () => ({ 'content-type': 'application/json', 'content-length': String(payload.length) }),
            fromCache: () => false,
          });
          listeners.get('requestfinished')(req);
        }
        return { status: () => 200 };
      },
      evaluate: async (fn) => String(fn).includes('innerText') ? 'Home' : { domSelection: null, mediaState: null, hasCandidate: false },
    };
    let emitPromise = null;
    const emit = (report) => {
      if (!emitPromise && report) {
        emitPromise = flushStdout(JSON.stringify(report, null, 2) + '\\n');
      }
      return emitPromise || Promise.resolve();
    };
    const report = await runLiveCapture({
      targetUrl: 'https://www.jiosaavn.com/',
      actionDeadlineMs: 1000,
      watchdogTimeoutMs: 150,
      onReport: emit,
      playwrightImpl: {
        chromium: {
          executablePath: () => '/usr/bin/chromium',
          launch: async () => ({
            version: () => '134.0',
            newContext: async () => ({
              newPage: async () => bigPage,
              close: async () => new Promise(() => {}),
            }),
            close: async () => new Promise(() => {}),
          }),
        },
      },
    });
    await emit(report);
    process.exit(report.exitCode);
  `;

  const childResult = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', childScript], {
      cwd: M14U_ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const outChunks = [];
    const errChunks = [];
    child.stdout.on('data', (chunk) => outChunks.push(chunk));
    child.stderr.on('data', (chunk) => errChunks.push(chunk));
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({
        code,
        stdout: Buffer.concat(outChunks).toString('utf8'),
        stderr: Buffer.concat(errChunks).toString('utf8'),
      });
    });
  });

  assert.equal(childResult.code, 0);
  assert.ok(childResult.stdout.length > 256 * 1024, `Expected >256 KiB stdout, got ${childResult.stdout.length}`);
  const parsedChildReport = JSON.parse(childResult.stdout);
  assert.equal(parsedChildReport.mode, 'capture');
  assert.equal(parsedChildReport.requests.length, 500);
});
