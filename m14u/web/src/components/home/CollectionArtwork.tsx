import { useState } from 'react';
import { TrackArtworkFallback } from '@/components/song/TrackArtwork';
import { resolvePresentationArtworkUrl } from '@/utils/trackArtwork';
import { cn } from '@/lib/utils';
import type { ArtworkDescriptor } from '@/services/music';

interface CollectionArtworkProps {
    cover: ArtworkDescriptor | null;
    seed: string;
    alt?: string;
    shapeHint?: 'round' | 'square';
    className?: string;
}

/**
 * Subtle shimmer gradient + faint music-note glyph for pending/loading artwork slots.
 * Distinct from `data-artwork-fallback="m14u-mark"` and avoids `lucide-music` classes.
 */
export function ArtworkPendingPlaceholder({
    shape = 'square',
    slotState,
    className,
    iconClassName = 'size-1/3 max-h-7 max-w-7',
}: {
    shape?: 'round' | 'square';
    slotState?: 'pending';
    className?: string;
    iconClassName?: string;
}) {
    return (
        <div
            aria-hidden="true"
            data-slot-state={slotState}
            className={cn(
                'grid place-items-center overflow-hidden bg-gradient-to-br from-surface via-card/70 to-surface animate-pulse',
                shape === 'round' ? 'rounded-full' : '',
                className,
            )}
        >
            <svg
                aria-hidden="true"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.75"
                strokeLinecap="round"
                strokeLinejoin="round"
                className={cn('text-muted-foreground/35', iconClassName)}
            >
                <path d="M9 18V5l12-2v13" />
                <circle cx="6" cy="18" r="3" />
                <circle cx="18" cy="16" r="3" />
            </svg>
        </div>
    );
}

function ImageWithFallback({
    src,
    seed,
    alt = '',
    shape,
    className,
}: {
    src: string | null;
    seed: string;
    alt?: string;
    shape: 'round' | 'square';
    className?: string;
}) {
    const [failedSrc, setFailedSrc] = useState<string | null>(null);
    const presentationSrc = resolvePresentationArtworkUrl(src);
    const validSrc = presentationSrc && failedSrc !== presentationSrc ? presentationSrc : null;

    if (validSrc) {
        return (
            <img
                src={validSrc}
                alt={alt}
                loading="lazy"
                decoding="async"
                onError={() => setFailedSrc(validSrc)}
                className={cn(
                    'size-full object-cover',
                    shape === 'round' ? 'rounded-full' : '',
                    className,
                )}
            />
        );
    }

    return (
        <TrackArtworkFallback
            seed={seed}
            className={cn('size-full', shape === 'round' && 'rounded-full', className)}
        />
    );
}

function CollageSlotTile({
    slot,
    index,
    seed,
}: {
    slot: Extract<ArtworkDescriptor, { kind: 'collage' }>['slots'][number];
    index: number;
    seed: string;
}) {
    const [failedUrl, setFailedUrl] = useState<string | null>(null);

    if (slot.state === 'track') {
        const presentationUrl = resolvePresentationArtworkUrl(slot.url);
        const src = presentationUrl && failedUrl !== presentationUrl ? presentationUrl : null;
        if (src) {
            return (
                <img
                    src={src}
                    alt=""
                    loading="lazy"
                    decoding="async"
                    onError={() => setFailedUrl(src)}
                    className="size-full object-cover"
                />
            );
        }
        return (
            <TrackArtworkFallback
                seed={`${seed}-slot-${index}-${slot.ref.id}`}
                className="size-full"
            />
        );
    }

    if (slot.state === 'pending') {
        return (
            <ArtworkPendingPlaceholder
                slotState="pending"
                className="size-full"
                iconClassName="size-1/2 max-h-5 max-w-5"
            />
        );
    }

    return (
        <TrackArtworkFallback
            seed={`${seed}-slot-${index}-${slot.state}`}
            slotState={slot.state}
            className="size-full"
        />
    );
}

/**
 * Renders ArtworkDescriptor shapes consistently:
 * - 'image' (`round` for artists, `square` for songs/collections)
 * - 'collage' (a single tile for zero or one distinct cover, otherwise a row-major grid)
 */
export function CollectionArtwork({
    cover,
    seed,
    alt = '',
    shapeHint = 'square',
    className,
}: CollectionArtworkProps) {
    const resolvedShape = cover?.shape ?? shapeHint;
    const isRound = resolvedShape === 'round';

    if (!cover) {
        return (
            <ArtworkPendingPlaceholder
                shape={isRound ? 'round' : 'square'}
                className={cn(
                    'size-full border border-border/60',
                    isRound ? 'rounded-full' : 'rounded-[14px]',
                    className,
                )}
            />
        );
    }

    const urls = cover.kind === 'collage'
        ? new Set(cover.slots.flatMap(slot => {
            const url = slot.state === 'track' ? resolvePresentationArtworkUrl(slot.url) : null;
            return url ? [url] : [];
        }))
        : null;
    const hasPending = cover.kind === 'collage' && cover.slots.some(slot => slot.state === 'pending');

    if (cover.kind === 'image' || (urls && urls.size < 2)) {
        const url = cover.kind === 'image' ? cover.url : [...(urls ?? [])][0] ?? null;
        return (
            <div
                className={cn(
                    'relative size-full overflow-hidden border border-border/80 bg-surface shadow-[0_2px_8px_rgba(12,16,24,0.08)]',
                    isRound ? 'rounded-full' : 'rounded-[14px]',
                    className,
                )}
            >
                {!url && hasPending
                    ? <ArtworkPendingPlaceholder slotState="pending" className="size-full" />
                    : <ImageWithFallback src={url} seed={seed} alt={alt} shape={resolvedShape} />}
            </div>
        );
    }

    return (
        <div
            aria-hidden="true"
            className={cn(
                'relative grid size-full grid-cols-2 grid-rows-2 gap-px overflow-hidden rounded-[14px] border border-border/80 bg-border/60 shadow-[0_2px_8px_rgba(12,16,24,0.08)]',
                className,
            )}
        >
            {cover.slots.map((slot, index) => (
                <CollageSlotTile key={index} slot={slot} index={index} seed={seed} />
            ))}
        </div>
    );
}
