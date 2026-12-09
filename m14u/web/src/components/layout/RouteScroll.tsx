import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    type ReactNode,
} from 'react';
import { matchPath, useLocation, useNavigationType } from 'react-router-dom';
import {
    getSavedHomeScrollTop,
    getSavedRouteScrollTop,
    HomeScrollContext,
    RouteScrollContext,
    saveRouteScrollTop,
    setSavedHomeScrollTop,
    type HomeScrollContextValue,
    type RouteScrollContextValue,
} from '@/lib/utils/routeScrollState';

function isPageScrollKey(event: KeyboardEvent): boolean {
    if (event.defaultPrevented || event.isComposing) return false;
    if (!['PageDown', 'PageUp', 'Home', 'End'].includes(event.key)) return false;
    const target = event.target;
    if (!(target instanceof Element)) return true;
    return !(target instanceof HTMLElement && target.isContentEditable) &&
        !target.closest('input, textarea, select, [role="slider"]');
}

export function HomeScrollContainer({
    active,
    children,
}: {
    active: boolean;
    children: ReactNode;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const activeRef = useRef(active);
    const pendingRestoreRef = useRef<{ token: number; top: number } | null>(
        active ? { token: 1, top: getSavedHomeScrollTop() } : null,
    );

    const [revealState, setRevealState] = useState(() => ({
        wasActive: active,
        token: active ? 1 : 0,
    }));

    if (active !== revealState.wasActive) {
        setRevealState({
            wasActive: active,
            token: active ? revealState.token + 1 : revealState.token,
        });
    }

    const revealToken = revealState.token;
    const readyTokenRef = useRef<number | null>(null);
    const restoreWhenReady = useCallback(() => {
        const el = scrollRef.current;
        const pending = pendingRestoreRef.current;
        if (!activeRef.current || !el || !pending || pending.token !== readyTokenRef.current) return;

        el.scrollTop = pending.top;
        pendingRestoreRef.current = null;
    }, []);
    const setReadyToken = useCallback((token: number | null) => {
        readyTokenRef.current = token;
        restoreWhenReady();
    }, [restoreWhenReady]);

    useLayoutEffect(() => {
        activeRef.current = active;
        if (active) {
            pendingRestoreRef.current = { token: revealToken, top: getSavedHomeScrollTop() };
        } else {
            pendingRestoreRef.current = null;
        }
        // A ready child can report before the container sets this reveal's target.
        restoreWhenReady();
    }, [active, revealToken, restoreWhenReady]);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;

        const cancelPendingOnUserInput = () => {
            pendingRestoreRef.current = null;
        };

        const handleScroll = () => {
            if (!activeRef.current || pendingRestoreRef.current !== null) return;
            if (getComputedStyle(el).display === 'none') return;
            setSavedHomeScrollTop(el.scrollTop);
        };

        const handlePointerDown = (event: PointerEvent) => {
            if (event.target !== el) return;
            const rect = el.getBoundingClientRect();
            const onVerticalScrollbar = event.clientX - rect.left >= el.clientWidth;
            const onHorizontalScrollbar = event.clientY - rect.top >= el.clientHeight;
            if (onVerticalScrollbar || onHorizontalScrollbar) {
                cancelPendingOnUserInput();
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (isPageScrollKey(event)) cancelPendingOnUserInput();
        };

        el.addEventListener('scroll', handleScroll, { passive: true });
        el.addEventListener('wheel', cancelPendingOnUserInput, { passive: true });
        el.addEventListener('touchmove', cancelPendingOnUserInput, { passive: true });
        el.addEventListener('pointerdown', handlePointerDown, { passive: true });
        el.addEventListener('keydown', handleKeyDown);

        return () => {
            el.removeEventListener('scroll', handleScroll);
            el.removeEventListener('wheel', cancelPendingOnUserInput);
            el.removeEventListener('touchmove', cancelPendingOnUserInput);
            el.removeEventListener('pointerdown', handlePointerDown);
            el.removeEventListener('keydown', handleKeyDown);
        };
    }, []);

    const contextValue = useMemo<HomeScrollContextValue>(
        () => ({
            revealToken,
            setReadyToken,
        }),
        [revealToken, setReadyToken],
    );

    return (
        <HomeScrollContext.Provider value={contextValue}>
            <div ref={scrollRef} data-home-scroll className="h-full w-full overflow-y-auto pb-[var(--mobile-bottom-clearance,0px)] md:pb-0 scrollbar-thin">
                {children}
            </div>
        </HomeScrollContext.Provider>
    );
}

function getTrimmedQuery(search: string): string {
    return (new URLSearchParams(search).get('q') ?? '').trim();
}

export function RouteScrollContainer({ children }: { children: ReactNode }) {
    const location = useLocation();
    const navigationType = useNavigationType();
    const outerRef = useRef<HTMLDivElement>(null);
    const customElRef = useRef<HTMLElement | null>(null);
    const [customElVersion, setCustomElVersion] = useState(0);
    const [readyKey, setReadyKey] = useState<string | null>(null);

    const prevPathnameRef = useRef(location.pathname);
    const prevQueryRef = useRef(getTrimmedQuery(location.search));
    const currentKeyRef = useRef(location.key);
    const pendingRestoreRef = useRef<{ key: string; top: number } | null>(
        navigationType === 'POP'
            ? { key: location.key, top: getSavedRouteScrollTop(location.key) }
            : null,
    );

    const getActiveElement = useCallback(
        () => customElRef.current ?? outerRef.current,
        [],
    );

    useLayoutEffect(() => {
        currentKeyRef.current = location.key;
        const el = getActiveElement();
        const pathnameChanged = prevPathnameRef.current !== location.pathname;
        const nextQuery = getTrimmedQuery(location.search);
        const searchQueryChanged = prevQueryRef.current !== nextQuery;
        const isSearchPath = matchPath('/search', location.pathname) !== null;

        if (navigationType === 'POP') {
            pendingRestoreRef.current = {
                key: location.key,
                top: getSavedRouteScrollTop(location.key),
            };
        } else if (pathnameChanged) {
            pendingRestoreRef.current = null;
            if (el) el.scrollTop = 0;
            saveRouteScrollTop(location.key, 0);
        } else if (isSearchPath && searchQueryChanged) {
            pendingRestoreRef.current = null;
            if (el) el.scrollTop = 0;
            saveRouteScrollTop(location.key, 0);
        } else if (pendingRestoreRef.current !== null) {
            pendingRestoreRef.current = {
                key: location.key,
                top: pendingRestoreRef.current.top,
            };
            saveRouteScrollTop(location.key, pendingRestoreRef.current.top);
        } else if (el) {
            saveRouteScrollTop(location.key, el.scrollTop);
        }

        prevPathnameRef.current = location.pathname;
        prevQueryRef.current = nextQuery;
    }, [location.key, location.pathname, location.search, navigationType, getActiveElement]);

    useEffect(() => {
        const el = getActiveElement();
        if (!el) return;

        const cancelRestore = () => {
            pendingRestoreRef.current = null;
        };

        const handleScroll = () => {
            if (pendingRestoreRef.current !== null) return;
            saveRouteScrollTop(currentKeyRef.current, el.scrollTop);
        };

        const handlePointerDown = (event: PointerEvent) => {
            if (event.target !== el) return;
            const rect = el.getBoundingClientRect();
            const onVerticalScrollbar = event.clientX - rect.left >= el.clientWidth;
            const onHorizontalScrollbar = event.clientY - rect.top >= el.clientHeight;
            if (onVerticalScrollbar || onHorizontalScrollbar) {
                cancelRestore();
            }
        };

        const handleKeyDown = (event: KeyboardEvent) => {
            if (isPageScrollKey(event)) cancelRestore();
        };

        el.addEventListener('scroll', handleScroll, { passive: true });
        el.addEventListener('wheel', cancelRestore, { passive: true });
        el.addEventListener('touchmove', cancelRestore, { passive: true });
        el.addEventListener('pointerdown', handlePointerDown, { passive: true });
        el.addEventListener('keydown', handleKeyDown);

        return () => {
            el.removeEventListener('scroll', handleScroll);
            el.removeEventListener('wheel', cancelRestore);
            el.removeEventListener('touchmove', cancelRestore);
            el.removeEventListener('pointerdown', handlePointerDown);
            el.removeEventListener('keydown', handleKeyDown);
        };
    }, [getActiveElement, customElVersion, location.pathname]);

    useLayoutEffect(() => {
        const pending = pendingRestoreRef.current;
        const el = getActiveElement();
        if (!pending || pending.key !== location.key || readyKey !== location.key || !el) return;

        el.scrollTop = pending.top;
        pendingRestoreRef.current = null;
    }, [readyKey, location.key, getActiveElement, customElVersion]);

    const contextValue = useMemo<RouteScrollContextValue>(
        () => ({
            markReadyKey: (key: string | null) => setReadyKey(key),
            registerScrollElement: (element: HTMLElement | null) => {
                if (customElRef.current === element) return;
                customElRef.current = element;
                setCustomElVersion((v) => v + 1);
            },
        }),
        [],
    );

    return (
        <RouteScrollContext.Provider value={contextValue}>
            <div ref={outerRef} className="h-full w-full overflow-y-auto pb-[var(--mobile-bottom-clearance,0px)] md:pb-0 scrollbar-thin">
                {children}
            </div>
        </RouteScrollContext.Provider>
    );
}
