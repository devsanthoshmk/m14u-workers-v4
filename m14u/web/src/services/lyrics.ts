/**
 * LRCLIB Lyrics Service.
 * Fetches time-synced and plain lyrics from lrclib.net.
 * Docs: https://lrclib.net/docs
 */

import { isJioSaavnTrack } from './jiosaavn/jiosaavn';
import { songIdentityKeys } from '@/lib/utils/songIdentity';
import { extractQualifiers, sameQualifierSet } from '@/lib/utils/trackQualifiers';
import type { Lyrics, Result } from './music/domain';
import { LRCLIB_BASE_URL } from '@/utils/constants';
import type { LyricLine, LRCLibResponse, LyricsData } from '@/types/lyrics';

/**
 * Parses LRC format string into structured LyricLine array.
 * LRC format: [mm:ss.xx] text
 * @example parseLRC("[00:12.34] Hello world\n[00:15.00] Second line")
 */
export function parseLRC(lrcString: string): LyricLine[] {
    if (!lrcString) return [];

    const lines: LyricLine[] = [];
    const lineRegex = /\[(\d{2}):(\d{2})\.(\d{2,3})\]\s*(.*)/;

    for (const rawLine of lrcString.split('\n')) {
        const match = rawLine.trim().match(lineRegex);
        if (!match) continue;

        const minutes = parseInt(match[1], 10);
        const seconds = parseInt(match[2], 10);
        const centiseconds = parseInt(match[3].padEnd(3, '0').slice(0, 3), 10);
        const time = minutes * 60 + seconds + centiseconds / 1000;
        const text = match[4].trim();

        // Skip empty lines and metadata tags
        if (text) {
            lines.push({ time, text });
        }
    }

    return lines.sort((a, b) => a.time - b.time);
}

/**
 * Fetch lyrics for a track using exact match (best quality).
 * Uses /api/get which requires track_name, artist_name, album_name, duration.
 */
export async function getLyrics(
    trackName: string,
    artistName: string,
    albumName?: string,
    duration?: number | null,
    trackId?: string,
    signal: AbortSignal = new AbortController().signal,
    providerLyrics?: (trackId: string, signal: AbortSignal) => Promise<Result<Lyrics>>,
): Promise<LyricsData> {
    const lrclib = await getLRCLibLyrics(trackName, artistName, albumName, duration, signal);
    signal.throwIfAborted();
    if (lrclib.synced?.length || lrclib.instrumental || !trackId || !isJioSaavnTrack(trackId) || !providerLyrics) return lrclib;

    const lyrics = await providerLyrics(trackId, signal);
    signal.throwIfAborted();
    return lyrics.ok ? {
        synced: null, unsynced: lyrics.data.text, instrumental: false, source: 'jiosaavn', copyright: lyrics.data.copyright,
    } : lrclib;
}

async function fetchExactLRCLib(
    trackName: string,
    artistName: string,
    albumName: string | undefined,
    duration: number | null | undefined,
    matches: (candidate: unknown) => candidate is LRCLibResponse,
    signal: AbortSignal,
): Promise<LyricsData | null> {
    try {
        const params = new URLSearchParams({
            track_name: trackName,
            artist_name: artistName,
        });

        if (albumName) params.set('album_name', albumName);
        if (duration) params.set('duration', String(Math.round(duration)));

        const res = await fetch(`${LRCLIB_BASE_URL}/api/get?${params.toString()}`, { signal });
        if (!res.ok) return null;
        const exact: unknown = await res.json();
        return matches(exact) ? transformResponse(exact) : null;
    } catch {
        signal.throwIfAborted();
        return null;
    }
}

async function fetchSearchLRCLib(
    trackName: string,
    artistName: string,
    matches: (candidate: unknown) => candidate is LRCLibResponse,
    signal: AbortSignal,
): Promise<LyricsData | null> {
    try {
        const query = `${trackName} ${artistName}`;
        const res = await fetch(
            `${LRCLIB_BASE_URL}/api/search?q=${encodeURIComponent(query)}`, { signal },
        );

        if (!res.ok) {
            return null;
        }

        const results: unknown = await res.json();
        const candidates = Array.isArray(results) ? results.filter(matches) : [];
        const best = candidates.find(candidate => candidate.syncedLyrics) ?? candidates[0];
        return best ? transformResponse(best) : null;
    } catch {
        signal.throwIfAborted();
        return null;
    }
}

async function getLRCLibLyrics(
    trackName: string,
    artistName: string,
    albumName: string | undefined,
    duration: number | null | undefined,
    signal: AbortSignal,
): Promise<LyricsData> {
    const matches = recordingMatcher(trackName, artistName, albumName, duration);
    const primaryArtist = artistName.split(',')[0].trim();
    const hasPrimaryFallback = Boolean(primaryArtist && primaryArtist !== artistName.trim());

    const exact = await fetchExactLRCLib(trackName, artistName, albumName, duration, matches, signal);
    if (exact) return exact;

    if (hasPrimaryFallback) {
        const primaryExact = await fetchExactLRCLib(trackName, primaryArtist, albumName, duration, matches, signal);
        if (primaryExact) return primaryExact;
    }

    return searchAndGetLyrics(trackName, artistName, primaryArtist, hasPrimaryFallback, matches, signal);
}

/**
 * Fallback: search LRCLIB for lyrics when exact match fails.
 */
async function searchAndGetLyrics(
    trackName: string,
    artistName: string,
    primaryArtist: string,
    hasPrimaryFallback: boolean,
    matches: (candidate: unknown) => candidate is LRCLibResponse,
    signal: AbortSignal,
): Promise<LyricsData> {
    const found = await fetchSearchLRCLib(trackName, artistName, matches, signal);
    if (found) return found;

    if (hasPrimaryFallback) {
        const primaryFound = await fetchSearchLRCLib(trackName, primaryArtist, matches, signal);
        if (primaryFound) return primaryFound;
    }

    return emptyLyrics();
}

function recordingMatcher(
    title: string, artist: string, album: string | undefined, duration: number | null | undefined,
) {
    const target = new Set(songIdentityKeys(title, artist));
    const titleQualifiers = extractQualifiers(title);
    const recordingQualifiers = extractQualifiers(title, album ?? '');

    return (candidate: unknown): candidate is LRCLibResponse => {
        if (!candidate || typeof candidate !== 'object') return false;
        const row = candidate as Partial<LRCLibResponse>;
        if (typeof row.trackName !== 'string' || typeof row.artistName !== 'string' ||
            typeof row.instrumental !== 'boolean' || !(row.syncedLyrics === null || typeof row.syncedLyrics === 'string') ||
            !(row.plainLyrics === null || typeof row.plainLyrics === 'string')) return false;
        if (duration && (!Number.isFinite(row.duration) || Math.abs(duration - row.duration!) > 15)) return false;
        if (!songIdentityKeys(row.trackName, row.artistName).some(key => target.has(key))) return false;

        // Identity normalization can remove a soundtrack suffix. The album can also carry a version tag.
        const candidateAlbum = typeof row.albumName === 'string' ? row.albumName : '';
        return sameQualifierSet(titleQualifiers, extractQualifiers(row.trackName)) &&
            sameQualifierSet(recordingQualifiers, extractQualifiers(row.trackName, candidateAlbum));
    };
}

function transformResponse(data: LRCLibResponse): LyricsData {
    return {
        synced: data.syncedLyrics ? parseLRC(data.syncedLyrics) : null,
        unsynced: data.plainLyrics || null,
        instrumental: data.instrumental,
        source: 'lrclib',
    };
}

function emptyLyrics(): LyricsData {
    return {
        synced: null,
        unsynced: null,
        instrumental: false,
        source: 'lrclib',
    };
}
