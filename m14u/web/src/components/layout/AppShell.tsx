/**
 * AppShell — Root layout wrapper.
 * Desktop: Sidebar(220px) + Content + RightPanel(Queue/Lyrics) + PlayerBar
 * Mobile: Content + MobileNav + PlayerBar
 *
 * Psychology: Spatial consistency — users always know where everything lives.
 */

import { lazy, Suspense, useState, useEffect, type ReactNode } from 'react';
import { matchPath, Outlet, useLocation, useNavigate } from 'react-router-dom';
import { Sidebar } from './Sidebar';
import { ResizeHandle } from './ResizeHandle';
import { MobileNav } from './MobileNav';
import { MobileAppPromo } from '@/components/MobileAppPromo';
import { useCatalogStore } from '@/stores/catalogStore';
import { isNative } from '@/lib/utils/platform';
import { getBrowserAudioCompatibility } from '@/lib/utils/browserAudioSupport';
import { BrowserCompatibilityNotice } from '@/components/player/BrowserCompatibilityNotice';
import { PlayerBar } from '@/components/player/PlayerBar';
import { AndroidFallbackNotice } from '@/components/player/AndroidFallbackNotice';
import { clampPanelWidth, PANEL_WIDTHS, useUIStore } from '@/stores/uiStore';
import { useKeyboardShortcuts } from '@/hooks/useKeyboardShortcuts';
import { useMediaSession } from '@/hooks/useMediaSession';
import { usePlayerStore } from '@/stores/playerStore';
import { routerRef } from '@/lib/testing/router-ref';

const CatalogDialog = lazy(() =>
    import('./CatalogDialog').then((module) => ({ default: module.CatalogDialog }))
);
const QueuePanel = lazy(() =>
    import('@/components/queue/QueuePanel').then((module) => ({ default: module.QueuePanel }))
);
const LyricsPanel = lazy(() =>
    import('@/components/lyrics/LyricsPanel').then((module) => ({ default: module.LyricsPanel }))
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
    const isCatalogDialogOpen = useCatalogStore(s => s.dialog !== null);
    const sidebarWidth = useUIStore(s => s.sidebarWidth);
    const rightPanelWidth = useUIStore(s => s.rightPanelWidth);
    const setSidebarWidth = useUIStore(s => s.setSidebarWidth);
    const setRightPanelWidth = useUIStore(s => s.setRightPanelWidth);
    const currentSong = usePlayerStore(s => s.currentSong);
    const [browserCompatibility] = useState(() => getBrowserAudioCompatibility());

    const [viewportWidth, setViewportWidth] = useState(() =>
        typeof window !== 'undefined' ? window.innerWidth : 1280
    );
    const [isResizingRight, setIsResizingRight] = useState(false);

    useEffect(() => {
        const handleResize = () => setViewportWidth(window.innerWidth);
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    const isNowPlaying = matchPath('/now-playing', location.pathname) !== null;
    const showRightPanel = !isNowPlaying && (isQueueOpen || isLyricsOpen) && !!currentSong;

    const availableForPanels = Math.max(0, viewportWidth - PANEL_WIDTHS.MAIN_MIN);
    const effectiveSidebarWidth = clampPanelWidth(
        sidebarWidth,
        PANEL_WIDTHS.SIDEBAR_MIN,
        Math.min(
            PANEL_WIDTHS.SIDEBAR_MAX,
            Math.max(PANEL_WIDTHS.SIDEBAR_MIN, availableForPanels - (showRightPanel ? PANEL_WIDTHS.RIGHT_MIN : 0))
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
        Math.max(PANEL_WIDTHS.SIDEBAR_MIN, availableForPanels - (showRightPanel ? effectiveRightWidth : 0))
    );
    const rightMaxForDrag = Math.min(
        PANEL_WIDTHS.RIGHT_MAX,
        Math.max(PANEL_WIDTHS.RIGHT_MIN, availableForPanels - effectiveSidebarWidth)
    );

    useEffect(() => {
        useCatalogStore.getState().showIntro();
    }, []);

    const rightPanelKey = isQueueOpen ? 'queue' : 'lyrics';

    return (
        <>
            {isCatalogDialogOpen && (
                <Suspense fallback={null}>
                    <CatalogDialog />
                </Suspense>
            )}

            <div className="flex h-dvh w-full flex-col overflow-hidden bg-background pt-[env(safe-area-inset-top)]">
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
                <div className="flex flex-1 min-h-0 overflow-hidden">
                    {/* Desktop sidebar */}
                    <div
                        style={{ width: effectiveSidebarWidth }}
                        className="relative hidden md:block shrink-0"
                    >
                        <Sidebar />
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

                    {/* Main content area */}
                    <main className="relative flex min-w-0 flex-1 flex-col overflow-hidden">
                        <AndroidFallbackNotice variant="banner" />
                        <div className="relative min-h-0 flex-1 overflow-hidden">
                            {children ?? <Outlet />}

                            <AndroidFallbackNotice variant="toast" isNowPlaying={isNowPlaying} />
                        </div>
                    </main>

                    {/* Right panel: Queue OR Lyrics (desktop only) */}
                    {showRightPanel && (
                        <aside
                            key={rightPanelKey}
                            style={{ width: effectiveRightWidth }}
                            className={`relative hidden md:flex flex-col shrink-0 border-l border-white/6 bg-[hsl(240_6%_7%)] overflow-hidden ${
                                isResizingRight ? '' : 'animate-fade-in transition-[width] duration-200 ease-in-out'
                            }`}
                        >
                            <ResizeHandle
                                side="right"
                                width={effectiveRightWidth}
                                defaultWidth={PANEL_WIDTHS.RIGHT_DEFAULT}
                                minWidth={PANEL_WIDTHS.RIGHT_MIN}
                                maxWidth={rightMaxForDrag}
                                label={isQueueOpen ? 'Resize queue panel' : 'Resize lyrics panel'}
                                onWidthChange={setRightPanelWidth}
                                onResizeStateChange={setIsResizingRight}
                            />
                            <Suspense
                                fallback={
                                    <div className="flex flex-1 items-center justify-center p-4 text-xs text-muted-foreground">
                                        Loading…
                                    </div>
                                }
                            >
                                {isQueueOpen ? <QueuePanel /> : <LyricsPanel />}
                            </Suspense>
                        </aside>
                    )}
                </div>

                {/* Player bar */}
                {currentSong && !isNowPlaying && <PlayerBar />}

                {/* Mobile bottom nav */}
                {!isNowPlaying && (
                    <div className="block md:hidden">
                        <MobileNav />
                    </div>
                )}
            </div>
        </>
    );
}
