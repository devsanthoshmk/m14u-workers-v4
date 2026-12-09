import { useEffect, useState, useSyncExternalStore } from 'react';
import { useCatalogStore } from '@/stores/catalogStore';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import { appSavedLibrary } from '@/services/music/appCollections';
import { refKey, type SavedRef, type SavedLibraryEntry, type UserPlaylist } from '@/services/music';

/** Local membership stays visible even when provider metadata is unavailable. */
export function useSavedLibrary({ active = true, visibleCount = 0 } = {}) {
    const provider = useCatalogStore(state => state.provider);
    const fallback = useSaavnFallbackStore(state => state.enabled && state.mode === 'jiosaavn-fallback');
    const revision = useSyncExternalStore(appSavedLibrary.subscribe, appSavedLibrary.revision, appSavedLibrary.revision);
    const [snapshot, setSnapshot] = useState<{ saved: SavedRef[]; playlists: UserPlaylist[] }>({ saved: [], playlists: [] });
    const [entries, setEntries] = useState<SavedLibraryEntry[]>([]);
    const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
    const [error, setError] = useState<string | null>(null);
    useEffect(() => {
        if (!active) return;
        let cancelled = false;
        void appSavedLibrary.read().then(result => {
            if (cancelled) return;
            if (result.ok) {
                setSnapshot(result.data);
                setStatus('ready');
                setError(null);
            } else {
                setStatus('error');
                setError(result.error.message);
            }
        }).catch(() => {
            if (!cancelled) {
                setStatus('error');
                setError('Saved music could not be loaded.');
            }
        });
        return () => { cancelled = true; };
    }, [active, revision]);
    useEffect(() => {
        if (!active || visibleCount === 0) return;
        const controller = new AbortController();
        // Sequential batches retain the gateway's three-request concurrency bound.
        void (async () => {
            const visible = snapshot.saved.slice(0, visibleCount);
            const loaded: SavedLibraryEntry[] = [];
            for (let offset = 0; offset < visible.length; offset += 12) {
                const batch = await appSavedLibrary.hydrate(visible.slice(offset, offset + 12), { signal: controller.signal });
                if (controller.signal.aborted) return;
                loaded.push(...batch);
                setEntries([...loaded]);
            }
        })().catch(() => { /* Membership and reference fallback rows remain available. */ });
        return () => controller.abort();
    }, [active, snapshot.saved, visibleCount, provider, fallback]);
    return { ...snapshot, entries, status, error, has: (ref: SavedRef) => snapshot.saved.some(item => refKey(item) === refKey(ref)) };
}
