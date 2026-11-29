import type {
    NativeCapabilities,
    NativeQueueItem,
    NativeTrackSource,
} from '@/plugins/NativePlayback';
import { trackArtworkUrls } from '@/utils/trackArtwork';
import { buildResolverKey, computeSourceExpiryMs } from '@/lib/modules/resolver/lookahead';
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
    capabilities: NativeCapabilities,
    options?: {
        active?: { queueId: string; legacyUrl: string; source?: NativeTrackSource };
        resolveTrackId?: (row: QueueItem) => string;
    },
): NativeQueueItem[] {
    const isV2 = capabilities.abiVersion >= 2;
    const active = options?.active;
    const resolveTrackId = options?.resolveTrackId;
    return queue.map((row) => {
        const { queueId, song } = row;
        const isActive = queueId === active?.queueId;
        const effectiveTrackId = resolveTrackId ? resolveTrackId(row) : song.id;
        const resolverKey = isV2 ? buildResolverKey(effectiveTrackId) : undefined;
        return {
            queueId,
            id: song.id,
            title: song.name || song.title,
            artist: song.artist?.name || song.author,
            artwork: trackArtworkUrls(song),
            url: isActive ? active.legacyUrl : undefined,
            ...(isV2 && resolverKey ? { resolverKey } : {}),
            ...(isV2 && isActive && active?.source ? { source: active.source } : {}),
        };
    });
}
