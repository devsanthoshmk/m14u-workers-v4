/**
 * HelpDialog — Keyboard shortcuts and playback behavior guide.
 */

import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import { useUIStore } from '@/stores/uiStore';
import { isNative } from '@/lib/utils/platform';
import { useDismissOnBack } from '@/hooks/useDismissOnBack';

const SHORTCUTS = [
    { key: 'Space', desc: 'Play or pause active track' },
    { key: 'N', desc: 'Next track in queue' },
    { key: 'P', desc: 'Previous track in queue' },
    { key: '← / →', desc: 'Seek backward or forward 5 seconds' },
    { key: '↑ / ↓', desc: 'Adjust playback volume' },
    { key: 'M', desc: 'Toggle mute' },
    { key: 'L', desc: 'Toggle Lyrics panel' },
    { key: 'Q', desc: 'Toggle Up next queue panel' },
] as const;

export function HelpDialog() {
    const isOpen = useUIStore(s => s.isHelpDialogOpen);
    const setOpen = useUIStore(s => s.setHelpDialogOpen);
    const ref = useRef<HTMLDialogElement>(null);
    const native = isNative();

    useDismissOnBack(isOpen, () => setOpen(false));

    useEffect(() => {
        const element = ref.current;
        if (isOpen && element && !element.open) {
            element.showModal();
            element.focus({ preventScroll: true });
        }
        if (!isOpen && element?.open) element.close();
    }, [isOpen]);

    if (!isOpen) return null;

    return (
        <dialog
            ref={ref}
            tabIndex={-1}
            onCancel={(event) => {
                event.preventDefault();
                setOpen(false);
            }}
            onClick={(event) => {
                if (event.target === ref.current) setOpen(false);
            }}
            aria-labelledby="help-dialog-title"
            className="mx-auto mt-6 mb-auto sm:mt-[min(14dvh,6rem)] max-h-[calc(100dvh-3rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-card p-5 text-foreground shadow-[0_14px_34px_rgba(20,25,35,0.14)] backdrop:bg-[#141923]/45 focus:outline-none"
        >
            <div className="flex items-center justify-between gap-3 pb-3 border-b border-border">
                <h2 id="help-dialog-title" className="font-heading text-lg font-bold tracking-tight">
                    M14U Shortcuts &amp; Guide
                </h2>
                <button
                    type="button"
                    onClick={() => setOpen(false)}
                    aria-label="Close help"
                    className="inline-flex size-8 items-center justify-center rounded-full border border-border text-muted-foreground hover:bg-surface-hover hover:text-foreground transition-colors"
                >
                    <X className="size-4" aria-hidden="true" />
                </button>
            </div>

            <p className="mt-3 text-[13px] leading-relaxed text-secondary-foreground">
                {native
                    ? 'Android native Media3 playback with YouTube Music and automatic JioSaavn failover when needed.'
                    : 'Streams audio directly from JioSaavn (with automatic failover) or freely licensed Open Audio catalogs. Switch catalogs anytime in Settings.'}
            </p>

            <div className="mt-4 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5 text-[13px]">
                {SHORTCUTS.map(({ key, desc }) => (
                    <div key={key} className="contents">
                        <kbd className="inline-flex items-center justify-center rounded-md border border-[var(--border-strong)] bg-background px-2 py-0.5 font-mono text-xs font-semibold text-foreground">
                            {key}
                        </kbd>
                        <span className="text-secondary-foreground">{desc}</span>
                    </div>
                ))}
            </div>
        </dialog>
    );
}
