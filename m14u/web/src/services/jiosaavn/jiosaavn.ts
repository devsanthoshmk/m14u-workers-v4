import type { ExplicitAudioQuality } from '@/lib/modules/playback/audioQuality';
import { isNative } from '@/lib/utils/platform';
import type { TrackItem } from '@/types/music';
import { formatDuration } from '@/utils/format';
import { normalizeMusicLanguage } from '@/lib/utils/musicLanguage';
import { anyAbortSignal, timeoutAbortSignal } from '@/lib/modules/resolver/abortSignal';

const localServices = import.meta.env.M14U_LOCAL_SERVICES && !isNative()
    ? import.meta.env.M14U_LOCAL_SERVICES : undefined;
export const jioSaavnSearchOrigin = localServices?.primary ?? (import.meta.env.VITE_JIOSAAVN_API_URL?.trim() || 'https://m14u-jiosaavn.vercel.app').replace(/\/+$/, '');
const renderOrigin = localServices?.relay ?? (import.meta.env.VITE_JIOSAAVN_FALLBACK_URL?.trim() || 'https://m14u-jiosaavn.onrender.com').replace(/\/+$/, '');
export const jioSaavnFallbackOrigin = renderOrigin;
const workerOrigin = localServices?.worker ?? (import.meta.env.VITE_JIOSAAVN_WORKER_URL?.trim() || 'https://m14u-api.sanpro.workers.dev').replace(/\/+$/, '');
const primaryMetadataBase = `${jioSaavnSearchOrigin}/api`;
export const jioSaavnWorkerApiBase = `${workerOrigin}/api/jiosaavn`;
const songPrefix = 'jiosaavn:';
const SAFE_ID_RE = /^[\w-]{1,64}$/;
const VERSION_CACHE_TTL_MS = 60_000;
const VERSION_PRIMARY_TIMEOUT_MS = 2500;
const VERSION_FALLBACK_TIMEOUT_MS = 4000;
export const DISCOVERY_SLICE_MS = 4500;
const EMPTY_SUGGESTIONS_MESSAGE = 'no suggestions found for the given song';
const HOME_PRIMARY_DISCOVERY_CAPABILITIES: readonly JioSaavnCapability[] = ['trending', 'browse', 'suggestions'];

const JIOSAAVN_LANGUAGE_ALIASES: Record<string, string> = {
    gu: 'gujarati',
    guj: 'gujarati',
    bho: 'bhojpuri',
    ur: 'urdu',
    urd: 'urdu',
    bgc: 'haryanvi',
    raj: 'rajasthani',
    or: 'odia',
    ori: 'odia',
    oriya: 'odia',
    as: 'assamese',
    asm: 'assamese',
};

export const JIOSAAVN_DISCOVERY_LANGUAGES = new Set([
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

export const isJioSaavnTrack = (id: unknown) => typeof id === 'string' && id.startsWith(songPrefix);

export interface JioSaavnAccessOptions {
    allowNative?: boolean;
}

export type JioSaavnCapability =
    | 'search'
    | 'audio'
    | 'version'
    | 'suggestions'
    | 'trending'
    | 'browse'
    | 'albums'
    | 'playlists'
    | 'artists';

export interface JioSaavnVersionInfo {
    contractVersion: number;
    commit: string;
    mode: string;
    capabilities: string[];
}

export interface JioSaavnPlaylistSummary {
    id: string;
    name: string;
    url: string;
    img?: string;
    language: string | null;
}

export interface JioSaavnAlbumSummary {
    id: string;
    name: string;
    url: string;
    img?: string;
    language: string | null;
}

export interface JioSaavnCategoryModule {
    id: string;
    name: string;
    items: JioSaavnPlaylistSummary[];
}

export type JioSaavnTrendingType = 'songs' | 'playlists' | 'albums';
export type JioSaavnBrowseType = 'charts' | 'moods' | 'genres' | 'featuredPlaylists';

export interface JioSaavnTrendingResult {
    languages: string[];
    songs: TrackItem[];
    playlists: JioSaavnPlaylistSummary[];
    albums: JioSaavnAlbumSummary[];
}

export interface JioSaavnBrowseResult {
    languages: string[];
    charts: JioSaavnPlaylistSummary[];
    moods: JioSaavnCategoryModule[];
    genres: JioSaavnCategoryModule[];
    featuredPlaylists: JioSaavnPlaylistSummary[];
}

function assertSaavnAccess(options?: JioSaavnAccessOptions) {
    if (isNative() && !options?.allowNative) {
        throw new Error('JioSaavn is only available on the website');
    }
}

function candidateOrigins(): string[] {
    return [primaryMetadataBase, jioSaavnWorkerApiBase];
}

type AudioAccessOptions = JioSaavnAccessOptions & { quality?: ExplicitAudioQuality };

function buildAudioUrl(apiBase: string, id: string, options?: AudioAccessOptions) {
    const rawId = id.slice(songPrefix.length);
    if ((isNative() && !options?.allowNative) || !isJioSaavnTrack(id) || !SAFE_ID_RE.test(rawId)) return null;
    const query = options?.quality ? `?quality=${options.quality}` : '';
    return `${apiBase}/audio/${encodeURIComponent(rawId)}${query}`;
}

export function jioSaavnAudioUrl(id: string, options?: AudioAccessOptions) {
    return buildAudioUrl(primaryMetadataBase, id, options);
}

export function jioSaavnWorkerAudioUrl(id: string, options?: AudioAccessOptions) {
    return buildAudioUrl(jioSaavnWorkerApiBase, id, options);
}

export function jioSaavnFallbackAudioUrl(id: string, options?: AudioAccessOptions) {
    if (renderOrigin === jioSaavnSearchOrigin) return null;
    return buildAudioUrl(`${renderOrigin}/api`, id, options);
}

type Row = Record<string, unknown>;
const row = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown) => Array.isArray(value) ? value.map(row) : [];
const text = (value: unknown) => typeof value === 'string' ? value : '';
const HTML_ENTITIES: Record<string, string> = {
    '&amp;': '&',
    '&quot;': '"',
    '&#039;': "'",
    '&#39;': "'",
    '&lt;': '<',
    '&gt;': '>',
};
// Render proxies upstream JioSaavn search responses without decoding HTML entities.
const decodeHtmlEntities = (value: string) =>
    value.replace(/&(?:amp|quot|#0?39|lt|gt);/g, entity => HTML_ENTITIES[entity] ?? entity);
const maybeDecode = (value: string, decode: boolean) => (decode ? decodeHtmlEntities(value) : value);

function extractBestImage(value: unknown): string | undefined {
    if (typeof value === 'string') {
        return value.startsWith('https://') ? value : undefined;
    }
    return rows(value)
        .map(image => text(image.url) || text(image.link))
        .filter(url => url.startsWith('https://'))
        .at(-1);
}

export function normalizeJioSaavnLanguage(value: unknown): string {
    const base = normalizeMusicLanguage(value);
    if (base) return base;
    if (typeof value !== 'string') return '';
    const label = value.trim().toLowerCase();
    if (!label) return '';
    const code = label.split(/[-_]/)[0];
    if (Object.hasOwn(JIOSAAVN_LANGUAGE_ALIASES, label)) return JIOSAAVN_LANGUAGE_ALIASES[label];
    if (Object.hasOwn(JIOSAAVN_LANGUAGE_ALIASES, code)) return JIOSAAVN_LANGUAGE_ALIASES[code];
    return JIOSAAVN_DISCOVERY_LANGUAGES.has(label) ? label : '';
}

function splitRawLanguageTokens(values: unknown): string[] {
    if (!values) return [];
    const raw: string[] = [];
    const pushParts = (item: string) => {
        const parts = item.includes(',') ? item.split(',') : [item];
        for (const part of parts) {
            const trimmed = part.trim();
            if (trimmed) raw.push(trimmed);
        }
    };
    if (typeof values === 'string') {
        pushParts(values);
    } else if (Array.isArray(values)) {
        for (const item of values) {
            if (typeof item === 'string') pushParts(item);
        }
    }
    return raw;
}

export function normalizeJioSaavnLanguageList(values: unknown): string[] {
    const result: string[] = [];
    for (const token of splitRawLanguageTokens(values)) {
        const normalized = normalizeJioSaavnLanguage(token);
        if (normalized && !result.includes(normalized)) {
            result.push(normalized);
        }
    }
    return result;
}

function resolveDiscoveryLanguageFilter(
    languages?: string | readonly string[],
): { skip: boolean; langs: string[] } {
    const rawTokens = splitRawLanguageTokens(languages);
    if (rawTokens.length === 0) {
        return { skip: false, langs: [] };
    }
    const supported: string[] = [];
    for (const token of rawTokens) {
        const normalized = normalizeJioSaavnLanguage(token);
        if (normalized && JIOSAAVN_DISCOVERY_LANGUAGES.has(normalized) && !supported.includes(normalized)) {
            supported.push(normalized);
            if (supported.length >= 3) break;
        }
    }
    return supported.length === 0 ? { skip: true, langs: [] } : { skip: false, langs: supported };
}

export interface JioSaavnTrackArtistCredit {
    id: string;
    name: string;
    image?: string;
}

const trackArtistCredits = new WeakMap<object, JioSaavnTrackArtistCredit[]>();

export function readJioSaavnTrackArtists(track: TrackItem): JioSaavnTrackArtistCredit[] {
    return trackArtistCredits.get(track) ?? [];
}

function normalizeSaavnSongs(items: unknown, decode: boolean, excludeRawIds?: Set<string>): TrackItem[] {
    const seen = new Set<string>(excludeRawIds);
    return rows(items).flatMap(song => {
        const id = text(song.id);
        const title = maybeDecode(text(song.name) || text(song.title), decode);
        if (!SAFE_ID_RE.test(id) || !title || seen.has(id)) return [];
        seen.add(id);
        const duration = Number(song.duration);
        const durationSec = duration > 0 && Number.isFinite(duration) ? duration : null;
        const img = extractBestImage(song.image);
        const primaryRows = rows(row(song.artists).primary);
        const credits: JioSaavnTrackArtistCredit[] = [];
        const seenArtistIds = new Set<string>();
        for (const artistRow of primaryRows) {
            const artistId = text(artistRow.id);
            const artistName = maybeDecode(text(artistRow.name), decode);
            if (!SAFE_ID_RE.test(artistId) || !artistName || seenArtistIds.has(artistId)) continue;
            seenArtistIds.add(artistId);
            const image = extractBestImage(artistRow.image);
            credits.push({ id: artistId, name: artistName, ...(image && { image }) });
        }
        const rawAuthor = primaryRows.map(artist => text(artist.name)).filter(Boolean).join(', ')
            || text(song.primaryArtists) || text(song.singers);
        const author = maybeDecode(rawAuthor, decode);
        const albumName = maybeDecode(text(row(song.album).name), decode);
        const shareUrl = text(song.url);
        const firstArtist = credits[0];
        const track = {
            id: `${songPrefix}${id}`,
            title,
            author,
            authorId: firstArtist?.id ?? '',
            ...(firstArtist && { artist: { name: firstArtist.name, artistId: firstArtist.id } }),
            type: 'song' as const,
            duration: formatDuration(durationSec),
            language: normalizeJioSaavnLanguage(song.language) || undefined,
            durationSec,
            img,
            album: albumName ? { name: albumName, albumId: '' } : null,
            shareUrl: shareUrl.startsWith('https://') ? shareUrl : undefined,
        };
        if (credits.length > 0) trackArtistCredits.set(track, credits);
        return [track];
    });
}

function normalizeSummaryList(
    items: unknown,
    decode: boolean,
    fallbackIdKey: 'listid' | 'albumid',
    fallbackNameKey?: 'listname',
): JioSaavnPlaylistSummary[] {
    const seen = new Set<string>();
    const out: JioSaavnPlaylistSummary[] = [];
    for (const item of rows(items)) {
        const id = text(item.id) || text(item[fallbackIdKey]);
        const name = maybeDecode(
            text(item.name) || text(item.title) || (fallbackNameKey ? text(item[fallbackNameKey]) : ''),
            decode,
        );
        if (!SAFE_ID_RE.test(id) || !name || seen.has(id)) continue;
        seen.add(id);
        const rawUrl = text(item.url) || text(item.perma_url);
        const rawLang = item.language ?? row(item.more_info).language;
        out.push({
            id,
            name,
            url: rawUrl.startsWith('https://') ? rawUrl : '',
            img: extractBestImage(item.image),
            language: normalizeJioSaavnLanguage(rawLang) || null,
        });
    }
    return out;
}

function normalizeCategoryModules(modules: unknown, decode: boolean): JioSaavnCategoryModule[] {
    const seen = new Set<string>();
    const out: JioSaavnCategoryModule[] = [];
    for (const mod of rows(modules)) {
        const id = text(mod.id);
        const name = maybeDecode(text(mod.name) || text(mod.title), decode);
        if (!id || !name || seen.has(id)) continue;
        seen.add(id);
        out.push({
            id,
            name,
            items: normalizeSummaryList(mod.items, decode, 'listid', 'listname'),
        });
    }
    return out;
}

function normalizeLanguageList(value: unknown): string[] {
    if (!Array.isArray(value)) return [];
    return normalizeJioSaavnLanguageList(value);
}

export interface JioSaavnDiscoveryReleaseApproval {
    vercelCommit: string;
}

const versionCache = new Map<string, { value: JioSaavnVersionInfo | null; expiresAt: number }>();
const inFlightVersion = new Map<string, Promise<JioSaavnVersionInfo | null>>();
let discoveryReleaseApprovalOverride: JioSaavnDiscoveryReleaseApproval | null | undefined;

function getActiveDiscoveryReleaseApproval(): JioSaavnDiscoveryReleaseApproval | null {
    if (discoveryReleaseApprovalOverride !== undefined) {
        return discoveryReleaseApprovalOverride;
    }
    if (localServices) return { vercelCommit: localServices.vercelCommit };
    if (import.meta.env.VITE_JIOSAAVN_DISCOVERY !== 'true') return null;
    const vercelCommit = import.meta.env.VITE_JIOSAAVN_VERCEL_COMMIT?.trim();
    return vercelCommit ? { vercelCommit } : null;
}

export function hasReleaseApprovalForHomeDiscovery(): boolean {
    return getActiveDiscoveryReleaseApproval() !== null;
}

export function setJioSaavnDiscoveryReleaseApprovalForTest(
    approval: JioSaavnDiscoveryReleaseApproval | null,
): void {
    discoveryReleaseApprovalOverride = approval;
}

export function resetJioSaavnDiscoveryGateForTest(): void {
    discoveryReleaseApprovalOverride = undefined;
}

export function resetJioSaavnVersionCacheForTest(): void {
    versionCache.clear();
    inFlightVersion.clear();
}

function isVersionEligibleForDiscovery(
    origin: string,
    version: JioSaavnVersionInfo | null,
    capability: 'trending' | 'browse' | 'suggestions',
    approval: JioSaavnDiscoveryReleaseApproval | null,
): boolean {
    if (!version || version.contractVersion < 1) return false;
    if (!approval) return version.capabilities.includes(capability);

    if (version.contractVersion !== 1 || !version.capabilities.includes(capability)) return false;
    if (origin === jioSaavnWorkerApiBase) return version.mode === 'redirect' || version.mode === 'metadata';
    return version.mode === 'redirect' &&
        version.commit === approval.vercelCommit &&
        HOME_PRIMARY_DISCOVERY_CAPABILITIES.every(cap => version.capabilities.includes(cap));
}

function isValidEmptySuggestions404(payload: Row | null): boolean {
    return payload?.success !== true &&
        text(payload?.message).trim().toLowerCase() === EMPTY_SUGGESTIONS_MESSAGE;
}

function raceSignal<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) return promise;
    if (signal.aborted) {
        return Promise.reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = () => {
            reject(signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            value => {
                signal.removeEventListener('abort', onAbort);
                resolve(value);
            },
            error => {
                signal.removeEventListener('abort', onAbort);
                reject(error);
            },
        );
    });
}

export async function getJioSaavnVersion(
    origin: string,
    signal?: AbortSignal,
    options?: JioSaavnAccessOptions,
): Promise<JioSaavnVersionInfo | null> {
    assertSaavnAccess(options);
    signal?.throwIfAborted();

    const normalized = origin.replace(/\/+$/, '');
    const normalizedOrigin = normalized === workerOrigin ? jioSaavnWorkerApiBase
        : normalized.endsWith('/api') || normalized.endsWith('/api/jiosaavn') ? normalized : `${normalized}/api`;
    const cached = versionCache.get(normalizedOrigin);
    if (cached && Date.now() < cached.expiresAt) {
        return cached.value;
    }

    let pending = inFlightVersion.get(normalizedOrigin);
    if (!pending) {
        const timeoutMs = normalizedOrigin === jioSaavnWorkerApiBase ? VERSION_FALLBACK_TIMEOUT_MS : VERSION_PRIMARY_TIMEOUT_MS;
        pending = (async () => {
            const timeoutControl = timeoutAbortSignal(timeoutMs);
            try {
                const res = await raceSignal(
                    fetch(`${normalizedOrigin}/version`, {
                        signal: timeoutControl.signal,
                    }),
                    timeoutControl.signal,
                );
                if (res.status === 404) {
                    versionCache.set(normalizedOrigin, { value: null, expiresAt: Date.now() + VERSION_CACHE_TTL_MS });
                    return null;
                }
                if (!res.ok) return null;
                const payload = row(await raceSignal(res.json(), timeoutControl.signal));
                const data = row(payload.data);
                if (
                    payload.success !== true ||
                    typeof data.contractVersion !== 'number' ||
                    !Array.isArray(data.capabilities)
                ) {
                    return null;
                }
                const info: JioSaavnVersionInfo = {
                    contractVersion: data.contractVersion,
                    commit: text(data.commit),
                    mode: text(data.mode),
                    capabilities: data.capabilities.filter((c): c is string => typeof c === 'string'),
                };
                versionCache.set(normalizedOrigin, { value: info, expiresAt: Date.now() + VERSION_CACHE_TTL_MS });
                return info;
            } catch {
                return null;
            } finally {
                timeoutControl.cleanup();
                inFlightVersion.delete(normalizedOrigin);
            }
        })();
        inFlightVersion.set(normalizedOrigin, pending);
    }

    const result = await raceSignal(pending, signal);
    signal?.throwIfAborted();
    return result;
}

async function fetchJsonWithSignal(
    origin: string,
    url: string,
    signal: AbortSignal,
    shouldKeep404Cache?: (payload: Row | null) => boolean,
): Promise<{ status: number; payload: Row | null }> {
    const normalized = origin.replace(/\/+$/, '');
    const normalizedOrigin = normalized === workerOrigin ? jioSaavnWorkerApiBase
        : normalized.endsWith('/api') || normalized.endsWith('/api/jiosaavn') ? normalized : `${normalized}/api`;
    const res = await raceSignal(fetch(url, { signal }), signal);
    const previousVersion = res.status === 404 ? versionCache.get(normalizedOrigin) : undefined;
    if (res.status === 404) {
        versionCache.delete(normalizedOrigin);
    }
    let payload: Row | null = null;
    try {
        const parsed: unknown = await raceSignal(res.json(), signal);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            payload = parsed as Row;
        }
    } catch {
        if (signal.aborted) {
            throw signal.reason instanceof Error ? signal.reason : new DOMException('Aborted', 'AbortError');
        }
        payload = null;
    }
    if (
        res.status === 404 &&
        shouldKeep404Cache?.(payload) &&
        previousVersion &&
        !versionCache.has(normalizedOrigin) &&
        Date.now() < previousVersion.expiresAt
    ) {
        versionCache.set(normalizedOrigin, previousVersion);
    }
    return { status: res.status, payload };
}

type DiscoveryAttemptResponse<T> = {
    status: number;
    payload: Row | null;
    result: T | null;
};

function isUsableDiscoveryResponse<T>(res: DiscoveryAttemptResponse<T>): res is {
    status: number;
    payload: Row;
    result: T;
} {
    return res.status >= 200 &&
        res.status < 300 &&
        Boolean(res.payload) &&
        res.payload?.success === true &&
        Boolean(res.result);
}

function timedAbortController(ms: number): { signal: AbortSignal; cleanup: () => void } {
    const controller = new AbortController();
    const timer = setTimeout(() => {
        const error = new Error('Signal timed out');
        error.name = 'TimeoutError';
        controller.abort(error);
    }, ms);
    return {
        signal: controller.signal,
        cleanup: () => clearTimeout(timer),
    };
}

function createAttemptSignal(
    sliceSignal: AbortSignal,
    sliceDeadline: number,
    hasMoreOrigins: boolean,
): { signal: AbortSignal; cleanup: () => void } {
    if (!hasMoreOrigins) {
        return { signal: sliceSignal, cleanup() {} };
    }
    const remainingMs = Math.max(1, sliceDeadline - performance.now());
    const attemptMs = Math.min(2200, Math.ceil(remainingMs / 2));
    const attemptTimeout = timedAbortController(attemptMs);
    const attemptCombined = anyAbortSignal([sliceSignal, attemptTimeout.signal]);
    return {
        signal: attemptCombined.signal,
        cleanup: () => {
            attemptCombined.cleanup();
            attemptTimeout.cleanup();
        },
    };
}

async function fetchTrendingDiscovery(
    origin: string,
    qs: string,
    signal: AbortSignal,
    type?: JioSaavnTrendingType,
): Promise<DiscoveryAttemptResponse<JioSaavnTrendingResult>> {
    const { status, payload } = await fetchJsonWithSignal(
        origin,
        `${origin}/trending${qs ? `?${qs}` : ''}`,
        signal,
    );
    if (status < 200 || status >= 300 || !payload || payload.success !== true) {
        return { status, payload, result: null };
    }
    const data = row(payload.data);
    if (!Array.isArray(data.songs) || !Array.isArray(data.playlists) || !Array.isArray(data.albums)) {
        return { status, payload, result: null };
    }
    const decode = row(payload.meta).entitiesDecoded !== true;
    const songs = type && type !== 'songs' ? [] : normalizeSaavnSongs(data.songs, decode);
    const playlists = type && type !== 'playlists'
        ? []
        : normalizeSummaryList(data.playlists, decode, 'listid', 'listname');
    const albums = type && type !== 'albums'
        ? []
        : normalizeSummaryList(data.albums, decode, 'albumid');

    const hasUsable = type === 'songs'
        ? songs.length > 0
        : type === 'playlists'
        ? playlists.length > 0
        : type === 'albums'
        ? albums.length > 0
        : songs.length > 0 || playlists.length > 0 || albums.length > 0;
    if (!hasUsable) {
        return { status, payload, result: null };
    }

    return {
        status,
        payload,
        result: {
            languages: normalizeLanguageList(data.languages),
            songs,
            playlists,
            albums,
        },
    };
}

async function fetchBrowseDiscovery(
    origin: string,
    qs: string,
    signal: AbortSignal,
    type?: JioSaavnBrowseType,
): Promise<DiscoveryAttemptResponse<JioSaavnBrowseResult>> {
    const { status, payload } = await fetchJsonWithSignal(
        origin,
        `${origin}/browse${qs ? `?${qs}` : ''}`,
        signal,
    );
    if (status < 200 || status >= 300 || !payload || payload.success !== true) {
        return { status, payload, result: null };
    }
    const data = row(payload.data);
    const decode = row(payload.meta).entitiesDecoded !== true;
    const charts = type && type !== 'charts'
        ? []
        : normalizeSummaryList(data.charts, decode, 'listid', 'listname');
    const moods = type && type !== 'moods' ? [] : normalizeCategoryModules(data.moods, decode);
    const genres = type && type !== 'genres' ? [] : normalizeCategoryModules(data.genres, decode);
    const featuredPlaylists = type && type !== 'featuredPlaylists'
        ? []
        : normalizeSummaryList(data.featuredPlaylists, decode, 'listid', 'listname');

    const hasMoods = moods.some(mod => mod.items.length > 0);
    const hasGenres = genres.some(mod => mod.items.length > 0);
    const hasUsable = type === 'charts'
        ? charts.length > 0
        : type === 'featuredPlaylists'
        ? featuredPlaylists.length > 0
        : type === 'moods'
        ? hasMoods
        : type === 'genres'
        ? hasGenres
        : charts.length > 0 || featuredPlaylists.length > 0 || hasMoods || hasGenres;
    if (!hasUsable) {
        return { status, payload, result: null };
    }

    return {
        status,
        payload,
        result: {
            languages: normalizeLanguageList(data.languages),
            charts,
            moods,
            genres,
            featuredPlaylists,
        },
    };
}

async function runDiscoveryOrigins<T>({
    capability,
    requireRolloutGate,
    signal,
    timeoutMs,
    options,
    request,
}: {
    capability: 'trending' | 'browse';
    requireRolloutGate: boolean;
    signal?: AbortSignal;
    timeoutMs: number;
    options?: JioSaavnAccessOptions;
    request: (origin: string, attemptSignal: AbortSignal) => Promise<DiscoveryAttemptResponse<T>>;
}): Promise<T | null> {
    const approval = requireRolloutGate ? getActiveDiscoveryReleaseApproval() : null;
    if (requireRolloutGate && !approval) return null;

    const origins = candidateOrigins();
    const sliceDeadline = performance.now() + timeoutMs;
    const sliceTimeout = timedAbortController(timeoutMs);
    const sliceCombined = anyAbortSignal([signal, sliceTimeout.signal]);
    const sliceSignal = sliceCombined.signal;

    try {
        for (let i = 0; i < origins.length; i++) {
            const origin = origins[i];
            signal?.throwIfAborted();
            if (sliceSignal.aborted || performance.now() >= sliceDeadline) break;

            const attemptControl = createAttemptSignal(sliceSignal, sliceDeadline, i < origins.length - 1);
            try {
                const version = await getJioSaavnVersion(origin, attemptControl.signal, options);
                if (!isVersionEligibleForDiscovery(origin, version, capability, approval)) {
                    continue;
                }

                const res = await request(origin, attemptControl.signal);
                if (res.status === 404) {
                    versionCache.delete(origin);
                    continue;
                }
                if (!isUsableDiscoveryResponse(res)) {
                    continue;
                }
                return res.result;
            } catch {
                signal?.throwIfAborted();
                if (sliceSignal.aborted) break;
            } finally {
                attemptControl.cleanup();
            }
        }
        return null;
    } catch {
        signal?.throwIfAborted();
        return null;
    } finally {
        sliceCombined.cleanup();
        sliceTimeout.cleanup();
    }
}

async function requestMetadata<T>(
    path: string,
    signal: AbortSignal,
    parse: (payload: Row, status: number) => T,
): Promise<T> {
    const bases = candidateOrigins();
    let lastError: unknown;
    for (const base of bases) {
        signal.throwIfAborted();
        const timeout = timeoutAbortSignal(8000);
        const combined = anyAbortSignal([signal, timeout.signal]);
        try {
            const response = await fetch(`${base}${path}`, { signal: combined.signal });
            if (response.status === 403 || response.status === 408 || response.status === 429 || response.status >= 500) {
                void response.body?.cancel().catch(() => {});
                throw new Error(`JioSaavn returned ${response.status}`);
            }
            const payload = row(await response.json());
            signal.throwIfAborted();
            return parse(payload, response.status);
        } catch (error) {
            signal.throwIfAborted();
            lastError = error;
        } finally {
            combined.cleanup();
            timeout.cleanup();
        }
    }
    throw lastError;
}

export async function searchJioSaavn(
    query: string,
    signal: AbortSignal,
    limit?: number,
    options?: JioSaavnAccessOptions,
): Promise<TrackItem[]> {
    assertSaavnAccess(options);
    if (!query.trim() || query.trim().length > 300 ||
        (limit !== undefined && (!Number.isInteger(limit) || limit < 1 || limit > 100))) {
        throw new Error('Invalid JioSaavn search parameters');
    }
    const params = new URLSearchParams({ query });
    if (limit !== undefined) params.set('limit', String(limit));
    params.set('format', 'normalized');
    return requestMetadata(`/search/songs?${params}`, signal, (payload, status) => {
        const { results } = row(payload.data);
        if (status !== 200 || payload.success !== true || !Array.isArray(results) ||
            results.some(item => !SAFE_ID_RE.test(text(row(item).id)))) {
            throw new Error('Invalid JioSaavn search response');
        }
        const entitiesDecoded = row(payload.meta).entitiesDecoded === true;
        return normalizeSaavnSongs(rows(results), !entitiesDecoded);
    });
}

export async function getJioSaavnLyrics(
    id: string,
    signal: AbortSignal,
    options?: JioSaavnAccessOptions,
): Promise<{ lyrics: string; copyright: string | null } | null> {
    assertSaavnAccess(options);
    const rawId = id.slice(songPrefix.length);
    if (!isJioSaavnTrack(id) || !SAFE_ID_RE.test(rawId)) return null;
    return requestMetadata(`/songs/${encodeURIComponent(rawId)}/lyrics`, signal, (payload, status) => {
        if (status === 404 && ['song not found', 'lyrics not found'].includes(text(payload.message))) return null;
        const data = row(payload.data);
        if (status !== 200 || payload.success !== true || data.id !== rawId || typeof data.lyrics !== 'string') {
            throw new Error('Invalid JioSaavn lyrics response');
        }
        const lyrics = data.lyrics.trim();
        return lyrics ? { lyrics, copyright: text(data.copyright) || null } : null;
    });
}

export async function getJioSaavnTrending({
    languages,
    type,
    signal,
    timeoutMs = DISCOVERY_SLICE_MS,
    requireRolloutGate = false,
    options,
}: {
    languages?: string | readonly string[];
    type?: JioSaavnTrendingType;
    signal?: AbortSignal;
    timeoutMs?: number;
    requireRolloutGate?: boolean;
    options?: JioSaavnAccessOptions;
} = {}): Promise<JioSaavnTrendingResult | null> {
    assertSaavnAccess(options);
    signal?.throwIfAborted();

    const { skip, langs } = resolveDiscoveryLanguageFilter(languages);
    if (skip) return null;

    const params = new URLSearchParams();
    if (langs.length > 0) params.set('languages', langs.join(','));
    if (type) params.set('type', type);
    const qs = params.toString();

    return runDiscoveryOrigins<JioSaavnTrendingResult>({
        capability: 'trending',
        requireRolloutGate,
        signal,
        timeoutMs,
        options,
        request: (origin, attemptSignal) => fetchTrendingDiscovery(origin, qs, attemptSignal, type),
    });
}

export async function getJioSaavnBrowse({
    languages,
    type,
    signal,
    timeoutMs = DISCOVERY_SLICE_MS,
    requireRolloutGate = false,
    options,
}: {
    languages?: string | readonly string[];
    type?: JioSaavnBrowseType;
    signal?: AbortSignal;
    timeoutMs?: number;
    requireRolloutGate?: boolean;
    options?: JioSaavnAccessOptions;
} = {}): Promise<JioSaavnBrowseResult | null> {
    assertSaavnAccess(options);
    signal?.throwIfAborted();

    const { skip, langs } = resolveDiscoveryLanguageFilter(languages);
    if (skip) return null;

    const params = new URLSearchParams();
    if (langs.length > 0) params.set('languages', langs.join(','));
    if (type) params.set('type', type);
    const qs = params.toString();

    return runDiscoveryOrigins<JioSaavnBrowseResult>({
        capability: 'browse',
        requireRolloutGate,
        signal,
        timeoutMs,
        options,
        request: (origin, attemptSignal) => fetchBrowseDiscovery(origin, qs, attemptSignal, type),
    });
}

export async function getJioSaavnSuggestions(
    seedId: string,
    {
        limit = 10,
        languages,
        signal,
        timeoutMs = DISCOVERY_SLICE_MS,
        requireRolloutGate = false,
        options,
    }: {
        limit?: number;
        languages?: string | readonly string[];
        signal?: AbortSignal;
        timeoutMs?: number;
        requireRolloutGate?: boolean;
        options?: JioSaavnAccessOptions;
    } = {},
): Promise<TrackItem[]> {
    assertSaavnAccess(options);
    signal?.throwIfAborted();

    const rawId = seedId.startsWith(songPrefix) ? seedId.slice(songPrefix.length) : seedId;
    if (!SAFE_ID_RE.test(rawId)) return [];

    const { skip, langs } = resolveDiscoveryLanguageFilter(languages);
    if (skip) return [];

    const clampedLimit = Math.min(50, Math.max(1, Math.trunc(limit)));
    const params = new URLSearchParams({
        limit: String(clampedLimit),
        format: 'normalized',
    });
    if (langs.length > 0) params.set('languages', langs.join(','));

    const approval = requireRolloutGate ? getActiveDiscoveryReleaseApproval() : null;
    if (requireRolloutGate && !approval) return [];

    const origins = candidateOrigins();
    const sliceDeadline = performance.now() + timeoutMs;
    const sliceTimeout = timedAbortController(timeoutMs);
    const sliceCombined = anyAbortSignal([signal, sliceTimeout.signal]);
    const sliceSignal = sliceCombined.signal;

    try {
        for (let i = 0; i < origins.length; i++) {
            const origin = origins[i];
            signal?.throwIfAborted();
            if (sliceSignal.aborted || performance.now() >= sliceDeadline) break;

            const attemptControl = createAttemptSignal(sliceSignal, sliceDeadline, i < origins.length - 1);
            try {
                const version = await getJioSaavnVersion(origin, attemptControl.signal, options);
                if (!isVersionEligibleForDiscovery(origin, version, 'suggestions', approval)) continue;

                const { status, payload } = await fetchJsonWithSignal(
                    origin,
                    `${origin}/songs/${encodeURIComponent(rawId)}/suggestions?${params}`,
                    attemptControl.signal,
                    isValidEmptySuggestions404,
                );
                if (status === 404) {
                    if (!isValidEmptySuggestions404(payload)) {
                        versionCache.delete(origin);
                    }
                    continue;
                }
                if (status < 200 || status >= 300 || !payload || payload.success !== true || !Array.isArray(payload.data)) {
                    continue;
                }
                const decode = row(payload.meta).entitiesDecoded !== true;
                const songs = normalizeSaavnSongs(payload.data, decode, new Set([rawId]));
                if (songs.length > 0) return songs;
            } catch {
                signal?.throwIfAborted();
                if (sliceSignal.aborted) break;
            } finally {
                attemptControl.cleanup();
            }
        }

        return [];
    } finally {
        sliceCombined.cleanup();
        sliceTimeout.cleanup();
    }
}
