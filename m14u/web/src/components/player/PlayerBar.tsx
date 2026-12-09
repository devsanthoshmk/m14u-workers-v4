/**
 * PlayerBar — Persistent audio bar in Mineral Paper & Mineral Obsidian studio chrome.
 * Desktop: seamless full-width studio bar with top-edge Signal Amber scrubber and Lyrics / Up next toggles.
 * Mobile: compact inset floating card positioned above the floating MobileNav without overlap.
 */

import { PlaybackError } from './PlaybackError';
import { SlowLoadingNotice } from './SlowLoadingNotice';
import { TrackArtwork } from '@/components/song/TrackArtwork';
import { Button } from '@/components/ui/button';
import { useNavigate } from 'react-router-dom';
import { usePlayerStore } from '@/stores/playerStore';
import { useUIStore } from '@/stores/uiStore';
import { formatDuration } from '@/utils/format';
import { compactTrackArtworkUrls } from '@/utils/trackArtwork';
import { PlayerControls } from './PlayerControls';
import { VolumeControl } from './VolumeControl';
import { SleepTimerButton } from './SleepTimer';
import * as Slider from '@radix-ui/react-slider';
import {
    ListMusic,
    Mic2,
    Heart,
    ChevronUp,
    Loader2,
    Maximize2,
    Play,
    Pause,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useState, useCallback } from 'react';
import type { TrackItem } from '@/types/music';

export function PlayerBar() {
    const navigate = useNavigate();

    const currentSong = usePlayerStore(s => s.currentSong);
    const isPlaying = usePlayerStore(s => s.isPlaying);
    const isBuffering = usePlayerStore(s => s.isBuffering);
    const currentTime = usePlayerStore(s => s.currentTime);
    const duration = usePlayerStore(s => s.duration);
    const toggleFavorite = usePlayerStore(s => s.toggleFavorite);
    const togglePlay = usePlayerStore(s => s.togglePlay);
    const seek = usePlayerStore(s => s.seek);
    usePlayerStore(s => s.favorites);
    const queue = usePlayerStore(s => s.queue);

    const toggleQueue = useUIStore(s => s.toggleQueue);
    const toggleLyrics = useUIStore(s => s.toggleLyrics);
    const isQueueOpen = useUIStore(s => s.isQueueOpen);
    const isLyricsOpen = useUIStore(s => s.isLyricsOpen);

    const [isSeeking, setIsSeeking] = useState(false);
    const [seekValue, setSeekValue] = useState(0);

    const handleValueChange = useCallback((value: number[]) => {
        setIsSeeking(true);
        setSeekValue(value[0]);
    }, []);

    const handleValueCommit = useCallback((value: number[]) => {
        seek(value[0]);
        setIsSeeking(false);
    }, [seek]);

    if (!currentSong) return null;

    const songId = currentSong.id;
    const songTitle = currentSong.name || currentSong.title;
    const songArtist = currentSong.artist?.name || currentSong.author;
    const artwork = compactTrackArtworkUrls(currentSong, 120);
    const isFavorite = songId ? usePlayerStore.getState().isFavorite(songId) : false;

    const displayTime = isSeeking ? seekValue : currentTime;
    const progressPercent = duration > 0 ? Math.min(100, Math.max(0, (displayTime / duration) * 100)) : 0;

    return (
        <div
            className="pointer-events-auto shrink-0 relative z-30 mx-auto mb-2 w-[calc(100%-24px)] max-w-[456px] rounded-2xl border border-[var(--border-strong)] bg-card shadow-[0_6px_18px_rgba(20,25,35,0.08)] md:mx-0 md:mb-0 md:w-full md:max-w-none md:rounded-none md:border-0 md:bg-[hsl(var(--player-bg)/0.95)] md:backdrop-blur-md md:shadow-none min-[390px]:mb-2.5 min-[390px]:w-[calc(100%-32px)] animate-slide-up"
        >
            <SlowLoadingNotice variant="bar" />

            {/* Full-width seekbar along top edge (desktop) */}
            <div className="hidden md:block px-0 relative mt-[-4px]">
                <Slider.Root
                    className="relative flex items-center w-full h-[14px] touch-only:h-[22px] cursor-pointer select-none touch-none group"
                    value={[displayTime]}
                    max={duration || 1}
                    step={0.1}
                    aria-label="Seek track position"
                    onValueChange={handleValueChange}
                    onValueCommit={handleValueCommit}
                >
                    <Slider.Track className="relative h-[3px] can-hover:group-hover:h-[5px] touch-only:h-[4px] transition-all w-full bg-[var(--progress-track)]">
                        <Slider.Range className="absolute h-full bg-[var(--progress-accent)]" />
                    </Slider.Track>
                    <Slider.Thumb
                        aria-label="Current progress"
                        className="block h-3.5 w-3.5 rounded-full bg-card border-2 border-[var(--progress-accent)] opacity-100 can-hover:opacity-0 can-hover:group-hover:opacity-100 touch-only:opacity-100 transition-opacity shadow-sm focus-visible:opacity-100 focus:opacity-100 focus:outline-none"
                    />
                </Slider.Root>
            </div>

            {/* Micro progress line along top inside edge on mobile */}
            <div className="md:hidden mx-3.5 mt-1 h-[2.5px] rounded-full bg-[var(--progress-track)] overflow-hidden">
                <div
                    className="h-full bg-[var(--progress-accent)] transition-all duration-150"
                    style={{ width: `${progressPercent}%` }}
                />
            </div>

            {/* Controls row */}
            <div className="flex min-w-0 items-center h-[56px] md:h-[72px] px-2.5 md:px-4 lg:px-5 gap-2 md:gap-3 lg:gap-4">
                {/* Left: Album art + song info */}
                <div className="flex min-w-0 flex-1 md:flex-none md:w-[196px] lg:w-[252px] xl:w-[290px] items-center gap-2.5 md:gap-3">
                    <button
                        type="button"
                        onClick={() => navigate('/now-playing')}
                        className="group/art relative size-[38px] md:size-[44px] shrink-0 rounded-[9px] overflow-hidden border border-border/70 bg-surface text-left focus-visible:outline-2 focus-visible:outline-primary"
                        aria-label="Open full screen now playing"
                    >
                        <TrackArtwork
                            seed={songId || songTitle}
                            sources={artwork}
                            className="size-full object-cover transition-transform duration-300 group-hover/art:scale-105"
                        />

                        {isPlaying && !isBuffering && (
                            <div className="absolute inset-0 bg-[#141923]/45 flex items-center justify-center gap-0.5 opacity-0 can-hover:group-hover/art:opacity-100 transition-opacity">
                                <span className="w-0.5 h-3 bg-white animate-now-playing" style={{ animationDelay: '0ms' }} />
                                <span className="w-0.5 h-4 bg-white animate-now-playing" style={{ animationDelay: '200ms' }} />
                                <span className="w-0.5 h-2 bg-white animate-now-playing" style={{ animationDelay: '400ms' }} />
                            </div>
                        )}

                        {isBuffering && (
                            <div className="absolute inset-0 flex items-center justify-center bg-[#141923]/55">
                                <Loader2 className="size-4 animate-spin text-white" aria-hidden="true" />
                            </div>
                        )}
                    </button>

                    <div className="min-w-0 flex-1">
                        <button
                            type="button"
                            onClick={() => navigate('/now-playing')}
                            className="text-left w-full group/info block rounded focus-visible:outline-2 focus-visible:outline-primary"
                        >
                            <p className="text-[13px] md:text-sm font-bold text-foreground line-clamp-1 group-hover/info:text-primary transition-colors">
                                {songTitle}
                            </p>
                            <p className="text-[11.5px] md:text-xs text-muted-foreground line-clamp-1 mt-0.5">
                                {songArtist}
                            </p>
                        </button>
                    </div>

                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={(e) => { e.stopPropagation(); toggleFavorite(currentSong as TrackItem); }}
                        aria-label={isFavorite ? 'Remove from favorites' : 'Add to favorites'}
                        aria-pressed={isFavorite}
                        className="hidden md:inline-flex shrink-0 rounded-full"
                    >
                        <Heart className={cn('size-4', isFavorite && 'fill-[var(--progress-accent)] text-[var(--progress-accent)]')} aria-hidden="true" />
                    </Button>
                </div>

                {/* Center: Time + Controls (Desktop) */}
                <div className="hidden md:flex flex-1 min-w-0 items-center justify-center gap-3 lg:gap-4">
                    <span className="hidden lg:inline-block text-[11.5px] font-mono text-muted-foreground tabular-nums w-12 text-right">
                        {formatDuration(displayTime)}
                    </span>
                    <PlayerControls layout="compact" />
                    <span className="hidden lg:inline-block text-[11.5px] font-mono text-muted-foreground tabular-nums w-12">
                        {formatDuration(duration)}
                    </span>
                </div>

                {/* Mobile controls (Heart + Play/Pause + Expand) */}
                <div className="flex shrink-0 items-center gap-1 md:hidden">
                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={(e) => { e.stopPropagation(); toggleFavorite(currentSong as TrackItem); }}
                        aria-label="Favorite"
                        aria-pressed={isFavorite}
                        className="rounded-full active:scale-95"
                    >
                        <Heart className={cn('size-[18px]', isFavorite && 'fill-[var(--progress-accent)] text-[var(--progress-accent)]')} aria-hidden="true" />
                    </Button>

                    <Button
                        type="button"
                        size="icon"
                        onClick={(e) => { e.stopPropagation(); togglePlay(); }}
                        aria-label={isPlaying ? 'Pause' : 'Play'}
                        aria-busy={isBuffering}
                        className="rounded-full bg-foreground text-background hover:bg-primary hover:text-primary-foreground active:scale-90 shadow-none"
                    >
                        {isBuffering ? (
                            <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                        ) : isPlaying ? (
                            <Pause className="size-4" fill="currentColor" aria-hidden="true" />
                        ) : (
                            <Play className="size-4 translate-x-[1px]" fill="currentColor" aria-hidden="true" />
                        )}
                    </Button>

                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => navigate('/now-playing')}
                        aria-label="Expand player"
                        className="size-8 rounded-full"
                    >
                        <ChevronUp className="size-[18px]" aria-hidden="true" />
                    </Button>
                </div>

                {/* Right: Volume + Lyrics / Up next panel toggles + Sleep + Fullscreen (Desktop) */}
                <div className="hidden md:flex items-center gap-0.5 lg:gap-1 shrink-0">
                    <VolumeControl />

                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={toggleLyrics}
                        className={cn(
                            'rounded-full',
                            isLyricsOpen && 'bg-[var(--brand-soft)] text-[var(--brand-ink)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-ink)]',
                        )}
                        title="Lyrics (L)"
                        aria-label="Lyrics"
                        aria-pressed={isLyricsOpen}
                    >
                        <Mic2 className="size-4" aria-hidden="true" />
                    </Button>

                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={toggleQueue}
                        className={cn(
                            'relative rounded-full',
                            isQueueOpen && 'bg-[var(--brand-soft)] text-[var(--brand-ink)] hover:bg-[var(--brand-soft)] hover:text-[var(--brand-ink)]',
                        )}
                        title="Up next (Q)"
                        aria-label="Up next"
                        aria-pressed={isQueueOpen}
                    >
                        <ListMusic className="size-4" aria-hidden="true" />
                        {queue.length > 0 && (
                            <span className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[var(--progress-accent)]" />
                        )}
                    </Button>

                    <SleepTimerButton />

                    <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        onClick={() => navigate('/now-playing')}
                        className="rounded-full"
                        title="Expand to Fullscreen"
                        aria-label="Expand to Fullscreen"
                    >
                        <Maximize2 className="size-4" aria-hidden="true" />
                    </Button>
                </div>
            </div>

            <PlaybackError />
        </div>
    );
}
