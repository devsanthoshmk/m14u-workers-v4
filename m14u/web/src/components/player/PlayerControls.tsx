/**
 * PlayerControls — Tactile and compact playback transport controls.
 * Built on shared Button primitives and lucide-react icons for consistent alignment.
 */

import { Button } from '@/components/ui/button';
import { usePlayerStore } from '@/stores/playerStore';
import { Shuffle, SkipBack, SkipForward, Repeat, Repeat1, Loader2, Play, Pause } from 'lucide-react';
import { cn } from '@/lib/utils';
import type { RepeatMode } from '@/types/player';

export function PlayerControls({
    layout = 'compact',
}: {
    layout?: 'compact' | 'full' | 'tactile';
} = {}) {
    const isPlaying = usePlayerStore(s => s.isPlaying);
    const isBuffering = usePlayerStore(s => s.isBuffering);
    const isShuffled = usePlayerStore(s => s.isShuffled);
    const repeatMode = usePlayerStore(s => s.repeatMode);
    const togglePlay = usePlayerStore(s => s.togglePlay);
    const next = usePlayerStore(s => s.next);
    const previous = usePlayerStore(s => s.previous);
    const toggleShuffle = usePlayerStore(s => s.toggleShuffle);
    const setRepeatMode = usePlayerStore(s => s.setRepeatMode);

    const cycleRepeat = () => {
        const modes: RepeatMode[] = ['off', 'all', 'one'];
        const currentIndex = modes.indexOf(repeatMode);
        setRepeatMode(modes[(currentIndex + 1) % modes.length]);
    };

    const RepeatIcon = repeatMode === 'one' ? Repeat1 : Repeat;
    const repeatLabel = { off: 'Off', all: 'All tracks', one: 'One track' }[repeatMode];
    const playLabel = isPlaying ? 'Pause' : 'Play';

    if (layout === 'tactile') {
        return (
            <div
                role="group"
                aria-label="Playback controls"
                className="flex items-center justify-between w-full max-w-sm mx-auto select-none gap-2 sm:gap-3"
            >
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={toggleShuffle}
                    className={cn(
                        'relative size-10 rounded-full',
                        isShuffled && 'text-primary hover:text-primary',
                    )}
                    title={isShuffled ? 'Shuffle on' : 'Shuffle off'}
                    aria-label="Shuffle"
                    aria-pressed={isShuffled}
                >
                    <Shuffle className="size-[18px]" aria-hidden="true" />
                    {isShuffled && (
                        <span className="absolute bottom-1 size-1 rounded-full bg-primary" />
                    )}
                </Button>

                <Button
                    type="button"
                    variant="outline"
                    onClick={previous}
                    className="flex-1 h-14 sm:h-16 max-w-[88px] rounded-2xl active:scale-95"
                    title="Previous track"
                    aria-label="Previous track"
                >
                    <SkipBack className="size-6" fill="currentColor" aria-hidden="true" />
                </Button>

                <Button
                    type="button"
                    onClick={togglePlay}
                    className="flex-1 h-14 sm:h-16 max-w-[110px] rounded-2xl bg-foreground text-background hover:bg-primary hover:text-primary-foreground shadow-md hover:scale-[1.03] active:scale-95 transition-all duration-150"
                    title={playLabel}
                    aria-label={playLabel}
                    aria-busy={isBuffering}
                >
                    {isBuffering ? (
                        <Loader2 className="size-7 animate-spin" aria-hidden="true" />
                    ) : isPlaying ? (
                        <Pause className="size-6" fill="currentColor" aria-hidden="true" />
                    ) : (
                        <Play className="size-6 translate-x-[1px]" fill="currentColor" aria-hidden="true" />
                    )}
                </Button>

                <Button
                    type="button"
                    variant="outline"
                    onClick={next}
                    className="flex-1 h-14 sm:h-16 max-w-[88px] rounded-2xl active:scale-95"
                    title="Next track"
                    aria-label="Next track"
                >
                    <SkipForward className="size-6" fill="currentColor" aria-hidden="true" />
                </Button>

                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    onClick={cycleRepeat}
                    className={cn(
                        'relative size-10 rounded-full',
                        repeatMode !== 'off' && 'text-primary hover:text-primary',
                    )}
                    title={`Repeat: ${repeatLabel}`}
                    aria-label={`Repeat: ${repeatLabel}`}
                >
                    <RepeatIcon className="size-[18px]" aria-hidden="true" />
                    {repeatMode !== 'off' && (
                        <span className="absolute bottom-1 size-1 rounded-full bg-primary" />
                    )}
                </Button>
            </div>
        );
    }

    const full = layout === 'full';

    return (
        <div
            role="group"
            aria-label="Playback controls"
            className={cn(
                'flex items-center select-none',
                full ? 'justify-between w-full max-w-[320px] mx-auto gap-2' : 'gap-1.5 lg:gap-2.5',
            )}
        >
            <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={toggleShuffle}
                className={cn(
                    'relative shrink-0 rounded-full',
                    full ? 'size-11' : 'size-8',
                    isShuffled && 'text-primary hover:text-primary',
                )}
                title={isShuffled ? 'Shuffle on' : 'Shuffle off'}
                aria-label="Shuffle"
                aria-pressed={isShuffled}
            >
                <Shuffle className={full ? 'size-5' : 'size-4'} aria-hidden="true" />
                {isShuffled && (
                    <span className="absolute bottom-1 size-1 rounded-full bg-primary" />
                )}
            </Button>

            <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={previous}
                className={cn(
                    'shrink-0 rounded-full active:scale-95 shadow-none',
                    full ? 'size-12' : 'size-9',
                )}
                title="Previous track"
                aria-label="Previous track"
            >
                <SkipBack className={full ? 'size-5' : 'size-4'} fill="currentColor" aria-hidden="true" />
            </Button>

            <Button
                type="button"
                size="icon"
                onClick={togglePlay}
                className={cn(
                    'relative shrink-0 rounded-full bg-foreground text-background hover:bg-primary hover:text-primary-foreground active:scale-95 shadow-none transition-all duration-150',
                    full ? 'size-16 shadow-md' : 'size-10',
                )}
                title={playLabel}
                aria-label={playLabel}
                aria-busy={isBuffering}
            >
                {isBuffering ? (
                    <Loader2 className={cn('motion-safe:animate-spin', full ? 'size-7' : 'size-5')} aria-hidden="true" />
                ) : isPlaying ? (
                    <Pause className={full ? 'size-6' : 'size-[18px]'} fill="currentColor" aria-hidden="true" />
                ) : (
                    <Play className={cn('translate-x-[1px]', full ? 'size-6' : 'size-[18px]')} fill="currentColor" aria-hidden="true" />
                )}
            </Button>

            <Button
                type="button"
                variant="outline"
                size="icon"
                onClick={next}
                className={cn(
                    'shrink-0 rounded-full active:scale-95 shadow-none',
                    full ? 'size-12' : 'size-9',
                )}
                title="Next track"
                aria-label="Next track"
            >
                <SkipForward className={full ? 'size-5' : 'size-4'} fill="currentColor" aria-hidden="true" />
            </Button>

            <Button
                type="button"
                variant="ghost"
                size="icon"
                onClick={cycleRepeat}
                className={cn(
                    'relative shrink-0 rounded-full',
                    full ? 'size-11' : 'size-8',
                    repeatMode !== 'off' && 'text-primary hover:text-primary',
                )}
                title={`Repeat: ${repeatLabel}`}
                aria-label={`Repeat: ${repeatLabel}`}
            >
                <RepeatIcon className={full ? 'size-5' : 'size-4'} aria-hidden="true" />
                {repeatMode !== 'off' && (
                    <span className="absolute bottom-1 size-1 rounded-full bg-primary" />
                )}
            </Button>
        </div>
    );
}
