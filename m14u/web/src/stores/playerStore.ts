/**
 * Player Store — Zustand global state for playback, queue, and audio management.
 * 
 * Rewired to use ytify architecture:
 * - Direct HTMLAudioElement instead of AudioEngine singleton
 * - youtubei.js backend API for metadata
 */

import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { TrackItem, AudioStream, StreamData } from '@/types/music';
import { resolveTrack } from '@/lib/modules/resolveTrack';
import { preferredStream } from '@/lib/utils/helpers';
import { config } from '@/lib/utils/config';
import { STORAGE_KEYS, LIMITS } from '@/utils/constants';
import getStreamData, { prefetchNextSong } from '@/lib/modules/getStreamData';
import { getNativeCapabilities, isAndroid, isNative } from '@/lib/utils/platform';
import {
    BrowserUnsupportedPlaybackError,
    canBrowserPlayAudioStream,
} from '@/lib/utils/browserAudioSupport';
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
import { NATIVE_REPEAT } from '@/lib/modules/playback/nativeQueue';
import {
    buildFallbackStreamData,
    createRowFailoverTracker,
    resolveAndRecordYouTubeFallback,
} from '@/lib/modules/playback/failover';
import { createNativePlaybackBridge } from '@/lib/modules/playback/nativeBridge';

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
    audio: HTMLAudioElement;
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
    playSong: (song: TrackItem) => Promise<void>;
    togglePlay: () => Promise<void>;
    resume: () => Promise<void>;
    pause: () => void;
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

const androidPlayback = isAndroid();
const failover = createRowFailoverTracker();

let nativeBridge: ReturnType<typeof createNativePlaybackBridge>;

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
            const audio = new Audio();
            let playbackAttempt: AbortController | undefined;
            let activeAudioAttempt: AbortController | undefined;
            let resumeSeq = 0;
            let failedAudioUrl: string | null = null;
            let retryAfterAudioUrl: string | null = null;
            let timer: ReturnType<typeof setInterval> | undefined;
            let recorded = false;
            let wantsPlayback = false;
            let fade = 1;

            nativeBridge = createNativePlaybackBridge({
                androidPlayback,
                getPlayerState: () => get(),
                setPlayerState: (partial) => set(partial as Partial<PlayerStore>),
                subscribePlayerStore: (listener) => usePlayerStore.subscribe(listener),
                failover,
                resolveStream: getStreamData,
                selectStream: preferredStream,
                getQuality: () => config.quality,
                idleSleepTimer: idleTimer,
            });

            const activateFailoverStream = async ({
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

            nativeBridge.bindPlaybackHandlers({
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

                            await activateFailoverStream({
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
                if (androidPlayback) {
                    if (nativeBridge.isLoaded()) {
                        void nativeBridge.control('volume', isMuted ? 0 : volume * fade);
                    }
                } else audio.volume = volume * fade;
            };
            const recordListening = () => {
                const { currentSong } = get();
                if (recorded || !currentSong || !audio.getAttribute('src')) return;
                let listened = 0;
                for (let i = 0; i < audio.played.length; i++) {
                    listened += audio.played.end(i) - audio.played.start(i);
                }
                if (listened >= 5) {
                    recorded = true;
                    get().addToHistory(currentSong, Math.floor(listened));
                }
            };
            
            // Initialize audio event listeners
            audio.addEventListener('timeupdate', () => {
                if (androidPlayback || !audio.getAttribute('src')) return;
                recordListening();
                if (document.activeElement?.matches('input[type="range"]')) return;
                set({ currentTime: Math.floor(audio.currentTime) });
            });

            audio.addEventListener('loadedmetadata', () => {
                if (androidPlayback || !audio.getAttribute('src')) return;
                if (activeAudioAttempt && !activeAudioAttempt.signal.aborted) {
                    set({ duration: Math.floor(audio.duration) });
                    return;
                }
                set({
                    duration: Math.floor(audio.duration),
                    isBuffering: false,
                });
            });

            audio.addEventListener('play', () => {
                if (androidPlayback || !audio.getAttribute('src') || audio.paused) return;
                if (activeAudioAttempt && !activeAudioAttempt.signal.aborted) {
                    set({ isPlaying: true });
                    return;
                }
                set({ isPlaying: true, isBuffering: false });
            });

            audio.addEventListener('pause', () => {
                if (androidPlayback) return;
                if (audio.paused) {
                    recordListening();
                    set({ isPlaying: false });
                }
            });

            audio.addEventListener('ended', () => {
                if (androidPlayback) return;
                if (audio.ended && get().currentSong) get()._onTrackEnded();
            });

            audio.addEventListener('waiting', () => {
                if (androidPlayback || !audio.getAttribute('src') || !wantsPlayback) return;
                set({ isBuffering: true, status: 'Buffering...' });
            });

            audio.addEventListener('canplay', () => {
                if (androidPlayback || !audio.getAttribute('src')) return;
                if (activeAudioAttempt && !activeAudioAttempt.signal.aborted) return;
                set({ isBuffering: false, status: '' });
            });

            audio.addEventListener('error', () => {
                if (androidPlayback) return;
                if (activeAudioAttempt && !activeAudioAttempt.signal.aborted) return;
                const mediaError = audio.error;
                if (!mediaError || !audio.getAttribute('src')) return;
                const errorCode = mediaError?.code;
                const errorMsg = mediaError?.message;
                
                let error = 'Playback error';
                if (errorCode === 2) error = 'Network error - check your connection';
                else if (errorCode === 3) error = 'Decode error - file format issue';
                else if (errorCode === 4) error = 'Unsupported format';
                
                console.error('Audio error:', { code: errorCode, message: errorMsg });
                const activeStreamUrls = get().streamData?.adaptiveFormats?.map(f => f.url).filter(Boolean) ?? [];
                const currentSrc = audio.src;
                if (activeStreamUrls.length > 1 && activeStreamUrls.slice(0, -1).includes(currentSrc)) {
                    failedAudioUrl = currentSrc;
                }
                set({ error, isBuffering: false, isPlaying: false, status: '' });
            });

            return {
                // Initial state
                audio,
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
                    if (androidPlayback) void nativeBridge.control('sleep', 0);
                    set({ sleepTimer: idleTimer });
                },
                startSleepTimer: (preset) => {
                    get().cancelSleepTimer();
                    if (preset === 'end_of_song') {
                        if (get().currentSong) {
                            set({ sleepTimer: { ...idleTimer, isActive: true, preset } });
                            if (androidPlayback) void nativeBridge.control('sleep', -1);
                        }
                        return;
                    }
                    const totalSeconds = preset * 60;
                    const expires = Date.now() + totalSeconds * 1000;
                    if (androidPlayback) void nativeBridge.control('sleep', totalSeconds);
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

                // === Playback Actions ===

                playSong: async (song: TrackItem) => {
                    const state = get();
                    recordListening();
                    recorded = false;
                    wantsPlayback = true;
                    resumeSeq++;
                    const retryAfterUrl = retryAfterAudioUrl;
                    retryAfterAudioUrl = null;
                    failedAudioUrl = null;
                    playbackAttempt?.abort();
                    const attempt = new AbortController();
                    playbackAttempt = attempt;
                    const generation = androidPlayback ? nativeBridge.nextGeneration() : 0;
                    // Standalone selections replace the queue; retries keep their row.
                    const standalone = state.queue[state.queueIndex]?.song.id !== song.id;
                    const queue = standalone ? [createQueueItem(song)] : state.queue;
                    const activeQueueId = !standalone ? queue[state.queueIndex]?.queueId : undefined;
                    const mappedFailover = activeQueueId && androidPlayback
                        ? failover.getActiveMatch(activeQueueId)
                        : undefined;
                    const effectiveTrackId = mappedFailover?.matchedTrack.id ?? song.id;
                    if (androidPlayback) {
                        nativeBridge.prepareForPlay(standalone);
                    }
                    audio.pause();
                    audio.removeAttribute('src');
                    audio.load();

                    set({
                        ...(standalone ? { queue, originalQueue: queue, queueIndex: 0, isShuffled: false } : {}),
                        currentSong: song,
                        isBuffering: true,
                        bufferingSince: Date.now(),
                        isPlaying: false,
                        error: null,
                        currentTime: 0,
                        duration: 0,
                        streamData: null,
                        status: 'Loading stream...'
                    });

                    try {
                        const capabilities = androidPlayback ? await getNativeCapabilities() : undefined;
                        const resolution = await resolveTrack(effectiveTrackId, { signal: attempt.signal, capabilities });
                        if (resolution.kind === 'native') {
                            await nativeBridge.loadStream({ attempt, generation });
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

                        const canPlayProbe = !androidPlayback && typeof audio.canPlayType === 'function'
                            ? (mimeType: string) => audio.canPlayType(mimeType)
                            : undefined;
                        const candidateStreams = androidPlayback
                            ? audioStreams
                            : audioStreams.filter((s: AudioStream) => canBrowserPlayAudioStream(s, canPlayProbe));

                        if (!androidPlayback && !candidateStreams.length) {
                            throw new BrowserUnsupportedPlaybackError();
                        }

                        const stream = await preferredStream(candidateStreams, config.quality);
                        
                        if (!stream) {
                            throw new Error('Could not select audio stream');
                        }

                        const streamUrl = stream.url;
                        
                        // Check if song changed while we were fetching
                        if (attempt.signal.aborted) return;

                        if (androidPlayback) {
                            await nativeBridge.loadStream({
                                attempt,
                                generation,
                                streamUrl,
                                mimeType: stream.type,
                                data,
                                requiresFallback: Boolean(mappedFailover),
                            });
                            return;
                        }

                        const baseCandidates = isJioSaavnTrack(effectiveTrackId)
                            ? [streamUrl, ...candidateStreams.map(s => s.url).filter(url => url !== streamUrl)]
                            : [streamUrl];
                        const retryIndex = retryAfterUrl ? baseCandidates.indexOf(retryAfterUrl) + 1 : 0;
                        const candidateUrls = retryIndex
                            ? [...baseCandidates.slice(retryIndex), ...baseCandidates.slice(0, retryIndex)]
                            : baseCandidates;

                        const tryPlayCandidate = async (candidateUrl: string, timeoutMs: number) => {
                            audio.src = candidateUrl;
                            updateVolume();
                            audio.muted = get().isMuted;
                            if (!wantsPlayback) return;

                            let timerId: ReturnType<typeof setTimeout> | undefined;
                            let onAudioError = () => {};
                            let onAbort = () => {};
                            try {
                                await Promise.race([
                                    audio.play(),
                                    new Promise<never>((_, reject) => {
                                        timerId = setTimeout(
                                            () => reject(new Error('This song is playing hard to extract — it took unusually long to load.')),
                                            timeoutMs,
                                        );
                                        onAudioError = () => {
                                            const code = audio.error?.code;
                                            let msg = 'Playback error';
                                            if (code === 2) msg = 'Network error - check your connection';
                                            else if (code === 3) msg = 'Decode error - file format issue';
                                            else if (code === 4) msg = 'Unsupported format';
                                            reject(new Error(msg));
                                        };
                                        onAbort = () => reject(attempt.signal.reason);
                                        audio.addEventListener('error', onAudioError, { once: true });
                                        attempt.signal.addEventListener('abort', onAbort, { once: true });
                                    }),
                                ]);
                            } finally {
                                clearTimeout(timerId);
                                audio.removeEventListener('error', onAudioError);
                                attempt.signal.removeEventListener('abort', onAbort);
                            }
                        };

                        activeAudioAttempt = attempt;
                        try {
                            let lastPlayError: unknown;
                            let started = false;
                            for (let i = 0; i < candidateUrls.length; i++) {
                                if (attempt.signal.aborted) return;
                                if (!wantsPlayback) {
                                    if (!get().streamData) {
                                        audio.pause();
                                        audio.removeAttribute('src');
                                        audio.load();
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
                                    await tryPlayCandidate(candidateUrl, timeoutMs);
                                    started = true;
                                    break;
                                } catch (playErr) {
                                    if (attempt.signal.aborted) return;
                                    if (!wantsPlayback) {
                                        if (!get().streamData) {
                                            audio.pause();
                                            audio.removeAttribute('src');
                                            audio.load();
                                        }
                                        set({ isBuffering: false, status: '' });
                                        return;
                                    }
                                    if (playErr instanceof Error && playErr.name === 'NotAllowedError') {
                                        throw playErr;
                                    }
                                    lastPlayError = playErr;
                                    if (!isLast) {
                                        audio.pause();
                                        audio.removeAttribute('src');
                                        audio.load();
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
                        if (!wantsPlayback) {
                            if (!get().streamData) {
                                audio.pause();
                                audio.removeAttribute('src');
                                audio.load();
                            }
                            set({ isBuffering: false, status: '' });
                            return;
                        }
                        
                        set({ 
                            streamData: data,
                            isBuffering: false,
                            status: '' 
                        });

                        // Prefetch next song
                        prefetchNextSong();
                    } catch (err) {
                        if (attempt.signal.aborted) return;
                        if (androidPlayback) {
                            if (generation !== nativeBridge.getGeneration()) return;
                            const activeRow = get().queue[get().queueIndex];
                            const activeQueueId = activeRow?.queueId;
                            if (activeQueueId && failover.canAttemptStartFailover(activeQueueId, song.id)) {
                                failover.markAttempted(activeQueueId);
                                const result = await resolveAndRecordYouTubeFallback({
                                    song,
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
                                            await activateFailoverStream({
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
                        if (!wantsPlayback && !audio.error && audio.getAttribute('src')) return;
                        wantsPlayback = false;
                        audio.pause();
                        audio.removeAttribute('src');
                        audio.load();
                        set({
                            error: err instanceof Error ? err.message : 'Failed to load song',
                            isBuffering: false,
                            isPlaying: false,
                            status: ''
                        });
                    }
                },

                togglePlay: async () => {
                    if (androidPlayback) {
                        if (get().isPlaying || (get().isBuffering && (!nativeBridge.isLoading() || wantsPlayback))) {
                            get().pause();
                        } else {
                            await get().resume();
                        }
                        return;
                    }
                    if (wantsPlayback && (get().isBuffering || (!audio.paused && !audio.ended))) get().pause();
                    else await get().resume();
                },

                pause: () => {
                    wantsPlayback = false;
                    resumeSeq++;
                    if (androidPlayback) {
                        if (nativeBridge.isLoaded()) void nativeBridge.syncTransport(false);
                        set({ isPlaying: false, isBuffering: false, bufferingSince: null, status: '' });
                        return;
                    }
                    audio.pause();
                    set({ isPlaying: false, isBuffering: false, bufferingSince: null, status: '' });
                },

                resume: async () => {
                    const { currentSong, error, isBuffering } = get();
                    if (!currentSong) return;
                    wantsPlayback = true;
                    if (androidPlayback) {
                        if (nativeBridge.isLoading()) {
                            set({ isBuffering: true, status: 'Loading stream...' });
                            return;
                        }
                        if (error || !nativeBridge.isLoaded()) return get().retryPlayback();
                        await nativeBridge.syncTransport(true);
                        return;
                    }
                    if (isBuffering && !audio.getAttribute('src')) return;
                    if (
                        error ||
                        !audio.getAttribute('src') ||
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
                            audio.play(),
                            new Promise<never>((_, reject) => {
                                resumeTimer = setTimeout(
                                    () => {
                                        if (seq !== resumeSeq) {
                                            reject(new Error('Superseded resume'));
                                            return;
                                        }
                                        timedOut = true;
                                        audio.pause();
                                        reject(new Error('This song is playing hard to extract — it took unusually long to load.'));
                                    },
                                    45_000,
                                );
                            }),
                        ]);
                    } catch (err) {
                        if (seq !== resumeSeq || attempt !== playbackAttempt || (!wantsPlayback && !timedOut)) return;
                        wantsPlayback = false;
                        audio.pause();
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
                    if (!Number.isFinite(time)) return;
                    time = Math.max(0, Math.min(time, get().duration || Infinity));
                    if (androidPlayback) {
                        if (nativeBridge.isLoaded()) void nativeBridge.control('seek', time);
                        return;
                    }
                    const { audio } = get();
                    audio.currentTime = time;
                    set({ currentTime: time });
                },

                setVolume: (volume: number) => {
                    const clamped = Math.min(Math.max(0, volume), 1);
                    if (androidPlayback) {
                        set({ volume: clamped, isMuted: clamped === 0 });
                        updateVolume();
                        return;
                    }
                    const { audio } = get();
                    audio.volume = clamped * fade;
                    audio.muted = clamped === 0;
                    set({ volume: clamped, isMuted: clamped === 0 });
                },

                toggleMute: () => {
                    const { isMuted, volume, audio } = get();
                    const newMuted = !isMuted;
                    if (androidPlayback) {
                        set({ isMuted: newMuted, volume: !newMuted && volume === 0 ? 0.5 : volume });
                        updateVolume();
                        return;
                    }
                    audio.muted = newMuted;
                    set({ isMuted: newMuted });
                    if (!newMuted && volume === 0) {
                        audio.volume = 0.5 * fade;
                        set({ volume: 0.5 });
                    }
                },

                setRepeatMode: (mode: RepeatMode) => {
                    set({ repeatMode: mode });
                    if (androidPlayback && nativeBridge.isLoaded()) {
                        void nativeBridge.control('repeat', NATIVE_REPEAT[mode]);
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
                    recordListening();
                    playbackAttempt?.abort();
                    playbackAttempt = undefined;
                    activeAudioAttempt = undefined;
                    resumeSeq++;
                    failedAudioUrl = null;
                    retryAfterAudioUrl = null;
                    if (androidPlayback) {
                        nativeBridge.clear();
                    }
                    wantsPlayback = false;
                    audio.pause();
                    audio.removeAttribute('src');
                    audio.load();
                    get().cancelSleepTimer();
                    set({
                        queue: [],
                        queueIndex: -1,
                        originalQueue: [],
                        currentSong: null,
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
                    if (!songs.length) return get().clearQueue();
                    if (androidPlayback) {
                        playbackAttempt?.abort();
                        nativeBridge.prepareForQueueReplace();
                    }
                    const selection = buildQueueSelection(songs, startIndex, shuffled, !isNative());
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
                    if (androidPlayback) return;
                    recordListening();
                    const { repeatMode, audio, sleepTimer } = get();
                    if (sleepTimer.preset === 'end_of_song') {
                        get().pause();
                        get().cancelSleepTimer();
                        return;
                    }
                    if (repeatMode === 'one' && get().currentSong) {
                        audio.currentTime = 0;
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
            storage: createJSONStorage(() => localStorage),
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

/**
 * Initialize player store.
 * Must be called once on app startup.
 */
export function initializePlayerStore(): void {
    if (androidPlayback) {
        nativeBridge.initialize();
        return;
    }
    const store = usePlayerStore.getState();
    const { audio, volume, isMuted } = store;
    
    audio.volume = volume;
    audio.muted = isMuted;
}
