import { once } from 'node:events';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cancelStreamNonBlocking, createSaavnClient, UpstreamError } from '../core/client.mjs';
import {
  decryptMediaUrl,
  deriveDesSubkeys,
  desEcbDecryptBytes,
  selectAudioCandidates,
  validateAllowedCdnUrl,
} from '../core/des.mjs';
import { resolveSongFromLookup } from '../core/routes.mjs';
import { createVercelHandler } from '../core/vercel.mjs';
import { createWebServer } from '../web.mjs';

export const VERCEL_PUBLIC_ORIGIN = 'https://m14u-jiosaavn.vercel.app';
export const RENDER_PUBLIC_ORIGIN = 'https://m14u-jiosaavn.onrender.com';
export const DEFAULT_CONTROL_SONG_ID = 'A6Sj39O_';
export const DEFAULT_CONTROL_QUERY = 'tum hi ho';
export const DEFAULT_PROBE_DEADLINE_MS = 8000;
export const DEFAULT_RENDER_WARM_DEADLINE_MS = 25_000;
export const DEFAULT_TOTAL_BUDGET_MS = 60_000;
export const MAX_RETRY_AFTER_WAIT_MS = 5000;

export const EXIT_CODE_PRECEDENCE = Object.freeze([1, 4, 3, 2, 5, 6, 0]);

export const FAULT_EXIT_CODES = Object.freeze({
  OK: 0,
  LOCAL_INVARIANT_FAILED: 1,
  CLI_CONFIG_ERROR: 1,
  CHALLENGE_DETECTED: 4,
  RATE_LIMITED: 4,
  ENV_RESTRICTED: 4,
  MISSING_CIPHERTEXT: 3,
  MALFORMED_CIPHERTEXT: 3,
  DECRYPT_OR_HOST_VALIDATION_FAILED: 3,
  BITRATE_REWRITE_OR_FALLBACK_FAILED: 3,
  CDN_FETCH_REJECTED: 3,
  MEDIA_STAGE_FAILED: 3,
  CATALOG_MISS: 2,
  SCHEMA_DRIFT: 2,
  UPSTREAM_HTTP_ERROR: 2,
  UPSTREAM_INVALID_JSON: 2,
  COOKIE_REGRESSION: 2,
  ORIGIN_UNREACHABLE: 5,
  ORIGIN_OUTDATED: 5,
  ORIGIN_TIMEOUT: 5,
  INSUFFICIENT_EVIDENCE: 6,
});

const SAMPLE_ENCRYPTED =
  'ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyTWrUwuHXjMMcXND7DnB3C5v5B08HlbdfsVtiIilAEQnqtQKUDxHFlhw7tS9a8Gtq';
const SAMPLE_DECRYPTED =
  'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_96.mp4';
const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const STRICT_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

const SENSITIVE_KEY_RE =
  /^(?:cookie|set-cookie|authorization|proxy-authorization|x-csrf-token|token|sig|k|t|policy|expires|signature|encrypted_media_url|location)$/i;

const CHALLENGE_MARKERS = [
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

const REGION_MARKERS = ['not available in your region', 'geo-restricted', 'unavailable in your country'];

/** Redact secrets, cookies, signed URLs, fragments, and live ciphertext from diagnostic text. */
export function redactDiagnosticString(value) {
  if (typeof value !== 'string') return '';
  let out = value;
  // Strip query strings and fragments on URLs first so signed params or tokens never leak.
  out = out.replace(/https?:\/\/[^\s"'<>]+/gi, (raw) => {
    const parsed = URL.parse(raw);
    if (!parsed) return '[REDACTED_URL]';
    if (parsed.hostname === 'aac.saavncdn.com') {
      return `https://aac.saavncdn.com/[REDACTED_PATH]`;
    }
    return `${parsed.origin}${parsed.pathname}${parsed.search ? '?[REDACTED]' : ''}`;
  });
  // Strip cookie, auth, and CSRF header values and Bearer tokens.
  out = out.replace(
    /\b(cookie|set-cookie|authorization|proxy-authorization|x-csrf-token)\s*[:=]\s*(?:(?!\b(?:cookie|set-cookie|authorization|proxy-authorization|x-csrf-token)\s*[:=]|https?:\/\/)[^\r\n\t])+/gi,
    '$1=[REDACTED] ',
  );
  out = out.replace(/\bBearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]');
  out = out.replace(/\bL=[^;\s,\t\r\n]+/g, 'L=[REDACTED]');
  out = out.replace(
    /\b(token|sig|k|t|policy|expires|signature|encrypted_media_url|location|session|sessionid)\s*[:=]\s*["']?[^\s"'&,;\t\r\n]+["']?/gi,
    '$1=[REDACTED]',
  );
  return out.replace(/[\t\r\n]+/g, ' ').replace(/\s{2,}/g, ' ').trim();
}

/** Return a positively allowlisted, redacted diagnostic row. */
export function redactDiagnosticRow(row) {
  const safe = {
    stage: String(row?.stage || 'unknown'),
    vantage: String(row?.vantage || 'local'),
    operation: String(row?.operation || '-'),
    elapsedMs: Number.isFinite(row?.elapsedMs) ? Math.max(0, Math.round(row.elapsedMs)) : 0,
    faultCode: String(row?.faultCode || 'OK'),
    status: Number.isFinite(row?.status) ? row.status : 0,
    contentType: redactDiagnosticString(String(row?.contentType || '-')) || '-',
    profile: redactDiagnosticString(String(row?.profile || '-')) || '-',
  };
  if (row?.detail) {
    safe.detail = redactDiagnosticString(String(row.detail));
  }
  if (Number.isFinite(row?.retryAfterSec)) {
    safe.retryAfterSec = row.retryAfterSec;
  }
  return safe;
}

/** Compute highest-precedence exit code from all recorded rows and findings. */
export function computeExitCode(rows) {
  const seen = new Set();
  for (const row of rows || []) {
    if (Number.isInteger(row?.exitCodeOverride)) {
      seen.add(row.exitCodeOverride);
      continue;
    }
    const code = FAULT_EXIT_CODES[row?.faultCode] ?? 6;
    seen.add(code);
  }
  for (const candidate of EXIT_CODE_PRECEDENCE) {
    if (seen.has(candidate)) return candidate;
  }
  return 0;
}

/** Parse Retry-After header into whole seconds when valid and non-negative. */
export function parseRetryAfterSeconds(headerValue, nowMs = Date.now()) {
  if (typeof headerValue !== 'string' || !headerValue.trim()) return null;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const secs = Number(trimmed);
    return Number.isSafeInteger(secs) && secs >= 0 ? secs : null;
  }
  const timestamp = Date.parse(trimmed);
  if (!Number.isFinite(timestamp)) return null;
  return Math.max(0, Math.ceil((timestamp - nowMs) / 1000));
}

function looksLikeChallengePayload(status, contentType, snippet) {
  const ct = String(contentType || '').toLowerCase();
  const sample = String(snippet || '').slice(0, 2048).trimStart().toLowerCase();
  if (ct.includes('text/html') || sample.startsWith('<!doctype') || sample.startsWith('<html')) {
    return true;
  }
  if (CHALLENGE_MARKERS.some((marker) => sample.includes(marker))) {
    return true;
  }
  if ((status === 403 || status === 503) && (sample.includes('access denied') || sample.includes('akamai'))) {
    return true;
  }
  return false;
}

function looksLikeRegionRestriction(snippet) {
  const sample = String(snippet || '').toLowerCase();
  return REGION_MARKERS.some((marker) => sample.includes(marker));
}

function extractSongRecord(payload, songId) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return { validShape: false, song: null };
  const song = resolveSongFromLookup(payload, songId);
  if (song) return { validShape: true, song };
  const validShape =
    Array.isArray(payload.songs) || Object.hasOwn(payload, songId) || Object.keys(payload).length === 0;
  return { validShape, song: null };
}

/**
 * Inspect a song lookup payload and optional CDN probe results to emit a
 * granular media/DES fault classification without exposing ciphertext or signed URLs.
 */
export async function classifySongMediaResolution({
  payload,
  songId,
  probeCandidate = null,
} = {}) {
  const { validShape, song } = extractSongRecord(payload, songId);
  if (!validShape) {
    return { faultCode: 'SCHEMA_DRIFT', exitCode: 2, detail: 'Unexpected song.getDetails shape' };
  }
  if (!song) {
    return { faultCode: 'CATALOG_MISS', exitCode: 2, detail: 'Song ID absent from lookup' };
  }

  const encrypted = song?.more_info?.encrypted_media_url;
  if (typeof encrypted !== 'string' || !encrypted.trim()) {
    return { faultCode: 'MISSING_CIPHERTEXT', exitCode: 3, detail: 'more_info.encrypted_media_url absent' };
  }

  const trimmed = encrypted.trim();
  if (trimmed.length > 2048 || trimmed.length % 4 !== 0 || !STRICT_BASE64_RE.test(trimmed)) {
    return { faultCode: 'MALFORMED_CIPHERTEXT', exitCode: 3, detail: 'Ciphertext failed Base64 syntax check' };
  }
  const rawBytes = Buffer.from(trimmed, 'base64');
  if (rawBytes.length === 0 || rawBytes.length % 8 !== 0 || rawBytes.toString('base64') !== trimmed) {
    return { faultCode: 'MALFORMED_CIPHERTEXT', exitCode: 3, detail: 'Ciphertext failed canonical 8-byte block check' };
  }

  const decrypted = decryptMediaUrl(trimmed);
  if (!decrypted) {
    return {
      faultCode: 'DECRYPT_OR_HOST_VALIDATION_FAILED',
      exitCode: 3,
      detail: 'DES-ECB decrypt, PKCS#7 padding, or UTF-8 validation failed',
    };
  }
  const validatedOriginal = validateAllowedCdnUrl(decrypted);
  if (!validatedOriginal) {
    return {
      faultCode: 'DECRYPT_OR_HOST_VALIDATION_FAILED',
      exitCode: 3,
      detail: 'Decrypted URL rejected by aac.saavncdn.com authority policy',
    };
  }

  const candidates = selectAudioCandidates(song);
  if (candidates.length === 0) {
    return {
      faultCode: 'DECRYPT_OR_HOST_VALIDATION_FAILED',
      exitCode: 3,
      detail: 'No valid allowlisted candidates produced',
    };
  }

  if (typeof probeCandidate !== 'function') {
    return { faultCode: 'OK', exitCode: 0, candidatesCount: candidates.length };
  }

  const results = [];
  for (let i = 0; i < candidates.length; i++) {
    const candidate = candidates[i];
    const probe = await probeCandidate(candidate, i);
    results.push({ candidate, probe });
    if (
      probe.faultCode === 'CHALLENGE_DETECTED' ||
      probe.faultCode === 'RATE_LIMITED' ||
      probe.faultCode === 'ENV_RESTRICTED' ||
      probe.faultCode === 'ORIGIN_TIMEOUT'
    ) {
      return {
        ...probe,
        exitCode: FAULT_EXIT_CODES[probe.faultCode] ?? 5,
      };
    }
    if (probe.ok) {
      if (i > 0 && results[0].probe.status && (results[0].probe.status === 404 || results[0].probe.status === 410)) {
        return {
          faultCode: 'BITRATE_REWRITE_OR_FALLBACK_FAILED',
          exitCode: 3,
          status: probe.status,
          contentType: probe.contentType,
          detail: `Rewritten ${candidates[0].quality} returned ${results[0].probe.status}; fallback ${candidate.quality} succeeded`,
        };
      }
      return {
        faultCode: 'OK',
        exitCode: 0,
        status: probe.status,
        contentType: probe.contentType,
        detail: `Verified ${candidate.quality}`,
      };
    }
    if (probe.status !== 404 && probe.status !== 410) {
      break;
    }
  }

  const first = results[0]?.probe;
  const last = results[results.length - 1]?.probe;
  const hasRewrite = candidates.length > 1;
  if (
    hasRewrite &&
    (first?.status === 404 || first?.status === 410) &&
    (last?.status === 404 || last?.status === 410)
  ) {
    return {
      faultCode: 'CDN_FETCH_REJECTED',
      exitCode: 3,
      status: last.status,
      contentType: last.contentType || '-',
      detail: 'All bitrate candidates rejected by CDN',
    };
  }

  if (first?.bareForbiddenOrNotFound && results.length === 1) {
    return {
      faultCode: 'CDN_FETCH_REJECTED',
      exitCode: 6,
      status: first.status,
      contentType: first.contentType || '-',
      isolatedCdnFailure: true,
      detail: `Isolated CDN ${first.status} without challenge marker`,
    };
  }

  return {
    faultCode: 'CDN_FETCH_REJECTED',
    exitCode: 3,
    status: last?.status || 0,
    contentType: last?.contentType || '-',
    detail: last?.detail || 'CDN rejected audio candidate',
  };
}

/** Validate local DES-ECB vectors, strict URL policy, and candidate rewrite invariants. */
export function runDesFixtureSuite() {
  const started = performance.now();
  try {
    const key = Buffer.from('133457799BBCDFF1', 'hex');
    const ciphertext = Buffer.from('85E813540F0AB405', 'hex');
    const expected = Buffer.from('0123456789ABCDEF', 'hex');
    const decryptedBlock = Buffer.from(desEcbDecryptBytes(ciphertext, deriveDesSubkeys(key)));
    if (!decryptedBlock.equals(expected)) {
      throw new Error('Standard FIPS DES vector mismatch');
    }

    if (decryptMediaUrl(SAMPLE_ENCRYPTED) !== SAMPLE_DECRYPTED) {
      throw new Error('Multi-block Saavn DES fixture mismatch');
    }
    if (decryptMediaUrl('AAAAAAAAAAB=') !== null || decryptMediaUrl('cadoWb8AVYs=') !== null) {
      throw new Error('Invalid ciphertext accepted');
    }
    if (validateAllowedCdnUrl('https://aac.saavncdn.com:443/track.mp4') !== null) {
      throw new Error('Explicit :443 port accepted');
    }
    if (validateAllowedCdnUrl('https://evil.example.com/track.mp4') !== null) {
      throw new Error('Foreign CDN host accepted');
    }

    const candidates = selectAudioCandidates({
      more_info: { '320kbps': 'true', '160kbps': 'true', encrypted_media_url: SAMPLE_ENCRYPTED },
    });
    if (
      candidates.length !== 3 ||
      candidates[0].quality !== '320kbps' ||
      candidates[2].quality !== '96kbps'
    ) {
      throw new Error('Bitrate candidate order mismatch');
    }

    return redactDiagnosticRow({
      stage: 'des_fixture',
      vantage: 'local',
      operation: 'des.known_answers',
      elapsedMs: performance.now() - started,
      faultCode: 'OK',
      status: 200,
      contentType: 'application/octet-stream',
      profile: 'offline-fixture',
    });
  } catch (error) {
    return {
      ...redactDiagnosticRow({
        stage: 'des_fixture',
        vantage: 'local',
        operation: 'des.known_answers',
        elapsedMs: performance.now() - started,
        faultCode: 'LOCAL_INVARIANT_FAILED',
        status: 0,
        contentType: '-',
        profile: 'offline-fixture',
        detail: error?.message || 'DES invariant failed',
      }),
      exitCodeOverride: 1,
    };
  }
}

function createFixtureMockFetch() {
  const sampleSong = {
    id: DEFAULT_CONTROL_SONG_ID,
    title: 'Rock &amp;amp; Roll &#039;26&#039;',
    type: 'song',
    perma_url: `https://www.jiosaavn.com/song/rock/${DEFAULT_CONTROL_SONG_ID}`,
    image: 'https://c.saavncdn.com/1/art_150x150.jpg',
    language: 'hindi',
    more_info: {
      album: 'Hits &amp; More',
      duration: '185',
      '320kbps': 'true',
      encrypted_media_url: SAMPLE_ENCRYPTED,
      artistMap: { primary_artists: [{ id: 'a1', name: 'Tom &amp; Jerry', role: 'singer', image: '', perma_url: '' }] },
    },
  };

  const fetchUpstream = async (url) => {
    const parsed = new URL(String(url));
    const op = parsed.searchParams.get('__call');
    if (op === 'search.getResults') {
      return Response.json({ total: '1', start: '0', results: [sampleSong] });
    }
    if (op === 'song.getDetails') {
      return Response.json({ songs: [sampleSong] });
    }
    if (op === 'webradio.createEntityStation') {
      return Response.json({ stationid: 'st-local' });
    }
    if (op === 'webradio.getSong') {
      return Response.json({
        stationid: 'st-local',
        0: { song: { ...sampleSong, id: 'rec-local-1', title: 'Suggested Track' } },
      });
    }
    if (op === 'content.getTrending') {
      return Response.json([
        { id: 'tr-1', title: 'Trending Song', type: 'song', perma_url: '', image: '', language: 'hindi' },
      ]);
    }
    if (op === 'webapi.getLaunchData') {
      return Response.json({
        charts: [{ id: 'ch-1', title: 'Top 50', perma_url: '', image: '', language: 'hindi' }],
        top_playlists: [{ id: 'fp-1', title: 'Featured', perma_url: '', image: '', language: 'hindi' }],
        browse_discover: [{ id: 'm1', title: 'Chill', more_info: { sub_type: 'mood', tags: { mood: ['chill'] } } }],
        'promo:vx:data:76': [
          {
            id: 'pm-1',
            title: 'Evening Chill',
            type: 'playlist',
            perma_url: '',
            image: '',
            more_info: { tags: { mood: ['chill'] }, language: 'hindi' },
          },
        ],
      });
    }
    if (op === 'content.getBrowseModules') {
      return Response.json({
        browse_discover: [{ id: 'm1', title: 'Chill', more_info: { sub_type: 'mood', tags: { mood: ['chill'] } } }],
      });
    }
    if (op === 'content.getCharts') {
      return Response.json([{ id: 'ch-1', title: 'Top 50', perma_url: '', image: '', language: 'hindi' }]);
    }
    return Response.json({});
  };

  const fetchMedia = async (url, init = {}) => {
    const href = String(url);
    const headers = init.headers || {};
    const method = (init.method || 'GET').toUpperCase();
    const etag = '"local-fixture-etag"';

    if (href.endsWith('_320.mp4') && headers.range === 'bytes=0-0') {
      return new Response(new Uint8Array([1]), {
        status: 206,
        headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/10', etag },
      });
    }
    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { 'content-length': '10', 'content-type': 'audio/mp4', 'accept-ranges': 'bytes', etag },
      });
    }
    if (headers.range === 'bytes=100-') {
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'content-type': 'text/plain', 'content-range': 'bytes */10' },
      });
    }
    if (headers['if-range'] === '"stale"') {
      return new Response(new Uint8Array(10), {
        status: 200,
        headers: { 'content-length': '10', 'content-type': 'audio/mp4', etag },
      });
    }
    if (headers.range === 'bytes=0-1') {
      return new Response(new Uint8Array([9, 8]), {
        status: 206,
        headers: {
          'content-length': '2',
          'content-range': 'bytes 0-1/10',
          'accept-ranges': 'bytes',
          'content-type': 'audio/mp4',
          etag,
        },
      });
    }
    return new Response(new Uint8Array([0]), {
      status: 206,
      headers: {
        'content-length': '1',
        'content-range': 'bytes 0-0/10',
        'accept-ranges': 'bytes',
        'content-type': 'audio/mp4',
        etag,
      },
    });
  };

  return { fetchUpstream, fetchMedia };
}

async function invokeVercelHandler(handler, { method = 'GET', url, query = {} }) {
  const headers = {};
  let bodyText = '';
  let status = 0;
  const res = {
    setHeader(name, value) {
      headers[name.toLowerCase()] = value;
    },
    status(code) {
      status = code;
      return this;
    },
    end(chunk) {
      if (chunk !== undefined) bodyText += String(chunk);
      return this;
    },
  };
  await handler({ method, url, query }, res);
  return { status, headers, bodyText, json: () => (bodyText ? JSON.parse(bodyText) : null) };
}

/** Run the deterministic offline `--local` verification suite across DES, Vercel, and Render. */
export async function runLocalDiagnosticSuite() {
  const rows = [runDesFixtureSuite()];
  const { fetchUpstream, fetchMedia } = createFixtureMockFetch();

  const runCheck = async (stage, vantage, operation, profile, fn) => {
    const started = performance.now();
    try {
      const outcome = await fn();
      rows.push(
        redactDiagnosticRow({
          stage,
          vantage,
          operation,
          elapsedMs: performance.now() - started,
          faultCode: outcome.faultCode || 'OK',
          status: outcome.status ?? 200,
          contentType: outcome.contentType || 'application/json',
          profile,
          detail: outcome.detail,
        }),
      );
    } catch (error) {
      rows.push({
        ...redactDiagnosticRow({
          stage,
          vantage,
          operation,
          elapsedMs: performance.now() - started,
          faultCode: 'LOCAL_INVARIANT_FAILED',
          status: 0,
          contentType: '-',
          profile,
          detail: error?.message || 'Check failed',
        }),
        exitCodeOverride: 1,
      });
    }
  };

  // In-process Vercel handler checks (baseline + negative + discovery)
  const vercelVersion = createVercelHandler({
    defaultPath: '/api/version',
    commitSha: 'local-diag',
    fetch: fetchUpstream,
    fetchMedia,
  });
  const vercelSearch = createVercelHandler({
    defaultPath: '/api/search/songs',
    commitSha: 'local-diag',
    fetch: fetchUpstream,
    fetchMedia,
  });
  const vercelAudio = createVercelHandler({
    commitSha: 'local-diag',
    fetch: fetchUpstream,
    fetchMedia,
  });

  const vercelSuggestions = createVercelHandler({
    enableDiscovery: true,
    defaultPath: (req) => `/api/songs/${encodeURIComponent(req?.query?.id ?? '')}/suggestions`,
    commitSha: 'local-diag',
    fetch: fetchUpstream,
    fetchMedia,
  });

  await runCheck('vercel_in_process', 'local-vercel', 'GET /api/version', 'unified-baseline', async () => {
    const res = await invokeVercelHandler(vercelVersion, { url: '/api/version' });
    const data = res.json()?.data;
    if (res.status !== 200 || data?.mode !== 'redirect' || !data.capabilities.includes('audio')) {
      throw new Error(`Unexpected /api/version status=${res.status}`);
    }
    return { status: res.status, contentType: res.headers['content-type'] };
  });

  await runCheck('vercel_in_process', 'local-vercel', 'GET /api/search/songs', 'unified-baseline', async () => {
    const res = await invokeVercelHandler(vercelSearch, { url: '/api/search/songs?query=test' });
    const norm = await invokeVercelHandler(vercelSearch, {
      url: '/api/search/songs?query=test&format=normalized',
    });
    if (res.status !== 200 || norm.status !== 200 || norm.json()?.meta?.entitiesDecoded !== true) {
      throw new Error(`Search fixture failed: ${res.status}/${norm.status}`);
    }
    if (typeof norm.json()?.data?.results?.[0]?.duration !== 'number') {
      throw new Error('Expected numeric duration on format=normalized');
    }
    return { status: norm.status, contentType: norm.headers['content-type'] };
  });

  await runCheck('vercel_in_process', 'local-vercel', 'GET /api/audio/:id (302 & 400)', 'unified-baseline', async () => {
    const okRes = await invokeVercelHandler(vercelAudio, {
      url: `/api/audio/${DEFAULT_CONTROL_SONG_ID}`,
      query: { id: DEFAULT_CONTROL_SONG_ID },
    });
    const badRes = await invokeVercelHandler(vercelAudio, {
      url: `/api/audio/${DEFAULT_CONTROL_SONG_ID}?id=other`,
      query: { id: 'other' },
    });
    if (okRes.status !== 302 || !validateAllowedCdnUrl(okRes.headers.location)) {
      throw new Error(`Expected valid 302 Location, got ${okRes.status}`);
    }
    if (badRes.status !== 400) {
      throw new Error(`Expected conflicting ID 400, got ${badRes.status}`);
    }
    return { status: okRes.status, contentType: '-' };
  });

  // Owned Render test server on ephemeral loopback port (always closed in finally)
  const server = createWebServer({
    commitSha: 'local-diag',
    enableDiscovery: true,
    fetch: fetchUpstream,
    fetchMedia,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    await runCheck('render_loopback', 'local-render', 'GET /healthz & /api/version', 'unified-discovery', async () => {
      const hz = await fetch(`${baseUrl}/healthz`);
      const ver = await fetch(`${baseUrl}/api/version`);
      const verJson = await ver.json();
      if (hz.status !== 200 || !(await hz.json())?.ok) {
        throw new Error(`Healthz failed: ${hz.status}`);
      }
      if (
        ver.status !== 200 ||
        verJson?.data?.mode !== 'relay' ||
        !verJson?.data?.capabilities?.includes('trending') ||
        !verJson?.data?.capabilities?.includes('browse')
      ) {
        throw new Error(`Render /api/version failed: ${ver.status}`);
      }
      return { status: ver.status, contentType: ver.headers.get('content-type') };
    });

    await runCheck(
      'render_loopback',
      'local-render',
      'GET|HEAD /api/audio/:id (206/If-Range/416/HEAD)',
      'unified-discovery',
      async () => {
        const rangeRes = await fetch(`${baseUrl}/api/audio/${DEFAULT_CONTROL_SONG_ID}`, {
          headers: { range: 'bytes=0-1' },
        });
        const etag = rangeRes.headers.get('etag');
        await rangeRes.arrayBuffer();
        if (rangeRes.status !== 206 || !etag) {
          throw new Error(`Expected 206 + ETag, got ${rangeRes.status}`);
        }

        const matchRes = await fetch(`${baseUrl}/api/audio/${DEFAULT_CONTROL_SONG_ID}`, {
          headers: { range: 'bytes=0-1', 'if-range': etag },
        });
        await matchRes.arrayBuffer();
        if (matchRes.status !== 206) {
          throw new Error(`Expected matching If-Range 206, got ${matchRes.status}`);
        }

        const staleRes = await fetch(`${baseUrl}/api/audio/${DEFAULT_CONTROL_SONG_ID}`, {
          headers: { range: 'bytes=0-1', 'if-range': '"stale"' },
        });
        await staleRes.arrayBuffer();
        if (staleRes.status !== 200) {
          throw new Error(`Expected stale If-Range 200, got ${staleRes.status}`);
        }

        const err416 = await fetch(`${baseUrl}/api/audio/${DEFAULT_CONTROL_SONG_ID}`, {
          headers: { range: 'bytes=100-' },
        });
        await err416.arrayBuffer();
        if (err416.status !== 416) {
          throw new Error(`Expected 416, got ${err416.status}`);
        }

        const headRes = await fetch(`${baseUrl}/api/audio/${DEFAULT_CONTROL_SONG_ID}`, { method: 'HEAD' });
        if (headRes.status !== 200 || (await headRes.text()) !== '') {
          throw new Error(`Expected HEAD 200 empty body, got ${headRes.status}`);
        }

        return { status: rangeRes.status, contentType: rangeRes.headers.get('content-type') };
      },
    );

    await runCheck(
      'render_loopback',
      'local-render',
      'GET discovery (/trending,/browse) & Vercel /suggestions',
      'unified-discovery',
      async () => {
        const [tr, br, renderSug, vercelSug] = await Promise.all([
          fetch(`${baseUrl}/api/trending?language=hindi`),
          fetch(`${baseUrl}/api/browse?language=hindi`),
          fetch(`${baseUrl}/api/songs/${DEFAULT_CONTROL_SONG_ID}/suggestions?format=normalized`),
          invokeVercelHandler(vercelSuggestions, {
            url: `/api/songs/${DEFAULT_CONTROL_SONG_ID}/suggestions?format=normalized`,
            query: { id: DEFAULT_CONTROL_SONG_ID, format: 'normalized' },
          }),
        ]);
        const trJson = await tr.json();
        const brJson = await br.json();
        const vercelSugJson = vercelSug.json();
        if (tr.status !== 200 || !Array.isArray(trJson?.data?.songs)) {
          throw new Error(`Trending failed: ${tr.status}`);
        }
        if (br.status !== 200 || !Array.isArray(brJson?.data?.charts)) {
          throw new Error(`Browse failed: ${br.status}`);
        }
        if (renderSug.status !== 404) {
          throw new Error(`Expected Render /suggestions 404 when capability disabled, got ${renderSug.status}`);
        }
        if (vercelSug.status !== 200 || !Array.isArray(vercelSugJson?.data)) {
          throw new Error(`Vercel suggestions failed: ${vercelSug.status}`);
        }
        return { status: tr.status, contentType: tr.headers.get('content-type') };
      },
    );
  } finally {
    server.closeAllConnections?.();
    await new Promise((done) => server.close(done));
  }

  return { mode: 'local', rows, exitCode: computeExitCode(rows) };
}

async function boundedFetch(fetchImpl, url, init, timeoutMs, budgetRemainingMs) {
  const effectiveMs = Math.max(1, Math.min(timeoutMs, budgetRemainingMs));
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort(new DOMException(`Probe exceeded ${effectiveMs}ms`, 'TimeoutError'));
  }, effectiveMs);
  try {
    return await fetchImpl(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function readSnippetSafe(response, maxBytes = 4096, signal = null) {
  if (signal?.aborted) {
    await cancelStreamNonBlocking(response?.body);
    return { text: '', timedOut: true };
  }
  if (!response?.body) {
    let timerCleanup = () => {};
    try {
      const textPromise = Promise.resolve(response?.text?.() ?? '').catch(() => '');
      const text = signal
        ? await Promise.race([
            textPromise,
            new Promise((_, reject) => {
              const onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
              signal.addEventListener('abort', onAbort, { once: true });
              timerCleanup = () => signal.removeEventListener('abort', onAbort);
            }),
          ])
        : await textPromise;
      return { text: String(text || '').slice(0, maxBytes), timedOut: false };
    } catch {
      return { text: '', timedOut: Boolean(signal?.aborted) };
    } finally {
      timerCleanup();
    }
  }
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  let onAbort = null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        onAbort = () => reject(signal.reason || new DOMException('Aborted', 'AbortError'));
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : null;
  try {
    while (total < maxBytes) {
      const readCall = reader.read();
      const { done, value } = abortPromise ? await Promise.race([readCall, abortPromise]) : await readCall;
      if (done) break;
      if (!value) continue;
      const take = Math.min(value.byteLength, maxBytes - total);
      chunks.push(take === value.byteLength ? value : value.subarray(0, take));
      total += take;
    }
    return {
      text: Buffer.concat(chunks.map((c) => Buffer.from(c.buffer, c.byteOffset, c.byteLength))).toString('utf8'),
      timedOut: false,
    };
  } catch (error) {
    const timedOut = Boolean(signal?.aborted) || error?.name === 'AbortError' || error?.name === 'TimeoutError';
    return { text: '', timedOut };
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    await cancelStreamNonBlocking(reader);
    try {
      reader.releaseLock();
    } catch {
      // Ignore if stream lock already released.
    }
  }
}

/**
 * Execute one bounded read-only HTTP probe with max 1 transient retry,
 * Retry-After 429 budget check, and immediate challenge/HTML stop.
 */
export async function executeBoundedProbe({
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  budgetEndMs,
  probeTimeoutMs = DEFAULT_PROBE_DEADLINE_MS,
  url,
  init = {},
  readBody = true,
  maxBytes = 512 * 1024,
}) {
  let attempts = 0;
  while (attempts < 2) {
    attempts++;
    const remaining = budgetEndMs - now();
    if (remaining <= 50) {
      return {
        ok: false,
        faultCode: 'ORIGIN_TIMEOUT',
        status: 0,
        contentType: '-',
        detail: 'Total diagnostic budget exhausted',
      };
    }

    const effectiveMs = Math.max(1, Math.min(probeTimeoutMs, remaining));
    const controller = new AbortController();
    const timer = setTimeout(() => {
      controller.abort(new DOMException(`Probe exceeded ${effectiveMs}ms`, 'TimeoutError'));
    }, effectiveMs);

    try {
      let response;
      try {
        response = await fetchImpl(url, { method: 'GET', redirect: 'manual', ...init, signal: controller.signal });
      } catch (error) {
        const isTimeout = error?.name === 'TimeoutError' || error?.name === 'AbortError';
        if (attempts === 1 && !isTimeout && budgetEndMs - now() > 250) {
          continue;
        }
        return {
          ok: false,
          faultCode: isTimeout ? 'ORIGIN_TIMEOUT' : 'ORIGIN_UNREACHABLE',
          status: 0,
          contentType: '-',
          detail: isTimeout ? 'Probe deadline reached' : error?.message || 'Network failure',
        };
      }

      const status = response.status;
      const contentType = response.headers?.get?.('content-type') || '-';
      const isHtml = String(contentType || '').toLowerCase().includes('text/html');

      if ((status === 429 || status === 403 || status === 503) && isHtml) {
        await cancelStreamNonBlocking(response.body);
        return {
          ok: false,
          faultCode: 'CHALLENGE_DETECTED',
          status,
          contentType,
          detail: `Challenge/HTML interstitial detected on ${status}`,
        };
      }

      if (status === 429) {
        const retryAfterSec = parseRetryAfterSeconds(response.headers?.get?.('retry-after') || '', now());
        const { text: snippet, timedOut: snippetTimedOut } = await readSnippetSafe(response, 4096, controller.signal);
        if (snippetTimedOut || controller.signal.aborted) {
          return {
            ok: false,
            faultCode: isHtml ? 'CHALLENGE_DETECTED' : 'ORIGIN_TIMEOUT',
            status,
            contentType,
            detail: isHtml ? 'Challenge/HTML interstitial timed out on 429' : 'Probe body read timed out on 429',
          };
        }
        if (looksLikeChallengePayload(status, contentType, snippet)) {
          return {
            ok: false,
            faultCode: 'CHALLENGE_DETECTED',
            status,
            contentType,
            detail: 'Challenge/WAF interstitial detected on 429',
          };
        }
        if (looksLikeRegionRestriction(snippet)) {
          return {
            ok: false,
            faultCode: 'ENV_RESTRICTED',
            status,
            contentType,
            detail: 'Explicit region restriction observed',
          };
        }
        const waitMs = retryAfterSec !== null ? retryAfterSec * 1000 : null;
        if (
          attempts === 1 &&
          waitMs !== null &&
          waitMs <= MAX_RETRY_AFTER_WAIT_MS &&
          waitMs <= budgetEndMs - now() - 1000
        ) {
          clearTimeout(timer);
          await sleep(waitMs);
          continue;
        }
        return {
          ok: false,
          faultCode: 'RATE_LIMITED',
          status,
          contentType,
          retryAfterSec,
          detail:
            retryAfterSec !== null
              ? `Rate limited (Retry-After: ${retryAfterSec}s)`
              : 'Rate limited (429)',
        };
      }

      if (status >= 300 && status < 400) {
        const location = response.headers?.get?.('location') || '';
        await cancelStreamNonBlocking(response.body);
        return { ok: true, status, contentType, location, response };
      }

      if (!readBody) {
        const shouldInspectSnippet = status >= 400 || (status === 200 && !/^audio\//i.test(contentType));
        let snippet = '';
        if (shouldInspectSnippet) {
          const read = await readSnippetSafe(response, 2048, controller.signal);
          if (read.timedOut || controller.signal.aborted) {
            return {
              ok: false,
              faultCode: isHtml ? 'CHALLENGE_DETECTED' : 'ORIGIN_TIMEOUT',
              status,
              contentType,
              detail: isHtml ? 'Challenge/HTML interstitial timed out during body read' : 'Probe body read timed out',
            };
          }
          snippet = read.text;
        } else {
          await cancelStreamNonBlocking(response.body);
        }
        if (looksLikeChallengePayload(status, contentType, snippet)) {
          return {
            ok: false,
            faultCode: 'CHALLENGE_DETECTED',
            status,
            contentType,
            detail: 'Challenge/WAF interstitial detected',
          };
        }
        if (looksLikeRegionRestriction(snippet)) {
          return {
            ok: false,
            faultCode: 'ENV_RESTRICTED',
            status,
            contentType,
            detail: 'Explicit region restriction observed',
          };
        }
        return { ok: status >= 200 && status < 300, status, contentType, snippet, response };
      }

      const { text: snippet, timedOut: snippetTimedOut } = await readSnippetSafe(response, maxBytes, controller.signal);
      if (snippetTimedOut || controller.signal.aborted) {
        return {
          ok: false,
          faultCode: isHtml ? 'CHALLENGE_DETECTED' : 'ORIGIN_TIMEOUT',
          status,
          contentType,
          detail: isHtml ? 'Challenge/HTML interstitial timed out during body read' : 'Probe body read timed out',
        };
      }
      if (looksLikeChallengePayload(status, contentType, snippet)) {
        return {
          ok: false,
          faultCode: 'CHALLENGE_DETECTED',
          status,
          contentType,
          detail: 'Challenge/HTML interstitial detected',
        };
      }
      if (looksLikeRegionRestriction(snippet)) {
        return {
          ok: false,
          faultCode: 'ENV_RESTRICTED',
          status,
          contentType,
          detail: 'Explicit region restriction observed',
        };
      }
      if (status >= 500 && attempts === 1 && budgetEndMs - now() > 250) {
        continue;
      }
      return {
        ok: status >= 200 && status < 300,
        status,
        contentType,
        bodyText: snippet,
        response,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    ok: false,
    faultCode: 'ORIGIN_UNREACHABLE',
    status: 0,
    contentType: '-',
    detail: 'Exhausted retries',
  };
}

async function probeCdnCandidate({ fetchImpl, now, sleep, budgetEndMs, candidateUrl, probeTimeoutMs }) {
  const valid = validateAllowedCdnUrl(candidateUrl);
  if (!valid) {
    return { ok: false, status: 0, contentType: '-', detail: 'Disallowed CDN URL' };
  }
  const res = await executeBoundedProbe({
    fetchImpl,
    now,
    sleep,
    budgetEndMs,
    probeTimeoutMs,
    url: valid.href,
    init: {
      method: 'GET',
      redirect: 'error',
      headers: { range: 'bytes=0-0', 'accept-encoding': 'identity' },
    },
    readBody: false,
  });

  if (
    res.faultCode === 'CHALLENGE_DETECTED' ||
    res.faultCode === 'RATE_LIMITED' ||
    res.faultCode === 'ENV_RESTRICTED' ||
    res.faultCode === 'ORIGIN_TIMEOUT'
  ) {
    return res;
  }

  const ct = String(res.contentType || '').toLowerCase();
  if ((res.status === 200 || res.status === 206) && /^audio\//.test(ct)) {
    return { ok: true, status: res.status, contentType: res.contentType };
  }
  if (res.status === 403 || res.status === 404) {
    return {
      ok: false,
      status: res.status,
      contentType: res.contentType,
      bareForbiddenOrNotFound: true,
      detail: `CDN returned ${res.status}`,
    };
  }
  return {
    ok: false,
    status: res.status,
    contentType: res.contentType,
    detail: res.detail || `Unexpected CDN response (${res.status})`,
  };
}

async function probeOriginSurface({
  vantage,
  origin,
  expectedMode,
  songId,
  query,
  fetchImpl,
  now,
  sleep,
  budgetEndMs,
  probeTimeoutMs,
  warmTimeoutMs = probeTimeoutMs,
}) {
  const rows = [];
  let profile = 'unknown';
  let detectedMode = expectedMode;
  let capabilities = [];
  let abortedByChallenge = false;
  let haltedByChallenge = false;

  // 1. Version probe first (uses warmTimeoutMs for Render cold starts)
  const verStart = performance.now();
  const verProbe = await executeBoundedProbe({
    fetchImpl,
    now,
    sleep,
    budgetEndMs,
    probeTimeoutMs: warmTimeoutMs,
    url: `${origin}/api/version`,
  });

  if (verProbe.faultCode === 'CHALLENGE_DETECTED' || verProbe.faultCode === 'RATE_LIMITED' || verProbe.faultCode === 'ENV_RESTRICTED') {
    haltedByChallenge = verProbe.faultCode === 'CHALLENGE_DETECTED';
    rows.push(
      redactDiagnosticRow({
        stage: 'origin_version',
        vantage,
        operation: 'GET /api/version',
        elapsedMs: performance.now() - verStart,
        faultCode: verProbe.faultCode,
        status: verProbe.status,
        contentType: verProbe.contentType,
        profile,
        detail: verProbe.detail,
        retryAfterSec: verProbe.retryAfterSec,
      }),
    );
    return { rows, abortedByChallenge: true, haltedByChallenge, healthy: false };
  }

  if (verProbe.status === 404) {
    profile = 'legacy';
    rows.push(
      redactDiagnosticRow({
        stage: 'origin_version',
        vantage,
        operation: 'GET /api/version',
        elapsedMs: performance.now() - verStart,
        faultCode: 'OK',
        status: 404,
        contentType: verProbe.contentType,
        profile,
        detail: 'Legacy build predating /api/version; skipping discovery probes',
      }),
    );
  } else if (!verProbe.ok) {
    rows.push(
      redactDiagnosticRow({
        stage: 'origin_version',
        vantage,
        operation: 'GET /api/version',
        elapsedMs: performance.now() - verStart,
        faultCode: verProbe.faultCode || 'ORIGIN_UNREACHABLE',
        status: verProbe.status,
        contentType: verProbe.contentType,
        profile,
        detail: verProbe.detail,
      }),
    );
    return { rows, abortedByChallenge: false, haltedByChallenge: false, healthy: false };
  } else {
    try {
      const parsed = JSON.parse(verProbe.bodyText || '{}');
      const data = parsed?.data;
      if (parsed?.success !== true || data?.contractVersion !== 1 || !Array.isArray(data?.capabilities)) {
        throw new Error('Malformed /api/version payload');
      }
      if (expectedMode && data.mode !== expectedMode) {
        throw new Error(`Expected mode ${expectedMode}, got ${data.mode}`);
      }
      detectedMode = data.mode || detectedMode;
      capabilities = data.capabilities;
      profile = capabilities.includes('trending') || capabilities.includes('browse')
        ? `unified-discovery:${data.commit || 'unknown'}`
        : `unified-baseline:${data.commit || 'unknown'}`;
      rows.push(
        redactDiagnosticRow({
          stage: 'origin_version',
          vantage,
          operation: 'GET /api/version',
          elapsedMs: performance.now() - verStart,
          faultCode: 'OK',
          status: 200,
          contentType: verProbe.contentType,
          profile,
        }),
      );
    } catch (error) {
      rows.push(
        redactDiagnosticRow({
          stage: 'origin_version',
          vantage,
          operation: 'GET /api/version',
          elapsedMs: performance.now() - verStart,
          faultCode: 'SCHEMA_DRIFT',
          status: verProbe.status,
          contentType: verProbe.contentType,
          profile,
          detail: error?.message,
        }),
      );
    }
  }

  const audioOnly = detectedMode === 'relay' && capabilities?.includes('audio') && !capabilities.includes('search');
  if (!audioOnly) {
    // 2. Search probe (retry control query once on valid empty 200 before flagging)
    const searchStart = performance.now();
    let searchFault = 'OK';
    let searchStatus = 0;
    let searchCt = '-';
    let searchDetail = '';
    let searchRetryAfterSec = null;
    for (let attempt = 0; attempt < 2; attempt++) {
      const searchProbe = await executeBoundedProbe({
        fetchImpl,
        now,
        sleep,
        budgetEndMs,
        probeTimeoutMs,
        url: `${origin}/api/search/songs?query=${encodeURIComponent(query)}&limit=5`,
      });
      searchStatus = searchProbe.status;
      searchCt = searchProbe.contentType;
      if (searchProbe.faultCode) {
        searchFault = searchProbe.faultCode;
        searchDetail = searchProbe.detail || '';
        searchRetryAfterSec = searchProbe.retryAfterSec ?? null;
        if (searchFault === 'CHALLENGE_DETECTED' || searchFault === 'RATE_LIMITED' || searchFault === 'ENV_RESTRICTED') {
          abortedByChallenge = true;
          if (searchFault === 'CHALLENGE_DETECTED') haltedByChallenge = true;
        }
        break;
      }
      if (!searchProbe.ok) {
        searchFault = searchProbe.status === 404 ? 'ORIGIN_OUTDATED' : 'UPSTREAM_HTTP_ERROR';
        searchDetail = `Search endpoint returned HTTP ${searchProbe.status}`;
        break;
      }
      try {
        const payload = JSON.parse(searchProbe.bodyText || '{}');
        const results = payload?.data?.results;
        if (payload?.success !== true || !Array.isArray(results)) {
          searchFault = 'SCHEMA_DRIFT';
          searchDetail = 'Search response missing data.results array';
          break;
        }
        if (results.length === 0) {
          if (attempt === 0) continue;
          searchFault = 'CATALOG_MISS';
          searchDetail = 'Control search returned empty results twice';
          break;
        }
        searchFault = 'OK';
        break;
      } catch {
        searchFault = 'UPSTREAM_INVALID_JSON';
        searchDetail = 'Search endpoint returned non-JSON payload';
        break;
      }
    }
    rows.push(
      redactDiagnosticRow({
        stage: 'origin_search',
        vantage,
        operation: 'GET /api/search/songs',
        elapsedMs: performance.now() - searchStart,
        faultCode: searchFault,
        status: searchStatus,
        contentType: searchCt,
        profile,
        detail: searchDetail,
        retryAfterSec: searchRetryAfterSec,
      }),
    );
    if (abortedByChallenge) return { rows, abortedByChallenge: true, haltedByChallenge, healthy: false };
  }

  // 3. Audio probe (redirect on Vercel / byte-range on Render)
  const audioStart = performance.now();
  const isRelay = detectedMode === 'relay';
  const sendRange = detectedMode === 'relay' || detectedMode === null;
  const audioProbe = await executeBoundedProbe({
    fetchImpl,
    now,
    sleep,
    budgetEndMs,
    probeTimeoutMs,
    url: `${origin}/api/audio/${encodeURIComponent(songId)}`,
    init: sendRange ? { headers: { range: 'bytes=0-1' } } : {},
    readBody: false,
  });

  let audioFault = 'OK';
  let audioDetail = audioProbe.detail || '';
  if (audioProbe.faultCode) {
    audioFault = audioProbe.faultCode;
    if (audioFault === 'CHALLENGE_DETECTED' || audioFault === 'RATE_LIMITED' || audioFault === 'ENV_RESTRICTED') {
      abortedByChallenge = true;
      if (audioFault === 'CHALLENGE_DETECTED') haltedByChallenge = true;
    }
  } else if (!isRelay && audioProbe.status === 302) {
    if (!validateAllowedCdnUrl(audioProbe.location)) {
      audioFault = 'DECRYPT_OR_HOST_VALIDATION_FAILED';
      audioDetail = 'Redirect Location rejected by CDN allowlist';
    }
  } else if ((isRelay || detectedMode === null) && audioProbe.status === 206) {
    if (!/^audio\//i.test(audioProbe.contentType || '')) {
      audioFault = 'CDN_FETCH_REJECTED';
      audioDetail = 'Relay 206 returned non-audio content-type';
    }
  } else if (audioProbe.status === 404) {
    audioFault = 'CATALOG_MISS';
    audioDetail = 'Origin returned 404 for control song';
  } else {
    audioFault = audioProbe.status >= 500 ? 'UPSTREAM_HTTP_ERROR' : 'CDN_FETCH_REJECTED';
    audioDetail = `Unexpected audio status ${audioProbe.status}`;
  }
  rows.push(
    redactDiagnosticRow({
      stage: 'origin_audio',
      vantage,
      operation: `GET /api/audio/${songId}`,
      elapsedMs: performance.now() - audioStart,
      faultCode: audioFault,
      status: audioProbe.status,
      contentType: audioProbe.contentType,
      profile,
      detail: audioDetail,
      retryAfterSec: audioProbe.retryAfterSec,
    }),
  );
  if (abortedByChallenge) return { rows, abortedByChallenge: true, haltedByChallenge, healthy: false };

  // 4. Discovery probes ONLY when advertised by /api/version capabilities
  if (profile !== 'legacy') {
    for (const [cap, path] of [
      ['trending', '/api/trending?language=hindi'],
      ['browse', '/api/browse?language=hindi'],
    ]) {
      if (!capabilities.includes(cap)) continue;
      const capStart = performance.now();
      const probe = await executeBoundedProbe({
        fetchImpl,
        now,
        sleep,
        budgetEndMs,
        probeTimeoutMs,
        url: `${origin}${path}`,
      });
      let faultCode = probe.faultCode || 'OK';
      let detail = probe.detail || '';
      if (!probe.faultCode && !probe.ok) {
        faultCode = probe.status === 404 ? 'ORIGIN_OUTDATED' : 'UPSTREAM_HTTP_ERROR';
        detail = `${cap} returned HTTP ${probe.status}`;
      } else if (!probe.faultCode) {
        try {
          const parsed = JSON.parse(probe.bodyText || '{}');
          if (parsed?.success !== true || !parsed?.data) {
            faultCode = 'SCHEMA_DRIFT';
            detail = `Malformed ${cap} response`;
          }
        } catch {
          faultCode = 'UPSTREAM_INVALID_JSON';
          detail = `${cap} returned invalid JSON`;
        }
      }
      rows.push(
        redactDiagnosticRow({
          stage: `origin_${cap}`,
          vantage,
          operation: `GET ${path}`,
          elapsedMs: performance.now() - capStart,
          faultCode,
          status: probe.status,
          contentType: probe.contentType,
          profile,
          detail,
          retryAfterSec: probe.retryAfterSec,
        }),
      );
      if (faultCode === 'CHALLENGE_DETECTED' || faultCode === 'RATE_LIMITED' || faultCode === 'ENV_RESTRICTED') {
        abortedByChallenge = true;
        if (faultCode === 'CHALLENGE_DETECTED') haltedByChallenge = true;
        break;
      }
    }
  }

  const healthy = rows.every((r) => r.faultCode === 'OK');
  return { rows, abortedByChallenge, haltedByChallenge, healthy };
}

async function callUpstreamWithBudgetRetry({
  client,
  operation,
  params,
  probeTimeoutMs,
  budgetEndMs,
  now,
  sleep,
}) {
  for (let rateAttempt = 0; rateAttempt < 2; rateAttempt++) {
    const remaining = budgetEndMs - now();
    if (remaining <= 50) {
      return {
        ok: false,
        faultCode: 'ORIGIN_TIMEOUT',
        status: 0,
        contentType: '-',
        detail: 'Total diagnostic budget exhausted',
        retryAfterSec: null,
      };
    }
    try {
      const res = await client.call(operation, params, {
        deadlineMs: Math.min(probeTimeoutMs, remaining),
      });
      return { ok: true, res };
    } catch (error) {
      const mapped = mapUpstreamClientError(error);
      const retryAfterSec = parseRetryAfterSeconds(error?.retryAfter || '', now());
      const waitMs = retryAfterSec !== null ? retryAfterSec * 1000 : null;
      if (
        mapped.faultCode === 'RATE_LIMITED' &&
        rateAttempt === 0 &&
        waitMs !== null &&
        waitMs <= MAX_RETRY_AFTER_WAIT_MS &&
        waitMs <= budgetEndMs - now() - 1000
      ) {
        await sleep(waitMs);
        continue;
      }
      return {
        ok: false,
        faultCode: mapped.faultCode,
        status: error?.status || 0,
        contentType: '-',
        detail:
          mapped.faultCode === 'RATE_LIMITED' && retryAfterSec !== null
            ? `Rate limited (Retry-After: ${retryAfterSec}s)`
            : mapped.detail,
        retryAfterSec,
      };
    }
  }
  return {
    ok: false,
    faultCode: 'ORIGIN_UNREACHABLE',
    status: 0,
    contentType: '-',
    detail: 'Exhausted retries',
    retryAfterSec: null,
  };
}

/** Run default read-only diagnostics: offline DES -> local api.php + CDN -> Vercel -> Render. */
export async function runDefaultDiagnosticSuite({
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  songId = DEFAULT_CONTROL_SONG_ID,
  query = DEFAULT_CONTROL_QUERY,
  probeTimeoutMs = DEFAULT_PROBE_DEADLINE_MS,
  renderWarmTimeoutMs = DEFAULT_RENDER_WARM_DEADLINE_MS,
  totalBudgetMs = DEFAULT_TOTAL_BUDGET_MS,
} = {}) {
  const rows = [runDesFixtureSuite()];
  if (rows[0].faultCode !== 'OK') {
    return { mode: 'default', rows, exitCode: computeExitCode(rows) };
  }

  const budgetEndMs = now() + totalBudgetMs;

  // 1. Local raw api.php (search + song details) and local CDN probe
  const client = createSaavnClient({
    fetch: fetchImpl,
    now,
    deadlineMs: probeTimeoutMs,
  });

  const apiSearchStart = performance.now();
  let apiAborted = false;
  let haltedByChallenge = false;

  let searchCall = await callUpstreamWithBudgetRetry({
    client,
    operation: 'search.getResults',
    params: { q: query, p: 0, n: 5 },
    probeTimeoutMs,
    budgetEndMs,
    now,
    sleep,
  });
  if (
    searchCall.ok &&
    Array.isArray(searchCall.res?.data?.results) &&
    searchCall.res.data.results.length === 0
  ) {
    searchCall = await callUpstreamWithBudgetRetry({
      client,
      operation: 'search.getResults',
      params: { q: query, p: 0, n: 5 },
      probeTimeoutMs,
      budgetEndMs,
      now,
      sleep,
    });
  }

  if (!searchCall.ok) {
    if (searchCall.faultCode === 'CHALLENGE_DETECTED' || searchCall.faultCode === 'RATE_LIMITED') {
      apiAborted = true;
      if (searchCall.faultCode === 'CHALLENGE_DETECTED') haltedByChallenge = true;
    }
    rows.push(
      redactDiagnosticRow({
        stage: 'upstream_search',
        vantage: 'local-api',
        operation: 'search.getResults',
        elapsedMs: performance.now() - apiSearchStart,
        faultCode: searchCall.faultCode,
        status: searchCall.status,
        contentType: searchCall.contentType,
        profile: 'api.php:web6dot0',
        detail: searchCall.detail,
        retryAfterSec: searchCall.retryAfterSec,
      }),
    );
  } else {
    const res = searchCall.res;
    const hasArray = res?.data && typeof res.data === 'object' && Array.isArray(res.data.results);
    const faultCode = !hasArray
      ? 'SCHEMA_DRIFT'
      : res.data.results.length === 0
        ? 'CATALOG_MISS'
        : 'OK';
    rows.push(
      redactDiagnosticRow({
        stage: 'upstream_search',
        vantage: 'local-api',
        operation: 'search.getResults',
        elapsedMs: performance.now() - apiSearchStart,
        faultCode,
        status: res.status,
        contentType: res.contentType,
        profile: 'api.php:web6dot0',
        detail: faultCode === 'CATALOG_MISS' ? 'Control search returned empty results twice' : undefined,
      }),
    );
  }

  if (haltedByChallenge) {
    return { mode: 'default', rows, exitCode: computeExitCode(rows) };
  }

  let localCdnIsolatedRowIndex = -1;
  if (!apiAborted && budgetEndMs - now() > 50) {
    const detailStart = performance.now();
    const detailCall = await callUpstreamWithBudgetRetry({
      client,
      operation: 'song.getDetails',
      params: { pids: songId },
      probeTimeoutMs,
      budgetEndMs,
      now,
      sleep,
    });

    if (!detailCall.ok) {
      if (detailCall.faultCode === 'CHALLENGE_DETECTED') {
        haltedByChallenge = true;
      }
      rows.push(
        redactDiagnosticRow({
          stage: 'upstream_song_media',
          vantage: 'local-api',
          operation: 'song.getDetails',
          elapsedMs: performance.now() - detailStart,
          faultCode: detailCall.faultCode,
          status: detailCall.status,
          contentType: detailCall.contentType,
          profile: 'api.php:web6dot0',
          detail: detailCall.detail,
          retryAfterSec: detailCall.retryAfterSec,
        }),
      );
      if (haltedByChallenge) {
        return { mode: 'default', rows, exitCode: computeExitCode(rows) };
      }
    } else {
      const songRes = detailCall.res;
      const mediaCheck = await classifySongMediaResolution({
        payload: songRes.data,
        songId,
      });
      rows.push(
        redactDiagnosticRow({
          stage: 'upstream_song_media',
          vantage: 'local-api',
          operation: 'song.getDetails',
          elapsedMs: performance.now() - detailStart,
          faultCode: mediaCheck.faultCode,
          status: songRes.status,
          contentType: songRes.contentType,
          profile: 'api.php:web6dot0',
          detail: mediaCheck.detail,
        }),
      );

      if (mediaCheck.faultCode === 'OK') {
        const { song } = extractSongRecord(songRes.data, songId);
        const cdnStart = performance.now();
        const cdnCheck = await classifySongMediaResolution({
          payload: { songs: [song] },
          songId,
          probeCandidate: (candidate) =>
            probeCdnCandidate({
              fetchImpl,
              now,
              sleep,
              budgetEndMs,
              candidateUrl: candidate.url,
              probeTimeoutMs,
            }),
        });
        const row = redactDiagnosticRow({
          stage: 'local_cdn',
          vantage: 'local-cdn',
          operation: 'GET bytes=0-0',
          elapsedMs: performance.now() - cdnStart,
          faultCode: cdnCheck.faultCode,
          status: cdnCheck.status || 0,
          contentType: cdnCheck.contentType || '-',
          profile: 'aac.saavncdn.com',
          detail: cdnCheck.detail,
          retryAfterSec: cdnCheck.retryAfterSec,
        });
        if (cdnCheck.isolatedCdnFailure) {
          row.exitCodeOverride = 6;
          localCdnIsolatedRowIndex = rows.length;
        }
        rows.push(row);
        if (cdnCheck.faultCode === 'CHALLENGE_DETECTED') {
          return { mode: 'default', rows, exitCode: computeExitCode(rows) };
        }
      }
    }
  }

  // 2. Public origins (Vercel + Render)
  const vercelRes = await probeOriginSurface({
    vantage: 'vercel-public',
    origin: VERCEL_PUBLIC_ORIGIN,
    expectedMode: 'redirect',
    songId,
    query,
    fetchImpl,
    now,
    sleep,
    budgetEndMs,
    probeTimeoutMs,
  });
  rows.push(...vercelRes.rows);
  if (vercelRes.haltedByChallenge) {
    return { mode: 'default', rows, exitCode: computeExitCode(rows) };
  }

  const renderRes = await probeOriginSurface({
    vantage: 'render-public',
    origin: RENDER_PUBLIC_ORIGIN,
    expectedMode: 'relay',
    songId,
    query,
    fetchImpl,
    now,
    sleep,
    budgetEndMs,
    probeTimeoutMs,
    warmTimeoutMs: renderWarmTimeoutMs,
  });
  rows.push(...renderRes.rows);

  // Cross-vantage check: if local CDN failed with bare 403/404 while public origins succeeded,
  // keep classification at INSUFFICIENT_EVIDENCE (6) as an uncorroborated environment differential.
  if (localCdnIsolatedRowIndex !== -1 && (vercelRes.healthy || renderRes.healthy)) {
    rows[localCdnIsolatedRowIndex] = {
      ...rows[localCdnIsolatedRowIndex],
      faultCode: 'INSUFFICIENT_EVIDENCE',
      detail: 'Isolated local CDN 403/404 with healthy deployed origin (unconfirmed env differential)',
      exitCodeOverride: 6,
    };
  }

  return { mode: 'default', rows, exitCode: computeExitCode(rows) };
}

/** Run `--live --origin <loopback URL>` against an explicitly started local server. */
export async function runLiveOriginSuite({
  origin,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
  songId = DEFAULT_CONTROL_SONG_ID,
  query = DEFAULT_CONTROL_QUERY,
  probeTimeoutMs = DEFAULT_PROBE_DEADLINE_MS,
  totalBudgetMs = DEFAULT_TOTAL_BUDGET_MS,
}) {
  const rows = [runDesFixtureSuite()];
  if (rows[0].faultCode !== 'OK') {
    return { mode: 'live-origin', rows, exitCode: computeExitCode(rows) };
  }

  const budgetEndMs = now() + totalBudgetMs;
  const originRes = await probeOriginSurface({
    vantage: 'local-origin',
    origin,
    expectedMode: null,
    songId,
    query,
    fetchImpl,
    now,
    sleep,
    budgetEndMs,
    probeTimeoutMs,
  });
  rows.push(...originRes.rows);
  return { mode: 'live-origin', rows, exitCode: computeExitCode(rows) };
}

function mapUpstreamClientError(error) {
  if (!(error instanceof UpstreamError)) {
    return { faultCode: 'ORIGIN_UNREACHABLE', detail: error?.message || 'Network failure' };
  }
  switch (error.code) {
    case 'CHALLENGE':
      return { faultCode: 'CHALLENGE_DETECTED', detail: 'Challenge/HTML response detected' };
    case 'RATE_LIMITED':
      return { faultCode: 'RATE_LIMITED', detail: 'Upstream returned 429' };
    case 'INVALID_JSON':
      return { faultCode: 'UPSTREAM_INVALID_JSON', detail: 'Upstream returned invalid JSON' };
    case 'TIMEOUT':
      return { faultCode: 'ORIGIN_TIMEOUT', detail: 'Upstream probe timed out' };
    case 'RESPONSE_TOO_LARGE':
      return { faultCode: 'SCHEMA_DRIFT', detail: 'Upstream payload exceeded 512 KiB' };
    default:
      return { faultCode: 'UPSTREAM_HTTP_ERROR', detail: error.message || 'Upstream HTTP error' };
  }
}

function validateLoopbackOrigin(rawOrigin) {
  if (typeof rawOrigin !== 'string' || !rawOrigin.trim()) return null;
  const parsed = URL.parse(rawOrigin.trim());
  if (!parsed || parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname)) {
    return null;
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) return null;
  if (parsed.pathname && parsed.pathname !== '/') return null;
  return parsed.origin;
}

/** Parse CLI arguments strictly, throwing CLI config errors on invalid flags. */
export function parseCliArgs(argv) {
  const opts = {
    local: false,
    live: false,
    origin: null,
    json: false,
    help: false,
    songId: DEFAULT_CONTROL_SONG_ID,
    query: DEFAULT_CONTROL_QUERY,
  };

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--local') opts.local = true;
    else if (arg === '--live') opts.live = true;
    else if (arg === '--json') opts.json = true;
    else if (arg === '--help' || arg === '-h') opts.help = true;
    else if (arg === '--origin') {
      opts.origin = argv[++i] ?? '';
    } else if (arg.startsWith('--origin=')) {
      opts.origin = arg.slice('--origin='.length);
    } else if (arg === '--song-id') {
      opts.songId = argv[++i] ?? '';
    } else if (arg.startsWith('--song-id=')) {
      opts.songId = arg.slice('--song-id='.length);
    } else if (arg === '--query') {
      opts.query = argv[++i] ?? '';
    } else if (arg.startsWith('--query=')) {
      opts.query = arg.slice('--query='.length);
    } else {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
  }

  if (opts.local && opts.live) {
    throw new Error('--local and --live cannot be combined');
  }
  if (opts.live) {
    const validOrigin = validateLoopbackOrigin(opts.origin);
    if (!validOrigin) {
      throw new Error('--live requires --origin with an http://127.0.0.1, localhost, or [::1] loopback URL');
    }
    opts.origin = validOrigin;
  } else if (opts.origin !== null) {
    throw new Error('--origin requires --live');
  }
  if (!SAFE_ID_RE.test(opts.songId)) {
    throw new Error('Invalid --song-id');
  }
  if (!opts.query || opts.query.trim().length > 100) {
    throw new Error('Invalid --query');
  }
  opts.query = opts.query.trim();
  return opts;
}

/** Format diagnostic results as TSV or JSON (strictly redacted). */
export function formatReport(result, { json = false } = {}) {
  const rows = (result.rows || []).map((row) => redactDiagnosticRow(row));
  if (json) {
    return JSON.stringify(
      {
        mode: result.mode,
        exitCode: result.exitCode,
        rows,
      },
      null,
      2,
    );
  }
  const header = 'stage\tvantage\toperation\telapsedMs\tfaultCode\tstatus\tcontentType\tprofile';
  const lines = rows.map((r) =>
    [r.stage, r.vantage, r.operation, r.elapsedMs, r.faultCode, r.status, r.contentType, r.profile]
      .map((cell) => String(cell).replace(/[\t\r\n]+/g, ' '))
      .join('\t'),
  );
  return [header, ...lines].join('\n');
}

async function main() {
  let opts;
  try {
    opts = parseCliArgs(process.argv.slice(2));
  } catch (error) {
    const report = {
      mode: 'cli',
      exitCode: 1,
      rows: [
        redactDiagnosticRow({
          stage: 'cli_config',
          vantage: 'local',
          operation: 'parseCliArgs',
          elapsedMs: 0,
          faultCode: 'CLI_CONFIG_ERROR',
          status: 0,
          contentType: '-',
          profile: '-',
          detail: error?.message,
        }),
      ],
    };
    console.error(error?.message);
    console.log(formatReport(report, { json: process.argv.includes('--json') }));
    process.exit(1);
  }

  if (opts.help) {
    console.log(
      [
        'Usage: node scripts/diagnose-saavn.mjs [--local | --live --origin <http://127.0.0.1:PORT>] [--json] [--song-id ID] [--query Q]',
        '  --local   Deterministic offline DES + in-process Vercel + loopback Render fixture check',
        '  --live    Probe an explicitly started loopback server against live upstream',
        '  default   Offline DES fixture + bounded read-only probes across api.php, CDN, Vercel, and Render',
      ].join('\n'),
    );
    process.exit(0);
  }

  let result;
  if (opts.local) {
    result = await runLocalDiagnosticSuite();
  } else if (opts.live) {
    result = await runLiveOriginSuite({ origin: opts.origin, songId: opts.songId, query: opts.query });
  } else {
    result = await runDefaultDiagnosticSuite({ songId: opts.songId, query: opts.query });
  }

  console.log(formatReport(result, { json: opts.json }));
  process.exit(result.exitCode);
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((error) => {
    console.error(redactDiagnosticString(error?.message || 'Unexpected diagnostic error'));
    process.exit(1);
  });
}
