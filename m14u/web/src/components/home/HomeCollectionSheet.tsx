import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
    AlertCircle,
    ArrowDown,
    ArrowLeft,
    ArrowUp,
    Check,
    Disc3,
    ListPlus,
    Loader2,
    Pencil,
    Play,
    Plus,
    RefreshCw,
    Trash2,
    User,
    X,
} from 'lucide-react';
import { TrackArtwork } from '@/components/song/TrackArtwork';
import { cn } from '@/lib/utils';
import { formatArtistName, formatDuration } from '@/utils/format';
import {
    refKey,
    type ImportSource,
    type MusicError,
    type PlaylistEdit,
    type PlaylistImportResult,
    type RequestContext,
    type Result,
    type Song,
    type UserPlaylist,
} from '@/services/music';
import { resolveCatalogSearchRoute } from '@/services/catalog/policy';
import { canPlayHomeProvider } from '@/services/music/homeCollections';
import type { useHomeCollections } from '@/hooks/useHomeCollections';
import { useSavedLibrary } from '@/hooks/useSavedLibrary';
import { useDismissOnBack } from '@/hooks/useDismissOnBack';
import { homeTargetKey } from '@/services/music/homeCollections';
import { entityArtwork } from '@/services/music/artwork';
import { appSavedLibrary } from '@/services/music/appCollections';
import { CollectionArtwork } from './CollectionArtwork';
import { useCollectionSheetImport, type CollectionSheetFeedback } from './useCollectionSheetImport';

type HomeSelection = NonNullable<ReturnType<typeof useHomeCollections>['selection']>;

interface HomeCollectionSheetProps {
    selection: HomeSelection | null;
    userPlaylists: UserPlaylist[];
    onClose: () => void;
    onPlay: (index?: number) => Promise<Result<void>>;
    onPlayRow?: (index: number) => Promise<Result<void>>;
    onLoadMore: () => Promise<void>;
    onRetrySelection: () => void;
    onCreatePlaylist: (name: string) => Promise<Result<UserPlaylist>>;
    onEditPlaylist: (id: string, edit: PlaylistEdit) => Promise<Result<UserPlaylist>>;
    onImportInto: (id: string, source: ImportSource, context?: RequestContext) => Promise<PlaylistImportResult>;
    onOpenLocalPlaylist: (id: string) => void;
}

export function HomeCollectionSheet(props: HomeCollectionSheetProps) {
    const dialogRef = useRef<HTMLDialogElement>(null);
    const { selection, onClose } = props;

    useDismissOnBack(Boolean(selection), onClose);

    useEffect(() => {
        const element = dialogRef.current;
        if (!element) return;
        if (selection && !element.open) {
            element.showModal();
        } else if (!selection && element.open) {
            element.close();
        }
    }, [selection]);

    if (!selection) return null;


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
            aria-labelledby="home-collection-title"
            className="mx-auto mt-4 mb-auto sm:mt-[min(8dvh,3.5rem)] max-h-[calc(100dvh-2rem)] sm:max-h-[calc(100dvh-5rem)] w-[calc(100%-1.25rem)] max-w-2xl overflow-hidden flex flex-col rounded-2xl border border-[var(--border-strong)] bg-card text-foreground shadow-[0_22px_54px_rgba(8,12,20,0.32)] backdrop:bg-[#0c1018]/60"
        >
            <HomeCollectionSheetBody key={homeTargetKey(selection.target)} {...props} selection={selection} />
        </dialog>
    );
}

function HomeCollectionSheetBody({
    selection,
    userPlaylists,
    onClose,
    onPlay,
    onPlayRow,
    onLoadMore,
    onRetrySelection,
    onCreatePlaylist,
    onEditPlaylist,
    onImportInto,
    onOpenLocalPlaylist,
}: Omit<HomeCollectionSheetProps, 'selection'> & { selection: HomeSelection }) {
    const savedLibrary = useSavedLibrary();
    const [savingCollection, setSavingCollection] = useState(false);

    const [feedback, setFeedback] = useState<CollectionSheetFeedback | null>(null);
    const [editingName, setEditingName] = useState(false);
    const [renameDraft, setRenameDraft] = useState('');
    const [savingEdit, setSavingEdit] = useState(false);
    const [startingPlay, setStartingPlay] = useState(false);

    const route = resolveCatalogSearchRoute().kind;
    const canPlayLoaded = selection.tracks.every(song => canPlayHomeProvider(song.ref.provider, route));
    const hasUnavailableYouTube = !canPlayHomeProvider('youtube', route) &&
        selection.tracks.some(song => song.ref.provider === 'youtube');

    const isLocal = selection.target.kind === 'local';
    const isMix = selection.target.kind === 'mix';
    const providerRef = selection.target.kind === 'provider' ? selection.target.ref : null;
    const savedRef = providerRef && providerRef.kind !== 'song' && providerRef.kind !== 'channel' ? providerRef : null;
    const collectionSaved = savedRef ? savedLibrary.has(savedRef) : false;
    const localId = selection.target.kind === 'local' ? selection.target.id : null;
    const seedKey = localId ?? (providerRef && providerRef.kind !== 'channel'
        ? refKey(providerRef) : homeTargetKey(selection.target));
    const isPartial =
        selection.status === 'ready' &&
        (selection.completeness !== 'complete' || selection.nextCursor !== null || selection.rowsOmitted);

    const providerLabels = { artist: 'Artist', album: 'Album', song: 'Track', playlist: 'Playlist', channel: 'Channel' };
    const displayName = providerRef?.kind === 'artist' || providerRef?.kind === 'channel'
        ? formatArtistName(selection.name) : selection.name;
    const kindLabel = providerRef ? providerLabels[providerRef.kind]
        : isLocal ? 'Your playlist' : isMix ? 'Generated mix' : 'Artist gallery';

    const collectionImportSource: ImportSource | null =
        providerRef && (providerRef.kind === 'album' || providerRef.kind === 'playlist' || providerRef.kind === 'song')
            ? providerRef
            : null;
    const errorShownInMainState =
        selection.status === 'error' ||
        selection.status === 'unsupported' ||
        (selection.status === 'ready' && !selection.gallery && selection.tracks.length === 0 && Boolean(selection.error));
    const bannerError = errorShownInMainState ? null : selection.error;

    const showError = (err: MusicError | string) => {
        setFeedback({
            kind: 'error',
            text: typeof err === 'string' ? err : err.message,
        });
    };

    const handlePlay = async (index = 0) => {
        setStartingPlay(true);
        setFeedback(null);
        try {
            const result = await onPlay(index);
            if (!result.ok) {
                showError(result.error);
            }
        } finally {
            setStartingPlay(false);
        }
    };

    const handlePlayRow = async (index: number) => {
        setFeedback(null);
        const runner = onPlayRow ?? onPlay;
        const result = await runner(index);
        if (!result.ok) {
            showError(result.error);
        }
    };

    const handleRenameSubmit = async (event: FormEvent) => {
        event.preventDefault();
        if (!localId) return;
        const trimmed = renameDraft.trim();
        if (!trimmed) {
            showError('Enter a playlist name.');
            return;
        }
        setSavingEdit(true);
        setFeedback(null);
        try {
            const result = await onEditPlaylist(localId, { kind: 'rename', name: trimmed });
            if (!result.ok) {
                showError(result.error);
                return;
            }
            setEditingName(false);
            setFeedback({ kind: 'success', text: `Renamed to “${result.data.name}”.` });
        } finally {
            setSavingEdit(false);
        }
    };

    const handleMoveRow = async (index: number, direction: -1 | 1) => {
        if (!localId) return;
        const occurrenceId = selection.occurrences[index];
        const targetIndex = index + direction;
        if (!occurrenceId || targetIndex < 0 || targetIndex >= selection.occurrences.length) return;
        const beforeOccurrenceId =
            direction === -1
                ? selection.occurrences[index - 1]
                : (selection.occurrences[index + 2] ?? null);
        setSavingEdit(true);
        setFeedback(null);
        try {
            const result = await onEditPlaylist(localId, {
                kind: 'move',
                occurrenceId,
                beforeOccurrenceId,
            });
            if (!result.ok) showError(result.error);
        } finally {
            setSavingEdit(false);
        }
    };

    const handleRemoveRow = async (occurrenceId: string) => {
        if (!localId) return;
        setSavingEdit(true);
        setFeedback(null);
        try {
            const result = await onEditPlaylist(localId, { kind: 'remove', occurrenceId });
            if (!result.ok) showError(result.error);
        } finally {
            setSavingEdit(false);
        }
    };

    const {
        activeSource,
        cancelImport,
        closeImportPanel,
        creatingAndImporting,
        handleCreateAndImport,
        newPlaylistName,
        openSongImport,
        pendingImportLabel,
        pendingSource,
        setNewPlaylistName,
        showImportPanel,
        startImport,
        toggleCollectionImport,
    } = useCollectionSheetImport({ collectionImportSource, onCreatePlaylist, onImportInto, setFeedback, showError });

    return (
        <>
            {/* Sticky Header */}
            <div className="flex items-start justify-between gap-3 border-b border-border p-4 sm:p-5">
                <div className="flex min-w-0 items-center gap-3.5 sm:gap-4">
                    <div className="size-16 sm:size-20 shrink-0">
                        <CollectionArtwork
                            cover={selection.cover}
                            seed={seedKey}
                            alt={displayName || kindLabel}
                            shapeHint={providerRef?.kind === 'artist' ? 'round' : 'square'}
                        />
                    </div>
                    <div className="min-w-0 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--brand-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--brand-ink)]">
                                {providerRef?.kind === 'artist' ? (
                                    <User className="size-3" aria-hidden="true" />
                                ) : (
                                    <Disc3 className="size-3" aria-hidden="true" />
                                )}
                                {kindLabel}
                            </span>
                            {isPartial && (
                                <span className="rounded-full border border-border-strong bg-surface px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
                                    {selection.nextCursor ? 'Partial · more tracks available' : 'Partial selection'}
                                </span>
                            )}
                        </div>

                        {editingName && isLocal ? (
                            <form onSubmit={(e) => void handleRenameSubmit(e)} className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                <input
                                    type="text"
                                    value={renameDraft}
                                    onChange={(e) => setRenameDraft(e.target.value)}
                                    aria-label="Playlist name"
                                    autoFocus
                                    className="h-8 min-w-[140px] flex-1 rounded-lg border border-[var(--border-strong)] bg-background px-2.5 text-sm font-medium text-foreground focus:border-primary focus:outline-none"
                                />
                                <button
                                    type="submit"
                                    disabled={savingEdit}
                                    className="inline-flex h-8 items-center gap-1 rounded-lg bg-primary px-2.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-60"
                                >
                                    <Check className="size-3.5" aria-hidden="true" />
                                    Save
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setEditingName(false)}
                                    className="inline-flex h-8 items-center rounded-lg border border-border px-2.5 text-xs font-medium text-secondary-foreground hover:bg-surface-hover"
                                >
                                    Cancel
                                </button>
                            </form>
                        ) : (
                            <h2 id="home-collection-title" className="font-heading text-lg sm:text-xl font-bold tracking-tight leading-snug break-words">
                                {selection.status === 'loading' ? `Loading ${kindLabel.toLowerCase()}…` : displayName || kindLabel}
                            </h2>
                        )}

                        {selection.status === 'ready' && !selection.gallery && (
                            <p className="text-xs text-muted-foreground">
                                {selection.tracks.length} {selection.tracks.length === 1 ? 'loaded track' : 'loaded tracks'}
                                {selection.rowsOmitted ? ' · Some tracks unavailable on provider' : ''}
                            </p>
                        )}
                    </div>
                </div>

                <button
                    type="button"
                    onClick={onClose}
                    aria-label="Close collection details"
                    className="inline-flex size-9 shrink-0 items-center justify-center rounded-full border border-border text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                >
                    <X className="size-4" aria-hidden="true" />
                </button>
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5 space-y-4 scrollbar-thin">
                {selection.goBack && (
                    <button type="button" onClick={selection.goBack} autoFocus
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary">
                        <ArrowLeft className="size-4" aria-hidden="true" />
                        Back
                    </button>
                )}
                {/* Action Bar */}
                {(selection.status === 'ready' || (savedRef && collectionSaved)) && (
                    <div className="flex flex-wrap items-center gap-2">
                        {selection.status === 'ready' && selection.tracks.length > 0 && (
                            <button
                                type="button"
                                disabled={startingPlay || !canPlayLoaded}
                                onClick={() => void handlePlay(0)}
                                className="inline-flex h-9 items-center gap-1.5 rounded-xl bg-primary px-4 text-xs sm:text-[13px] font-semibold text-primary-foreground hover:bg-primary/90 transition-colors disabled:opacity-60"
                            >
                                {startingPlay ? (
                                    <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />
                                ) : (
                                    <Play className="size-3.5 fill-current" aria-hidden="true" />
                                )}
                                <span>{isPartial ? 'Play loaded' : 'Play all'}</span>
                            </button>
                        )}

                        {selection.status === 'ready' && collectionImportSource && (
                            <button
                                type="button"
                                onClick={toggleCollectionImport}
                                aria-expanded={showImportPanel && !pendingSource}
                                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-surface px-3.5 text-xs sm:text-[13px] font-semibold text-foreground hover:bg-surface-hover transition-colors"
                            >
                                <ListPlus className="size-3.5 text-primary" aria-hidden="true" />
                                <span>Import to playlist</span>
                            </button>
                        )}

                        {savedRef && (selection.status === 'ready' || collectionSaved) && (
                            <button type="button" aria-pressed={collectionSaved}
                                disabled={savingCollection || savedLibrary.status !== 'ready'}
                                onClick={() => {
                                    setSavingCollection(true);
                                    void appSavedLibrary.setSaved(savedRef, !collectionSaved).then(result => {
                                        if (!result.ok) showError(result.error);
                                        else setFeedback({ kind: 'success', text: collectionSaved ? 'Removed from your library.' : 'Saved to your library.' });
                                    }).catch(() => showError('Could not update saved music. Try again.')).finally(() => setSavingCollection(false));
                                }}
                                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-surface px-3.5 text-xs sm:text-[13px] font-semibold text-foreground hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60">
                                {savingCollection ? <Loader2 className="size-3.5 animate-spin" aria-hidden="true" /> : collectionSaved ? <Check className="size-3.5 text-primary" aria-hidden="true" /> : <Plus className="size-3.5" aria-hidden="true" />}
                                {collectionSaved ? 'Remove from library' : 'Save to library'}
                            </button>
                        )}

                        {selection.status === 'ready' && isLocal && !editingName && (
                            <button
                                type="button"
                                onClick={() => {
                                    setRenameDraft(selection.name);
                                    setEditingName(true);
                                }}
                                className="inline-flex h-9 items-center gap-1.5 rounded-xl border border-[var(--border-strong)] bg-surface px-3.5 text-xs sm:text-[13px] font-semibold text-foreground hover:bg-surface-hover transition-colors"
                            >
                                <Pencil className="size-3.5" aria-hidden="true" />
                                <span>Rename</span>
                            </button>
                        )}

                        {selection.status === 'ready' && !canPlayLoaded && (
                            <p className="w-full text-xs text-muted-foreground">
                                {hasUnavailableYouTube ? 'YouTube playback is available on the Android app.' : 'Some tracks are unavailable on this device or catalog.'}
                            </p>
                        )}
                    </div>
                )}

                {/* Pending Import Cancel Bar */}
                {pendingImportLabel && (
                    <div className="flex items-center justify-between gap-3 rounded-xl border border-primary/30 bg-[var(--brand-soft)] px-3.5 py-2.5 text-xs font-medium text-[var(--brand-ink)]">
                        <span className="flex items-center gap-2 min-w-0 truncate">
                            <Loader2 className="size-3.5 shrink-0 animate-spin" aria-hidden="true" />
                            <span className="truncate">{pendingImportLabel}</span>
                        </span>
                        <button
                            type="button"
                            onClick={cancelImport}
                            className="shrink-0 rounded-lg border border-current/25 px-2.5 py-1 text-[11px] font-semibold hover:bg-card/40 transition-colors"
                        >
                            Cancel import
                        </button>
                    </div>
                )}

                {/* Feedback / Action Error */}
                {(feedback || bannerError) && (
                    <div
                        role="status"
                        className={cn(
                            'flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-xs',
                            feedback?.kind === 'success'
                                ? 'border-emerald-600/30 bg-emerald-500/10 text-foreground'
                                : 'border-destructive/40 bg-destructive/10 text-foreground',
                        )}
                    >
                        <AlertCircle
                            className={cn(
                                'size-4 shrink-0 mt-0.5',
                                feedback?.kind === 'success' ? 'text-emerald-700 dark:text-emerald-400' : 'text-destructive',
                            )}
                            aria-hidden="true"
                        />
                        <div className="min-w-0 flex-1 space-y-1">
                            <p>{feedback?.text ?? bannerError?.message}</p>
                            {feedback?.kind === 'success' && showImportPanel === false && feedback.playlistId && !isLocal && (
                                <button
                                    type="button"
                                    onClick={() => onOpenLocalPlaylist(feedback.playlistId!)}
                                    className="font-semibold text-primary hover:underline"
                                >
                                    View playlist
                                </button>
                            )}
                        </div>
                    </div>
                )}

                {/* Import Picker Panel */}
                {showImportPanel && activeSource && (
                    <div className="rounded-xl border border-[var(--border-strong)] bg-surface/80 p-3.5 space-y-3">
                        <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-semibold text-foreground">
                                {pendingSource ? 'Add song to playlist' : `Import “${displayName}” into a local playlist`}
                            </p>
                            <button
                                type="button"
                                onClick={closeImportPanel}
                                aria-label="Close import panel"
                                className="rounded-md p-1 text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                            >
                                <X className="size-3.5" aria-hidden="true" />
                            </button>
                        </div>

                        {userPlaylists.length > 0 && (
                            <div className="flex flex-wrap gap-2">
                                {userPlaylists.map((playlist) => (
                                    <button
                                        key={playlist.id}
                                        type="button"
                                        disabled={Boolean(pendingImportLabel) || creatingAndImporting}
                                        onClick={() => void startImport(playlist.id, activeSource, playlist.name)}
                                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-3 text-xs font-medium text-foreground hover:bg-surface-hover transition-colors disabled:opacity-60"
                                    >
                                        <Plus className="size-3 text-primary" aria-hidden="true" />
                                        <span className="truncate max-w-[160px]">{playlist.name}</span>
                                        <span className="text-[11px] text-muted-foreground">({playlist.entries.length})</span>
                                    </button>
                                ))}
                            </div>
                        )}

                        <form onSubmit={(event) => {
                            event.preventDefault();
                            void handleCreateAndImport();
                        }} className="flex items-center gap-2">
                            <input
                                type="text"
                                value={newPlaylistName}
                                onChange={(e) => setNewPlaylistName(e.target.value)}
                                placeholder="New playlist name…"
                                aria-label="New playlist name"
                                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-strong)] bg-card px-3 text-xs text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                            />
                            <button
                                type="submit"
                                disabled={!newPlaylistName.trim() || creatingAndImporting || Boolean(pendingImportLabel)}
                                className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-lg bg-primary px-3 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                            >
                                <Plus className="size-3.5" aria-hidden="true" />
                                <span>Create &amp; import</span>
                            </button>
                        </form>
                    </div>
                )}

                {providerRef?.kind === 'artist' && (
                    <RelatedCollections title="Albums" items={selection.albums ?? []} onOpen={selection.openRelated} />
                )}
                {selection.gallery && (
                    <>
                        <RelatedCollections title="Your artists" items={selection.gallery.userArtists} onOpen={selection.openRelated} />
                        <RelatedCollections title="Related artists" items={selection.gallery.relatedArtists} onOpen={selection.openRelated} />
                        <RelatedCollections title="Related playlists" items={selection.gallery.relatedPlaylists} onOpen={selection.openRelated} />
                    </>
                )}

                {/* Main Content State */}
                {selection.status === 'loading' ? (
                    <div className="space-y-2.5 py-2">
                        {Array.from({ length: 5 }).map((_, i) => (
                            <div key={i} className="flex items-center gap-3 rounded-xl bg-surface/60 p-2 animate-pulse">
                                <div className="size-10 rounded-[8px] bg-surface shrink-0" />
                                <div className="flex-1 space-y-1.5">
                                    <div className="h-3.5 w-2/3 rounded bg-surface" />
                                    <div className="h-3 w-1/3 rounded bg-surface" />
                                </div>
                            </div>
                        ))}
                    </div>
                ) : selection.status === 'error' || selection.status === 'unsupported' ? (
                    <div className="rounded-xl border border-border bg-surface/70 p-5 text-center space-y-3">
                        <p className="text-sm text-secondary-foreground">
                            {selection.error?.message || 'This collection is unavailable right now.'}
                        </p>
                        {selection.status === 'error' && (
                            <button
                                type="button"
                                onClick={onRetrySelection}
                                className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-4 text-xs font-semibold text-foreground hover:bg-surface-hover"
                            >
                                <RefreshCw className="size-3.5" aria-hidden="true" />
                                <span>Try again</span>
                            </button>
                        )}
                    </div>
                ) : selection.gallery ? (
                    selection.gallery.userArtists.length + selection.gallery.relatedArtists.length + selection.gallery.relatedPlaylists.length === 0 &&
                        <p className="text-sm text-muted-foreground">No collections were returned for this gallery.</p>
                ) : selection.tracks.length === 0 && selection.error ? (
                    <div className="rounded-xl border border-border bg-surface/70 p-5 text-center space-y-3">
                        <p className="text-sm text-secondary-foreground">
                            {selection.error.message || 'Could not load tracks for this selection.'}
                        </p>
                        <button
                            type="button"
                            onClick={onRetrySelection}
                            className="inline-flex h-9 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-4 text-xs font-semibold text-foreground hover:bg-surface-hover"
                        >
                            <RefreshCw className="size-3.5" aria-hidden="true" />
                            <span>Try again</span>
                        </button>
                    </div>
                ) : selection.tracks.length === 0 ? (
                    <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-surface/50 p-6 text-center space-y-2">
                        <p className="text-sm font-medium text-foreground">No tracks in this {kindLabel.toLowerCase()} yet</p>
                        <p className="text-xs text-muted-foreground">
                            {isLocal
                                ? 'Import an album or featured playlist, or open an artist and save individual tracks here.'
                                : 'No playable tracks were returned by the catalog for this selection.'}
                        </p>
                    </div>
                ) : (
                    <div className="space-y-1">
                        {selection.tracks.map((song, index) => (
                            <CollectionTrackRow
                                key={selection.occurrences[index] ?? `${refKey(song.ref)}-${index}`}
                                song={song}
                                index={index}
                                occurrenceId={selection.occurrences[index] ?? null}
                                isLocal={isLocal}
                                canMoveUp={isLocal && index > 0}
                                canMoveDown={isLocal && index < selection.tracks.length - 1}
                                disabledEdit={savingEdit}
                                disabledPlay={onPlayRow ? !canPlayHomeProvider(song.ref.provider, route) : !canPlayLoaded}
                                onPlay={() => void handlePlayRow(index)}
                                onMoveUp={() => void handleMoveRow(index, -1)}
                                onMoveDown={() => void handleMoveRow(index, 1)}
                                onRemove={
                                    selection.occurrences[index]
                                        ? () => void handleRemoveRow(selection.occurrences[index])
                                        : undefined
                                }
                                onImportSong={
                                    !isLocal
                                        ? () => openSongImport(song.ref)
                                        : undefined
                                }
                            />
                        ))}
                    </div>
                )}

                {selection.nextCursor && (
                    <div className="pt-1 flex justify-center">
                        <button
                            type="button"
                            disabled={selection.loadingMore}
                            onClick={() => void onLoadMore()}
                            className="inline-flex h-9 items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-surface px-4 text-xs font-semibold text-foreground hover:bg-surface-hover transition-colors disabled:opacity-60"
                        >
                            {selection.loadingMore && <Loader2 className="size-3.5 animate-spin" aria-hidden="true" />}
                            <span>{selection.loadingMore ? 'Loading more tracks…' : 'Load more'}</span>
                        </button>
                    </div>
                )}
            </div>
        </>
    );
}

type RelatedItem = HomeSelection['albums'][number] |
    NonNullable<HomeSelection['gallery']>['relatedArtists' | 'relatedPlaylists'][number];

function RelatedCollections({ title, items, onOpen }: {
    title: string;
    items: RelatedItem[];
    onOpen: HomeSelection['openRelated'];
}) {
    if (!items.length) return null;
    return (
        <section aria-label={title} className="space-y-2">
            <h3 className="font-heading text-sm font-semibold">{title}</h3>
            <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {items.map((item, index) => {
                    const name = item.kind === 'artist' ? formatArtistName(item.name) : item.name;
                    return (
                        <li key={`${refKey(item.ref)}-${index}`} className="min-w-0">
                            <button type="button" onClick={() => void onOpen(item.ref)}
                                aria-label={`Open ${item.kind} ${name}`}
                                className="flex w-full items-center gap-2.5 rounded-lg p-2 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary">
                                <div className="size-10 shrink-0">
                                    <CollectionArtwork
                                        cover={item.artwork ? { kind: 'image', shape: item.kind === 'artist' ? 'round' : 'square', url: item.artwork }
                                            : entityArtwork(item)}
                                        seed={refKey(item.ref)}
                                        alt=""
                                        shapeHint={item.kind === 'artist' ? 'round' : 'square'}
                                        className={item.kind === 'artist' ? undefined : 'rounded-[8px]'}
                                    />
                                </div>
                                <span className="min-w-0 break-words text-sm font-medium">{name}</span>
                            </button>
                        </li>
                    );
                })}
            </ul>
        </section>
    );
}

function CollectionTrackRow({
    song,
    index,
    occurrenceId,
    isLocal,
    canMoveUp,
    canMoveDown,
    disabledEdit,
    disabledPlay,
    onPlay,
    onMoveUp,
    onMoveDown,
    onRemove,
    onImportSong,
}: {
    song: Song;
    index: number;
    occurrenceId: string | null;
    isLocal: boolean;
    canMoveUp: boolean;
    canMoveDown: boolean;
    disabledEdit: boolean;
    disabledPlay: boolean;
    onPlay: () => void;
    onMoveUp: () => void;
    onMoveDown: () => void;
    onRemove?: () => void;
    onImportSong?: () => void;
}) {
    const artistNames = song.artists.map((a) => formatArtistName(a.name)).filter(Boolean).join(', ') || 'Unknown artist';
    const duration = song.durationSeconds ? formatDuration(song.durationSeconds) : '';

    return (
        <div className="group flex items-center gap-2 rounded-xl px-2 py-1.5 transition-colors hover:bg-surface-hover">
            <button
                type="button"
                onClick={onPlay}
                disabled={disabledPlay}
                aria-label={`Play ${song.name} by ${artistNames}`}
                className="flex min-w-0 flex-1 items-center gap-2.5 text-left rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
            >
                <span className="w-5 shrink-0 text-center text-xs tabular-nums text-muted-foreground">
                    {index + 1}
                </span>
                <div className="relative size-10 shrink-0 overflow-hidden rounded-[8px] border border-border bg-surface">
                    <TrackArtwork
                        seed={song.ref.id || song.name}
                        sources={song.artwork ? [song.artwork] : []}
                        className="size-full rounded-[8px] object-cover"
                        lazy
                    />
                </div>
                <div className="min-w-0 flex-1">
                    <p className="truncate text-[13.5px] font-semibold text-foreground">{song.name}</p>
                    <p className="truncate text-xs text-muted-foreground">
                        {artistNames}
                        {song.album?.name ? ` · ${song.album.name}` : ''}
                    </p>
                </div>
            </button>

            <div className="flex shrink-0 items-center gap-1">
                {duration && (
                    <span className="hidden sm:inline pr-1 text-xs tabular-nums text-muted-foreground">
                        {duration}
                    </span>
                )}

                {onImportSong && (
                    <button
                        type="button"
                        onClick={onImportSong}
                        aria-label={`Add ${song.name} to playlist`}
                        title="Add to playlist"
                        className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-card hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                    >
                        <ListPlus className="size-4" aria-hidden="true" />
                    </button>
                )}

                {isLocal && occurrenceId && (
                    <>
                        <button
                            type="button"
                            disabled={!canMoveUp || disabledEdit}
                            onClick={onMoveUp}
                            aria-label={`Move ${song.name} up`}
                            title="Move up"
                            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-30"
                        >
                            <ArrowUp className="size-3.5" aria-hidden="true" />
                        </button>
                        <button
                            type="button"
                            disabled={!canMoveDown || disabledEdit}
                            onClick={onMoveDown}
                            aria-label={`Move ${song.name} down`}
                            title="Move down"
                            className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-card hover:text-foreground disabled:opacity-30"
                        >
                            <ArrowDown className="size-3.5" aria-hidden="true" />
                        </button>
                        {onRemove && (
                            <button
                                type="button"
                                disabled={disabledEdit}
                                onClick={onRemove}
                                aria-label={`Remove ${song.name} from playlist`}
                                title="Remove from playlist"
                                className="inline-flex size-8 items-center justify-center rounded-lg text-muted-foreground hover:bg-destructive/15 hover:text-destructive disabled:opacity-30"
                            >
                                <Trash2 className="size-3.5" aria-hidden="true" />
                            </button>
                        )}
                    </>
                )}
            </div>
        </div>
    );
}
