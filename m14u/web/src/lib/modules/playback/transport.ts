import type { AudioQuality } from '@/lib/modules/playback/audioQuality';
import type { AudioStream, StreamData, TrackItem } from '@/types/music';
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import type { StreamResolverFn } from '../resolver/lookahead';
import type { RowFailoverTracker } from './failover';
import type { QueueItem, RepeatMode } from './queue';

export interface BrowserPlaybackEvents {
    onTime(time: number | undefined, listened: number): void;
    onDuration(duration: number): void;
    onPlay(): void;
    onPause(listened: number): void;
    onEnded(): void;
    onWaiting(): void;
    onReady(): void;
    onError(error: string, url: string): void;
}

export interface BrowserReload {
    position: number;
    shouldPlay(): boolean;
}

export interface BrowserPlaybackTransport {
    bind(events: BrowserPlaybackEvents): void;
    hasSource(): boolean;
    hasUsableSource(): boolean;
    isActive(): boolean;
    listened(): number;
    selectPlayableStreams(streams: AudioStream[]): AudioStream[];
    start(url: string, volume: number, muted: boolean, timeoutMs: number, signal: AbortSignal, reload?: BrowserReload): Promise<void>;
    play(): Promise<void>;
    pause(): void;
    clear(): void;
    seek(time: number): void;
    setVolume(volume: number): void;
    setMuted(muted: boolean): void;
}

export interface NativeBridgePlaybackTransport {
    browser?: never;
    getCapabilities(): Promise<NativeCapabilities>;
    connect(deps: NativePlaybackBridgeDeps): NativePlaybackBridge;
    dedupeSelection: boolean;
}

export type PlaybackTransport =
    | { browser: BrowserPlaybackTransport; dedupeSelection: boolean }
    | NativeBridgePlaybackTransport;

export type ConnectedPlaybackTransport =
    | { browser: BrowserPlaybackTransport; bridge?: never; getCapabilities?: never; dedupeSelection: boolean }
    | { browser?: never; bridge: NativePlaybackBridge; getCapabilities(): Promise<NativeCapabilities>; dedupeSelection: boolean };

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
    getAudioQuality: () => AudioQuality;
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
    refreshLookahead: () => void;
    setRepeatMode: (mode: RepeatMode) => void;
    control: (action: string, value?: number) => Promise<void>;
    syncTransport: (targetPlaying: boolean) => Promise<void>;
    loadStream: (params: {
        attempt: AbortController;
        generation: number;
        streamUrl?: string;
        mimeType?: string;
        data?: StreamData;
        requiresFallback?: boolean;
        reloadPosition?: number;
    }) => Promise<boolean>;
    initialize: () => void;
}
