import type {
    NativeQueueItem,
    NativeTrackSource,
} from '@/plugins/NativePlayback';
import { trackArtworkUrls } from '@/utils/trackArtwork';
import { buildResolverKey, computeSourceExpiryMs } from '@/lib/modules/resolver/lookahead';
import type { AudioQuality } from './audioQuality';
import type { QueueItem } from './queue';

export const NATIVE_REPEAT = { off: 0, one: 1, all: 2 } as const;

export function buildNativeTrackSource(
    streamUrl?: string,
    mimeType?: string,
): NativeTrackSource | undefined {
    if (!streamUrl) return undefined;
    const expiresAtMs = computeSourceExpiryMs(streamUrl);
    if (expiresAtMs === null) return undefined;
    return {
        url: streamUrl,
        ...(mimeType ? { mimeType } : {}),
        expiresAtMs,
    };
}

export function buildNativeQueue(
    queue: QueueItem[],
    options?: {
        active?: { queueId: string; source: NativeTrackSource };
        resolveTrackId?: (row: QueueItem) => string;
        audioQuality?: AudioQuality;
    },
): NativeQueueItem[] {
    const active = options?.active;
    const resolveTrackId = options?.resolveTrackId;
    const audioQuality = options?.audioQuality;
    return queue.map((row) => {
        const { queueId, song } = row;
        const isActive = queueId === active?.queueId;
        const effectiveTrackId = resolveTrackId ? resolveTrackId(row) : song.id;
        const resolverKey = buildResolverKey(effectiveTrackId);
        if (!resolverKey) throw new Error('Missing track ID');
        return {
            queueId,
            id: song.id,
            title: song.name || song.title,
            artist: song.artist?.name || song.author,
            artwork: trackArtworkUrls(song),
            resolverKey,
            ...(resolverKey.provider === 'jiosaavn' && audioQuality && audioQuality !== 'auto'
                ? { requestedAudioQuality: audioQuality }
                : {}),
            ...(isActive ? { source: active.source } : {}),
        };
    });
}
