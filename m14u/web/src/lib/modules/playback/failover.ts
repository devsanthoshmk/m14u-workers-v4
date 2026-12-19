import type { ExplicitAudioQuality } from './audioQuality';
import type { StreamData, TrackItem } from '@/types/music';
import type { NativePlaybackState } from '@/plugins/NativePlayback';
import { isJioSaavnTrack } from '@/services/jiosaavn/jiosaavn';
import { recordVerifiedFallbackPlayback, revalidateFailedFallbackPlayback, useSaavnFallbackStore, type ResolvedTrackFallback } from '@/services/jiosaavn/saavnFallback';
import type { QueueItem } from './queue';

export const OPEN_AUDIO_PREFIX_RE = /^(archive|commons|audius|openverse|freetouse):/;

export function isEligibleYouTubeTrackId(id: string | undefined): boolean {
    return Boolean(id && !isJioSaavnTrack(id) && !OPEN_AUDIO_PREFIX_RE.test(id));
}

export function buildFallbackStreamData(match: ResolvedTrackFallback): StreamData {
    return {
        title: match.matchedTrack.title,
        adaptiveFormats: [
            {
                url: match.streamUrl,
                type: match.mimeType,
                bitrate: '320000',
                encoding: 'aac',
            },
        ],
    };
}

export interface RowFailoverTracker {
    clearAll: () => void;
    clearForDisable: () => void;
    clearRow: (queueId: string) => void;
    clearRowRetry: (queueId: string) => void;
    markStarted: (queueId: string, song: TrackItem) => void;
    markFailed: (queueId: string, song: TrackItem) => void;
    markAttempted: (queueId: string) => void;
    getActiveMatch: (queueId: string) => ResolvedTrackFallback | undefined;
    setActiveMatch: (queueId: string, match: ResolvedTrackFallback) => void;
    resolveEffectiveTrackId: (row: Pick<QueueItem, 'queueId' | 'song'>) => string;
    canTriggerNativeRowFailover: (
        snapshot: Pick<NativePlaybackState, 'queueId' | 'error' | 'playing' | 'position'>,
        songId: string | undefined,
    ) => boolean;
    canAttemptStartFailover: (queueId: string | undefined, songId: string | undefined) => boolean;
}

export function createRowFailoverTracker(): RowFailoverTracker {
    const fallbackAttemptedQueueIds = new Set<string>();
    const activeFailoverMatches = new Map<string, ResolvedTrackFallback>();
    const startedQueueIds = new Set<string>();
    const checkedMatches = new WeakSet<ResolvedTrackFallback>();

    const getActiveMatch = (queueId: string): ResolvedTrackFallback | undefined => {
        if (!useSaavnFallbackStore.getState().enabled) return undefined;
        return activeFailoverMatches.get(queueId);
    };

    return {
        clearAll: () => {
            fallbackAttemptedQueueIds.clear();
            activeFailoverMatches.clear();
            startedQueueIds.clear();
        },
        clearForDisable: () => {
            activeFailoverMatches.clear();
            fallbackAttemptedQueueIds.clear();
        },
        clearRow: (queueId: string) => {
            fallbackAttemptedQueueIds.delete(queueId);
            activeFailoverMatches.delete(queueId);
            startedQueueIds.delete(queueId);
        },
        clearRowRetry: (queueId: string) => {
            activeFailoverMatches.delete(queueId);
            fallbackAttemptedQueueIds.delete(queueId);
        },
        markStarted: (queueId, song) => {
            if (startedQueueIds.has(queueId)) return;
            startedQueueIds.add(queueId);
            const match = getActiveMatch(queueId);
            if (match) void recordVerifiedFallbackPlayback(song, match).catch(error => {
                console.warn('Could not record verified playback alternate', error);
            });
        },
        markFailed: (queueId, song) => {
            const match = getActiveMatch(queueId);
            if (!match || checkedMatches.has(match)) return;
            checkedMatches.add(match);
            void revalidateFailedFallbackPlayback(song, match).catch(error => {
                console.warn('Could not revalidate playback alternate', error);
            });
        },
        markAttempted: (queueId: string) => {
            fallbackAttemptedQueueIds.add(queueId);
        },
        getActiveMatch,
        setActiveMatch: (queueId: string, match: ResolvedTrackFallback) => {
            activeFailoverMatches.set(queueId, match);
        },
        resolveEffectiveTrackId: (row) => getActiveMatch(row.queueId)?.matchedTrack.id ?? row.song.id,
        canTriggerNativeRowFailover: (snapshot, songId) =>
            Boolean(snapshot.error) &&
            !snapshot.playing &&
            snapshot.position === 0 &&
            !startedQueueIds.has(snapshot.queueId) &&
            !fallbackAttemptedQueueIds.has(snapshot.queueId) &&
            !getActiveMatch(snapshot.queueId) &&
            isEligibleYouTubeTrackId(songId),
        canAttemptStartFailover: (queueId, songId) =>
            Boolean(queueId && isEligibleYouTubeTrackId(songId) && !fallbackAttemptedQueueIds.has(queueId)),
    };
}

export async function resolveAndRecordYouTubeFallback({
    song,
    error,
    signal,
    isStale,
    quality,
}: {
    song: TrackItem;
    error: unknown;
    signal: AbortSignal;
    isStale: () => boolean;
    quality?: ExplicitAudioQuality;
}): Promise<{ stale: true } | { stale: false; match: ResolvedTrackFallback | null }> {
    const fallbackStore = useSaavnFallbackStore.getState();
    const match = fallbackStore.enabled
        ? await fallbackStore.resolveTrackFallback(song, { signal, quality })
        : null;
    if (signal.aborted || isStale()) {
        return { stale: true };
    }

    useSaavnFallbackStore.getState().recordYouTubeFailure({
        trackId: song.id,
        error,
        aborted: signal.aborted,
    });

    if (!match || !useSaavnFallbackStore.getState().enabled) {
        return { stale: false, match: null };
    }

    return { stale: false, match };
}
