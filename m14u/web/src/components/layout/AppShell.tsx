/**
 * AppShell — Root layout wrapper in Mineral Paper & Mineral Obsidian studio aesthetic.
 * Desktop: seamless Topbar + Sidebar + Main Content + Collapsible 3-tab RightPanel (Lyrics/Up next/History) + PlayerBar
 * Mobile: Compact Topbar + Main Content + Floating Compact PlayerBar + Floating Capsule/Circle MobileNav
 */

import { lazy, Suspense, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, matchPath, Outlet, useLocation, useNavigate } from 'react-router-dom';
import {
    Clock,
    Moon,
    Search,
    Settings,
    Sun,
    X,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useDismissOnBack } from '@/hooks/useDismissOnBack';
import { useHomeCollections } from '@/hooks/useHomeCollections';
import { Sidebar } from './Sidebar';
import { ResizeHandle } from './ResizeHandle';
import { MobileNav } from './MobileNav';
import { HelpDialog } from './HelpDialog';
import { MobileAppPromo } from '@/components/MobileAppPromo';
import { useCatalogStore } from '@/stores/catalogStore';
import { getCachedNativeCapabilities, getNativeCapabilities, isAndroid, isNative } from '@/lib/utils/platform';
import { AndroidAppUpdateNotice } from './AndroidAppUpdateNotice';
import { getBrowserAudioCompatibility } from '@/lib/utils/browserAudioSupport';
import { BrowserCompatibilityNotice } from '@/components/player/BrowserCompatibilityNotice';
import { PlayerBar } from '@/components/player/PlayerBar';
import { AndroidFallbackNotice } from '@/components/player/AndroidFallbackNotice';
import { applyThemePreference, clampPanelWidth, PANEL_WIDTHS, resolveTheme, useUIStore } from '@/stores/uiStore';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useMediaSession } from '@/hooks/useMediaSession';
import { usePlayerStore } from '@/stores/playerStore';
import { routerRef } from '@/lib/testing/router-ref';
import { cn } from '@/lib/utils';

/**
 * Single explicit breakpoint where docked 3-column desktop layout
 * (Sidebar >= 180 + Main >= 320 + RightPanel >= 260, comfortable defaults ~960px)
 * has room for a docked side panel.
 */
export const DESKTOP_SIDE_PANEL_BREAKPOINT = 1024;

const HomeCollectionSheet = lazy(() =>
    import('@/components/home/HomeCollectionSheet').then(module => ({ default: module.HomeCollectionSheet }))
);

const CatalogDialog = lazy(() =>
    import('./CatalogDialog').then((module) => ({ default: module.CatalogDialog }))
);
const QueuePanel = lazy(() =>
    import('@/components/queue/QueuePanel').then((module) => ({ default: module.QueuePanel }))
);
const LyricsPanel = lazy(() =>
    import('@/components/lyrics/LyricsPanel').then((module) => ({ default: module.LyricsPanel }))
);
const HistoryPanel = lazy(() =>
    import('@/components/history/HistoryPanel').then((module) => ({ default: module.HistoryPanel }))
);

export function AppShell({ children }: { children?: ReactNode }) {
    useKeyboardShortcuts();
    useMediaSession();

    const navigate = useNavigate();
    const location = useLocation();

    // Set router ref for console testing API
    useEffect(() => {
        routerRef.set(navigate, location);
    }, [navigate, location]);

    const isQueueOpen = useUIStore(s => s.isQueueOpen);
    const isLyricsOpen = useUIStore(s => s.isLyricsOpen);
    const isHistoryOpen = useUIStore(s => s.isHistoryOpen);
    const setQueueOpen = useUIStore(s => s.setQueueOpen);
    const setLyricsOpen = useUIStore(s => s.setLyricsOpen);
    const setHistoryOpen = useUIStore(s => s.setHistoryOpen);
    const toggleHistory = useUIStore(s => s.toggleHistory);
    const setHelpDialogOpen = useUIStore(s => s.setHelpDialogOpen);
    const themePreference = useUIStore(s => s.themePreference);
    const toggleTheme = useUIStore(s => s.toggleTheme);
    const [systemDark, setSystemDark] = useState(() =>
        typeof window !== 'undefined' && typeof window.matchMedia === 'function'
            ? window.matchMedia('(prefers-color-scheme: dark)').matches
            : false
    );

    useEffect(() => {
        applyThemePreference(themePreference);
        if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const onChange = (event: MediaQueryListEvent) => {
            setSystemDark(event.matches);
            if (useUIStore.getState().themePreference === 'system') {
                applyThemePreference('system');
            }
        };
        mq.addEventListener('change', onChange);
        return () => mq.removeEventListener('change', onChange);
    }, [themePreference]);

    const resolvedDark = themePreference === 'dark' || (themePreference === 'system' && (systemDark || resolveTheme('system') === 'dark'));

    const isCatalogDialogOpen = useCatalogStore(s => s.dialog !== null);
    const openSettings = useCatalogStore(s => s.openSettings);
    const catalogProvider = useCatalogStore(s => s.provider);
    const sidebarWidth = useUIStore(s => s.sidebarWidth);
    const rightPanelWidth = useUIStore(s => s.rightPanelWidth);
    const setSidebarWidth = useUIStore(s => s.setSidebarWidth);
    const setRightPanelWidth = useUIStore(s => s.setRightPanelWidth);
    const currentSong = usePlayerStore(s => s.currentSong);
    const playerError = usePlayerStore(s => s.error);
    const androidApp = isNative() && isAndroid();
    const activeCatalogLabel = androidApp ? 'YouTube' : catalogProvider === 'open-audio' ? 'Open Audio' : 'JioSaavn';
    const [androidCapabilities, setAndroidCapabilities] = useState(getCachedNativeCapabilities);
    useEffect(() => {
        if (!androidApp) return;
        let active = true;
        void getNativeCapabilities().then(capabilities => {
            if (active) setAndroidCapabilities(capabilities);
        });
        return () => { active = false; };
    }, [androidApp]);

    const [browserCompatibility] = useState(() => getBrowserAudioCompatibility());

    const [viewportWidth, setViewportWidth] = useState(() =>
        typeof window !== 'undefined' ? window.innerWidth : 1280
    );
    const prevViewportWidthRef = useRef(viewportWidth);
    const [isResizingRight, setIsResizingRight] = useState(false);

    const isSearchRoute = matchPath('/search', location.pathname) !== null;
    const routeSearchQuery = isSearchRoute ? (new URLSearchParams(location.search).get('q') ?? '') : '';
    const [searchDraft, setSearchDraft] = useState('');
    const topbarQuery = isSearchRoute ? routeSearchQuery : searchDraft;
    const topbarSearchRef = useRef<HTMLInputElement>(null);
    const focusSearchOnRoute = useRef(false);
    // The shell loads collection details without loading discovery lanes.
    const savedDetailRequest = useUIStore(state => state.savedLibraryDetailRequest);
    const detailCollections = useHomeCollections({ loadSongs: false, loadSections: false });
    const selectDetailCollection = detailCollections.select;
    useEffect(() => {
        if (!savedDetailRequest) return;
        let cancelled = false;
        queueMicrotask(() => {
            if (!cancelled) void selectDetailCollection(savedDetailRequest.target);
        });
        return () => { cancelled = true; };
    }, [savedDetailRequest, selectDetailCollection]);
    const closeSavedDetail = () => {
        detailCollections.closeSelection();
        useUIStore.getState().closeSavedLibraryDetail();
    };
    const exploreSavedMusic = () => {
        focusSearchOnRoute.current = true;
        navigate('/search', { state: { focusSearch: true } });
    };
    useEffect(() => {
        if (focusSearchOnRoute.current && isSearchRoute) {
            focusSearchOnRoute.current = false;
            topbarSearchRef.current?.focus();
        }
    }, [isSearchRoute, location.key]);

    useEffect(() => {
        const handleResize = () => setViewportWidth(window.innerWidth);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // Auto-close an open desktop side panel when crossing below DESKTOP_SIDE_PANEL_BREAKPOINT,
    // and leave it closed when widening back. Deliberate opens below the breakpoint remain intact.
    useEffect(() => {
        const prevWidth = prevViewportWidthRef.current;
        prevViewportWidthRef.current = viewportWidth;
        if (prevWidth >= DESKTOP_SIDE_PANEL_BREAKPOINT && viewportWidth < DESKTOP_SIDE_PANEL_BREAKPOINT) {
            const ui = useUIStore.getState();
            if (ui.isQueueOpen || ui.isLyricsOpen || ui.isHistoryOpen) {
                ui.setQueueOpen(false);
                ui.setLyricsOpen(false);
                ui.setHistoryOpen(false);
            }
        }
    }, [viewportWidth]);

    const isNowPlaying = matchPath('/now-playing', location.pathname) !== null;
    const isDesktopSidePanel = viewportWidth >= DESKTOP_SIDE_PANEL_BREAKPOINT;
    const activePanelTab: 'lyrics' | 'upnext' | 'history' | null = isQueueOpen
        ? 'upnext'
        : isHistoryOpen
            ? 'history'
            : isLyricsOpen
                ? 'lyrics'
                : null;
    const showRightPanel = !isNowPlaying && activePanelTab !== null;

    // Close overlay drawer on Escape when below desktop side-panel breakpoint
    useEffect(() => {
        if (!showRightPanel || isDesktopSidePanel) return;
        const onKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setQueueOpen(false);
                setLyricsOpen(false);
                setHistoryOpen(false);
            }
        };
        window.addEventListener('keydown', onKeyDown);
        return () => window.removeEventListener('keydown', onKeyDown);
    }, [showRightPanel, isDesktopSidePanel, setQueueOpen, setLyricsOpen, setHistoryOpen]);

    const availableForPanels = Math.max(0, viewportWidth - PANEL_WIDTHS.MAIN_MIN);
    const dockedRightActive = showRightPanel && isDesktopSidePanel;
    const effectiveSidebarWidth = clampPanelWidth(
        sidebarWidth,
        PANEL_WIDTHS.SIDEBAR_MIN,
        Math.min(
            PANEL_WIDTHS.SIDEBAR_MAX,
            Math.max(PANEL_WIDTHS.SIDEBAR_MIN, availableForPanels - (dockedRightActive ? PANEL_WIDTHS.RIGHT_MIN : 0))
        )
    );
    const effectiveRightWidth = clampPanelWidth(
        rightPanelWidth,
        PANEL_WIDTHS.RIGHT_MIN,
        Math.min(
            PANEL_WIDTHS.RIGHT_MAX,
            Math.max(PANEL_WIDTHS.RIGHT_MIN, availableForPanels - effectiveSidebarWidth)
        )
    );
    const sidebarMaxForDrag = Math.min(
        PANEL_WIDTHS.SIDEBAR_MAX,
        Math.max(PANEL_WIDTHS.SIDEBAR_MIN, availableForPanels - (dockedRightActive ? effectiveRightWidth : 0))
    );
    const rightMaxForDrag = Math.min(
        PANEL_WIDTHS.RIGHT_MAX,
        Math.max(PANEL_WIDTHS.RIGHT_MIN, availableForPanels - effectiveSidebarWidth)
    );

    useEffect(() => {
        useCatalogStore.getState().showIntro();
    }, []);

    const selectPanelTab = (tab: 'lyrics' | 'upnext' | 'history') => {
        if (tab === 'lyrics') setLyricsOpen(true);
        else if (tab === 'upnext') setQueueOpen(true);
        else setHistoryOpen(true);
    };

    const closeAllPanels = () => {
        setQueueOpen(false);
        setLyricsOpen(false);
        setHistoryOpen(false);
    };

    useDismissOnBack(showRightPanel && !isDesktopSidePanel, closeAllPanels);

    const handleTopbarSearchChange = (value: string) => {
        if (isSearchRoute) {
            const params = new URLSearchParams(location.search);
            if (value) params.set('q', value);
            else params.delete('q');
            const next = params.toString();
            navigate(
                { pathname: '/search', search: next ? `?${next}` : '' },
                { replace: true },
            );
        } else {
            setSearchDraft(value);
        }
    };

    const handleTopbarSearchSubmit = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = topbarQuery.trim();
        if (!isSearchRoute) {
            navigate(trimmed ? `/search?q=${encodeURIComponent(trimmed)}` : '/search');
        }
    };

    const panelTabs: Array<{ id: 'lyrics' | 'upnext' | 'history'; label: string }> = [
        { id: 'lyrics', label: 'Lyrics' },
        { id: 'upnext', label: 'Up next' },
        { id: 'history', label: 'History' },
    ];

    const mobileDockRef = useRef<HTMLDivElement>(null);
    const [measuredMobileDockHeight, setMeasuredMobileDockHeight] = useState(0);

    useEffect(() => {
        const dock = mobileDockRef.current;
        if (isNowPlaying || viewportWidth >= 768 || !dock) {
            return;
        }
        const measure = () => {
            const height = Math.ceil(dock.getBoundingClientRect().height);
            setMeasuredMobileDockHeight(prev => (prev === height ? prev : height));
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(dock);
        return () => observer.disconnect();
    }, [isNowPlaying, viewportWidth, currentSong, playerError]);

    const fallbackMobileClearance = currentSong
        ? (playerError ? 'calc(252px + env(safe-area-inset-bottom))' : 'calc(176px + env(safe-area-inset-bottom))')
        : 'calc(96px + env(safe-area-inset-bottom))';
    const mobileBottomClearance = isNowPlaying
        ? '0px'
        : viewportWidth < 768 && measuredMobileDockHeight > 0
            ? `${measuredMobileDockHeight + 16}px`
            : fallbackMobileClearance;

    return (
        <>
            {isCatalogDialogOpen && (
                <Suspense fallback={null}>
                    <CatalogDialog androidCapabilities={androidCapabilities} />
                </Suspense>
            )}
            <HelpDialog />
            {detailCollections.selection && <Suspense fallback={null}>
                <HomeCollectionSheet
                    selection={detailCollections.selection}
                    userPlaylists={detailCollections.sections.userPlaylists.items}
                    onClose={closeSavedDetail}
                    onPlay={detailCollections.play}
                    onPlayRow={detailCollections.playRow}
                    onLoadMore={detailCollections.loadMore}
                    onRetrySelection={() => {
                        if (detailCollections.selection) void detailCollections.select(detailCollections.selection.target);
                    }}
                    onCreatePlaylist={detailCollections.createPlaylist}
                    onEditPlaylist={detailCollections.editPlaylist}
                    onImportInto={detailCollections.importInto}
                    onOpenLocalPlaylist={id => useUIStore.getState().openSavedLibraryDetail({ kind: 'local', id })}
                />
            </Suspense>}

            <div
                style={{ ['--mobile-bottom-clearance' as string]: mobileBottomClearance }}
                className="flex h-dvh w-full flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)] pl-[env(safe-area-inset-left)] pr-[env(safe-area-inset-right)]"
            >
                {androidApp && <AndroidAppUpdateNotice capabilities={androidCapabilities} />}
                {!isNative() && (
                    <div className="shrink-0 z-20">
                        {browserCompatibility.supported ? (
                            <MobileAppPromo
                                variant="strip"
                                dismissible
                                oncePerDay
                                autoHideMs={90_000}
                                dailyKey="m14u-mobile-strip-promo"
                                ctaLabel="Get App"
                            />
                        ) : (
                            <BrowserCompatibilityNotice compatibility={browserCompatibility} />
                        )}
                    </div>
                )}

                {/* Studio Topbar (seamless canvas, no hard box borders) */}
                {!isNowPlaying && (
                    <header className="flex h-[54px] md:h-[60px] shrink-0 items-center justify-between gap-3 bg-background px-3.5 md:px-5 z-30">
                        <div className="flex min-w-0 flex-1 items-center gap-4">
                            {/* Brand + ? Shortcuts button + Mobile active catalog badge */}
                            <div
                                style={viewportWidth >= 768 ? { width: Math.max(140, effectiveSidebarWidth - 20) } : undefined}
                                className="flex shrink-0 items-center gap-1.5 sm:gap-2"
                            >
                                <Link
                                    to="/"
                                    aria-label="M14U Home"
                                    className="inline-flex items-center gap-2 font-heading text-xl font-bold tracking-[-0.03em] text-foreground no-underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary rounded"
                                >
                                    <span>M14U</span>
                                </Link>
                                <button
                                    type="button"
                                    onClick={() => setHelpDialogOpen(true)}
                                    aria-label="Keyboard shortcuts and playback guide"
                                    title="Shortcuts & guide"
                                    className="inline-flex size-6 items-center justify-center rounded-full border border-[var(--border-strong)] bg-card text-xs font-bold text-secondary-foreground transition-colors hover:bg-surface-hover hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary"
                                >
                                    ?
                                </button>
                                <button
                                    type="button"
                                    onClick={openSettings}
                                    aria-label={`Active catalog: ${activeCatalogLabel}. Open settings`}
                                    title={`Catalog: ${activeCatalogLabel}`}
                                    className="inline-flex md:hidden items-center gap-1 rounded-full border border-[var(--border-strong)] bg-card px-2 py-0.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary"
                                >
                                    <span className="size-1.5 rounded-full bg-primary shrink-0" aria-hidden="true" />
                                    <span className="truncate max-w-[78px]">{activeCatalogLabel}</span>
                                </button>
                            </div>

                            {/* Desktop Search Pill (hidden on /search where SearchPage owns the search input) */}
                            {!isSearchRoute && (
                                <form
                                    role="search"
                                    onSubmit={handleTopbarSearchSubmit}
                                    className="relative hidden flex-1 max-w-[380px] md:block"
                                >
                                    <Search
                                        className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
                                        aria-hidden="true"
                                    />
                                    <input
                                        ref={topbarSearchRef}
                                        type="search"
                                        value={topbarQuery}
                                        onChange={(e) => handleTopbarSearchChange(e.target.value)}
                                        placeholder="Search tracks, artists, mixes..."
                                        aria-label="Search tracks and artists"
                                        className="h-[38px] w-full rounded-full border border-[var(--border-strong)] bg-card pl-9 pr-9 text-[13.5px] text-foreground placeholder:text-muted-foreground transition-colors focus:border-primary focus:outline-none focus:ring-3 focus:ring-[var(--brand-soft)] [&::-webkit-search-cancel-button]:hidden"
                                    />
                                    {topbarQuery && (
                                        <button
                                            type="button"
                                            aria-label="Clear search"
                                            onClick={() => handleTopbarSearchChange('')}
                                            className="absolute right-2 top-1/2 inline-flex size-6 -translate-y-1/2 items-center justify-center rounded-full text-muted-foreground hover:bg-surface hover:text-foreground"
                                        >
                                            <X className="size-3.5" aria-hidden="true" />
                                        </button>
                                    )}
                                </form>
                            )}
                        </div>

                        {/* Topbar Right Actions (Theme + Mobile History + Settings) */}
                        <div className="flex shrink-0 items-center gap-1 md:gap-2">
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                onClick={toggleTheme}
                                aria-label={resolvedDark ? 'Switch to light mode' : 'Switch to dark mode'}
                                aria-pressed={resolvedDark}
                                title={resolvedDark ? 'Switch to light mode' : 'Switch to dark mode'}
                                className="rounded-lg text-foreground md:border md:border-[var(--border-strong)] md:bg-card"
                            >
                                {resolvedDark ? (
                                    <Sun className="size-[18px] text-[var(--progress-accent)]" aria-hidden="true" />
                                ) : (
                                    <Moon className="size-[18px]" aria-hidden="true" />
                                )}
                            </Button>

                            {/* Mobile History + Settings */}
                            <button
                                type="button"
                                onClick={toggleHistory}
                                aria-label="Open History"
                                aria-pressed={isHistoryOpen}
                                className={cn(
                                    'inline-flex flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1 text-[10.5px] font-semibold transition-colors md:hidden focus-visible:outline-2 focus-visible:outline-primary',
                                    isHistoryOpen
                                        ? 'bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                                        : 'text-foreground hover:bg-surface-hover',
                                )}
                            >
                                <Clock className="size-[18px]" aria-hidden="true" />
                                <span>History</span>
                            </button>

                            <button
                                type="button"
                                onClick={openSettings}
                                aria-label="Open Settings"
                                className="inline-flex flex-col items-center justify-center gap-0.5 rounded-lg px-2 py-1 text-[10.5px] font-semibold text-foreground transition-colors hover:bg-surface-hover md:hidden focus-visible:outline-2 focus-visible:outline-primary"
                            >
                                <Settings className="size-[18px]" aria-hidden="true" />
                                <span>Settings</span>
                            </button>

                            {/* Desktop Settings */}
                            <Button
                                type="button"
                                variant="outline"
                                onClick={openSettings}
                                className="hidden md:inline-flex h-9 gap-1.5 rounded-lg px-3.5 text-[13px] font-semibold shadow-none"
                            >
                                <Settings className="size-4" aria-hidden="true" />
                                <span>Settings</span>
                            </Button>
                        </div>
                    </header>
                )}

                <div className="relative flex flex-1 min-h-0 overflow-hidden">
                    {/* Desktop sidebar */}
                    {!isNowPlaying && (
                        <div
                            style={{ width: effectiveSidebarWidth }}
                            className="relative hidden md:block shrink-0"
                        >
                            <Sidebar active={viewportWidth >= 768} onSelect={target => useUIStore.getState().openSavedLibraryDetail(target)} onExplore={exploreSavedMusic} />
                            <div
                                aria-hidden="true"
                                data-sidebar-divider="faded"
                                className="pointer-events-none absolute inset-y-3 right-0 z-10 w-px"
                                style={{
                                    background:
                                        'linear-gradient(to bottom, transparent, color-mix(in srgb, var(--border-strong) 78%, transparent) 16%, color-mix(in srgb, var(--border-strong) 78%, transparent) 84%, transparent)',
                                }}
                            />
                            <ResizeHandle
                                side="left"
                                width={effectiveSidebarWidth}
                                defaultWidth={PANEL_WIDTHS.SIDEBAR_DEFAULT}
                                minWidth={PANEL_WIDTHS.SIDEBAR_MIN}
                                maxWidth={sidebarMaxForDrag}
                                label="Resize navigation sidebar"
                                onWidthChange={setSidebarWidth}
                            />
                        </div>
                    )}

                    {/* Main content area */}
                    <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
                        <AndroidFallbackNotice variant="banner" />
                        <div className="relative min-h-0 flex-1 overflow-hidden">
                            {children ?? <Outlet />}

                            <div className="pointer-events-none absolute inset-x-0 top-0 bottom-[var(--mobile-bottom-clearance,0px)] md:bottom-0 z-40">
                                <AndroidFallbackNotice variant="toast" isNowPlaying={isNowPlaying} />
                            </div>
                        </div>
                    </main>

                    {/* Right panel: Lyrics / Up next / History (docked at >= 1024px, overlay drawer below) */}
                    {showRightPanel && activePanelTab && (
                        <aside
                            id="right-panel"
                            aria-label="Playback panel"
                            style={isDesktopSidePanel ? { width: effectiveRightWidth } : undefined}
                            className={cn(
                                'flex flex-col overflow-hidden',
                                isDesktopSidePanel
                                    ? cn(
                                          'relative shrink-0 bg-card/65',
                                          isResizingRight ? '' : 'animate-fade-in transition-[width] duration-200 ease-in-out',
                                      )
                                    : 'absolute right-0 top-0 bottom-[var(--mobile-bottom-clearance,0px)] md:bottom-0 z-45 w-[min(360px,100vw)] rounded-l-2xl border border-[var(--border-strong)] bg-card shadow-[0_14px_34px_rgba(12,16,24,0.22)]',
                            )}
                        >
                            {isDesktopSidePanel && (
                                <ResizeHandle
                                    side="right"
                                    width={effectiveRightWidth}
                                    defaultWidth={PANEL_WIDTHS.RIGHT_DEFAULT}
                                    minWidth={PANEL_WIDTHS.RIGHT_MIN}
                                    maxWidth={rightMaxForDrag}
                                    label={
                                        activePanelTab === 'upnext'
                                            ? 'Resize queue panel'
                                            : activePanelTab === 'history'
                                                ? 'Resize history panel'
                                                : 'Resize lyrics panel'
                                    }
                                    onWidthChange={setRightPanelWidth}
                                    onResizeStateChange={setIsResizingRight}
                                />
                            )}

                            {/* Tablist header */}
                            <div className="flex shrink-0 items-center border-b border-border/35 px-2">
                                <div role="tablist" aria-label="Playback panel tabs" className="grid flex-1 grid-cols-3">
                                    {panelTabs.map((tab, index) => {
                                        const selected = activePanelTab === tab.id;
                                        return (
                                            <button
                                                key={tab.id}
                                                type="button"
                                                role="tab"
                                                aria-selected={selected}
                                                tabIndex={selected ? 0 : -1}
                                                onClick={() => selectPanelTab(tab.id)}
                                                onKeyDown={(e) => {
                                                    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
                                                    e.preventDefault();
                                                    const nextIdx = e.key === 'ArrowRight'
                                                        ? (index + 1) % panelTabs.length
                                                        : (index - 1 + panelTabs.length) % panelTabs.length;
                                                    selectPanelTab(panelTabs[nextIdx].id);
                                                }}
                                                className={cn(
                                                    'h-[44px] border-b-2 text-[13.5px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-inset focus-visible:outline-primary',
                                                    selected
                                                        ? 'border-primary text-foreground'
                                                        : 'border-transparent text-muted-foreground hover:text-foreground',
                                                )}
                                            >
                                                {tab.label}
                                            </button>
                                        );
                                    })}
                                </div>
                                {!isDesktopSidePanel && (
                                    <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        onClick={closeAllPanels}
                                        aria-label="Close panel"
                                        className="size-8 shrink-0 rounded-lg"
                                    >
                                        <X className="size-4" aria-hidden="true" />
                                    </Button>
                                )}
                            </div>

                            <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
                                <Suspense
                                    fallback={
                                        <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
                                            Loading…
                                        </div>
                                    }
                                >
                                    {activePanelTab === 'upnext' ? (
                                        <QueuePanel embedded />
                                    ) : activePanelTab === 'history' ? (
                                        <HistoryPanel embedded />
                                    ) : (
                                        <LyricsPanel embedded />
                                    )}
                                </Suspense>
                            </div>
                        </aside>
                    )}
                </div>

                {/* Persistent Player bar & Mobile floating bottom nav */}
                {!isNowPlaying && (
                    <div
                        ref={mobileDockRef}
                        className="fixed inset-x-0 bottom-0 z-35 flex flex-col items-center bg-transparent pointer-events-none md:static md:block md:w-full md:shrink-0 md:pointer-events-auto"
                    >
                        {currentSong && <PlayerBar />}

                        <div className="relative z-40 block w-full md:hidden">
                            <MobileNav />
                        </div>
                    </div>
                )}
            </div>
        </>
    );
}
