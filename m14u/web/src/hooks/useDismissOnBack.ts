import { useEffect, useRef } from 'react';
import { isAndroid } from '@/lib/utils/platform';

const overlays = new Map<string, () => void>();
const pending = new Set<string>();
let nextId = 0;
let entries: string[] = [];
let removingEntries = false;

function syncBackEntries() {
    if (removingEntries) return;

    entries = window.history.state?.m14uOverlays ?? [];
    for (const id of pending) {
        entries = [...entries, id];
        // Preserve React Router's route key and index for each same-route entry.
        window.history.pushState({ ...window.history.state, m14uOverlays: entries }, '');
    }
    pending.clear();

    // A closed overlay below an open one can only be removed once it reaches the top.
    let depth = entries.length;
    while (depth > 0 && !overlays.has(entries[depth - 1])) depth--;
    if (depth < entries.length) {
        removingEntries = true;
        window.history.go(depth - entries.length);
    }
}

function handleBack() {
    const destination: string[] = window.history.state?.m14uOverlays ?? [];
    if (!removingEntries) {
        for (const id of [...entries].reverse()) {
            if (destination.includes(id)) continue;
            const dismiss = overlays.get(id);
            overlays.delete(id);
            dismiss?.();
        }
    }
    removingEntries = false;
    entries = destination;
    // Existing overlays already have entries. Only remove closed entries or flush new opens.
    syncBackEntries();
}

// MainActivity uses WebView.goBack() before it backgrounds the Android task.
export function useDismissOnBack(isOpen: boolean, onDismiss: () => void) {
    const onDismissRef = useRef(onDismiss);
    useEffect(() => {
        onDismissRef.current = onDismiss;
    }, [onDismiss]);

    useEffect(() => {
        if (!isOpen || !isAndroid()) return;
        const id = `${Date.now()}-${++nextId}`;
        overlays.set(id, () => onDismissRef.current());
        pending.add(id);
        window.addEventListener('popstate', handleBack);
        // Let overlays closing and opening in the same React commit settle first.
        queueMicrotask(syncBackEntries);
        return () => {
            overlays.delete(id);
            pending.delete(id);
            queueMicrotask(syncBackEntries);
        };
    }, [isOpen]);
}
