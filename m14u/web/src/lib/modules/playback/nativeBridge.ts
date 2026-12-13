import type { AudioStream, StreamData, TrackItem } from '@/types/music';
import { usesNativeYouTube } from '@/lib/modules/resolveTrack';
import { getCachedNativeCapabilities, getNativeCapabilities } from '@/lib/utils/platform';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import NativePlayback, { type NativePlaybackState } from '@/plugins/NativePlayback';
import {
    createLookaheadManager,
    type StreamResolverFn,
} from '@/lib/modules/resolver/lookahead';
import type { RowFailoverTracker } from './failover';
import { NATIVE_REPEAT, buildNativeQueue, buildNativeTrackSource } from './nativeQueue';
import type { QueueItem, RepeatMode } from './queue';

export interface PlayerBridgeStateSnapshot {
    queue: QueueItem[];
    queueIndex: number;
    currentSong: TrackItem | null;
    repeatMode: RepeatMode;
    volume: number;
    isMuted: boolean;
    sleepTimer: { preset: number | 'end_of_song' | null };
    addToHistory: (song: TrackItem, listenedDuration: number) => void;
}

export type NativeRowFailoverHandler = (
    queueId: string,
    queueIndex: number,
    song: TrackItem,
    expectedGeneration: number,
    errorMessage: string,
) => void;

export interface NativePlaybackBridgeDeps {
    androidPlayback: boolean;
    getPlayerState: () => PlayerBridgeStateSnapshot;
    setPlayerState: (partial: Record<string, unknown>) => void;
    subscribePlayerStore: (
        listener: (state: PlayerBridgeStateSnapshot, previous: PlayerBridgeStateSnapshot) => void,
    ) => () => void;
    failover: RowFailoverTracker;
    resolveStream: StreamResolverFn;
    selectStream: (
        streams: AudioStream[],
        quality: string,
    ) => AudioStream | undefined | Promise<AudioStream | undefined>;
    getQuality: () => string;
    idleSleepTimer: {
        isActive: boolean;
        remainingSeconds: number;
        totalSeconds: number;
        preset: null;
    };
}

export interface NativePlaybackBridge {
    bindPlaybackHandlers: (handlers: {
        getWantsPlayback: () => boolean;
        getFade: () => number;
        onRowFailover: NativeRowFailoverHandler;
    }) => void;
    getGeneration: () => number;
    nextGeneration: () => number;
    isLoading: () => boolean;
    isLoaded: () => boolean;
    setLoading: (loading: boolean) => void;
    isListeningPlaying: () => boolean;
    prepareForPlay: (standalone: boolean) => void;
    prepareForFailover: () => void;
    prepareForQueueReplace: () => void;
    clear: () => void;
    scheduleLookahead: () => void;
    control: (action: string, value?: number) => Promise<void>;
    syncTransport: (targetPlaying: boolean) => Promise<void>;
    loadStream: (params: {
        attempt: AbortController;
        generation: number;
        streamUrl?: string;
        mimeType?: string;
        data?: StreamData;
        requiresFallback?: boolean;
    }) => Promise<boolean>;
    initialize: () => void;
}

export function createNativePlaybackBridge(
    deps: NativePlaybackBridgeDeps,
): NativePlaybackBridge {
    const {
        androidPlayback,
        getPlayerState,
        setPlayerState,
        subscribePlayerStore,
        failover,
        resolveStream,
        selectStream,
        getQuality,
        idleSleepTimer,
    } = deps;

    let queueGeneration = 0;
    let fallbackDisableRevision = 0;
    let nativeLoading = false;
    let nativeLoaded = false;
    let nativeInitialized = false;
    let nativeCleared = false;
    let pendingTransportTarget: boolean | null = null;
    let transportSyncSeq = 0;
    let nativeListening = { id: '', time: 0, total: 0, playing: false };
    let nativeMutationChain: Promise<void> = Promise.resolve();

    let getWantsPlayback: () => boolean = () => false;
    let getFade: () => number = () => 1;
    let onNativeRowFailover: NativeRowFailoverHandler | null = null;

    function enqueueNativeMutation<T>(task: () => Promise<T>): Promise<T> {
        const run = nativeMutationChain.then(task, task);
        nativeMutationChain = run.then(() => undefined, () => undefined);
        return run;
    }

    const lookahead = createLookaheadManager({
        getState: () => {
            const s = getPlayerState();
            return {
                queue: s.queue,
                queueIndex: s.queueIndex,
                repeatMode: s.repeatMode,
                generation: queueGeneration,
                isActive: androidPlayback && nativeLoaded && !nativeLoading,
            };
        },
        resolveStream,
        shouldResolve: (id) => !usesNativeYouTube(id, getCachedNativeCapabilities()),
        selectStream,
        getQuality,
        resolveRowTrackId: (row) => failover.resolveEffectiveTrackId(row),
        pushResolvedSources: (generation, entries) =>
            enqueueNativeMutation(async () => {
                if (generation !== queueGeneration || !nativeLoaded || nativeLoading) {
                    return null;
                }
                return NativePlayback.setResolvedSources({ generation, entries });
            }),
    });

    function scheduleLookahead(): void {
        if (!androidPlayback || !nativeLoaded || nativeLoading) return;
        const gen = queueGeneration;
        const caps = getCachedNativeCapabilities();
        if (caps) {
            if (caps.sourceRefresh) void lookahead.prime();
            return;
        }
        void getNativeCapabilities().then((resolved) => {
            if (resolved.sourceRefresh && gen === queueGeneration && nativeLoaded && !nativeLoading) {
                void lookahead.prime();
            }
        });
    }

    function reportNativeError(error: unknown): void {
        setPlayerState({
            error: error instanceof Error ? error.message : 'Android playback unavailable',
            isPlaying: false,
            isBuffering: false,
            status: '',
        });
    }

    async function control(action: string, value?: number): Promise<void> {
        try {
            await enqueueNativeMutation(() => NativePlayback.control({ action, value }));
        } catch (error) {
            reportNativeError(error);
        }
    }

    async function syncTransport(targetPlaying: boolean): Promise<void> {
        const seq = ++transportSyncSeq;
        pendingTransportTarget = targetPlaying;
        try {
            await enqueueNativeMutation(() =>
                NativePlayback.control({ action: targetPlaying ? 'play' : 'pause' }),
            );
        } catch (error) {
            reportNativeError(error);
        } finally {
            if (seq === transportSyncSeq) {
                pendingTransportTarget = null;
            }
        }
    }

    function applyNativeState(snapshot: NativePlaybackState, deferLookahead = false): boolean {
        if (nativeLoading || !snapshot.queueId) return false;
        const snapGen =
            typeof snapshot.generation === 'number' && Number.isFinite(snapshot.generation)
                ? snapshot.generation
                : 0;
        const state = getPlayerState();
        const queueIndex = state.queue.findIndex((row) => row.queueId === snapshot.queueId);
        if (queueIndex < 0) return false;

        if (snapGen > 0) {
            if (queueGeneration === 0 && !nativeCleared) {
                queueGeneration = snapGen;
            } else if (snapGen !== queueGeneration) {
                return false;
            }
        }

        const previousQueueId = state.queue[state.queueIndex]?.queueId;
        const shouldPrimeLookahead = !nativeLoaded || previousQueueId !== snapshot.queueId;
        if (snapshot.error) {
            failover.markFailed(snapshot.queueId, state.queue[queueIndex].song);
        } else if (snapshot.position > 0) {
            failover.markStarted(snapshot.queueId, state.queue[queueIndex].song);
        }

        if (
            androidPlayback &&
            onNativeRowFailover &&
            failover.canTriggerNativeRowFailover(snapshot, state.queue[queueIndex].song.id)
        ) {
            const fallbackStore = useSaavnFallbackStore.getState();
            failover.markAttempted(snapshot.queueId);
            if (fallbackStore.enabled) {
                onNativeRowFailover(
                    snapshot.queueId,
                    queueIndex,
                    state.queue[queueIndex].song,
                    queueGeneration,
                    snapshot.error,
                );
                return false;
            }
            fallbackStore.recordYouTubeFailure({
                trackId: state.queue[queueIndex].song.id,
                error: snapshot.error,
            });
        }

        nativeLoaded = true;
        const currentSong = state.queue[queueIndex].song;
        if (nativeListening.id !== snapshot.queueId) {
            nativeListening = { id: snapshot.queueId, time: snapshot.position, total: 0, playing: false };
        }
        const elapsed = snapshot.position - nativeListening.time;
        if (nativeListening.playing && elapsed > 0 && elapsed < 2.5 && nativeListening.total < 5) {
            nativeListening.total += elapsed;
            if (nativeListening.total >= 5) {
                state.addToHistory(currentSong, Math.floor(nativeListening.total));
            }
        }
        nativeListening.time = snapshot.position;
        nativeListening.playing = snapshot.playing;
        const effectivePlaying =
            pendingTransportTarget !== null ? pendingTransportTarget : snapshot.playing;
        const effectiveBuffering = pendingTransportTarget === false ? false : snapshot.buffering;
        setPlayerState({
            queueIndex,
            currentSong,
            currentTime: Math.floor(snapshot.position),
            duration: Math.floor(snapshot.duration),
            isPlaying: effectivePlaying,
            isBuffering: effectiveBuffering,
            error: snapshot.error || null,
            status: effectiveBuffering ? 'Buffering...' : '',
            ...(snapshot.sleepEnded && state.sleepTimer.preset === 'end_of_song'
                ? { sleepTimer: idleSleepTimer }
                : {}),
        });
        if (shouldPrimeLookahead && !snapshot.error && !deferLookahead) {
            scheduleLookahead();
        }
        return true;
    }

    async function loadStream({
        attempt,
        generation,
        streamUrl,
        mimeType,
        data,
        requiresFallback = false,
    }: {
        attempt: AbortController;
        generation: number;
        streamUrl?: string;
        mimeType?: string;
        data?: StreamData;
        requiresFallback?: boolean;
    }): Promise<boolean> {
        const capabilities = await getNativeCapabilities();
        if (attempt.signal.aborted || generation !== queueGeneration) return false;

        const source = buildNativeTrackSource(streamUrl, mimeType);
        const wantsPlaySnapshot = getWantsPlayback();
        let sentPlay = wantsPlaySnapshot;
        let sentQueue: QueueItem[] = getPlayerState().queue;
        let sentDisableRevision = fallbackDisableRevision;

        const snapshot = await enqueueNativeMutation(async () => {
            if (attempt.signal.aborted || generation !== queueGeneration) return null;
            const current = getPlayerState();
            sentQueue = current.queue;
            sentPlay = getWantsPlayback();
            const activeRow = current.queue[current.queueIndex];
            if (requiresFallback && (!activeRow || !failover.getActiveMatch(activeRow.queueId))) {
                throw new Error('JioSaavn fallback is no longer active');
            }
            const nativeItems = buildNativeQueue(current.queue, capabilities, {
                active: activeRow && streamUrl
                    ? {
                        queueId: activeRow.queueId,
                        legacyUrl: streamUrl,
                        source,
                    }
                    : undefined,
                resolveTrackId: (row) => failover.resolveEffectiveTrackId(row),
            });
            sentDisableRevision = fallbackDisableRevision;
            return NativePlayback.loadQueue({
                queue: nativeItems,
                index: current.queueIndex,
                repeat: NATIVE_REPEAT[current.repeatMode],
                volume: current.isMuted ? 0 : current.volume * getFade(),
                play: sentPlay,
                ...(capabilities.abiVersion >= 2 ? { generation } : {}),
            });
        });
        if (!snapshot || attempt.signal.aborted || generation !== queueGeneration) return false;

        nativeLoading = false;
        nativeListening.id = '';
        const latest = getPlayerState();
        const activeRow = latest.queue[latest.queueIndex];
        if (capabilities.sourceRefresh && activeRow && source?.expiresAtMs) {
            const effectiveTrackId = failover.resolveEffectiveTrackId(activeRow);
            lookahead.markFresh(generation, activeRow.queueId, effectiveTrackId, source.expiresAtMs);
        }
        const latestWantsPlayback = getWantsPlayback();
        const transportMismatch = sentPlay !== latestWantsPlayback;
        if (transportMismatch) {
            pendingTransportTarget = latestWantsPlayback;
        }
        const needsQueueSync =
            getPlayerState().queue !== sentQueue || sentDisableRevision !== fallbackDisableRevision;
        applyNativeState(snapshot, needsQueueSync);
        if (generation === queueGeneration) setPlayerState({ streamData: data ?? null });
        if (transportMismatch) void syncTransport(latestWantsPlayback);
        if (needsQueueSync) {
            void enqueueNativeMutation(async () => {
                if (
                    attempt.signal.aborted ||
                    generation !== queueGeneration ||
                    !nativeLoaded ||
                    nativeLoading
                ) {
                    return;
                }
                await NativePlayback.updateQueue({
                    queue: buildNativeQueue(getPlayerState().queue, capabilities, {
                        resolveTrackId: (row) => failover.resolveEffectiveTrackId(row),
                    }),
                    ...(capabilities.abiVersion >= 2 ? { generation } : {}),
                });
                if (generation === queueGeneration) scheduleLookahead();
            }).catch(reportNativeError);
        } else if (capabilities.sourceRefresh && nativeLoaded && !nativeLoading) {
            scheduleLookahead();
        }
        return true;
    }

    function initialize(): void {
        if (!androidPlayback || nativeInitialized) return;
        nativeInitialized = true;

        const syncQueue = () => {
            if (!nativeLoaded || nativeLoading || !getPlayerState().queue.length) return;
            const gen = queueGeneration;
            void enqueueNativeMutation(async () => {
                const capabilities = await getNativeCapabilities();
                if (gen !== queueGeneration || !nativeLoaded || nativeLoading) return;
                const { queue } = getPlayerState();
                if (!queue.length) return;
                await NativePlayback.updateQueue({
                    queue: buildNativeQueue(queue, capabilities, {
                        resolveTrackId: (row) => failover.resolveEffectiveTrackId(row),
                    }),
                    ...(capabilities.abiVersion >= 2 ? { generation: gen } : {}),
                });
                if (gen === queueGeneration) scheduleLookahead();
            }).catch(reportNativeError);
        };

        useSaavnFallbackStore.subscribe((state, previous) => {
            if (!previous.enabled || state.enabled) return;
            fallbackDisableRevision += 1;
            failover.clearForDisable();
            lookahead.reset();
            syncQueue();
        });

        void getNativeCapabilities();
        void NativePlayback.addListener('state', applyNativeState)
            .then(() => NativePlayback.getState())
            .then((snapshot) => {
                if (applyNativeState(snapshot)) {
                    scheduleLookahead();
                }
            })
            .catch(reportNativeError);

        if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
            document.addEventListener('visibilitychange', () => {
                if (document.hidden) return;
                void (async () => {
                    try {
                        await getNativeCapabilities();
                        const snapshot = await NativePlayback.getState();
                        if (applyNativeState(snapshot)) {
                            scheduleLookahead();
                        }
                    } catch (error) {
                        reportNativeError(error);
                    }
                })();
            });
        }

        subscribePlayerStore((state, previous) => {
            if (
                nativeLoaded &&
                !nativeLoading &&
                state.queue !== previous.queue &&
                state.currentSong === previous.currentSong &&
                state.queue[state.queueIndex]?.queueId === previous.queue[previous.queueIndex]?.queueId
            ) {
                syncQueue();
            }
        });
    }

    return {
        bindPlaybackHandlers: (handlers) => {
            getWantsPlayback = handlers.getWantsPlayback;
            getFade = handlers.getFade;
            onNativeRowFailover = handlers.onRowFailover;
        },
        getGeneration: () => queueGeneration,
        nextGeneration: () => ++queueGeneration,
        isLoading: () => nativeLoading,
        isLoaded: () => nativeLoaded,
        setLoading: (loading) => {
            nativeLoading = loading;
        },
        isListeningPlaying: () => nativeListening.playing,
        prepareForPlay: (standalone) => {
            lookahead.reset();
            transportSyncSeq += 1;
            pendingTransportTarget = null;
            nativeCleared = false;
            nativeLoading = true;
            if (standalone) failover.clearAll();
            if (nativeLoaded) void control('pause');
            nativeLoaded = false;
            if (useSaavnFallbackStore.getState().mode === 'jiosaavn-fallback') {
                void useSaavnFallbackStore.getState().maybeProbeRecovery();
            }
        },
        prepareForFailover: () => {
            lookahead.reset();
            transportSyncSeq += 1;
            pendingTransportTarget = null;
            nativeLoading = true;
            nativeLoaded = false;
        },
        prepareForQueueReplace: () => {
            lookahead.reset();
            failover.clearAll();
            transportSyncSeq += 1;
            pendingTransportTarget = null;
            queueGeneration += 1;
            nativeCleared = false;
            nativeLoading = true;
        },
        clear: () => {
            lookahead.reset();
            failover.clearAll();
            transportSyncSeq += 1;
            pendingTransportTarget = null;
            queueGeneration += 1;
            nativeCleared = true;
            nativeLoading = false;
            nativeLoaded = false;
            void control('clear');
        },
        scheduleLookahead,
        control,
        syncTransport,
        loadStream,
        initialize,
    };
}
