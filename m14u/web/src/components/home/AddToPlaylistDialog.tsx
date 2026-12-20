import { useEffect, useRef, useState, type FormEvent } from 'react';
import { AlertCircle, ListPlus, Loader2, Plus, X } from 'lucide-react';
import { cn } from '@/lib/utils';
import { useDismissOnBack } from '@/hooks/useDismissOnBack';
import type { ImportSource, PlaylistImportResult, RequestContext, Result, UserPlaylist } from '@/services/music';

interface AddToPlaylistDialogProps {
    target: { source: ImportSource; label: string } | null;
    userPlaylists: UserPlaylist[];
    onClose: () => void;
    onCreatePlaylist: (name: string) => Promise<Result<UserPlaylist>>;
    onImportInto: (id: string, source: ImportSource, context?: RequestContext) => Promise<PlaylistImportResult>;
    onOpenPlaylist: (id: string) => void;
}

export function AddToPlaylistDialog(props: AddToPlaylistDialogProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const { target, onClose } = props;

    useDismissOnBack(Boolean(target), onClose);

    useEffect(() => {
        const element = dialogRef.current;
        if (!element) return;
        if (target && !element.open) {
            element.showModal();
        } else if (!target && element.open) {
            element.close();
        }
    }, [target]);

    if (!target) return null;

    const targetKey = `${target.source.provider}:${target.source.kind}:${target.source.id}`;

    return (
        <dialog
            ref={dialogRef}
            onCancel={(event) => {
                event.preventDefault();
                onClose();
            }}
            onClick={(event) => {
                if (event.target === dialogRef.current) onClose();
            }}
            aria-labelledby="add-to-playlist-title"
            className="mx-auto mt-6 mb-auto sm:mt-[min(14dvh,6rem)] max-h-[calc(100dvh-3rem)] w-[calc(100%-1.5rem)] max-w-md overflow-y-auto rounded-2xl border border-[var(--border-strong)] bg-card p-4 sm:p-5 text-foreground shadow-[0_18px_42px_rgba(8,12,20,0.28)] backdrop:bg-[#0c1018]/60"
        >
            <AddToPlaylistBody key={targetKey} {...props} target={target} />
        </dialog>
    );
}

function AddToPlaylistBody({
    target,
    userPlaylists,
    onClose,
    onCreatePlaylist,
    onImportInto,
    onOpenPlaylist,
}: Omit<AddToPlaylistDialogProps, 'target'> & { target: { source: ImportSource; label: string } }) {
    const controllerRef = useRef<AbortController | null>(null);
    const [newName, setNewName] = useState('');
    const [busy, setBusy] = useState(false);
    const [feedback, setFeedback] = useState<{ kind: 'error' | 'success'; text: string; playlistId?: string } | null>(null);

    useEffect(() => () => {
        controllerRef.current?.abort();
    }, []);

    const handleImport = async (playlistId: string, playlistName: string) => {
        controllerRef.current?.abort();
        const controller = new AbortController();
        controllerRef.current = controller;
        setBusy(true);
        setFeedback(null);
        try {
            const result = await onImportInto(playlistId, target.source, { signal: controller.signal });
            if (controller.signal.aborted) {
                setFeedback({ kind: 'error', text: 'Import cancelled.' });
                return;
            }
            if (!result.ok) {
                setFeedback({ kind: 'error', text: result.error.message });
                return;
            }
            const { added, skipped } = result.data;
            setFeedback({
                kind: 'success',
                playlistId: result.data.playlist.id,
                text: skipped > 0
                    ? `Already in “${playlistName}”.`
                    : `Added ${added} track to “${playlistName}”.`,
            });
        } finally {
            if (controllerRef.current === controller) {
                controllerRef.current = null;
                setBusy(false);
            }
        }
    };

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault();
        const trimmed = newName.trim();
        if (!trimmed) return;
        setBusy(true);
        setFeedback(null);
        try {
            const created = await onCreatePlaylist(trimmed);
            if (!created.ok) {
                setFeedback({ kind: 'error', text: created.error.message });
                setBusy(false);
                return;
            }
            setNewName('');
            await handleImport(created.data.id, created.data.name);
        } catch {
            setBusy(false);
        }
    };

    return (
        <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 border-b border-border pb-3">
                <div className="min-w-0">
                    <h2 id="add-to-playlist-title" className="font-heading text-base sm:text-lg font-bold flex items-center gap-2">
                        <ListPlus className="size-4 text-primary shrink-0" aria-hidden="true" />
                        <span>Save to playlist</span>
                    </h2>
                    <p className="mt-0.5 truncate text-xs text-muted-foreground">{target.label}</p>
                </div>
                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close save to playlist"
                    className="inline-flex size-8 items-center justify-center rounded-full border border-border text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                >
                    <X className="size-4" aria-hidden="true" />
                </button>
            </div>

            {feedback && (
                <div
                    role="status"
                    className={cn(
                        'flex items-start justify-between gap-2 rounded-xl border px-3 py-2 text-xs',
                        feedback.kind === 'success'
                            ? 'border-emerald-600/30 bg-emerald-500/10 text-foreground'
                            : 'border-destructive/40 bg-destructive/10 text-foreground',
                    )}
                >
                    <span className="flex items-center gap-2 min-w-0">
                        <AlertCircle
                            className={cn('size-3.5 shrink-0', feedback.kind === 'success' ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive')}
                            aria-hidden="true"
                        />
                        <span>{feedback.text}</span>
                    </span>
                    {feedback.playlistId && (
                        <button
                            type="button"
                            onClick={() => {
                                const id = feedback.playlistId!;
                                onClose();
                                onOpenPlaylist(id);
                            }}
                            className="shrink-0 font-semibold text-primary hover:underline"
                        >
                            Open
                        </button>
                    )}
                </div>
            )}

            {userPlaylists.length > 0 && (
                <div className="space-y-1.5">
                    <p className="text-xs font-semibold text-secondary-foreground">Your playlists</p>
                    <div className="max-h-48 space-y-1.5 overflow-y-auto scrollbar-thin">
                        {userPlaylists.map((playlist) => (
                            <button
                                key={playlist.id}
                                type="button"
                                disabled={busy}
                                onClick={() => void handleImport(playlist.id, playlist.name)}
                                className="flex w-full items-center justify-between gap-2 rounded-xl border border-border bg-surface/60 px-3 py-2 text-left text-xs sm:text-sm font-medium text-foreground hover:bg-surface-hover transition-colors disabled:opacity-60"
                            >
                                <span className="truncate">{playlist.name}</span>
                                <span className="shrink-0 text-xs text-muted-foreground">
                                    {playlist.entries.length} {playlist.entries.length === 1 ? 'track' : 'tracks'}
                                </span>
                            </button>
                        ))}
                    </div>
                </div>
            )}

            <form onSubmit={(e) => void handleCreate(e)} className="space-y-2 border-t border-border pt-3">
                <p className="text-xs font-semibold text-secondary-foreground">Create a new playlist</p>
                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        placeholder="Playlist name…"
                        aria-label="New playlist name"
                        className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-background px-3 text-xs sm:text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                    />
                    <button
                        type="submit"
                        disabled={busy || !newName.trim()}
                        className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                        {busy ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : <Plus className="size-3.5" aria-hidden="true" />}
                        <span>Add</span>
                    </button>
                </div>
            </form>
        </div>
    );
}
