export const UPSTREAM_API_ORIGIN = 'https://www.jiosaavn.com/api.php';
export const MAX_UPSTREAM_JSON_BYTES = 512 * 1024;
export const DEFAULT_VERCEL_DEADLINE_MS = 7000;

export const SUPPORTED_LANGUAGES = Object.freeze([
  'hindi',
  'english',
  'punjabi',
  'tamil',
  'telugu',
  'marathi',
  'gujarati',
  'bengali',
  'kannada',
  'bhojpuri',
  'malayalam',
  'urdu',
  'haryanvi',
  'rajasthani',
  'odia',
  'assamese',
]);

const SUPPORTED_LANGUAGE_SET = new Set(SUPPORTED_LANGUAGES);

const ALLOWED_OPERATIONS = Object.freeze({
  'search.getResults': { ctx: 'web6dot0' },
  'autocomplete.get': { ctx: 'web6dot0' },
  'search.getAlbumResults': { ctx: 'web6dot0' },
  'search.getArtistResults': { ctx: 'web6dot0' },
  'search.getPlaylistResults': { ctx: 'web6dot0' },
  'song.getDetails': { ctx: 'web6dot0' },
  'webapi.get': { ctx: 'web6dot0' },
  'content.getAlbumDetails': { ctx: 'web6dot0' },
  'playlist.getDetails': { ctx: 'web6dot0' },
  'artist.getArtistPageDetails': { ctx: 'web6dot0' },
  'artist.getArtistMoreSong': { ctx: 'web6dot0' },
  'artist.getArtistMoreAlbum': { ctx: 'web6dot0' },
  'webradio.createEntityStation': { ctx: 'android' },
  'webradio.getSong': { ctx: 'android' },
  'webapi.getLaunchData': { ctx: 'web6dot0' },
  'content.getBrowseModules': { ctx: 'web6dot0' },
  'content.getCharts': { ctx: 'web6dot0' },
  'content.getTrending': { ctx: 'web6dot0' },
  'channel.getDetails': { ctx: 'web6dot0' },
  'content.getAlbums': { ctx: 'web6dot0' },
  'content.getFeaturedPlaylists': { ctx: 'web6dot0' },
  'webradio.getFeaturedStations': { ctx: 'android' },
  'lyrics.getLyrics': { ctx: 'web6dot0' },
});

const ANONYMOUS_HEADERS = Object.freeze({
  accept: 'application/json, text/plain, */*',
  'x-requested-with': 'XMLHttpRequest',
  'accept-language': 'en-US,en;q=0.9',
  referer: 'https://www.jiosaavn.com/',
  'user-agent':
    'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36',
});

export const CHALLENGE_MARKERS = [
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
];

export const ERROR_STATUS_CHALLENGE_MARKERS = [
  'access denied',
  'request blocked',
  'akamai',
];

/**
 * Cancel a ReadableStream or reader synchronously without letting a stalled `cancel()`
 * promise block past a request deadline.
 */
export async function cancelStreamNonBlocking(streamOrReader) {
  if (!streamOrReader || typeof streamOrReader.cancel !== 'function') return;
  try {
    await Promise.race([
      Promise.resolve(streamOrReader.cancel()).catch(() => {}),
      Promise.resolve(),
    ]);
  } catch {
    // Ignore synchronous or asynchronous cancel errors.
  }
}

/** Detect HTML/WAF/CDN challenge markers in a response content-type or bounded text snippet. */
export function looksLikeCdnChallenge(contentType, bodyText = '') {
  const ct = (contentType || '').toLowerCase();
  const sample = (bodyText || '').slice(0, 2048).trimStart().toLowerCase();
  if (ct.includes('text/html') || sample.startsWith('<!doctype') || sample.startsWith('<html')) {
    return true;
  }
  return (
    CHALLENGE_MARKERS.some((marker) => sample.includes(marker)) ||
    ERROR_STATUS_CHALLENGE_MARKERS.some((marker) => sample.includes(marker))
  );
}

export class UpstreamError extends Error {
  constructor(code, message, { status = 0, retryAfter = null, detail = null } = {}) {
    super(message);
    this.name = 'UpstreamError';
    this.code = code;
    this.status = status;
    this.retryAfter = retryAfter;
    this.detail = detail;
  }
}

export class RequestValidationError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'RequestValidationError';
    this.status = status;
  }
}

/**
 * Parse and validate `language` or `languages` CSV query parameter.
 * Rejects providing both, duplicate keys, empty tokens, header delimiters,
 * unsupported languages, or more than 3 languages with RequestValidationError(400).
 */
export function parseLanguageCsv(searchParams) {
  const single = searchParams.getAll('language');
  const plural = searchParams.getAll('languages');
  if (single.length > 0 && plural.length > 0) {
    throw new RequestValidationError('Invalid request parameters', 400);
  }
  if (single.length > 1 || plural.length > 1) {
    throw new RequestValidationError('Invalid request parameters', 400);
  }
  if (single.length === 0 && plural.length === 0) {
    return [];
  }

  const raw = single[0] ?? plural[0];
  if (typeof raw !== 'string' || !raw.trim() || /[\r\n\0;]/.test(raw)) {
    throw new RequestValidationError('Invalid request parameters', 400);
  }

  const deduped = [];
  const seen = new Set();
  for (const part of raw.split(',')) {
    const token = part.trim().toLowerCase();
    if (!token || !SUPPORTED_LANGUAGE_SET.has(token)) {
      throw new RequestValidationError('Invalid request parameters', 400);
    }
    if (!seen.has(token)) {
      seen.add(token);
      deduped.push(token);
    }
  }

  if (deduped.length === 0 || deduped.length > 3) {
    throw new RequestValidationError('Invalid request parameters', 400);
  }
  return deduped;
}

/** Build server-side Cookie header for validated JioSaavn language codes. */
export function buildLanguageCookie(languages) {
  if (!Array.isArray(languages) || languages.length === 0) return null;
  for (const lang of languages) {
    if (!SUPPORTED_LANGUAGE_SET.has(lang)) {
      throw new RequestValidationError('Invalid request parameters', 400);
    }
  }
  return `L=${encodeURIComponent(languages.join(','))}`;
}

function createAbortPromise(signal) {
  if (!signal) return { promise: null, cleanup: () => {} };
  if (signal.aborted) {
    return {
      promise: Promise.reject(signal.reason || new UpstreamError('ABORTED', 'Request aborted')),
      cleanup: () => {},
    };
  }
  let onAbort;
  const promise = new Promise((_, reject) => {
    onAbort = () => {
      reject(signal.reason || new UpstreamError('ABORTED', 'Request aborted'));
    };
    signal.addEventListener('abort', onAbort, { once: true });
  });
  return {
    promise,
    cleanup: () => signal.removeEventListener('abort', onAbort),
  };
}

/**
 * Stream and decode an upstream text body up to `maxBytes` decoded bytes,
 * cancelling the stream immediately when the limit or abort signal triggers.
 */
export async function readBoundedText(response, maxBytes = MAX_UPSTREAM_JSON_BYTES, signal = null) {
  if (signal?.aborted) {
    await cancelStreamNonBlocking(response.body);
    throw signal.reason || new UpstreamError('ABORTED', 'Request aborted');
  }

  const headerLength = response.headers?.get?.('content-length');
  if (headerLength !== null && headerLength !== undefined && headerLength !== '') {
    const parsedLength = Number(headerLength);
    if (Number.isFinite(parsedLength) && parsedLength > maxBytes) {
      await cancelStreamNonBlocking(response.body);
      throw new UpstreamError('RESPONSE_TOO_LARGE', 'Upstream response too large', {
        status: response.status || 0,
      });
    }
  }

  const abortState = createAbortPromise(signal);
  if (!response.body) {
    try {
      const textPromise = response.text();
      const text = abortState.promise
        ? await Promise.race([textPromise, abortState.promise])
        : await textPromise;
      if (Buffer.byteLength(text, 'utf8') > maxBytes) {
        throw new UpstreamError('RESPONSE_TOO_LARGE', 'Upstream response too large', {
          status: response.status || 0,
        });
      }
      return text;
    } finally {
      abortState.cleanup();
    }
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (true) {
      const readPromise = reader.read();
      const { done, value } = abortState.promise
        ? await Promise.race([readPromise, abortState.promise])
        : await readPromise;
      if (done) break;
      if (!value) continue;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) {
        await cancelStreamNonBlocking(reader);
        throw new UpstreamError('RESPONSE_TOO_LARGE', 'Upstream response too large', {
          status: response.status || 0,
        });
      }
      chunks.push(value);
    }
  } catch (error) {
    await cancelStreamNonBlocking(reader);
    throw error;
  } finally {
    abortState.cleanup();
    try {
      reader.releaseLock();
    } catch {
      // Ignore if stream lock is already released or closed after abort.
    }
  }

  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
  ).toString('utf8');
}

/** Read up to `maxBytes` from a response body without throwing on truncation or stalled cancel. */
export async function readBoundedSnippet(response, maxBytes = 4096, signal = null) {
  if (signal?.aborted) {
    await cancelStreamNonBlocking(response.body);
    return '';
  }

  const abortState = createAbortPromise(signal);
  if (!response.body) {
    try {
      const textPromise = response.text().catch(() => '');
      const text = abortState.promise
        ? await Promise.race([textPromise, abortState.promise]).catch(() => '')
        : await textPromise;
      return typeof text === 'string' ? text.slice(0, maxBytes) : '';
    } finally {
      abortState.cleanup();
    }
  }

  const reader = response.body.getReader();
  const chunks = [];
  let totalBytes = 0;
  try {
    while (totalBytes < maxBytes) {
      const readPromise = reader.read();
      const { done, value } = abortState.promise
        ? await Promise.race([readPromise, abortState.promise])
        : await readPromise;
      if (done) break;
      if (!value) continue;
      const remaining = maxBytes - totalBytes;
      chunks.push(value.byteLength > remaining ? value.subarray(0, remaining) : value);
      totalBytes += Math.min(value.byteLength, remaining);
      if (totalBytes >= maxBytes) break;
    }
  } catch {
    return '';
  } finally {
    abortState.cleanup();
    await cancelStreamNonBlocking(reader);
    try {
      reader.releaseLock();
    } catch {
      // Ignore if stream lock is already released.
    }
  }

  return Buffer.concat(
    chunks.map((chunk) => Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength)),
  ).toString('utf8');
}

function looksLikeChallenge(status, contentType, bodyText) {
  const ct = (contentType || '').toLowerCase();
  const sample = bodyText.slice(0, 2048).trimStart().toLowerCase();
  const isJsonLike = sample.startsWith('{') || sample.startsWith('[');
  if (sample.startsWith('<!doctype') || sample.startsWith('<html')) {
    return true;
  }
  if (ct.includes('text/html') && (status !== 200 || !isJsonLike)) {
    return true;
  }
  if (CHALLENGE_MARKERS.some((marker) => sample.includes(marker))) {
    return true;
  }
  if (status === 403 || status === 429 || status >= 500) {
    return ERROR_STATUS_CHALLENGE_MARKERS.some((marker) => sample.includes(marker));
  }
  return false;
}

function isAbortLikeError(error) {
  return error?.name === 'AbortError' || error?.name === 'TimeoutError';
}

function isTransientNetworkError(error) {
  if (!error || isAbortLikeError(error) || error instanceof UpstreamError) return false;
  return error instanceof TypeError || typeof error?.code === 'string' || typeof error?.message === 'string';
}

function isUpstreamJsonError(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return false;
  }
  const statusValue = typeof payload.status === 'string' ? payload.status.trim().toLowerCase() : '';
  const hasErrorObject =
    Boolean(payload.error) &&
    typeof payload.error === 'object' &&
    (Array.isArray(payload.error) ? payload.error.length > 0 : Object.keys(payload.error).length > 0);
  const hasErrorString = typeof payload.error === 'string' && payload.error.trim().length > 0;
  return hasErrorObject || hasErrorString || statusValue === 'failure' || statusValue === 'error';
}

export function buildUpstreamUrl(operation, params = {}, ctxOverride) {
  const spec = ALLOWED_OPERATIONS[operation];
  if (!spec) {
    throw new UpstreamError('INVALID_OPERATION', 'Unsupported upstream operation');
  }
  const url = new URL(UPSTREAM_API_ORIGIN);
  const query = new URLSearchParams();
  query.set('__call', operation);
  query.set('_format', 'json');
  query.set('_marker', '0');
  query.set('api_version', '4');
  query.set('ctx', ctxOverride || spec.ctx);
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    query.set(key, String(value));
  }
  url.search = query.toString();
  return url.href;
}

/**
 * Create a dependency-free JioSaavn upstream client with injectable fetch/clock,
 * shared request deadline, streaming size cap, challenge detection, and bounded retry.
 */
export function createSaavnClient({
  fetch: fetchImpl = null,
  now = () => Date.now(),
  deadlineMs = DEFAULT_VERCEL_DEADLINE_MS,
  maxBytes = MAX_UPSTREAM_JSON_BYTES,
} = {}) {
  const doFetch = (...args) => fetchImpl ? fetchImpl(...args) : globalThis.fetch(...args);
  function createBudget(customDeadlineMs = deadlineMs, parentSignal = null) {
    const startMs = now();
    const totalMs = Math.max(1, customDeadlineMs);

    return {
      remainingMs() {
        return totalMs - (now() - startMs);
      },
      async runWithAttemptSignal(fn) {
        if (parentSignal?.aborted) {
          throw new UpstreamError('ABORTED', 'Request aborted');
        }
        const remaining = totalMs - (now() - startMs);
        if (remaining <= 0) {
          throw new UpstreamError('TIMEOUT', 'JioSaavn upstream timed out');
        }

        const controller = new AbortController();
        let timedOut = false;
        const timer = setTimeout(() => {
          timedOut = true;
          controller.abort(new UpstreamError('TIMEOUT', 'JioSaavn upstream timed out'));
        }, remaining);

        const onParentAbort = () => {
          controller.abort(parentSignal.reason || new UpstreamError('ABORTED', 'Request aborted'));
        };
        parentSignal?.addEventListener?.('abort', onParentAbort, { once: true });

        try {
          return await fn(controller.signal);
        } catch (error) {
          if (timedOut || error?.name === 'TimeoutError' || error?.code === 'TIMEOUT') {
            throw new UpstreamError('TIMEOUT', 'JioSaavn upstream timed out');
          }
          if (parentSignal?.aborted || error?.name === 'AbortError' || error?.code === 'ABORTED') {
            throw new UpstreamError('ABORTED', 'Request aborted');
          }
          throw error;
        } finally {
          clearTimeout(timer);
          parentSignal?.removeEventListener?.('abort', onParentAbort);
        }
      },
    };
  }

  async function call(operation, params = {}, options = {}) {
    const endpoint = buildUpstreamUrl(operation, params, options.ctx);
    const headers = { ...ANONYMOUS_HEADERS };
    const cookie = buildLanguageCookie(options.languages);
    if (cookie) headers.cookie = cookie;

    const budget = options.budget || createBudget(options.deadlineMs ?? deadlineMs, options.signal ?? null);

    let lastError = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 1 && budget.remainingMs() <= 50) {
        break;
      }

      try {
        const result = await budget.runWithAttemptSignal(async (attemptSignal) => {
          const response = await doFetch(endpoint, {
            method: 'GET',
            redirect: 'manual',
            headers,
            signal: attemptSignal,
          });

          const status = response.status;
          if (status >= 300 && status < 400) {
            await cancelStreamNonBlocking(response.body);
            throw new UpstreamError('HTTP_ERROR', 'Unexpected upstream redirect', { status });
          }

          const contentType = response.headers?.get?.('content-type') || '';
          const retryAfter = response.headers?.get?.('retry-after') || null;

          if (status === 429) {
            if (contentType.toLowerCase().includes('text/html')) {
              await cancelStreamNonBlocking(response.body);
              throw new UpstreamError('CHALLENGE', 'Upstream challenge detected', { status });
            }
            const snippet = await readBoundedSnippet(response, 4096, attemptSignal).catch((error) => {
              if (error instanceof UpstreamError && (error.code === 'TIMEOUT' || error.code === 'ABORTED')) {
                throw error;
              }
              return '';
            });
            if (looksLikeChallenge(status, contentType, snippet)) {
              throw new UpstreamError('CHALLENGE', 'Upstream challenge detected', { status });
            }
            throw new UpstreamError('RATE_LIMITED', 'Upstream rate limited', { status, retryAfter });
          }

          if (!response.ok && contentType.toLowerCase().includes('text/html')) {
            await cancelStreamNonBlocking(response.body);
            throw new UpstreamError('CHALLENGE', 'Upstream challenge detected', { status });
          }

          if (status === 403) {
            const snippet = await readBoundedText(response, maxBytes, attemptSignal).catch((error) => {
              if (error instanceof UpstreamError && (error.code === 'TIMEOUT' || error.code === 'ABORTED')) {
                throw error;
              }
              return '';
            });
            if (looksLikeChallenge(status, contentType, snippet)) {
              throw new UpstreamError('CHALLENGE', 'Upstream challenge detected', { status });
            }
            throw new UpstreamError('HTTP_ERROR', 'Upstream HTTP error', { status });
          }

          const rawText = await readBoundedText(response, maxBytes, attemptSignal);
          if (looksLikeChallenge(status, contentType, rawText)) {
            throw new UpstreamError('CHALLENGE', 'Upstream challenge detected', { status });
          }

          if (status >= 500 && status <= 599) {
            throw new UpstreamError('HTTP_ERROR', 'Upstream HTTP error', { status });
          }

          if (!response.ok) {
            throw new UpstreamError('HTTP_ERROR', 'Upstream HTTP error', { status });
          }

          let data;
          try {
            data = JSON.parse(rawText);
          } catch {
            if (contentType.toLowerCase().includes('text/html')) {
              throw new UpstreamError('CHALLENGE', 'Upstream challenge detected', { status });
            }
            throw new UpstreamError('INVALID_JSON', 'Invalid upstream JSON payload', { status });
          }

          const missingPodcastSeason = operation === 'webapi.get' && params.type === 'show' &&
            data?.status === 'failure' && data?.message === 'season not available';
          if (!missingPodcastSeason && isUpstreamJsonError(data)) {
            const detail = {
              keys: Object.keys(data).slice(0, 8),
              errorCode: data?.error?.code ?? null,
              errorMsg:
                typeof data?.error?.msg === 'string'
                  ? data.error.msg.slice(0, 120)
                  : typeof data?.error === 'string'
                    ? data.error.slice(0, 120)
                    : null,
              statusValue: typeof data?.status === 'string' ? data.status.slice(0, 40) : null,
            };
            throw new UpstreamError('UPSTREAM_ERROR', 'JioSaavn upstream error', { status: 502, detail });
          }

          return { data, status, contentType };
        });

        return result;
      } catch (error) {
        lastError = error;
        if (error instanceof UpstreamError) {
          if (error.code === 'TIMEOUT' || error.code === 'ABORTED') throw error;
          if (error.code === 'CHALLENGE' || error.code === 'RATE_LIMITED' || error.code === 'RESPONSE_TOO_LARGE' || error.code === 'INVALID_JSON') {
            throw error;
          }
          if (error.code === 'HTTP_ERROR' && error.status >= 500 && error.status <= 599 && attempt === 0) {
            continue;
          }
          throw error;
        }
        if (attempt === 0 && isTransientNetworkError(error)) {
          continue;
        }
        throw new UpstreamError('NETWORK_ERROR', 'Upstream request failed');
      }
    }

    throw lastError instanceof UpstreamError
      ? lastError
      : new UpstreamError('NETWORK_ERROR', 'Upstream request failed');
  }

  return {
    call,
    createBudget,
  };
}
