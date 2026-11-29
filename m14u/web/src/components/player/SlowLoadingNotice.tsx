import { useEffect, useState } from 'react';
import { usePlayerStore } from '@/stores/playerStore';
import { isNative } from '@/lib/utils/platform';
import { MOBILE_APP_URL, MOBILE_APP_WHY_URL } from '@/utils/constants';
import { cn } from '@/lib/utils';

const SLOW_LOADING_MS = 4000;

export interface SlowLoadingNoticeProps {
    variant?: 'bar' | 'page';
    forceSlow?: boolean;
}

export function SlowLoadingNotice({ variant = 'bar', forceSlow = false }: SlowLoadingNoticeProps) {
    const isBuffering = usePlayerStore(s => s.isBuffering);
    const bufferingSince = usePlayerStore(s => s.bufferingSince);
    const status = usePlayerStore(s => s.status);
    const error = usePlayerStore(s => s.error);
    const [now, setNow] = useState(() => Date.now());

    useEffect(() => {
        if (!isBuffering || error || bufferingSince === null) return;
        const remaining = Math.max(0, SLOW_LOADING_MS - (Date.now() - bufferingSince));
        const timer = window.setTimeout(() => setNow(Date.now()), remaining);
        return () => window.clearTimeout(timer);
    }, [isBuffering, bufferingSince, error]);

    const slowPlayback = Boolean(
        isBuffering &&
        !error &&
        (forceSlow || (bufferingSince !== null && now - bufferingSince >= SLOW_LOADING_MS)),
    );

    if (!slowPlayback) {
        return variant === 'bar' ? <p role="status" className="sr-only" /> : null;
    }

    const native = isNative();
    const statusDetail =
        status && status !== 'Loading stream...' && status !== 'Buffering...'
            ? `${status} `
            : '';

    return (
        <div
            role="status"
            aria-live="polite"
            className={cn(
                'text-xs text-muted-foreground',
                variant === 'bar'
                    ? 'px-3 py-1.5 md:px-6'
                    : 'shrink-0 bg-amber-400/10 px-4 py-2 text-center text-foreground/90',
            )}
        >
            <p className="leading-snug">
                {statusDetail}Taking unusually long — this song is playing hard to extract or our audio server is waking up…
            </p>
            {!native && (
                <p className="mt-0.5 leading-snug text-foreground/80">
                    If you use the{' '}
                    <a
                        href={MOBILE_APP_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-primary underline underline-offset-2 hover:text-primary/90"
                    >
                        M14U mobile app
                    </a>
                    , you usually won’t hit cold-start delays like this — it streams directly via YouTube Music.{' '}
                    <a
                        href={MOBILE_APP_WHY_URL}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="font-semibold text-primary underline underline-offset-2 hover:text-primary/90"
                    >
                        Why?
                    </a>
                </p>
            )}
        </div>
    );
}
