import { useEffect, useRef, useState } from 'react';
import { resolvePresentationArtworkUrl } from '@/utils/trackArtwork';

const pendingArtwork = new WeakMap<Element, () => void>();
let artworkObserver: IntersectionObserver | undefined;
let observedCount = 0;

function observeArtwork(placeholder: HTMLElement, load: () => void) {
    const observer = artworkObserver ??= new IntersectionObserver((entries, currentObserver) => {
        for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const start = pendingArtwork.get(entry.target);
            if (pendingArtwork.delete(entry.target)) {
                observedCount = Math.max(0, observedCount - 1);
            }
            currentObserver.unobserve(entry.target);
            start?.();
        }
        if (observedCount === 0 && artworkObserver === currentObserver) {
            currentObserver.disconnect();
            artworkObserver = undefined;
        }
    }, { rootMargin: '160px' });
    if (!pendingArtwork.has(placeholder)) {
        observedCount++;
    }
    pendingArtwork.set(placeholder, load);
    observer.observe(placeholder);
    return () => {
        if (pendingArtwork.delete(placeholder)) {
            observedCount = Math.max(0, observedCount - 1);
        }
        observer.unobserve(placeholder);
        if (observedCount === 0 && artworkObserver === observer) {
            observer.disconnect();
            artworkObserver = undefined;
        }
    };
}

// Muted tints matched to Mineral Paper/Obsidian surfaces, with hue shifts from the amber M14U mark.
const artworkPalette = [
    { tint: 'var(--progress-accent)', shift: 0 }, // amber (Signal Amber hex token)
    { tint: '#ab6248', shift: -16 }, // copper
    { tint: '#756c9a', shift: 230 }, // slate violet
    { tint: '#518184', shift: 147 }, // muted teal
    { tint: '#9b596f', shift: -55 }, // dusty rose
    { tint: '#8a8552', shift: 24 }, // antique gold
] as const;

export function TrackArtworkFallback({
    seed,
    className = '',
    slotState,
}: {
    seed: string;
    className?: string;
    slotState?: 'empty' | 'unknown';
}) {
    const normalizedSeed = seed || 'm14u';
    let hash = 2166136261;
    for (const char of normalizedSeed) hash = Math.imul(hash ^ char.codePointAt(0)!, 16777619);
    const { tint, shift } = artworkPalette[(hash >>> 0) % artworkPalette.length];
    return (
        <div
            aria-hidden="true"
            data-artwork-fallback="m14u-mark"
            data-slot-state={slotState}
            className={`grid place-items-center overflow-hidden ${className}`}
            style={{
                background: `radial-gradient(circle at 24% 22%, color-mix(in srgb, ${tint} var(--artwork-glow-alpha, 28%), transparent), transparent 68%), linear-gradient(145deg, color-mix(in srgb, ${tint} var(--artwork-surface-mix, 28%), hsl(var(--surface))), color-mix(in srgb, ${tint} var(--artwork-base-mix, 0%), hsl(var(--background))))`,
            }}
        >
            <img
                src={`${import.meta.env.BASE_URL}branding/mark.svg`}
                alt=""
                className="size-[62%] object-contain select-none"
                style={{ filter: shift === 0 ? undefined : `hue-rotate(${shift}deg) saturate(.78)` }}
            />
        </div>
    );
}

export function TrackArtwork({ seed, sources, className, lazy }: {
    seed: string; sources: string[]; className: string; lazy?: boolean;
}) {
    const cleanSources = sources
        .map(resolvePresentationArtworkUrl)
        .filter((item): item is string => Boolean(item));
    const [failure, setFailure] = useState({ key: '', index: 0 });
    const key = JSON.stringify([seed, cleanSources]);
    const index = failure.key === key ? failure.index : 0;
    const src = cleanSources[index];
    const deferArtwork = Boolean(lazy) && typeof IntersectionObserver !== 'undefined';
    const [loadArtwork, setLoadArtwork] = useState(false);
    const placeholderRef = useRef<HTMLSpanElement>(null);

    useEffect(() => {
        const placeholder = placeholderRef.current;
        if (!placeholder) return;
        // Defer offscreen image creation until near the viewport so pending loads do not retain unmounted DOM.
        return observeArtwork(placeholder, () => setLoadArtwork(true));
    }, [deferArtwork, loadArtwork, src]);

    if (src && deferArtwork && !loadArtwork) {
        return (
            <span
                ref={placeholderRef}
                aria-hidden="true"
                className={`block bg-gradient-to-br from-surface via-card/65 to-surface ${className ?? ''}`}
            />
        );
    }

    return src ? <img key={src} src={src} alt="" className={className} loading={lazy && !deferArtwork ? 'lazy' : undefined} decoding={lazy ? 'async' : undefined}
        onError={() => setFailure({ key, index: index + 1 })} />
        : <TrackArtworkFallback seed={seed} className={className} />;
}
