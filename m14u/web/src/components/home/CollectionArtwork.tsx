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
        return <div aria-hidden="true" data-slot-state="pending" className="size-full bg-surface animate-pulse" />;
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
 * - 'collage' (`2x2` row-major tile preserving slot order, nulls, pending, empty, unknown)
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
            <div
                aria-hidden="true"
                className={cn(
                    'size-full bg-surface animate-pulse',
                    isRound ? 'rounded-full' : 'rounded-[14px]',
                    className,
                )}
            />
        );
    }

    if (cover.kind === 'image') {
        return (
            <div
                className={cn(
                    'relative size-full overflow-hidden border border-border/80 bg-surface shadow-[0_2px_8px_rgba(12,16,24,0.08)]',
                    isRound ? 'rounded-full' : 'rounded-[14px]',
                    className,
                )}
            >
                <ImageWithFallback src={cover.url} seed={seed} alt={alt} shape={resolvedShape} />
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
