import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer as createHttpServer } from 'node:http';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer as createViteServer } from 'vite';
import { createSaavnClient } from '../jiosaavn/core/client.mjs';
import {
  decodeEntities,
  hasOnlyContradictingTrendingItems,
  isValidTrendingPayload,
  normalizeTrendingResponse,
} from '../jiosaavn/core/normalize.mjs';
import { createRouter } from '../jiosaavn/core/routes.mjs';
import { handleJioSaavnWorker } from '../jiosaavn/core/cloudflare.mjs';
import { createWebServer } from '../jiosaavn/web.mjs';
import { verifyJioSaavnLive } from './ci/verify-live.mjs';

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STRONG_ETAG_RE = /^"[\x21\x23-\x7E\x80-\xFF]+"$/;
const HTML_ENTITY_RE = /&(?:amp|quot|#0?39|lt|gt);/;
const DISCOVERY_CATEGORIES = ['trending', 'featuredPlaylist', 'chart', 'mood', 'genre', 'suggestions'];
const LIVE_FAILURE_RE =
  /\[LIVE_EVIDENCE_UNAVAILABLE\]|fetch failed|ECONNREFUSED|ECONNRESET|ENOTFOUND|ETIMEDOUT|EAI_AGAIN|UND_ERR_|TimeoutError|AbortError|timed out|total timeout budget|returned (?:HTTP )?(?:403|429|502|504)|HTTP (?:403|429|502|504)|CHALLENGE_DETECTED|RATE_LIMITED|ENV_RESTRICTED|CDN_FETCH_REJECTED|ORIGIN_UNREACHABLE|ORIGIN_TIMEOUT|Access Denied|akamai|edgesuite/i;

const ROOT_DIR = fileURLToPath(new URL('..', import.meta.url));
const JIOSAAVN_VERCEL_JSON = new URL('../jiosaavn/vercel.json', import.meta.url);
const WEB_SRC_DIR = fileURLToPath(new URL('../web/src', import.meta.url));
const DIAGNOSE_SCRIPT = fileURLToPath(new URL('../jiosaavn/scripts/diagnose-saavn.mjs', import.meta.url));

const storageMap = new Map();
globalThis.localStorage = {
  getItem: (key) => (storageMap.has(key) ? storageMap.get(key) : null),
  setItem: (key, value) => {
    storageMap.set(key, String(value));
  },
  removeItem: (key) => {
    storageMap.delete(key);
  },
};

const ENV_KEYS = [
  'VITE_JIOSAAVN_API_URL',
  'VITE_JIOSAAVN_FALLBACK_URL',
  'VITE_JIOSAAVN_DISCOVERY',
  'VITE_JIOSAAVN_VERCEL_COMMIT',
  'VITE_JIOSAAVN_WORKER_URL',
];
const VERCEL_ENV_KEYS = ['VERCEL_GIT_COMMIT_SHA', 'M14U_COMMIT_SHA', 'M14U_ENABLE_DISCOVERY'];
const savedEnv = Object.fromEntries(ENV_KEYS.map((key) => [key, process.env[key]]));
const savedVercelEnv = Object.fromEntries(VERCEL_ENV_KEYS.map((key) => [key, process.env[key]]));

const telemetry = [];
const activeViteServers = new Set();
const activeChildren = new Set();
let renderServer = null;
let renderAudioOnlyServer = null;
let renderAudioOnlyUrl = '';
let vercelServer = null;
let workerServer = null;
let workerUrl = '';
let renderUrl = '';
let vercelUrl = '';
let vercelClosed = false;

function recordTelemetry(origin, req, extras = {}) {
  const parsed = URL.parse(`http://127.0.0.1${req.url || '/'}`);
  const entry = {
    origin,
    method: req.method || 'GET',
    url: req.url || '/',
    pathname: parsed?.pathname || '',
    searchParams: parsed ? new URLSearchParams(parsed.searchParams) : new URLSearchParams(),
    headers: req.headers || {},
    responseStatus: extras.responseStatus ?? null,
    responseBody: extras.responseBody ?? null,
    timestamp: Date.now(),
  };
  telemetry.push(entry);
  return entry;
}

async function createVercelAdapterServer() {
  const config = JSON.parse(await readFile(JIOSAAVN_VERCEL_JSON, 'utf8'));
  assert.deepEqual(Object.keys(config.functions), ['api/dispatch.js']);
  assert.deepEqual(config.rewrites, [
    { source: '/api/:path*', destination: '/api/dispatch?__m14u_path=:path*' },
  ]);
  const { default: dispatch } = await import('../jiosaavn/api/dispatch.js');
  return createHttpServer(async (req, res) => {
    const entry = recordTelemetry('vercel', req);
    const [path, query = ''] = (req.url || '').split(/\?(.*)/s);
    const params = new URLSearchParams(query);
    params.append('__m14u_path', path.slice('/api/'.length));
    req.url = `/api/dispatch?${params}`;
    const result = await dispatch(req, res);
    entry.responseStatus = result.status;
    entry.responseBody = result.body;
  });
}

async function closeHttpServer(server) {
  if (!server) return;
  try {
    server.closeAllConnections?.();
    if (!server.listening) return;
    await new Promise((resolve) => server.close(() => resolve()));
  } catch {
    // ignore already-closed server errors during cleanup
  }
}

function rethrowLabeledLiveError(error, context) {
  const message = error?.message || String(error);
  if (message.includes('[LIVE_EVIDENCE_UNAVAILABLE]')) {
    throw error;
  }
  const causeMsg = error?.cause?.message || '';
  if (LIVE_FAILURE_RE.test(message) || LIVE_FAILURE_RE.test(causeMsg)) {
    throw new Error(`[LIVE_EVIDENCE_UNAVAILABLE] ${context}: ${message}`, { cause: error });
  }
  throw error;
}

async function runLiveStep(context, fn) {
  try {
    return await fn();
  } catch (error) {
    rethrowLabeledLiveError(error, context);
  }
}

async function fetchJsonStatus(url, timeoutMs = 15_000) {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = null;
  }
  if (res.status === 403 || res.status === 429 || res.status === 504) {
    throw new Error(`[LIVE_EVIDENCE_UNAVAILABLE] ${url} returned HTTP ${res.status}`);
  }
  return { status: res.status, headers: res.headers, json, text };
}

function spawnBounded(command, args, { timeoutMs = 45_000 } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      cwd: ROOT_DIR,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    activeChildren.add(child);

    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killGraceTimer = null;

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });

    const finalizeTimeout = () => {
      clearTimeout(killGraceTimer);
      if (settled) return;
      settled = true;
      reject(
        new Error(`[LIVE_EVIDENCE_UNAVAILABLE] Child process timed out after ${timeoutMs}ms: ${args.join(' ')}`),
      );
    };

    const timer = setTimeout(() => {
      if (settled || timedOut) return;
      timedOut = true;
      try {
        child.kill('SIGKILL');
      } catch {
        // ignore if already dead
      }
      killGraceTimer = setTimeout(finalizeTimeout, 2000);
    }, timeoutMs);

    child.once('error', (err) => {
      clearTimeout(timer);
      clearTimeout(killGraceTimer);
      activeChildren.delete(child);
      if (settled) return;
      settled = true;
      reject(err);
    });

    child.once('close', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(killGraceTimer);
      activeChildren.delete(child);
      if (settled) return;
      settled = true;
      if (timedOut) {
        reject(
          new Error(`[LIVE_EVIDENCE_UNAVAILABLE] Child process timed out after ${timeoutMs}ms: ${args.join(' ')}`),
        );
        return;
      }
      resolve({ code, signal, stdout, stderr });
    });
  });
}

async function createConfiguredViteSsrServer(envVars) {
  for (const key of ENV_KEYS) {
    if (Object.hasOwn(envVars, key) && envVars[key] !== undefined) {
      process.env[key] = envVars[key];
    } else {
      delete process.env[key];
    }
  }
  const viteServer = await createViteServer({
    root: ROOT_DIR,
    configFile: false,
    envDir: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { '@': WEB_SRC_DIR } },
  });
  activeViteServers.add(viteServer);
  return viteServer;
}

async function closeViteSsrServer(viteServer) {
  if (!viteServer) return;
  try {
    await viteServer.close();
  } finally {
    activeViteServers.delete(viteServer);
  }
}

function extractLanguageSet(value) {
  if (typeof value !== 'string') return [];
  return value
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

function assertItemIdsAndNames(items, label) {
  for (const item of items) {
    assert.match(String(item?.id || ''), SAFE_ID_RE, `${label}: invalid item id "${item?.id}"`);
    assert.ok(typeof item?.name === 'string' && item.name.trim().length > 0, `${label}: missing item name`);
  }
}

before(async () => {
  renderServer = createWebServer({
    commitSha: 'live-local-render',
    enableDiscovery: true,
  });
  renderServer.on('request', (req) => recordTelemetry('render', req));
  renderServer.listen(0, '127.0.0.1');
  await once(renderServer, 'listening');
  renderUrl = `http://127.0.0.1:${renderServer.address().port}`;

  renderAudioOnlyServer = createWebServer({ audioOnly: true });
  renderAudioOnlyServer.listen(0, '127.0.0.1');
  await once(renderAudioOnlyServer, 'listening');
  renderAudioOnlyUrl = `http://127.0.0.1:${renderAudioOnlyServer.address().port}`;

  delete process.env.VERCEL_GIT_COMMIT_SHA;
  process.env.M14U_COMMIT_SHA = 'live-local-vercel';
  process.env.M14U_ENABLE_DISCOVERY = 'true';
  vercelServer = await createVercelAdapterServer();
  vercelServer.listen(0, '127.0.0.1');
  await once(vercelServer, 'listening');
  vercelUrl = `http://127.0.0.1:${vercelServer.address().port}`;
  workerServer = createHttpServer(async (req, res) => {
    const entry = recordTelemetry('worker', req);
    const response = await handleJioSaavnWorker(new URL(req.url, workerUrl), req.method);
    entry.responseStatus = response.status;
    entry.responseBody = response.body ? await response.text() : '';
    res.writeHead(response.status, Object.fromEntries(response.headers));
    res.end(entry.responseBody);
  });
  workerServer.listen(0, '127.0.0.1');
  await once(workerServer, 'listening');
  workerUrl = `http://127.0.0.1:${workerServer.address().port}`;
});

after(async () => {
  for (const child of [...activeChildren]) {
    let closed = false;
    let graceTimer = null;
    try {
      const closePromise = once(child, 'close')
        .then(() => {
          closed = true;
        })
        .catch(() => {});
      child.kill('SIGKILL');
      child.stdout?.destroy();
      child.stderr?.destroy();
      const gracePromise = new Promise((resolve) => {
        graceTimer = setTimeout(resolve, 2000);
        graceTimer.unref?.();
      });
      await Promise.race([closePromise, gracePromise]);
    } catch {
      // ignore
    } finally {
      clearTimeout(graceTimer);
      if (closed) activeChildren.delete(child);
    }
  }
  for (const viteServer of [...activeViteServers]) {
    try {
      await viteServer.close();
    } catch {
      // ignore
    } finally {
      activeViteServers.delete(viteServer);
    }
  }
  await Promise.all([vercelServer, renderServer, renderAudioOnlyServer, workerServer].map(closeHttpServer));
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedEnv[key];
    }
  }
  for (const key of VERCEL_ENV_KEYS) {
    if (savedVercelEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = savedVercelEnv[key];
    }
  }
});

test('Test 1: Full verifyJioSaavnLive (discovery, strictCdn) on Vercel & Render plus diagnose-saavn.mjs --live --json', async () => {
  assert.equal(vercelClosed, false);

  const [vercelResult, renderResult] = await runLiveStep('verifyJioSaavnLive discovery+strictCdn', async () => {
    const retryOptions = { attempts: 3, delayMs: 1500 };
    const vercelRun = await verifyJioSaavnLive({
      origin: vercelUrl,
      mode: 'vercel',
      profile: 'discovery',
      renderOrigin: renderUrl,
      expectedCommit: 'live-local-vercel',
      strictCdn: true,
      requestTimeoutMs: 12_000,
      totalTimeoutMs: 60_000,
      retryOptions,
      log: (msg) => console.log(`[vercel] ${msg}`),
    });
    const renderRun = await verifyJioSaavnLive({
      origin: renderUrl,
      mode: 'render',
      profile: 'discovery',
      expectedCommit: 'live-local-render',
      strictCdn: true,
      requestTimeoutMs: 12_000,
      totalTimeoutMs: 60_000,
      retryOptions,
      log: (msg) => console.log(`[render] ${msg}`),
    });
    return [vercelRun, renderRun];
  });

  for (const [label, result] of [
    ['Vercel', vercelResult],
    ['Render', renderResult],
  ]) {
    assert.ok(result.discovery, `${label}: missing discovery summary`);
    assert.equal(result.discovery.cdnPlaybackConfirmed, true, `${label}: cdnPlaybackConfirmed must be true`);
    const expectedCategories =
      label === 'Vercel' ? DISCOVERY_CATEGORIES : DISCOVERY_CATEGORIES.filter((cat) => cat !== 'suggestions');
    for (const cat of expectedCategories) {
      const songId = result.discovery.verifiedAudioByCategory?.[cat];
      assert.match(String(songId || ''), SAFE_ID_RE, `${label}: missing verified audio ID for ${cat}`);
      assert.equal(
        result.discovery.verifiedAudioStatusByCategory?.[cat]?.cdnConfirmed,
        true,
        `${label}: category ${cat} CDN playback not confirmed`,
      );
    }
    if (label === 'Render') {
      assert.equal(result.discovery.suggestionsCount, 0);
    }
  }

  assert.ok(renderResult.audioMetrics && renderResult.audioMetrics.bytes > 0, 'Render missing audioMetrics.bytes > 0');
  assert.match(renderResult.audioMetrics.etag || '', STRONG_ETAG_RE, 'Render missing strong ETag');
  assert.match(renderResult.audioMetrics.contentType || '', /^audio\//i, 'Render unexpected audio Content-Type');

  assert.equal(vercelResult.runnerCdn?.ok, true, 'Vercel runnerCdn check must succeed');
  assert.equal(vercelResult.runnerCdn?.status, 206, 'Vercel runnerCdn expected HTTP 206');
  assert.match(vercelResult.runnerCdn?.etag || '', STRONG_ETAG_RE, 'Vercel runnerCdn missing strong ETag');
  assert.equal(
    vercelResult.runnerCdn?.etag,
    vercelResult.runnerCdn?.initialEtag,
    'Vercel runnerCdn ETag must match initial GET 200 ETag',
  );
  assert.ok(vercelResult.runnerCdn?.nonzeroBytes > 0, 'Vercel runnerCdn nonzero seek bytes must be > 0');

  const diag = await runLiveStep('diagnose-saavn --live --json', () =>
    spawnBounded(process.execPath, [DIAGNOSE_SCRIPT, '--live', '--origin', renderUrl, '--json'], {
      timeoutMs: 45_000,
    }),
  );

  let report;
  try {
    report = JSON.parse(diag.stdout);
  } catch (err) {
    throw new Error(`diagnose-saavn --live --json emitted invalid JSON (exit=${diag.code}): ${err.message}`);
  }

  if (diag.code !== 0) {
    const unavailableFaults = new Set([
      'CHALLENGE_DETECTED',
      'RATE_LIMITED',
      'ENV_RESTRICTED',
      'CDN_FETCH_REJECTED',
      'ORIGIN_UNREACHABLE',
      'ORIGIN_TIMEOUT',
      'INSUFFICIENT_EVIDENCE',
    ]);
    const hasLiveIssue = (report.rows || []).some((row) => unavailableFaults.has(row.faultCode));
    const prefix = hasLiveIssue ? '[LIVE_EVIDENCE_UNAVAILABLE] ' : '';
    throw new Error(
      `${prefix}diagnose-saavn --live --json exited with ${diag.code}: ${JSON.stringify(report.rows)}`,
    );
  }

  assert.equal(report.mode, 'live-origin');
  assert.equal(report.exitCode, 0);
  assert.ok(Array.isArray(report.rows) && report.rows.length > 0, 'diagnose-saavn returned no rows');
  for (const row of report.rows) {
    assert.equal(row.faultCode, 'OK', `diagnose-saavn probe failed: ${JSON.stringify(row)}`);
  }
  const audioDiagRow = report.rows.find((row) => row.stage === 'origin_audio');
  assert.ok(audioDiagRow, 'diagnose-saavn --live --json missing origin_audio row');
  assert.equal(audioDiagRow.status, 206, 'diagnose-saavn origin_audio expected HTTP 206');
  assert.match(audioDiagRow.contentType || '', /^audio\//i, 'diagnose-saavn origin_audio expected audio/* content-type');

  // Verify the real diagnostic report redacts secrets and CDN paths.
  const SENSITIVE_JSON_KEYS = new Set([
    'encrypted_media_url',
    'token',
    'sig',
    'signature',
    'expires',
    'key-pair-id',
    'authorization',
    'cookie',
    'set-cookie',
    'location',
  ]);
  const assertParsedReportRedacted = (node, path = 'report') => {
    if (Array.isArray(node)) {
      node.forEach((item, idx) => assertParsedReportRedacted(item, `${path}[${idx}]`));
      return;
    }
    if (node && typeof node === 'object') {
      for (const [key, val] of Object.entries(node)) {
        if (SENSITIVE_JSON_KEYS.has(key.toLowerCase())) {
          assert.equal(val, '[REDACTED]', `Sensitive key "${key}" leaked at ${path}.${key}`);
        }
        assertParsedReportRedacted(val, `${path}.${key}`);
      }
      return;
    }
    if (typeof node === 'string') {
      const cdnUrls = node.match(/https?:\/\/aac\.saavncdn\.com[^\s"'<>]*/gi) || [];
      for (const urlMatch of cdnUrls) {
        assert.equal(urlMatch, 'https://aac.saavncdn.com/[REDACTED_PATH]', `Unredacted CDN URL at ${path}: ${urlMatch}`);
      }
      assert.equal(
        /(?:token|sig|signature|expires|key-pair-id|encrypted_media_url)=(?!\[REDACTED\])[^\s"',}&]+/i.test(node),
        false,
        `Sensitive token or ciphertext leaked at ${path}`,
      );
      assert.equal(/Bearer\s+(?!\[REDACTED\])\S+/i.test(node), false, `Bearer token leaked at ${path}`);
    }
  };
  assertParsedReportRedacted(report);

  const diagMatches = diag.stdout.match(/https?:\/\/aac\.saavncdn\.com[^\s"'<>]*/gi) || [];
  for (const match of diagMatches) {
    assert.equal(match, 'https://aac.saavncdn.com/[REDACTED_PATH]', `Unredacted CDN URL leaked: ${match}`);
  }
});

test('Release smoke: live JioSaavn search and playable CDN ranges', { timeout: 90_000 }, async () => {
  let relayTrackId;
  for (const [label, base] of [
    ['Vercel', `${vercelUrl}/api`],
    ['Worker', `${workerUrl}/api/jiosaavn`],
  ]) {
    const result = await runLiveStep(`${label} search`, () =>
      fetchJsonStatus(`${base}/search/songs?query=tum%20hi%20ho&limit=5&format=normalized`),
    );
    assert.equal(result.status, 200, `${label} search returned HTTP ${result.status}`);
    assert.equal(result.json?.success, true, `${label} search did not report success`);
    assert.equal(result.json?.meta?.entitiesDecoded, true, `${label} search was not normalized`);
    const trackId = result.json?.data?.results?.find((track) =>
      typeof track?.id === 'string' && SAFE_ID_RE.test(track.id),
    )?.id;
    assert.ok(trackId, `${label} search returned no playable identifiers`);
    relayTrackId ??= trackId;

    for (const method of ['GET', 'HEAD']) {
      await runLiveStep(`${label} audio ${method}`, async () => {
        const response = await fetch(`${base}/audio/${trackId}`, {
          method, redirect: 'manual', signal: AbortSignal.timeout(10_000),
        });
        await response.body?.cancel();
        assert.equal(response.status, 302, `${label} audio returned HTTP ${response.status}`);
        assert.equal(response.headers.get('access-control-allow-origin'), '*');
        const cdn = URL.parse(response.headers.get('location') || '');
        assert.equal(cdn?.origin, 'https://aac.saavncdn.com', `${label} audio redirected outside the approved CDN`);
        if (method === 'HEAD') return;

        const media = await fetch(cdn, {
          headers: { Range: 'bytes=0-1023' },
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        await assertAudioRange(media, `${label} CDN`);
      });
    }
  }

  await runLiveStep('Render audio-only relay', async () => {
    const version = await fetchJsonStatus(`${renderAudioOnlyUrl}/api/version`);
    assert.equal(version.status, 200);
    assert.deepEqual(version.json?.data?.capabilities, ['audio', 'version']);
    const response = await fetch(`${renderAudioOnlyUrl}/api/audio/${relayTrackId}`, {
      headers: { Range: 'bytes=0-1023' },
      redirect: 'error',
      signal: AbortSignal.timeout(15_000),
    });
    await assertAudioRange(response, 'Render relay');
  });
});

async function assertAudioRange(response, label) {
  if (response.status !== 206) await response.body?.cancel();
  assert.equal(response.status, 206, `${label} returned HTTP ${response.status}`);
  assert.match(response.headers.get('content-type') || '', /^audio\//i);
  assert.match(response.headers.get('content-range') || '', /^bytes 0-1023\/\d+$/);
  assert.equal((await response.arrayBuffer()).byteLength, 1024);
}

test('explicit audio quality works through all three local adapters', async () => {
  for (const [base, status] of [
    [`${vercelUrl}/api`, 302],
    [`${workerUrl}/api/jiosaavn`, 302],
    [`${renderUrl}/api`, 206],
  ]) {
    await runLiveStep(`96 kbps audio at ${base}`, async () => {
      const response = await fetch(`${base}/audio/aRZbUYD7?quality=96`, {
        redirect: 'manual',
        headers: { Range: 'bytes=0-1023' },
        signal: AbortSignal.timeout(15_000),
      });
      assert.equal(response.status, status);
      assert.equal(response.headers.get('x-audio-quality'), '96kbps');
      const media = status === 302
        ? await fetch(response.headers.get('location'), {
          redirect: 'error',
          headers: { Range: 'bytes=0-1023' },
          signal: AbortSignal.timeout(15_000),
        })
        : response;
      assert.equal(media.status, 206);
      assert.match(media.headers.get('content-range') || '', /^bytes 0-1023\/\d+$/);
      assert.equal((await media.arrayBuffer()).byteLength, 1024);
    });
  }
});

test('Test 2: Search, Lookup & Legacy vs Normalized Entity Parity across both origins', async () => {
  const discoveredByQuery = new Map();

  for (const query of ['tum hi ho', 'believer']) {
    const encoded = encodeURIComponent(query);
    const [vLegacy, vNorm, rLegacy, rNorm] = await runLiveStep(`search parity "${query}"`, () =>
      Promise.all([
        fetchJsonStatus(`${vercelUrl}/api/search/songs?query=${encoded}&limit=5`),
        fetchJsonStatus(`${vercelUrl}/api/search/songs?query=${encoded}&limit=5&format=normalized`),
        fetchJsonStatus(`${renderUrl}/api/search/songs?query=${encoded}&limit=5`),
        fetchJsonStatus(`${renderUrl}/api/search/songs?query=${encoded}&limit=5&format=normalized`),
      ]),
    );

    for (const [label, res] of [
      ['vercel legacy', vLegacy],
      ['vercel normalized', vNorm],
      ['render legacy', rLegacy],
      ['render normalized', rNorm],
    ]) {
      assert.equal(res.status, 200, `${label} search "${query}" status !== 200`);
      assert.equal(res.json?.success, true, `${label} search "${query}" success !== true`);
      assert.ok(
        Array.isArray(res.json?.data?.results) && res.json.data.results.length > 0,
        `${label} search "${query}" returned empty results`,
      );
    }

    assert.equal(vLegacy.json?.meta?.entitiesDecoded, undefined, 'Vercel legacy should not set meta.entitiesDecoded');
    assert.equal(rLegacy.json?.meta?.entitiesDecoded, undefined, 'Render legacy should not set meta.entitiesDecoded');
    assert.equal(vNorm.json?.meta?.entitiesDecoded, true, 'Vercel normalized missing meta.entitiesDecoded: true');
    assert.equal(rNorm.json?.meta?.entitiesDecoded, true, 'Render normalized missing meta.entitiesDecoded: true');

    // Vercel legacy shape vs normalized shape
    assert.equal(typeof vLegacy.json.data.results[0].duration, 'string', 'Vercel legacy duration should be string');
    assert.equal(typeof vNorm.json.data.results[0].duration, 'number', 'Vercel normalized duration should be number');
    assert.equal(typeof rNorm.json.data.results[0].duration, 'number', 'Render normalized duration should be number');

    const vMap = new Map(vNorm.json.data.results.map((item) => [item.id, item]));
    const rMap = new Map(rNorm.json.data.results.map((item) => [item.id, item]));
    const rLegacyMap = new Map(rLegacy.json.data.results.map((item) => [item.id, item]));
    const vLegacyMap = new Map(vLegacy.json.data.results.map((item) => [item.id, item]));

    const overlappingIds = [...vMap.keys()].filter((id) => rMap.has(id));
    assert.ok(overlappingIds.length > 0, `Expected overlapping IDs between Vercel and Render for "${query}"`);

    let entitySampleCount = 0;
    for (const id of overlappingIds) {
      const vItem = vMap.get(id);
      const rItem = rMap.get(id);
      assert.equal(vItem.name, rItem.name, `Normalized name mismatch for ${id}`);
      assert.equal(vItem.duration, rItem.duration, `Normalized duration mismatch for ${id}`);
      assert.equal(vItem.language, rItem.language, `Normalized language mismatch for ${id}`);

      const rawRender = rLegacyMap.get(id);
      const rawVercel = vLegacyMap.get(id);
      if (rawRender) {
        const hasEntities =
          HTML_ENTITY_RE.test(rawRender.name || '') ||
          HTML_ENTITY_RE.test(rawRender.album?.name || '') ||
          (rawRender.artists?.primary || []).some((a) => HTML_ENTITY_RE.test(a.name || ''));
        if (hasEntities) {
          entitySampleCount += 1;
          assert.equal(
            decodeEntities(rawRender.name || ''),
            rItem.name,
            `Normalized decoding mismatch vs raw Render for ${id}`,
          );
          if (rawRender.album?.name != null && rItem.album?.name != null) {
            assert.equal(
              decodeEntities(rawRender.album.name),
              rItem.album.name,
              `Normalized album decoding mismatch vs raw Render for ${id}`,
            );
          }
          if (rawVercel) {
            assert.equal(
              HTML_ENTITY_RE.test(rawVercel.name || ''),
              false,
              `Vercel legacy should have decoded HTML entities in ${id}`,
            );
          }
        }
      }
    }

    if (entitySampleCount === 0) {
      console.log(
        `[Test 2] Live query "${query}" sample contained 0 HTML-entity-bearing items; envelope meta.entitiesDecoded parity verified.`,
      );
    } else {
      console.log(`[Test 2] Live query "${query}" verified HTML entity decoding on ${entitySampleCount} item(s).`);
    }

    discoveredByQuery.set(query, rNorm.json.data.results);
  }

  // Valid empty search
  for (const [label, base] of [
    ['vercel', vercelUrl],
    ['render', renderUrl],
  ]) {
    const emptyRes = await runLiveStep(`${label} empty search`, () =>
      fetchJsonStatus(`${base}/api/search/songs?query=zzzxqvq998877nonexistent12345&limit=5&format=normalized`),
    );
    assert.equal(emptyRes.status, 200, `${label} empty search must return 200`);
    assert.equal(emptyRes.json?.success, true);
    assert.equal(emptyRes.json?.meta?.entitiesDecoded, true);
    assert.deepEqual(emptyRes.json?.data?.results, []);

    // Malformed IDs -> 400
    for (const badUrl of [`${base}/api/songs/bad!id`, `${base}/api/audio/bad!id`, `${base}/api/songs?ids=bad!id`]) {
      const badRes = await fetchJsonStatus(badUrl);
      assert.equal(badRes.status, 400, `${badUrl} expected 400, got ${badRes.status}`);
    }

    // Absent syntactically valid ID -> 404 across song link, /api/songs/:id, /api/audio/:id, and /api/songs?ids=
    const absentLinkRes = await runLiveStep(`${label} 404 song link lookup`, () =>
      fetchJsonStatus(
        `${base}/api/songs?link=${encodeURIComponent('https://www.jiosaavn.com/song/absent-track/00000000')}`,
      ),
    );
    assert.equal(absentLinkRes.status, 404, `${label} absent song link expected 404, got ${absentLinkRes.status}`);

    for (const missingUrl of [
      `${base}/api/songs/00000000`,
      `${base}/api/audio/00000000`,
      `${base}/api/songs?ids=00000000`,
    ]) {
      const missingRes = await runLiveStep(`${label} 404 absent ID lookup`, () => fetchJsonStatus(missingUrl));
      assert.equal(missingRes.status, 404, `${missingUrl} expected 404, got ${missingRes.status}`);
    }
  }

  // Exact-ID match on /api/songs/:id and /api/songs?ids=
  const songA = discoveredByQuery.get('tum hi ho')[0];
  const songB = discoveredByQuery.get('believer').find((s) => s.id !== songA.id);
  assert.ok(songA?.id && songB?.id && songA.id !== songB.id, 'Need two distinct live song IDs for exact lookup test');

  for (const [label, base] of [
    ['vercel', vercelUrl],
    ['render', renderUrl],
  ]) {
    const [resA, resB, resBoth] = await runLiveStep(`${label} exact song lookup`, () =>
      Promise.all([
        fetchJsonStatus(`${base}/api/songs/${encodeURIComponent(songA.id)}?format=normalized`),
        fetchJsonStatus(`${base}/api/songs/${encodeURIComponent(songB.id)}?format=normalized`),
        fetchJsonStatus(`${base}/api/songs?ids=${encodeURIComponent(`${songA.id},${songB.id}`)}&format=normalized`),
      ]),
    );
    assert.equal(resA.status, 200);
    assert.equal(resA.json?.meta?.entitiesDecoded, true);
    assert.equal(resA.json?.data?.length, 1);
    assert.equal(resA.json.data[0].id, songA.id, `${label} /api/songs/:id returned wrong song ID`);

    assert.equal(resB.status, 200);
    assert.equal(resB.json?.data?.length, 1);
    assert.equal(resB.json.data[0].id, songB.id, `${label} /api/songs/:id returned wrong song ID`);

    assert.equal(resBoth.status, 200);
    assert.deepEqual(
      resBoth.json?.data?.map((s) => s.id),
      [songA.id, songB.id],
      `${label} /api/songs?ids= order/ID mismatch`,
    );
  }
});

test('Test 3: Regional Language Controls, urdu Fallback & channel.getDetails Mood/Genre Enrichment', async () => {
  // 3a. Regional controls (telugu, marathi, malayalam) + punjabi,gujarati multi-language trending
  for (const lang of ['telugu', 'marathi', 'malayalam']) {
    for (const [label, base] of [
      ['vercel', vercelUrl],
      ['render', renderUrl],
    ]) {
      const [trRes, brRes] = await runLiveStep(`${label} regional ${lang}`, () =>
        Promise.all([
          fetchJsonStatus(`${base}/api/trending?language=${lang}`),
          fetchJsonStatus(`${base}/api/browse?language=${lang}`),
        ]),
      );

      assert.equal(trRes.status, 200, `${label} /api/trending?language=${lang} status !== 200`);
      assert.equal(trRes.json?.success, true);
      assert.equal(trRes.json?.meta?.entitiesDecoded, true);
      assert.ok(trRes.json?.data?.languages?.includes(lang));
      const allTrending = [
        ...(trRes.json.data.songs || []),
        ...(trRes.json.data.playlists || []),
        ...(trRes.json.data.albums || []),
      ];
      assert.ok(allTrending.length > 0, `${label} trending for ${lang} returned zero items`);
      assertItemIdsAndNames(allTrending, `${label} trending ${lang}`);
      for (const item of allTrending) {
        const itemLangs = extractLanguageSet(item.language);
        if (itemLangs.length > 0) {
          assert.ok(itemLangs.includes(lang), `${label} trending ${lang} leaked item language "${item.language}"`);
        }
      }

      assert.equal(brRes.status, 200, `${label} /api/browse?language=${lang} status !== 200`);
      assert.equal(brRes.json?.success, true);
      assert.equal(brRes.json?.meta?.entitiesDecoded, true);
      assert.ok(brRes.json?.data?.languages?.includes(lang));
      assert.ok(
        Array.isArray(brRes.json?.data?.charts) && brRes.json.data.charts.length > 0,
        `${label} browse ${lang} missing charts`,
      );
      assert.ok(
        Array.isArray(brRes.json?.data?.featuredPlaylists) && brRes.json.data.featuredPlaylists.length > 0,
        `${label} browse ${lang} missing featuredPlaylists`,
      );
      assertItemIdsAndNames([...brRes.json.data.charts, ...brRes.json.data.featuredPlaylists], `${label} browse ${lang}`);
    }
  }

  for (const [label, base] of [
    ['vercel', vercelUrl],
    ['render', renderUrl],
  ]) {
    const multi = await runLiveStep(`${label} punjabi,gujarati trending`, () =>
      fetchJsonStatus(`${base}/api/trending?languages=punjabi,gujarati`),
    );
    assert.equal(multi.status, 200);
    assert.equal(multi.json?.success, true);
    assert.equal(multi.json?.meta?.entitiesDecoded, true);
    assert.ok(multi.json.data.languages.includes('punjabi'));
    assert.ok(multi.json.data.languages.includes('gujarati'));
    const multiItems = [
      ...(multi.json.data.songs || []),
      ...(multi.json.data.playlists || []),
      ...(multi.json.data.albums || []),
    ];
    assert.ok(multiItems.length > 0, `${label} punjabi,gujarati trending returned zero items`);
    assertItemIdsAndNames(multiItems, `${label} punjabi,gujarati trending`);
  }

  // 3b. Empirical raw api.php urdu vs hindi trending probe & normalized urdu filtering
  const rawClient = createSaavnClient();
  const [rawUrdu, rawHindi] = await runLiveStep('raw api.php urdu vs hindi trending probe', () =>
    Promise.all([
      rawClient.call('content.getTrending', { entity_language: 'urdu' }, { languages: ['urdu'] }),
      rawClient.call('content.getTrending', { entity_language: 'hindi' }, { languages: ['hindi'] }),
    ]),
  );

  assert.equal(isValidTrendingPayload(rawUrdu.data), true, 'Raw urdu content.getTrending returned invalid payload shape');
  const extractRawEntries = (payload) => {
    if (Array.isArray(payload)) return payload;
    if (Array.isArray(payload?.data)) return payload.data;
    return [...(payload?.songs || []), ...(payload?.playlists || []), ...(payload?.albums || [])];
  };
  const urduEntries = extractRawEntries(rawUrdu.data);
  const hindiEntries = extractRawEntries(rawHindi.data);
  assert.ok(urduEntries.length > 0, 'Raw urdu content.getTrending returned 0 entries');
  const hindiIdSet = new Set(hindiEntries.map((item) => item?.id).filter(Boolean));
  const overlapCount = urduEntries.filter((item) => hindiIdSet.has(item?.id)).length;
  const urduLangCounts = {};
  for (const item of urduEntries) {
    const lang = String(item?.language ?? item?.more_info?.language ?? '(untagged)').toLowerCase() || '(untagged)';
    urduLangCounts[lang] = (urduLangCounts[lang] || 0) + 1;
  }
  const onlyContradictingUrdu = hasOnlyContradictingTrendingItems(rawUrdu.data, 'urdu');
  console.log(
    `[Test 3] Raw api.php content.getTrending(entity_language=urdu): ${urduEntries.length} items, ${overlapCount}/${urduEntries.length} overlap with hindi (${hindiEntries.length} items), raw language tags=${JSON.stringify(urduLangCounts)}, onlyContradicting=${onlyContradictingUrdu}`,
  );

  for (const [label, base] of [
    ['vercel', vercelUrl],
    ['render', renderUrl],
  ]) {
    const res = await fetch(`${base}/api/trending?language=urdu`, { signal: AbortSignal.timeout(15_000) });
    if (res.status === 403 || res.status === 429 || res.status === 504) {
      throw new Error(`[LIVE_EVIDENCE_UNAVAILABLE] ${label} /api/trending?language=urdu returned ${res.status}`);
    }
    const payload = await res.json();
    if (res.status === 200) {
      assert.equal(
        onlyContradictingUrdu,
        false,
        `${label} /api/trending?language=urdu returned 200 despite all raw items contradicting urdu`,
      );
      assert.equal(payload.success, true);
      assert.equal(payload.meta?.entitiesDecoded, true);
      assert.ok(payload.data?.languages?.includes('urdu'), `${label} trending urdu missing language metadata`);
      const songs = payload.data?.songs || [];
      const playlists = payload.data?.playlists || [];
      const albums = payload.data?.albums || [];
      const allItems = [...songs, ...playlists, ...albums];
      assert.ok(allItems.length > 0, `${label} /api/trending?language=urdu 200 response must not be empty`);
      assertItemIdsAndNames(allItems, `${label} trending urdu`);
      for (const item of allItems) {
        const itemLangs = extractLanguageSet(item.language);
        if (itemLangs.length > 0) {
          assert.ok(
            itemLangs.includes('urdu'),
            `${label} /api/trending?language=urdu leaked non-urdu item ${item.id} (${item.language})`,
          );
        }
      }
      console.log(
        `[Test 3] ${label} normalized /api/trending?language=urdu -> HTTP 200 (songs=${songs.length}, playlists=${playlists.length}, albums=${albums.length}; 0 hindi-tagged items)`,
      );
    } else {
      assert.equal(
        res.status,
        502,
        `${label} /api/trending?language=urdu expected 200 or 502 (all-contradicting rejection), got ${res.status}`,
      );
      assert.deepEqual(
        payload,
        { success: false, message: 'JioSaavn upstream unavailable' },
        `${label} /api/trending?language=urdu 502 returned unexpected error payload`,
      );

      let capturedTrendingUpstream = null;
      const observingRealFetch = async (input, init) => {
        const response = await globalThis.fetch(input, init);
        const href = typeof input === 'string' ? input : input?.url || '';
        if (href.includes('content.getTrending')) {
          try {
            capturedTrendingUpstream = await response.clone().json();
          } catch {
            capturedTrendingUpstream = null;
          }
        }
        return response;
      };
      const observedRouter = createRouter({ enableDiscovery: true, fetch: observingRealFetch });
      const observedRes = await runLiveStep(`${label} observed /api/trending?language=urdu`, () =>
        observedRouter.handle({ method: 'GET', url: '/api/trending?language=urdu' }),
      );
      assert.equal(
        observedRes.status,
        502,
        `Observed /api/trending?language=urdu expected 502 to match ${label} 502 response, got ${observedRes.status}`,
      );
      assert.ok(
        capturedTrendingUpstream && isValidTrendingPayload(capturedTrendingUpstream),
        '502 path did not capture a valid upstream content.getTrending payload',
      );
      assert.equal(
        hasOnlyContradictingTrendingItems(capturedTrendingUpstream, 'urdu'),
        true,
        '502 path must only reject when captured upstream trending items all contradict urdu',
      );
      const observedNorm = normalizeTrendingResponse({
        trendingPayloads: [{ language: 'urdu', payload: capturedTrendingUpstream }],
        languages: ['urdu'],
        requestedLanguages: ['urdu'],
        failedLanguages: [],
      });
      const expectedUntypedTotal =
        observedNorm.songs.length + observedNorm.playlists.length + observedNorm.albums.length;
      assert.equal(
        expectedUntypedTotal,
        0,
        `502 path captured payload yielded ${expectedUntypedTotal} normalized items instead of 0`,
      );
      assert.ok(
        extractRawEntries(capturedTrendingUpstream).every((item) => {
          const itemLangs = extractLanguageSet(item?.language ?? item?.more_info?.language);
          return itemLangs.length > 0 && !itemLangs.includes('urdu');
        }),
        '502 requires every captured raw item to fail urdu language verification',
      );
      console.log(
        `[Test 3] ${label} normalized /api/trending?language=urdu -> HTTP 502 with structured upstream rejection verified against observed upstream payload`,
      );
    }
  }

  // 3c. channel.getDetails Mood & Genre Enrichment on /api/browse?language=hindi + Render /api/playlists click-through
  const [rawLaunchHindi, rawModulesHindi] = await runLiveStep('raw api.php browse_discover inspection', () =>
    Promise.all([
      rawClient.call('webapi.getLaunchData', {}, { languages: ['hindi'] }),
      rawClient.call('content.getBrowseModules', {}, { languages: ['hindi'] }),
    ]),
  );
  const rawChannels = [
    ...(Array.isArray(rawLaunchHindi.data?.browse_discover) ? rawLaunchHindi.data.browse_discover : []),
    ...(Array.isArray(rawModulesHindi.data?.browse_discover) ? rawModulesHindi.data.browse_discover : []),
  ];
  const hasEmbeddedChannelItems = rawChannels.some(
    (ch) => (Array.isArray(ch?.items) && ch.items.length > 0) || (Array.isArray(ch?.list) && ch.list.length > 0),
  );
  const promoCount =
    (Array.isArray(rawLaunchHindi.data?.['promo:vx:data:76']) ? rawLaunchHindi.data['promo:vx:data:76'].length : 0) +
    (Array.isArray(rawModulesHindi.data?.['promo:vx:data:76']) ? rawModulesHindi.data['promo:vx:data:76'].length : 0);
  console.log(
    `[Test 3] Raw api.php hindi browse: channels=${rawChannels.length}, embeddedItems=${hasEmbeddedChannelItems}, promo:vx:data:76=${promoCount} (${hasEmbeddedChannelItems ? 'embedded items present' : 'populated via channel.getDetails enrichment'})`,
  );

  const [vercelBrowseHindi, renderBrowseHindi] = await runLiveStep('hindi browse enrichment', () =>
    Promise.all([
      fetchJsonStatus(`${vercelUrl}/api/browse?language=hindi`),
      fetchJsonStatus(`${renderUrl}/api/browse?language=hindi`),
    ]),
  );

  for (const [label, br] of [
    ['vercel', vercelBrowseHindi],
    ['render', renderBrowseHindi],
  ]) {
    assert.equal(br.status, 200);
    assert.equal(br.json?.success, true);
    assert.equal(br.json?.meta?.entitiesDecoded, true);
    assert.ok(
      br.json.data.moods.some((mod) => Array.isArray(mod.items) && mod.items.length > 0),
      `${label} browse hindi moods must have non-empty items`,
    );
    assert.ok(
      br.json.data.genres.some((mod) => Array.isArray(mod.items) && mod.items.length > 0),
      `${label} browse hindi genres must have non-empty items`,
    );
  }

  const moodPlaylist = renderBrowseHindi.json.data.moods
    .flatMap((mod) => mod.items || [])
    .find((item) => SAFE_ID_RE.test(item?.id || ''));
  const genrePlaylist = renderBrowseHindi.json.data.genres
    .flatMap((mod) => mod.items || [])
    .find((item) => SAFE_ID_RE.test(item?.id || ''));
  assert.ok(moodPlaylist && genrePlaylist, 'Expected valid mood and genre playlist IDs from browse');

  for (const [kind, playlist] of [
    ['mood', moodPlaylist],
    ['genre', genrePlaylist],
  ]) {
    const plRes = await runLiveStep(`render /api/playlists (${kind})`, () =>
      fetchJsonStatus(`${renderUrl}/api/playlists?id=${encodeURIComponent(playlist.id)}&limit=5&format=normalized`),
    );
    assert.equal(plRes.status, 200, `Render /api/playlists failed for ${kind} playlist ${playlist.id}`);
    assert.equal(plRes.json?.success, true);
    assert.equal(plRes.json?.meta?.entitiesDecoded, true);
    assert.equal(plRes.json?.data?.id, playlist.id);
    assert.ok(
      Array.isArray(plRes.json?.data?.songs) && plRes.json.data.songs.length > 0,
      `Render /api/playlists (${kind}) returned no songs`,
    );
  }
});

test('Test 4: Render Catalog Compatibility Routes against Live Discovered IDs', async () => {
  const seedSearch = await runLiveStep('discover live IDs for catalog routes', () =>
    fetchJsonStatus(`${renderUrl}/api/search/songs?query=${encodeURIComponent('tum hi ho')}&limit=10&format=normalized`),
  );
  assert.equal(seedSearch.status, 200);
  const songs = seedSearch.json?.data?.results || [];
  const songWithCredits = songs.find(
    (s) => SAFE_ID_RE.test(s?.album?.id || '') && SAFE_ID_RE.test(s?.artists?.primary?.[0]?.id || ''),
  );
  assert.ok(songWithCredits, 'Could not discover live song with both album.id and primary artist id');

  const albumId = songWithCredits.album.id;
  const albumUrl = songWithCredits.album.url;
  const artistId = songWithCredits.artists.primary[0].id;

  const browseRes = await runLiveStep('discover live playlist ID', () =>
    fetchJsonStatus(`${renderUrl}/api/browse?language=hindi`),
  );
  assert.equal(browseRes.status, 200);
  const playlist = browseRes.json?.data?.featuredPlaylists?.find((p) => SAFE_ID_RE.test(p?.id || ''));
  assert.ok(playlist, 'Could not discover live playlist ID from browse');

  const primaryAlbum = await fetchJsonStatus(`${vercelUrl}/api/albums?id=${encodeURIComponent(albumId)}`);
  assert.equal(primaryAlbum.status, 200, 'Vercel should serve the extended catalog');

  // /api/albums (legacy + normalized + link=)
  const [albumLegacy, albumNorm] = await runLiveStep('render /api/albums', () =>
    Promise.all([
      fetchJsonStatus(`${renderUrl}/api/albums?id=${encodeURIComponent(albumId)}`),
      fetchJsonStatus(`${renderUrl}/api/albums?id=${encodeURIComponent(albumId)}&format=normalized`),
    ]),
  );
  assert.equal(albumLegacy.status, 200);
  assert.equal(albumLegacy.json?.success, true);
  assert.equal(albumLegacy.json?.meta?.entitiesDecoded, undefined);
  assert.equal(albumLegacy.json?.data?.id, albumId);
  assert.ok(Array.isArray(albumLegacy.json?.data?.songs) && albumLegacy.json.data.songs.length > 0);

  assert.equal(albumNorm.status, 200);
  assert.equal(albumNorm.json?.success, true);
  assert.equal(albumNorm.json?.meta?.entitiesDecoded, true);
  assert.equal(albumNorm.json?.data?.id, albumId);
  assert.ok(Array.isArray(albumNorm.json?.data?.songs) && albumNorm.json.data.songs.length > 0);
  assert.ok(Array.isArray(albumNorm.json?.data?.artists?.all), 'Normalized album missing artists.all');

  if (typeof albumUrl === 'string' && /^https:\/\/(?:www\.)?(?:jio)?saavn\.com\/album\//.test(albumUrl)) {
    const albumByLink = await runLiveStep('render /api/albums?link=', () =>
      fetchJsonStatus(`${renderUrl}/api/albums?link=${encodeURIComponent(albumUrl)}&format=normalized`),
    );
    assert.equal(albumByLink.status, 200);
    assert.equal(albumByLink.json?.data?.id, albumId);
  }

  // /api/playlists (legacy + normalized + link=)
  const [plLegacy, plNorm] = await runLiveStep('render /api/playlists', () =>
    Promise.all([
      fetchJsonStatus(`${renderUrl}/api/playlists?id=${encodeURIComponent(playlist.id)}&limit=5`),
      fetchJsonStatus(`${renderUrl}/api/playlists?id=${encodeURIComponent(playlist.id)}&limit=5&format=normalized`),
    ]),
  );
  assert.equal(plLegacy.status, 200);
  assert.equal(plLegacy.json?.meta?.entitiesDecoded, undefined);
  assert.equal(plLegacy.json?.data?.id, playlist.id);
  assert.ok(plLegacy.json.data.songs.length > 0 && plLegacy.json.data.songs.length <= 5);

  assert.equal(plNorm.status, 200);
  assert.equal(plNorm.json?.meta?.entitiesDecoded, true);
  assert.equal(plNorm.json?.data?.id, playlist.id);
  assert.ok(plNorm.json.data.songs.length > 0 && plNorm.json.data.songs.length <= 5);

  if (
    typeof playlist.url === 'string' &&
    /^https:\/\/(?:www\.)?(?:jio)?saavn\.com\/(?:featured|s\/playlist)\//.test(playlist.url)
  ) {
    const plByLink = await runLiveStep('render /api/playlists?link=', () =>
      fetchJsonStatus(`${renderUrl}/api/playlists?link=${encodeURIComponent(playlist.url)}&limit=5&format=normalized`),
    );
    assert.equal(plByLink.status, 200);
    assert.equal(plByLink.json?.data?.id, playlist.id);
  }

  // /api/artists?id=... , /api/artists/:id , /api/artists/:id/songs , /api/artists/:id/albums
  const [artQueryLegacy, artQueryNorm, artPathNorm, artSongsLegacy, artSongsNorm, artAlbumsLegacy, artAlbumsNorm] =
    await runLiveStep('render /api/artists routes', () =>
      Promise.all([
        fetchJsonStatus(`${renderUrl}/api/artists?id=${encodeURIComponent(artistId)}`),
        fetchJsonStatus(`${renderUrl}/api/artists?id=${encodeURIComponent(artistId)}&format=normalized`),
        fetchJsonStatus(`${renderUrl}/api/artists/${encodeURIComponent(artistId)}?format=normalized`),
        fetchJsonStatus(`${renderUrl}/api/artists/${encodeURIComponent(artistId)}/songs`),
        fetchJsonStatus(`${renderUrl}/api/artists/${encodeURIComponent(artistId)}/songs?format=normalized`),
        fetchJsonStatus(`${renderUrl}/api/artists/${encodeURIComponent(artistId)}/albums`),
        fetchJsonStatus(`${renderUrl}/api/artists/${encodeURIComponent(artistId)}/albums?format=normalized`),
      ]),
    );

  assert.equal(artQueryLegacy.status, 200);
  assert.equal(artQueryLegacy.json?.meta?.entitiesDecoded, undefined);
  assert.equal(artQueryLegacy.json?.data?.id, artistId);

  assert.equal(artQueryNorm.status, 200);
  assert.equal(artQueryNorm.json?.meta?.entitiesDecoded, true);
  assert.equal(artQueryNorm.json?.data?.id, artistId);
  assert.ok(typeof artQueryNorm.json?.data?.name === 'string' && artQueryNorm.json.data.name.length > 0);
  assert.ok(Array.isArray(artQueryNorm.json?.data?.topSongs), 'Expected artist topSongs array');
  assert.ok(Array.isArray(artQueryNorm.json?.data?.topAlbums), 'Expected artist topAlbums array');

  assert.equal(artPathNorm.status, 200);
  assert.equal(artPathNorm.json?.data?.id, artistId);
  assert.equal(artPathNorm.json?.data?.name, artQueryNorm.json?.data?.name);

  assert.equal(artSongsLegacy.status, 200);
  assert.equal(artSongsLegacy.json?.meta?.entitiesDecoded, undefined);
  assert.ok(Array.isArray(artSongsLegacy.json?.data?.songs) && artSongsLegacy.json.data.songs.length > 0);

  assert.equal(artSongsNorm.status, 200);
  assert.equal(artSongsNorm.json?.meta?.entitiesDecoded, true);
  assert.equal(typeof artSongsNorm.json?.data?.total, 'number');
  assert.ok(Array.isArray(artSongsNorm.json?.data?.songs) && artSongsNorm.json.data.songs.length > 0);

  assert.equal(artAlbumsLegacy.status, 200);
  assert.equal(artAlbumsLegacy.json?.meta?.entitiesDecoded, undefined);
  assert.ok(Array.isArray(artAlbumsLegacy.json?.data?.albums) && artAlbumsLegacy.json.data.albums.length > 0);

  assert.equal(artAlbumsNorm.status, 200);
  assert.equal(artAlbumsNorm.json?.meta?.entitiesDecoded, true);
  assert.equal(typeof artAlbumsNorm.json?.data?.total, 'number');
  assert.ok(Array.isArray(artAlbumsNorm.json?.data?.albums) && artAlbumsNorm.json.data.albums.length > 0);
});

test('Typed JioSaavn gateway song search through the live Vercel adapter', async () => {
  const vite = await createConfiguredViteSsrServer({ VITE_JIOSAAVN_API_URL: vercelUrl, VITE_JIOSAAVN_WORKER_URL: workerUrl });
  try {
    const { getAppMusicGateway } = await vite.ssrLoadModule('/web/src/services/music/appCollections.ts');
    telemetry.length = 0;
    const typedSongs = await runLiveStep('Vite SSR typed JioSaavn search', () =>
      getAppMusicGateway().searchSongs('tum hi ho', AbortSignal.timeout(15_000)),
    );
    assert.equal(typedSongs.ok, true, JSON.stringify(typedSongs));
    assert.ok(typedSongs.data.items.length > 0);
    assert.ok(typedSongs.data.items.every(song => song.ref.provider === 'jiosaavn' && !HTML_ENTITY_RE.test(song.name)));
    assert.ok(telemetry.some(req => req.origin === 'vercel' && req.pathname === '/api/search/songs' &&
      req.searchParams.get('pagination') === 'gateway-v1'));
  } finally {
    await closeViteSsrServer(vite);
  }
});

test('Test 5: Real Vite SSR Web Client (jiosaavn.ts, homeDiscovery.ts, saavnDiscovery.ts) with ZERO fetch mocks', async () => {
  // 5a. Release approval OFF -> getJioSaavnGlobalTop falls back to /api/search/songs without touching /api/trending
  let viteOff = null;
  try {
    viteOff = await createConfiguredViteSsrServer({
      VITE_JIOSAAVN_API_URL: vercelUrl,
      VITE_JIOSAAVN_FALLBACK_URL: renderUrl,
      VITE_JIOSAAVN_WORKER_URL: workerUrl,
      VITE_JIOSAAVN_DISCOVERY: 'false',
    });
    const jiosaavnOff = await viteOff.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
    const homeOff = await viteOff.ssrLoadModule('/web/src/services/homeDiscovery.ts');
    jiosaavnOff.resetJioSaavnVersionCacheForTest();
    jiosaavnOff.resetJioSaavnDiscoveryGateForTest();

    assert.equal(jiosaavnOff.jioSaavnSearchOrigin, vercelUrl);
    assert.equal(jiosaavnOff.jioSaavnFallbackOrigin, renderUrl);
    assert.equal(jiosaavnOff.hasReleaseApprovalForHomeDiscovery(), false);

    telemetry.length = 0;
    const topOff = await runLiveStep('Vite SSR discovery=false getJioSaavnGlobalTop', () =>
      homeOff.getJioSaavnGlobalTop('hindi'),
    );
    assert.ok(Array.isArray(topOff) && topOff.length > 0, 'discovery=false getJioSaavnGlobalTop returned empty');
    assert.ok(topOff.every((track) => track.id.startsWith('jiosaavn:')));
    assert.equal(
      telemetry.some((req) => req.pathname === '/api/trending'),
      false,
      'discovery=false must NOT touch /api/trending',
    );
    assert.equal(
      telemetry.some(
        (req) => req.pathname === '/api/search/songs' && req.searchParams.get('format') === 'normalized',
      ),
      true,
      'discovery=false should call /api/search/songs?format=normalized',
    );
  } finally {
    await closeViteSsrServer(viteOff);
  }

  // 5b. Release approval ON -> full discovery, search, suggestions & urdu fallback over real loopback HTTP
  let viteOn = null;
  try {
    viteOn = await createConfiguredViteSsrServer({
      VITE_JIOSAAVN_API_URL: vercelUrl,
      VITE_JIOSAAVN_FALLBACK_URL: renderUrl,
      VITE_JIOSAAVN_WORKER_URL: workerUrl,
      VITE_JIOSAAVN_DISCOVERY: 'true',
      VITE_JIOSAAVN_VERCEL_COMMIT: 'live-local-vercel',
    });
    const jiosaavn = await viteOn.ssrLoadModule('/web/src/services/jiosaavn/jiosaavn.ts');
    const home = await viteOn.ssrLoadModule('/web/src/services/homeDiscovery.ts');
    const discovery = await viteOn.ssrLoadModule('/web/src/services/jiosaavn/saavnDiscovery.ts');
    jiosaavn.resetJioSaavnVersionCacheForTest();
    jiosaavn.resetJioSaavnDiscoveryGateForTest();

    assert.equal(jiosaavn.jioSaavnSearchOrigin, vercelUrl);
    assert.equal(jiosaavn.jioSaavnFallbackOrigin, renderUrl);
    assert.equal(jiosaavn.hasReleaseApprovalForHomeDiscovery(), true);

    telemetry.length = 0;
    const searchTracks = await runLiveStep('Vite SSR searchJioSaavn', () =>
      jiosaavn.searchJioSaavn('tum hi ho', AbortSignal.timeout(15_000), 5),
    );
    assert.ok(searchTracks.length > 0, 'searchJioSaavn returned empty tracks');
    assert.ok(searchTracks.every((t) => t.id.startsWith('jiosaavn:') && !HTML_ENTITY_RE.test(t.title)));
    assert.equal(
      telemetry.some(
        (req) =>
          req.origin === 'vercel' &&
          req.pathname === '/api/search/songs' &&
          req.searchParams.get('format') === 'normalized',
      ),
      true,
      'searchJioSaavn should call local Vercel /api/search/songs?format=normalized',
    );

    const appMusic = await viteOn.ssrLoadModule('/web/src/services/music/appCollections.ts');
    telemetry.length = 0;
    const typedBrowse = await runLiveStep('Vite SSR typed Home browse', () =>
      appMusic.getHomeBrowseCollections('hindi'),
    );
    const browseRequests = telemetry.map(({ origin, pathname, responseStatus }) =>
      ({ origin, pathname, responseStatus }));
    assert.equal(typedBrowse.ok, true, JSON.stringify({ result: typedBrowse, requests: browseRequests }));
    const [featured] = typedBrowse.data.featuredPlaylists;
    assert.equal(featured.entity.kind, 'playlist');
    assert.equal(featured.entity.ref.provider, 'jiosaavn');
    assert.ok(featured.cover.slots.every(slot => slot.state === 'pending'));
    const detail = await runLiveStep('Vite SSR typed Home playlist details', () =>
      appMusic.getAppMusicCollections().details(featured.entity.ref),
    );
    assert.equal(detail.ok, true, JSON.stringify(detail));
    assert.equal(detail.data.cover.slots[0].ref.id, detail.data.entity.tracks.items[0].ref.id);
    const homeCollections = await viteOn.ssrLoadModule('/web/src/services/music/homeCollections.ts');
    const lanes = await runLiveStep('Vite SSR shared Home categories', () =>
      homeCollections.loadHomeBrowseSections(['hindi'], AbortSignal.timeout(12_000)),
    );
    for (const key of ['providerPlaylists', 'charts', 'moods', 'genres']) {
      assert.equal(lanes[key].ok, true, JSON.stringify(lanes[key]));
      assert.ok(lanes[key].data.length > 0, `Expected a populated Hindi ${key} lane`);
    }
    const hydrated = await runLiveStep('Vite SSR bounded Home playlist collage', () =>
      homeCollections.hydrateHomeCover(featured.entity.ref),
    );
    assert.equal(hydrated.ok, true, JSON.stringify(hydrated));
    assert.deepEqual(
      hydrated.data.slots.filter(slot => slot.state === 'track').map(slot => slot.ref.id),
      detail.data.entity.tracks.items.slice(0, 4).map(song => song.ref.id),
    );

    telemetry.length = 0;
    const quickPicks = await runLiveStep('Vite SSR anonymous Quick picks', () =>
      home.getJioSaavnGlobalTop(),
    );
    const trendingCalls = telemetry.filter(req => /^(?:\/api\/jiosaavn|\/api)\/trending$/.test(req.pathname) &&
      req.searchParams.toString() === 'type=songs');
    assert.ok(trendingCalls.length, 'Anonymous Quick picks should request typed trending without a language');
    const anonymousTrending = trendingCalls.find(req => req.responseStatus === 200);
    if (!anonymousTrending) {
      const statuses = trendingCalls.map(req => `${req.origin}=${req.responseStatus ?? 'no response'}`).join(', ');
      if (trendingCalls.every(req => req.responseStatus === null || [403, 429, 502, 504].includes(req.responseStatus))) {
        throw new Error(`[LIVE_EVIDENCE_UNAVAILABLE] Anonymous JioSaavn trending failed (${statuses})`);
      }
      assert.fail(`Unexpected anonymous JioSaavn trending status (${statuses})`);
    }
    const editorialIds = [...new Set(JSON.parse(anonymousTrending.responseBody).data.songs
      .map(song => `jiosaavn:${song.id}`))].slice(0, 24);
    const quickPickIds = quickPicks.map(track => track.id);
    assert.deepEqual(quickPickIds.slice(0, editorialIds.length), editorialIds);
    assert.ok(quickPickIds.length <= 24);
    assert.equal(new Set(quickPickIds).size, quickPickIds.length);
    if (editorialIds.length < 24) {
      const chartPages = telemetry.filter(req => /^(?:\/api\/jiosaavn|\/api)\/playlists$/.test(req.pathname) && req.responseStatus === 200);
      const chartIds = new Set(chartPages.flatMap(req => JSON.parse(req.responseBody).data.songs
        .map(song => `jiosaavn:${song.id}`)));
      assert.ok(chartPages.length > 0 && chartPages.length <= 2);
      assert.equal(quickPickIds.length, Math.min(24, new Set([...editorialIds, ...chartIds]).size));
      assert.ok(quickPickIds.slice(editorialIds.length).every(id => chartIds.has(id)));
      assert.ok(telemetry.every(req => !req.pathname.endsWith('/search/songs')));
    }
    console.log(`[Test 5b] Anonymous Quick picks returned ${quickPickIds.length} unique songs from ${editorialIds.length} trending songs plus chart playlist tracks.`);

    telemetry.length = 0;
    const shelves = await runLiveStep('Vite SSR getJioSaavnShelves(["tamil"])', () =>
      home.getJioSaavnShelves(['tamil']),
    );
    assert.equal(shelves.length, 1);
    assert.equal(shelves[0].language, 'tamil');
    assert.ok(shelves[0].tracks.length > 0, 'Tamil shelf returned zero tracks');
    assert.ok(shelves[0].tracks.every((t) => t.id.startsWith('jiosaavn:')));
    assert.equal(
      telemetry.some((req) => req.pathname === '/api/trending' && req.searchParams.get('languages') === 'tamil'),
      true,
      'getJioSaavnShelves should call /api/trending?languages=tamil',
    );

    const hindiTop = await runLiveStep('Vite SSR getJioSaavnGlobalTop("hindi")', () =>
      home.getJioSaavnGlobalTop('hindi'),
    );
    assert.ok(hindiTop.length > 0, 'getJioSaavnGlobalTop("hindi") returned zero tracks');
    assert.ok(hindiTop.every((t) => t.id.startsWith('jiosaavn:')));

    const urduTrendingSongsRes = await runLiveStep('probe /api/trending?language=urdu&type=songs', () =>
      fetchJsonStatus(`${vercelUrl}/api/trending?language=urdu&type=songs`),
    );
    const urduTrendingSongs =
      urduTrendingSongsRes.status === 200 ? (urduTrendingSongsRes.json?.data?.songs || []) : [];
    const directUrduTrendingIds = new Set(urduTrendingSongs.map((song) => `jiosaavn:${song.id}`));
    for (const song of urduTrendingSongs) {
      assert.match(String(song?.id || ''), SAFE_ID_RE, 'Direct urdu trending song has invalid ID');
      assert.ok(
        !extractLanguageSet(song.language).includes('hindi'),
        `Direct /api/trending?language=urdu&type=songs leaked hindi song ${song.id}`,
      );
    }

    telemetry.length = 0;
    const urduTop = await runLiveStep('Vite SSR getJioSaavnGlobalTop("urdu")', () =>
      home.getJioSaavnGlobalTop('urdu'),
    );
    assert.ok(urduTop.length > 0, 'getJioSaavnGlobalTop("urdu") returned zero tracks');
    assert.ok(urduTop.every((t) => t.id.startsWith('jiosaavn:')));
    assert.equal(
      urduTop.some((t) => t.language === 'hindi'),
      false,
      'getJioSaavnGlobalTop("urdu") must not return hindi-tagged tracks',
    );
    const urduTrendingCall = telemetry.find(
      (req) =>
        req.pathname === '/api/trending' &&
        (req.searchParams.get('languages') === 'urdu' || req.searchParams.get('language') === 'urdu') &&
        req.searchParams.get('type') === 'songs',
    );
    assert.ok(urduTrendingCall, 'getJioSaavnGlobalTop("urdu") must call /api/trending with language=urdu&type=songs');

    assert.equal(
      urduTrendingCall.responseStatus,
      200,
      `Expected /api/trending?languages=urdu&type=songs HTTP 200, got ${urduTrendingCall.responseStatus}`,
    );
    const capturedTrendingPayload = JSON.parse(urduTrendingCall.responseBody || '{}');
    assert.equal(
      Array.isArray(capturedTrendingPayload?.data?.songs),
      true,
      'Captured /api/trending?languages=urdu&type=songs response missing data.songs array',
    );
    const capturedTrendingSongs = capturedTrendingPayload.data.songs;

    if (capturedTrendingSongs.length === 0) {
      assert.equal(
        telemetry.some(
          (req) =>
            req.pathname === '/api/search/songs' &&
            req.searchParams.get('query') === 'urdu top songs' &&
            req.searchParams.get('format') === 'normalized',
        ),
        true,
        'getJioSaavnGlobalTop("urdu") must fall back to /api/search/songs?query=urdu+top+songs when captured trending songs are empty',
      );
      console.log('[Test 5b] captured /api/trending urdu songs were empty -> verified search fallback.');
    } else {
      assert.equal(urduTrendingCall.responseStatus, 200, 'Expected /api/trending?languages=urdu&type=songs HTTP 200');
      assert.equal(
        telemetry.some((req) => req.pathname === '/api/search/songs'),
        false,
        'getJioSaavnGlobalTop("urdu") must bypass /api/search/songs when captured /api/trending?type=songs succeeds with tracks',
      );
      const capturedUrduIds = new Set(capturedTrendingSongs.map((s) => `jiosaavn:${s.id}`));
      assert.ok(
        urduTop.every((t) => capturedUrduIds.has(t.id)),
        'getJioSaavnGlobalTop("urdu") returned tracks not present in captured /api/trending response',
      );
      const urduOverlap = urduTop.filter((t) => directUrduTrendingIds.has(t.id));
      if (directUrduTrendingIds.size > 0) {
        assert.ok(
          urduOverlap.length > 0,
          'getJioSaavnGlobalTop("urdu") returned tracks did not overlap /api/trending?language=urdu&type=songs IDs',
        );
      }
      console.log(
        `[Test 5b] Captured /api/trending?languages=urdu&type=songs returned ${capturedTrendingSongs.length} Urdu-tagged song(s); getJioSaavnGlobalTop("urdu") bypassed /api/search/songs and matched ${urduOverlap.length}/${urduTop.length} direct trending ID(s).`,
      );
    }

    telemetry.length = 0;
    const browseDiscovery = await runLiveStep('Vite SSR getJioSaavnBrowseDiscovery(["hindi"])', () =>
      home.getJioSaavnBrowseDiscovery(['hindi']),
    );
    assert.equal(browseDiscovery.ok, true, 'getJioSaavnBrowseDiscovery(["hindi"]) returned ok: false');
    assert.ok(browseDiscovery.charts.length > 0);
    assert.ok(browseDiscovery.featuredPlaylists.length > 0);
    assert.ok(browseDiscovery.moods.some((m) => m.items.length > 0));
    assert.ok(browseDiscovery.genres.some((g) => g.items.length > 0));
    assert.equal(
      telemetry.some((req) => req.pathname === '/api/browse' && req.searchParams.get('languages') === 'hindi'),
      true,
      'getJioSaavnBrowseDiscovery should call /api/browse?languages=hindi',
    );

    // Seed with reliable live track for suggestions
    const seedTrack = searchTracks.find((t) => Boolean(t.author)) || searchTracks[0];
    const rawSeedId = seedTrack.id.slice('jiosaavn:'.length);

    const [directForYouSugRes, directRecommendSugRes] = await runLiveStep(
      `probe /api/songs/${rawSeedId}/suggestions`,
      () =>
        Promise.all([
          fetchJsonStatus(
            `${vercelUrl}/api/songs/${encodeURIComponent(rawSeedId)}/suggestions?limit=20&format=normalized&languages=hindi`,
          ),
          fetchJsonStatus(
            `${vercelUrl}/api/songs/${encodeURIComponent(rawSeedId)}/suggestions?limit=20&format=normalized`,
          ),
        ]),
    );
    for (const [label, sugProbe] of [
      ['hindi suggestions', directForYouSugRes],
      ['unfiltered suggestions', directRecommendSugRes],
    ]) {
      assert.equal(sugProbe.status, 200, `${label} returned HTTP ${sugProbe.status}`);
      assert.equal(sugProbe.json?.success, true, `${label} success !== true`);
      assert.equal(sugProbe.json?.meta?.entitiesDecoded, true, `${label} missing meta.entitiesDecoded: true`);
      assert.ok(
        Array.isArray(sugProbe.json?.data) && sugProbe.json.data.length > 0,
        `${label} returned empty suggestions`,
      );
      assertItemIdsAndNames(sugProbe.json.data, label);
      assert.equal(
        sugProbe.json.data.some((s) => s.id === rawSeedId),
        false,
        `${label} should not include seed ID ${rawSeedId}`,
      );
    }
    const directForYouIds = new Set(directForYouSugRes.json.data.map((s) => `jiosaavn:${s.id}`));
    const directRecommendIds = new Set(directRecommendSugRes.json.data.map((s) => `jiosaavn:${s.id}`));

    telemetry.length = 0;
    const forYou = await runLiveStep('Vite SSR getJioSaavnForYou', () =>
      home.getJioSaavnForYou({
        recentTracks: [seedTrack],
        languages: ['hindi'],
        limit: 6,
      }),
    );
    assert.equal(forYou.ok, true, 'getJioSaavnForYou returned ok: false');
    assert.equal(forYou.seed?.id, seedTrack.id);
    assert.ok(forYou.tracks.length > 0);
    assert.ok(forYou.tracks.every((t) => t.id.startsWith('jiosaavn:') && t.id !== seedTrack.id));
    const forYouSugCall = telemetry.find((req) => req.pathname === `/api/songs/${rawSeedId}/suggestions`);
    assert.ok(forYouSugCall, 'getJioSaavnForYou should call /api/songs/:id/suggestions');
    assert.equal(forYouSugCall.responseStatus, 200, 'getJioSaavnForYou suggestions call did not return 200');
    assert.equal(
      telemetry.some((req) => req.pathname === '/api/trending' || req.pathname === '/api/search/songs'),
      false,
      'getJioSaavnForYou must not silently fall back to /api/trending or /api/search/songs when suggestions exist',
    );
    const capturedForYouJson = JSON.parse(forYouSugCall.responseBody || '{}');
    const capturedForYouIds = new Set((capturedForYouJson?.data || []).map((s) => `jiosaavn:${s.id}`));
    assert.ok(capturedForYouIds.size > 0, 'Captured getJioSaavnForYou suggestions response was empty');
    assert.ok(
      forYou.tracks.every((t) => capturedForYouIds.has(t.id)),
      'getJioSaavnForYou tracks must originate from /api/songs/:id/suggestions IDs',
    );
    assert.ok(
      forYou.tracks.some((t) => directForYouIds.has(t.id)),
      'getJioSaavnForYou tracks must overlap direct /api/songs/:id/suggestions IDs',
    );

    telemetry.length = 0;
    const recommended = await runLiveStep('Vite SSR recommendSaavnTracks', () =>
      discovery.recommendSaavnTracks(
        {
          id: seedTrack.id,
          title: seedTrack.title,
          artist: seedTrack.author || 'Arijit Singh',
        },
        AbortSignal.timeout(15_000),
      ),
    );
    assert.ok(recommended.length > 0, 'recommendSaavnTracks returned zero tracks');
    assert.ok(recommended.every((t) => t.id.startsWith('jiosaavn:') && t.id !== seedTrack.id));
    const recommendSugCall = telemetry.find((req) => req.pathname === `/api/songs/${rawSeedId}/suggestions`);
    assert.ok(recommendSugCall, 'recommendSaavnTracks should query /api/songs/:id/suggestions');
    assert.equal(recommendSugCall.responseStatus, 200, 'recommendSaavnTracks suggestions call did not return 200');
    const capturedRecommendJson = JSON.parse(recommendSugCall.responseBody || '{}');
    const capturedRecommendIds = new Set((capturedRecommendJson?.data || []).map((s) => `jiosaavn:${s.id}`));
    assert.ok(capturedRecommendIds.size > 0, 'Captured recommendSaavnTracks suggestions response was empty');
    const matchedFromCaptured = recommended.filter((t) => capturedRecommendIds.has(t.id));
    assert.ok(
      matchedFromCaptured.length > 0,
      'recommendSaavnTracks must include tracks from actual /api/songs/:id/suggestions IDs (not just search fallback)',
    );
    const matchedFromDirect = recommended.filter((t) => directRecommendIds.has(t.id));
    assert.ok(
      matchedFromDirect.length > 0,
      'recommendSaavnTracks must overlap direct /api/songs/:id/suggestions IDs',
    );

    // 5c. Failover test: shut down local Vercel server and prove real TCP failover to the local Worker
    await closeHttpServer(vercelServer);
    vercelClosed = true;
    jiosaavn.resetJioSaavnVersionCacheForTest();
    telemetry.length = 0;

    const failoverSearch = await runLiveStep('Vite SSR failover searchJioSaavn -> Worker', () =>
      jiosaavn.searchJioSaavn('believer', AbortSignal.timeout(15_000), 5),
    );
    assert.ok(failoverSearch.length > 0, 'Failover searchJioSaavn returned zero tracks');
    assert.ok(failoverSearch.every((t) => t.id.startsWith('jiosaavn:')));
    assert.equal(
      telemetry.some((req) => req.origin === 'worker' && req.pathname === '/api/jiosaavn/search/songs'),
      true,
      'Failover searchJioSaavn must hit local Worker /api/jiosaavn/search/songs over TCP',
    );

    telemetry.length = 0;
    const failoverTop = await runLiveStep('Vite SSR failover getJioSaavnGlobalTop -> Worker', () =>
      home.getJioSaavnGlobalTop('hindi'),
    );
    assert.ok(failoverTop.length > 0, 'Failover getJioSaavnGlobalTop returned zero tracks');
    assert.ok(failoverTop.every((t) => t.id.startsWith('jiosaavn:')));
    assert.equal(
      telemetry.some((req) => req.origin === 'worker' && req.pathname === '/api/jiosaavn/trending'),
      true,
      'Failover getJioSaavnGlobalTop must hit local Worker /api/jiosaavn/trending over TCP',
    );
  } finally {
    await closeViteSsrServer(viteOn);
  }
});
