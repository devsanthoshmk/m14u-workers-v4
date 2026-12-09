import type { Song, TrackItem } from '@/types/music';
import { API_BASE_URL } from '@/utils/constants';
import { getCachedNativeCapabilities, isNative } from '@/lib/utils/platform';
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import {
    DISCOVERY_SLICE_MS,
    JIOSAAVN_DISCOVERY_LANGUAGES,
    getJioSaavnBrowse,
    getJioSaavnSuggestions,
    getJioSaavnTrending,
    isJioSaavnTrack,
    jioSaavnSearchOrigin,
    normalizeJioSaavnLanguage,
    normalizeJioSaavnLanguageList,
    searchJioSaavn,
    type JioSaavnAlbumSummary,
    type JioSaavnCategoryModule,
    type JioSaavnPlaylistSummary,
} from '@/services/jiosaavn/jiosaavn';
import { normalizeMusicLanguages, rankSongsByLanguage } from '@/lib/utils/musicLanguage';
import { canonicalSongTitle, songIdentityKeys } from '@/lib/utils/songIdentity';
import { useListeningPreferences, MUSIC_LANGUAGES } from '@/stores/listeningPreferences';
import type { WebCatalog } from '@/stores/catalogStore';
import { toTrackItem } from '@/utils/trackMetadata';
import { toPlayerTrack } from '@/services/music/appAdapters';
import { LOCALE_OPTIONS } from '@/utils/constants';
import { anyAbortSignal, timeoutAbortSignal } from '@/lib/modules/resolver/abortSignal';
import { catalogApi } from '@/services/catalog/apiClient';

export const FALLBACK_OPEN_TRACKS: TrackItem[] = [
    {
        id: 'audius:ng9rl',
        title: 'Lofi Study Session',
        author: 'Lofi Sleep Chill',
        authorId: '',
        type: 'song',
        duration: '2:45',
        durationSec: 165,
        licenseLabel: 'All rights reserved / Audius Stream',
        licenseUrl: 'https://audius.co',
        sourceUrl: 'https://audius.co',
        img: 'https://creatornode.audius.co/ipfs/QmZ...',
    },
    {
        id: 'openverse:1a799f3d-527d-47f8-b222-33d4c619f94c',
        title: 'Acoustic Breeze',
        author: 'Benjamin Tissot',
        authorId: '',
        type: 'song',
        duration: '3:05',
        durationSec: 185,
        licenseLabel: 'CC BY-SA 3.0',
        licenseUrl: 'https://creativecommons.org/licenses/by-sa/3.0/',
        sourceUrl: 'https://jamendo.com',
    },
    {
        id: 'freetouse:db409ac0-930a-4f4f-bff3-a63278673a6f',
        title: 'Warm Memories',
        author: 'Lukrembo',
        authorId: '',
        type: 'song',
        duration: '2:18',
        durationSec: 138,
        licenseLabel: 'Free To Use (noncommercial)',
        licenseUrl: 'https://freetouse.com/license',
        sourceUrl: 'https://freetouse.com/music',
    },
];

export async function getAndroidRecommendations(
    recentTrack?: TrackItem | Song | null,
    languageOrLanguages?: string | string[],
    signal?: AbortSignal
): Promise<{ seed: TrackItem | null; tracks: TrackItem[]; ok: boolean }> {
    const seed = recentTrack ? toTrackItem(recentTrack) : null;
    const langs = normalizeMusicLanguages(languageOrLanguages);

    if (signal?.aborted) {
        return { seed, tracks: [], ok: false };
    }

    // 1. If we have a recent track with a valid YouTube video ID, try /api/up-next
    if (seed && /^[\w-]{11}$/.test(seed.id)) {
        const timeout = timeoutAbortSignal(6000);
        const combined = signal ? anyAbortSignal([signal, timeout.signal]) : undefined;
        try {
            const data = await catalogApi.upNext(seed.id, combined ? combined.signal : timeout.signal);
            if (data.length > 0) {
                const tracks: TrackItem[] = data
                    .filter(item => item && typeof item.id === 'string' && item.id !== seed.id)
                    .map(item => ({
                        id: item.id,
                        title: item.title || 'Unknown Track',
                        author: item.author || 'Unknown Artist',
                        authorId: '',
                        duration: item.duration || '',
                        type: 'song' as const,
                    }));
                if (tracks.length > 0) {
                    return { seed, tracks: rankSongsByLanguage(tracks, langs), ok: true };
                }
            }
        } catch {
            // Fall through to query-based fallback unless the caller aborted
        } finally {
            combined?.cleanup();
            timeout.cleanup();
        }
    }

    if (signal?.aborted) {
        return { seed, tracks: [], ok: false };
    }

    // 2. Fallback search by seed author/title or language-based trending search
    const query = seed
        ? (seed.author ? `${seed.author}` : seed.title)
        : (langs.length > 0 ? `${langs.slice(0, 2).join(' ')} top hits` : 'top music');

    const searchTimeout = timeoutAbortSignal(8000);
    const searchCombined = signal ? anyAbortSignal([signal, searchTimeout.signal]) : undefined;
    try {
        const data = await catalogApi.search(
            { query, catalog: 'youtube', filter: 'song' },
            searchCombined ? searchCombined.signal : searchTimeout.signal,
        );
        if (data.length > 0) {
            const tracks = (data as TrackItem[]).filter(t => t && t.id && (!seed || t.id !== seed.id));
            return { seed, tracks: rankSongsByLanguage(tracks, langs, query), ok: tracks.length > 0 };
        }
    } catch {
        // Fall through
    } finally {
        searchCombined?.cleanup();
        searchTimeout.cleanup();
    }

    return { seed, tracks: [], ok: false };
}

export async function getOpenAudioFeatured(signal?: AbortSignal): Promise<{ tracks: TrackItem[]; ok: boolean }> {
    if (signal?.aborted) {
        return { tracks: FALLBACK_OPEN_TRACKS, ok: false };
    }
    const timeout = timeoutAbortSignal(7000);
    const combined = signal ? anyAbortSignal([signal, timeout.signal]) : undefined;
    try {
        const { tracks } = await catalogApi.searchDiscovery(combined ? combined.signal : timeout.signal);
        if (tracks.length > 0) {
            return { tracks, ok: true };
        }
    } catch {
        // Use fallback tracks without marking discovery as successfully cached
    } finally {
        combined?.cleanup();
        timeout.cleanup();
    }
    return { tracks: FALLBACK_OPEN_TRACKS, ok: false };
}

export interface LanguageShelfData {
    language: string;
    label: string;
    tracks: TrackItem[];
    error?: string;
}

const HOME_SAAVN_TRACK_LIMIT = 24;
const HOME_SAAVN_CHART_LIMIT = 2;

function dedupeTracksById(tracks: TrackItem[]): TrackItem[] {
    const seen = new Set<string>();
    const out: TrackItem[] = [];
    for (const track of tracks) {
        if (!track?.id || seen.has(track.id)) continue;
        seen.add(track.id);
        out.push(track);
    }
    return out;
}

export async function getJioSaavnShelves(
    languages: string[],
    signal?: AbortSignal
): Promise<LanguageShelfData[]> {
    const langs = normalizeJioSaavnLanguageList(languages);
    if (langs.length === 0) return [];

    const outerTimeout = timeoutAbortSignal(20000);
    const combined = anyAbortSignal([signal, outerTimeout.signal]);
    const requestSignal = combined.signal;
    const results: LanguageShelfData[] = new Array(langs.length);
    const CONCURRENCY = 2; // Bounded concurrency so we do not overload the service

    let nextIndex = 0;
    async function worker() {
        while (nextIndex < langs.length) {
            if (requestSignal.aborted) return;
            const i = nextIndex++;
            const lang = langs[i];
            const opt = LOCALE_OPTIONS.find(o => o.value === lang);
            const label = opt ? opt.label : lang;
            try {
                const trending = await getJioSaavnTrending({
                    languages: [lang],
                    type: 'songs',
                    signal: requestSignal,
                    timeoutMs: DISCOVERY_SLICE_MS,
                    requireRolloutGate: true,
                });
                requestSignal.throwIfAborted();
                if (trending && trending.songs.length > 0) {
                    const tracks = rankSongsByLanguage(dedupeTracksById(trending.songs), lang).slice(0, HOME_SAAVN_TRACK_LIMIT);
                    if (tracks.length > 0) {
                        results[i] = { language: lang, label, tracks };
                        continue;
                    }
                }
                const query = `${lang} top songs`;
                const tracks = dedupeTracksById(await searchJioSaavn(query, requestSignal, HOME_SAAVN_TRACK_LIMIT));
                const ranked = rankSongsByLanguage(tracks, lang, query);
                results[i] = { language: lang, label, tracks: ranked };
            } catch (err) {
                results[i] = {
                    language: lang,
                    label,
                    tracks: [],
                    error: err instanceof Error ? err.message : 'Failed to load',
                };
            }
        }
    }

    try {
        const workers = Array.from({ length: Math.min(CONCURRENCY, langs.length) }, () => worker());
        await Promise.all(workers);
        return results.filter(Boolean);
    } finally {
        combined.cleanup();
        outerTimeout.cleanup();
    }
}

export async function getJioSaavnGlobalTop(
    language?: string,
    signal?: AbortSignal
): Promise<TrackItem[]> {
    const outerTimeout = timeoutAbortSignal(15000);
    const combined = anyAbortSignal([signal, outerTimeout.signal]);
    const requestSignal = combined.signal;
    try {
        const lang = language ? normalizeJioSaavnLanguage(language) : '';
        const trending = await getJioSaavnTrending({
            languages: lang ? [lang] : [],
            type: 'songs',
            signal: requestSignal,
            timeoutMs: DISCOVERY_SLICE_MS,
            requireRolloutGate: true,
        });
        requestSignal.throwIfAborted();
        const tracks = dedupeTracksById(trending?.songs ?? []).slice(0, HOME_SAAVN_TRACK_LIMIT);
        if (lang && tracks.length > 0) return rankSongsByLanguage(tracks, lang);
        if (!language && tracks.length < HOME_SAAVN_TRACK_LIMIT) {
            const chartTracks = await getQuickPicksChartTracks(requestSignal);
            requestSignal.throwIfAborted();
            tracks.push(...chartTracks);
        }
        if (tracks.length > 0) return dedupeTracksById(tracks).slice(0, HOME_SAAVN_TRACK_LIMIT);

        const query = lang ? `${lang} top songs` : 'trending songs';
        const results = dedupeTracksById(await searchJioSaavn(query, requestSignal, HOME_SAAVN_TRACK_LIMIT));
        return lang ? rankSongsByLanguage(results, lang, query) : results;
    } finally {
        combined.cleanup();
        outerTimeout.cleanup();
    }
}

async function getQuickPicksChartTracks(signal: AbortSignal): Promise<TrackItem[]> {
    const timeout = timeoutAbortSignal(7_000);
    const combined = anyAbortSignal([signal, timeout.signal]);
    try {
        const browse = await getJioSaavnBrowse({
            type: 'charts',
            signal: combined.signal,
            requireRolloutGate: true,
        });
        const ids = [...new Set(browse?.charts.map(chart => chart.id))].slice(0, HOME_SAAVN_CHART_LIMIT);
        if (ids.length === 0 || combined.signal.aborted) return [];

        const { getAppMusicCollections } = await import('@/services/music/appCollections');
        const collections = getAppMusicCollections();
        const pages = await Promise.all(ids.map(async id => {
            const result = await collections.tracks(
                { provider: 'jiosaavn', kind: 'playlist', id },
                { limit: HOME_SAAVN_TRACK_LIMIT },
                { signal: combined.signal },
            );
            return result.ok ? result.data.items : [];
        }));
        const tracks: TrackItem[] = [];
        const longest = Math.max(...pages.map(page => page.length));
        for (let index = 0; index < longest; index++) {
            for (const page of pages) {
                const song = page[index];
                if (song) tracks.push(toPlayerTrack(song));
            }
        }
        return tracks;
    } catch (error) {
        if (timeout.signal.aborted) return [];
        throw error;
    } finally {
        combined.cleanup();
        timeout.cleanup();
    }
}

export async function getJioSaavnLanguagePicks(
    languageOrLanguages?: string | string[],
    signal?: AbortSignal
): Promise<TrackItem[]> {
    const langs = normalizeJioSaavnLanguageList(languageOrLanguages);
    const targetLangs = langs.slice(0, 3);
    const outerTimeout = timeoutAbortSignal(15000);
    const combined = anyAbortSignal([signal, outerTimeout.signal]);
    const requestSignal = combined.signal;

    try {
        const canUseTrending = targetLangs.length === 0 || targetLangs.every(lang => JIOSAAVN_DISCOVERY_LANGUAGES.has(lang));
        if (canUseTrending) {
            const trending = await getJioSaavnTrending({
                languages: targetLangs,
                type: 'songs',
                signal: requestSignal,
                timeoutMs: DISCOVERY_SLICE_MS,
                requireRolloutGate: true,
            });
            requestSignal.throwIfAborted();
            if (trending && trending.songs.length > 0) {
                return rankSongsByLanguage(dedupeTracksById(trending.songs), targetLangs, '');
            }
        }

        // If no language preference, query general trending songs
        if (langs.length === 0) {
            const query = 'trending songs';
            const results = dedupeTracksById(await searchJioSaavn(query, requestSignal));
            return rankSongsByLanguage(results, '', query);
        }

        // Single language preference
        if (langs.length === 1) {
            const query = `${langs[0]} top songs`;
            const results = dedupeTracksById(await searchJioSaavn(query, requestSignal));
            return rankSongsByLanguage(results, langs, query);
        }

        // Multiple languages: fan out to at most 3 selected languages concurrently to prevent unbounded fanout
        const settled = await Promise.allSettled(
            targetLangs.map(l => searchJioSaavn(`${l} top songs`, requestSignal))
        );

        const batches: TrackItem[][] = [];
        for (const res of settled) {
            if (res.status === 'fulfilled' && Array.isArray(res.value)) {
                batches.push(res.value);
            }
        }

        if (batches.length === 0) {
            // If all language lookups failed, throw the first rejection if present
            const rejected = settled.find(s => s.status === 'rejected') as PromiseRejectedResult | undefined;
            if (rejected) throw rejected.reason;
            return [];
        }

        // Interleave tracks so each language is represented equally
        const seen = new Set<string>();
        const merged: TrackItem[] = [];
        const maxLen = Math.max(...batches.map(b => b.length));
        for (let i = 0; i < maxLen; i++) {
            for (const batch of batches) {
                const track = batch[i];
                if (track && !seen.has(track.id)) {
                    seen.add(track.id);
                    merged.push(track);
                }
            }
        }

        return rankSongsByLanguage(merged, langs, '');
    } finally {
        combined.cleanup();
        outerTimeout.cleanup();
    }
}

export interface JioSaavnBrowseDiscoveryData {
    languages: string[];
    charts: JioSaavnPlaylistSummary[];
    moods: JioSaavnCategoryModule[];
    genres: JioSaavnCategoryModule[];
    featuredPlaylists: JioSaavnPlaylistSummary[];
    albums?: JioSaavnAlbumSummary[];
    ok: boolean;
}

export async function getJioSaavnBrowseDiscovery(
    languageOrLanguages?: string | string[],
    signal?: AbortSignal,
): Promise<JioSaavnBrowseDiscoveryData> {
    if (isNative()) throw new Error('JioSaavn is only available on the website');
    const langs = normalizeJioSaavnLanguageList(languageOrLanguages).slice(0, 3);
    if (signal?.aborted) {
        return { languages: langs, charts: [], moods: [], genres: [], featuredPlaylists: [], ok: false };
    }

    const timeout = timeoutAbortSignal(10000);
    const combined = signal ? anyAbortSignal([signal, timeout.signal]) : undefined;
    const requestSignal = combined ? combined.signal : timeout.signal;
    try {
        const browse = await getJioSaavnBrowse({
            languages: langs,
            signal: requestSignal,
            timeoutMs: DISCOVERY_SLICE_MS,
            requireRolloutGate: true,
        });
        if (!browse || requestSignal.aborted) {
            return { languages: langs, charts: [], moods: [], genres: [], featuredPlaylists: [], ok: false };
        }
        return {
            languages: browse.languages,
            charts: browse.charts,
            moods: browse.moods,
            genres: browse.genres,
            featuredPlaylists: browse.featuredPlaylists,
            ok: true,
        };
    } catch {
        return { languages: langs, charts: [], moods: [], genres: [], featuredPlaylists: [], ok: false };
    } finally {
        combined?.cleanup();
        timeout.cleanup();
    }
}

export async function getJioSaavnForYou(options?: {
    recentTracks?: Array<TrackItem | Song>;
    languages?: string | string[];
    limit?: number;
    signal?: AbortSignal;
}): Promise<{ seed: TrackItem | null; tracks: TrackItem[]; ok: boolean }> {
    if (isNative()) throw new Error('JioSaavn is only available on the website');
    const rawHistory = options?.recentTracks ?? (await import('@/stores/playerStore')).usePlayerStore.getState().listeningHistory.map(item => item.song);
    const history = rawHistory.map(item => toTrackItem(item));
    const saavnSeed = history.find(track => isJioSaavnTrack(track.id)) ?? null;
    const langs = normalizeJioSaavnLanguageList(options?.languages ?? useListeningPreferences.getState().languages).slice(0, 3);
    const limit = Math.max(1, Math.min(HOME_SAAVN_TRACK_LIMIT, options?.limit ?? 16));

    if (options?.signal?.aborted) {
        return { seed: saavnSeed, tracks: [], ok: false };
    }

    const excludedIds = new Set<string>(history.map(track => track.id));
    const excludedKeys = new Set<string>(
        history.flatMap(track => songIdentityKeys(track.title, track.author)),
    );
    const seedTitleKey = saavnSeed ? canonicalSongTitle(saavnSeed.title) : '';

    const filterCandidates = (candidates: TrackItem[]) => {
        const seenIds = new Set<string>(excludedIds);
        const seenKeys = new Set<string>(excludedKeys);
        const filtered: TrackItem[] = [];
        for (const track of candidates) {
            if (!track?.id || !isJioSaavnTrack(track.id) || seenIds.has(track.id)) continue;
            if (seedTitleKey && canonicalSongTitle(track.title) === seedTitleKey) continue;
            const keys = songIdentityKeys(track.title, track.author);
            if (keys.some(key => seenKeys.has(key))) continue;
            seenIds.add(track.id);
            keys.forEach(key => seenKeys.add(key));
            filtered.push(track);
            if (filtered.length >= limit) break;
        }
        return rankSongsByLanguage(filtered, langs);
    };

    const timeout = timeoutAbortSignal(10000);
    const combined = options?.signal ? anyAbortSignal([options.signal, timeout.signal]) : undefined;
    const requestSignal = combined ? combined.signal : timeout.signal;
    try {
        if (saavnSeed) {
            const suggestions = await getJioSaavnSuggestions(saavnSeed.id, {
                limit: 20,
                languages: langs,
                signal: requestSignal,
                timeoutMs: DISCOVERY_SLICE_MS,
                requireRolloutGate: true,
            });
            if (requestSignal.aborted) {
                return { seed: saavnSeed, tracks: [], ok: false };
            }
            const curated = filterCandidates(suggestions);
            if (curated.length > 0) {
                return { seed: saavnSeed, tracks: curated, ok: true };
            }
        }

        const fallback = filterCandidates(await getJioSaavnLanguagePicks(langs, requestSignal));
        if (requestSignal.aborted) {
            return { seed: saavnSeed, tracks: [], ok: false };
        }
        return { seed: saavnSeed, tracks: fallback, ok: fallback.length > 0 };
    } catch {
        return { seed: saavnSeed, tracks: [], ok: false };
    } finally {
        combined?.cleanup();
        timeout.cleanup();
    }
}

export interface ResolverDiagnostics {
    platform: string;
    catalogName: string;
    catalogSourceUrl: string;
    listeningLanguage: string;
    streamPrimary: string;
    liveResolverStatus: string;
    liveResolverVersion?: number;
    audioEngine: string;
    nativeCapabilities?: NativeCapabilities;
}

export function getDiagnostics(provider: WebCatalog): ResolverDiagnostics {
    const native = isNative();
    const prefs = useListeningPreferences.getState();
    const langs = prefs.languages.length > 0
        ? prefs.languages
        : prefs.language ? [prefs.language] : [];

    let langLabel = 'No preference';
    if (langs.length > 0) {
        const labels = langs.map(code => {
            const opt = MUSIC_LANGUAGES.find(l => l.value === code);
            return opt?.value ? opt.label : code;
        });
        langLabel = labels.join(', ');
    }

    const baseUrl = API_BASE_URL.replace(/\/+$/, '') || '(relative /api)';

    // Live resolver check
    const manifestUrl = import.meta.env.VITE_RESOLVER_MANIFEST_URL;
    const publicKey = import.meta.env.VITE_RESOLVER_PUBLIC_KEY;
    let liveResolverStatus = 'Not configured';
    let liveResolverVersion: number | undefined;

    if (manifestUrl && publicKey) {
        liveResolverStatus = 'Configured';
        try {
            const cached = localStorage.getItem('m14u.live-resolver.v1');
            if (cached) {
                const parsed = JSON.parse(cached) as { version?: number };
                if (parsed?.version) {
                    liveResolverVersion = parsed.version;
                    liveResolverStatus = `Active (v${parsed.version})`;
                }
            } else {
                liveResolverStatus = 'Ready (no cached bundle)';
            }
        } catch {
            liveResolverStatus = 'Configured (cache unavailable)';
        }
    }

    if (native) {
        const caps = getCachedNativeCapabilities();
        const jsResolverEnabled = import.meta.env.VITE_YOUTUBE_JS_RESOLVER !== 'false';
        const engineDetails = caps
            ? `Media3 / ExoPlayer (NativePlayback v${caps.abiVersion}${caps.headlessResolver ? ', headless JS' : ''})`
            : 'Media3 / ExoPlayer (NativePlayback)';
        return {
            platform: 'Android (Capacitor Native)',
            catalogName: 'YouTube Music (Direct worker catalog)',
            catalogSourceUrl: `${baseUrl}/api/*?catalog=youtube`,
            listeningLanguage: langLabel,
            streamPrimary: caps?.nativeYouTube
                ? 'Native signed resolver → NewPipe fallback'
                : jsResolverEnabled
                ? 'Foreground JS resolver (youtubei.js) → NewPipe fallback'
                : 'Bundled NewPipe Extractor (StreamExtractor plugin)',
            liveResolverStatus,
            liveResolverVersion,
            audioEngine: engineDetails,
            ...(caps ? { nativeCapabilities: caps } : {}),
        };
    }

    if (provider === 'jiosaavn') {
        return {
            platform: 'Web Browser',
            catalogName: 'JioSaavn',
            catalogSourceUrl: `${jioSaavnSearchOrigin}/api/search/songs`,
            listeningLanguage: langLabel,
            streamPrimary: 'Vercel (302) → Cloudflare Worker (302) → Render (AAC byte-ranges)',
            liveResolverStatus: 'Web uses direct audio endpoints',
            audioEngine: 'HTML5 Audio (HTMLAudioElement)',
        };
    }

    return {
        platform: 'Web Browser',
        catalogName: 'Open Audio (Audius, Jamendo, Free To Use)',
        catalogSourceUrl: `${baseUrl}/api/* (Open Federated)`,
        listeningLanguage: langLabel,
        streamPrimary: 'Worker /api/stream (Direct audio format)',
        liveResolverStatus: 'Web uses direct audio endpoints',
        audioEngine: 'HTML5 Audio (HTMLAudioElement)',
    };
}
