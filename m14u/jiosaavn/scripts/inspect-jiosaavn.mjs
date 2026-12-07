import { createHash } from 'node:crypto';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildLanguageCookie, cancelStreamNonBlocking } from '../core/client.mjs';
import { decryptMediaUrl, selectAudioCandidates, validateAllowedCdnUrl } from '../core/des.mjs';
import { parseShareLinkToken } from '../core/routes.mjs';

export const MAX_CAPTURE_BYTES = 1024 * 1024; // 1 MiB decoded cap
export const ACTION_DEADLINE_MS = 20_000;
export const OP_TIMEOUT_MS = 3_000;
export const MAX_CONCURRENT_READS = 2;
export const MAX_BODIES_PER_ACTION = 8;

const ALLOWED_CAPTURE_HOSTS = new Set([
  'www.jiosaavn.com',
  'jiosaavn.com',
  'm14u-jiosaavn.vercel.app',
  'm14u-jiosaavn.onrender.com',
]);

const ALLOWED_SLUG_HOSTS = new Set([
  'www.jiosaavn.com',
  'jiosaavn.com',
  'www.saavn.com',
  'saavn.com',
]);

const SAFE_QUERY_KEYS = new Set([
  '__call',
  'ctx',
  '_format',
  '_marker',
  'api_version',
  'p',
  'n',
  'q',
  'query',
  'type',
  'entity_type',
  'entity_language',
  'language',
  'languages',
  'limit',
  'page',
  'format',
]);

const SENSITIVE_FIELD_RE =
  /^(?:cookie|cookies|set-cookie|authorization|proxy-authorization|x-csrf-token|token|sig|k|t|policy|expires|signature|encrypted_media_url|location|redirecturl|auth|session|sessionid)$/i;

const GENERIC_ARTISTS = new Set(['', 'various', 'various artists', 'unknown', 'unknown artist', 'va']);

const CHALLENGE_BODY_MARKERS = [
  'cf-browser-verification',
  'cf-chl',
  'cf-turnstile',
  'verify you are human',
  'attention required! | cloudflare',
  'just a moment...',
  '__cf_chl_',
  'g-recaptcha',
  'h-captcha',
  'errors.edgesuite.net',
  'access denied',
];

function normalizeText(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/&amp;/g, '&')
    .replace(/\s+/g, ' ')
    .trim();
}

function isEligibleCaptureMime(contentType) {
  const ct = String(contentType || '').split(';')[0].trim().toLowerCase();
  if (!ct) return false;
  return (
    ct === 'application/json' ||
    ct.endsWith('+json') ||
    ct === 'text/plain' ||
    ct === 'text/javascript' ||
    ct === 'application/javascript' ||
    ct === 'application/x-javascript'
  );
}

function isSaavnCdnMedia(host, pathname = '', resourceType = '', contentType = '') {
  const h = String(host || '').toLowerCase();
  if (!h) return false;
  if (h === 'aac.saavncdn.com') return true;
  if (h === 'saavncdn.com' || h.endsWith('.saavncdn.com')) {
    if (h.startsWith('aac') || resourceType === 'media' || /^audio\//i.test(String(contentType || ''))) {
      return true;
    }
    return /\.(?:mp4|m4a|aac|mp3|m3u8|ts|webm|ogg)(?:$|\?)/i.test(String(pathname || ''));
  }
  return false;
}

/** Sanitize a URL to host, pathname, and safe public query keys only. */
export function sanitizePublicUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  if (rawUrl.startsWith('blob:')) return 'blob:[REDACTED]';
  const parsed = URL.parse(rawUrl);
  if (!parsed) return '[REDACTED_URL]';
  if (parsed.hostname === 'aac.saavncdn.com') {
    return 'https://aac.saavncdn.com/[REDACTED_PATH]';
  }
  if (isSaavnCdnMedia(parsed.hostname, parsed.pathname)) {
    return `https://${parsed.hostname}/[REDACTED_CDN_PATH]`;
  }
  const safeParams = new URLSearchParams();
  for (const [key, val] of parsed.searchParams.entries()) {
    if (SENSITIVE_FIELD_RE.test(key)) {
      safeParams.append(key, '[REDACTED]');
    } else if (SAFE_QUERY_KEYS.has(key)) {
      safeParams.append(key, val);
    } else {
      safeParams.append(key, '[REDACTED]');
    }
  }
  const qs = safeParams.toString();
  return `${parsed.origin}${parsed.pathname}${qs ? `?${qs}` : ''}`;
}

/** Recursively redact sensitive keys, URLs, cookies, and live ciphertext. */
export function redactValue(value, keyHint = '') {
  if (SENSITIVE_FIELD_RE.test(keyHint)) {
    return '[REDACTED]';
  }
  if (typeof value === 'string') {
    if (value.startsWith('https://') || value.startsWith('http://') || value.startsWith('blob:')) {
      return sanitizePublicUrl(value);
    }
    let out = value;
    out = out.replace(/blob:[^\s"'<>]+/gi, 'blob:[REDACTED]');
    out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => sanitizePublicUrl(raw) || '[REDACTED_URL]');
    out = out.replace(
      /\b(cookie|set-cookie|authorization|proxy-authorization|x-csrf-token)\s*[:=]\s*(?:(?!\b(?:cookie|set-cookie|authorization|proxy-authorization|x-csrf-token)\s*[:=]|https?:\/\/|blob:)[^\r\n\t])+/gi,
      '$1=[REDACTED] ',
    );
    out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
    out = out.replace(/\bL=[^;\s,\t\r\n]+/g, 'L=[REDACTED]');
    out = out.replace(
      /\b(token|sig|k|t|policy|expires|signature|encrypted_media_url|location|session|sessionid)\s*[:=]\s*["']?[^\s"'&,;\t\r\n]+["']?/gi,
      '$1=[REDACTED]',
    );
    return out.replace(/\s{2,}/g, ' ').trim();
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item));
  }
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (SENSITIVE_FIELD_RE.test(k)) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v, k);
      }
    }
    return out;
  }
  return value;
}

/** Strictly allowlist and redact a full capture report before stdout/write/share. */
export function redactCaptureReport(report) {
  const safeRequests = Array.isArray(report?.requests)
    ? report.requests.map((req, idx) => {
        const parsedUrl = URL.parse(req?.url || req?.publicUrl || '');
        const host = String(req?.host || parsedUrl?.hostname || '');
        const rawPathname = String(req?.pathname || parsedUrl?.pathname || '');
        const rawOperation = String(req?.operation || '-');
        const isCdnMedia = isSaavnCdnMedia(host, rawPathname, req?.resourceType, req?.contentType);
        return {
          requestKey: req?.requestKey || `req_${idx + 1}`,
          startMs: Number.isFinite(req?.startMs) ? Math.round(req.startMs) : 0,
          endMs: Number.isFinite(req?.endMs) ? Math.round(req.endMs) : null,
          method: String(req?.method || 'GET').toUpperCase(),
          operation: isCdnMedia ? '[REDACTED_CDN_PATH]' : redactValue(rawOperation),
          host,
          pathname: isCdnMedia ? '[REDACTED_CDN_PATH]' : redactValue(rawPathname),
          publicUrl: sanitizePublicUrl(req?.url || req?.publicUrl || ''),
        resourceType: String(req?.resourceType || 'other'),
        frameSequence: Number.isFinite(req?.frameSequence) ? req.frameSequence : 0,
        initiator: req?.initiator ? redactValue(String(req.initiator)) : null,
        status: Number.isFinite(req?.status) ? req.status : null,
        contentType: req?.contentType ? String(req.contentType).split(';')[0].trim() : null,
        requestRange: req?.requestRange ? String(req.requestRange) : null,
        contentRange: req?.contentRange ? String(req.contentRange) : null,
        fromCache: Boolean(req?.fromCache),
        redirectedFrom: req?.redirectedFrom ? String(req.redirectedFrom) : null,
        failedReason: req?.failedReason ? redactValue(String(req.failedReason)) : null,
        bodyStatus: req?.bodyStatus ? String(req.bodyStatus) : null,
        byteLength: Number.isFinite(req?.byteLength) ? req.byteLength : null,
        };
      })
    : [];

  return {
    mode: String(report?.mode || 'capture'),
    targetUrl: sanitizePublicUrl(report?.targetUrl || '') || '',
    exitCode: Number.isInteger(report?.exitCode) ? report.exitCode : 0,
    challengeDetected: Boolean(report?.challengeDetected),
    browser: report?.browser
      ? {
          channel: String(report.browser.channel || ''),
          version: String(report.browser.version || ''),
        }
      : null,
    launchError: report?.launchError ? redactValue(report.launchError) : null,
    actionWindow: report?.actionWindow
      ? {
          startMs: Math.round(report.actionWindow.startMs || 0),
          endMs: Math.round(report.actionWindow.endMs || 0),
          timedOut: Boolean(report.actionWindow.timedOut),
          clickPerformed: Boolean(report.actionWindow.clickPerformed),
          ...(Number.isFinite(report.actionWindow.clickStartMs)
            ? { clickStartMs: Math.round(report.actionWindow.clickStartMs) }
            : {}),
          ...(Number.isFinite(report.actionWindow.clickEndMs)
            ? { clickEndMs: Math.round(report.actionWindow.clickEndMs) }
            : {}),
        }
      : null,
    clickPerformed: Boolean(report?.clickPerformed),
    domSelection: report?.domSelection ? redactValue(report.domSelection) : null,
    requests: safeRequests,
    correlation: report?.correlation ? redactValue(report.correlation) : null,
    playback: report?.playback ? redactValue(report.playback) : null,
    replays: Array.isArray(report?.replays) ? report.replays.map((r) => redactValue(r)) : [],
    unfinishedReads: Number.isFinite(report?.unfinishedReads) ? report.unfinishedReads : 0,
    warnings: Array.isArray(report?.warnings) ? report.warnings.map((w) => redactValue(String(w))) : [],
  };
}

function getHeader(headers, name) {
  if (!headers) return null;
  if (typeof headers.get === 'function') return headers.get(name);
  const target = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === target) return v;
  }
  return null;
}

/**
 * Bound a direct Playwright `response.body()` / `response.text()` read to
 * small, finished, identity-encoded, allowlisted text/JSON/JS payloads <= 1 MiB.
 * Races against `timeoutMs` and `signal`, tracking late rejections safely.
 */
export async function readBoundedCaptureResponse(
  response,
  {
    maxBytes = MAX_CAPTURE_BYTES,
    timeoutMs = OP_TIMEOUT_MS,
    signal = null,
    finished = true,
    onUnfinished = null,
  } = {},
) {
  const url = typeof response?.url === 'function' ? response.url() : String(response?.url || '');
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== 'https:' || !ALLOWED_CAPTURE_HOSTS.has(parsed.hostname)) {
    return { ok: false, reason: 'DISALLOWED_HOST', needsReplay: false };
  }

  if (!finished) {
    return { ok: false, reason: 'NOT_FINISHED', needsReplay: false };
  }

  const headers = typeof response?.headers === 'function' ? response.headers() : response?.headers || {};
  const contentType = getHeader(headers, 'content-type') || '';
  if (!isEligibleCaptureMime(contentType)) {
    return { ok: false, reason: 'INELIGIBLE_MIME', needsReplay: false };
  }

  const encoding = (getHeader(headers, 'content-encoding') || '').trim().toLowerCase();
  if (encoding && encoding !== 'identity') {
    return { ok: false, reason: 'COMPRESSED_BODY', needsReplay: true };
  }

  const rawLength = getHeader(headers, 'content-length');
  if (rawLength === null || rawLength === undefined || rawLength === '') {
    return { ok: false, reason: 'MISSING_CONTENT_LENGTH', needsReplay: true };
  }
  const declaredLength = Number(rawLength);
  if (!Number.isFinite(declaredLength) || declaredLength < 0) {
    return { ok: false, reason: 'INVALID_CONTENT_LENGTH', needsReplay: true };
  }
  if (declaredLength > maxBytes) {
    return { ok: false, reason: 'HEADER_OVER_1MB', needsReplay: true };
  }

  if (signal?.aborted) {
    return { ok: false, reason: 'ACTION_DEADLINE', needsReplay: false, timedOut: true };
  }

  const readPromise =
    typeof response.body === 'function'
      ? Promise.resolve(response.body()).then((buf) => Buffer.from(buf))
      : Promise.resolve(response.text()).then((txt) => Buffer.from(txt, 'utf8'));

  let settled = false;
  let timer = null;
  let onAbort = null;

  const racePromise = new Promise((resolveRace, rejectRace) => {
    timer = setTimeout(() => {
      rejectRace(Object.assign(new Error('Capture read timeout'), { code: 'READ_TIMEOUT' }));
    }, timeoutMs);
    if (signal) {
      onAbort = () => {
        rejectRace(Object.assign(new Error('Action deadline reached'), { code: 'ACTION_DEADLINE' }));
      };
      signal.addEventListener('abort', onAbort, { once: true });
    }
    readPromise.then(
      (buf) => {
        settled = true;
        resolveRace(buf);
      },
      (err) => {
        settled = true;
        rejectRace(err);
      },
    );
  });

  try {
    const buffer = await racePromise;
    if (buffer.byteLength > maxBytes) {
      return {
        ok: false,
        reason: 'OVER_1MB_LIMIT',
        discardedBytes: buffer.byteLength,
        needsReplay: false,
      };
    }
    const text = buffer.toString('utf8');
    let json = null;
    if (contentType.toLowerCase().includes('json')) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return {
      ok: true,
      byteLength: buffer.byteLength,
      text,
      json,
      needsReplay: false,
    };
  } catch (error) {
    if (!settled) {
      const tracker = onUnfinished?.();
      readPromise.then(
        () => tracker?.resolve?.(),
        () => tracker?.resolve?.(),
      );
    }
    const reason = error?.code === 'ACTION_DEADLINE' ? 'ACTION_DEADLINE' : error?.code === 'READ_TIMEOUT' ? 'READ_TIMEOUT' : 'READ_ERROR';
    return {
      ok: false,
      reason,
      timedOut: reason === 'ACTION_DEADLINE' || reason === 'READ_TIMEOUT',
      needsReplay: false,
    };
  } finally {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
  }
}

/**
 * Perform an explicitly logged, bounded streamed replay of a verified anonymous
 * read-only allowlisted request (for compressed, missing-length, or large bodies).
 */
export async function replayAllowlistedRequest(
  descriptor,
  {
    fetchImpl = globalThis.fetch,
    maxBytes = MAX_CAPTURE_BYTES,
    timeoutMs = OP_TIMEOUT_MS,
    signal = null,
    languages = [],
    vantage = 'local-replay',
  } = {},
) {
  const url = String(descriptor?.url || '');
  const parsed = URL.parse(url);
  if (!parsed || parsed.protocol !== 'https:' || !ALLOWED_CAPTURE_HOSTS.has(parsed.hostname)) {
    return { ok: false, replayed: false, reason: 'DISALLOWED_REPLAY_HOST' };
  }

  const method = String(descriptor?.method || 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    return { ok: false, replayed: false, reason: 'UNSAFE_REPLAY_METHOD' };
  }

  const anonymousHeaders = {
    accept: 'application/json, text/plain, */*',
    'accept-language': 'en-US,en;q=0.9',
    referer: 'https://www.jiosaavn.com/',
  };
  const langCookie = buildLanguageCookie(languages);
  if (langCookie) anonymousHeaders.cookie = langCookie;

  const replayMeta = {
    replayed: true,
    vantage,
    method,
    operation: descriptor?.operation || parsed.searchParams.get('__call') || parsed.pathname,
    publicUrl: sanitizePublicUrl(parsed.href),
    anonymousHeaders: Object.keys(anonymousHeaders),
    languages: [...languages],
    diffsFromOriginal: descriptor?.hadBrowserCookies
      ? ['omitted_browser_cookies', 'anonymous_header_profile']
      : ['anonymous_header_profile'],
  };

  if (signal?.aborted) {
    return { ok: false, ...replayMeta, reason: 'ACTION_DEADLINE' };
  }

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort(new DOMException('Replay operation timed out', 'TimeoutError'));
  }, timeoutMs);
  const onParentAbort = () => controller.abort(signal.reason);
  signal?.addEventListener?.('abort', onParentAbort, { once: true });

  try {
    const response = await fetchImpl(parsed.href, {
      method,
      redirect: 'error',
      headers: anonymousHeaders,
      signal: controller.signal,
    });

    const contentType = response.headers?.get?.('content-type') || '';
    if (!response.body) {
      const text = await response.text();
      const byteLength = Buffer.byteLength(text, 'utf8');
      if (byteLength > maxBytes) {
        return { ok: false, ...replayMeta, status: response.status, reason: 'OVER_1MB_LIMIT', cancelled: true };
      }
      let json = null;
      if (contentType.toLowerCase().includes('json')) {
        try {
          json = JSON.parse(text);
        } catch {
          json = null;
        }
      }
      return { ok: true, ...replayMeta, status: response.status, contentType, byteLength, text, json };
    }

    const reader = response.body.getReader();
    const chunks = [];
    let totalBytes = 0;
    let onAbort = null;
    const abortPromise = new Promise((_, reject) => {
      if (controller.signal.aborted) {
        reject(controller.signal.reason || new DOMException('Aborted', 'AbortError'));
        return;
      }
      onAbort = () => reject(controller.signal.reason || new DOMException('Aborted', 'AbortError'));
      controller.signal.addEventListener('abort', onAbort, { once: true });
    });
    try {
      while (true) {
        const { done, value } = await Promise.race([reader.read(), abortPromise]);
        if (done) break;
        if (!value) continue;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await cancelStreamNonBlocking(reader);
          return {
            ok: false,
            ...replayMeta,
            status: response.status,
            contentType,
            reason: 'OVER_1MB_LIMIT',
            cancelled: true,
          };
        }
        chunks.push(value);
      }
    } catch (readErr) {
      await cancelStreamNonBlocking(reader);
      throw readErr;
    } finally {
      if (onAbort) controller.signal.removeEventListener('abort', onAbort);
      try {
        reader.releaseLock();
      } catch {
        // Ignore if reader already released or cancelled.
      }
    }

    const text = Buffer.concat(
      chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength)),
    ).toString('utf8');
    let json = null;
    if (contentType.toLowerCase().includes('json')) {
      try {
        json = JSON.parse(text);
      } catch {
        json = null;
      }
    }
    return {
      ok: true,
      ...replayMeta,
      status: response.status,
      contentType,
      byteLength: totalBytes,
      text,
      json,
    };
  } catch (error) {
    return {
      ok: false,
      ...replayMeta,
      reason: timedOut ? 'READ_TIMEOUT' : signal?.aborted ? 'ACTION_DEADLINE' : error?.message || 'REPLAY_FAILED',
    };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener?.('abort', onParentAbort);
  }
}

/**
 * Coordinate passive capture within one 20s action window, capping concurrent reads
 * (max 2) and bodies per action (max 8), detaching listeners and counting unfinished reads on deadline.
 */
export function createCaptureCoordinator({
  actionDeadlineMs = ACTION_DEADLINE_MS,
  opTimeoutMs = OP_TIMEOUT_MS,
  maxConcurrentReads = MAX_CONCURRENT_READS,
  maxBodiesPerAction = MAX_BODIES_PER_ACTION,
  now = () => performance.now(),
} = {}) {
  let seq = 0;
  let closed = false;
  let activeReads = 0;
  let bodiesRead = 0;
  let unfinishedReads = 0;
  let deadlineTimedOut = false;
  const actionStartMs = now();
  const controller = new AbortController();
  const eventsByKey = new Map();
  const pendingReads = new Set();
  const readQueue = [];
  const listeners = [];

  const deadlineTimer = setTimeout(() => {
    deadlineTimedOut = true;
    close();
  }, actionDeadlineMs);

  function close() {
    if (closed) return;
    closed = true;
    clearTimeout(deadlineTimer);
    while (readQueue.length > 0) {
      const skipped = readQueue.shift();
      if (!skipped.entry.bodyStatus) {
        skipped.entry.bodyStatus = deadlineTimedOut ? 'ACTION_DEADLINE' : 'CLOSED_SKIPPED';
      }
      skipped.done();
    }
    controller.abort(new DOMException('Action deadline reached', 'TimeoutError'));
    for (const detach of listeners.splice(0)) {
      try {
        detach();
      } catch {
        // Ignore listener detachment failures.
      }
    }
  }

  function registerListener(emitter, eventName, handler) {
    if (!emitter?.on || !emitter?.off) return;
    emitter.on(eventName, handler);
    listeners.push(() => emitter.off(eventName, handler));
  }

  function trackRequest(req) {
    if (closed) return null;
    seq += 1;
    const url = typeof req.url === 'function' ? req.url() : String(req.url || '');
    const parsed = URL.parse(url);
    const key = `req_${seq}`;
    const rawHeaders = typeof req.headers === 'function' ? req.headers() : req.headers || {};
    const requestRange = getHeader(rawHeaders, 'range');
    const purpose = String(getHeader(rawHeaders, 'sec-purpose') || getHeader(rawHeaders, 'purpose') || '').toLowerCase();
    const host = parsed?.hostname || '';
    const rawPathname = parsed?.pathname || '';
    const resourceType = typeof req.resourceType === 'function' ? req.resourceType() : req.resourceType || 'other';
    const isCdnMedia = isSaavnCdnMedia(host, rawPathname, resourceType, null);
    const entry = {
      requestKey: key,
      rawRef: req,
      url,
      host,
      pathname: isCdnMedia ? '[REDACTED_CDN_PATH]' : rawPathname,
      operation: isCdnMedia ? '[REDACTED_CDN_PATH]' : parsed?.searchParams?.get('__call') || rawPathname || '-',
      method: typeof req.method === 'function' ? req.method() : req.method || 'GET',
      resourceType,
      frameSequence: seq,
      initiator: null,
      startMs: now(),
      endMs: null,
      status: null,
      contentType: null,
      contentEncoding: null,
      contentLength: null,
      requestRange: requestRange ? String(requestRange) : null,
      contentRange: null,
      redirectedFrom: null,
      failedReason: null,
      bodyStatus: null,
      byteLength: null,
      json: null,
      text: null,
      needsReplay: false,
      fromCache: false,
      prefetched: purpose.includes('prefetch'),
      hadBrowserCookies: Boolean(getHeader(rawHeaders, 'cookie')),
    };
    eventsByKey.set(req, entry);
    return entry;
  }

  function pumpReadQueue() {
    while (!closed && activeReads < maxConcurrentReads && readQueue.length > 0) {
      if (bodiesRead >= maxBodiesPerAction) {
        while (readQueue.length > 0) {
          const skipped = readQueue.shift();
          skipped.entry.bodyStatus = 'CAP_SKIPPED';
          skipped.done();
        }
        return;
      }
      const item = readQueue.shift();
      activeReads += 1;
      bodiesRead += 1;
      const { req, entry, done } = item;
      let slotHeldByUnfinished = false;

      const releaseSlot = () => {
        activeReads = Math.max(0, activeReads - 1);
        if (!closed) pumpReadQueue();
      };

      const trackUnfinishedSlot = () => {
        slotHeldByUnfinished = true;
        unfinishedReads += 1;
        let released = false;
        return {
          resolve: () => {
            if (released) return;
            released = true;
            unfinishedReads = Math.max(0, unfinishedReads - 1);
            releaseSlot();
          },
        };
      };

      const rawResPromise = Promise.resolve(
        typeof req.response === 'function' ? req.response() : req.responseObj,
      );
      rawResPromise.catch(() => {});

      let resSettled = false;
      rawResPromise.then(
        () => {
          resSettled = true;
        },
        () => {
          resSettled = true;
        },
      );

      let onAbort = null;
      const abortResPromise = new Promise((_, reject) => {
        if (controller.signal.aborted) {
          reject(controller.signal.reason || new DOMException('Action deadline reached', 'TimeoutError'));
          return;
        }
        onAbort = () =>
          reject(controller.signal.reason || new DOMException('Action deadline reached', 'TimeoutError'));
        controller.signal.addEventListener('abort', onAbort, { once: true });
      });

      Promise.race([rawResPromise, abortResPromise])
        .then(async (res) => {
          if (onAbort) controller.signal.removeEventListener('abort', onAbort);
          if (!res || closed) return;
          const result = await readBoundedCaptureResponse(res, {
            timeoutMs: opTimeoutMs,
            signal: controller.signal,
            finished: true,
            onUnfinished: trackUnfinishedSlot,
          });
          entry.bodyStatus = result.ok ? 'CAPTURED' : result.reason;
          entry.byteLength = result.byteLength ?? null;
          entry.json = result.json ?? null;
          entry.text = result.text ?? null;
          entry.needsReplay = Boolean(result.needsReplay);
        })
        .catch(() => {
          if (onAbort) controller.signal.removeEventListener('abort', onAbort);
          if (!resSettled) {
            const tracker = trackUnfinishedSlot();
            rawResPromise.then(
              () => tracker.resolve(),
              () => tracker.resolve(),
            );
            entry.bodyStatus = 'ACTION_DEADLINE';
          } else if (!entry.bodyStatus) {
            entry.bodyStatus = 'READ_ERROR';
          }
        })
        .finally(() => {
          done();
          if (!slotHeldByUnfinished) {
            releaseSlot();
          }
        });
    }
  }

  function attachPage(page) {
    const onRequest = (req) => {
      const entry = trackRequest(req);
      if (!entry) return;
      const prevReq = typeof req.redirectedFrom === 'function' ? req.redirectedFrom() : null;
      if (prevReq && eventsByKey.has(prevReq)) {
        entry.redirectedFrom = eventsByKey.get(prevReq).requestKey;
      }
    };

    const onResponse = (res) => {
      if (closed) return;
      const req = typeof res.request === 'function' ? res.request() : null;
      const entry = (req && eventsByKey.get(req)) || null;
      if (!entry) return;
      entry.status = typeof res.status === 'function' ? res.status() : res.status;
      const headers = typeof res.headers === 'function' ? res.headers() : res.headers || {};
      entry.contentType = getHeader(headers, 'content-type');
      entry.contentEncoding = getHeader(headers, 'content-encoding');
      entry.contentLength = getHeader(headers, 'content-length');
      entry.contentRange = getHeader(headers, 'content-range');
      entry.fromCache = Boolean(typeof res.fromCache === 'function' ? res.fromCache() : res.fromCache);
      if (isSaavnCdnMedia(entry.host, entry.pathname, entry.resourceType, entry.contentType)) {
        entry.pathname = '[REDACTED_CDN_PATH]';
        entry.operation = '[REDACTED_CDN_PATH]';
      }
    };

    const onFinished = (req) => {
      if (closed) return;
      const entry = eventsByKey.get(req);
      if (!entry) return;
      entry.endMs = now();
      if (entry.host === 'aac.saavncdn.com' || isSaavnCdnMedia(entry.host, entry.pathname, entry.resourceType, entry.contentType)) {
        entry.pathname = '[REDACTED_CDN_PATH]';
        entry.operation = '[REDACTED_CDN_PATH]';
        entry.bodyStatus = 'METADATA_ONLY';
        return;
      }
      if (!ALLOWED_CAPTURE_HOSTS.has(entry.host)) {
        entry.bodyStatus = 'DISALLOWED_HOST';
        return;
      }
      if (entry.contentType !== null && !isEligibleCaptureMime(entry.contentType)) {
        entry.bodyStatus = 'INELIGIBLE_MIME';
        return;
      }
      const encoding = (entry.contentEncoding || '').trim().toLowerCase();
      if (encoding && encoding !== 'identity') {
        entry.bodyStatus = 'COMPRESSED_BODY';
        entry.needsReplay = true;
        return;
      }
      if (entry.contentType !== null && (entry.contentLength === null || entry.contentLength === undefined || entry.contentLength === '')) {
        entry.bodyStatus = 'MISSING_CONTENT_LENGTH';
        entry.needsReplay = true;
        return;
      }
      if (entry.contentLength !== null && entry.contentLength !== undefined && entry.contentLength !== '') {
        const declared = Number(entry.contentLength);
        if (!Number.isFinite(declared) || declared < 0) {
          entry.bodyStatus = 'INVALID_CONTENT_LENGTH';
          entry.needsReplay = true;
          return;
        }
        if (declared > MAX_CAPTURE_BYTES) {
          entry.bodyStatus = 'HEADER_OVER_1MB';
          entry.needsReplay = true;
          return;
        }
      }
      if (bodiesRead >= maxBodiesPerAction) {
        entry.bodyStatus = 'CAP_SKIPPED';
        return;
      }

      let done;
      const taskPromise = new Promise((r) => {
        done = r;
      });
      pendingReads.add(taskPromise);
      taskPromise.finally(() => pendingReads.delete(taskPromise));
      readQueue.push({ req, entry, done });
      pumpReadQueue();
    };

    const onFailed = (req) => {
      if (closed) return;
      const entry = eventsByKey.get(req);
      if (!entry) return;
      entry.endMs = now();
      const failure = typeof req.failure === 'function' ? req.failure() : req.failure;
      entry.failedReason = failure?.errorText || 'REQUEST_FAILED';
    };

    registerListener(page, 'request', onRequest);
    registerListener(page, 'response', onResponse);
    registerListener(page, 'requestfinished', onFinished);
    registerListener(page, 'requestfailed', onFailed);
  }

  function snapshot() {
    return {
      actionWindow: { startMs: actionStartMs, endMs: now(), timedOut: deadlineTimedOut },
      events: [...eventsByKey.values()],
      unfinishedReads,
    };
  }

  async function settle() {
    await Promise.allSettled([...pendingReads]);
    const endMs = now();
    close();
    return {
      actionWindow: { startMs: actionStartMs, endMs, timedOut: deadlineTimedOut },
      events: [...eventsByKey.values()],
      unfinishedReads,
    };
  }

  return {
    attachPage,
    settle,
    snapshot,
    close,
    get signal() {
      return controller.signal;
    },
    get closed() {
      return closed;
    },
    get unfinishedReads() {
      return unfinishedReads;
    },
  };
}

function extractCanonicalSlug(rawUrl, expectedType = null) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  if (expectedType) {
    const token = parseShareLinkToken(rawUrl, expectedType);
    if (token) return `${expectedType}:${token}`;
  }
  const parsed = rawUrl.startsWith('/') ? URL.parse(`https://www.jiosaavn.com${rawUrl}`) : URL.parse(rawUrl);
  if (!parsed || parsed.protocol !== 'https:' || !ALLOWED_SLUG_HOSTS.has(parsed.hostname)) return null;
  const directMatch = parsed.pathname.match(/^\/(song|album|artist)\/[^/]+\/([A-Za-z0-9_-]{1,64})\/?$/);
  if (directMatch) {
    if (expectedType && directMatch[1] !== expectedType) return null;
    return `${directMatch[1]}:${directMatch[2]}`;
  }
  const plMatch = parsed.pathname.match(/^\/(?:featured|s\/playlist)\/(?:[^/]+\/)+([A-Za-z0-9_-]{1,64})\/?$/);
  if (plMatch) {
    if (expectedType && expectedType !== 'playlist') return null;
    return `playlist:${plMatch[1]}`;
  }
  return null;
}

function collectCandidateRecords(json, acc = []) {
  if (!json) return acc;
  if (Array.isArray(json)) {
    for (const item of json) collectCandidateRecords(item, acc);
    return acc;
  }
  if (typeof json === 'object') {
    const hasEntityShape =
      (typeof json.id === 'string' && (json.title || json.name || json.perma_url || json.url)) ||
      (typeof json.perma_url === 'string' && (json.title || json.name)) ||
      (typeof json.title === 'string' && (json.subtitle || json.more_info?.artistMap || json.artists));
    if (hasEntityShape) {
      acc.push(json);
    }
    for (const val of Object.values(json)) {
      if (val && typeof val === 'object') collectCandidateRecords(val, acc);
    }
  }
  return acc;
}

function extractArtistsList(record) {
  const names = [];
  const primary = record?.more_info?.artistMap?.primary_artists || record?.artists?.primary;
  if (Array.isArray(primary)) {
    for (const a of primary) {
      if (a?.name) names.push(normalizeText(a.name));
    }
  }
  if (typeof record?.subtitle === 'string') {
    for (const part of record.subtitle.split(',')) {
      if (part.trim()) names.push(normalizeText(part));
    }
  }
  return names;
}

/**
 * Correlate a clicked DOM entity against captured structured JSON responses within the
 * active action window using exact ID -> canonical slug -> title+non-generic artist fallback.
 */
export function correlateCapturedEvents(domSelection, events) {
  const startMs = domSelection?.actionStartMs ?? 0;
  const endMs = domSelection?.actionEndMs ?? Number.POSITIVE_INFINITY;
  const expectedType = domSelection?.type ? String(domSelection.type).toLowerCase() : null;
  const domId = domSelection?.id ? String(domSelection.id).trim() : null;
  const domSlug = domSelection?.url ? extractCanonicalSlug(domSelection.url, expectedType) : null;
  const hasStrongIdentity = Boolean(domId || domSlug);

  const inWindowEvents = (events || []).filter((e) => {
    const t = e?.startMs ?? 0;
    return t >= startMs && t <= endMs && e?.json;
  });

  const idMatches = new Map();
  const slugMatches = new Map();
  const tupleMatches = new Map();

  const domTitle = normalizeText(domSelection?.title);
  const domArtist = normalizeText(domSelection?.artist);

  for (const event of inWindowEvents) {
    const records = collectCandidateRecords(event.json);
    for (const rec of records) {
      const recType = rec?.type ? String(rec.type).toLowerCase() : null;
      if (expectedType && recType && recType !== expectedType) continue;

      const recId = rec?.id ? String(rec.id).trim() : '';
      const recUrl = rec?.perma_url || rec?.url || '';
      const recSlug = extractCanonicalSlug(recUrl, expectedType);
      const mediaPathHashes = collectRecordPathDigests(rec);
      const summary = {
        id: recId || null,
        type: recType,
        name: rec.title || rec.name || '',
        requestKey: event.requestKey || null,
        operation: event.operation || null,
        ...(mediaPathHashes.length > 0 ? { mediaPathHashes } : {}),
      };

      if (domId && recId === domId) {
        idMatches.set(`${recType || 'any'}:${recId}`, summary);
        continue;
      }
      if (domSlug && recSlug === domSlug) {
        const slugKey = recId ? `${recSlug}:${recId}` : `${recSlug}:${normalizeText(summary.name)}`;
        slugMatches.set(slugKey, summary);
        continue;
      }
      if (!hasStrongIdentity && domTitle && !GENERIC_ARTISTS.has(domArtist)) {
        const recTitle = normalizeText(rec.title || rec.name);
        const recArtists = extractArtistsList(rec);
        if (recTitle === domTitle && recArtists.includes(domArtist)) {
          const key = `${recId || recSlug || `${recType || 'any'}:${recTitle}:${normalizeText(rec?.more_info?.album || '')}`}:${domArtist}`;
          tupleMatches.set(key, summary);
        }
      }
    }
  }

  const pickResult = (map, matchType) => {
    const candidates = [...map.values()];
    if (candidates.length === 1) {
      return { status: 'matched', matchType, candidate: candidates[0], candidates };
    }
    if (candidates.length > 1) {
      return { status: 'ambiguous', matchType: null, candidate: null, candidates };
    }
    return null;
  };

  return (
    pickResult(idMatches, 'id') ||
    pickResult(slugMatches, 'slug') ||
    pickResult(tupleMatches, 'title_artist') || {
      status: 'unmatched',
      matchType: null,
      candidate: null,
      candidates: [],
    }
  );
}

function sha256Hex(value) {
  return createHash('sha256').update(String(value)).digest('hex');
}

function extractCdnPathStem(pathname) {
  if (typeof pathname !== 'string' || !pathname) return '';
  return pathname
    .toLowerCase()
    .replace(/_(?:12|48|96|160|320)(?:_p)?\.(?:mp4|m4a|aac|mp3|m3u8|ts|webm|ogg)$/i, '');
}

function extractCdnHashToken(pathname) {
  const stem = extractCdnPathStem(pathname);
  const base = stem.split('/').pop() || '';
  return base.length >= 12 ? base : '';
}

function collectRecordCdnUrls(rec, out = { allowed: new Set(), preview: new Set() }, visited = new Set()) {
  if (!rec || typeof rec !== 'object' || visited.has(rec)) return out;
  visited.add(rec);

  const addAllowed = (raw) => {
    const parsed = validateAllowedCdnUrl(raw);
    if (parsed) out.allowed.add(parsed.pathname.toLowerCase());
  };
  const addPreview = (raw) => {
    if (typeof raw !== 'string' || !raw) return;
    const parsed = URL.parse(raw);
    if (parsed && parsed.protocol === 'https:' && parsed.hostname.endsWith('.saavncdn.com')) {
      out.preview.add(parsed.pathname.toLowerCase());
    }
  };

  const encrypted = rec?.more_info?.encrypted_media_url || rec?.encrypted_media_url;
  if (typeof encrypted === 'string' && encrypted.trim()) {
    const decrypted = decryptMediaUrl(encrypted);
    if (decrypted) addAllowed(decrypted);
    for (const candidate of selectAudioCandidates(rec)) {
      addAllowed(candidate.url);
    }
  }
  if (Array.isArray(rec?.downloadUrl)) {
    for (const entry of rec.downloadUrl) {
      if (entry?.url) addAllowed(entry.url);
    }
  }
  for (const field of [rec?.mediaUrl, rec?.media_url, rec?.more_info?.vlink, rec?.more_info?.media_url]) {
    if (typeof field === 'string') addAllowed(field);
  }
  if (Array.isArray(rec?.mediaUrls)) {
    for (const u of rec.mediaUrls) addAllowed(u);
  }
  for (const previewField of [rec?.more_info?.media_preview_url, rec?.media_preview_url]) {
    if (typeof previewField === 'string') addPreview(previewField);
  }
  if (Array.isArray(rec?.list)) {
    for (const child of rec.list) collectRecordCdnUrls(child, out, visited);
  }
  return out;
}

function collectRecordPathDigests(rec) {
  const urls = collectRecordCdnUrls(rec);
  const digests = new Set();
  for (const pathname of urls.allowed) {
    digests.add(sha256Hex(pathname));
    const stem = extractCdnPathStem(pathname);
    if (stem) digests.add(sha256Hex(stem));
  }
  return [...digests];
}

function extractEntityCdnEvidence({ domSelection, correlation, networkEvents }) {
  const entityIds = new Set();
  const requestKeys = new Set();
  const expectedPathnames = new Set();
  const expectedPathStems = new Set();
  const expectedHashes = new Set();
  const expectedPathDigests = new Set();

  if (correlation?.candidate?.id) entityIds.add(String(correlation.candidate.id).trim());
  if (domSelection?.id) entityIds.add(String(domSelection.id).trim());
  if (correlation?.candidate?.requestKey) requestKeys.add(String(correlation.candidate.requestKey));
  if (Array.isArray(correlation?.candidate?.mediaPathHashes)) {
    for (const h of correlation.candidate.mediaPathHashes) {
      if (typeof h === 'string' && h) expectedPathDigests.add(h);
    }
  }

  const addRecord = (rec) => {
    const urls = collectRecordCdnUrls(rec);
    for (const pathname of urls.allowed) {
      expectedPathnames.add(pathname);
      const stem = extractCdnPathStem(pathname);
      if (stem) expectedPathStems.add(stem);
      const hash = extractCdnHashToken(pathname);
      if (hash) expectedHashes.add(hash);
    }
    for (const pathname of urls.preview) {
      const hash = extractCdnHashToken(pathname);
      if (hash) expectedHashes.add(hash);
    }
  };

  addRecord(domSelection);
  addRecord(correlation?.candidate);

  if (correlation?.status === 'matched' && correlation.candidate) {
    const expectedType = domSelection?.type ? String(domSelection.type).toLowerCase() : null;
    const domSlug = domSelection?.url ? extractCanonicalSlug(domSelection.url, expectedType) : null;
    const candId = correlation.candidate.id ? String(correlation.candidate.id).trim() : '';
    const candName = normalizeText(correlation.candidate.name);

    for (const event of networkEvents || []) {
      if (!event?.json) continue;
      for (const rec of collectCandidateRecords(event.json)) {
        const recId = rec?.id ? String(rec.id).trim() : '';
        const recSlug = extractCanonicalSlug(rec?.perma_url || rec?.url || '', expectedType);
        const matchesId = candId && recId === candId;
        const matchesSlug = domSlug && recSlug === domSlug;
        const matchesKeyAndName =
          !candId &&
          correlation.candidate.requestKey &&
          event.requestKey === correlation.candidate.requestKey &&
          candName &&
          normalizeText(rec?.title || rec?.name) === candName;
        if (matchesId || matchesSlug || matchesKeyAndName) {
          addRecord(rec);
        }
      }
    }
  }

  const hasExpectedMedia =
    expectedPathnames.size > 0 ||
    expectedPathStems.size > 0 ||
    expectedHashes.size > 0 ||
    expectedPathDigests.size > 0;

  return {
    entityIds,
    requestKeys,
    expectedPathnames,
    expectedPathStems,
    expectedHashes,
    expectedPathDigests,
    hasExpectedMedia,
  };
}

function extractMediaSourceProvenanceUrls(mediaState, currentSrc, domSelection = null) {
  const urls = new Set();
  const addUrl = (raw) => {
    const parsed = validateAllowedCdnUrl(raw);
    if (parsed) urls.add(`${parsed.origin}${parsed.pathname.toLowerCase()}`);
  };
  const collectFromEntry = (entry) => {
    if (!entry) return;
    if (typeof entry === 'string') {
      addUrl(entry);
      return;
    }
    if (typeof entry === 'object') {
      if (entry.blobUrl && entry.blobUrl !== currentSrc) return;
      if (typeof entry.segmentUrl === 'string') addUrl(entry.segmentUrl);
      if (typeof entry.url === 'string') addUrl(entry.url);
      for (const listField of [entry.segmentUrls, entry.sourceUrls, entry.urls]) {
        if (Array.isArray(listField)) {
          for (const item of listField) collectFromEntry(item);
        }
      }
    }
  };

  for (const list of [mediaState?.segmentUrls, mediaState?.sourceUrls]) {
    if (Array.isArray(list)) {
      for (const item of list) addUrl(item);
    }
  }
  for (const prov of [mediaState?.mediaSourceProvenance, domSelection?.mediaSourceProvenance]) {
    if (Array.isArray(prov)) {
      for (const item of prov) collectFromEntry(item);
    } else if (prov && typeof prov === 'object') {
      collectFromEntry(prov);
    }
  }
  return urls;
}

/**
 * Correlate media playback strictly to the selected entity's action window / entity
 * correlation and non-cached, non-prefetched `aac.saavncdn.com` network evidence.
 */
export function correlateMediaPlayback(
  mediaState,
  networkEvents,
  actionWindow,
  { domSelection = null, correlation = null } = {},
) {
  const startMs = Math.max(
    actionWindow?.startMs ?? 0,
    domSelection?.actionStartMs ?? 0,
    mediaState?.actionStartMs ?? 0,
  );
  const endMs = Math.min(
    actionWindow?.endMs ?? Number.POSITIVE_INFINITY,
    domSelection?.actionEndMs ?? Number.POSITIVE_INFINITY,
  );
  const currentSrc = String(mediaState?.currentSrc || '');
  if (!currentSrc) {
    return {
      playable: false,
      status: 'unverified',
      isBlob: false,
      reason: 'NO_MEDIA_SRC',
    };
  }

  const isBlob = currentSrc.startsWith('blob:');
  if (domSelection && correlation && correlation.status !== 'matched') {
    return {
      playable: false,
      status: 'inconclusive',
      isBlob,
      reason: 'ENTITY_NOT_CORRELATED',
    };
  }

  const events = Array.isArray(mediaState?.events) ? mediaState.events : [];
  const progressed =
    Number.isFinite(mediaState?.currentTimeEnd) &&
    Number.isFinite(mediaState?.currentTimeStart) &&
    mediaState.currentTimeEnd > mediaState.currentTimeStart;
  const hasPlaybackSignal = events.includes('canplay') && events.includes('playing') && progressed;

  let corrMinStartMs = startMs;
  if (correlation?.candidate?.requestKey) {
    const corrEvent = (networkEvents || []).find((e) => e?.requestKey === correlation.candidate.requestKey);
    if (corrEvent && Number.isFinite(corrEvent.startMs)) {
      corrMinStartMs = Math.max(startMs, corrEvent.startMs);
    }
  }

  const mediaRequests = (networkEvents || []).filter((e) => {
    const t = e?.startMs ?? -1;
    if (t < corrMinStartMs || t > endMs) return false;
    if (e?.fromCache || e?.prefetched) return false;
    const valid = validateAllowedCdnUrl(e?.url || '');
    if (!valid) return false;
    return (e.status === 200 || e.status === 206) && /^audio\//i.test(String(e.contentType || ''));
  });

  if (isBlob) {
    if (mediaRequests.length === 0) {
      return {
        playable: false,
        status: 'inconclusive',
        isBlob: true,
        reason: 'BLOB_WITHOUT_NETWORK_CORROBORATION',
      };
    }

    const evidence = extractEntityCdnEvidence({ domSelection, correlation, networkEvents });
    const provenanceUrls = extractMediaSourceProvenanceUrls(mediaState, currentSrc, domSelection);

    const corroboratedRequests = mediaRequests.filter((e) => {
      const parsedEvent = validateAllowedCdnUrl(e?.url || '');
      if (!parsedEvent) return false;
      const pathname = parsedEvent.pathname.toLowerCase();
      const stem = extractCdnPathStem(pathname);
      const hash = extractCdnHashToken(pathname);
      const pathDigest = sha256Hex(pathname);
      const stemDigest = stem ? sha256Hex(stem) : null;

      const matchesExpectedMedia =
        evidence.expectedPathnames.has(pathname) ||
        (stem && evidence.expectedPathStems.has(stem)) ||
        (hash && evidence.expectedHashes.has(hash)) ||
        evidence.expectedPathDigests.has(pathDigest) ||
        (stemDigest && evidence.expectedPathDigests.has(stemDigest));

      if (matchesExpectedMedia) return true;

      const evEntityId = String(e?.entityId || e?.songId || e?.trackId || '').trim();
      const matchesMetadata =
        (evEntityId && evidence.entityIds.has(evEntityId)) ||
        (e?.entityRequestKey && evidence.requestKeys.has(e.entityRequestKey)) ||
        (e?.parentRequestKey && evidence.requestKeys.has(e.parentRequestKey));

      if (matchesMetadata && !evidence.hasExpectedMedia) return true;

      const matchesProvenance = provenanceUrls.has(`${parsedEvent.origin}${pathname}`);
      if (matchesProvenance && !evidence.hasExpectedMedia) return true;

      return false;
    });

    if (corroboratedRequests.length === 0) {
      return {
        playable: false,
        status: 'inconclusive',
        isBlob: true,
        reason: 'BLOB_WITHOUT_ENTITY_CORROBORATION',
      };
    }

    const distinctPaths = new Set(corroboratedRequests.map((e) => URL.parse(e.url)?.pathname).filter(Boolean));
    if (distinctPaths.size > 1) {
      return {
        playable: false,
        status: 'inconclusive',
        isBlob: true,
        reason: 'AMBIGUOUS_BLOB_CDN_REQUESTS',
      };
    }
    if (!hasPlaybackSignal) {
      return {
        playable: false,
        status: 'inconclusive',
        isBlob: true,
        httpStatus: corroboratedRequests[0].status,
        reason: 'MISSING_PLAYBACK_PROGRESS_EVENTS',
      };
    }
    const primary = corroboratedRequests[0];
    return {
      playable: true,
      status: 'verified',
      isBlob: true,
      host: 'aac.saavncdn.com',
      httpStatus: primary.status,
      contentType: primary.contentType,
      requestRange: primary.requestRange || null,
      contentRange: primary.contentRange || null,
      duration: mediaState?.duration ?? null,
      isPreview: Boolean(mediaState?.duration && mediaState.duration <= 35),
    };
  }

  const parsedSrc = validateAllowedCdnUrl(currentSrc);
  if (!parsedSrc) {
    return {
      playable: false,
      status: 'unverified',
      isBlob: false,
      reason: 'DISALLOWED_OR_NON_CDN_SRC',
    };
  }

  const matchingEvent =
    mediaRequests.find((e) => {
      const parsedEvent = validateAllowedCdnUrl(e?.url || '');
      if (!parsedEvent) return false;
      if (parsedEvent.href === parsedSrc.href) return true;
      if (parsedEvent.origin === parsedSrc.origin && parsedEvent.pathname === parsedSrc.pathname) {
        return !parsedSrc.search || parsedSrc.search === parsedEvent.search;
      }
      return false;
    }) || null;

  if (!matchingEvent) {
    return {
      playable: false,
      status: 'unverified',
      isBlob: false,
      reason: mediaRequests.length > 0 ? 'UNRELATED_CDN_REQUEST' : 'NO_ACTION_WINDOW_CDN_REQUEST',
    };
  }

  if (!hasPlaybackSignal) {
    return {
      playable: false,
      status: 'inconclusive',
      isBlob: false,
      httpStatus: matchingEvent.status,
      reason: 'MISSING_PLAYBACK_PROGRESS_EVENTS',
    };
  }

  return {
    playable: true,
    status: 'verified',
    isBlob: false,
    host: 'aac.saavncdn.com',
    httpStatus: matchingEvent.status,
    contentType: matchingEvent.contentType,
    requestRange: matchingEvent.requestRange || null,
    contentRange: matchingEvent.contentRange || null,
    duration: mediaState?.duration ?? null,
    isPreview: Boolean(mediaState?.duration && mediaState.duration <= 35),
  };
}

/** Backwards-compatible alias for `correlateMediaPlayback`. */
export function classifyStreamPlayback(mediaState, networkEvents, actionWindow, options) {
  return correlateMediaPlayback(mediaState, networkEvents, actionWindow, options);
}

function hasChallengeResponse(events, htmlSnippet = '') {
  const sample = String(htmlSnippet || '').toLowerCase();
  if (CHALLENGE_BODY_MARKERS.some((m) => sample.includes(m))) return true;
  return events.some(
    (e) =>
      e.resourceType === 'document' &&
      (e.status === 403 || e.status === 429) &&
      (e.host === 'www.jiosaavn.com' || e.host === 'jiosaavn.com'),
  );
}

async function launchIsolatedBrowser(playwright) {
  const attempts = [];
  const candidates = [
    { label: 'chrome', options: { headless: true, channel: 'chrome' } },
    { label: 'msedge', options: { headless: true, channel: 'msedge' } },
    { label: 'chromium', options: { headless: true } },
  ];
  const executablePath =
    typeof playwright.chromium?.executablePath === 'function' ? playwright.chromium.executablePath() : null;

  for (const candidate of candidates) {
    try {
      const browser = await playwright.chromium.launch(candidate.options);
      const version = typeof browser.version === 'function' ? browser.version() : 'unknown';
      return { ok: true, browser, channel: candidate.label, version, executablePath };
    } catch (error) {
      attempts.push({
        channel: candidate.label,
        executablePath,
        error: String(error?.message || error).split('\n')[0],
      });
    }
  }
  return { ok: false, attempts, executablePath };
}

const DEFAULT_CANDIDATE_SELECTOR =
  '[data-song-id], [data-id], a[href*="/song/"], a[href*="/album/"], a[href*="/playlist/"], a[href*="/featured/"]';
const DEFAULT_SEARCH_INPUT_SELECTOR = 'input[type="search"], input[placeholder*="Search" i], input[name="q"]';

function extractDomSelectionFromElement(el) {
  if (!el) return null;
  const linkEl = el.tagName === 'A' ? el : el.querySelector?.('a[href]') || null;
  const href = linkEl?.href || linkEl?.getAttribute?.('href') || el.getAttribute?.('data-url') || null;
  const id =
    el.dataset?.songId ||
    el.dataset?.id ||
    el.getAttribute?.('data-song-id') ||
    el.getAttribute?.('data-id') ||
    null;
  let type = el.dataset?.type || el.getAttribute?.('data-type') || null;
  if (!type && typeof href === 'string') {
    if (href.includes('/song/')) type = 'song';
    else if (href.includes('/album/')) type = 'album';
    else if (href.includes('/playlist/') || href.includes('/featured/')) type = 'playlist';
  }
  const title =
    el.dataset?.title ||
    el.getAttribute?.('data-title') ||
    el.querySelector?.('[data-title], .title, h3, h4')?.textContent?.trim() ||
    linkEl?.textContent?.trim() ||
    el.textContent?.trim() ||
    '';
  const artist =
    el.dataset?.artist ||
    el.getAttribute?.('data-artist') ||
    el.querySelector?.('[data-artist], .artist, .subtitle')?.textContent?.trim() ||
    '';

  return id || href || title ? { id, type, url: href, title, artist } : null;
}

async function evaluateCaptureDomState(
  page,
  candidateSelector = DEFAULT_CANDIDATE_SELECTOR,
  { mediaOnly = false } = {},
) {
  if (typeof page?.evaluate !== 'function') return null;
  return page
    .evaluate(
      (arg) => {
        const sel = typeof arg === 'string' ? arg : arg?.selector;
        const onlyMedia = typeof arg === 'object' && arg !== null ? Boolean(arg.mediaOnly) : false;
        const state = window.__m14uMediaState || null;
        const mediaEl = document.querySelector?.('audio, video') || null;
        const mediaSourceProvenance = Array.isArray(state?.mediaSourceProvenance)
          ? state.mediaSourceProvenance.filter(
              (entry) =>
                entry &&
                typeof entry === 'object' &&
                typeof entry.blobUrl === 'string' &&
                ((Array.isArray(entry.sourceUrls) && entry.sourceUrls.length > 0) ||
                  (Array.isArray(entry.segmentUrls) && entry.segmentUrls.length > 0)),
            )
          : [];
        const media =
          state || mediaEl
            ? {
                currentSrc: String(mediaEl?.currentSrc || mediaEl?.src || state?.currentSrc || ''),
                events: Array.isArray(state?.events) ? state.events : [],
                currentTimeStart: Number.isFinite(state?.currentTimeStart)
                  ? state.currentTimeStart
                  : Number.isFinite(mediaEl?.currentTime)
                    ? mediaEl.currentTime
                    : null,
                currentTimeEnd: Number.isFinite(state?.currentTimeEnd)
                  ? state.currentTimeEnd
                  : Number.isFinite(mediaEl?.currentTime)
                    ? mediaEl.currentTime
                    : null,
                duration: Number.isFinite(mediaEl?.duration)
                  ? mediaEl.duration
                  : Number.isFinite(state?.duration)
                    ? state.duration
                    : null,
                ...(mediaSourceProvenance.length > 0 ? { mediaSourceProvenance } : {}),
              }
            : null;

        if (onlyMedia) {
          return { mediaState: media };
        }

        const el =
          document.querySelector?.(
            sel || '[data-song-id], [data-id], a[href*="/song/"], a[href*="/album/"], a[href*="/playlist/"], a[href*="/featured/"]',
          ) || null;

        if (window.__m14uDomSelection) {
          const selection =
            mediaSourceProvenance.length > 0 &&
            typeof window.__m14uDomSelection === 'object' &&
            !window.__m14uDomSelection.mediaSourceProvenance
              ? { ...window.__m14uDomSelection, mediaSourceProvenance }
              : window.__m14uDomSelection;
          return { domSelection: selection, mediaState: media, hasCandidate: Boolean(el) };
        }

        if (!el) return { domSelection: null, mediaState: media, hasCandidate: false };

        const linkEl = el.tagName === 'A' ? el : el.querySelector?.('a[href]') || null;
        const href = linkEl?.href || linkEl?.getAttribute?.('href') || el.getAttribute?.('data-url') || null;
        const id =
          el.dataset?.songId ||
          el.dataset?.id ||
          el.getAttribute?.('data-song-id') ||
          el.getAttribute?.('data-id') ||
          null;
        let type = el.dataset?.type || el.getAttribute?.('data-type') || null;
        if (!type && typeof href === 'string') {
          if (href.includes('/song/')) type = 'song';
          else if (href.includes('/album/')) type = 'album';
          else if (href.includes('/playlist/') || href.includes('/featured/')) type = 'playlist';
        }
        const title =
          el.dataset?.title ||
          el.getAttribute?.('data-title') ||
          el.querySelector?.('[data-title], .title, h3, h4')?.textContent?.trim() ||
          linkEl?.textContent?.trim() ||
          el.textContent?.trim() ||
          '';
        const artist =
          el.dataset?.artist ||
          el.getAttribute?.('data-artist') ||
          el.querySelector?.('[data-artist], .artist, .subtitle')?.textContent?.trim() ||
          '';

        return {
          hasCandidate: true,
          domSelection:
            id || href || title
              ? {
                  id,
                  type,
                  url: href,
                  title,
                  artist,
                  ...(mediaSourceProvenance.length > 0 ? { mediaSourceProvenance } : {}),
                }
              : null,
          mediaState: media,
        };
      },
      mediaOnly ? { selector: candidateSelector, mediaOnly: true } : candidateSelector,
    )
    .catch(() => null);
}

async function tryFallbackSearch(page, { searchInputSelector, query, timeoutMs }) {
  if (typeof page.locator === 'function') {
    const input = page.locator(searchInputSelector).first();
    const count = typeof input.count === 'function' ? await input.count().catch(() => 0) : 0;
    if (count > 0 && typeof input.fill === 'function') {
      await input.fill(query, { timeout: timeoutMs });
      if (typeof input.press === 'function') {
        await input.press('Enter', { timeout: timeoutMs });
      }
      return true;
    }
    return false;
  }
  if (typeof page.fill === 'function' && typeof page.evaluate === 'function') {
    const hasInput = await page
      .evaluate((sel) => Boolean(document.querySelector?.(sel)), searchInputSelector)
      .catch(() => false);
    if (!hasInput) return false;
    await page.fill(searchInputSelector, query, { timeout: timeoutMs });
    if (typeof page.press === 'function') {
      await page.press(searchInputSelector, 'Enter', { timeout: timeoutMs });
    }
    return true;
  }
  return false;
}

function buildCaptureReport({
  targetUrl,
  launch,
  settled,
  domSelection,
  mediaState,
  challenge,
  replays,
  clickPerformed,
  clickStartMs,
  clickEndMs,
  extraWarnings = [],
}) {
  const mediaSourceProvenance =
    Array.isArray(mediaState?.mediaSourceProvenance) && mediaState.mediaSourceProvenance.length > 0
      ? mediaState.mediaSourceProvenance
      : Array.isArray(domSelection?.mediaSourceProvenance) && domSelection.mediaSourceProvenance.length > 0
        ? domSelection.mediaSourceProvenance
        : [];

  const effectiveStartMs =
    clickPerformed && Number.isFinite(clickStartMs) ? clickStartMs : settled.actionWindow.startMs;
  const effectiveEndMs =
    clickPerformed && Number.isFinite(clickEndMs) ? clickEndMs : settled.actionWindow.endMs;

  const normalizedDomSelection =
    !challenge && domSelection
      ? {
          ...domSelection,
          ...(mediaSourceProvenance.length > 0 ? { mediaSourceProvenance } : {}),
          actionStartMs: effectiveStartMs,
          actionEndMs: effectiveEndMs,
        }
      : null;

  const correlation = normalizedDomSelection
    ? correlateCapturedEvents(normalizedDomSelection, settled.events)
    : null;

  const effectiveActionWindow = {
    ...settled.actionWindow,
    clickPerformed: Boolean(clickPerformed),
    ...(Number.isFinite(clickStartMs) ? { clickStartMs } : {}),
    ...(Number.isFinite(clickEndMs) ? { clickEndMs } : {}),
  };

  const playbackMediaState =
    !challenge && mediaState
      ? {
          ...mediaState,
          ...(mediaSourceProvenance.length > 0 && !mediaState.mediaSourceProvenance ? { mediaSourceProvenance } : {}),
          ...(clickPerformed && Number.isFinite(clickStartMs) ? { actionStartMs: clickStartMs } : {}),
        }
      : null;

  const playback = playbackMediaState && (!clickPerformed || normalizedDomSelection)
    ? correlateMediaPlayback(playbackMediaState, settled.events, effectiveActionWindow, {
        domSelection: normalizedDomSelection,
        correlation,
      })
    : null;

  const warnings = [...extraWarnings];
  if (challenge) {
    warnings.push('Challenge/WAF/Akamai 403 observed; stopped capture and closed anonymous session. Use manual visible DevTools.');
  } else if (clickPerformed && !normalizedDomSelection) {
    warnings.push('The clicked element yielded no entity identity. Click correlation and playback are unavailable.');
  } else if (!clickPerformed) {
    warnings.push('No clickable candidate interacted with (clickPerformed=false); correlation reflects navigation-only window.');
  }

  return redactCaptureReport({
    mode: 'capture',
    targetUrl,
    exitCode: challenge ? 4 : 0,
    challengeDetected: challenge,
    clickPerformed: Boolean(clickPerformed),
    browser: { channel: launch.channel, version: launch.version },
    actionWindow: effectiveActionWindow,
    domSelection: normalizedDomSelection,
    requests: settled.events,
    correlation,
    playback,
    replays,
    unfinishedReads: settled.unfinishedReads,
    warnings,
  });
}

/** Run isolated anonymous Playwright capture against a public target URL. */
export async function runLiveCapture({
  targetUrl = 'https://www.jiosaavn.com/',
  actionDeadlineMs = ACTION_DEADLINE_MS,
  watchdogTimeoutMs = actionDeadlineMs + 5000,
  fetchImpl = globalThis.fetch,
  playwrightImpl = null,
  onWatchdogTimeout = null,
  onReport = null,
  clickSelector = null,
  searchQuery = null,
  now = () => performance.now(),
} = {}) {
  let reportEmitted = false;
  let reportBuilt = false;
  let lastEmitPromise = Promise.resolve();
  const emitReportOnce = (report) => {
    if (reportEmitted || !report) return lastEmitPromise;
    reportEmitted = true;
    if (typeof onReport === 'function') {
      lastEmitPromise = Promise.resolve(onReport(report)).catch(() => {});
    }
    return lastEmitPromise;
  };

  let playwright = playwrightImpl;
  if (!playwright) {
    try {
      playwright = await import('playwright');
    } catch (error) {
      const errReport = redactCaptureReport({
        mode: 'capture',
        targetUrl,
        exitCode: 4,
        clickPerformed: false,
        launchError: {
          stage: 'playwright_import',
          message: error?.message || 'Playwright package not installed under jiosaavn/scripts/',
          bootstrap: 'npm --prefix jiosaavn/scripts ci --ignore-scripts',
          escalation: 'See docs/playwright-cli-skill.md#4-manual-visible-devtools-capture--offline-har-sanitization',
        },
      });
      await emitReportOnce(errReport);
      return errReport;
    }
  }

  const launch = await launchIsolatedBrowser(playwright);
  if (!launch.ok) {
    const errReport = redactCaptureReport({
      mode: 'capture',
      targetUrl,
      exitCode: 4,
      clickPerformed: false,
      launchError: {
        stage: 'browser_launch',
        executablePath: launch.executablePath,
        attempts: launch.attempts,
        escalation: 'See docs/playwright-cli-skill.md#4-manual-visible-devtools-capture--offline-har-sanitization',
      },
    });
    await emitReportOnce(errReport);
    return errReport;
  }

  let resolveWatchdog;
  const watchdogPromise = new Promise((resolve) => {
    resolveWatchdog = resolve;
  });

  let coordinator = null;
  let navStatus = null;
  let bodySnippet = '';
  let domSelection = null;
  let mediaState = null;
  let clickPerformed = false;
  let clickStartMs = null;
  let clickEndMs = null;
  const replays = [];
  let challenge = false;

  const watchdog = setTimeout(async () => {
    if (!reportEmitted) {
      const snap = coordinator?.snapshot?.() || {
        actionWindow: { startMs: 0, endMs: now(), timedOut: true },
        events: [],
        unfinishedReads: 0,
      };
      const partialChallenge = challenge || hasChallengeResponse(snap.events, bodySnippet) || navStatus === 403;
      const partial = buildCaptureReport({
        targetUrl,
        launch,
        settled: snap,
        domSelection,
        mediaState,
        challenge: partialChallenge,
        replays,
        clickPerformed,
        clickStartMs,
        clickEndMs,
        extraWarnings: ['Watchdog fired during stalled browser capture; emitting partial redacted report.'],
      });
      await emitReportOnce(partial);
    } else {
      await lastEmitPromise;
    }
    resolveWatchdog();
    if (typeof onWatchdogTimeout === 'function') {
      onWatchdogTimeout();
    } else if (!reportBuilt) {
      console.error('Watchdog terminated stalled browser capture');
      process.exit(4);
    } else {
      console.error('Watchdog terminated stalled browser capture teardown');
      setTimeout(() => process.exit(4), 100).unref?.();
    }
  }, watchdogTimeoutMs);
  watchdog.unref?.();

  let context = null;
  try {
    context = await launch.browser.newContext();
    const page = await context.newPage();
    coordinator = createCaptureCoordinator({ actionDeadlineMs, now });
    coordinator.attachPage(page);

    if (typeof page.addInitScript === 'function') {
      await page
        .addInitScript(() => {
          const MAX_PROVENANCE_ENTRIES = 20;
          const MAX_RECENT_URLS = 32;
          const state = {
            currentSrc: '',
            events: [],
            currentTimeStart: null,
            currentTimeEnd: null,
            duration: null,
            mediaSourceProvenance: [],
          };
          window.__m14uMediaState = state;
          const recordMedia = (el, eventName) => {
            if (!el || typeof el !== 'object') return;
            if (eventName && !state.events.includes(eventName)) state.events.push(eventName);
            if (typeof el.currentSrc === 'string' && el.currentSrc) state.currentSrc = el.currentSrc;
            else if (typeof el.src === 'string' && el.src) state.currentSrc = el.src;
            if (Number.isFinite(el.currentTime)) {
              if (state.currentTimeStart === null) state.currentTimeStart = el.currentTime;
              state.currentTimeEnd = el.currentTime;
            }
            if (Number.isFinite(el.duration)) state.duration = el.duration;
          };
          for (const ev of ['canplay', 'playing', 'timeupdate']) {
            document.addEventListener(ev, (e) => recordMedia(e.target, ev), true);
          }

          const toAllowedMediaUrl = (raw) => {
            try {
              const parsed = new URL(String(raw || ''), window.location?.href);
              if (parsed.protocol !== 'https:') return null;
              const host = parsed.hostname.toLowerCase();
              if (host === 'aac.saavncdn.com') {
                return `${parsed.origin}${parsed.pathname}`;
              }
              if (
                (host === 'saavncdn.com' || host.endsWith('.saavncdn.com')) &&
                (host.startsWith('aac') || /\.(?:mp4|m4a|aac|mp3|m3u8|ts|webm|ogg)$/i.test(parsed.pathname))
              ) {
                return `${parsed.origin}${parsed.pathname}`;
              }
              return null;
            } catch {
              return null;
            }
          };

          const pushUnique = (arr, val, cap = MAX_RECENT_URLS) => {
            if (!val || arr.includes(val)) return;
            if (arr.length >= cap) arr.shift();
            arr.push(val);
          };

          const recentMediaUrls = [];
          const objectToUrl = typeof WeakMap === 'function' ? new WeakMap() : null;
          const responseToUrl = typeof WeakMap === 'function' ? new WeakMap() : null;
          const xhrToUrl = typeof WeakMap === 'function' ? new WeakMap() : null;
          const sourceBufferToMs = typeof WeakMap === 'function' ? new WeakMap() : null;
          const msToSegments = typeof WeakMap === 'function' ? new WeakMap() : null;
          const msToEntry = typeof WeakMap === 'function' ? new WeakMap() : null;

          const addRecentMediaUrl = (raw) => {
            const allowed = toAllowedMediaUrl(raw);
            if (!allowed) return null;
            pushUnique(recentMediaUrls, allowed, MAX_RECENT_URLS);
            return allowed;
          };

          const ensureProvenanceEntry = (blobUrl) => {
            let entry = state.mediaSourceProvenance.find((e) => e.blobUrl === blobUrl);
            if (!entry) {
              entry = { blobUrl, sourceUrls: [], segmentUrls: [] };
              if (state.mediaSourceProvenance.length >= MAX_PROVENANCE_ENTRIES) {
                state.mediaSourceProvenance.shift();
              }
              state.mediaSourceProvenance.push(entry);
            }
            return entry;
          };

          const recordMsSegment = (ms, url) => {
            if (!ms || !url) return;
            if (msToSegments) {
              let segs = msToSegments.get(ms);
              if (!segs) {
                segs = [];
                msToSegments.set(ms, segs);
              }
              pushUnique(segs, url, MAX_RECENT_URLS);
            }
            const entry = msToEntry?.get(ms);
            if (entry) {
              pushUnique(entry.segmentUrls, url, MAX_RECENT_URLS);
              pushUnique(entry.sourceUrls, url, MAX_RECENT_URLS);
            }
          };

          const tapBodyPromise = (promise, url) => {
            if (!url || !promise || typeof promise.then !== 'function') return promise;
            promise.then(
              (val) => {
                if (val && typeof val === 'object') objectToUrl?.set(val, url);
              },
              () => {},
            );
            return promise;
          };

          try {
            if (typeof Response !== 'undefined' && Response?.prototype) {
              for (const method of ['arrayBuffer', 'blob']) {
                const origMethod = Response.prototype[method];
                if (typeof origMethod === 'function') {
                  Response.prototype[method] = function wrappedResponseBody() {
                    const url = responseToUrl?.get(this) || null;
                    return tapBodyPromise(origMethod.apply(this, arguments), url);
                  };
                }
              }
            }
          } catch {}

          try {
            if (typeof window.fetch === 'function') {
              const origFetch = window.fetch;
              window.fetch = function wrappedFetch(input) {
                const reqUrl = typeof input === 'string' ? input : input?.url;
                const initialAllowed = addRecentMediaUrl(reqUrl);
                const p = origFetch.apply(this, arguments);
                if (p && typeof p.then === 'function') {
                  p.then(
                    (res) => {
                      try {
                        const finalAllowed = addRecentMediaUrl(res?.url) || initialAllowed;
                        if (!finalAllowed || !res || typeof res !== 'object') return;
                        if (typeof Response !== 'undefined' && res instanceof Response) {
                          responseToUrl?.set(res, finalAllowed);
                        } else {
                          for (const method of ['arrayBuffer', 'blob']) {
                            const origMethod = res[method];
                            if (typeof origMethod === 'function') {
                              res[method] = function wrappedMockBody() {
                                return tapBodyPromise(origMethod.apply(this, arguments), finalAllowed);
                              };
                            }
                          }
                        }
                      } catch {}
                    },
                    () => {},
                  );
                }
                return p;
              };
            }
          } catch {}

          try {
            if (typeof XMLHttpRequest !== 'undefined' && XMLHttpRequest?.prototype) {
              const origOpen = XMLHttpRequest.prototype.open;
              const origSend = XMLHttpRequest.prototype.send;
              if (typeof origOpen === 'function') {
                XMLHttpRequest.prototype.open = function wrappedOpen(method, url) {
                  try {
                    if (xhrToUrl && typeof url === 'string') xhrToUrl.set(this, url);
                  } catch {}
                  return origOpen.apply(this, arguments);
                };
              }
              if (typeof origSend === 'function') {
                XMLHttpRequest.prototype.send = function wrappedSend() {
                  try {
                    const openedUrl = xhrToUrl?.get(this);
                    if (openedUrl) addRecentMediaUrl(openedUrl);
                    if (typeof this.addEventListener === 'function') {
                      this.addEventListener(
                        'loadend',
                        () => {
                          try {
                            const finalAllowed = addRecentMediaUrl(this.responseURL) || addRecentMediaUrl(openedUrl);
                            if (finalAllowed && this.response && typeof this.response === 'object') {
                              objectToUrl?.set(this.response, finalAllowed);
                            }
                          } catch {}
                        },
                        { once: true },
                      );
                    }
                  } catch {}
                  return origSend.apply(this, arguments);
                };
              }
            }
          } catch {}

          const recordAppend = (sb, data) => {
            try {
              const ms = sourceBufferToMs?.get(sb) || null;
              if (!ms) return;
              const buf = data && typeof data === 'object' ? (ArrayBuffer.isView(data) ? data.buffer : data) : null;
              const matchedUrl =
                (data && typeof data === 'object' && objectToUrl?.get(data)) ||
                (buf && typeof buf === 'object' && objectToUrl?.get(buf)) ||
                null;
              if (matchedUrl) recordMsSegment(ms, matchedUrl);
            } catch {}
          };

          let protoAppendWrapped = false;
          try {
            if (
              typeof SourceBuffer !== 'undefined' &&
              SourceBuffer?.prototype &&
              typeof SourceBuffer.prototype.appendBuffer === 'function'
            ) {
              const origAppendBuffer = SourceBuffer.prototype.appendBuffer;
              SourceBuffer.prototype.appendBuffer = function wrappedAppendBuffer(data) {
                recordAppend(this, data);
                return origAppendBuffer.apply(this, arguments);
              };
              protoAppendWrapped = true;
            }
          } catch {}

          try {
            if (
              typeof MediaSource !== 'undefined' &&
              MediaSource?.prototype &&
              typeof MediaSource.prototype.addSourceBuffer === 'function'
            ) {
              const origAddSourceBuffer = MediaSource.prototype.addSourceBuffer;
              MediaSource.prototype.addSourceBuffer = function wrappedAddSourceBuffer() {
                const sb = origAddSourceBuffer.apply(this, arguments);
                try {
                  if (sb && typeof sb === 'object') {
                    sourceBufferToMs?.set(sb, this);
                    if (!protoAppendWrapped && typeof sb.appendBuffer === 'function') {
                      const origSbAppend = sb.appendBuffer;
                      sb.appendBuffer = function wrappedInstanceAppend(data) {
                        recordAppend(this, data);
                        return origSbAppend.apply(this, arguments);
                      };
                    }
                  }
                } catch {}
                return sb;
              };
            }
          } catch {}

          try {
            if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
              const origCreateObjectURL = URL.createObjectURL;
              URL.createObjectURL = function wrappedCreateObjectURL(obj) {
                const blobUrl = origCreateObjectURL.apply(this, arguments);
                try {
                  if (typeof blobUrl === 'string' && blobUrl.startsWith('blob:') && obj && typeof obj === 'object') {
                    const isMs =
                      (typeof MediaSource !== 'undefined' && obj instanceof MediaSource) ||
                      typeof obj.addSourceBuffer === 'function';
                    const directUrl = objectToUrl?.get(obj) || null;
                    if (isMs) {
                      const entry = ensureProvenanceEntry(blobUrl);
                      msToEntry?.set(obj, entry);
                      const existingSegs = msToSegments?.get(obj);
                      if (Array.isArray(existingSegs)) {
                        for (const u of existingSegs) {
                          pushUnique(entry.segmentUrls, u, MAX_RECENT_URLS);
                          pushUnique(entry.sourceUrls, u, MAX_RECENT_URLS);
                        }
                      }
                    } else if (directUrl) {
                      const entry = ensureProvenanceEntry(blobUrl);
                      pushUnique(entry.sourceUrls, directUrl, MAX_RECENT_URLS);
                    }
                  }
                } catch {}
                return blobUrl;
              };
            }
          } catch {}
        })
        .catch(() => {});
    }

    const deadlineEndMs = now() + actionDeadlineMs;
    const targetSelector = clickSelector || DEFAULT_CANDIDATE_SELECTOR;
    try {
      const resp = await page.goto(targetUrl, { waitUntil: 'domcontentloaded', timeout: actionDeadlineMs });
      navStatus = resp?.status?.() ?? null;
      bodySnippet = await page.evaluate(() => document.body?.innerText?.slice(0, 512) || '').catch(() => '');

      const preliminaryChallenge =
        navStatus === 403 || CHALLENGE_BODY_MARKERS.some((m) => String(bodySnippet || '').toLowerCase().includes(m));
      if (!preliminaryChallenge && !coordinator.closed) {
        const preEval = await evaluateCaptureDomState(page, targetSelector);
        if (preEval && typeof preEval === 'object') {
          domSelection = preEval.domSelection ?? null;
          mediaState = preEval.mediaState ?? null;
        }

        const tryClickCandidate = async () => {
          const remainingMs = Math.max(0, deadlineEndMs - now());
          if (remainingMs <= 50) return false;
          const clickTimeout = Math.min(OP_TIMEOUT_MS, remainingMs);
          const loc = page.locator?.(targetSelector).first();
          if (typeof loc?.elementHandle !== 'function') return false;
          if (typeof loc.count === 'function' && await loc.count() === 0) return false;
          const handle = await loc.elementHandle({ timeout: clickTimeout });
          if (!handle) return false;
          try {
            const clickedSelection = await handle.evaluate(extractDomSelectionFromElement).catch(() => null);
            if (coordinator.closed) return false;
            clickStartMs = now();
            await handle.click({ timeout: clickTimeout });
            domSelection = clickedSelection;
            return true;
          } finally {
            await handle.dispose?.().catch(() => {});
          }
        };

        clickPerformed = await tryClickCandidate().catch(() => {
          clickStartMs = null;
          return false;
        });

        if (!clickPerformed && !coordinator.closed) {
          const remainingMs = Math.max(0, deadlineEndMs - now());
          if (remainingMs > 100) {
            const didSearch = await tryFallbackSearch(page, {
              searchInputSelector: DEFAULT_SEARCH_INPUT_SELECTOR,
              query: searchQuery || 'tum hi ho',
              timeoutMs: Math.min(OP_TIMEOUT_MS, remainingMs),
            }).catch(() => false);
            if (didSearch) {
              if (typeof page.waitForTimeout === 'function') {
                await page.waitForTimeout(Math.min(500, Math.max(0, deadlineEndMs - now()))).catch(() => {});
              }
              clickPerformed = await tryClickCandidate().catch(() => {
                clickStartMs = null;
                return false;
              });
            }
          }
        }

        if (clickPerformed) {
          if (typeof page.waitForTimeout === 'function') {
            await page.waitForTimeout(Math.min(1000, Math.max(0, deadlineEndMs - now()))).catch(() => {});
          }
          clickEndMs = now();
          const postEval = await evaluateCaptureDomState(page, targetSelector, { mediaOnly: true });
          if (postEval && typeof postEval === 'object' && postEval.mediaState !== undefined) {
            mediaState = postEval.mediaState;
          }
        }
      }
    } catch {
      // Partial navigation results are still settled and emitted below.
    }

    const settled = await coordinator.settle();
    challenge = hasChallengeResponse(settled.events, bodySnippet) || navStatus === 403;

    const previewSelection =
      !challenge && domSelection
        ? {
            ...domSelection,
            actionStartMs:
              clickPerformed && Number.isFinite(clickStartMs) ? clickStartMs : settled.actionWindow.startMs,
            actionEndMs:
              clickPerformed && Number.isFinite(clickEndMs) ? clickEndMs : settled.actionWindow.endMs,
          }
        : null;

    if (!challenge && !settled.actionWindow.timedOut) {
      const replayCandidates = settled.events
        .filter((e) => e.needsReplay && (e.method === 'GET' || e.method === 'HEAD') && ALLOWED_CAPTURE_HOSTS.has(e.host))
        .slice(0, 4);
      for (const candidate of replayCandidates) {
        const replayed = await replayAllowlistedRequest(candidate, {
          fetchImpl,
          timeoutMs: OP_TIMEOUT_MS,
          vantage: 'local-replay',
        });
        if (
          replayed.ok &&
          (String(replayed.contentType || '').toLowerCase().includes('text/html') ||
            CHALLENGE_BODY_MARKERS.some((m) => String(replayed.text || '').toLowerCase().includes(m)))
        ) {
          challenge = true;
        }
        replays.push({
          requestKey: candidate.requestKey,
          source: 'streamed-replay',
          startMs: candidate.startMs,
          ok: replayed.ok,
          replayed: replayed.replayed,
          vantage: replayed.vantage,
          method: replayed.method,
          operation: replayed.operation,
          publicUrl: replayed.publicUrl,
          status: replayed.status ?? null,
          contentType: replayed.contentType ?? null,
          byteLength: replayed.byteLength ?? null,
          reason: replayed.reason ?? null,
          diffsFromOriginal: replayed.diffsFromOriginal || [],
          ...(replayed.ok && replayed.json && previewSelection
            ? {
                corroboration: correlateCapturedEvents(previewSelection, [
                  {
                    requestKey: candidate.requestKey,
                    operation: candidate.operation,
                    startMs: candidate.startMs,
                    json: replayed.json,
                  },
                ]),
              }
            : {}),
        });
        if (challenge) break;
      }
    }

    const report = buildCaptureReport({
      targetUrl,
      launch,
      settled,
      domSelection,
      mediaState,
      challenge,
      replays,
      clickPerformed,
      clickStartMs,
      clickEndMs,
    });
    reportBuilt = true;
    await emitReportOnce(report);
    return report;
  } finally {
    watchdog.ref?.();
    try {
      await Promise.race([
        (async () => {
          await context?.close?.().catch(() => {});
          await launch.browser?.close?.().catch(() => {});
        })(),
        watchdogPromise,
      ]);
    } finally {
      clearTimeout(watchdog);
    }
  }
}

export function flushStdout(chunk, stream = process.stdout) {
  return new Promise((resolve) => {
    if (!chunk || !stream || stream.destroyed || stream.writableEnded) {
      resolve();
      return;
    }
    let settled = false;
    const done = () => {
      if (settled) return;
      settled = true;
      stream.off?.('error', done);
      stream.off?.('close', done);
      resolve();
    };
    stream.once?.('error', done);
    stream.once?.('close', done);
    try {
      stream.write(chunk, () => done());
    } catch {
      done();
    }
  });
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes('--help') || args.includes('-h')) {
    console.log(
      [
        'Usage: node scripts/inspect-jiosaavn.mjs [--url <https://www.jiosaavn.com/>] [--click-selector <css>] [--query <search>]',
        '  Runs an isolated anonymous Playwright capture (Chrome -> Edge -> Chromium) with',
        '  20s action deadline, 3s op wait, 1 MiB read cap, and allowlist redaction.',
      ].join('\n'),
    );
    process.exit(0);
  }
  const readFlag = (flag) => {
    const idx = args.indexOf(flag);
    return idx !== -1 && args[idx + 1] ? args[idx + 1] : null;
  };
  const targetUrl = readFlag('--url') || 'https://www.jiosaavn.com/';
  const clickSelector = readFlag('--click-selector');
  const searchQuery = readFlag('--query');
  const parsed = URL.parse(targetUrl);
  if (!parsed || parsed.protocol !== 'https:' || !ALLOWED_CAPTURE_HOSTS.has(parsed.hostname)) {
    console.error('Disallowed --url host for capture');
    process.exit(1);
  }
  let emitPromise = null;
  const emit = (report) => {
    if (!emitPromise && report) {
      emitPromise = flushStdout(`${JSON.stringify(report, null, 2)}\n`);
    }
    return emitPromise || Promise.resolve();
  };
  const report = await runLiveCapture({
    targetUrl: parsed.href,
    clickSelector,
    searchQuery,
    onReport: emit,
  });
  await emit(report);
  process.exit(report.exitCode);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error(redactValue(String(err?.message || err)));
    process.exit(1);
  });
}
