import type { TrackItem } from '@/types/music';
import { generateId, shuffleArray } from '@/utils/format';
import { songIdentityKeys } from '@/lib/utils/songIdentity';
import { isJioSaavnTrack } from '@/services/jiosaavn/jiosaavn';

export interface QueueItem {
    queueId: string;
    song: TrackItem;
    addedAt: number;
}

export type RepeatMode = 'off' | 'all' | 'one';

export interface QueueStateSlice {
    queue: QueueItem[];
    originalQueue: QueueItem[];
    queueIndex: number;
    isShuffled: boolean;
}

export function createQueueItem(song: TrackItem): QueueItem {
    return {
        queueId: generateId(),
        song,
        addedAt: Date.now(),
    };
}

export function dedupeWebQueueItems(items: QueueItem[], selected?: QueueItem): QueueItem[] {
    const seen = new Set<string>();
    const seenIds = new Set<string>();
    const keep = ({ song }: QueueItem) => {
        if (!isJioSaavnTrack(song.id)) return true;
        const keys = songIdentityKeys(song.title, song.author);
        if (seenIds.has(song.id) || keys.some(key => seen.has(key))) return false;
        seenIds.add(song.id);
        keys.forEach(key => seen.add(key));
        return true;
    };
    // Reserve the tapped release before scanning the list so an earlier compilation copy cannot replace it.
    if (selected) keep(selected);
    return items.filter(item => item === selected || keep(item));
}

export function buildQueueSelection(
    songs: TrackItem[],
    startIndex = 0,
    shuffled = false,
    dedupeJioSaavn = false,
): QueueStateSlice {
    const items = songs.map(createQueueItem);
    const selected = shuffled ? undefined : items[startIndex] ?? items[0];
    const unique = dedupeJioSaavn ? dedupeWebQueueItems(items, selected) : items;
    const queue = shuffled ? shuffleArray(unique) : unique;
    const queueIndex = selected ? queue.indexOf(selected) : 0;
    return {
        queue,
        originalQueue: unique,
        queueIndex,
        isShuffled: shuffled,
    };
}

export function toggleQueueShuffle(state: QueueStateSlice): QueueStateSlice | null {
    const { isShuffled, queue, queueIndex, originalQueue } = state;
    if (queue.length < 2) return null;
    if (isShuffled) {
        const currentQueueId = queue[queueIndex]?.queueId;
        const restoredIndex = originalQueue.findIndex(q => q.queueId === currentQueueId);
        return {
            isShuffled: false,
            queue: [...originalQueue],
            queueIndex: restoredIndex,
            originalQueue,
        };
    }
    const currentItem = queue[queueIndex];
    const rest = queue.filter((_, i) => i !== queueIndex);
    const shuffled = [currentItem, ...shuffleArray(rest)].filter(Boolean);
    return {
        isShuffled: true,
        originalQueue: [...queue],
        queue: shuffled,
        queueIndex: currentItem ? 0 : -1,
    };
}

export function appendQueueItem(
    state: Pick<QueueStateSlice, 'queue' | 'originalQueue' | 'isShuffled'>,
    song: TrackItem,
): Pick<QueueStateSlice, 'queue' | 'originalQueue'> {
    const item = createQueueItem(song);
    return {
        queue: [...state.queue, item],
        originalQueue: state.isShuffled
            ? [...state.originalQueue, item]
            : [...state.queue, item],
    };
}

export function insertNextQueueItem(
    state: QueueStateSlice,
    song: TrackItem,
): Pick<QueueStateSlice, 'queue' | 'originalQueue'> {
    const item = createQueueItem(song);
    const insertAt = state.queueIndex + 1;
    const newQueue = [...state.queue];
    newQueue.splice(insertAt, 0, item);
    return {
        queue: newQueue,
        originalQueue: state.isShuffled
            ? [...state.originalQueue, item]
            : newQueue,
    };
}

export function removeQueueItem(
    state: QueueStateSlice,
    queueId: string,
): Pick<QueueStateSlice, 'queue' | 'queueIndex' | 'originalQueue'> | null {
    const removeIndex = state.queue.findIndex(q => q.queueId === queueId);
    if (removeIndex === -1) return null;

    const newQueue = state.queue.filter(q => q.queueId !== queueId);
    let newIndex = state.queueIndex;

    if (removeIndex < state.queueIndex) {
        newIndex = state.queueIndex - 1;
    }

    return {
        queue: newQueue,
        queueIndex: newQueue.length === 0 ? -1 : newIndex,
        originalQueue: state.isShuffled
            ? state.originalQueue.filter(q => q.queueId !== queueId)
            : newQueue,
    };
}

export function reorderQueueItems(
    state: QueueStateSlice,
    fromIndex: number,
    toIndex: number,
): Pick<QueueStateSlice, 'queue' | 'queueIndex' | 'originalQueue'> {
    const newQueue = [...state.queue];
    const [moved] = newQueue.splice(fromIndex, 1);
    newQueue.splice(toIndex, 0, moved);

    let newIndex = state.queueIndex;
    if (fromIndex === state.queueIndex) {
        newIndex = toIndex;
    } else if (fromIndex < state.queueIndex && toIndex >= state.queueIndex) {
        newIndex = state.queueIndex - 1;
    } else if (fromIndex > state.queueIndex && toIndex <= state.queueIndex) {
        newIndex = state.queueIndex + 1;
    }

    return {
        queue: newQueue,
        queueIndex: newIndex,
        originalQueue: state.isShuffled ? state.originalQueue : newQueue,
    };
}

export function resolveNextQueueIndex(
    queueLength: number,
    queueIndex: number,
    repeatMode: RepeatMode,
): number | null {
    if (queueLength === 0) return null;
    const nextIndex = queueIndex + 1;
    if (nextIndex >= queueLength) {
        return repeatMode === 'all' ? 0 : null;
    }
    return nextIndex;
}

export function resolvePreviousQueueIndex(queueIndex: number): number {
    return Math.max(0, queueIndex - 1);
}
