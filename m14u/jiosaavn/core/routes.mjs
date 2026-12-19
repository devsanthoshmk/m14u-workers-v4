import {
  DEFAULT_VERCEL_DEADLINE_MS,
  RequestValidationError,
  UpstreamError,
  cancelStreamNonBlocking,
  createSaavnClient,
  looksLikeCdnChallenge,
  parseLanguageCsv,
  readBoundedSnippet,
} from './client.mjs';
import { selectAudioCandidates } from './des.mjs';
import {
  decodeEntities,
  hasOnlyContradictingTrendingItems,
  isValidBrowseChartsPayload,
  isValidBrowseModulePayload,
  isValidTrendingPayload,
  normalizeAlbum,
  normalizeAlbumSummary,
  normalizeArtist,
  normalizeBrowseResponse,
  normalizeLegacyVercelSearchSongs,
  normalizePlaylist,
  normalizePlaylistSummary,
  parseProviderCount,
  normalizeSearch,
  normalizeSearchAlbums,
  normalizeSearchArtists,
  normalizeSearchPlaylists,
  normalizeSearchSongs,
  normalizeSong,
  normalizeTrendingResponse,
} from './normalize.mjs';

const SAFE_ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const AUDIO_QUALITIES = ['96', '160', '320'];
const ALLOWED_SHARE_HOSTS = new Set(['www.jiosaavn.com', 'jiosaavn.com', 'www.saavn.com', 'saavn.com']);
const MAX_LINK_LENGTH = 512;
const SORT_KEYS = new Set(['popularity', 'latest', 'alphabetical']);
const SORT_ORDERS = new Set(['asc', 'desc']);
const TRENDING_TYPES = new Set(['songs', 'playlists', 'albums']);
const BROWSE_TYPES = new Set(['charts', 'moods', 'genres', 'featuredPlaylists']);
const BASE_VERCEL_CAPABILITIES = ['search', 'audio', 'version'];
const DISCOVERY_CAPABILITIES = ['suggestions', 'trending', 'browse'];
const BASE_RENDER_CAPABILITIES = ['search', 'audio', 'version', 'albums', 'playlists', 'artists'];
const RENDER_DISCOVERY_CAPABILITIES = ['trending', 'browse'];
const CATALOG_CAPABILITIES = ['catalog-search', 'albums', 'playlists', 'artists', 'lyrics', 'feeds', 'channels', 'radio', 'podcasts'];
export const WORKER_CAPABILITIES = ['search', 'audio', 'version', ...DISCOVERY_CAPABILITIES, ...CATALOG_CAPABILITIES];
export const AUDIO_RELAY_CAPABILITIES = ['audio', 'version'];
const FEED_ROUTES = {
  '/api/albums/new': ['content.getAlbums', normalizeAlbumSummary],
  '/api/playlists/featured': ['content.getFeaturedPlaylists', normalizePlaylistSummary],
};

function normalizeRadioStation(item) {
  if (!isPlainObject(item) || typeof item.title !== 'string' || !item.title.trim()) {
    throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected featured station payload shape');
  }
  const query = typeof item.more_info?.query === 'string' ? item.more_info.query.trim() : '';
  const id = (typeof item.id === 'string' && item.id.trim()) || query;
  if (!id) throw new UpstreamError('INVALID_PAYLOAD', 'Featured station has no ID or query');
  return { id, name: decodeEntities(item.title), image: item.image || null, type: 'radio_station' };
}

function readPodcastPage(params) {
  const season = parseOptionalBoundedInt(params, 'season', { defaultValue: 1, min: 1, max: 100 });
  const page = parseOptionalBoundedInt(params, 'page', { defaultValue: 1, min: 1, max: 1000 });
  const limit = parseOptionalBoundedInt(params, 'limit', { defaultValue: 20, min: 1, max: 50 });
  if (season === null || page === null || limit === null) {
    throw new RequestValidationError('Invalid podcast pagination', 400);
  }
  return { season_number: season, p: page, n: limit };
}

function normalizePodcastEntity(item) {
  return {
    id: item.id,
    name: decodeEntities(item.title),
    url: typeof item.perma_url === 'string' ? item.perma_url : '',
    image: typeof item.image === 'string' ? item.image : null,
    language: typeof item.language === 'string' ? item.language : null,
    description: typeof item.more_info?.description === 'string' ? decodeEntities(item.more_info.description) : null,
    duration: Number(item.more_info?.duration) || null,
  };
}

function podcastToken(item) {
  const url = typeof item.perma_url === 'string' && URL.parse(item.perma_url);
  const token = url?.pathname?.split('/').filter(Boolean).at(-1);
  return url?.protocol === 'https:' && ALLOWED_SHARE_HOSTS.has(url.hostname) && url.pathname.startsWith('/shows/') &&
    token && /^[A-Za-z0-9_,-]{1,64}$/.test(token) ? token : null;
}

function buildBaseHeaders(originProfile) {
  const headers = {
    'access-control-allow-origin': '*',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  };
  if (originProfile === 'render') {
    headers['access-control-expose-headers'] =
      'Accept-Ranges, Content-Length, Content-Range, ETag, Last-Modified';
  }
  return headers;
}

function jsonResponse(status, payload, { method = 'GET', originProfile = 'vercel', extraHeaders = {} } = {}) {
  const headers = {
    ...buildBaseHeaders(originProfile),
    'content-type': 'application/json; charset=utf-8',
    ...extraHeaders,
  };
  return {
    status,
    headers,
    body: method === 'HEAD' ? null : JSON.stringify(payload),
  };
}

function emptyResponse(status, { originProfile = 'vercel', extraHeaders = {} } = {}) {
  return {
    status,
    headers: {
      ...buildBaseHeaders(originProfile),
      ...extraHeaders,
    },
    body: null,
  };
}

function parseBoundedInt(raw, { defaultValue, min, max, zeroToDefault = false }) {
  if (raw === null || raw === undefined || raw === '') return defaultValue;
  if (!/^-?\d+$/.test(String(raw).trim())) return null;
  const num = Number(raw);
  if (!Number.isSafeInteger(num) || num < min || num > max) return null;
  if (zeroToDefault && num === 0) return defaultValue;
  return num;
}

function parseOptionalBoundedInt(searchParams, key, options) {
  const values = searchParams.getAll(key);
  if (values.length === 0) return options.defaultValue;
  if (values.length > 1) return null;
  return parseBoundedInt(values[0], options);
}

/**
 * Strictly parse a JioSaavn/Saavn share link into its entity token without
 * fetching the supplied URL or accepting foreign hosts.
 */
export function parseShareLinkToken(rawLink, entityType) {
  if (typeof rawLink !== 'string') return null;
  const trimmed = rawLink.trim();
  if (!trimmed || trimmed.length > MAX_LINK_LENGTH || /[\u0000-\u001f\u007f\s\\#]/.test(trimmed)) {
    return null;
  }
  const authMatch = trimmed.match(/^https:\/\/([^/?#]+)(?:[/?]|$)/);
  if (!authMatch || !ALLOWED_SHARE_HOSTS.has(authMatch[1])) {
    return null;
  }
  const parsed = URL.parse(trimmed);
  if (
    !parsed ||
    parsed.protocol !== 'https:' ||
    !ALLOWED_SHARE_HOSTS.has(parsed.hostname) ||
    parsed.username ||
    parsed.password ||
    parsed.port ||
    parsed.hash
  ) {
    return null;
  }

  let match = null;
  if (entityType === 'song') {
    match = parsed.pathname.match(/^\/song\/[^/]+\/([A-Za-z0-9_-]{1,64})\/?$/);
  } else if (entityType === 'album') {
    match = parsed.pathname.match(/^\/album\/[^/]+\/([A-Za-z0-9_-]{1,64})\/?$/);
  } else if (entityType === 'artist') {
    match = parsed.pathname.match(/^\/artist\/[^/]+\/([A-Za-z0-9_-]{1,64})\/?$/);
  } else if (entityType === 'playlist') {
    match = parsed.pathname.match(/^\/(?:featured|s\/playlist)\/(?:[^/]+\/)+([A-Za-z0-9_-]{1,64})\/?$/);
  }
  return match ? match[1] : null;
}

function parseOriginFormTarget(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl) return null;
  if (!rawUrl.startsWith('/') || rawUrl.startsWith('//') || rawUrl.includes('\\')) return null;
  const qIdx = rawUrl.indexOf('?');
  const hIdx = rawUrl.indexOf('#');
  if (hIdx !== -1 && (qIdx === -1 || hIdx < qIdx)) return null;
  const rawPath = qIdx === -1 ? rawUrl : rawUrl.slice(0, qIdx);
  const parsed = URL.parse(`http://localhost${rawUrl}`);
  if (!parsed) return null;
  return { rawPath, pathname: parsed.pathname, searchParams: parsed.searchParams };
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isEmptyEntityPayload(data) {
  return (Array.isArray(data) && data.length === 0) || (isPlainObject(data) && Object.keys(data).length === 0);
}

function isValidEntityRow(candidate) {
  return isPlainObject(candidate) && typeof candidate.id === 'string' && candidate.id.trim().length > 0;
}

function isEntityList(value) {
  return Array.isArray(value) && value.every(isValidEntityRow);
}

function hasValidOptionalEntityLists(data, keys) {
  return keys.every((key) => data[key] == null || isEntityList(data[key]));
}

function isValidArtistDetailsPayload(data) {
  return (
    isPlainObject(data) &&
    (isValidEntityRow(data) || (typeof data.artistId === 'string' && data.artistId.trim().length > 0)) &&
    hasValidOptionalEntityLists(data, ['topSongs', 'topAlbums', 'singles', 'similarArtists'])
  );
}

function isExactLookupSong(candidate, id) {
  return isPlainObject(candidate) && candidate.id === id;
}

const SONG_DETAILS_ENVELOPE_KEYS = new Set(['modules']);

function isValidSongDetailsPayload(data, queriedIds = []) {
  if (isEmptyEntityPayload(data)) return true;
  if (!isPlainObject(data)) return false;
  if (queriedIds.some((id) => Object.hasOwn(data, id) && isExactLookupSong(data[id], id))) {
    return true;
  }
  if (data.songs !== undefined) {
    return isEntityList(data.songs);
  }
  const keys = Object.keys(data);
  if (
    keys.length > 0 &&
    keys.every((key) => SONG_DETAILS_ENVELOPE_KEYS.has(key)) &&
    (data.modules === undefined || isPlainObject(data.modules))
  ) {
    return true;
  }
  return queriedIds.some((id) => Object.hasOwn(data, id) && isValidEntityRow(data[id]));
}

function isValidWebApiSongPayload(data) {
  if (isEmptyEntityPayload(data)) return true;
  if (!isPlainObject(data)) return false;
  return isEntityList(data.songs);
}

function isValidSuggestionsPayload(raw) {
  if (!isPlainObject(raw)) return false;
  if (Object.keys(raw).length === 0) return true;
  const hasStationId = typeof raw.stationid === 'string' && raw.stationid.trim().length > 0;
  const numericKeys = Object.keys(raw).filter((key) => /^\d+$/.test(key));
  if (!hasStationId && numericKeys.length === 0) return false;
  return numericKeys.every((key) => {
    const slot = raw[key];
    if (slot === null) return true;
    return isPlainObject(slot) && isValidEntityRow(slot.song);
  });
}

function isValidAutocompletePayload(data) {
  if (!isPlainObject(data)) return false;
  const sectionKeys = ['topquery', 'songs', 'albums', 'artists', 'playlists'];
  const sections = sectionKeys.map((key) => data[key]).filter((section) => section != null);
  return sections.length > 0 && sections.every(
    (section) => isEmptyEntityPayload(section) || (
      isPlainObject(section) && (
        isEntityList(section.data) || (Object.hasOwn(section, 'data') && section.data === null)
      )
    ),
  );
}

function decodedPayload(data, decode) {
  return decode ? { success: true, meta: { entitiesDecoded: true }, data } : { success: true, data };
}

function pagedPayload(data, decode, { page, limit = null, returnedCount, total: rawTotal, lastPage }) {
  const total = parseProviderCount(rawTotal);
  // Upstream search and playlist calls accept both 0 and 1 for the first page.
  // Artist list calls omit a limit and use zero-based pages with a last_page flag.
  const offset = limit === null ? (page === 0 ? 0 : null) : Math.max(0, page - 1) * limit;
  let hasMore = null;
  if (total === 0) {
    hasMore = false;
  } else if (typeof lastPage === 'boolean') {
    hasMore = !lastPage;
  } else if (total !== null && offset !== null) {
    hasMore = offset + (limit ?? returnedCount) < total;
  }
  const followingPage = limit === null ? page + 1 : Math.max(1, page) + 1;
  const nextPage = hasMore === false || followingPage > 1000 ? null : followingPage;
  const payload = decodedPayload(data, decode);
  return {
    ...payload,
    meta: { ...payload.meta, pagination: { page, limit, returnedCount, total, hasMore, nextPage } },
  };
}

export function resolveSongFromLookup(payload, id) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (Array.isArray(payload.songs)) {
    const exact = payload.songs.find((item) => isExactLookupSong(item, id));
    if (exact) return exact;
  }
  if (Object.hasOwn(payload, id)) {
    const direct = payload[id];
    if (isExactLookupSong(direct, id)) return direct;
  }
  return null;
}

function isAcceptableAudioProbe(response) {
  if (response.status !== 200 && response.status !== 206) return false;
  const ct = (response.headers?.get?.('content-type') || '').trim().toLowerCase();
  if (!/^audio\//.test(ct)) {
    return false;
  }
  if (response.status === 206) {
    const contentRange = (response.headers?.get?.('content-range') || '').trim();
    const match = contentRange.match(/^bytes 0-0\/(\d+|\*)$/i);
    if (!match) return false;
    if (match[1] !== '*' && Number(match[1]) < 1) return false;
  }
  return true;
}

async function hasAtLeastOneMediaByte(response, signal) {
  if (!response?.body || typeof response.body.getReader !== 'function') {
    await cancelStreamNonBlocking(response?.body);
    return false;
  }
  if (signal?.aborted) {
    await cancelStreamNonBlocking(response.body);
    throw signal.reason || new UpstreamError('TIMEOUT', 'JioSaavn audio lookup timed out');
  }
  const reader = response.body.getReader();
  let onAbort = null;
  const abortPromise = signal
    ? new Promise((_, reject) => {
        onAbort = () => reject(signal.reason || new UpstreamError('TIMEOUT', 'JioSaavn audio lookup timed out'));
        signal.addEventListener('abort', onAbort, { once: true });
      })
    : null;
  try {
    while (true) {
      const readPromise = reader.read();
      if (abortPromise) readPromise.catch(() => {});
      const { done, value } = abortPromise
        ? await Promise.race([readPromise, abortPromise])
        : await readPromise;
      if (done) return false;
      if (value && value.byteLength >= 1) return true;
    }
  } finally {
    if (signal && onAbort) signal.removeEventListener('abort', onAbort);
    await cancelStreamNonBlocking(reader);
    try {
      reader.releaseLock();
    } catch {
      // Ignore if stream lock is already released.
    }
  }
}

function reconcileFrameworkId(frameworkParams, pathId) {
  if (!frameworkParams || frameworkParams.id === undefined || frameworkParams.id === null) {
    return true;
  }
  return typeof frameworkParams.id === 'string' && frameworkParams.id === pathId;
}

function mapStandardUpstreamError(error) {
  if (error instanceof RequestValidationError) {
    return { status: error.status, message: error.message };
  }
  if (error instanceof UpstreamError && error.code === 'TIMEOUT') {
    return { status: 504, message: 'JioSaavn upstream timed out' };
  }
  return { status: 502, message: 'JioSaavn upstream unavailable' };
}

function suggestionTextKey(value) {
  return typeof value === 'string' ? value.normalize('NFKC').trim().toLowerCase() : '';
}

function suggestionTitleKey(value) {
  // Soundtrack singles often carry a film credit absent from the album title.
  return suggestionTextKey(value)
    .replace(/\s*(?:\(\s*from\s+[^()]+\)|\[\s*from\s+[^\[\]]+\])\s*$/iu, '')
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
    .trim();
}

function suggestionArtists(song) {
  return [...(song.artists.primary || []), ...(song.artists.all || [])];
}

async function findArtistSuggestions(client, { songId, limit, languages, budget, decode }) {
  const seedLookup = await client.call('song.getDetails', { pids: songId }, { budget, languages });
  if (!isValidSongDetailsPayload(seedLookup.data, [songId])) {
    throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song lookup payload shape');
  }
  const seed = resolveSongFromLookup(seedLookup.data, songId);
  if (!seed) return [];

  const seedSong = normalizeSong(seed, { decode: true });
  const artist = suggestionArtists(seedSong).map(({ name }) =>
    typeof name === 'string' ? name.trim() : '',
  ).find(Boolean);
  if (!artist || artist.length > 300) return [];

  const poolSize = Math.min(100, Math.max(20, limit * 2 + 1));
  const { data } = await client.call('search.getResults', { q: artist, p: 0, n: poolSize }, { budget, languages });
  if (!isEntityList(data?.results)) {
    throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song search payload shape');
  }

  const artistKey = suggestionTextKey(artist);
  const seenIds = new Set([songId]);
  const seenTitles = new Set([suggestionTitleKey(seedSong.name)]);
  const songs = [];
  for (const candidate of data.results.slice(0, poolSize)) {
    if (!SAFE_ID_RE.test(candidate.id) || seenIds.has(candidate.id) || (candidate.type && candidate.type !== 'song')) {
      continue;
    }
    const song = normalizeSong(candidate, { decode: true });
    const title = suggestionTitleKey(song.name);
    const language = suggestionTextKey(song.language);
    if (!title || seenTitles.has(title) || (language && languages.length && !languages.includes(language))) continue;
    if (!suggestionArtists(song).some(({ name }) => suggestionTextKey(name) === artistKey)) continue;
    seenIds.add(song.id);
    seenTitles.add(title);
    songs.push(decode ? song : normalizeSong(candidate));
    if (songs.length >= limit) break;
  }
  return songs;
}

/**
 * Create the unified origin-aware JioSaavn API router.
 */
export function createRouter({
  mode = 'redirect',
  originProfile = 'vercel',
  commitSha = 'dev',
  enableDiscovery = false,
  extendedCatalog = false,
  capabilities = null,
  client: injectedClient = null,
  fetch: fetchImpl = null,
  fetchMedia = null,
  now = () => Date.now(),
  deadlineMs = DEFAULT_VERCEL_DEADLINE_MS,
  probeTimeoutMs = 3000,
} = {}) {
  const defaultCapabilities =
    originProfile === 'render'
      ? enableDiscovery
        ? [...BASE_RENDER_CAPABILITIES, ...RENDER_DISCOVERY_CAPABILITIES]
        : BASE_RENDER_CAPABILITIES
      : enableDiscovery
        ? [...BASE_VERCEL_CAPABILITIES, ...DISCOVERY_CAPABILITIES]
        : BASE_VERCEL_CAPABILITIES;
  const capabilitySet = new Set(Array.isArray(capabilities) ? capabilities : [
    ...defaultCapabilities,
    ...(extendedCatalog ? CATALOG_CAPABILITIES : []),
  ]);
  const client = injectedClient || createSaavnClient({ fetch: fetchImpl, now, deadlineMs });
  const mediaFetch = fetchMedia ?? fetchImpl;
  const doFetchMedia = (...args) => mediaFetch ? mediaFetch(...args) : globalThis.fetch(...args);

  async function probeAudioCandidates(candidates, budget) {
    for (const candidate of candidates) {
      if (budget.remainingMs() <= 50) {
        throw new UpstreamError('TIMEOUT', 'JioSaavn audio lookup timed out');
      }
      const probeDeadline = Math.min(probeTimeoutMs, budget.remainingMs());
      const probeController = new AbortController();
      const probeTimer = setTimeout(() => {
        probeController.abort(new DOMException('Audio probe timed out', 'TimeoutError'));
      }, probeDeadline);

      let probeOutcome;
      try {
        probeOutcome = await budget.runWithAttemptSignal(async (attemptSignal) => {
          const combined = AbortSignal.any([attemptSignal, probeController.signal]);
          const response = await doFetchMedia(candidate.url, {
            method: 'GET',
            // Workers reject the 'error' fetch option. Reject redirect statuses below.
            redirect: 'manual',
            headers: {
              range: 'bytes=0-0',
              'accept-encoding': 'identity',
            },
            signal: combined,
          });
          if (isAcceptableAudioProbe(response)) {
            const hasByte = await hasAtLeastOneMediaByte(response, combined);
            return hasByte ? { kind: 'ok' } : { kind: 'abort' };
          }
          // Check challenge markers/content-type before 404/410 bitrate fallback.
          if (response.status === 404 || response.status === 410) {
            const ct = (response.headers?.get?.('content-type') || '').trim().toLowerCase();
            if (ct.includes('text/html')) {
              await cancelStreamNonBlocking(response.body);
              return { kind: 'abort' };
            }
            const snippet = await readBoundedSnippet(response, 4096, combined);
            if (combined.aborted) {
              throw combined.reason || new UpstreamError('TIMEOUT', 'JioSaavn audio lookup timed out');
            }
            if (looksLikeCdnChallenge(ct, snippet)) {
              return { kind: 'abort' };
            }
            return { kind: 'fallback' };
          }
          await cancelStreamNonBlocking(response.body);
          return { kind: 'abort' };
        });
      } catch (error) {
        if (error instanceof UpstreamError && error.code === 'TIMEOUT') {
          throw error;
        }
        if (error?.name === 'TimeoutError' || probeController.signal.aborted) {
          throw new UpstreamError('TIMEOUT', 'JioSaavn audio lookup timed out');
        }
        // Never fall back across bitrate candidates on transport errors.
        return null;
      } finally {
        clearTimeout(probeTimer);
      }

      if (probeOutcome.kind === 'ok') {
        return candidate;
      }
      if (probeOutcome.kind === 'fallback') {
        continue;
      }
      return null;
    }
    return null;
  }

  async function resolveAudioLookup({ id, signal, quality }) {
    const budget = client.createBudget(deadlineMs, signal);
    try {
      const { data } = await client.call('song.getDetails', { pids: id }, { budget });
      if (!isValidSongDetailsPayload(data, [id])) {
        throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song lookup payload shape');
      }
      const song = resolveSongFromLookup(data, id);
      if (!song) {
        return { kind: 'not_found' };
      }
      const available = selectAudioCandidates(song);
      const candidates = quality
        ? available.filter((candidate) => candidate.quality === `${quality}kbps`)
        : available;
      if (candidates.length === 0) {
        return { kind: quality ? 'quality_unavailable' : 'no_media' };
      }
      return { kind: 'ok', song, candidates, budget };
    } catch (error) {
      return { kind: 'error', error };
    }
  }

  async function handleAudioRedirect({ id, method, signal, quality }) {
    const lookup = await resolveAudioLookup({ id, signal, quality });
    if (lookup.kind === 'quality_unavailable') {
      return jsonResponse(404, { success: false, message: 'Audio quality unavailable' }, { method, originProfile });
    }
    if (lookup.kind === 'not_found') {
      return jsonResponse(404, { success: false, message: 'Song not found' }, { method, originProfile });
    }
    if (lookup.kind === 'no_media') {
      return jsonResponse(502, { success: false, message: 'No playable audio URL' }, { method, originProfile });
    }
    if (lookup.kind === 'error') {
      const err = lookup.error;
      if (err instanceof UpstreamError) {
        if (err.code === 'TIMEOUT') {
          return jsonResponse(504, { success: false, message: 'JioSaavn audio lookup timed out' }, { method, originProfile });
        }
        if (err.code === 'RESPONSE_TOO_LARGE') {
          return jsonResponse(502, { success: false, message: 'Upstream response too large' }, { method, originProfile });
        }
        if (err.code === 'HTTP_ERROR' || err.code === 'RATE_LIMITED' || err.code === 'CHALLENGE' || err.code === 'UPSTREAM_ERROR') {
          return jsonResponse(502, { success: false, message: 'JioSaavn lookup failed' }, { method, originProfile });
        }
      }
      return jsonResponse(502, { success: false, message: 'JioSaavn audio unavailable' }, { method, originProfile });
    }

    try {
      const chosen = await probeAudioCandidates(lookup.candidates, lookup.budget);
      if (!chosen) {
        return jsonResponse(502, { success: false, message: 'No playable audio URL' }, { method, originProfile });
      }
      return emptyResponse(302, {
        originProfile,
        extraHeaders: { location: chosen.url, 'x-audio-quality': chosen.quality },
      });
    } catch (error) {
      if (error instanceof UpstreamError && error.code === 'TIMEOUT') {
        return jsonResponse(504, { success: false, message: 'JioSaavn audio lookup timed out' }, { method, originProfile });
      }
      return jsonResponse(502, { success: false, message: 'JioSaavn audio unavailable' }, { method, originProfile });
    }
  }

  async function handle({ method = 'GET', url, frameworkParams = null, signal = null } = {}) {
    const upperMethod = String(method || 'GET').toUpperCase();

    if (upperMethod === 'OPTIONS') {
      return emptyResponse(204, {
        originProfile,
        extraHeaders: {
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': 'Range, If-Range, Content-Type',
          'access-control-max-age': '86400',
        },
      });
    }

    if (upperMethod !== 'GET' && upperMethod !== 'HEAD') {
      return jsonResponse(
        405,
        { success: false, message: 'Method not allowed' },
        { method: upperMethod, originProfile, extraHeaders: { allow: 'GET, HEAD, OPTIONS' } },
      );
    }

    const parsedTarget = parseOriginFormTarget(url);
    if (!parsedTarget && !(frameworkParams && typeof frameworkParams === 'object')) {
      return jsonResponse(400, { success: false, message: 'Invalid request URL' }, { method: upperMethod, originProfile });
    }

    const rawPath = parsedTarget ? parsedTarget.rawPath : '';
    const searchParams = parsedTarget ? parsedTarget.searchParams : new URLSearchParams();
    if (!parsedTarget && frameworkParams) {
      for (const [k, v] of Object.entries(frameworkParams)) {
        if (typeof v === 'string') searchParams.set(k, v);
      }
    }

    // 1. /api/version
    if (rawPath === '/api/version') {
      if (!capabilitySet.has('version')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      return jsonResponse(
        200,
        {
          success: true,
          data: {
            contractVersion: 1,
            commit: commitSha,
            mode,
            capabilities: [...capabilitySet],
            ...(capabilitySet.has('audio') && { audioQualities: AUDIO_QUALITIES.map(Number) }),
          },
        },
        { method: upperMethod, originProfile },
      );
    }

    // 2. /api/search/songs
    if (rawPath === '/api/search/songs') {
      if (!capabilitySet.has('search')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const queryValues = searchParams.getAll('query');
      const query = queryValues.length === 1 ? queryValues[0].trim() : '';
      const defaultLimit = originProfile === 'vercel' ? 20 : 10;
      const requestedLimit = parseOptionalBoundedInt(searchParams, 'limit', {
        defaultValue: defaultLimit,
        min: originProfile === 'render' ? 0 : 1,
        max: 100,
        zeroToDefault: originProfile === 'render',
      });
      const page = parseOptionalBoundedInt(searchParams, 'page', {
        defaultValue: 0,
        min: 0,
        max: 1000,
      });
      if (!query || query.length > 300 || requestedLimit === null || page === null) {
        return jsonResponse(
          400,
          { success: false, message: 'Invalid search parameters' },
          { method: upperMethod, originProfile },
        );
      }

      let languages = [];
      try {
        languages = parseLanguageCsv(searchParams);
      } catch (error) {
        return jsonResponse(400, { success: false, message: error.message }, { method: upperMethod, originProfile });
      }

      // Search upstream caps rows at 40; use that same window for offsets.
      const limit = searchParams.get('pagination') === 'gateway-v1' ? Math.min(requestedLimit, 40) : requestedLimit;
      const normalizedFormat = searchParams.get('format') === 'normalized';
      try {
        // Upstream computes start = (p - 1) * n + 1, so p=0 yields negative start values.
        const { data } = await client.call(
          'search.getResults',
          { q: query, p: Math.max(1, page), n: limit },
          { signal, languages },
        );
        if (!isPlainObject(data) || !isEntityList(data.results)) {
          return jsonResponse(
            502,
            { success: false, message: 'JioSaavn search unavailable' },
            { method: upperMethod, originProfile },
          );
        }
        const results = !normalizedFormat && originProfile === 'vercel'
          ? normalizeLegacyVercelSearchSongs(data, limit)
          : normalizeSearchSongs(data, limit, { decode: normalizedFormat, preserveTotals: !normalizedFormat });
        return jsonResponse(
          200,
          pagedPayload(results, normalizedFormat, { page, limit, total: data.total, returnedCount: results.results.length }),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(
          mapped.status,
          { success: false, message: mapped.status === 502 ? 'JioSaavn search unavailable' : mapped.message },
          { method: upperMethod, originProfile },
        );
      }
    }

    // 3. /api/audio/:id
    if (rawPath === '/api/audio' || rawPath.startsWith('/api/audio/') || (!rawPath && frameworkParams?.id !== undefined)) {
      if (!capabilitySet.has('audio')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      let rawId = '';
      if (rawPath === '/api/audio' || rawPath.startsWith('/api/audio/')) {
        const match = rawPath.match(/^\/api\/audio\/([A-Za-z0-9_-]{1,64})$/);
        if (!match) {
          return jsonResponse(400, { success: false, message: 'Invalid song ID' }, { method: upperMethod, originProfile });
        }
        const pathId = match[1];
        const explicitIds = searchParams.getAll('id');
        if (explicitIds.length > 1 || (explicitIds.length === 1 && explicitIds[0] !== pathId)) {
          return jsonResponse(400, { success: false, message: 'Invalid song ID' }, { method: upperMethod, originProfile });
        }
        if (!reconcileFrameworkId(frameworkParams, pathId)) {
          return jsonResponse(400, { success: false, message: 'Invalid song ID' }, { method: upperMethod, originProfile });
        }
        rawId = pathId;
      } else if (!rawPath && typeof frameworkParams?.id === 'string') {
        rawId = frameworkParams.id;
      }

      if (!SAFE_ID_RE.test(rawId)) {
        return jsonResponse(400, { success: false, message: 'Invalid song ID' }, { method: upperMethod, originProfile });
      }

      const qualities = searchParams.getAll('quality');
      const [quality] = qualities;
      if (qualities.length > 1 || (qualities.length === 1 && !AUDIO_QUALITIES.includes(quality))) {
        return jsonResponse(400, { success: false, message: 'Invalid audio quality' }, { method: upperMethod, originProfile });
      }

      if (mode === 'redirect') {
        return handleAudioRedirect({ id: rawId, method: upperMethod, signal, quality });
      }

      // In relay mode, return resolved candidates descriptor so web.mjs can handle streaming relay
      const lookup = await resolveAudioLookup({ id: rawId, signal, quality });
      return { status: 200, relayLookup: lookup, songId: rawId };
    }

    // 4. /api/songs
    if (rawPath === '/api/songs') {
      if (!capabilitySet.has('search')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const idsRaw = searchParams.get('ids');
      const linkRaw = searchParams.get('link');
      if (searchParams.getAll('ids').length > 1 || searchParams.getAll('link').length > 1) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      if (!idsRaw && !linkRaw) {
        return jsonResponse(
          400,
          { success: false, message: 'Either song IDs or link is required' },
          { method: upperMethod, originProfile },
        );
      }

      const decode = searchParams.get('format') === 'normalized';
      try {
        if (linkRaw) {
          const token = parseShareLinkToken(linkRaw, 'song');
          if (!token) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          const { data } = await client.call('webapi.get', { token, type: 'song' }, { signal });
          if (!isValidWebApiSongPayload(data)) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song payload shape');
          }
          if (!Array.isArray(data?.songs) || data.songs.length === 0) {
            return jsonResponse(404, { success: false, message: 'song not found' }, { method: upperMethod, originProfile });
          }
          const songs = data.songs.map((song) => normalizeSong(song, { decode }));
          return jsonResponse(
            200,
            decodedPayload(songs, decode),
            { method: upperMethod, originProfile },
          );
        }

        const ids = idsRaw.split(',').map((s) => s.trim());
        if (ids.length === 0 || ids.length > 50 || ids.some((id) => !SAFE_ID_RE.test(id))) {
          return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
        }
        const uniqueIds = [...new Set(ids)];
        const { data } = await client.call('song.getDetails', { pids: uniqueIds.join(',') }, { signal });
        if (!isValidSongDetailsPayload(data, uniqueIds)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song lookup payload shape');
        }
        const matched = uniqueIds.map((id) => resolveSongFromLookup(data, id)).filter(Boolean);
        if (matched.length === 0) {
          return jsonResponse(404, { success: false, message: 'song not found' }, { method: upperMethod, originProfile });
        }
        const songs = matched.map((song) => normalizeSong(song, { decode }));
        return jsonResponse(
          200,
          decodedPayload(songs, decode),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 5. /api/songs/:id/suggestions
    if (rawPath.startsWith('/api/songs/') && rawPath.endsWith('/suggestions')) {
      if (!capabilitySet.has('suggestions')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const match = rawPath.match(/^\/api\/songs\/([A-Za-z0-9_-]{1,64})\/suggestions$/);
      if (!match || !reconcileFrameworkId(frameworkParams, match[1])) {
        return jsonResponse(400, { success: false, message: 'Invalid song ID' }, { method: upperMethod, originProfile });
      }
      const songId = match[1];
      const limit = parseOptionalBoundedInt(searchParams, 'limit', {
        defaultValue: 10,
        min: originProfile === 'render' ? 0 : 1,
        max: 50,
        zeroToDefault: originProfile === 'render',
      });
      if (limit === null) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }

      let languages = [];
      try {
        languages = parseLanguageCsv(searchParams);
      } catch (error) {
        return jsonResponse(400, { success: false, message: error.message }, { method: upperMethod, originProfile });
      }

      const decode = searchParams.get('format') === 'normalized';
      const legacyRender = originProfile === 'render' && !decode;
      const budget = client.createBudget(deadlineMs, signal);
      const responseOptions = { method: upperMethod, originProfile };
      const isWorker = originProfile === 'cloudflare';
      // Leave time for song details and search if radio stalls on this Worker placement.
      const radioBudget = isWorker ? client.createBudget(Math.min(1500, deadlineMs / 2), signal) : budget;
      const native = await getNativeSuggestions();
      if (!isWorker || native.status === 200 || signal?.aborted) return native;

      try {
        const songs = await findArtistSuggestions(client, { songId, limit, languages, budget, decode });
        if (songs.length === 0) {
          return jsonResponse(404, { success: false, message: 'no suggestions found for the given song' }, responseOptions);
        }
        return jsonResponse(200, {
          success: true,
          meta: { suggestionSource: 'artist-search', ...(decode && { entitiesDecoded: true }) },
          data: songs,
        }, responseOptions);
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, responseOptions);
      }

      async function getNativeSuggestions() {
        let stageStep = 'create_station';
        try {
          let stationRes;
          try {
            stationRes = await client.call(
              'webradio.createEntityStation',
              {
                entity_id: JSON.stringify([encodeURIComponent(songId)]),
                entity_type: 'queue',
              },
              { budget: radioBudget, languages },
            );
          } catch (error) {
            if (legacyRender && error instanceof UpstreamError && error.code === 'HTTP_ERROR') {
              return jsonResponse(
                500,
                { success: false, message: 'could not create station' },
                { method: upperMethod, originProfile },
              );
            }
            throw error;
          }
          const stationId = stationRes?.data?.stationid;
          if (typeof stationId !== 'string' || !stationId.trim()) {
            if (originProfile === 'render') {
              const d = stationRes?.data;
              console.error({
                stage: 'suggestions_station_missing',
                dataType: Array.isArray(d) ? 'array' : typeof d,
                length: Array.isArray(d) ? d.length : null,
                keys: d && typeof d === 'object' && !Array.isArray(d) ? Object.keys(d).slice(0, 10) : null,
                status: stationRes?.status ?? null,
                contentType: stationRes?.contentType ?? null,
              });
            }
            if (legacyRender) {
              return jsonResponse(
                500,
                { success: false, message: 'could not create station' },
                { method: upperMethod, originProfile },
              );
            }
            return jsonResponse(
              502,
              { success: false, message: 'JioSaavn upstream unavailable' },
              { method: upperMethod, originProfile },
            );
          }

          stageStep = 'get_song';
          let suggestionsRes;
          try {
            suggestionsRes = await client.call(
              'webradio.getSong',
              {
                stationid: stationId,
                k: limit,
              },
              { budget: radioBudget, languages },
            );
          } catch (error) {
            const emptyRadioMsg =
              error instanceof UpstreamError &&
              error.code === 'UPSTREAM_ERROR' &&
              /no new song found/i.test(error.detail?.errorMsg || '');
            if (emptyRadioMsg || (legacyRender && error instanceof UpstreamError && error.code === 'HTTP_ERROR')) {
              return jsonResponse(
                404,
                { success: false, message: 'no suggestions found for the given song' },
                { method: upperMethod, originProfile },
              );
            }
            throw error;
          }
          const raw = suggestionsRes?.data;
          if (!isValidSuggestionsPayload(raw)) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song suggestions payload shape');
          }

          if (legacyRender) {
            const songs = [];
            for (const [key, entry] of Object.entries(raw)) {
              if (key === 'stationid' || !entry || typeof entry !== 'object') continue;
              const candidate = entry.song;
              if (!candidate || typeof candidate !== 'object') continue;
              songs.push(normalizeSong(candidate, { decode: false }));
              if (songs.length >= limit) break;
            }
            return jsonResponse(200, { success: true, data: songs }, { method: upperMethod, originProfile });
          }

          const seenIds = new Set([songId]);
          const songs = [];
          for (const [key, entry] of Object.entries(raw)) {
            if (key === 'stationid' || !entry || typeof entry !== 'object') continue;
            const candidate = entry.song;
            if (!candidate || typeof candidate !== 'object' || typeof candidate.id !== 'string' || !candidate.id) {
              continue;
            }
            if (seenIds.has(candidate.id)) continue;
            const song = normalizeSong(candidate, { decode });
            if (isWorker && (!SAFE_ID_RE.test(song.id) || song.type !== 'song' || !suggestionTextKey(song.name))) continue;
            seenIds.add(candidate.id);
            songs.push(song);
            if (songs.length >= limit) break;
          }

          if (songs.length === 0) {
            return jsonResponse(
              404,
              { success: false, message: 'no suggestions found for the given song' },
              { method: upperMethod, originProfile },
            );
          }

          const meta = {
            ...(decode && { entitiesDecoded: true }),
            ...(isWorker && { suggestionSource: 'radio' }),
          };
          return jsonResponse(200, {
            success: true,
            ...(Object.keys(meta).length && { meta }),
            data: songs,
          }, responseOptions);
        } catch (error) {
          if (originProfile === 'render') {
            console.error({
              stage: 'suggestions_upstream_error',
              step: stageStep,
              code: error?.code || error?.name || 'ERROR',
              status: error?.status ?? null,
              detail: error?.detail ?? null,
            });
          }
          const mapped = mapStandardUpstreamError(error);
          return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
        }
      }
    }

    // Resolve lyrics using the song's metadata. Some lyric-bearing rows leave lyrics_id blank.
    if (rawPath.startsWith('/api/songs/') && rawPath.endsWith('/lyrics')) {
      const responseOptions = { method: upperMethod, originProfile };
      if (!capabilitySet.has('lyrics')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, responseOptions);
      }
      const songId = rawPath.match(/^\/api\/songs\/([A-Za-z0-9_-]{1,64})\/lyrics$/)?.[1];
      if (!songId) {
        return jsonResponse(400, { success: false, message: 'Invalid song ID' }, responseOptions);
      }
      try {
        const budget = client.createBudget(deadlineMs, signal);
        const lookup = await client.call('song.getDetails', { pids: songId }, { budget });
        if (!isValidSongDetailsPayload(lookup.data, [songId])) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song lookup payload shape');
        }
        const song = resolveSongFromLookup(lookup.data, songId);
        if (!song) return jsonResponse(404, { success: false, message: 'song not found' }, responseOptions);

        const lyricsId = song.more_info?.lyrics_id;
        let data;
        try {
          ({ data } = await client.call('lyrics.getLyrics', {
            lyrics_id: typeof lyricsId === 'string' && SAFE_ID_RE.test(lyricsId) ? lyricsId : songId,
          }, { budget }));
        } catch (error) {
          const hasLyrics = song.more_info?.has_lyrics;
          if (hasLyrics !== 'true' && hasLyrics !== true &&
              error instanceof UpstreamError && error.code === 'UPSTREAM_ERROR' &&
              error.detail?.statusValue === 'failure' &&
              error.detail?.errorMsg === 'Something went wrong please try again') {
            return jsonResponse(404, { success: false, message: 'lyrics not found' }, responseOptions);
          }
          throw error;
        }
        if (!isPlainObject(data) || typeof data.lyrics !== 'string') {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected lyrics payload shape');
        }
        const lyrics = decodeEntities(data.lyrics.replace(/<br\s*\/?>/gi, '\n')).trim();
        if (!lyrics) return jsonResponse(404, { success: false, message: 'lyrics not found' }, responseOptions);
        const copyright = typeof data.lyrics_copyright === 'string' ? decodeEntities(data.lyrics_copyright) : null;
        return jsonResponse(200, { success: true, data: { id: songId, lyrics, copyright } }, responseOptions);
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, responseOptions);
      }
    }

    // 6. /api/songs/:id
    if (rawPath.startsWith('/api/songs/')) {
      if (!capabilitySet.has('search')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const match = rawPath.match(/^\/api\/songs\/([A-Za-z0-9_-]{1,64})$/);
      if (!match || !reconcileFrameworkId(frameworkParams, match[1])) {
        return jsonResponse(400, { success: false, message: 'Invalid song ID' }, { method: upperMethod, originProfile });
      }
      const songId = match[1];
      const decode = searchParams.get('format') === 'normalized';
      try {
        const { data } = await client.call('song.getDetails', { pids: songId }, { signal });
        if (!isValidSongDetailsPayload(data, [songId])) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected song lookup payload shape');
        }
        const matched = resolveSongFromLookup(data, songId);
        if (!matched) {
          return jsonResponse(404, { success: false, message: 'song not found' }, { method: upperMethod, originProfile });
        }
        const songs = [normalizeSong(matched, { decode })];
        return jsonResponse(
          200,
          decodedPayload(songs, decode),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 7. /api/trending
    if (rawPath === '/api/trending') {
      if (!capabilitySet.has('trending')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      let languages;
      try {
        languages = parseLanguageCsv(searchParams);
      } catch (error) {
        return jsonResponse(400, { success: false, message: error.message }, { method: upperMethod, originProfile });
      }
      const typeValues = searchParams.getAll('type');
      if (typeValues.length > 1) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      const type = typeValues[0] || null;
      if (type !== null && !TRENDING_TYPES.has(type)) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }

      const entityTypeMap = { songs: 'song', playlists: 'playlist', albums: 'album' };
      const budget = client.createBudget(deadlineMs, signal);

      try {
        if (languages.length === 0) {
          const launchRes = await client.call('webapi.getLaunchData', {}, { budget, languages: [] });
          if (!isValidBrowseModulePayload(launchRes.data)) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected launch data payload shape');
          }
          const data = normalizeTrendingResponse({
            trendingPayloads: [],
            launchData: launchRes.data,
            languages: [],
            requestedLanguages: [],
            failedLanguages: [],
            type,
          });
          return jsonResponse(
            200,
            { success: true, meta: { entitiesDecoded: true }, data },
            { method: upperMethod, originProfile },
          );
        }

        const settled = await Promise.allSettled(
          languages.map(async (lang) => {
            const params = { entity_language: lang };
            if (type) params.entity_type = entityTypeMap[type];
            const res = await client.call('content.getTrending', params, {
              budget,
              languages: [lang],
            });
            if (!isValidTrendingPayload(res.data)) {
              throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected trending payload shape');
            }
            if (hasOnlyContradictingTrendingItems(res.data, lang)) {
              throw new UpstreamError('INVALID_PAYLOAD', 'Trending payload language mismatch');
            }
            return { language: lang, payload: res.data };
          }),
        );

        const trendingPayloads = [];
        const succeededLanguages = [];
        const failedLanguages = [];
        let firstError = null;
        for (let i = 0; i < settled.length; i++) {
          const item = settled[i];
          const targetLang = languages[i];
          if (item.status === 'fulfilled') {
            trendingPayloads.push(item.value);
            succeededLanguages.push(item.value.language);
          } else {
            failedLanguages.push(targetLang);
            if (!firstError) firstError = item.reason;
          }
        }

        if (trendingPayloads.length === 0) {
          throw firstError || new UpstreamError('INVALID_PAYLOAD', 'Unexpected trending payload shape');
        }

        let launchData = null;
        const normalizedPreview = normalizeTrendingResponse({
          trendingPayloads,
          languages: succeededLanguages,
          requestedLanguages: languages,
          failedLanguages,
          type,
        });
        const hasAnyItems =
          normalizedPreview.songs.length > 0 ||
          normalizedPreview.playlists.length > 0 ||
          normalizedPreview.albums.length > 0;

        if (!hasAnyItems) {
          const launchRes = await client.call('webapi.getLaunchData', {}, { budget, languages: succeededLanguages });
          if (!isValidBrowseModulePayload(launchRes.data)) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected launch data payload shape');
          }
          launchData = launchRes.data;
        }

        const data = launchData
          ? normalizeTrendingResponse({
              trendingPayloads,
              launchData,
              languages: succeededLanguages,
              requestedLanguages: languages,
              failedLanguages,
              type,
            })
          : normalizedPreview;

        return jsonResponse(
          200,
          { success: true, meta: { entitiesDecoded: true }, data },
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 8. /api/browse
    if (rawPath === '/api/browse') {
      if (!capabilitySet.has('browse')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      let languages;
      try {
        languages = parseLanguageCsv(searchParams);
      } catch (error) {
        return jsonResponse(400, { success: false, message: error.message }, { method: upperMethod, originProfile });
      }
      const typeValues = searchParams.getAll('type');
      if (typeValues.length > 1) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      const type = typeValues[0] || null;
      if (type !== null && !BROWSE_TYPES.has(type)) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }

      const budget = client.createBudget(deadlineMs, signal);
      try {
        const needCharts = !type || type === 'charts';
        const needLaunchOrModules = !type || type !== 'charts';
        const needBrowseModules = !type || type === 'moods' || type === 'genres' || type === 'featuredPlaylists';

        const [launchRes, modulesRes, chartsRes] = await Promise.allSettled([
          needLaunchOrModules ? client.call('webapi.getLaunchData', {}, { budget, languages }) : Promise.resolve(null),
          needBrowseModules ? client.call('content.getBrowseModules', {}, { budget, languages }) : Promise.resolve(null),
          needCharts ? client.call('content.getCharts', {}, { budget, languages }) : Promise.resolve(null),
        ]);

        const launchData = launchRes.status === 'fulfilled' && launchRes.value ? launchRes.value.data : null;
        const browseModules = modulesRes.status === 'fulfilled' && modulesRes.value ? modulesRes.value.data : null;
        const chartsData = chartsRes.status === 'fulfilled' && chartsRes.value ? chartsRes.value.data : null;

        if (needLaunchOrModules && launchRes.status === 'fulfilled' && !isValidBrowseModulePayload(launchData)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Malformed browse launch data');
        }
        const isEmptyPlainObj =
          Boolean(browseModules) &&
          typeof browseModules === 'object' &&
          !Array.isArray(browseModules) &&
          Object.keys(browseModules).length === 0;
        if (
          needBrowseModules &&
          modulesRes.status === 'fulfilled' &&
          !(isEmptyPlainObj && launchData) &&
          !isValidBrowseModulePayload(browseModules)
        ) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Malformed browse modules');
        }
        if (needCharts && chartsRes.status === 'fulfilled' && !isValidBrowseChartsPayload(chartsData)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Malformed browse charts');
        }

        const failedSubCall =
          (needLaunchOrModules && launchRes.status === 'rejected' && launchRes.reason) ||
          (needBrowseModules && modulesRes.status === 'rejected' && modulesRes.reason) ||
          (needCharts && chartsRes.status === 'rejected' && chartsRes.reason) ||
          null;
        if (failedSubCall) {
          throw failedSubCall;
        }

        if (!launchData && !browseModules && !chartsData) {
          throw new UpstreamError('NETWORK_ERROR', 'JioSaavn upstream unavailable');
        }

        let data = normalizeBrowseResponse({
          launchData,
          browseModules,
          chartsData,
          languages,
          type,
        });

        // Live JioSaavn browse_discover channels store playlists behind channel.getDetails rather than embedded items[].
        const needMoodEnrichment = (!type || type === 'moods') && !data.moods.some((mod) => mod.items.length > 0);
        const needGenreEnrichment = (!type || type === 'genres') && !data.genres.some((mod) => mod.items.length > 0);
        if ((needMoodEnrichment || needGenreEnrichment) && budget.remainingMs() > 100) {
          const moodTargetIds = needMoodEnrichment
            ? data.moods.slice(0, 2).map((m) => m.id).filter((id) => SAFE_ID_RE.test(id))
            : [];
          const genreTargetIds = needGenreEnrichment
            ? data.genres.slice(0, 3).map((g) => g.id).filter((id) => SAFE_ID_RE.test(id))
            : [];
          const channelIds = [...new Set([...moodTargetIds, ...genreTargetIds])];
          if (channelIds.length > 0) {
            const fetchedChannels = await Promise.allSettled(
              channelIds.map(async (channelId) => {
                const res = await client.call('channel.getDetails', { channel_id: channelId }, { budget, languages });
                return { channelId, data: res?.data };
              }),
            );
            const itemsByChannel = new Map();
            for (const entry of fetchedChannels) {
              if (entry.status !== 'fulfilled') continue;
              const rawChan = entry.value.data;
              if (!isPlainObject(rawChan)) continue;
              const playlists = Array.isArray(rawChan.top_playlists)
                ? rawChan.top_playlists
                : Array.isArray(rawChan.list)
                  ? rawChan.list
                  : [];
              if (playlists.length > 0) {
                itemsByChannel.set(entry.value.channelId, playlists);
              }
            }
            if (itemsByChannel.size > 0) {
              const attachItems = (obj) => {
                if (!isPlainObject(obj) || !Array.isArray(obj.browse_discover)) return obj;
                return {
                  ...obj,
                  browse_discover: obj.browse_discover.map((ch) =>
                    itemsByChannel.has(ch?.id) ? { ...ch, items: itemsByChannel.get(ch.id) } : ch,
                  ),
                };
              };
              data = normalizeBrowseResponse({
                launchData: attachItems(launchData),
                browseModules: attachItems(browseModules),
                chartsData,
                languages,
                type,
              });
            }
          }
        }

        return jsonResponse(
          200,
          { success: true, meta: { entitiesDecoded: true }, data },
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    const feed = Object.hasOwn(FEED_ROUTES, rawPath) ? FEED_ROUTES[rawPath] : null;
    if (feed || rawPath === '/api/radio/stations' || rawPath.startsWith('/api/channels/')) {
      const responseOptions = { method: upperMethod, originProfile };
      const channel = rawPath.startsWith('/api/channels/');
      const capability = feed ? 'feeds' : channel ? 'channels' : 'radio';
      if (!capabilitySet.has(capability)) return jsonResponse(404, { success: false, message: 'Not found' }, responseOptions);
      try {
        const languages = parseLanguageCsv(searchParams);
        if (feed) {
          const page = parseOptionalBoundedInt(searchParams, 'page', { defaultValue: 1, min: 1, max: 1000 });
          const limit = parseOptionalBoundedInt(searchParams, 'limit', { defaultValue: 30, min: 1, max: 50 });
          if (page === null || limit === null) {
            return jsonResponse(400, { success: false, message: 'Invalid pagination' }, responseOptions);
          }
          const [operation, normalize] = feed;
          const { data } = await client.call(operation, { p: page, n: limit }, { signal, languages });
          if (!isPlainObject(data) || !isEntityList(data.data) ||
              typeof data.count !== 'number' || typeof data.last_page !== 'boolean') {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected catalog feed payload shape');
          }
          return jsonResponse(200, { success: true, data: {
            page, limit, total: data.count, lastPage: data.last_page, results: data.data.map(item => normalize(item)),
          } }, responseOptions);
        }
        if (channel) {
          const id = rawPath.match(/^\/api\/channels\/([A-Za-z0-9_-]{1,64})$/)?.[1];
          if (!id) return jsonResponse(400, { success: false, message: 'Invalid channel ID' }, responseOptions);
          const { data } = await client.call('channel.getDetails', { channel_id: id }, { signal, languages });
          if (data?.available === '0' || data?.available === 'false') {
            return jsonResponse(404, { success: false, message: 'channel not found' }, responseOptions);
          }
          if (!isPlainObject(data) || !hasValidOptionalEntityLists(data, ['top_playlists', 'top_albums', 'top_songs']) ||
              !['top_playlists', 'top_albums', 'top_songs'].some(key => Array.isArray(data[key]))) {
            if (Array.isArray(data?.modules) && data.modules.length === 0) {
              return jsonResponse(404, { success: false, message: 'channel not found' }, responseOptions);
            }
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected channel details payload shape');
          }
          return jsonResponse(200, { success: true, data: {
            id,
            language: typeof data.language === 'string' ? data.language : null,
            playlists: (data.top_playlists || []).map(item => normalizePlaylistSummary(item)),
            albums: (data.top_albums || []).map(item => normalizeAlbumSummary(item)),
            songs: (data.top_songs || []).map(item => normalizeSong(item, { decode: true })),
          } }, responseOptions);
        }
        const { data } = await client.call('webradio.getFeaturedStations', {}, { signal, languages });
        if (!Array.isArray(data)) throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected featured station payload shape');
        return jsonResponse(200, { success: true, data: data.map(normalizeRadioStation) }, responseOptions);
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, responseOptions);
      }
    }

    if (['/api/podcasts', '/api/podcasts/show', '/api/podcasts/episode'].includes(rawPath)) {
      const responseOptions = { method: upperMethod, originProfile };
      if (!capabilitySet.has('podcasts')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, responseOptions);
      }
      try {
        const languages = parseLanguageCsv(searchParams);
        if (rawPath === '/api/podcasts') {
          const { data } = await client.call('content.getBrowseModules', {}, { signal, languages });
          if (!isEntityList(data?.top_shows?.shows)) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected featured podcasts payload shape');
          }
          const results = data.top_shows.shows.map(item => ({
            ...normalizePodcastEntity(item),
            token: podcastToken(item),
          }));
          return jsonResponse(200, { success: true, data: { results } }, responseOptions);
        }

        const token = searchParams.get('token');
        if (searchParams.getAll('token').length !== 1 || !/^[A-Za-z0-9_,-]{1,64}$/.test(token)) {
          return jsonResponse(400, { success: false, message: 'Invalid podcast token' }, responseOptions);
        }
        const type = rawPath.endsWith('/show') ? 'show' : 'episode';
        const result = await client.call('webapi.get', {
          token,
          type,
          ...(type === 'show' ? readPodcastPage(searchParams) : {}),
        }, { signal, languages });
        const { data } = result;
        if (type === 'episode') {
          const episode = data?.episodes?.[0];
          if (episode?.id === '' || (Array.isArray(data?.episodes) && !data.episodes.length)) {
            return jsonResponse(404, { success: false, message: 'episode not found' }, responseOptions);
          }
          if (!isValidEntityRow(episode)) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected episode payload shape');
          }
          return jsonResponse(200, { success: true, data: normalizePodcastEntity(episode) }, responseOptions);
        }
        if (data?.status === 'failure' && data?.message === 'season not available') {
          return jsonResponse(404, { success: false, message: 'podcast or season not found' }, responseOptions);
        }
        if (!isValidEntityRow(data?.show_details) || !isEntityList(data.seasons) || !isEntityList(data.episodes)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected podcast payload shape');
        }
        return jsonResponse(200, { success: true, data: {
          show: normalizePodcastEntity(data.show_details),
          seasons: data.seasons.map(item => ({
            ...normalizePodcastEntity(item),
            number: Number(item.more_info?.season_number) || null,
          })),
          episodes: data.episodes.map(item => ({
            ...normalizePodcastEntity(item),
            token: podcastToken(item),
          })),
        } }, responseOptions);
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, responseOptions);
      }
    }

    // Legacy Render compatibility remains available until the audio-only profile is enabled.
    const hasCatalogSearch = capabilitySet.has('catalog-search') ||
      (originProfile === 'render' && capabilitySet.has('search'));

    const decode = searchParams.get('format') === 'normalized';

    // 9. /api/search
    if (rawPath === '/api/search') {
      if (!hasCatalogSearch) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const queryValues = searchParams.getAll('query');
      const query = queryValues.length === 1 ? queryValues[0].trim() : '';
      if (!query || query.length > 300) {
        return jsonResponse(400, { success: false, message: 'Invalid search parameters' }, { method: upperMethod, originProfile });
      }
      try {
        const { data } = await client.call('autocomplete.get', { query }, { signal });
        if (!isValidAutocompletePayload(data)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected search payload shape');
        }
        return jsonResponse(
          200,
          decodedPayload(normalizeSearch(data, { decode }), decode),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 10. /api/search/albums, /api/search/artists, /api/search/playlists
    if (rawPath === '/api/search/albums' || rawPath === '/api/search/artists' || rawPath === '/api/search/playlists') {
      if (!hasCatalogSearch) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const queryValues = searchParams.getAll('query');
      const query = queryValues.length === 1 ? queryValues[0].trim() : '';
      const page = parseOptionalBoundedInt(searchParams, 'page', { defaultValue: 0, min: 0, max: 1000 });
      const requestedLimit = parseOptionalBoundedInt(searchParams, 'limit', {
        defaultValue: 10,
        min: 0,
        max: 100,
        zeroToDefault: true,
      });
      if (!query || query.length > 300 || page === null || requestedLimit === null) {
        return jsonResponse(400, { success: false, message: 'Invalid search parameters' }, { method: upperMethod, originProfile });
      }

      let languages = [];
      try {
        languages = parseLanguageCsv(searchParams);
      } catch (error) {
        return jsonResponse(400, { success: false, message: error.message }, { method: upperMethod, originProfile });
      }

      const limit = searchParams.get('pagination') === 'gateway-v1' ? Math.min(requestedLimit, 40) : requestedLimit;
      const opMap = {
        '/api/search/albums': ['search.getAlbumResults', normalizeSearchAlbums],
        '/api/search/artists': ['search.getArtistResults', normalizeSearchArtists],
        '/api/search/playlists': ['search.getPlaylistResults', normalizeSearchPlaylists],
      };
      const [operation, normalizer] = opMap[rawPath];
      try {
        const { data } = await client.call(
          operation,
          { q: query, p: Math.max(1, page), n: limit },
          { signal, languages },
        );
        if (!isPlainObject(data) || !isEntityList(data.results)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected search results payload shape');
        }
        const results = normalizer(data, limit, { decode });
        return jsonResponse(
          200,
          pagedPayload(results, decode, { page, limit, total: data.total, returnedCount: results.results.length }),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 11. /api/albums
    if (rawPath === '/api/albums') {
      if (!capabilitySet.has('albums')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const idRaw = searchParams.get('id');
      const linkRaw = searchParams.get('link');
      if (searchParams.getAll('id').length > 1 || searchParams.getAll('link').length > 1) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      if (!idRaw && !linkRaw) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      try {
        let data;
        if (linkRaw) {
          const token = parseShareLinkToken(linkRaw, 'album');
          if (!token) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          ({ data } = await client.call('webapi.get', { token, type: 'album' }, { signal }));
        } else {
          const id = idRaw.trim();
          if (!SAFE_ID_RE.test(id)) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          ({ data } = await client.call('content.getAlbumDetails', { albumid: id }, { signal }));
        }
        if (isEmptyEntityPayload(data)) {
          return jsonResponse(404, { success: false, message: 'album not found' }, { method: upperMethod, originProfile });
        }
        if (!isValidEntityRow(data) || (data.list != null && !isEntityList(data.list))) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected album payload shape');
        }
        return jsonResponse(
          200,
          decodedPayload(normalizeAlbum(data, { decode }), decode),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 12. /api/playlists
    if (rawPath === '/api/playlists') {
      if (!capabilitySet.has('playlists')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const idRaw = searchParams.get('id');
      const linkRaw = searchParams.get('link');
      if (searchParams.getAll('id').length > 1 || searchParams.getAll('link').length > 1) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      if (!idRaw && !linkRaw) {
        return jsonResponse(
          400,
          { success: false, message: 'Either playlist ID or link is required' },
          { method: upperMethod, originProfile },
        );
      }
      const page = parseOptionalBoundedInt(searchParams, 'page', { defaultValue: 0, min: 0, max: 1000 });
      const limit = parseOptionalBoundedInt(searchParams, 'limit', {
        defaultValue: 10,
        min: 0,
        max: 100,
        zeroToDefault: true,
      });
      if (page === null || limit === null) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      try {
        let data;
        if (linkRaw) {
          const token = parseShareLinkToken(linkRaw, 'playlist');
          if (!token) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          ({ data } = await client.call('webapi.get', { token, n: limit, p: page, type: 'playlist' }, { signal }));
        } else {
          const id = idRaw.trim();
          if (!SAFE_ID_RE.test(id)) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          ({ data } = await client.call('playlist.getDetails', { listid: id, n: limit, p: page }, { signal }));
        }
        if (isEmptyEntityPayload(data)) {
          return jsonResponse(404, { success: false, message: 'playlist not found' }, { method: upperMethod, originProfile });
        }
        if (!isValidEntityRow(data) || (data.list != null && !isEntityList(data.list))) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected playlist payload shape');
        }
        const playlist = normalizePlaylist(data, { decode });
        playlist.songs = playlist.songs?.slice(0, limit) || [];
        return jsonResponse(
          200,
          pagedPayload(playlist, decode, { page, limit, total: playlist.songCount, returnedCount: playlist.songs.length }),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 13. /api/artists (collection)
    if (rawPath === '/api/artists') {
      if (!capabilitySet.has('artists')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const idRaw = searchParams.get('id');
      const linkRaw = searchParams.get('link');
      if (searchParams.getAll('id').length > 1 || searchParams.getAll('link').length > 1) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      if (!idRaw && !linkRaw) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      const page = parseOptionalBoundedInt(searchParams, 'page', { defaultValue: 0, min: 0, max: 1000 });
      const songCount = parseOptionalBoundedInt(searchParams, 'songCount', { defaultValue: 10, min: 0, max: 100, zeroToDefault: true });
      const albumCount = parseOptionalBoundedInt(searchParams, 'albumCount', { defaultValue: 10, min: 0, max: 100, zeroToDefault: true });
      const sortBy = searchParams.get('sortBy') || 'popularity';
      const sortOrder = searchParams.get('sortOrder') || 'asc';
      if (page === null || songCount === null || albumCount === null || !SORT_KEYS.has(sortBy) || !SORT_ORDERS.has(sortOrder)) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }
      try {
        let data;
        if (linkRaw) {
          const token = parseShareLinkToken(linkRaw, 'artist');
          if (!token) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          ({ data } = await client.call(
            'webapi.get',
            { token, type: 'artist', n_song: songCount, n_album: albumCount, page, sort_order: sortOrder, category: sortBy },
            { signal },
          ));
        } else {
          const id = idRaw.trim();
          if (!SAFE_ID_RE.test(id)) {
            return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
          }
          ({ data } = await client.call(
            'artist.getArtistPageDetails',
            { artistId: id, n_song: songCount, n_album: albumCount, page, sort_order: sortOrder, category: sortBy },
            { signal },
          ));
        }
        if (isEmptyEntityPayload(data)) {
          return jsonResponse(404, { success: false, message: 'artist not found' }, { method: upperMethod, originProfile });
        }
        if (!isValidArtistDetailsPayload(data)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected artist payload shape');
        }
        return jsonResponse(
          200,
          decodedPayload(normalizeArtist(data, { decode }), decode),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 14. /api/artists/:id/songs & /api/artists/:id/albums
    if (rawPath.startsWith('/api/artists/') && (rawPath.endsWith('/songs') || rawPath.endsWith('/albums'))) {
      if (!capabilitySet.has('artists')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const isSongs = rawPath.endsWith('/songs');
      const match = isSongs
        ? rawPath.match(/^\/api\/artists\/([A-Za-z0-9_-]{1,64})\/songs$/)
        : rawPath.match(/^\/api\/artists\/([A-Za-z0-9_-]{1,64})\/albums$/);
      const artistId = match ? match[1] : null;
      const page = parseOptionalBoundedInt(searchParams, 'page', { defaultValue: 0, min: 0, max: 1000 });
      const sortBy = searchParams.get('sortBy') || 'popularity';
      const sortOrder = searchParams.get('sortOrder') || 'desc';
      if (!artistId || page === null || !SORT_KEYS.has(sortBy) || !SORT_ORDERS.has(sortOrder)) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }

      try {
        if (isSongs) {
          const { data } = await client.call(
            'artist.getArtistMoreSong',
            { artistId, page, sort_order: sortOrder, category: sortBy },
            { signal },
          );
          if (isEmptyEntityPayload(data)) {
            return jsonResponse(404, { success: false, message: 'artist songs not found' }, { method: upperMethod, originProfile });
          }
          if (
            !isPlainObject(data) ||
            !isPlainObject(data.topSongs) ||
            (data.topSongs.songs !== undefined && !isEntityList(data.topSongs.songs))
          ) {
            throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected artist songs payload shape');
          }
          const { total, last_page: lastPage, songs: rows = [] } = data.topSongs;
          const songs = rows.map((item) => normalizeSong(item, { decode }));
          return jsonResponse(
            200,
            pagedPayload({ total: Number(total || 0), songs }, decode, {
              page, total, lastPage, returnedCount: songs.length,
            }),
            { method: upperMethod, originProfile },
          );
        }

        const { data } = await client.call(
          'artist.getArtistMoreAlbum',
          { artistId, page, sort_order: sortOrder, category: sortBy },
          { signal },
        );
        if (isEmptyEntityPayload(data)) {
          return jsonResponse(404, { success: false, message: 'artist albums not found' }, { method: upperMethod, originProfile });
        }
        if (
          !isPlainObject(data) ||
          !isPlainObject(data.topAlbums) ||
          (data.topAlbums.albums !== undefined && !isEntityList(data.topAlbums.albums))
        ) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected artist albums payload shape');
        }
        const { total, last_page: lastPage, albums: rows = [] } = data.topAlbums;
        const albums = rows.map((item) => normalizeAlbum(item, { decode }));
        return jsonResponse(
          200,
          pagedPayload({ total: Number(total || 0), albums }, decode, {
            page, total, lastPage, returnedCount: albums.length,
          }),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    // 15. /api/artists/:id
    if (rawPath.startsWith('/api/artists/')) {
      if (!capabilitySet.has('artists')) {
        return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
      }
      const match = rawPath.match(/^\/api\/artists\/([A-Za-z0-9_-]{1,64})$/);
      const artistId = match ? match[1] : null;
      const page = parseOptionalBoundedInt(searchParams, 'page', { defaultValue: 0, min: 0, max: 1000 });
      const songCount = parseOptionalBoundedInt(searchParams, 'songCount', { defaultValue: 10, min: 0, max: 100, zeroToDefault: true });
      const albumCount = parseOptionalBoundedInt(searchParams, 'albumCount', { defaultValue: 10, min: 0, max: 100, zeroToDefault: true });
      const sortBy = searchParams.get('sortBy') || 'popularity';
      const sortOrder = searchParams.get('sortOrder') || 'asc';
      if (
        !artistId ||
        page === null ||
        songCount === null ||
        albumCount === null ||
        !SORT_KEYS.has(sortBy) ||
        !SORT_ORDERS.has(sortOrder)
      ) {
        return jsonResponse(400, { success: false, message: 'Invalid request parameters' }, { method: upperMethod, originProfile });
      }

      try {
        const { data } = await client.call(
          'artist.getArtistPageDetails',
          { artistId, page, n_song: songCount, n_album: albumCount, sort_order: sortOrder, category: sortBy },
          { signal },
        );
        if (isEmptyEntityPayload(data)) {
          return jsonResponse(404, { success: false, message: 'artist not found' }, { method: upperMethod, originProfile });
        }
        if (!isValidArtistDetailsPayload(data)) {
          throw new UpstreamError('INVALID_PAYLOAD', 'Unexpected artist payload shape');
        }
        return jsonResponse(
          200,
          decodedPayload(normalizeArtist(data, { decode }), decode),
          { method: upperMethod, originProfile },
        );
      } catch (error) {
        const mapped = mapStandardUpstreamError(error);
        return jsonResponse(mapped.status, { success: false, message: mapped.message }, { method: upperMethod, originProfile });
      }
    }

    return jsonResponse(404, { success: false, message: 'Not found' }, { method: upperMethod, originProfile });
  }

  return {
    handle,
    resolveAudioLookup,
    client,
  };
}
