import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const RETIRED_WORKER_ROUTES = ['saavn-recommendations'];
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STRONG_ETAG_RE = /^"[\x21\x23-\x7E\x80-\xFF]+"$/;
const DEFAULT_REQUEST_TIMEOUT_MS = 10_000;
const DEFAULT_TOTAL_TIMEOUT_MS = 90_000;
const RANGE_SAFETY_CAP_BYTES = 1024;
const DISCOVERY_LANGUAGE_CONTROL_RUNS = 3;
const DISCOVERY_MAX_JSON_BYTES = 1024 * 1024;
export const JIOSAAVN_VERIFY_PROFILES = Object.freeze(['legacy', 'unified-baseline', 'discovery']);

/** Redact secrets, CLI tokens, headers, and signed CDN URLs/query tokens from logs and errors. */
export function redactSecrets(input, extraSecrets = []) {
  let out = String(input ?? '');
  for (const secret of extraSecrets) {
    if (typeof secret === 'string' && secret.length >= 4) {
      out = out.split(secret).join('[REDACTED]');
    }
  }
  out = out.replace(/(--token(?:\s+|=)|--api-key(?:\s+|=))([^\s"']+)/gi, '$1[REDACTED]');
  out = out.replace(/(Authorization:\s*Bearer\s+|Bearer\s+)([A-Za-z0-9._~+/=-]{6,})/gi, '$1[REDACTED]');
  out = out.replace(/(x-vercel-protection-bypass["']?\s*[:=]\s*["']?)([^\s"',}]+)/gi, '$1[REDACTED]');
  out = out.replace(/(https?:\/\/aac\.saavncdn\.com(?::\d+)?)\/[^\s"'<>]*/gi, '$1/[REDACTED]');
  out = out.replace(/([?&](?:token|sig|signature|expires|key-pair-id|auth|x-vercel-protection-bypass)=)[^&\s"'<>]+/gi, '$1[REDACTED]');
  return out;
}

/** Recursively redact sensitive strings from a JSON-serializable summary object. */
export function redactObject(value, extraSecrets = []) {
  if (typeof value === 'string') return redactSecrets(value, extraSecrets);
  if (Array.isArray(value)) return value.map((item) => redactObject(item, extraSecrets));
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = redactObject(v, extraSecrets);
    }
    return out;
  }
  return value;
}

const REQUIRED_CAPABILITIES = {
  vercel: {
    'unified-baseline': ['search', 'audio', 'version'],
    discovery: ['search', 'audio', 'version', 'suggestions', 'trending', 'browse'],
  },
  render: {
    'unified-baseline': ['search', 'audio', 'version', 'albums', 'playlists', 'artists'],
    discovery: ['search', 'audio', 'version', 'albums', 'playlists', 'artists', 'trending', 'browse'],
  },
};

function createDeadlineBudget({
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
} = {}) {
  const deadline = Date.now() + totalTimeoutMs;
  return {
    remainingMs() {
      return Math.max(0, deadline - Date.now());
    },
    assertBudget() {
      if (Date.now() > deadline) {
        throw new Error(`Live verification exceeded total timeout budget (${totalTimeoutMs}ms)`);
      }
    },
    signalFor(userSignal = null) {
      const rem = Math.max(1, deadline - Date.now());
      if (Date.now() > deadline) {
        throw new Error(`Live verification exceeded total timeout budget (${totalTimeoutMs}ms)`);
      }
      const timeoutSig = AbortSignal.timeout(Math.min(requestTimeoutMs, rem));
      return userSignal ? AbortSignal.any([userSignal, timeoutSig]) : timeoutSig;
    },
  };
}

async function retry(fn, { attempts = 4, delayMs = 3000, budget } = {}) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    budget?.assertBudget?.();
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (i < attempts - 1 && delayMs > 0) {
        const waitMs = budget ? Math.min(delayMs, budget.remainingMs()) : delayMs;
        if (waitMs <= 0) break;
        await new Promise((resolve) => setTimeout(resolve, waitMs));
      }
    }
  }
  throw lastError;
}

async function fetchWithBudget(fetchImpl, url, init = {}, budget = null) {
  budget?.assertBudget?.();
  const signal = budget ? budget.signalFor(init.signal) : AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS);
  return fetchImpl(url, { ...init, signal });
}

async function fetchJson(fetchImpl, url, init, budget, maxBytes = null) {
  const signal = maxBytes === null ? null : budget.signalFor(init.signal);
  const res = await fetchWithBudget(fetchImpl, url, signal ? { ...init, signal } : init, budget);
  if (!res.ok) {
    await res.body?.cancel?.();
    throw new Error(`${redactSecrets(url)} returned HTTP ${res.status}`);
  }
  if (maxBytes === null) return res.json();
  const decoder = new TextDecoder();
  const chunks = [];
  await readBoundedBodyBytes(res, maxBytes, signal, (chunk) => {
    chunks.push(decoder.decode(chunk, { stream: true }));
  });
  chunks.push(decoder.decode());
  try {
    return JSON.parse(chunks.join(''));
  } catch {
    throw new Error('Discovery endpoint returned invalid JSON');
  }
}

/**
 * Strictly validate that a Location target is an allowlisted JioSaavn CDN URL
 * without userinfo, explicit port, fragment, backslash, or control characters.
 */
export function validateAllowedCdnUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed || /[\u0000-\u001f\u007f\\#]/.test(trimmed)) return null;
  const authMatch = trimmed.match(/^https:\/\/([^/?#]+)(?:[/?]|$)/);
  if (!authMatch || authMatch[1] !== 'aac.saavncdn.com') return null;
  const parsed = URL.parse(trimmed);
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    parsed.hostname !== 'aac.saavncdn.com' ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.hash
  ) {
    return null;
  }
  return parsed.href;
}

function isStrongEtag(etag) {
  if (typeof etag !== 'string') return false;
  return STRONG_ETAG_RE.test(etag.trim());
}

async function readFirstByteAndCancel(res, signal = null) {
  if (!res.body || typeof res.body.getReader !== 'function') {
    throw new Error('Audio 200 response missing readable stream body');
  }
  const reader = res.body.getReader();
  const onAbort = () => {
    reader.cancel(signal?.reason || 'Aborted').catch(() => {});
  };
  signal?.addEventListener?.('abort', onAbort, { once: true });
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel(signal.reason || 'Aborted').catch(() => {});
        throw signal.reason || new Error('Audio initial open stream aborted');
      }
      const { done, value } = await reader.read();
      if (done) {
        throw new Error('Audio 200 response stream ended with 0 bytes');
      }
      if (value && value.byteLength > 0) {
        await reader.cancel('Initial audio open verified').catch(() => {});
        return value.byteLength;
      }
    }
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // ignore if already closed/canceled
    }
  }
}

async function readBoundedBodyBytes(res, maxBytes, signal = null, onChunk = null) {
  const contentLengthHeader = res.headers?.get?.('content-length');
  if (contentLengthHeader !== null && contentLengthHeader !== undefined && contentLengthHeader !== '') {
    const declared = Number(contentLengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      res.body?.cancel?.().catch(() => {});
      throw new Error(`Response Content-Length (${declared}) exceeded bounded cap (${maxBytes})`);
    }
  }
  if (!res.body || typeof res.body.getReader !== 'function') {
    return 0;
  }
  const reader = res.body.getReader();
  const onAbort = () => {
    reader.cancel(signal?.reason || 'Aborted').catch(() => {});
  };
  signal?.addEventListener?.('abort', onAbort, { once: true });
  let total = 0;
  try {
    while (true) {
      if (signal?.aborted) {
        onAbort();
        throw signal.reason || new Error('Bounded stream read aborted');
      }
      const { done, value } = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          reader.cancel('Bounded byte cap exceeded').catch(() => {});
          throw new Error(`Response stream exceeded bounded byte cap (${total} > ${maxBytes})`);
        }
        onChunk?.(value);
      }
    }
    return total;
  } finally {
    signal?.removeEventListener?.('abort', onAbort);
    try {
      reader.releaseLock();
    } catch {
      // ignore if already closed/canceled
    }
  }
}

function parseContentRange(headerValue) {
  const match = String(headerValue || '')
    .trim()
    .match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/i);
  if (!match) return null;
  const start = Number(match[1]);
  const end = Number(match[2]);
  const total = match[3] === '*' ? null : Number(match[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start) return null;
  if (total !== null && (!Number.isSafeInteger(total) || end >= total)) return null;
  return { start, end, total };
}

function discoveryEvidence(sections) {
  return sections.flatMap(([entityType, items, section = entityType]) =>
    items.map((item) => ({
      key: `${entityType}:${item.id}`,
      section,
      languages: typeof item.language === 'string'
        ? item.language.toLowerCase().split(',').map((lang) => lang.trim()).filter(Boolean)
        : [],
    })),
  );
}

function assertDiscoveryAttribution(label, rounds, multilingual) {
  const stableWitness = (lang, opposite) => {
    const oppositeIds = new Set(rounds.flatMap((round) => round[opposite].map((item) => item.key)));
    const samples = rounds.map((round) => round[lang]);
    const isTagged = ({ languages }) => languages.length > 0 && languages.every((value) => value === lang);
    if (!samples.every((items) => items.every((item) => item.languages.length === 0 || isTagged(item)))) {
      return null;
    }
    return samples[0].find((item) =>
      isTagged(item) && !oppositeIds.has(item.key) &&
      samples.slice(1).every((items) =>
        items.some((other) => item.key === other.key && item.section === other.section && isTagged(other)),
      ),
    );
  };
  const hindi = stableWitness('hindi', 'tamil');
  const tamil = stableWitness('tamil', 'hindi');
  assert.ok(
    hindi && tamil,
    `${label} hindi vs tamil failed language attribution check across three clean runs`,
  );

  const hindiSet = new Set(rounds.flatMap((round) => round.hindi.map((item) => item.key)));
  const tamilOnlySet = new Set(rounds.flatMap((round) => round.tamil.map((item) => item.key)));
  const anonymousSamples = rounds.map((round) => round.anonymous);
  const isAnonValid = ({ languages }) => languages.length === 0 || !languages.every((l) => l === 'tamil');
  const anonymousWitness = anonymousSamples[0]?.find((item) =>
    isAnonValid(item) &&
    anonymousSamples.slice(1).every((items) =>
      items.some((other) => item.key === other.key && item.section === other.section && isAnonValid(other)),
    ),
  );
  assert.ok(
    anonymousWitness,
    `${label} anonymous no-cookie control failed stability check across three clean runs`,
  );
  const anonymousHindiOverlap = anonymousSamples[0].filter((item) => hindiSet.has(item.key)).length;
  const anonymousContaminatedByTamilOnly = anonymousSamples.some((items) =>
    items.some((item) => tamilOnlySet.has(item.key) && !hindiSet.has(item.key) && item.languages.includes('tamil')),
  );
  assert.equal(
    anonymousContaminatedByTamilOnly,
    false,
    `${label} anonymous no-cookie control leaked Tamil-only items`,
  );

  const tamilItems = multilingual.filter((item) => item.languages.includes('tamil'));
  const multiHindi = multilingual.find((item) =>
    item.languages.includes('hindi') && tamilItems.some((other) => item.key !== other.key),
  );
  assert.ok(
    multiHindi,
    `${label} languages=hindi,tamil failed multilingual language attribution check (expected distinct Hindi and Tamil items)`,
  );
  const multiTamil = tamilItems.find((item) => item.key !== multiHindi.key);
  return {
    anonymous: {
      witness: { key: anonymousWitness.key, section: anonymousWitness.section },
      itemCounts: anonymousSamples.map((items) => items.length),
      hindiOverlapCount: anonymousHindiOverlap,
    },
    hindi: { key: hindi.key, section: hindi.section },
    tamil: { key: tamil.key, section: tamil.section },
    multilingual: {
      hindi: { key: multiHindi.key, section: multiHindi.section },
      tamil: { key: multiTamil.key, section: multiTamil.section },
    },
    anonymousItemCounts: rounds.map((round) => round.anonymous.length),
  };
}

/** Verify live Cloudflare Pages + Worker deployment contract. */
export async function verifyCloudflareLive({
  pagesOrigin = 'https://m14u.pages.dev',
  workerOrigin = 'https://m14u-api.sanpro.workers.dev',
  expectedManifestVersion,
  expectedPagesBundlePath,
  expectedWorkerCommit,
  requireJioSaavnFallback = false,
  fetchImpl = fetch,
  retryOptions,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
} = {}) {
  const budget = createDeadlineBudget({ totalTimeoutMs, requestTimeoutMs });
  const cfRetry = { ...retryOptions, budget };
  const bust = Date.now();
  const bundlePath = await retry(async () => {
    const nonce = Date.now();
    const res = await fetchWithBudget(fetchImpl, `${pagesOrigin}/?_ci=${nonce}`, {}, budget);
    if (!res.ok) throw new Error(`Pages root returned HTTP ${res.status}`);
    const html = await res.text();
    const path = html.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
    assert.ok(path, 'Pages HTML missing main /assets/*.js script tag');
    if (expectedPagesBundlePath) assert.equal(path, expectedPagesBundlePath, 'Pages bundle revision mismatch');

    const bundleUrl = `${pagesOrigin}${path}${expectedPagesBundlePath ? `?_ci=${nonce}` : ''}`;
    const bundleRes = await fetchWithBudget(fetchImpl, bundleUrl, {}, budget);
    if (!bundleRes.ok) throw new Error(`Pages bundle ${bundleUrl} returned HTTP ${bundleRes.status}`);
    const bundleText = await bundleRes.text();
    assert.ok(bundleText.includes(workerOrigin), `Pages bundle does not target ${workerOrigin}`);
    for (const retired of RETIRED_WORKER_ROUTES) {
      assert.ok(!bundleText.includes(retired), `Pages bundle still references retired Worker route "${retired}"`);
    }
    return path;
  }, expectedPagesBundlePath ? { ...cfRetry, attempts: 12, delayMs: 3000 } : cfRetry);

  const pagesManifest = await retry(
    () => fetchJson(fetchImpl, `${pagesOrigin}/resolvers/v2/manifest.json?_ci=${bust}`, {}, budget),
    cfRetry,
  );
  const workerManifest = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/resolvers/v2/manifest.json?_ci=${bust}`, {}, budget),
    cfRetry,
  );
  if (expectedManifestVersion !== undefined) {
    assert.equal(pagesManifest.version, expectedManifestVersion, 'Pages resolver manifest version mismatch');
    assert.equal(workerManifest.version, expectedManifestVersion, 'Worker resolver manifest version mismatch');
  }

  if (requireJioSaavnFallback) {
    const base = `${workerOrigin}/api/jiosaavn`;
    const version = await retry(async () => {
      const payload = await fetchJson(fetchImpl, `${base}/version?_ci=${Date.now()}`, {}, budget);
      assert.equal(payload?.data?.mode, 'redirect', 'Worker JioSaavn fallback must redirect audio');
      if (expectedWorkerCommit) assert.equal(payload?.data?.commit, expectedWorkerCommit, 'Worker revision mismatch');
      return payload;
    }, expectedWorkerCommit ? { ...cfRetry, attempts: 8, delayMs: 3000 } : cfRetry);
    assert.equal(version?.data?.contractVersion, 1, 'Worker JioSaavn fallback contract mismatch');
    for (const capability of ['search', 'trending', 'browse', 'lyrics', 'catalog-search', 'audio', 'suggestions']) {
      assert.ok(version.data.capabilities.includes(capability), `Worker JioSaavn missing ${capability}`);
    }
    const search = await retry(
      () => fetchJson(fetchImpl, `${base}/search/songs?query=believer&limit=3&format=normalized`, {}, budget),
      cfRetry,
    );
    assert.equal(search?.success, true);
    assert.ok(search.data.results.length > 0, 'Worker JioSaavn fallback search returned no tracks');
    const lyrics = await retry(() => fetchJson(fetchImpl, `${base}/songs/aRZbUYD7/lyrics`, {}, budget), cfRetry);
    assert.ok(lyrics?.success && lyrics.data.id === 'aRZbUYD7' && lyrics.data.lyrics?.trim(),
      'Worker JioSaavn fallback lyrics returned no text');
    await retry(async () => {
      const response = await fetchWithBudget(fetchImpl, `${base}/audio/aRZbUYD7`, {
        method: 'HEAD',
        redirect: 'manual',
      }, budget);
      assert.equal(response.status, 302, 'Worker JioSaavn audio must redirect');
      assert.ok(validateAllowedCdnUrl(response.headers.get('location')),
        'Worker JioSaavn audio must target the approved CDN');
    }, cfRetry);
  }

  const openSearch = await retry(() => fetchJson(fetchImpl, `${workerOrigin}/api/search?q=lofi`, {}, budget), cfRetry);
  assert.ok(Array.isArray(openSearch) && openSearch.length > 0, 'Worker Open Audio search returned no tracks');

  const discovery = await retry(() => fetchJson(fetchImpl, `${workerOrigin}/api/search-discovery`, {}, budget), cfRetry);
  assert.equal(discovery.openCatalog, true, 'Worker search-discovery openCatalog should be true');
  assert.ok(Array.isArray(discovery.tracks) && discovery.tracks.length > 0, 'Worker search-discovery returned no tracks');

  const openRecs = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/open-recommendations?id=audius:ng9rl`, {}, budget),
    cfRetry,
  );
  assert.ok(Array.isArray(openRecs), 'Worker open-recommendations must return a track array');
  assert.ok(
    openRecs.every((track) => typeof track?.id === 'string' && track.id.length > 0),
    'Worker open-recommendations returned a track without an ID',
  );

  const openStream = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/stream?id=audius:ng9rl`, {}, budget),
    cfRetry,
  );
  assert.ok(Array.isArray(openStream?.adaptiveFormats) && openStream.adaptiveFormats.length > 0, 'Worker stream missing formats');

  const ytSearch = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/search?q=Believer+Imagine+Dragons&catalog=youtube&f=song`, {}, budget),
    cfRetry,
  );
  assert.ok(Array.isArray(ytSearch) && ytSearch.length > 0, 'Worker YouTube search returned no tracks');

  const upNext = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/up-next?id=${encodeURIComponent(ytSearch[0].id)}`, {}, budget),
    cfRetry,
  );
  assert.ok(Array.isArray(upNext) && upNext.length > 0, 'Worker up-next returned no tracks');

  const retiredRes = await fetchWithBudget(
    fetchImpl,
    `${workerOrigin}/api/saavn-recommendations?id=seed&title=Song&artist=Artist`,
    {},
    budget,
  );
  assert.equal(retiredRes.status, 404, 'Retired /api/saavn-recommendations should return 404');

  return {
    bundlePath,
    manifestVersion: pagesManifest.version,
    openRecsCount: openRecs.length,
    upNextCount: upNext.length,
  };
}

/**
 * Probe a currently healthy JioSaavn origin's /api/version endpoint to identify
 * whether it serves legacy, unified-baseline, or discovery capabilities.
 * Retries only on cold-start transport/timeout failures or HTTP 502/503 when
 * maxAttempts > 1; never retries 429, 403, or other non-transient statuses.
 * Returns null if the probe itself cannot determine a valid profile.
 */
export async function probeOriginProfile({
  origin,
  mode,
  requestHeaders = null,
  fetchImpl = fetch,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  totalTimeoutMs = 20_000,
  maxAttempts = 1,
  retryDelayMs = 3_000,
  log = null,
} = {}) {
  const base = String(origin || '').replace(/\/+$/, '');
  const expectedOrigin = new URL(base).origin;
  const targetUrl = `${base}/api/version`;
  if (new URL(targetUrl).origin !== expectedOrigin) {
    throw new Error('Probe target origin mismatch');
  }
  const headers = requestHeaders ? { ...requestHeaders } : undefined;
  const attempts = Math.max(1, Math.trunc(maxAttempts));
  const budget = createDeadlineBudget({ totalTimeoutMs, requestTimeoutMs });
  const emitLog = (msg) => {
    if (typeof log === 'function') log(redactSecrets(msg));
  };

  for (let attempt = 1; attempt <= attempts; attempt++) {
    let shouldRetry = false;
    let failureReason = '';
    try {
      const res = await fetchWithBudget(fetchImpl, targetUrl, { headers, redirect: 'manual' }, budget);
      if (res.status === 404) {
        await res.body?.cancel?.();
        return 'legacy';
      }
      if (!res.ok) {
        await res.body?.cancel?.();
        failureReason = `HTTP ${res.status}`;
        shouldRetry = res.status === 502 || res.status === 503;
      } else {
        const payload = await res.json();
        const data = payload?.data;
        if (payload?.success !== true || data?.contractVersion !== 1 || !Array.isArray(data?.capabilities)) {
          emitLog(`[probe] ${mode} ${targetUrl} attempt ${attempt}/${attempts} returned malformed version payload`);
          return null;
        }
        const expectedMode = mode === 'vercel' ? 'redirect' : 'relay';
        if (data.mode !== expectedMode) {
          emitLog(`[probe] ${mode} ${targetUrl} attempt ${attempt}/${attempts} returned unexpected mode "${data.mode}" (expected "${expectedMode}")`);
          return null;
        }
        const caps = new Set(data.capabilities);
        if (caps.has('trending') && caps.has('browse') && caps.has('suggestions')) {
          return 'discovery';
        }
        return 'unified-baseline';
      }
    } catch (err) {
      failureReason = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      shouldRetry =
        err instanceof TypeError ||
        (err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError'));
    }

    const remainingMs = budget.remainingMs();
    if (!shouldRetry || attempt >= attempts || remainingMs <= 0) {
      emitLog(`[probe] ${mode} ${targetUrl} attempt ${attempt}/${attempts} failed (${failureReason}); giving up`);
      return null;
    }
    const waitMs = Math.min(retryDelayMs, remainingMs);
    emitLog(`[probe] ${mode} ${targetUrl} attempt ${attempt}/${attempts} failed (${failureReason}); retrying in ${waitMs}ms`);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }
  return null;
}

async function verifyVersionContract({
  base,
  mode,
  profile,
  expectedCommit,
  allowUnknownCommit = false,
  originFetch,
  retryOptions,
  waitForCommit = false,
}) {
  const versionPayload = await retry(async () => {
    const query = waitForCommit ? `?_ci=${Date.now()}` : '';
    const payload = await fetchJson(originFetch, `${base}/api/version${query}`, {});
    if (waitForCommit && expectedCommit && payload?.data?.commit !== expectedCommit) {
      throw new Error(`/api/version commit mismatch (expected ${expectedCommit}, got ${payload?.data?.commit})`);
    }
    return payload;
  }, waitForCommit ? { ...retryOptions, attempts: 12, delayMs: 4000 } : retryOptions);
  assert.equal(versionPayload?.success, true, '/api/version success !== true');
  const data = versionPayload?.data;
  assert.equal(data?.contractVersion, 1, '/api/version contractVersion must be 1');
  const expectedMode = mode === 'vercel' ? 'redirect' : 'relay';
  assert.equal(data?.mode, expectedMode, `/api/version mode must be "${expectedMode}"`);
  assert.ok(
    typeof data?.commit === 'string' && data.commit.trim().length > 0 && data.commit !== 'dev',
    `/api/version commit missing or dev (got "${data?.commit}")`,
  );
  if (!allowUnknownCommit) {
    assert.ok(expectedCommit, 'expectedCommit is required when verifying unified-baseline or discovery profile');
  }
  if (expectedCommit) {
    assert.equal(data?.commit, expectedCommit, `/api/version commit mismatch (expected ${expectedCommit}, got ${data?.commit})`);
  }
  assert.ok(Array.isArray(data?.capabilities), '/api/version capabilities must be an array');
  const audioOnly = mode === 'render' && !data.capabilities.includes('search');
  const required = audioOnly ? ['audio', 'version'] : REQUIRED_CAPABILITIES[mode]?.[profile] ?? [];
  if (audioOnly) {
    assert.ok(data.capabilities.every(cap => required.includes(cap)), 'Unexpected capability on Render audio-only origin');
  }
  for (const cap of required) {
    assert.ok(data.capabilities.includes(cap), `/api/version missing required capability "${cap}" for ${mode}/${profile}`);
  }
  return data;
}

function assertTrendingEnvelope(res, label, expectedLanguages = null) {
  assert.equal(res?.success, true, `${label} success !== true`);
  assert.equal(res?.meta?.entitiesDecoded, true, `${label} missing entitiesDecoded`);
  assert.ok(Array.isArray(res?.data?.languages), `${label} data.languages must be array`);
  if (expectedLanguages !== null) {
    if (expectedLanguages.length === 0) {
      assert.equal(res.data.languages.length, 0, `${label} data.languages must be empty when no language requested`);
    } else {
      for (const lang of expectedLanguages) {
        assert.ok(res.data.languages.includes(lang), `${label} languages missing "${lang}"`);
      }
    }
  }
  assert.ok(Array.isArray(res?.data?.songs), `${label} songs must be array`);
  assert.ok(Array.isArray(res?.data?.playlists), `${label} playlists must be array`);
  assert.ok(Array.isArray(res?.data?.albums), `${label} albums must be array`);
  const sections = ['songs', 'playlists', 'albums'].map((kind) => [kind.slice(0, -1), res.data[kind], kind]);
  for (const item of sections.flatMap(([, items]) => items)) {
    assert.ok(typeof item?.id === 'string' && SAFE_ID_RE.test(item.id), `${label} item missing valid id`);
    assert.ok(typeof item?.name === 'string' && item.name.trim(), `${label} item missing name`);
  }
  const evidence = discoveryEvidence(sections);
  assert.ok(evidence.length > 0, `${label} returned zero items`);
  return evidence;
}

function assertBrowseEnvelope(browse, label, expectedLanguages = null) {
  assert.equal(browse?.success, true, `${label} success !== true`);
  assert.equal(browse?.meta?.entitiesDecoded, true, `${label} missing entitiesDecoded`);
  assert.ok(Array.isArray(browse?.data?.languages), `${label} data.languages must be array`);
  if (expectedLanguages !== null) {
    if (expectedLanguages.length === 0) {
      assert.equal(
        browse.data.languages.length,
        0,
        `${label} data.languages must be empty when no language requested`,
      );
    } else {
      for (const lang of expectedLanguages) {
        assert.ok(browse.data.languages.includes(lang), `${label} languages missing "${lang}"`);
      }
    }
  }
  assert.ok(Array.isArray(browse?.data?.charts) && browse.data.charts.length > 0, `${label} charts must be non-empty`);
  assert.ok(Array.isArray(browse?.data?.moods) && browse.data.moods.length > 0, `${label} moods must be non-empty`);
  assert.ok(Array.isArray(browse?.data?.genres) && browse.data.genres.length > 0, `${label} genres must be non-empty`);
  assert.ok(
    Array.isArray(browse?.data?.featuredPlaylists) && browse.data.featuredPlaylists.length > 0,
    `${label} featuredPlaylists must be non-empty`,
  );
  for (const item of [...browse.data.charts, ...browse.data.featuredPlaylists]) {
    assert.ok(typeof item?.id === 'string' && SAFE_ID_RE.test(item.id), `${label} playlist item missing valid id`);
    assert.ok(typeof item?.name === 'string' && item.name.length > 0, `${label} playlist item missing name`);
  }
  for (const mod of [...browse.data.moods, ...browse.data.genres]) {
    assert.ok(typeof mod?.id === 'string' && SAFE_ID_RE.test(mod.id), `${label} browse module missing valid id`);
    assert.ok(typeof mod?.name === 'string' && mod.name.length > 0, `${label} browse module missing name`);
    assert.ok(Array.isArray(mod?.items), `${label} browse module items must be array`);
    for (const item of mod.items) {
      assert.ok(typeof item?.id === 'string' && SAFE_ID_RE.test(item.id), `${label} browse module item missing valid id`);
      assert.ok(typeof item?.name === 'string' && item.name.length > 0, `${label} browse module item missing name`);
    }
  }
  assert.ok(
    browse.data.moods.some((mod) => mod.items.length > 0),
    `${label} moods must include non-empty items`,
  );
  assert.ok(
    browse.data.genres.some((mod) => mod.items.length > 0),
    `${label} genres must include non-empty items`,
  );
  return discoveryEvidence([
    ['playlist', browse.data.charts, 'charts'],
    ['playlist', browse.data.featuredPlaylists, 'featuredPlaylists'],
    ...browse.data.moods.map((mod) => ['playlist', mod.items, `moods:${mod.id}`]),
    ...browse.data.genres.map((mod) => ['playlist', mod.items, `genres:${mod.id}`]),
  ]);
}

async function verifyPlaylistClickThrough({ base, lang, kind, playlist, playlistFetch, retryOptions }) {
  const detail = await retry(
    () =>
      fetchJson(
        playlistFetch,
        `${base}/api/playlists?id=${encodeURIComponent(playlist.id)}&limit=5&format=normalized`,
        {},
      ),
    retryOptions,
  );
  assert.equal(detail?.success, true, `/api/playlists (${lang} ${kind}) click-through success !== true`);
  assert.equal(
    detail?.meta?.entitiesDecoded,
    true,
    `/api/playlists (${lang} ${kind}) click-through missing entitiesDecoded`,
  );
  assert.equal(detail?.data?.id, playlist.id, `/api/playlists (${lang} ${kind}) click-through id mismatch`);
  assert.ok(
    Array.isArray(detail?.data?.songs) && detail.data.songs.length > 0,
    `/api/playlists (${lang} ${kind}) click-through returned no songs`,
  );
  const validSongIds = detail.data.songs
    .map((s) => s?.id)
    .filter((id) => typeof id === 'string' && SAFE_ID_RE.test(id));
  assert.ok(
    validSongIds.length > 0,
    `/api/playlists (${lang} ${kind}) click-through returned no valid playable song IDs`,
  );
  return validSongIds;
}

async function verifyDiscoveryEndpoints({
  base,
  mode,
  capabilities,
  renderOrigin,
  songId,
  runId,
  originFetch,
  fetchImpl,
  budget,
  retryOptions,
}) {
  const controls = [
    { name: 'anonymous', query: '', languages: [] },
    { name: 'hindi', query: 'language=hindi', languages: ['hindi'] },
    { name: 'tamil', query: 'language=tamil', languages: ['tamil'] },
  ];
  const requestSample = async (path, query, round) => {
    const url = new URL(`${base}${path}?${query}`);
    url.searchParams.set('verify', `${runId}-${round}`);
    return retry(
      () => fetchJson(originFetch, url.href, { cache: 'no-store', credentials: 'omit' }, budget, DISCOVERY_MAX_JSON_BYTES),
      retryOptions,
    );
  };
  const sampleEndpoint = async (path, label, assertEnvelope) => {
    const rounds = [];
    let first;
    for (let round = 1; round <= DISCOVERY_LANGUAGE_CONTROL_RUNS; round++) {
      const payloads = await Promise.all(controls.map(({ query }) => requestSample(path, query, round)));
      const evidence = controls.map(({ name, query, languages }, index) => {
        const sampleLabel = query ? `${path}?${query}` : `${path} (no-cookie)`;
        return [name, assertEnvelope(payloads[index], sampleLabel, languages)];
      });
      rounds.push(Object.fromEntries(evidence));
      first ??= payloads;
    }
    const multi = await requestSample(path, 'languages=hindi,tamil', 'multilingual');
    const multiEvidence = assertEnvelope(multi, `${path}?languages=hindi,tamil`, ['hindi', 'tamil']);
    return {
      samples: [...first, multi],
      evidence: assertDiscoveryAttribution(label, rounds, multiEvidence),
    };
  };

  const trending = await sampleEndpoint('/api/trending', 'Trending', assertTrendingEnvelope);
  const browse = await sampleEndpoint('/api/browse', 'Browse', assertBrowseEnvelope);
  const [noCookieTrending, hindiTrending, tamilTrending, multiTrending] = trending.samples;
  const [browseNoCookie, browseHindi, browseTamil, browseMulti] = browse.samples;

  const supportsSelfPlaylists =
    mode === 'render' || (Array.isArray(capabilities) && capabilities.includes('playlists'));
  let playlistBase = base;
  let playlistFetch = originFetch;
  let playlistDetailDependency = 'self';
  if (!supportsSelfPlaylists) {
    playlistBase = String(renderOrigin || '').replace(/\/+$/, '');
    assert.ok(playlistBase, 'renderOrigin is required for Vercel playlist click-through verification');
    const expectedPlaylistOrigin = new URL(playlistBase).origin;
    playlistFetch = (url, init = {}) => {
      const targetOrigin = new URL(url).origin;
      if (targetOrigin !== expectedPlaylistOrigin) {
        throw new Error(
          `Refusing to send playlist request to mismatched origin ${targetOrigin} (expected ${expectedPlaylistOrigin})`,
        );
      }
      // Never send originHeaders (such as Vercel protection bypass) to Render.
      return fetchWithBudget(fetchImpl, url, { ...init, redirect: 'manual' }, budget);
    };
    playlistDetailDependency = 'render';
  }

  const rawCategoryTrackPools = {
    featuredPlaylist: [],
    chart: [],
    mood: [],
    genre: [],
  };

  for (const [lang, browse] of [
    ['hindi', browseHindi],
    ['tamil', browseTamil],
  ]) {
    const categoryEntries = [
      { kind: 'featuredPlaylist', pool: browse.data.featuredPlaylists },
      { kind: 'chart', pool: browse.data.charts },
      {
        kind: 'mood',
        pool: browse.data.moods.flatMap((mod) => (Array.isArray(mod?.items) ? mod.items : [])),
      },
      {
        kind: 'genre',
        pool: browse.data.genres.flatMap((mod) => (Array.isArray(mod?.items) ? mod.items : [])),
      },
    ];
    const langCache = new Map();
    for (const { kind, pool } of categoryEntries) {
      const playlist = pool.find((p) => typeof p?.id === 'string' && SAFE_ID_RE.test(p.id)) || null;
      assert.ok(
        playlist,
        `/api/browse?language=${lang} missing ${kind} playlist with valid ID for click-through verification`,
      );
      let trackIds = langCache.get(playlist.id);
      if (!trackIds) {
        trackIds = await verifyPlaylistClickThrough({
          base: playlistBase,
          lang,
          kind,
          playlist,
          playlistFetch,
          retryOptions,
        });
        langCache.set(playlist.id, trackIds);
      }
      assert.ok(
        trackIds.length > 0,
        `/api/playlists (${lang} ${kind}) click-through returned no valid playable song IDs`,
      );
      rawCategoryTrackPools[kind].push(...trackIds);
    }
  }
  const playlistDetailVerified = true;

  const verifySuggestions = mode === 'vercel' || (Array.isArray(capabilities) && capabilities.includes('suggestions'));
  let suggestions = null;
  const suggestionTrackIds = [];
  if (verifySuggestions) {
    suggestions = await retry(
      () => fetchJson(originFetch, `${base}/api/songs/${encodeURIComponent(songId)}/suggestions?limit=5&format=normalized`, {}),
      retryOptions,
    );
    assert.equal(suggestions?.success, true, '/api/songs/:id/suggestions success !== true');
    assert.equal(suggestions?.meta?.entitiesDecoded, true, '/api/songs/:id/suggestions missing entitiesDecoded');
    assert.ok(Array.isArray(suggestions?.data) && suggestions.data.length > 0 && suggestions.data.length <= 5,
      '/api/songs/:id/suggestions must return 1-5 songs');
    const seen = new Set();
    for (const entry of suggestions.data) {
      assert.match(String(entry?.id || ''), SAFE_ID_RE, 'Suggestion item has invalid song ID');
      assert.notEqual(entry.id, songId, 'Suggestion response failed seed exclusion');
      assert.ok(!seen.has(entry.id), `Duplicate suggestion ID "${entry.id}"`);
      seen.add(entry.id);
      suggestionTrackIds.push(entry.id);
    }
  } else {
    const disabledRes = await retry(
      () => originFetch(`${base}/api/songs/${encodeURIComponent(songId)}/suggestions?limit=5&format=normalized`, {}),
      retryOptions,
    );
    await disabledRes.body?.cancel?.();
    assert.equal(disabledRes.status, 404, 'Render /api/songs/:id/suggestions must return 404 when unadvertised');
  }

  const dedupeIds = (ids) => [...new Set(ids.filter((id) => typeof id === 'string' && SAFE_ID_RE.test(id)))];
  const categoryTrackPools = {
    trending: dedupeIds([
      ...hindiTrending.data.songs.map((s) => s?.id),
      ...tamilTrending.data.songs.map((s) => s?.id),
      ...multiTrending.data.songs.map((s) => s?.id),
      ...noCookieTrending.data.songs.map((s) => s?.id),
    ]),
    featuredPlaylist: dedupeIds(rawCategoryTrackPools.featuredPlaylist),
    chart: dedupeIds(rawCategoryTrackPools.chart),
    mood: dedupeIds(rawCategoryTrackPools.mood),
    genre: dedupeIds(rawCategoryTrackPools.genre),
    ...(verifySuggestions ? { suggestions: dedupeIds(suggestionTrackIds) } : {}),
  };

  for (const [cat, pool] of Object.entries(categoryTrackPools)) {
    assert.ok(pool.length > 0, `Discovery category "${cat}" returned no playable song IDs for audio verification`);
  }

  const discoveryTrackIds = dedupeIds(Object.values(categoryTrackPools).flat());
  assert.ok(discoveryTrackIds.length >= 2, 'Discovery endpoints must provide at least two distinct playable song IDs');

  const countBrowseTotal = (data) =>
    data.charts.length + data.moods.length + data.genres.length + data.featuredPlaylists.length;

  const countTrendingTotal = (data) => data.songs.length + data.playlists.length + data.albums.length;
  return {
    cleanLanguageControlRuns: DISCOVERY_LANGUAGE_CONTROL_RUNS,
    languageEvidence: { trending: trending.evidence, browse: browse.evidence },
    trendingNoCookieCount: countTrendingTotal(noCookieTrending.data),
    trendingHindiCount: countTrendingTotal(hindiTrending.data),
    trendingTamilCount: countTrendingTotal(tamilTrending.data),
    trendingMultilingualCount: countTrendingTotal(multiTrending.data),
    browseNoCookieTotal: countBrowseTotal(browseNoCookie.data),
    browseTotal: countBrowseTotal(browseHindi.data),
    browseMultiTotal: countBrowseTotal(browseMulti.data),
    playlistDetailVerified,
    playlistDetailDependency,
    suggestionsCount: suggestions ? suggestions.data.length : 0,
    categoryTrackPools,
    discoveryTrackIds,
  };
}

function assertAudioCorsPreflight(preflight, { label, expectedOrigin, requireAllowHeaders = true }) {
  assert.equal(preflight.status, 204, `${label} OPTIONS preflight should return 204`);
  const allowOrigin = (preflight.headers.get('access-control-allow-origin') || '').trim();
  assert.ok(
    allowOrigin === '*' || allowOrigin === expectedOrigin,
    `${label} CORS Access-Control-Allow-Origin missing or mismatched (got "${allowOrigin}")`,
  );
  const allowMethods = (preflight.headers.get('access-control-allow-methods') || '')
    .split(',')
    .map((token) => token.trim().toUpperCase())
    .filter(Boolean);
  assert.ok(
    allowMethods.includes('GET') || allowMethods.includes('*'),
    `${label} CORS Access-Control-Allow-Methods must include GET (got "${preflight.headers.get('access-control-allow-methods') || ''}")`,
  );
  if (requireAllowHeaders) {
    const allowHeaders = (preflight.headers.get('access-control-allow-headers') || '')
      .split(',')
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean);
    assert.ok(
      allowHeaders.includes('*') || (allowHeaders.includes('range') && allowHeaders.includes('if-range')),
      `${label} CORS Access-Control-Allow-Headers must allow Range and If-Range (got "${preflight.headers.get('access-control-allow-headers') || ''}")`,
    );
  }
}

/**
 * Verify a live or staged JioSaavn origin under an explicit contract profile.
 * Profiles: 'legacy' | 'unified-baseline' | 'discovery'
 */
export async function verifyJioSaavnLive({
  origin,
  mode,
  profile = 'legacy',
  renderOrigin = 'https://m14u-jiosaavn.onrender.com',
  expectedCommit = null,
  allowUnknownCommit = false,
  runId = String(Date.now()),
  requestHeaders = null,
  strictCdn = false,
  requireVercelCatalog = false,
  waitForCommit = false,
  requireRenderAudioOnly = false,
  fetchImpl = fetch,
  retryOptions,
  requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
  totalTimeoutMs = DEFAULT_TOTAL_TIMEOUT_MS,
  log = console.log,
} = {}) {
  if (!JIOSAAVN_VERIFY_PROFILES.includes(profile)) {
    throw new Error(`Unsupported verify profile "${profile}"`);
  }
  if (mode !== 'vercel' && mode !== 'render') {
    throw new Error(`Unsupported JioSaavn verify mode "${mode}"`);
  }
  const base = String(origin || '').replace(/\/+$/, '');
  const expectedOrigin = new URL(base).origin;
  const originHeaders = requestHeaders ? { ...requestHeaders } : undefined;
  const budget = createDeadlineBudget({ totalTimeoutMs, requestTimeoutMs });
  const budgetedRetry = { ...retryOptions, budget };

  // Never follow redirects or leak originHeaders (such as bypass secret) off-origin.
  const originFetch = (url, init = {}) => {
    const targetOrigin = new URL(url).origin;
    if (targetOrigin !== expectedOrigin) {
      throw new Error(`Refusing to send origin request to mismatched origin ${targetOrigin} (expected ${expectedOrigin})`);
    }
    const mergedHeaders = originHeaders ? { ...originHeaders, ...init.headers } : init.headers;
    if (mergedHeaders && init.credentials === 'omit') {
      for (const name of Object.keys(mergedHeaders)) {
        if (/^(cookie2?|authorization)$/i.test(name)) delete mergedHeaders[name];
      }
    }
    return fetchWithBudget(
      fetchImpl,
      url,
      {
        ...init,
        headers: mergedHeaders,
        redirect: 'manual',
      },
      budget,
    );
  };

  let version = null;
  if (profile !== 'legacy') {
    version = await verifyVersionContract({
      base,
      mode,
      profile,
      expectedCommit,
      allowUnknownCommit,
      waitForCommit,
      originFetch,
      retryOptions: budgetedRetry,
    });
  }

  if (mode === 'render') {
    const health = await retry(
      () => fetchJson(originFetch, `${base}/healthz`, {}),
      budgetedRetry,
    );
    assert.equal(health.ok, true, 'Render /healthz did not return ok: true');
  }

  const collectTrackIds = (payload) => {
    assert.equal(payload?.success, true, 'JioSaavn search success !== true');
    const results = Array.isArray(payload?.data?.results) ? payload.data.results : [];
    return results
      .map((r) => r?.id)
      .filter((id) => typeof id === 'string' && SAFE_ID_RE.test(id));
  };

  const renderAudioOnly = mode === 'render' && version && !version.capabilities.includes('search');
  if (requireRenderAudioOnly) {
    assert.ok(renderAudioOnly, 'Render release must advertise only audio and version');
  }
  if (requireVercelCatalog) {
    const expected = ['catalog-search', 'albums', 'playlists', 'artists', 'feeds', 'channels', 'radio', 'lyrics', 'podcasts'];
    for (const capability of expected) {
      assert.ok(version?.capabilities.includes(capability), `Vercel catalog missing ${capability}`);
    }
    const albumSearch = await retry(
      () => fetchJson(originFetch, `${base}/api/search/albums?query=arijit&limit=2&format=normalized`, {}),
      budgetedRetry,
    );
    assert.ok(albumSearch?.success && albumSearch.data.results.length > 0, 'Vercel album search returned no results');
    const podcast = await retry(
      () => fetchJson(originFetch, `${base}/api/podcasts/show?token=PjReFP-Sguk_&season=1&limit=2`, {}),
      budgetedRetry,
    );
    assert.ok(podcast?.success && podcast.data.episodes.length > 0, 'Vercel podcast lookup returned no episodes');
  }
  let trackIds = ['A6Sj39O_', 'aRZbUYD7'];
  if (renderAudioOnly) {
    for (const path of ['/api/search/songs?query=hello', '/api/songs/A6Sj39O_', '/api/browse']) {
      const response = await originFetch(`${base}${path}`);
      await response.body?.cancel?.();
      assert.equal(response.status, 404, `Render audio-only origin exposed metadata route ${path}`);
    }
  } else {
    const searchPayload = await retry(
      () => fetchJson(originFetch, `${base}/api/search/songs?query=hello&limit=5&verify=${encodeURIComponent(runId)}`, {}),
      budgetedRetry,
    );
    trackIds = [...new Set(collectTrackIds(searchPayload))];
    if (trackIds.length < 2) {
      const fallbackSearch = await retry(
        () => fetchJson(originFetch, `${base}/api/search/songs?query=arijit&limit=5&verify=${encodeURIComponent(runId)}`, {}),
        budgetedRetry,
      );
      for (const id of collectTrackIds(fallbackSearch)) {
        if (!trackIds.includes(id)) trackIds.push(id);
      }
    }
    assert.ok(trackIds.length >= 2, `JioSaavn search expected >= 2 stable tracks (got ${trackIds.length})`);
  }
  const tracksToVerify = trackIds.slice(0, 2);
  const songId = tracksToVerify[0];

  if (profile !== 'legacy' && !renderAudioOnly) {
    const headSearch = await retry(async () => {
      const res = await originFetch(`${base}/api/search/songs?query=hello&limit=1`, { method: 'HEAD' });
      if (res.status !== 200) {
        await res.body?.cancel?.();
        throw new Error(`HEAD /api/search/songs returned ${res.status}`);
      }
      return res;
    }, budgetedRetry);
    assert.equal(headSearch.headers.get('access-control-allow-origin'), '*', 'Search HEAD missing CORS header');
    await headSearch.body?.cancel?.();
  }

const AUDIO_PREFLIGHT_ORIGIN = 'https://m14u.pages.dev';
const AUDIO_PREFLIGHT_HEADERS = Object.freeze({
  Origin: AUDIO_PREFLIGHT_ORIGIN,
  'Access-Control-Request-Method': 'GET',
  'Access-Control-Request-Headers': 'Range, If-Range',
});

async function verifyTrackAudio({
  base,
  mode,
  profile,
  trackId,
  strictCdn,
  originFetch,
  fetchImpl,
  budget,
  retryOptions,
  log,
}) {
  const preflight = await originFetch(`${base}/api/audio/${trackId}`, {
    method: 'OPTIONS',
    headers: AUDIO_PREFLIGHT_HEADERS,
  });
  await preflight.body?.cancel?.();
  assertAudioCorsPreflight(preflight, {
    label: mode === 'vercel' ? 'Vercel' : 'Render',
    expectedOrigin: AUDIO_PREFLIGHT_ORIGIN,
    requireAllowHeaders: !(mode === 'vercel' && profile === 'legacy'),
  });

  if (mode === 'vercel') {
    const redirectRes = await retry(async () => {
      const res = await originFetch(`${base}/api/audio/${trackId}`, { redirect: 'manual' });
      if (res.status !== 302) {
        await res.body?.cancel?.();
        throw new Error(`Vercel /api/audio/${trackId} returned ${res.status}`);
      }
      return res;
    }, retryOptions);
    assert.equal(redirectRes.headers.get('access-control-allow-origin'), '*', 'Vercel 302 missing CORS header');
    const rawLocation = redirectRes.headers.get('location') || '';
    await redirectRes.body?.cancel?.();

    const cdnUrl = validateAllowedCdnUrl(rawLocation);
    assert.ok(cdnUrl, `Vercel audio Location must strictly target https://aac.saavncdn.com (got "${redactSecrets(rawLocation)}")`);

    if (profile !== 'legacy') {
      const headAudio = await retry(async () => {
        const res = await originFetch(`${base}/api/audio/${trackId}`, {
          method: 'HEAD',
          redirect: 'manual',
        });
        if (res.status !== 302) {
          await res.body?.cancel?.();
          throw new Error(`HEAD /api/audio/${trackId} returned ${res.status}`);
        }
        return res;
      }, retryOptions);
      const rawHeadLoc = headAudio.headers.get('location') || '';
      const headLoc = validateAllowedCdnUrl(rawHeadLoc);
      await headAudio.body?.cancel?.();
      assert.ok(headLoc, `HEAD /api/audio/:id Location must strictly target https://aac.saavncdn.com (got "${redactSecrets(rawHeadLoc)}")`);
    }

    const seekRedirectRes = await retry(async () => {
      const res = await originFetch(`${base}/api/audio/${trackId}`, {
        headers: { Range: 'bytes=512-1023' },
        redirect: 'manual',
      });
      if (res.status !== 302) {
        await res.body?.cancel?.();
        throw new Error(`Vercel ranged /api/audio/${trackId} returned ${res.status}`);
      }
      return res;
    }, retryOptions);
    assert.equal(
      seekRedirectRes.headers.get('access-control-allow-origin'),
      '*',
      'Vercel ranged 302 missing CORS header',
    );
    const rawSeekLocation = seekRedirectRes.headers.get('location') || '';
    await seekRedirectRes.body?.cancel?.();
    const seekCdnUrl = validateAllowedCdnUrl(rawSeekLocation);
    assert.ok(
      seekCdnUrl,
      `Vercel ranged audio Location must strictly target https://aac.saavncdn.com (got "${redactSecrets(rawSeekLocation)}")`,
    );

    // Separate runner-vantage CDN initial-open + range + If-Range seek check (never send bypass headers or follow redirects).
    const initialCdn = await retry(async () => {
      const res = await fetchWithBudget(fetchImpl, cdnUrl, { redirect: 'error' }, budget);
      if (res.status === 403) {
        await res.body?.cancel?.();
        log('[verify] runner-cdn-initial: HTTP 403 (runner CDN vantage blocked; origin 302 healthy)');
        if (strictCdn) {
          throw new Error('CDN audio initial open returned 403');
        }
        return { vantage: 'runner-cdn-range', status: 403, ok: false, blocked: true };
      }
      if (res.status !== 200) {
        await res.body?.cancel?.();
        throw new Error(`CDN initial GET returned ${res.status} instead of 200`);
      }
      const contentType = res.headers.get('content-type') || '';
      assert.match(contentType, /^audio\//i, 'CDN initial audio GET unexpected Content-Type');
      const etag = (res.headers.get('etag') || '').trim();
      assert.ok(isStrongEtag(etag), `CDN initial audio 200 missing strong ETag (got "${etag}")`);
      await readFirstByteAndCancel(res, budget.signalFor());
      log(`[verify] runner-cdn-initial: HTTP 200 (${contentType}, etag=${etag})`);
      return { vantage: 'runner-cdn-initial', status: 200, ok: true, etag, contentType };
    }, retryOptions);

    if (!initialCdn.ok) {
      return { runnerCdn: initialCdn, audioMetrics: null };
    }

    const checkCdnRange = async (targetUrl, rangeHeader, reqStart, reqEnd, expectedEtag, extraHeaders = {}) =>
      retry(async () => {
        const res = await fetchWithBudget(
          fetchImpl,
          targetUrl,
          { headers: { Range: rangeHeader, ...extraHeaders }, redirect: 'error' },
          budget,
        );
        if (res.status === 403) {
          await res.body?.cancel?.();
          log('[verify] runner-cdn-range: HTTP 403 (runner CDN vantage blocked; origin 302 healthy)');
          if (strictCdn) {
            throw new Error('CDN audio range returned 403');
          }
          return { vantage: 'runner-cdn-range', status: 403, ok: false, blocked: true };
        }
        if (res.status !== 206) {
          await res.body?.cancel?.();
          throw new Error(`CDN audio range returned ${res.status}`);
        }
        const parsedRange = parseContentRange(res.headers.get('content-range'));
        assert.ok(
          parsedRange && parsedRange.start === reqStart && parsedRange.end <= reqEnd,
          `CDN invalid Content-Range: ${res.headers.get('content-range')}`,
        );
        if (reqStart === 512 && (parsedRange.total === null || parsedRange.total >= 1024)) {
          assert.equal(parsedRange.end, 1023, 'CDN 206 seek should return bytes 512-1023 when total >= 1024');
        }
        const contentType = res.headers.get('content-type') || '';
        assert.match(contentType, /^audio\//i, 'CDN audio range unexpected Content-Type');
        const etag = (res.headers.get('etag') || '').trim();
        assert.ok(isStrongEtag(etag), `CDN audio range (${rangeHeader}) missing strong ETag (got "${etag}")`);
        assert.equal(
          etag,
          expectedEtag,
          `CDN audio range (${rangeHeader}) ETag mismatch (expected ${expectedEtag}, got "${etag}")`,
        );
        const expectedBytes = parsedRange.end - parsedRange.start + 1;
        const cap = Math.min(expectedBytes, reqEnd - reqStart + 1) + RANGE_SAFETY_CAP_BYTES;
        const bytes = await readBoundedBodyBytes(res, cap, budget.signalFor());
        assert.equal(bytes, expectedBytes, `CDN byte count mismatch (expected ${expectedBytes}, got ${bytes})`);
        if (reqStart === 512 && (parsedRange.total === null || parsedRange.total >= 1024)) {
          assert.equal(bytes, 512, `CDN nonzero seek expected 512 bytes (got ${bytes})`);
        }
        log(`[verify] runner-cdn-range (${rangeHeader}): HTTP 206 (${bytes} bytes, ${contentType})`);
        return { vantage: 'runner-cdn-range', status: 206, ok: true, bytes, contentType, etag };
      }, retryOptions);

    const firstCdn = await checkCdnRange(cdnUrl, 'bytes=0-1023', 0, 1023, initialCdn.etag);
    if (!firstCdn.ok) {
      return { runnerCdn: firstCdn, audioMetrics: null };
    }
    const nonzeroCdn = await checkCdnRange(seekCdnUrl, 'bytes=512-1023', 512, 1023, initialCdn.etag, {
      'If-Range': initialCdn.etag,
    });
    if (!nonzeroCdn.ok) {
      return { runnerCdn: nonzeroCdn, audioMetrics: null };
    }
    return {
      runnerCdn: { ...firstCdn, initialEtag: initialCdn.etag, nonzeroBytes: nonzeroCdn.bytes ?? null },
      audioMetrics: null,
    };
  }

  // Render: (a) initial GET without Range -> 200, audio/*, strong ETag, stream first byte + cancel cleanly
  const initialOpen = await retry(async () => {
    const res = await originFetch(`${base}/api/audio/${trackId}`, {});
    if (res.status !== 200) {
      await res.body?.cancel?.();
      throw new Error(`Render initial GET /api/audio/${trackId} (no Range) returned ${res.status} instead of 200`);
    }
    const contentType = res.headers.get('content-type') || '';
    assert.match(contentType, /^audio\//i, 'Render initial audio GET unexpected Content-Type');
    const etag = (res.headers.get('etag') || '').trim();
    assert.ok(isStrongEtag(etag), `Render initial audio 200 missing strong ETag (got "${etag}")`);
    await readFirstByteAndCancel(res, budget.signalFor());
    return { etag, contentType };
  }, retryOptions);

  // (b) Nonzero seek GET with Range: bytes=512-1023 -> 206, ETag === initialETag, 512 bytes
  const seekInfo = await retry(async () => {
    const res = await originFetch(`${base}/api/audio/${trackId}`, {
      headers: { Range: 'bytes=512-1023' },
    });
    if (res.status !== 206) {
      await res.body?.cancel?.();
      throw new Error(`Render /api/audio/${trackId} (bytes=512-1023) returned ${res.status}`);
    }
    const parsedRange = parseContentRange(res.headers.get('content-range'));
    assert.ok(
      parsedRange && parsedRange.start === 512 && parsedRange.end <= 1023,
      `Render invalid nonzero Content-Range: ${res.headers.get('content-range')}`,
    );
    if (parsedRange.total !== null && parsedRange.total >= 1024) {
      assert.equal(parsedRange.end, 1023, 'Render 206 should return bytes 512-1023 when total >= 1024');
    }
    const contentType = res.headers.get('content-type') || '';
    assert.match(contentType, /^audio\//i, 'Render audio range unexpected Content-Type');
    const seekEtag = (res.headers.get('etag') || '').trim();
    assert.ok(isStrongEtag(seekEtag), `Render audio 206 missing strong ETag (got "${seekEtag}")`);
    assert.equal(
      seekEtag,
      initialOpen.etag,
      `Render nonzero seek ETag changed from initial 200 (expected ${initialOpen.etag}, got "${seekEtag}")`,
    );

    const expectedBytes = parsedRange.end - parsedRange.start + 1;
    const cap = Math.min(expectedBytes, 512) + RANGE_SAFETY_CAP_BYTES;
    const bytes = await readBoundedBodyBytes(res, cap, budget.signalFor());
    assert.equal(bytes, expectedBytes, `Render 206 byte count mismatch (expected ${expectedBytes}, got ${bytes})`);
    if (parsedRange.total === null || parsedRange.total >= 1024) {
      assert.equal(bytes, 512, `Render nonzero seek expected 512 bytes (got ${bytes})`);
    }
    const contentLengthHeader = res.headers.get('content-length');
    if (contentLengthHeader !== null && contentLengthHeader !== '') {
      assert.equal(Number(contentLengthHeader), bytes, 'Render Content-Length header mismatches body bytes');
    }
    return { etag: seekEtag, total: parsedRange.total, bytes, contentType };
  }, retryOptions);

  // (c) Conditional If-Range matching initialETag at nonzero offset (bytes=512-1023) -> 206 + identical ETag
  await retry(async () => {
    const matchRes = await originFetch(`${base}/api/audio/${trackId}`, {
      headers: { Range: 'bytes=512-1023', 'If-Range': initialOpen.etag },
    });
    if (matchRes.status !== 206) {
      await matchRes.body?.cancel?.();
      throw new Error(`Render If-Range match returned ${matchRes.status} instead of 206`);
    }
    const matchEtag = (matchRes.headers.get('etag') || '').trim();
    assert.equal(matchEtag, initialOpen.etag, `Render If-Range ETag changed (expected ${initialOpen.etag}, got "${matchEtag}")`);
    const cr = parseContentRange(matchRes.headers.get('content-range'));
    assert.ok(cr && cr.start === 512 && cr.end <= 1023, 'Render If-Range match returned invalid nonzero Content-Range');
    const expectedBytes = cr.end - cr.start + 1;
    const bytes = await readBoundedBodyBytes(matchRes, expectedBytes + RANGE_SAFETY_CAP_BYTES, budget.signalFor());
    assert.equal(bytes, expectedBytes, 'Render If-Range match nonzero byte count mismatch');
  }, retryOptions);

  // (d) Conditional If-Range mismatched ETag -> 200 full representation (or 206 with matching strong ETag if upstream CDN ignores If-Range)
  const staleValidator = initialOpen.etag === '"stale-validator"' ? '"m14u-etag-mismatch"' : '"stale-validator"';
  await retry(async () => {
    const missRes = await originFetch(`${base}/api/audio/${trackId}`, {
      headers: { Range: 'bytes=512-1023', 'If-Range': staleValidator },
    });
    const contentType = missRes.headers.get('content-type') || '';
    const missEtag = (missRes.headers.get('etag') || '').trim();
    if (missRes.status === 200) {
      try {
        assert.match(contentType, /^audio\//i, 'Render If-Range mismatch 200 unexpected Content-Type');
        assert.ok(isStrongEtag(missEtag), `Render If-Range mismatch 200 missing strong ETag (got "${missEtag}")`);
        assert.equal(
          missEtag,
          initialOpen.etag,
          `Render If-Range mismatch 200 ETag mismatch (expected ${initialOpen.etag}, got "${missEtag}")`,
        );
      } catch (err) {
        await missRes.body?.cancel?.();
        throw err;
      }
      const contentLengthRaw = missRes.headers.get('content-length');
      const hasContentLength = contentLengthRaw !== null && contentLengthRaw !== '';
      const contentLength = hasContentLength ? Number(contentLengthRaw) : null;
      if (hasContentLength && (!Number.isSafeInteger(contentLength) || contentLength <= 0)) {
        await missRes.body?.cancel?.();
        throw new Error(`Render If-Range mismatch 200 invalid Content-Length (${contentLengthRaw})`);
      }
      if (missRes.body && typeof missRes.body.getReader === 'function') {
        await readFirstByteAndCancel(missRes, budget.signalFor());
      } else if (!hasContentLength || contentLength <= 0) {
        await missRes.body?.cancel?.();
        throw new Error('Render If-Range mismatch 200 returned empty body without positive Content-Length');
      }
      return;
    }
    if (missRes.status === 206) {
      let cr;
      try {
        assert.match(contentType, /^audio\//i, 'Render If-Range mismatch 206 unexpected Content-Type');
        assert.ok(isStrongEtag(missEtag), `Render If-Range mismatch 206 missing strong ETag (got "${missEtag}")`);
        assert.equal(
          missEtag,
          initialOpen.etag,
          `Render If-Range mismatch 206 ETag changed (expected ${initialOpen.etag}, got "${missEtag}")`,
        );
        cr = parseContentRange(missRes.headers.get('content-range'));
        assert.ok(cr && cr.start === 512 && cr.end <= 1023, 'Render If-Range mismatch 206 invalid Content-Range');
        if (cr.total !== null && cr.total >= 1024) {
          assert.equal(cr.end, 1023, 'Render If-Range mismatch 206 should return bytes 512-1023 when total >= 1024');
        }
      } catch (err) {
        await missRes.body?.cancel?.();
        throw err;
      }
      const expectedBytes = cr.end - cr.start + 1;
      const bytes = await readBoundedBodyBytes(missRes, expectedBytes + RANGE_SAFETY_CAP_BYTES, budget.signalFor());
      assert.equal(
        bytes,
        expectedBytes,
        `Render If-Range mismatch 206 byte count mismatch (expected ${expectedBytes}, got ${bytes})`,
      );
      const contentLengthHeader = missRes.headers.get('content-length');
      if (contentLengthHeader !== null && contentLengthHeader !== '') {
        assert.equal(
          Number(contentLengthHeader),
          bytes,
          'Render If-Range mismatch 206 Content-Length header mismatches body bytes',
        );
      }
      return;
    }
    await missRes.body?.cancel?.();
    throw new Error(`Render If-Range mismatch returned ${missRes.status} instead of 200 or 206`);
  }, retryOptions);

  // (e) Unsatisfiable range check -> 416 with bytes */<total> (or audio/* + Content-Length: 0 + empty body if Content-Range omitted) or full 200 representation with matching strong ETag
  const badStart = seekInfo.total !== null ? seekInfo.total + 1000 : 999_999_999;
  await retry(async () => {
    const res416 = await originFetch(`${base}/api/audio/${trackId}`, {
      headers: { Range: `bytes=${badStart}-${badStart + 999}` },
    });
    if (res416.status === 416) {
      const cr416 = (res416.headers.get('content-range') || '').trim();
      if (cr416) {
        await res416.body?.cancel?.();
        if (seekInfo.total !== null) {
          assert.equal(cr416, `bytes */${seekInfo.total}`, `Render 416 Content-Range mismatch: ${cr416}`);
        } else {
          assert.match(cr416, /^bytes \*\/\d+$/, `Render 416 Content-Range malformed: ${cr416}`);
        }
        return;
      }
      const ct416 = (res416.headers.get('content-type') || '').trim();
      const cl416 = (res416.headers.get('content-length') || '').trim();
      try {
        assert.match(ct416, /^audio\//i, 'Render 416 without Content-Range unexpected Content-Type');
        assert.equal(cl416, '0', `Render 416 without Content-Range expected Content-Length 0 (got "${cl416}")`);
      } catch (err) {
        await res416.body?.cancel?.();
        throw err;
      }
      const bodyBytes = await readBoundedBodyBytes(res416, 0, budget.signalFor());
      assert.equal(bodyBytes, 0, `Render 416 without Content-Range must have empty body (got ${bodyBytes} bytes)`);
      return;
    }
    if (res416.status === 200) {
      const ct = res416.headers.get('content-type') || '';
      const etag = (res416.headers.get('etag') || '').trim();
      assert.match(ct, /^audio\//i, 'Render unsatisfiable range 200 unexpected Content-Type');
      assert.equal(etag, initialOpen.etag, `Render unsatisfiable range 200 ETag mismatch (expected ${initialOpen.etag}, got "${etag}")`);
      await readFirstByteAndCancel(res416, budget.signalFor());
      return;
    }
    await res416.body?.cancel?.();
    throw new Error(`Render unsatisfiable range returned ${res416.status} instead of 416 or 200`);
  }, retryOptions);

  return { runnerCdn: null, audioMetrics: seekInfo };
}

  let runnerCdn = null;
  let audioMetrics = null;
  for (const trackId of tracksToVerify) {
    const checked = await verifyTrackAudio({
      base,
      mode,
      profile,
      trackId,
      strictCdn,
      originFetch,
      fetchImpl,
      budget,
      retryOptions: budgetedRetry,
      log,
    });
    if (checked.runnerCdn && (!runnerCdn || (runnerCdn.ok && !checked.runnerCdn.ok))) {
      runnerCdn = checked.runnerCdn;
    }
    if (!audioMetrics && checked.audioMetrics) audioMetrics = checked.audioMetrics;
  }

  let discovery = null;
  const versionAdvertisesDiscovery =
    Array.isArray(version?.capabilities) &&
    (version.capabilities.includes('trending') || version.capabilities.includes('browse'));
  if (!renderAudioOnly && (profile === 'discovery' || versionAdvertisesDiscovery)) {
    discovery = await verifyDiscoveryEndpoints({
      base,
      mode,
      capabilities: version?.capabilities ?? null,
      renderOrigin,
      songId,
      runId,
      originFetch,
      fetchImpl,
      budget,
      retryOptions: budgetedRetry,
    });
    const categoryOrder = Object.keys(discovery.categoryTrackPools || {});
    const verifiedAudioByCategory = {};
    const selectedIds = new Set();
    for (const cat of categoryOrder) {
      const pool = discovery.categoryTrackPools?.[cat] || [];
      assert.ok(pool.length > 0, `Discovery category "${cat}" returned no playable song IDs for audio verification`);
      const chosen =
        pool.find((id) => !tracksToVerify.includes(id) && !selectedIds.has(id)) ||
        pool.find((id) => !selectedIds.has(id)) ||
        pool.find((id) => !tracksToVerify.includes(id)) ||
        pool[0];
      verifiedAudioByCategory[cat] = chosen;
      selectedIds.add(chosen);
    }
    const categoryAudioChecks = new Map();
    for (const trackId of selectedIds) {
      const checked = await verifyTrackAudio({
        base,
        mode,
        profile,
        trackId,
        strictCdn,
        originFetch,
        fetchImpl,
        budget,
        retryOptions: budgetedRetry,
        log,
      });
      categoryAudioChecks.set(trackId, checked);
    }
    const verifiedAudioStatusByCategory = {};
    let cdnPlaybackConfirmed = true;
    let cdnBlockedFromRunner = false;
    for (const cat of categoryOrder) {
      const id = verifiedAudioByCategory[cat];
      const check = categoryAudioChecks.get(id);
      const confirmed =
        mode === 'render'
          ? Boolean(check?.audioMetrics && check.audioMetrics.bytes > 0)
          : Boolean(check?.runnerCdn?.ok);
      const blocked = mode === 'vercel' && Boolean(check?.runnerCdn?.blocked);
      if (!confirmed) cdnPlaybackConfirmed = false;
      if (blocked) cdnBlockedFromRunner = true;
      verifiedAudioStatusByCategory[cat] = {
        trackId: id,
        originRedirectVerified: mode === 'vercel',
        playbackVantage: mode === 'render' ? 'render-relay' : check?.runnerCdn?.vantage,
        cdnConfirmed: confirmed,
        cdnBlocked: blocked,
        cdnStatus:
          check?.runnerCdn?.status ??
          (check?.audioMetrics ? 206 : null),
      };
    }
    discovery.verifiedAudioByCategory = verifiedAudioByCategory;
    discovery.verifiedAudioStatusByCategory = verifiedAudioStatusByCategory;
    discovery.cdnPlaybackConfirmed = cdnPlaybackConfirmed;
    discovery.cdnBlockedFromRunner = cdnBlockedFromRunner;
    discovery.verifiedAudioTrackId = verifiedAudioByCategory.trending;
  }

  return {
    profile,
    songId,
    verifiedTracks: tracksToVerify,
    version,
    runnerCdn,
    audioMetrics,
    discovery,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2];
  const profile = process.argv[3] || process.env.VERIFY_PROFILE || 'legacy';
  if (target === 'cloudflare') {
    const result = await verifyCloudflareLive();
    console.log('Cloudflare live verification passed:', JSON.stringify(result));
  } else if (target === 'vercel') {
    const result = await verifyJioSaavnLive({
      origin: 'https://m14u-jiosaavn.vercel.app',
      mode: 'vercel',
      profile,
    });
    console.log('Vercel live verification passed:', JSON.stringify(result));
  } else if (target === 'render') {
    const result = await verifyJioSaavnLive({
      origin: 'https://m14u-jiosaavn.onrender.com',
      mode: 'render',
      profile,
    });
    console.log('Render live verification passed:', JSON.stringify(result));
  } else {
    console.error('Usage: node scripts/ci/verify-live.mjs <cloudflare|vercel|render> [legacy|unified-baseline|discovery]');
    process.exit(1);
  }
}
