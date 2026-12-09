/**
 * HistoryPanel — Recently played track list for the collapsible right panel.
 */

import { useMemo } from 'react';
import { Clock, Play, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { usePlayerStore } from '@/stores/playerStore';
import { useUIStore } from '@/stores/uiStore';
import { matchesCatalog, useCatalogStore } from '@/stores/catalogStore';
import { playCatalogSelection } from '@/services/catalogPlayback';
import { TrackArtwork } from '@/components/song/TrackArtwork';
import { compactTrackArtworkUrls } from '@/utils/trackArtwork';
import { cn } from '@/lib/utils';

export function HistoryPanel({
    embedded = false,
}: {
    embedded?: boolean;
}) {
    const history = usePlayerStore(s => s.listeningHistory);
    const currentSongId = usePlayerStore(s => s.currentSong?.id);
    const removeFromHistory = usePlayerStore(s => s.removeFromHistory);
    const setHistoryOpen = useUIStore(s => s.setHistoryOpen);
    const provider = useCatalogStore(s => s.provider);

    const recent = useMemo(
        () => history.filter(({ song }) => matchesCatalog(provider, song.id)),
        [history, provider],
    );
    const songs = useMemo(() => recent.map(entry => entry.song), [recent]);

    return (
        <div className="flex h-full min-h-0 w-full min-w-0 flex-col bg-transparent">
            {!embedded && (
                <header className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-4 py-3">
                    <div>
                        <h2 className="font-heading text-base font-bold tracking-tight text-foreground">History</h2>
                        <p className="text-xs text-muted-foreground">
                            {recent.length} {recent.length === 1 ? 'track' : 'tracks'}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={() => setHistoryOpen(false)}
                        aria-label="Close history"
                        className="inline-flex size-9 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-hover hover:text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-primary"
                    >
                        <X className="size-4" aria-hidden="true" />
                    </button>
                </header>
            )}

            <div className="min-h-0 flex-1 overflow-y-auto scrollbar-thin px-3 py-3">
                {recent.length === 0 ? (
                    <div className="rounded-xl border border-border bg-background p-4">
                        <Clock className="mb-2.5 size-5 text-primary" aria-hidden="true" />
                        <p className="font-heading text-sm font-semibold text-foreground">No listening history yet</p>
                        <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                            Tracks you play past five seconds appear here for quick replay.
                        </p>
                        <Link
                            to="/search"
                            onClick={() => setHistoryOpen(false)}
                            className="mt-2.5 inline-flex min-h-9 items-center rounded text-xs font-semibold text-primary hover:underline"
                        >
                            Explore music
                        </Link>
                    </div>
                ) : (
                    <div className="flex flex-col gap-1.5">
                        {recent.map(({ song }, index) => {
                            const title = song.name || song.title || 'Untitled track';
                            const artist = song.artist?.name || song.author || 'Unknown artist';
                            const isCurrent = currentSongId === song.id;

                            return (
                                <div
                                    key={`${song.id}-${index}`}
                                    className={cn(
                                        'group flex min-w-0 items-center gap-2.5 rounded-lg border px-2 py-1.5 transition-colors',
                                        isCurrent
                                            ? 'border-primary/25 bg-[var(--brand-soft)]'
                                            : 'border-transparent hover:bg-surface-hover',
                                    )}
                                >
                                    <button
                                        type="button"
                                        onClick={() => void playCatalogSelection(songs, index)}
                                        aria-label={`Play ${title} by ${artist}`}
                                        className="flex min-w-0 flex-1 items-center gap-2.5 text-left rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                                    >
                                        <div className="relative size-10 shrink-0 overflow-hidden rounded-md border border-border bg-surface">
                                            <TrackArtwork
                                                seed={song.id || title}
                                                sources={compactTrackArtworkUrls(song, 80)}
                                                className="size-full object-cover"
                                            />
                                            <span
                                                aria-hidden="true"
                                                className="absolute inset-0 flex items-center justify-center bg-[#141923]/45 text-white opacity-0 transition-opacity can-hover:group-hover:opacity-100"
                                            >
                                                <Play className="size-3.5" fill="currentColor" />
                                            </span>
                                        </div>
                                        <div className="min-w-0 flex-1">
                                            <span
                                                className={cn(
                                                    'block truncate text-[13px] font-semibold',
                                                    isCurrent ? 'text-[var(--brand-ink)]' : 'text-foreground',
                                                )}
                                            >
                                                {title}
                                            </span>
                                            <span className="block truncate text-[11.5px] text-muted-foreground">
                                                {artist}
                                            </span>
                                        </div>
                                    </button>
                                    {song.duration && (
                                        <span className="shrink-0 text-[11.5px] tabular-nums text-muted-foreground">
                                            {song.duration}
                                        </span>
                                    )}
                                    <button
                                        type="button"
                                        onClick={() => removeFromHistory(song.id)}
                                        aria-label={`Remove ${title} from history`}
                                        title="Remove from history"
                                        className="inline-flex size-8 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-surface hover:text-foreground transition-colors focus-visible:outline-2 focus-visible:outline-primary"
                                    >
                                        <X className="size-3.5" aria-hidden="true" />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </div>
    );
}
