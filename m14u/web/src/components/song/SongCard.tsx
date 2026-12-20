/**
 * SongCard — Grid card for displaying songs.
 *
 * Reference-matched: Large rounded album art, centered play button on hover,
 * duration badge top-right, title + artist below, "now playing" indicator.
 */

import { useShallow } from 'zustand/react/shallow';
import { usePlayerStore } from '@/stores/playerStore';
import { toTrackItem } from '@/utils/trackMetadata';
import { formatArtistName } from '@/utils/format';
import { Play, Pause, MoreHorizontal, ListPlus, ListEnd, Heart, Trash2 } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useState, useRef, useEffect, useMemo } from 'react';
import { createPortal } from 'react-dom';
import type { Song, TrackItem } from '@/types/music';
import { TrackArtwork } from './TrackArtwork';
import { compactTrackArtworkUrls } from '@/utils/trackArtwork';

interface SongCardProps {
    song: TrackItem | Song;
    index: number;
    onPlay?: () => void;
    onRemoveFromHistory?: () => void;
    onAddToPlaylist?: () => void;
}

export function SongCard({ song, onPlay, onRemoveFromHistory, onAddToPlaylist }: SongCardProps) {
    const track = useMemo(() => toTrackItem(song), [song]);
    const songId = track.id;
    const songTitle = track.name || track.title;
    const songArtist = formatArtistName(track.artist?.name || track.author);
    const songDuration = track.duration;
    
    const [showMenu, setShowMenu] = useState(false);
    const [menuPos, setMenuPos] = useState<{ container: Element; left: number; top?: number; bottom?: number } | null>(null);
    const menuRef = useRef<HTMLDivElement>(null);
    const buttonRef = useRef<HTMLButtonElement>(null);

    const { isCurrentSong, isPlaying, isFavorite } = usePlayerStore(useShallow(s => {
        const current = s.currentSong?.id === songId;
        return {
            isCurrentSong: current,
            isPlaying: current && s.isPlaying,
            isFavorite: showMenu && Boolean(songId) && s.isFavorite(songId),
        };
    }));
    const artworkUrls = useMemo(() => compactTrackArtworkUrls(track, 300), [track]);

    useEffect(() => {
        if (!showMenu) return;

        const handleClickOutside = (e: MouseEvent) => {
            const target = e.target as Node;
            if (
                menuRef.current &&
                !menuRef.current.contains(target) &&
                buttonRef.current &&
                !buttonRef.current.contains(target)
            ) {
                setShowMenu(false);
            }
        };

        const handleKeyDown = (e: KeyboardEvent) => {
            if (e.key === 'Escape') setShowMenu(false);
        };

        const handleScrollOrResize = (e: Event) => {
            if (e.type === 'scroll' && e.target instanceof Node && menuRef.current?.contains(e.target)) {
                return;
            }
            setShowMenu(false);
        };

        document.addEventListener('mousedown', handleClickOutside);
        document.addEventListener('keydown', handleKeyDown);
        window.addEventListener('scroll', handleScrollOrResize, true);
        window.addEventListener('resize', handleScrollOrResize);

        return () => {
            document.removeEventListener('mousedown', handleClickOutside);
            document.removeEventListener('keydown', handleKeyDown);
            window.removeEventListener('scroll', handleScrollOrResize, true);
            window.removeEventListener('resize', handleScrollOrResize);
        };
    }, [showMenu]);

    const toggleMenu = (e: React.MouseEvent) => {
        e.stopPropagation();
        if (showMenu) {
            setShowMenu(false);
            return;
        }
        const button = buttonRef.current;
        if (button) {
            const rect = button.getBoundingClientRect();
            const container = button.closest('[data-home-scroll]') ?? document.body;
            const menuWidth = onRemoveFromHistory ? 224 : 176;
            const margin = 8;
            const left = Math.max(
                margin,
                Math.min(rect.right - menuWidth, window.innerWidth - menuWidth - margin)
            );
            const openAbove = rect.top > 200 || rect.top > window.innerHeight - rect.bottom;
            setMenuPos(
                openAbove
                    ? { container, left, bottom: window.innerHeight - rect.top + 8 }
                    : { container, left, top: rect.bottom + 8 }
            );
        }
        setShowMenu(true);
    };

    const handlePlay = () => {
        if (isCurrentSong) {
            const { isBuffering, togglePlay } = usePlayerStore.getState();
            if (!isBuffering) void togglePlay();
        } else if (onPlay) {
            onPlay();
        } else {
            void usePlayerStore.getState().playSong(track);
        }
    };

    return (
        <div className="group relative flex flex-col rounded-[14px] p-1.5 transition-colors can-hover:hover:bg-card active:bg-card/80">
            {/* Album art container */}
            <div className="relative aspect-square rounded-[14px] overflow-hidden mb-2 bg-surface border border-border/80 shadow-[0_2px_8px_rgba(20,25,35,0.05)]">
                <TrackArtwork seed={songId || songTitle} sources={artworkUrls} className="size-full object-cover" lazy />

                {/* Language badge (when non-licensed catalog track) */}
                {!track.licenseLabel && track.language && (
                    <span
                        className="absolute bottom-2 left-2 max-w-[calc(100%-3.5rem)] truncate rounded bg-[#141923]/80 px-1.5 py-0.5 text-[9px] font-medium text-white capitalize"
                    >
                        {track.language}
                    </span>
                )}

                {/* Duration badge */}
                {!!songDuration && (
                    <span className="absolute top-2 right-2 px-1.5 py-0.5 rounded text-[10px] font-medium bg-[#141923]/80 text-white tabular-nums">
                        {songDuration}
                    </span>
                )}

                {/* Now playing indicator */}
                {isCurrentSong && (
                    <div className="absolute top-2 left-2 flex items-center gap-1 px-1.5 py-0.5 rounded bg-primary text-[10px] font-semibold text-primary-foreground">
                        <NowPlayingBars isPlaying={isPlaying} />
                    </div>
                )}

                {/* Hover/focus overlay with play button */}
                <button
                    type="button"
                    onClick={handlePlay}
                    aria-label={`${isCurrentSong && isPlaying ? 'Pause' : 'Play'} ${songTitle}`}
                    className="absolute inset-0 flex items-center justify-center bg-[#141923]/30 opacity-0 transition-opacity duration-200 can-hover:group-hover:opacity-100 focus-visible:opacity-100"
                >
                    <span
                        className={cn(
                            'inline-flex items-center justify-center size-11 rounded-full shadow-lg transition-colors',
                            isCurrentSong && isPlaying
                                ? 'bg-primary text-primary-foreground'
                                : 'bg-foreground text-background',
                        )}
                    >
                        {isCurrentSong && isPlaying ? (
                            <Pause className="size-[18px]" fill="currentColor" aria-hidden="true" />
                        ) : (
                            <Play className="size-[18px] translate-x-[1px]" fill="currentColor" aria-hidden="true" />
                        )}
                    </span>
                </button>

                {/* Context menu button (always visible on touch devices, hover/focus revealed on desktop) */}
                <button
                    ref={buttonRef}
                    type="button"
                    aria-label={`More actions for ${songTitle}`}
                    aria-expanded={showMenu}
                    onClick={toggleMenu}
                    className={cn(
                        'absolute bottom-2 right-2 inline-flex size-8 items-center justify-center rounded-full bg-[#141923]/78 text-white transition-opacity before:absolute before:-inset-1.5 before:content-[""] hover:bg-[#141923]/95 focus-visible:outline-2 focus-visible:outline-white',
                        showMenu ? 'opacity-100' : 'opacity-100 can-hover:opacity-0 can-hover:group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 touch-only:opacity-100'
                    )}
                >
                    <MoreHorizontal className="size-4" aria-hidden="true" />
                </button>
            </div>

            {/* Context menu (portaled to avoid overflow clipping on cards and shelves) */}
            {showMenu && menuPos && typeof document !== 'undefined' && createPortal(
                <div
                    ref={menuRef}
                    role="menu"
                    style={{
                        left: `${menuPos.left}px`,
                        top: menuPos.top !== undefined ? `${menuPos.top}px` : undefined,
                        bottom: menuPos.bottom !== undefined ? `${menuPos.bottom}px` : undefined,
                    }}
                    className={cn(
                        'fixed rounded-xl bg-popover border border-[var(--border-strong)] shadow-[0_14px_34px_rgba(20,25,35,0.18)] py-1 z-50 animate-fade-in',
                        onRemoveFromHistory ? 'w-64' : 'w-56'
                    )}
                >
                    <div className="border-b border-border/70 px-3 py-2">
                        <p className="text-xs font-semibold leading-snug text-foreground break-words">
                            {songTitle}
                        </p>
                        {songArtist && (
                            <p className="mt-0.5 text-[11px] text-muted-foreground break-words">
                                {songArtist}
                            </p>
                        )}
                    </div>
                    <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => { e.stopPropagation(); handlePlay(); setShowMenu(false); }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-foreground hover:bg-surface-hover transition-colors text-left"
                    >
                        {isCurrentSong && isPlaying ? (
                            <Pause className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        ) : (
                            <Play className="h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
                        )}
                        {isCurrentSong && isPlaying ? 'Pause' : 'Play'}
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                            e.stopPropagation();
                            usePlayerStore.getState().addNext(track);
                            setShowMenu(false);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-foreground hover:bg-surface-hover transition-colors text-left"
                    >
                        <ListPlus className="h-4 w-4 shrink-0 text-muted-foreground" />
                        Play next
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                            e.stopPropagation();
                            usePlayerStore.getState().addToQueue(track);
                            setShowMenu(false);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-foreground hover:bg-surface-hover transition-colors text-left"
                    >
                        <ListEnd className="h-4 w-4 shrink-0 text-muted-foreground" />
                        Add to queue
                    </button>
                    <button
                        type="button"
                        role="menuitem"
                        onClick={(e) => {
                            e.stopPropagation();
                            usePlayerStore.getState().toggleFavorite(track);
                            setShowMenu(false);
                        }}
                        className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-foreground hover:bg-surface-hover transition-colors text-left"
                    >
                        <Heart className={cn('h-4 w-4 shrink-0', isFavorite ? 'fill-primary text-primary' : 'text-muted-foreground')} />
                        {isFavorite ? 'Unfavorite' : 'Favorite'}
                    </button>
                    {onAddToPlaylist && (
                        <button
                            type="button"
                            role="menuitem"
                            onClick={(e) => { e.stopPropagation(); onAddToPlaylist(); setShowMenu(false); }}
                            className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-foreground hover:bg-surface-hover transition-colors text-left"
                        >
                            <ListPlus className="h-4 w-4 shrink-0 text-primary" />
                            Add to playlist
                        </button>
                    )}
                    {onRemoveFromHistory && (
                        <>
                            <div className="my-1 border-t border-border" />
                            <button
                                type="button"
                                role="menuitem"
                                onClick={(e) => { e.stopPropagation(); onRemoveFromHistory(); setShowMenu(false); }}
                                className="w-full flex items-center gap-2.5 px-3 py-2 text-sm text-destructive hover:bg-surface-hover transition-colors text-left"
                            >
                                <Trash2 className="h-4 w-4 shrink-0" />
                                Remove from recently played
                            </button>
                        </>
                    )}
                </div>,
                menuPos.container
            )}

            {/* Text info */}
            <p className="text-[13.5px] font-semibold leading-snug text-foreground line-clamp-2 break-words px-0.5" title={songTitle}>
                {songTitle}
            </p>
            <p className="text-[12px] text-muted-foreground line-clamp-1 mt-0.5 px-0.5" title={songArtist}>
                {songArtist}
            </p>
            {track.licenseLabel && (
                <div className="mt-1 px-0.5">
                    {track.licenseUrl ? (
                        <a
                            href={track.licenseUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            onClick={(e) => e.stopPropagation()}
                            title={track.licenseLabel}
                            className="inline-flex max-w-full items-center rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400 hover:underline"
                        >
                            <span className="truncate">{track.licenseLabel}</span>
                        </a>
                    ) : (
                        <span
                            title={track.licenseLabel}
                            className="inline-flex max-w-full items-center rounded-md bg-emerald-500/10 px-1.5 py-0.5 text-[10.5px] font-medium text-emerald-700 dark:text-emerald-400"
                        >
                            <span className="truncate">{track.licenseLabel}</span>
                        </span>
                    )}
                </div>
            )}
        </div>
    );
}

/** Animated now-playing bars */
function NowPlayingBars({ isPlaying }: { isPlaying: boolean }) {
    return (
        <div className="flex items-end gap-[2px] h-3">
            {[0, 1, 2].map(i => (
                <div
                    key={i}
                    className={cn(
                        'w-[3px] rounded-full bg-primary-foreground transition-all',
                        isPlaying ? 'animate-now-playing' : 'h-1'
                    )}
                    style={{
                        animationDelay: `${i * 0.15}s`,
                        height: isPlaying ? undefined : '4px',
                    }}
                />
            ))}
        </div>
    );
}
