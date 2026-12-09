import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { extname, resolve, sep } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { cancelStreamNonBlocking, looksLikeCdnChallenge, readBoundedSnippet } from './core/client.mjs';
import { validateAllowedCdnUrl } from './core/des.mjs';
import { AUDIO_RELAY_CAPABILITIES, createRouter } from './core/routes.mjs';

const LOCAL_ORIGIN = 'http://localhost';
const AUDIO_HEADERS = [
  'accept-ranges',
  'content-length',
  'content-range',
  'content-type',
  'etag',
  'last-modified',
];
const STATIC_TYPES = new Map(
  Object.entries({
    '.html': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff2': 'font/woff2',
    '.webmanifest': 'application/manifest+json',
  }),
);

function buildCorsHeaders() {
  return {
    'access-control-allow-origin': '*',
    'access-control-expose-headers':
      'Accept-Ranges, Content-Length, Content-Range, ETag, Last-Modified, X-Audio-Quality',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
}

function writeJson(res, status, data, { method = 'GET', api = false } = {}) {
  const headers = {
    ...(api ? buildCorsHeaders() : { 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }),
    'content-type': 'application/json; charset=utf-8',
  };
  res.writeHead(status, headers);
  res.end(method === 'HEAD' ? undefined : JSON.stringify(data));
}

function fail(res, status, message, opts) {
  writeJson(res, status, { success: false, message }, opts);
}

async function retryTransient(attempt, isRetryable, signal) {
  let result;
  for (let i = 0; i < 2; i++) {
    try {
      result = await attempt();
      if (i === 1 || signal.aborted || !(await isRetryable(result))) return result;
    } catch (error) {
      if (i === 1 || signal.aborted || error?.name === 'AbortError' || error?.name === 'TimeoutError') {
        throw error;
      }
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  return result;
}

function parseClientRange(rangeHeader) {
  if (rangeHeader === undefined || rangeHeader === null || rangeHeader === '') {
    return { kind: 'none' };
  }
  if (typeof rangeHeader !== 'string') {
    return { kind: 'invalid' };
  }
  const match = rangeHeader.trim().match(/^bytes=(\d*)-(\d*)$/i);
  if (!match) {
    return { kind: 'invalid' };
  }
  const [, startStr, endStr] = match;
  if (!startStr && !endStr) {
    return { kind: 'invalid' };
  }
  if (!startStr) {
    const suffix = Number(endStr);
    if (!Number.isSafeInteger(suffix) || suffix <= 0) {
      return { kind: 'invalid' };
    }
    return { kind: 'suffix', suffix };
  }
  const start = Number(startStr);
  if (!Number.isSafeInteger(start) || start < 0) {
    return { kind: 'invalid' };
  }
  if (!endStr) {
    return { kind: 'open', start };
  }
  const end = Number(endStr);
  if (!Number.isSafeInteger(end) || end < start) {
    return { kind: 'invalid' };
  }
  return { kind: 'explicit', start, end };
}

function validateCdnResponse(upstream, clientRange) {
  const status = upstream.status;
  if (![200, 206, 416].includes(status)) {
    return { ok: false, expectedLength: null };
  }

  const contentEncoding = upstream.headers.get('content-encoding');
  if (contentEncoding && contentEncoding.toLowerCase() !== 'identity') {
    return { ok: false, expectedLength: null };
  }

  const contentLengthRaw = upstream.headers.get('content-length');
  const hasLength = contentLengthRaw !== null && contentLengthRaw !== '';
  const contentLength = hasLength ? Number(contentLengthRaw) : null;
  if (hasLength && (!Number.isSafeInteger(contentLength) || contentLength < 0)) {
    return { ok: false, expectedLength: null };
  }

  const contentType = (upstream.headers.get('content-type') || '').trim().toLowerCase();

  if (status === 416) {
    if (contentType.includes('text/html') || clientRange.kind === 'none') {
      return { ok: false, expectedLength: null };
    }
    const contentRange = (upstream.headers.get('content-range') || '').trim();
    if (contentRange) {
      if (!/^bytes \*\/(\d+|\*)$/i.test(contentRange)) {
        return { ok: false, expectedLength: null };
      }
    } else if (!/^audio\//i.test(contentType)) {
      return { ok: false, expectedLength: null };
    }
    return { ok: true, expectedLength: hasLength ? contentLength : null };
  }

  if (
    contentType.includes('text/html') ||
    contentType.includes('application/json') ||
    contentType.includes('text/plain') ||
    contentType.startsWith('image/')
  ) {
    return { ok: false, expectedLength: null };
  }

  if (status === 206) {
    if (clientRange.kind === 'none' || clientRange.kind === 'invalid') {
      return { ok: false, expectedLength: null };
    }
    const contentRange = (upstream.headers.get('content-range') || '').trim();
    const match = contentRange.match(/^bytes (\d+)-(\d+)\/(\d+|\*)$/i);
    if (!match) {
      return { ok: false, expectedLength: null };
    }
    const rStart = Number(match[1]);
    const rEnd = Number(match[2]);
    const total = match[3] === '*' ? null : Number(match[3]);
    if (!Number.isSafeInteger(rStart) || !Number.isSafeInteger(rEnd) || rStart > rEnd) {
      return { ok: false, expectedLength: null };
    }
    if (total !== null && (!Number.isSafeInteger(total) || rEnd >= total)) {
      return { ok: false, expectedLength: null };
    }

    if (clientRange.kind === 'explicit') {
      const expectedEnd = total !== null ? Math.min(clientRange.end, total - 1) : clientRange.end;
      if (rStart !== clientRange.start || rEnd !== expectedEnd) {
        return { ok: false, expectedLength: null };
      }
    } else if (clientRange.kind === 'open') {
      if (rStart !== clientRange.start) {
        return { ok: false, expectedLength: null };
      }
      if (total !== null && rEnd !== total - 1) {
        return { ok: false, expectedLength: null };
      }
    } else if (clientRange.kind === 'suffix') {
      if (total === null) {
        return { ok: false, expectedLength: null };
      }
      const expectedStart = Math.max(0, total - clientRange.suffix);
      const expectedEnd = total - 1;
      if (rStart !== expectedStart || rEnd !== expectedEnd) {
        return { ok: false, expectedLength: null };
      }
    }

    const rangeLength = rEnd - rStart + 1;
    if (hasLength && contentLength !== rangeLength) {
      return { ok: false, expectedLength: null };
    }
    return { ok: true, expectedLength: rangeLength };
  }

  return { ok: true, expectedLength: hasLength ? contentLength : null };
}

function createStreamVerifier(expectedLength, idleTimeoutMs, abortController) {
  let bytesSeen = 0;
  let timer = null;

  const resetTimer = () => {
    if (timer) clearTimeout(timer);
    if (idleTimeoutMs > 0) {
      timer = setTimeout(() => {
        abortController.abort(new Error('Audio stream idle timeout'));
      }, idleTimeoutMs);
    }
  };

  resetTimer();

  return new Transform({
    transform(chunk, _encoding, callback) {
      resetTimer();
      bytesSeen += chunk.byteLength;
      if (expectedLength !== null && bytesSeen > expectedLength) {
        const err = new Error(`Overlong audio stream: expected ${expectedLength} bytes, got ${bytesSeen}`);
        err.code = 'OVERLONG_STREAM';
        callback(err);
        return;
      }
      callback(null, chunk);
    },
    flush(callback) {
      if (timer) clearTimeout(timer);
      if (expectedLength !== null && bytesSeen < expectedLength) {
        const err = new Error(`Truncated audio stream: expected ${expectedLength} bytes, got ${bytesSeen}`);
        err.code = 'TRUNCATED_STREAM';
        callback(err);
        return;
      }
      callback();
    },
    destroy(error, callback) {
      if (timer) clearTimeout(timer);
      callback(error);
    },
  });
}

async function serveStatic(req, res, dist, pathname, signal) {
  let file = resolve(dist, `.${pathname}`);
  if (file !== dist && !file.startsWith(`${dist}${sep}`)) return fail(res, 404, 'Not found', { method: req.method });
  let info = await stat(file).catch(() => null);
  if (!info?.isFile()) {
    if (extname(pathname) || pathname === '/assets' || pathname.startsWith('/assets/')) {
      return fail(res, 404, 'Not found', { method: req.method });
    }
    file = resolve(dist, 'index.html');
    info = await stat(file);
  }
  res.setHeader('content-type', STATIC_TYPES.get(extname(file)) ?? 'application/octet-stream');
  res.setHeader('content-length', info.size);
  res.setHeader(
    'cache-control',
    file.startsWith(`${dist}${sep}assets${sep}`) ? 'public, max-age=31536000, immutable' : 'no-cache',
  );
  if (req.method === 'HEAD') return res.end();
  await pipeline(createReadStream(file), res, { signal });
}

/**
 * Create the Render HTTP server wrapping the unified JioSaavn core router
 * and streaming CDN byte-range audio relay.
 */
export function createWebServer({
  dist = null,
  fetch: fetchImpl = null,
  fetchMedia = null,
  now = () => Date.now(),
  commitSha = process.env.RENDER_GIT_COMMIT || process.env.M14U_COMMIT_SHA || 'dev',
  enableDiscovery = process.env.M14U_ENABLE_DISCOVERY === 'true',
  audioOnly = process.env.M14U_RENDER_AUDIO_ONLY === 'true',
  capabilities = null,
  deadlineMs = 7000,
  cdnHeaderTimeoutMs = 15_000,
  mediaIdleTimeoutMs = 15_000,
  mediaTransferCeilingMs = 120_000,
} = {}) {
  dist = dist ? resolve(dist) : null;
  const doFetchMedia = (...args) => (fetchMedia ?? fetchImpl ?? globalThis.fetch)(...args);
  const router = createRouter({
    mode: 'relay',
    originProfile: 'render',
    commitSha,
    enableDiscovery,
    capabilities: audioOnly ? AUDIO_RELAY_CAPABILITIES : capabilities,
    fetch: fetchImpl,
    fetchMedia,
    now,
    deadlineMs,
  });

  async function relayAudio({ req, res, relayLookup, disconnectSignal }) {
    const method = req.method;
    if (relayLookup.kind === 'not_found') {
      return fail(res, 404, 'Song not found', { method, api: true });
    }
    if (relayLookup.kind === 'quality_unavailable') {
      return fail(res, 404, 'Audio quality unavailable', { method, api: true });
    }
    if (relayLookup.kind === 'no_media') {
      return fail(res, 502, 'No playable audio URL', { method, api: true });
    }
    if (relayLookup.kind === 'error') {
      const code = relayLookup.error?.code || 'LOOKUP_ERROR';
      console.error({ stage: 'audio_lookup', code });
      return fail(res, 502, 'Song lookup failed', { method, api: true });
    }

    const clientRange = parseClientRange(req.headers.range);
    if (clientRange.kind === 'invalid') {
      return fail(res, 400, 'Invalid Range header', { method, api: true });
    }

    const candidates = relayLookup.candidates
      .map((c) => ({ ...c, parsed: validateAllowedCdnUrl(c.url) }))
      .filter((c) => c.parsed !== null);

    if (candidates.length === 0) {
      return fail(res, 502, 'No playable audio URL', { method, api: true });
    }

    const headers = { 'accept-encoding': 'identity' };
    for (const name of ['range', 'if-range']) {
      if (typeof req.headers[name] === 'string' && req.headers[name]) {
        headers[name] = req.headers[name];
      }
    }

    const transferSignal = AbortSignal.any([
      disconnectSignal,
      AbortSignal.timeout(mediaTransferCeilingMs),
    ]);

    for (let i = 0; i < candidates.length; i++) {
      const candidate = candidates[i];
      let upstream;
      try {
        upstream = await retryTransient(
          async () => {
            const headerController = new AbortController();
            const headerTimer = setTimeout(() => {
              headerController.abort(new DOMException('Audio CDN header timeout', 'TimeoutError'));
            }, cdnHeaderTimeoutMs);
            try {
              return await doFetchMedia(candidate.parsed, {
                method,
                redirect: 'error',
                headers,
                signal: AbortSignal.any([transferSignal, headerController.signal]),
              });
            } finally {
              clearTimeout(headerTimer);
            }
          },
          async (response) => {
            if (response.status === 403 || response.status === 429 || response.status < 500) {
              return false;
            }
            const ct = (response.headers.get('content-type') || '').toLowerCase();
            if (ct.includes('text/html')) {
              return false;
            }
            const snippet = await readBoundedSnippet(response, 4096, transferSignal);
            if (transferSignal.aborted || looksLikeCdnChallenge(ct, snippet)) {
              return false;
            }
            return true;
          },
          transferSignal,
        );
      } catch (error) {
        if (disconnectSignal.aborted) return;
        console.error({ stage: 'audio_cdn_fetch', code: error?.name || 'NETWORK_ERROR' });
        return fail(res, 502, 'Audio CDN unavailable', { method, api: true });
      }

      // Check challenge markers/content-type before 404/410 bitrate fallback.
      if ((upstream.status === 404 || upstream.status === 410) && i < candidates.length - 1) {
        const ct = (upstream.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) {
          await cancelStreamNonBlocking(upstream.body);
          return fail(res, 502, 'Audio CDN unavailable', { method, api: true });
        }
        if (method !== 'HEAD') {
          const snippet = await readBoundedSnippet(upstream, 4096, transferSignal);
          if (disconnectSignal.aborted) return;
          if (transferSignal.aborted || looksLikeCdnChallenge(ct, snippet)) {
            return fail(res, 502, 'Audio CDN unavailable', { method, api: true });
          }
        } else {
          await cancelStreamNonBlocking(upstream.body);
        }
        continue;
      }

      const validation = validateCdnResponse(upstream, clientRange);
      const missingExpectedBody =
        method !== 'HEAD' &&
        !upstream.body &&
        (upstream.status === 200 || upstream.status === 206) &&
        (validation.expectedLength ?? 0) > 0;
      if (!validation.ok || missingExpectedBody) {
        await cancelStreamNonBlocking(upstream.body);
        return fail(res, 502, 'Audio CDN unavailable', { method, api: true });
      }

      const corsHeaders = buildCorsHeaders();
      for (const [k, v] of Object.entries(corsHeaders)) {
        res.setHeader(k, v);
      }
      for (const name of AUDIO_HEADERS) {
        if (upstream.headers.has(name)) {
          res.setHeader(name, upstream.headers.get(name));
        }
      }
      res.statusCode = upstream.status;
      if (upstream.status === 200 || upstream.status === 206) {
        res.setHeader('x-audio-quality', candidate.quality);
      }

      if (method === 'HEAD' || !upstream.body) {
        await cancelStreamNonBlocking(upstream.body);
        return res.end();
      }

      const streamAbort = new AbortController();
      const combinedStreamSignal = AbortSignal.any([transferSignal, streamAbort.signal]);
      const verifier = createStreamVerifier(validation.expectedLength, mediaIdleTimeoutMs, streamAbort);

      try {
        await pipeline(upstream.body, verifier, res, { signal: combinedStreamSignal });
        return;
      } catch (error) {
        if (!res.destroyed) res.destroy(error);
        console.error({
          stage: error?.code === 'TRUNCATED_STREAM' ? 'audio_stream_truncated' : 'audio_stream',
          code: error?.code || error?.name || 'STREAM_ERROR',
        });
        return;
      }
    }

    return fail(res, 502, 'Audio CDN unavailable', { method, api: true });
  }

  return createServer(async (req, res) => {
    const disconnect = new AbortController();
    res.once('close', () => {
      if (!res.writableFinished) disconnect.abort();
    });
    res.setHeader('x-content-type-options', 'nosniff');
    let api = false;

    try {
      if (!req.url?.startsWith('/') || req.url.startsWith('//')) {
        return fail(res, 400, 'Invalid request URL', { method: req.method });
      }
      const url = new URL(`${LOCAL_ORIGIN}${req.url}`);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return fail(res, 400, 'Invalid request path', { method: req.method });
      }

      if (pathname === '/healthz') {
        if (req.method === 'OPTIONS') {
          res.writeHead(204, {
            ...buildCorsHeaders(),
            'access-control-allow-methods': 'GET, HEAD, OPTIONS',
            'access-control-allow-headers': 'Range, If-Range, Content-Type',
            'access-control-max-age': '86400',
          });
          return res.end();
        }
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET, HEAD, OPTIONS');
          return fail(res, 405, 'Method not allowed', { method: req.method });
        }
        return writeJson(res, 200, { ok: true }, { method: req.method });
      }

      const rawPath = req.url.split('?')[0].split('#')[0];
      api = rawPath === '/api' || rawPath.startsWith('/api/') || pathname === '/api' || pathname.startsWith('/api/');
      if (!api) {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
          res.setHeader('allow', 'GET, HEAD, OPTIONS');
          return fail(res, 405, 'Method not allowed', { method: req.method });
        }
        return dist
          ? await serveStatic(req, res, dist, pathname, disconnect.signal)
          : fail(res, 404, 'Not found', { method: req.method });
      }

      const result = await router.handle({
        method: req.method,
        url: req.url,
        signal: disconnect.signal,
      });

      if (result.relayLookup) {
        return await relayAudio({
          req,
          res,
          relayLookup: result.relayLookup,
          disconnectSignal: disconnect.signal,
        });
      }

      res.writeHead(result.status, result.headers);
      res.end(result.body ?? undefined);
    } catch (error) {
      if (res.destroyed) return;
      if (res.headersSent) return res.destroy(error);
      console.error({ stage: api ? 'api_handler' : 'static_handler', code: error?.code || error?.name || 'ERROR' });
      fail(res, api ? 502 : 500, api ? 'Upstream unavailable' : 'Server error', { method: req.method, api });
    }
  });
}
