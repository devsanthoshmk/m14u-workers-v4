import { useState } from 'react';
import { AlertTriangle, ExternalLink, Smartphone, X } from 'lucide-react';
import { isNative } from '@/lib/utils/platform';
import {
    getBrowserAudioCompatibility,
    type BrowserAudioCompatibility,
} from '@/lib/utils/browserAudioSupport';
import { MOBILE_APP_URL } from '@/utils/constants';

export interface BrowserCompatibilityNoticeProps {
    compatibility?: BrowserAudioCompatibility;
}

export function BrowserCompatibilityNotice({ compatibility }: BrowserCompatibilityNoticeProps) {
    const [detected] = useState<BrowserAudioCompatibility>(
        () => compatibility ?? getBrowserAudioCompatibility(),
    );
    const activeCompatibility = compatibility ?? detected;
    const [dismissed, setDismissed] = useState(false);

    if (isNative() || activeCompatibility.supported || dismissed) return null;

    return (
        <div
            role="region"
            aria-label="Browser compatibility warning"
            data-testid="browser-compatibility-notice"
            className="flex items-start justify-between gap-3 border-b border-amber-600/25 bg-amber-500/10 px-3 py-2 text-xs text-foreground"
        >
            <div className="flex min-w-0 flex-1 items-start gap-2.5">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-amber-700 dark:text-amber-300" aria-hidden="true" />
                <p className="min-w-0 leading-snug text-foreground">
                    <span className="font-semibold text-amber-900 dark:text-amber-200">This browser is not compatible with audio playback.</span>{' '}
                    You can still search and browse songs, but playback isn&apos;t supported here — install the M14U app or open in Chrome, Firefox, or Brave to play songs.
                </p>
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
                <a
                    href={MOBILE_APP_URL}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex h-7 items-center gap-1.5 rounded-lg bg-amber-600/15 px-2.5 text-[11px] font-semibold text-amber-950 dark:text-amber-100 ring-1 ring-amber-600/35 transition-colors hover:bg-amber-600/25"
                >
                    <Smartphone className="size-3 shrink-0" aria-hidden="true" />
                    <span>Install App</span>
                    <ExternalLink className="size-3 shrink-0" aria-hidden="true" />
                </a>
                <button
                    type="button"
                    onClick={() => setDismissed(true)}
                    aria-label="Dismiss browser compatibility warning"
                    title="Dismiss"
                    className="inline-flex size-7 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground"
                >
                    <X className="size-3.5" aria-hidden="true" />
                </button>
            </div>
        </div>
    );
}
