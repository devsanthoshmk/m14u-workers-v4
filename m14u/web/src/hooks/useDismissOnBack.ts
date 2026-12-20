import { useEffect, useRef } from 'react';
import { isAndroid } from '@/lib/utils/platform';

const overlays: Array<() => void> = [];
let entryId = 0;
let activeEntry: string | null = null;
let removingEntry = false;

function armBackEntry() {
    if (!overlays.length || activeEntry) return;
    activeEntry = `${Date.now()}-${++entryId}`;
    // Preserve React Router's route key and index for this same-route entry.
    window.history.pushState({ ...window.history.state, m14uOverlay: activeEntry }, '');
}

function syncBackEntry() {
    if (removingEntry) return;
    if (activeEntry && window.history.state?.m14uOverlay !== activeEntry) {
        activeEntry = null;
    }
    if (overlays.length) {
        armBackEntry();
    } else if (activeEntry) {
        removingEntry = true;
        window.history.back();
    } else {
        window.removeEventListener('popstate', handleBack);
    }
}

function handleBack() {
    if (!activeEntry || window.history.state?.m14uOverlay === activeEntry) return;
    activeEntry = null;
    if (!removingEntry) overlays.pop()?.();
    removingEntry = false;
    syncBackEntry();
}

// MainActivity uses WebView.goBack() before it backgrounds the Android task.
export function useDismissOnBack(isOpen: boolean, onDismiss: () => void) {
    const onDismissRef = useRef(onDismiss);
    useEffect(() => {
        onDismissRef.current = onDismiss;
    }, [onDismiss]);

    useEffect(() => {
        if (!isOpen || !isAndroid()) return;
        const dismiss = () => onDismissRef.current();
        overlays.push(dismiss);
        window.addEventListener('popstate', handleBack);
        // Let overlays closing and opening in the same React commit settle first.
        queueMicrotask(syncBackEntry);
        return () => {
            const index = overlays.indexOf(dismiss);
            if (index !== -1) overlays.splice(index, 1);
            queueMicrotask(syncBackEntry);
        };
    }, [isOpen]);
}
