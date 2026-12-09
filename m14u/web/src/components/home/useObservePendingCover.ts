import { useEffect, useRef } from 'react';
import type { ArtworkDescriptor } from '@/services/music';

/** Calls `onVisible` once when a collage item containing pending slots scrolls near the viewport. */
export function useObservePendingCover<T extends { cover: ArtworkDescriptor }>(
    item: T,
    itemKey: string,
    onVisible: (item: T) => void,
) {
    const ref = useRef<HTMLDivElement>(null);
    const hasPending = item.cover.kind === 'collage' && item.cover.slots.some((slot) => slot.state === 'pending');

    useEffect(() => {
        const element = ref.current;
        if (!element || !hasPending) return;

        if (typeof IntersectionObserver === 'undefined') {
            onVisible(item);
            return;
        }

        let triggered = false;
        const observer = new IntersectionObserver(
            (entries) => {
                if (triggered) return;
                if (entries.some((entry) => entry.isIntersecting)) {
                    triggered = true;
                    observer.disconnect();
                    onVisible(item);
                }
            },
            { rootMargin: '140px' },
        );
        observer.observe(element);
        return () => observer.disconnect();
    }, [item, itemKey, hasPending, onVisible]);

    return ref;
}
