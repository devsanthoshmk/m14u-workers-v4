import type { AudioQuality } from '@/lib/modules/playback/audioQuality';
import { create } from 'zustand';
import { persist, createJSONStorage, type StateStorage } from 'zustand/middleware';
import type { TrackItem, AudioStream, StreamData } from '@/types/music';
import { resolveTrack } from '@/lib/modules/resolveTrack';
import { preferredStream } from '@/lib/utils/helpers';
import { config } from '@/lib/utils/config';
import { STORAGE_KEYS, LIMITS } from '@/utils/constants';
import getStreamData, { prefetchNextSong } from '@/lib/modules/getStreamData';
import type {
    ConnectedPlaybackTransport, NativePlaybackBridge, NativePlaybackBridgeDeps, PlaybackTransport,
} from '@/lib/modules/playback/transport';
import { isJioSaavnTrack, jioSaavnFallbackOrigin } from '@/services/jiosaavn/jiosaavn';
import { type ResolvedTrackFallback } from '@/services/jiosaavn/saavnFallback';
import {
    appendQueueItem,
    buildQueueSelection,
    createQueueItem,
    insertNextQueueItem,
    removeQueueItem,
    reorderQueueItems,
    resolveNextQueueIndex,
    resolvePreviousQueueIndex,
    toggleQueueShuffle,
    type QueueItem,
    type RepeatMode,
} from '@/lib/modules/playback/queue';
import {
    buildFallbackStreamData,
    createRowFailoverTracker,
    resolveAndRecordYouTubeFallback,
} from '@/lib/modules/playback/failover';

type SleepPreset = number | 'end_of_song';
const idleTimer = { isActive: false, remainingSeconds: 0, totalSeconds: 0, preset: null };

interface ShareablePlayerState {
    currentSong: TrackItem | null;
    queue: QueueItem[];
    queueIndex: number;
    currentTime: number;
    isPlaying: boolean;
    repeatMode: RepeatMode;
    isShuffled: boolean;
    timestamp: number;
}

interface FavoriteItem {
    song: TrackItem;
    addedAt: number;
}

interface ListeningHistoryItem {
    song: TrackItem;
    playedAt: number;
    listenedDuration: number;
}

interface PlayerStore {
    // Playback state
    currentSong: TrackItem | null;
    isPlaying: boolean;
    isBuffering: boolean;
    bufferingSince: number | null;
    currentTime: number;
    duration: number;
    volume: number;
    isMuted: boolean;
    error: string | null;
    status: string;

    // Stream data
    streamData: StreamData | null;

    // Queue state
    queue: QueueItem[];
    queueIndex: number;
    repeatMode: RepeatMode;
    isShuffled: boolean;
    originalQueue: QueueItem[];

    // Favorites & History
    favorites: FavoriteItem[];
    listeningHistory: ListeningHistoryItem [];

    // Player actions
    playSong: (song: TrackItem, reload?: { position: number; playing: boolean }) => Promise<void>;
    togglePlay: () => Promise<void>;
    resume: () => Promise<void>;
    pause: () => void;
    applyAudioQuality: (quality: AudioQuality) => Promise<void>;
    playbackTrackId: string | null;
    activeAudioQuality: AudioQuality | null;
    audioQualityAutoFallback: boolean;
    activeAudioFormat: AudioStream | null;
    retryPlayback: () => Promise<void>;
    sleepTimer: Omit<typeof idleTimer, 'preset'> & { preset: SleepPreset | null };
    startSleepTimer: (preset: SleepPreset) => void;
    cancelSleepTimer: () => void;
    next: () => Promise<void>;
    previous: () => Promise<void>;
    seek: (time: number) => void;
    setVolume: (volume: number) => void;
    toggleMute: () => void;
    setRepeatMode: (mode: RepeatMode) => void;
    toggleShuffle: () => void;

    // Queue actions
    addToQueue: (song: TrackItem) => void;
    addNext: (song: TrackItem) => void;
    removeFromQueue: (queueId: string) => void;
    reorderQueue: (fromIndex: number, toIndex: number) => void;
    clearQueue: () => void;
    playFromQueue: (index: number) => Promise<void>;
    setQueue: (songs: TrackItem[], startIndex?: number, shuffled?: boolean) => Promise<void>;

    // Favorites actions
    toggleFavorite: (song: TrackItem) => void;
    isFavorite: (videoId: string) => boolean;

    // History
    addToHistory: (song: TrackItem, listenedDuration: number) => void;
    removeFromHistory: (songId: string) => void;

    // Internal state setters
    _setIsPlaying: (playing: boolean) => void;
    _setCurrentTime: (time: number) => void;
    _setDuration: (duration: number) => void;
    _setBuffering: (buffering: boolean) => void;
    _setError: (error: string | null) => void;
    _onTrackEnded: () => void;

    // Listen-along (disabled)
    exportState: () => ShareablePlayerState;
    importState: (state: ShareablePlayerState) => Promise<void>;
}

const failover = createRowFailoverTracker();
let transport: ConnectedPlaybackTransport;
let bindTransport: (selected: PlaybackTransport) => void;

export const usePlayerStore = create<PlayerStore>()(
    persist(
        (rawSet, get) => {
            const set = (
                partial:
                    | PlayerStore
                    | Partial<PlayerStore>
                    | ((state: PlayerStore) => PlayerStore | Partial<PlayerStore>),
            ) => {
                rawSet((state) => {
                    const next = typeof partial === 'function' ? partial(state) : partial;
                    if (!('isBuffering' in next) || 'bufferingSince' in next) return next;
                    return {
                        ...next,
                        bufferingSince: next.isBuffering ? (state.bufferingSince ?? Date.now()) : null,
                    };
                });
            };
            let playbackAttempt: AbortController | undefined;
            let activeAudioAttempt: AbortController | undefined;
            let resumeSeq = 0;
            let failedAudioUrl: string | null = null;
            let retryAfterAudioUrl: string | null = null;
            let timer: ReturnType<typeof setInterval> | undefined;
            let recorded = false;
            let priorListened = 0;
            let qualityPreference: AudioQuality = 'auto';
            let qualityReloadPosition: number | undefined;
            let wantsPlayback = false;
            let fade = 1;

            const bridgeDeps: NativePlaybackBridgeDeps = {
                getPlayerState: () => get(),
                setPlayerState: (partial) => set(partial as Partial<PlayerStore>),
                subscribePlayerStore: (listener) => usePlayerStore.subscribe(listener),
                failover,
                resolveStream: getStreamData,
                selectStream: preferredStream,
                getQuality: () => config.quality,
                getAudioQuality: () => qualityPreference,
                idleSleepTimer: idleTimer,
            };

            const activateFailoverStream = async (nativeBridge: NativePlaybackBridge, {
                attempt,
                queueId,
                match,
                onGeneration,
            }: {
                attempt: AbortController;
                queueId: string;
                match: ResolvedTrackFallback;
                onGeneration: (generation: number) => void;
            }): Promise<void> => {
                const nextGeneration = nativeBridge.nextGeneration();
                onGeneration(nextGeneration);
                failover.setActiveMatch(queueId, match);
                await nativeBridge.loadStream({
                    attempt,
                    generation: nextGeneration,
                    streamUrl: match.streamUrl,
                    mimeType: match.mimeType,
                    data: buildFallbackStreamData(match),
                    requiresFallback: true,
                });
            };

            const bindBridge = (nativeBridge: NativePlaybackBridge) => nativeBridge.bindPlaybackHandlers({
                getWantsPlayback: () => wantsPlayback,
                getFade: () => fade,
                onRowFailover: (queueId, queueIndex, song, expectedGeneration, errorMessage) => {
                    if (expectedGeneration !== nativeBridge.getGeneration()) return;
                    playbackAttempt?.abort();
                    const attempt = new AbortController();
                    playbackAttempt = attempt;
                    nativeBridge.prepareForFailover();
                    const playAfterFailover = wantsPlayback || nativeBridge.isListeningPlaying();
                    wantsPlayback = playAfterFailover;

                    set({
                        queueIndex,
                        currentSong: song,
                        isBuffering: true,
                        isPlaying: false,
                        error: null,
                        currentTime: 0,
                        duration: 0,
                        streamData: null,
                        status: 'Trying JioSaavn fallback...',
                    });

                    void (async () => {
                        let activeGeneration = expectedGeneration;
                        try {
                            const result = await resolveAndRecordYouTubeFallback({
                                song,
                                quality: qualityPreference === 'auto' ? undefined : qualityPreference,
                                error: errorMessage,
                                signal: attempt.signal,
                                isStale: () => activeGeneration !== nativeBridge.getGeneration(),
                            });
                            if (result.stale) return;

                            if (!result.match) {
                                nativeBridge.setLoading(false);
                                wantsPlayback = false;
                                set({ error: errorMessage, isBuffering: false, isPlaying: false, status: '' });
                                return;
                            }

                            const targetIndex = get().queue.findIndex(row => row.queueId === queueId);
                            if (targetIndex < 0) return;
                            if (get().queueIndex !== targetIndex) {
                                set({ queueIndex: targetIndex });
                            }

                            await activateFailoverStream(nativeBridge, {
                                attempt,
                                queueId,
                                match: result.match,
                                onGeneration: (nextGen) => {
                                    activeGeneration = nextGen;
                                },
                            });
                        } catch (err) {
                            if (attempt.signal.aborted || activeGeneration !== nativeBridge.getGeneration()) return;
                            nativeBridge.setLoading(false);
                            wantsPlayback = false;
                            set({
                                error: err instanceof Error ? err.message : errorMessage,
                                isBuffering: false,
                                isPlaying: false,
                                status: '',
                            });
                        }
                    })();
                },
            });

            const updateVolume = () => {
                const { volume, isMuted } = get();
                if (transport.browser) transport.browser.setVolume(volume * fade);
                else if (transport.bridge.isLoaded()) {
                    void transport.bridge.control('volume', isMuted ? 0 : volume * fade);
                }
            };

            const recordListening = (listened: number) => {
                const { currentSong } = get();
                listened += priorListened;
                if (!recorded && currentSong && listened >= 5) {
                    recorded = true;
                    get().addToHistory(currentSong, Math.floor(listened));
                }
            };

            bindTransport = (selected) => {
                if (!selected.browser) {
                    const bridge = selected.connect(bridgeDeps);
                    transport = { bridge, getCapabilities: selected.getCapabilities, dedupeSelection: selected.dedupeSelection };
                    bindBridge(bridge);
                    bridge.initialize();
                    return;
                }

                transport = selected;
                const { browser } = selected;
                const { volume, isMuted } = get();
                browser.setVolume(volume);
                browser.setMuted(isMuted);
                browser.bind({
                    onTime: (time, listened) => {
                        recordListening(listened);
                        if (time !== undefined) set({ currentTime: time });
                    },
                    onDuration: (duration) => {
                        set(activeAudioAttempt && !activeAudioAttempt.signal.aborted
                            ? { duration }
                            : { duration, isBuffering: false });
                    },
                    onPlay: () => {
                        set(activeAudioAttempt && !activeAudioAttempt.signal.aborted
                            ? { isPlaying: true }
                            : { isPlaying: true, isBuffering: false });
                    },
                    onPause: (listened) => {
                        recordListening(listened);
                        set({ isPlaying: false });
                    },
                    onEnded: () => {
                        if (get().currentSong) get()._onTrackEnded();
                    },
                    onWaiting: () => {
                        if (wantsPlayback) set({ isBuffering: true, status: 'Buffering...' });
                    },
                    onReady: () => {
                        if (activeAudioAttempt && !activeAudioAttempt.signal.aborted) return;
                        set({ isBuffering: false, status: '' });
                    },
                    onError: (error, url) => {
                        if (activeAudioAttempt && !activeAudioAttempt.signal.aborted) return;
                        const urls = get().streamData?.adaptiveFormats?.map(f => f.url).filter(Boolean) ?? [];
                        if (urls.slice(0, -1).includes(url)) failedAudioUrl = url;
                        set({ error, isBuffering: false, isPlaying: false, status: '' });
                    },
                });
            };

            return {
                // Initial state
                currentSong: null,
                isPlaying: false,
                isBuffering: false,
                bufferingSince: null,
                currentTime: 0,
                duration: 0,
                volume: 0.7,
                isMuted: false,
                error: null,
                status: '',
                sleepTimer: idleTimer,
                cancelSleepTimer: () => {
                    clearInterval(timer);
                    fade = 1;
                    updateVolume();
                    if (!transport.browser) void transport.bridge.control('sleep', 0);
                    set({ sleepTimer: idleTimer });
                },
                startSleepTimer: (preset) => {
                    get().cancelSleepTimer();
                    if (preset === 'end_of_song') {
                        if (get().currentSong) {
                            set({ sleepTimer: { ...idleTimer, isActive: true, preset } });
                            if (!transport.browser) void transport.bridge.control('sleep', -1);
                        }
                        return;
                    }
                    const totalSeconds = preset * 60;
                    const expires = Date.now() + totalSeconds * 1000;
                    if (!transport.browser) void transport.bridge.control('sleep', totalSeconds);
                    set({ sleepTimer: { isActive: true, preset, totalSeconds, remainingSeconds: totalSeconds } });
                    timer = setInterval(() => {
                        const remainingSeconds = Math.max(0, Math.ceil((expires - Date.now()) / 1000));
                        if (!remainingSeconds) {
                            get().pause();
                            get().cancelSleepTimer();
                            return;
                        }
                        fade = Math.min(1, remainingSeconds / Math.min(30, totalSeconds));
                        updateVolume();
                        set({ sleepTimer: { isActive: true, preset, totalSeconds, remainingSeconds } });
                    }, 1000);
                },
                streamData: null,
                queue: [],
                queueIndex: -1,
                repeatMode: 'off',
                isShuffled: false,
                originalQueue: [],
                favorites: [],
                listeningHistory: [],

                playbackTrackId: null,
                activeAudioQuality: null,
                audioQualityAutoFallback: false,
                activeAudioFormat: null,

                // === Playback Actions ===

                applyAudioQuality: async (quality) => {
                    if (qualityPreference === quality) return;
                    qualityPreference = quality;
                    const state = get();
                    const activeRow = state.queue[state.queueIndex];
                    const trackId = activeRow && failover.resolveEffectiveTrackId(activeRow);
                    if (!state.currentSong || !isJioSaavnTrack(trackId)) {
                        transport.bridge?.refreshLookahead();
                        return;
                    }
                    await state.playSong(state.currentSong, {
                        position: qualityReloadPosition ?? state.currentTime,
                        playing: state.isPlaying || (state.isBuffering && wantsPlayback),
                    });
                },

                playSong: async (song, reload) => {
                    const state = get();
                    const listened = transport.browser?.listened() ?? 0;
                    recordListening(listened);
                    priorListened = reload ? priorListened + listened : 0;
                    if (!reload) recorded = false;
                    wantsPlayback = reload?.playing ?? true;
                    qualityReloadPosition = reload?.position;
                    resumeSeq++;
                    const retryAfterUrl = retryAfterAudioUrl;
                    retryAfterAudioUrl = null;
                    failedAudioUrl = null;
                    playbackAttempt?.abort();
                    const attempt = new AbortController();
                    playbackAttempt = attempt;
                    const { browser, bridge: nativeBridge } = transport;
                    const generation = nativeBridge?.nextGeneration() ?? 0;
                    // Standalone selections replace the queue; retries keep their row.
                    const standalone = state.queue[state.queueIndex]?.song.id !== song.id;
                    const queue = standalone ? [createQueueItem(song)] : state.queue;
                    const activeQueueId = !standalone ? queue[state.queueIndex]?.queueId : undefined;
                    const mappedFailover = activeQueueId && nativeBridge
                        ? failover.getActiveMatch(activeQueueId)
                        : undefined;
                    const effectiveTrackId = mappedFailover?.matchedTrack.id ?? song.id;
                    const saavn = isJioSaavnTrack(effectiveTrackId);
                    const quality = saavn && qualityPreference !== 'auto' ? qualityPreference : undefined;
                    if (nativeBridge) {
                        nativeBridge.prepareForPlay(standalone);
                    }
                    browser?.clear();

                    set({
                        ...(standalone ? { queue, originalQueue: queue, queueIndex: 0, isShuffled: false } : {}),
                        currentSong: song,
                        playbackTrackId: effectiveTrackId,
                        activeAudioQuality: null,
                        audioQualityAutoFallback: false,
                        activeAudioFormat: null,
                        isBuffering: true,
                        bufferingSince: Date.now(),
                        isPlaying: false,
                        error: null,
                        currentTime: reload?.position ?? 0,
                        duration: reload ? state.duration : 0,
                        streamData: null,
                        status: 'Loading stream...'
                    });

                    try {
                        const capabilities = transport.getCapabilities ? await transport.getCapabilities() : undefined;
                        const resolution = await resolveTrack(effectiveTrackId, { signal: attempt.signal, capabilities, quality });
                        if (resolution.kind === 'native') {
                            await nativeBridge?.loadStream({ attempt, generation });
                            return;
                        }
                        const { data } = resolution;
                        
                        if (!data.adaptiveFormats?.length) {
                            throw new Error('No audio streams available');
                        }

                        // Filter to audio streams and select best one
                        const audioStreams = data.adaptiveFormats.filter(
                            (s: AudioStream) => s?.type?.startsWith('audio/') && s.url
                        );
                        
                        if (!audioStreams.length) {
                            throw new Error('No audio streams found');
                        }

                        const candidateStreams = browser
                            ? browser.selectPlayableStreams(audioStreams)
                            : audioStreams;

                        const stream = await preferredStream(candidateStreams, config.quality);
                        
                        if (!stream) {
                            throw new Error('Could not select audio stream');
                        }

                        const streamUrl = stream.url;
                        
                        // Check if song changed while we were fetching
                        if (attempt.signal.aborted) return;

                        if (nativeBridge) {
                            await nativeBridge.loadStream({
                                attempt,
                                generation,
                                streamUrl,
                                mimeType: stream.type,
                                data,
                                requiresFallback: Boolean(mappedFailover),
                                reloadPosition: reload?.position,
                            });
                            return;
                        }

                        if (!browser) return;
                        const baseCandidates = saavn
                            ? [streamUrl, ...candidateStreams.map(s => s.url).filter(url => url !== streamUrl)]
                            : [streamUrl];
                        const retryIndex = retryAfterUrl ? baseCandidates.indexOf(retryAfterUrl) + 1 : 0;
                        const candidateUrls = retryIndex
                            ? [...baseCandidates.slice(retryIndex), ...baseCandidates.slice(0, retryIndex)]
                            : [...baseCandidates];
                        if (quality) {
                            const auto = await getStreamData(effectiveTrackId, false, attempt.signal);
                            if ('adaptiveFormats' in auto) {
                                candidateUrls.push(...auto.adaptiveFormats.map(format => format.url));
                                data.adaptiveFormats = [...data.adaptiveFormats, ...auto.adaptiveFormats];
                            }
                        }

                        let loadedUrl = streamUrl;
                        activeAudioAttempt = attempt;
                        try {
                            let lastPlayError: unknown;
                            let started = false;
                            for (let i = 0; i < candidateUrls.length; i++) {
                                if (attempt.signal.aborted) return;
                                if (!wantsPlayback && !reload) {
                                    if (!get().streamData) {
                                        browser?.clear();
                                    }
                                    set({ isBuffering: false, status: '' });
                                    return;
                                }
                                const candidateUrl = candidateUrls[i];
                                const isLast = i === candidateUrls.length - 1;
                                const isFallbackOrigin = Boolean(
                                    jioSaavnFallbackOrigin && candidateUrl.startsWith(`${jioSaavnFallbackOrigin}/api/audio/`),
                                );
                                const timeoutMs = isFallbackOrigin ? 65_000 : !isLast ? 10_000 : 45_000;
                                try {
                                    await browser.start(candidateUrl, get().volume * fade, get().isMuted, timeoutMs, attempt.signal,
                                        reload ? { position: reload.position, shouldPlay: () => wantsPlayback } : undefined);
                                    loadedUrl = candidateUrl;
                                    started = true;
                                    break;
                                } catch (playErr) {
                                    if (attempt.signal.aborted) return;
                                    if (!wantsPlayback && !reload) {
                                        if (!get().streamData) {
                                            browser?.clear();
                                        }
                                        set({ isBuffering: false, status: '' });
                                        return;
                                    }
                                    if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
                                        throw playErr;
                                    }
                                    lastPlayError = playErr;
                                    if (!isLast) {
                                        browser?.clear();
                                        set({
                                            status: isFallbackOrigin
                                                ? 'Backup server took a nap — retrying primary…'
                                                : 'Audio source unavailable. Trying another server…',
                                        });
                                    }
                                }
                            }
                            if (!started) throw lastPlayError;
                        } finally {
                            if (activeAudioAttempt === attempt) activeAudioAttempt = undefined;
                        }
                        if (attempt.signal.aborted) return;
                        if (!wantsPlayback && !reload) {
                            if (!get().streamData) {
                                browser?.clear();
                            }
                            set({ isBuffering: false, status: '' });
                            return;
                        }
                        
                        set({ 
                            streamData: data,
                            activeAudioQuality: saavn ? (baseCandidates.includes(loadedUrl) ? quality ?? 'auto' : 'auto') : null,
                            audioQualityAutoFallback: Boolean(quality && !baseCandidates.includes(loadedUrl)),
                            activeAudioFormat: data.adaptiveFormats.find(format => format.url === loadedUrl) ?? null,
                            isBuffering: false,
                            status: '' 
                        });

                        // Prefetch next song
                        prefetchNextSong();
                    } catch (err) {
                        if (attempt.signal.aborted) return;
                        if (nativeBridge) {
                            if (generation !== nativeBridge.getGeneration()) return;
                            const activeRow = get().queue[get().queueIndex];
                            const activeQueueId = activeRow?.queueId;
                            if (activeQueueId && failover.canAttemptStartFailover(activeQueueId, song.id)) {
                                failover.markAttempted(activeQueueId);
                                const result = await resolveAndRecordYouTubeFallback({
                                    song,
                                    quality: qualityPreference === 'auto' ? undefined : qualityPreference,
                                    error: err,
                                    signal: attempt.signal,
                                    isStale: () => generation !== nativeBridge.getGeneration(),
                                });
                                if (result.stale) return;
                                if (result.match) {
                                    const latestRow = get().queue[get().queueIndex];
                                    if (latestRow?.queueId === activeQueueId) {
                                        let fallbackGeneration = generation;
                                        try {
                                            await activateFailoverStream(nativeBridge, {
                                                attempt,
                                                queueId: activeQueueId,
                                                match: result.match,
                                                onGeneration: (nextGen) => {
                                                    fallbackGeneration = nextGen;
                                                },
                                            });
                                            return;
                                        } catch (fallbackErr) {
                                            if (
                                                attempt.signal.aborted ||
                                                fallbackGeneration !== nativeBridge.getGeneration()
                                            ) {
                                                return;
                                            }
                                            nativeBridge.setLoading(false);
                                            wantsPlayback = false;
                                            set({
                                                error: fallbackErr instanceof Error
                                                    ? fallbackErr.message
                                                    : 'Failed to load fallback stream',
                                                isBuffering: false,
                                                isPlaying: false,
                                                status: '',
                                            });
                                            return;
                                        }
                                    }
                                }
                            }
                            nativeBridge.setLoading(false);
                        }
                        if (!reload && !wantsPlayback && browser?.hasUsableSource()) return;
                        wantsPlayback = false;
                        browser?.clear();
                        set({
                            error: err instanceof Error ? err.message : 'Failed to load song',
                            isBuffering: false,
                            isPlaying: false,
                            status: ''
                        });
                    } finally {
                        if (playbackAttempt === attempt) qualityReloadPosition = undefined;
                    }
                },

                togglePlay: async () => {
                    const { browser, bridge: nativeBridge } = transport;
                    if (nativeBridge) {
                        if (get().isPlaying || (get().isBuffering && (!nativeBridge.isLoading() || wantsPlayback))) {
                            get().pause();
                        } else {
                            await get().resume();
                        }
                        return;
                    }
                    if (wantsPlayback && (get().isBuffering || browser?.isActive())) get().pause();
                    else await get().resume();
                },

                pause: () => {
                    const { browser, bridge: nativeBridge } = transport;
                    wantsPlayback = false;
                    resumeSeq++;
                    if (nativeBridge) {
                        if (nativeBridge.isLoaded()) void nativeBridge.syncTransport(false);
                        set({ isPlaying: false, isBuffering: false, bufferingSince: null, status: '' });
                        return;
                    }
                    browser?.pause();
                    set({ isPlaying: false, isBuffering: false, bufferingSince: null, status: '' });
                },

                resume: async () => {
                    const { browser, bridge: nativeBridge } = transport;
                    const { currentSong, error, isBuffering } = get();
                    if (!currentSong) return;
                    wantsPlayback = true;
                    if (nativeBridge) {
                        if (nativeBridge.isLoading()) {
                            set({ isBuffering: true, status: 'Loading stream...' });
                            return;
                        }
                        if (error || !nativeBridge.isLoaded()) return get().retryPlayback();
                        await nativeBridge.syncTransport(true);
                        return;
                    }
                    if (!browser || qualityReloadPosition !== undefined || (isBuffering && !browser.hasSource())) return;
                    if (
                        error ||
                        !browser.hasSource() ||
                        !get().streamData ||
                        (activeAudioAttempt && !activeAudioAttempt.signal.aborted)
                    ) {
                        return get().retryPlayback();
                    }
                    const attempt = playbackAttempt;
                    const seq = ++resumeSeq;
                    let resumeTimer: ReturnType<typeof setTimeout> | undefined;
                    let timedOut = false;
                    try {
                        await Promise.race([
                            browser.play(),
                            new Promise<never>((_, reject) => {
                                resumeTimer = setTimeout(
                                    () => {
                                        if (seq !== resumeSeq) {
                                            reject(new Error('Superseded resume'));
                                            return;
                                        }
                                        timedOut = true;
                                        browser?.pause();
                                        reject(new Error('This song is playing hard to extract — it took unusually long to load.'));
                                    },
                                    45_000,
                                );
                            }),
                        ]);
                    } catch (err) {
                        if (seq !== resumeSeq || attempt !== playbackAttempt || (!wantsPlayback && !timedOut)) return;
                        wantsPlayback = false;
                        browser?.pause();
                        set({ error: err instanceof Error ? err.message : 'Could not resume playback', isBuffering: false, status: '' });
                    } finally {
                        clearTimeout(resumeTimer);
                    }
                },

                retryPlayback: async () => {
                    const { currentSong, queue, queueIndex } = get();
                    if (!currentSong) return;
                    const activeQueueId = queue[queueIndex]?.queueId;
                    if (activeQueueId) {
                        failover.clearRowRetry(activeQueueId);
                    }
                    retryAfterAudioUrl = failedAudioUrl;
                    await get().playSong(currentSong);
                },

                next: async () => {
                    const { queue, queueIndex, repeatMode } = get();
                    if (queue.length === 0) return;

                    const nextIndex = resolveNextQueueIndex(queue.length, queueIndex, repeatMode);
                    if (nextIndex === null) {
                        get().pause();
                        return;
                    }

                    set({ queueIndex: nextIndex });
                    await get().playSong(queue[nextIndex].song);
                },

                previous: async () => {
                    const { queue, queueIndex, currentTime } = get();
                    if (queue.length === 0) return;

                    if (currentTime > 3) {
                        get().seek(0);
                        return;
                    }

                    const prevIndex = resolvePreviousQueueIndex(queueIndex);
                    set({ queueIndex: prevIndex });
                    await get().playSong(queue[prevIndex].song);
                },

                seek: (time: number) => {
                    const { browser, bridge: nativeBridge } = transport;
                    if (!Number.isFinite(time)) return;
                    time = Math.max(0, Math.min(time, get().duration || Infinity));
                    if (nativeBridge) {
                        if (nativeBridge.isLoaded()) void nativeBridge.control('seek', time);
                        return;
                    }
                    browser?.seek(time);
                    set({ currentTime: time });
                },

                setVolume: (volume: number) => {
                    const { browser, bridge: nativeBridge } = transport;
                    const clamped = Math.min(Math.max(0, volume), 1);
                    if (nativeBridge) {
                        set({ volume: clamped, isMuted: clamped === 0 });
                        updateVolume();
                        return;
                    }
                    browser?.setVolume(clamped * fade);
                    browser?.setMuted(clamped === 0);
                    set({ volume: clamped, isMuted: clamped === 0 });
                },

                toggleMute: () => {
                    const { browser, bridge: nativeBridge } = transport;
                    const { isMuted, volume } = get();
                    const newMuted = !isMuted;
                    if (nativeBridge) {
                        set({ isMuted: newMuted, volume: !newMuted && volume === 0 ? 0.5 : volume });
                        updateVolume();
                        return;
                    }
                    browser?.setMuted(newMuted);
                    set({ isMuted: newMuted });
                    if (!newMuted && volume === 0) {
                        browser?.setVolume(0.5 * fade);
                        set({ volume: 0.5 });
                    }
                },

                setRepeatMode: (mode: RepeatMode) => {
                    const { bridge: nativeBridge } = transport;
                    set({ repeatMode: mode });
                    if (nativeBridge && nativeBridge.isLoaded()) {
                        nativeBridge.setRepeatMode(mode);
                        nativeBridge.scheduleLookahead();
                    }
                },

                toggleShuffle: () => {
                    const updated = toggleQueueShuffle(get());
                    if (updated) set(updated);
                },

                // === Queue Actions ===

                addToQueue: (song: TrackItem) => {
                    set(state => appendQueueItem(state, song));
                },

                addNext: (song: TrackItem) => {
                    set(state => insertNextQueueItem(state, song));
                },

                removeFromQueue: (queueId: string) => {
                    const { queue, queueIndex } = get();
                    if (queue[queueIndex]?.queueId === queueId) {
                        if (queue.length === 1) get().clearQueue();
                        return; // Clear stops a sole track; otherwise keep the active row.
                    }
                    failover.clearRow(queueId);
                    set(state => removeQueueItem(state, queueId) ?? state);
                },

                reorderQueue: (fromIndex: number, toIndex: number) => {
                    set(state => reorderQueueItems(state, fromIndex, toIndex));
                },

                clearQueue: () => {
                    const { browser, bridge: nativeBridge } = transport;
                    recordListening(transport.browser?.listened() ?? 0);
                    playbackAttempt?.abort();
                    playbackAttempt = undefined;
                    activeAudioAttempt = undefined;
                    resumeSeq++;
                    failedAudioUrl = null;
                    retryAfterAudioUrl = null;
                    if (nativeBridge) {
                        nativeBridge.clear();
                    }
                    wantsPlayback = false;
                    browser?.clear();
                    get().cancelSleepTimer();
                    set({
                        queue: [],
                        queueIndex: -1,
                        originalQueue: [],
                        currentSong: null,
                        playbackTrackId: null,
                        activeAudioQuality: null,
                        audioQualityAutoFallback: false,
                        activeAudioFormat: null,
                        isPlaying: false,
                        isBuffering: false,
                        isShuffled: false,
                        error: null,
                        status: '',
                        streamData: null,
                        currentTime: 0,
                        duration: 0,
                    });
                },

                playFromQueue: async (index: number) => {
                    const { queue } = get();
                    if (index < 0 || index >= queue.length) return;
                    set({ queueIndex: index });
                    await get().playSong(queue[index].song);
                },

                setQueue: async (songs: TrackItem[], startIndex = 0, shuffled = false) => {
                    const { bridge: nativeBridge } = transport;
                    if (!songs.length) return get().clearQueue();
                    if (nativeBridge) {
                        playbackAttempt?.abort();
                        nativeBridge.prepareForQueueReplace();
                    }
                    const selection = buildQueueSelection(songs, startIndex, shuffled, transport.dedupeSelection);
                    set(selection);
                    await get().playSong(selection.queue[selection.queueIndex].song);
                },

                // === Favorites ===

                toggleFavorite: (song: TrackItem) => {
                    set(state => {
                        const exists = state.favorites.some(f => f.song.id === song.id);
                        if (exists) {
                            return {
                                favorites: state.favorites.filter(f => f.song.id !== song.id),
                            };
                        }
                        return {
                            favorites: [{ song, addedAt: Date.now() }, ...state.favorites].slice(0, LIMITS.FAVORITES),
                        };
                    });
                },

                isFavorite: (videoId: string) => {
                    return get().favorites.some(f => f.song.id === videoId);
                },

                // === History ===

                addToHistory: (song: TrackItem, listenedDuration: number) => {
                    set(state => {
                        const filtered = state.listeningHistory.filter(
                            h => h.song.id !== song.id
                        );
                        return {
                            listeningHistory: [
                                { song, playedAt: Date.now(), listenedDuration },
                                ...filtered,
                            ].slice(0, LIMITS.LISTENING_HISTORY),
                        };
                    });
                },

                removeFromHistory: (songId: string) => {
                    set(state => ({
                        listeningHistory: state.listeningHistory.filter(
                            h => h.song.id !== songId
                        ),
                    }));
                },

                // === Internal State Setters ===

                _setIsPlaying: (playing: boolean) => set({ isPlaying: playing }),
                _setCurrentTime: (time: number) => set({ currentTime: time }),
                _setDuration: (duration: number) => set({ duration }),
                _setBuffering: (buffering: boolean) => set({ isBuffering: buffering }),
                _setError: (error: string | null) => set({ error }),

                _onTrackEnded: () => {
                    const { browser, bridge: nativeBridge } = transport;
                    if (nativeBridge) return;
                    recordListening(transport.browser?.listened() ?? 0);
                    const { repeatMode, sleepTimer } = get();
                    if (sleepTimer.preset === 'end_of_song') {
                        get().pause();
                        get().cancelSleepTimer();
                        return;
                    }
                    if (repeatMode === 'one' && get().currentSong) {
                        browser?.seek(0);
                        void get().resume();
                    } else {
                        get().next();
                    }
                },

                // === Listen-Along (disabled) ===

                exportState: (): ShareablePlayerState => {
                    const s = get();
                    return {
                        currentSong: s.currentSong,
                        queue: s.queue,
                        queueIndex: s.queueIndex,
                        currentTime: s.currentTime,
                        isPlaying: s.isPlaying,
                        repeatMode: s.repeatMode,
                        isShuffled: s.isShuffled,
                        timestamp: Date.now(),
                    };
                },

                importState: async (imported: ShareablePlayerState) => {
                    set({
                        queue: imported.queue,
                        queueIndex: imported.queueIndex,
                        repeatMode: imported.repeatMode,
                        isShuffled: imported.isShuffled,
                    });

                    if (imported.currentSong) {
                        await get().playSong(imported.currentSong);
                        setTimeout(() => {
                            get().seek(imported.currentTime);
                        }, 500);
                    }
                },
            };
        },
        {
            name: STORAGE_KEYS.PLAYER_STATE,
            skipHydration: true,
            storage: createJSONStorage(() => ({ getItem: () => null, setItem: () => {}, removeItem: () => {} })),
            partialize: (state) => ({
                volume: state.volume,
                isMuted: state.isMuted,
                repeatMode: state.repeatMode,
                isShuffled: state.isShuffled,
                queue: state.queue,
                queueIndex: state.queueIndex,
                originalQueue: state.originalQueue,
                currentSong: state.currentSong,
                favorites: state.favorites,
                listeningHistory: state.listeningHistory,
            }),
        }
    )
);

/** Configure persistence and connect the selected transport before rendering. */
export function initializePlayerStore(selected: PlaybackTransport, storage: () => StateStorage): void {
    const persistence = createJSONStorage(storage);
    if (persistence) {
        usePlayerStore.persist.setOptions({ storage: persistence });
        void usePlayerStore.persist.rehydrate();
    }
    bindTransport(selected);
}
