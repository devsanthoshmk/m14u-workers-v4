import { createContext, useCallback, useContext, useLayoutEffect } from 'react';
import { useLocation } from 'react-router-dom';

const MAX_SCROLL_ENTRIES = 20;
const routeScrollMap = new Map<string, number>();
let savedHomeScrollTop = 0;

export function saveRouteScrollTop(key: string, top: number): void {
    if (!key) return;
    if (routeScrollMap.has(key)) {
        routeScrollMap.delete(key);
    }
    routeScrollMap.set(key, Math.max(0, top));
    while (routeScrollMap.size > MAX_SCROLL_ENTRIES) {
        const oldestKey = routeScrollMap.keys().next().value;
        if (oldestKey === undefined) break;
        routeScrollMap.delete(oldestKey);
    }
}

export function getSavedRouteScrollTop(key: string): number {
    return routeScrollMap.get(key) ?? 0;
}

export function getSavedHomeScrollTop(): number {
    return savedHomeScrollTop;
}

export function setSavedHomeScrollTop(top: number): void {
    savedHomeScrollTop = Math.max(0, top);
}

export function resetSavedScrollForTests(): void {
    routeScrollMap.clear();
    savedHomeScrollTop = 0;
}

export interface HomeScrollContextValue {
    revealToken: number;
    setReadyToken: (token: number | null) => void;
}

export const HomeScrollContext = createContext<HomeScrollContextValue | null>(null);

export function useHomeRevealToken(): number {
    return useContext(HomeScrollContext)?.revealToken ?? 0;
}

export function useHomeScrollReadiness(isReady: boolean): void {
    const ctx = useContext(HomeScrollContext);
    const revealToken = ctx?.revealToken ?? 0;
    const setReadyToken = ctx?.setReadyToken;

    useLayoutEffect(() => {
        if (!setReadyToken) return;
        setReadyToken(isReady ? revealToken : null);
        return () => setReadyToken(null);
    }, [setReadyToken, isReady, revealToken]);
}

export interface RouteScrollContextValue {
    markReadyKey: (key: string | null) => void;
    registerScrollElement: (element: HTMLElement | null) => void;
}

export const RouteScrollContext = createContext<RouteScrollContextValue | null>(null);

export function useRestoreRouteScroll(
    isContentReady: boolean,
    useCustomElement = false,
): (element: HTMLElement | null) => void {
    const ctx = useContext(RouteScrollContext);
    const { key } = useLocation();
    const registerScrollElement = ctx?.registerScrollElement;
    const markReadyKey = ctx?.markReadyKey;

    const setScrollElement = useCallback(
        (element: HTMLElement | null) => {
            if (!useCustomElement || !registerScrollElement) return;
            registerScrollElement(element);
        },
        [useCustomElement, registerScrollElement],
    );

    useLayoutEffect(() => {
        if (!useCustomElement || !registerScrollElement) return;
        return () => registerScrollElement(null);
    }, [useCustomElement, registerScrollElement]);

    useLayoutEffect(() => {
        if (!markReadyKey) return;
        markReadyKey(isContentReady ? key : null);
        return () => markReadyKey(null);
    }, [markReadyKey, isContentReady, key]);

    return setScrollElement;
}
