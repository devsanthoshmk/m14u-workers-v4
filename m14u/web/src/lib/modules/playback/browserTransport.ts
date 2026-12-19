import { BrowserUnsupportedPlaybackError, canBrowserPlayAudioStream } from '@/lib/utils/browserAudioSupport';
import type { BrowserPlaybackTransport } from './transport';

export function createBrowserPlaybackTransport(): BrowserPlaybackTransport {
    const element = new Audio();
    const hasSource = () => Boolean(element.getAttribute('src'));
    const listened = () => {
        if (!hasSource()) return 0;
        let seconds = 0;
        for (let i = 0; i < element.played.length; i++) {
            seconds += element.played.end(i) - element.played.start(i);
        }
        return seconds;
    };
    const errorMessage = () => {
        switch (element.error?.code) {
            case 2: return 'Network error - check your connection';
            case 3: return 'Decode error - file format issue';
            case 4: return 'Unsupported format';
            default: return 'Playback error';
        }
    };

    return {
        bind(events) {
            element.addEventListener('timeupdate', () => {
                if (!hasSource()) return;
                const seeking = document.activeElement?.matches('input[type="range"]');
                events.onTime(seeking ? undefined : Math.floor(element.currentTime), listened());
            });
            element.addEventListener('loadedmetadata', () => {
                if (hasSource()) events.onDuration(Math.floor(element.duration));
            });
            element.addEventListener('play', () => {
                if (hasSource() && !element.paused) events.onPlay();
            });
            element.addEventListener('pause', () => {
                if (element.paused) events.onPause(listened());
            });
            element.addEventListener('ended', () => {
                if (element.ended) events.onEnded();
            });
            element.addEventListener('waiting', () => {
                if (hasSource()) events.onWaiting();
            });
            element.addEventListener('canplay', () => {
                if (hasSource()) events.onReady();
            });
            element.addEventListener('error', () => {
                if (hasSource() && element.error) events.onError(errorMessage(), element.src);
            });
        },
        hasSource,
        hasUsableSource: () => hasSource() && !element.error,
        isActive: () => !element.paused && !element.ended,
        listened,
        selectPlayableStreams(streams) {
            const probe = element.canPlayType?.bind(element);
            const playable = streams.filter(stream => canBrowserPlayAudioStream(stream, probe));
            if (!playable.length) throw new BrowserUnsupportedPlaybackError();
            return playable;
        },
        async start(url, volume, muted, timeoutMs, signal, reload) {
            signal.throwIfAborted();
            element.src = url;
            element.volume = volume;
            element.muted = muted;
            let timer: ReturnType<typeof setTimeout> | undefined;
            let onError = () => {};
            let onAbort = () => {};
            const interruption = new Promise<never>((_, reject) => {
                onError = () => reject(new Error(errorMessage()));
                onAbort = () => reject(signal.reason);
                element.addEventListener('error', onError, { once: true });
                signal.addEventListener('abort', onAbort, { once: true });
                timer = setTimeout(
                    () => reject(new Error('This song is playing hard to extract — it took unusually long to load.')),
                    timeoutMs,
                );
            });
            let onMetadata = () => {};
            try {
                if (reload) {
                    const metadata = new Promise<void>(resolve => {
                        onMetadata = resolve;
                        element.addEventListener('loadedmetadata', onMetadata, { once: true });
                    });
                    element.load();
                    await Promise.race([interruption, metadata]);
                    signal.throwIfAborted();
                    element.currentTime = Math.min(reload.position, element.duration);
                    if (!reload.shouldPlay()) return;
                }
                await Promise.race([interruption, element.play()]);
            } finally {
                element.removeEventListener('loadedmetadata', onMetadata);
                clearTimeout(timer);
                element.removeEventListener('error', onError);
                signal.removeEventListener('abort', onAbort);
            }
        },
        play: () => element.play(),
        pause: () => element.pause(),
        clear() {
            element.pause();
            element.removeAttribute('src');
            element.load();
        },
        seek(time) { element.currentTime = time; },
        setVolume(volume) { element.volume = volume; },
        setMuted(muted) { element.muted = muted; },
    };
}
