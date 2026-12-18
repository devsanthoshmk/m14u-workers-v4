import type { TrackItem } from '@/types/music';
import { anyAbortSignal, timeoutAbortSignal } from '@/lib/modules/resolver/abortSignal';
import { canonicalSongTitle, normalizeSongText, songIdentityKeys } from '@/lib/utils/songIdentity';
import { catalogApi } from '@/services/catalog/apiClient';
import { getJioSaavnSuggestions, searchJioSaavn, type JioSaavnAccessOptions } from '../jiosaavn/jiosaavn';

type SongIdentity = Pick<TrackItem, 'id' | 'title' | 'author'>;
const RECOMMENDATION_BATCH_SIZE = 8;
const SUGGESTIONS_TIMEOUT_MS = 5_000;

export const cleanArtistName = (name: string) => name.replace(/\s+-\s+Topic$/i, '').trim();
export const splitArtists = (name: string) =>
    name.split(/,|\s+&\s+/).map(part => normalizeSongText(cleanArtistName(part))).filter(Boolean);

const normalize = normalizeSongText;
const cleanArtist = cleanArtistName;
const artists = splitArtists;
const creditArtists = (author: string) =>
    author.split(',').map(part => normalize(cleanArtist(part))).filter(Boolean);

function sameSong(a: SongIdentity, b: SongIdentity) {
    const title = normalize(a.title);
    const names = artists(a.author);
    return Boolean(title && title === normalize(b.title) && artists(b.author).some(name => names.includes(name)));
}

function validSongIdentities(data: unknown, signal: AbortSignal): SongIdentity[] {
    signal.throwIfAborted();
    return Array.isArray(data) ? data.filter(song => typeof song?.id === 'string' &&
        typeof song.title === 'string' && typeof song.author === 'string' && song.title && song.author) : [];
}

export interface SaavnRecommendationSeed {
    id: string;
    title: string;
    artist: string;
    exclude?: readonly string[];
    excludeIds?: readonly string[];
}

export async function recommendSaavnTracks(
    seedInput: SaavnRecommendationSeed,
    signal: AbortSignal,
): Promise<TrackItem[]> {
    const primaryArtist = cleanArtist(seedInput.artist.split(',')[0] ?? '');
    const artistKey = normalize(primaryArtist);
    const seedTitle = canonicalSongTitle(seedInput.title);
    if (!artistKey || !seedTitle) return [];

    const excluded = new Set(seedInput.exclude ?? []);
    const rawSeedId = seedInput.id.startsWith('jiosaavn:') ? seedInput.id.slice('jiosaavn:'.length) : seedInput.id;
    const excludedIds = new Set([seedInput.id, `jiosaavn:${rawSeedId}`, ...(seedInput.excludeIds ?? [])]);

    const dedupeBatch = (tracks: TrackItem[]) => {
        const seen = new Set(excluded);
        const seenIds = new Set(excludedIds);
        return tracks.filter(track => {
            if (seenIds.has(track.id)) return false;
            const keys = songIdentityKeys(track.title, track.author);
            if (keys.some(key => seen.has(key))) return false;
            seenIds.add(track.id);
            keys.forEach(key => seen.add(key));
            return true;
        }).slice(0, RECOMMENDATION_BATCH_SIZE);
    };

    const lookup = async (
        query: string,
        targetArtistKey: string,
        lookupSignal: AbortSignal,
        exactTitle?: string,
    ): Promise<TrackItem[]> => {
        const candidates = await searchJioSaavn(query, lookupSignal, exactTitle ? 5 : 20);
        lookupSignal.throwIfAborted();
        const seen = new Set([seedTitle]);
        const matches: TrackItem[] = [];
        for (const song of candidates) {
            const rawId = song.id.startsWith('jiosaavn:') ? song.id.slice('jiosaavn:'.length) : song.id;
            const key = canonicalSongTitle(song.title);
            if (!rawId || rawId === rawSeedId || excludedIds.has(song.id) || !key || seen.has(key)) continue;
            if (songIdentityKeys(song.title, song.author).some(identity => excluded.has(identity))) continue;
            if (exactTitle && key !== exactTitle) continue;
            if (!creditArtists(song.author).includes(targetArtistKey)) continue;
            seen.add(key);
            matches.push(song);
            if (matches.length >= RECOMMENDATION_BATCH_SIZE) break;
        }
        return matches;
    };

    let tracks: TrackItem[] = [];
    if (/^[\w-]{1,64}$/.test(rawSeedId)) {
        const suggestTimeout = timeoutAbortSignal(SUGGESTIONS_TIMEOUT_MS);
        const suggestCombined = anyAbortSignal([signal, suggestTimeout.signal]);
        try {
            const suggested = await getJioSaavnSuggestions(rawSeedId, {
                limit: 20,
                signal: suggestCombined.signal,
            });
            signal.throwIfAborted();
            tracks = dedupeBatch(
                suggested.filter(track => {
                    const key = canonicalSongTitle(track.title);
                    return Boolean(key) && key !== seedTitle;
                }),
            );
        } catch {
            signal.throwIfAborted();
        } finally {
            suggestCombined.cleanup();
            suggestTimeout.cleanup();
        }
    }
    if (tracks.length >= RECOMMENDATION_BATCH_SIZE) return tracks;

    let artistTracks: TrackItem[] = [];
    try {
        artistTracks = await lookup(primaryArtist, artistKey, signal);
    } catch {
        signal.throwIfAborted();
    }
    tracks = dedupeBatch([...tracks, ...artistTracks]);
    if (tracks.length >= RECOMMENDATION_BATCH_SIZE) return tracks;

    const enrichTimeout = timeoutAbortSignal(15_000);
    const enrichCombined = anyAbortSignal([signal, enrichTimeout.signal]);
    const enrichSignal = enrichCombined.signal;
    try {
        // A generic artist search can return only compilation copies of the seed.
        const ytSongs = await catalogApi.search(
            { query: `${seedInput.title} ${primaryArtist}`, catalog: 'youtube', filter: 'song' },
            enrichSignal,
        );
        enrichSignal.throwIfAborted();
        const ytSeed = ytSongs.find(track =>
            track.type === 'song' &&
            canonicalSongTitle(track.title) === seedTitle &&
            creditArtists(track.author).includes(artistKey),
        );
        if (!ytSeed) return tracks;

        const related = validSongIdentities(await catalogApi.upNext(ytSeed.id, enrichSignal), enrichSignal).filter(track =>
            canonicalSongTitle(track.title) !== seedTitle &&
            !songIdentityKeys(track.title, track.author).some(key => excluded.has(key)),
        );

        for (let i = 0; i < related.length && tracks.length < RECOMMENDATION_BATCH_SIZE; i += 3) {
            signal.throwIfAborted();
            if (enrichSignal.aborted) break;
            const batch = await Promise.allSettled(related.slice(i, i + 3).map(track => {
                const relArtistKey = creditArtists(track.author)[0] ?? '';
                if (!relArtistKey) return Promise.resolve([] as TrackItem[]);
                return lookup(`${track.title} ${cleanArtist(track.author)}`, relArtistKey, enrichSignal, canonicalSongTitle(track.title));
            }));
            signal.throwIfAborted();
            const matched = batch.flatMap(result => (result.status === 'fulfilled' ? result.value : []));
            tracks = dedupeBatch([...tracks, ...matched]);
            if (enrichSignal.aborted) break;
        }
        return tracks;
    } catch {
        signal.throwIfAborted();
        return tracks;
    } finally {
        enrichCombined.cleanup();
        enrichTimeout.cleanup();
    }
}

export async function findYouTubeSong(query: string, signal: AbortSignal) {
    const songs = validSongIdentities(
        await catalogApi.search({ query, catalog: 'youtube', filter: 'song' }, signal),
        signal,
    );
    const term = normalize(query);
    return songs.find(song => {
        const title = normalize(song.title);
        return title && (term === title || artists(song.author).some(artist =>
            term === `${title} ${artist}` || term === `${artist} ${title}`));
    });
}

export async function findSaavnMatch(
    seed: SongIdentity,
    results: TrackItem[],
    signal: AbortSignal,
    options?: JioSaavnAccessOptions,
) {
    const existing = results.find(track => sameSong(track, seed));
    if (existing) return existing;
    // A title-only search can miss a recording that appears with its artist.
    const targeted = await searchJioSaavn(`${seed.title} ${cleanArtist(seed.author)}`, signal, undefined, options);
    return targeted.find(track => sameSong(track, seed));
}

export async function findSaavnAlternatives(seed: SongIdentity, results: TrackItem[], signal: AbortSignal) {
    const recommendations = validSongIdentities(await catalogApi.upNext(seed.id, signal), signal);
    const seen = new Set(results.map(track => track.id));
    const matches: TrackItem[] = [];
    const candidates = recommendations.filter(song => song.id !== seed.id && !sameSong(song, seed)).slice(0, 12);
    // Keep at most three provider lookups in flight, in recommendation order.
    for (let i = 0; i < candidates.length && matches.length < 4; i += 3) {
        if (signal.aborted) break;
        const batch = await Promise.allSettled(candidates.slice(i, i + 3).map(async song => {
            const tracks = await searchJioSaavn(`${song.title} ${cleanArtist(song.author)}`, signal);
            return tracks.find(track => sameSong(track, song));
        }));
        for (const result of batch) {
            if (result.status !== 'fulfilled' || !result.value || seen.has(result.value.id) || matches.length === 4) continue;
            seen.add(result.value.id);
            matches.push(result.value);
        }
    }
    return matches;
}

export async function findMoreByArtist(seed: SongIdentity, results: TrackItem[], signal: AbortSignal) {
    const names = artists(seed.author);
    const query = cleanArtist(seed.author).split(/,|\s+&\s+/)[0]?.trim();
    if (!query || !names.length || names[0] === 'unknown') return [];
    const tracks = await searchJioSaavn(query, signal);
    const seen = new Set(results.map(track => track.id));
    return tracks.filter(track => !seen.has(track.id) && !sameSong(track, seed) &&
        artists(track.author).some(name => names.includes(name))).slice(0, 4);
}
