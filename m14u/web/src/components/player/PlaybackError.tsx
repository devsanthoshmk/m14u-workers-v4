import { usePlayerStore } from '@/stores/playerStore';
import { isNative } from '@/lib/utils/platform';
import { isBrowserUnsupportedPlaybackError } from '@/lib/utils/browserAudioSupport';
import { MOBILE_APP_URL, MOBILE_APP_WHY_URL } from '@/utils/constants';

export function PlaybackError() {
    const error = usePlayerStore(s => s.error);
    const retry = usePlayerStore(s => s.retryPlayback);
    if (!error) return null;

    if (isBrowserUnsupportedPlaybackError(error)) {
        return (
            <div className="shrink-0 bg-destructive/10 px-4 py-2 text-center text-sm text-destructive">
                <span role="alert">{error}</span>
                {!isNative() && (
                    <span className="mt-1 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 text-xs text-foreground/85">
                        <a
                            href={MOBILE_APP_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-semibold text-primary underline underline-offset-2 hover:text-primary/90"
                        >
                            Install M14U app
                        </a>
                        <span className="text-muted-foreground">You can still search and browse songs here.</span>
                    </span>
                )}
            </div>
        );
    }

    return (
        <div className="shrink-0 bg-destructive/10 px-4 py-2 text-center text-sm text-destructive">
            <span role="alert">{error}</span>{' — '}
            <button type="button" className="min-h-9 font-semibold underline" onClick={() => void retry()}>Retry</button>
            {!isNative() && (
                <span className="mt-0.5 block text-xs text-foreground/85">
                    If you use the{' '}
                    <a
                        href={MOBILE_APP_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-primary underline underline-offset-2 hover:text-primary/90"
                    >
                        M14U mobile app
                    </a>
                    , you usually won’t hit playback errors like this — it streams directly via YouTube Music.{' '}
                    <a
                        href={MOBILE_APP_WHY_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-primary underline underline-offset-2 hover:text-primary/90"
                    >
                        Why?
                    </a>
                </span>
            )}
        </div>
    );
}
