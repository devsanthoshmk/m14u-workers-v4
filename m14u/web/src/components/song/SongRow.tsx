/**
 * SongRow — Horizontal list row for search results and queue lists.
 * Compact layout with thumbnail, title, artist, duration and action buttons.
 */

import { Play, Plus, Heart, ListPlus, MoreHorizontal } from 'lucide-react';
import { usePlayerStore } from '@/stores/playerStore';
import { compactTrackArtworkUrls } from '@/utils/trackArtwork';
import { toTrackItem } from '@/utils/trackMetadata';
import { formatArtistName } from '@/utils/format';
import { cn } from '@/lib/utils';
import type { Song, TrackItem } from '@/types/music';
import { useState, useRef, useEffect } from 'react';
import { TrackArtwork } from './TrackArtwork';

interface SongRowProps {
    song: TrackItem | Song;
    index?: number;
    showIndex?: boolean;
    onPlay?: () => void;
}

export function SongRow({ song, index = 0, showIndex = false, onPlay }: SongRowProps) {
    const track = toTrackItem(song);
    const songId = track.id;
    const songTitle = track.name || track.title;
    const songArtist = formatArtistName(track.artist?.name || track.author);
    const songAlbum = track.album?.name;
    const songDuration = track.duration;
    
    const playSong = usePlayerStore(s => s.playSong);
    const addToQueue = usePlayerStore(s => s.addToQueue);
    const addNext = usePlayerStore(s => s.addNext);
    const toggleFavorite = usePlayerStore(s => s.toggleFavorite);
    const isFavorite = usePlayerStore(s => songId ? s.isFavorite(songId) : false);
    const currentSong = usePlayerStore(s => s.currentSong);
    const isPlaying = usePlayerStore(s => s.isPlaying);
    const currentSongId = currentSong?.id;
    const isCurrentSong = currentSongId === songId;

    const [showMenu, setShowMenu] = useState(false);
    const menuRef = useRef<HTMLDivElement>(null);
    const artwork = compactTrackArtworkUrls(track, 60);

    useEffect(() => {
        const handleClick = (e: MouseEvent) => {
            if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
                setShowMenu(false);
            }
        };
        if (showMenu) document.addEventListener('mousedown', handleClick);
        return () => document.removeEventListener('mousedown', handleClick);
    }, [showMenu]);

    const handlePlay = () => {
        if (onPlay) {
            onPlay();
        } else {
            playSong(track);
        }
    };

    return (
        <div
            className={cn(
                'group flex items-center gap-2 rounded-lg px-2 py-2 transition-colors can-hover:hover:bg-surface-hover active:bg-surface-hover/80 sm:gap-3 sm:px-3',
                isCurrentSong && 'bg-primary/5'
            )}
        >
            <button type="button" onClick={handlePlay} aria-label={`Play ${songTitle}`} className="flex min-h-11 min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-2 focus-visible:outline-offset-2 sm:gap-3">
            {/* Index / play icon */}
            {showIndex && (
                <div className="w-6 text-center text-sm text-muted-foreground">
                    <span className="can-hover:group-hover:hidden">
                        {isCurrentSong && isPlaying ? (
                            <span className="flex justify-center gap-0.5">
                                <span className="w-0.5 h-3 bg-primary rounded-full animate-bounce" style={{ animationDelay: '0ms' }} />
                                <span className="w-0.5 h-3 bg-primary rounded-full animate-bounce" style={{ animationDelay: '150ms' }} />
                                <span className="w-0.5 h-3 bg-primary rounded-full animate-bounce" style={{ animationDelay: '300ms' }} />
                            </span>
                        ) : (
                            index + 1
                        )}
                    </span>
                    <Play className="h-4 w-4 hidden can-hover:group-hover:block mx-auto text-foreground" fill="currentColor" />
                </div>
            )}

            {/* Thumbnail */}
            <div className="h-10 w-10 shrink-0 rounded overflow-hidden bg-muted">
                <TrackArtwork seed={songId || songTitle} sources={artwork} className="size-full object-cover" lazy />
            </div>

            {/* Song info */}
            <div className="flex-1 min-w-0">
                <p className={cn('text-sm font-medium line-clamp-1', isCurrentSong ? 'text-primary' : 'text-foreground')}>
                    {songTitle}
                </p>
                <p className="text-xs text-muted-foreground line-clamp-1">
                    {songArtist}
                    {songAlbum && ` · ${songAlbum}`}
                </p>
            </div>
            </button>

            {/* Favorite button */}
            <button
                type="button"
                aria-label={`Favorite ${songTitle}`}
                aria-pressed={isFavorite}
                onClick={(e) => {
                    e.stopPropagation();
                    toggleFavorite(track);
                }}
                className={cn(
                    'grid size-10 shrink-0 place-items-center rounded-full text-muted-foreground hover:bg-surface focus-visible:outline-2 sm:size-11',
                    isFavorite && 'opacity-100 text-primary'
                )}
            >
                <Heart className={cn('h-4 w-4', isFavorite && 'fill-primary')} />
            </button>

            {/* Duration */}
            <span className="text-xs text-muted-foreground tabular-nums w-10 text-right hidden sm:block">
                {songDuration}
            </span>

            {/* More menu */}
            <div className="relative" ref={menuRef}>
                <button
                    type="button"
                    aria-label={`More actions for ${songTitle}`}
                    aria-expanded={showMenu}
                    onClick={(e) => {
                        e.stopPropagation();
                        setShowMenu(!showMenu);
                    }}
                    className="grid size-10 place-items-center rounded-full text-muted-foreground hover:bg-surface hover:text-foreground focus-visible:outline-2 sm:size-11"
                >
                    <MoreHorizontal className="h-4 w-4" />
                </button>

                {showMenu && (
                    <div role="menu" className="absolute right-0 top-full mt-1 w-56 rounded-xl bg-popover border border-[var(--border-strong)] shadow-xl p-1 z-50 animate-fade-in">
                        <div className="border-b border-border/70 px-2.5 py-2 mb-1">
                            <p className="text-xs font-semibold leading-snug text-foreground break-words">{songTitle}</p>
                            {songArtist && <p className="mt-0.5 text-[11px] text-muted-foreground break-words">{songArtist}</p>}
                        </div>
                        <button
                            type="button"
                            role="menuitem"
                            onClick={(e) => { e.stopPropagation(); addNext(track); setShowMenu(false); }}
                            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm hover:bg-surface-hover transition-colors text-left"
                        >
                            <ListPlus className="h-4 w-4 text-muted-foreground" /> Play next
                        </button>
                        <button
                            type="button"
                            role="menuitem"
                            onClick={(e) => { e.stopPropagation(); addToQueue(track); setShowMenu(false); }}
                            className="w-full flex items-center gap-2 px-3 py-2 rounded-lg text-sm hover:bg-surface-hover transition-colors text-left"
                        >
                            <Plus className="h-4 w-4 text-muted-foreground" /> Add to queue
                        </button>
                    </div>
                )}
            </div>
        </div>
    );
}
