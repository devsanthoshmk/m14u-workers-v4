import { useEffect, useRef, useState } from 'react';
import type {
    ImportSource,
    MusicError,
    PlaylistImportResult,
    RequestContext,
    Result,
    UserPlaylist,
} from '@/services/music';

export type CollectionSheetFeedback = { kind: 'error' | 'success'; text: string; playlistId?: string };

export function useCollectionSheetImport({
    collectionImportSource,
    onCreatePlaylist,
    onImportInto,
    setFeedback,
    showError,
}: {
    collectionImportSource: ImportSource | null;
    onCreatePlaylist: (name: string) => Promise<Result<UserPlaylist>>;
    onImportInto: (id: string, source: ImportSource, context?: RequestContext) => Promise<PlaylistImportResult>;
    setFeedback: (feedback: CollectionSheetFeedback | null) => void;
    showError: (error: MusicError) => void;
}) {
    const importControllerRef = useRef<AbortController | null>(null);
    const [showImportPanel, setShowImportPanel] = useState(false);
    const [pendingImportLabel, setPendingImportLabel] = useState<string | null>(null);
    const [pendingSource, setPendingSource] = useState<ImportSource | null>(null);
    const [newPlaylistName, setNewPlaylistName] = useState('');
    const [creatingAndImporting, setCreatingAndImporting] = useState(false);

    const activeSource = pendingSource ?? collectionImportSource;

    useEffect(() => () => {
        importControllerRef.current?.abort();
    }, []);

    const cancelImport = () => importControllerRef.current?.abort();

    const closeImportPanel = () => {
        setShowImportPanel(false);
        setPendingSource(null);
    };

    const openSongImport = (source: ImportSource) => {
        setPendingSource(source);
        setShowImportPanel(true);
    };

    const toggleCollectionImport = () => {
        setPendingSource(null);
        setShowImportPanel((previous) => !previous);
    };

    const startImport = async (playlistId: string, source: ImportSource, playlistName: string) => {
        cancelImport();
        const controller = new AbortController();
        importControllerRef.current = controller;
        setPendingImportLabel(`Importing into “${playlistName}”…`);
        setFeedback(null);
        try {
            const result = await onImportInto(playlistId, source, { signal: controller.signal });
            if (controller.signal.aborted) {
                setFeedback({ kind: 'error', text: 'Import cancelled.' });
                return;
            }
            if (!result.ok) {
                showError(result.error);
                return;
            }
            const { added, skipped } = result.data;
            const summary = skipped > 0
                ? `Added ${added} track${added === 1 ? '' : 's'} to “${result.data.playlist.name}” (${skipped} duplicate${skipped === 1 ? '' : 's'} skipped).`
                : `Added ${added} track${added === 1 ? '' : 's'} to “${result.data.playlist.name}”.`;
            setFeedback({ kind: 'success', text: summary, playlistId: result.data.playlist.id });
            closeImportPanel();
        } finally {
            if (importControllerRef.current === controller) {
                importControllerRef.current = null;
                setPendingImportLabel(null);
            }
        }
    };

    const handleCreateAndImport = async () => {
        const sourceToImport = activeSource;
        const trimmed = newPlaylistName.trim();
        if (!trimmed || !sourceToImport) return;
        setCreatingAndImporting(true);
        setFeedback(null);
        try {
            const created = await onCreatePlaylist(trimmed);
            if (!created.ok) {
                showError(created.error);
                return;
            }
            setNewPlaylistName('');
            await startImport(created.data.id, sourceToImport, created.data.name);
        } finally {
            setCreatingAndImporting(false);
        }
    };

    return {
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
    };
}
