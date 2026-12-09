/**
 * MobileNav — Inset floating capsule (Home, Explore, Library) + separate circular More control.
 * Geometry and grouping follow the mobile bottom layout reference in Gemini's Mineral Paper palette.
 */

import { useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';
import {
    Home,
    Compass,
    Library,
    MoreHorizontal,
    ListMusic,
    Disc3,
    Settings,
    HelpCircle,
    Smartphone,
    ExternalLink,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { useCatalogStore } from '@/stores/catalogStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useUIStore } from '@/stores/uiStore';
import { isNative } from '@/lib/utils/platform';
import { MOBILE_APP_URL } from '@/utils/constants';

const PRIMARY_ITEMS = [
    { to: '/', label: 'Home', icon: Home },
    { to: '/search', label: 'Explore', icon: Compass },
    { to: '/favorites', label: 'Library', icon: Library },
] as const;

export function MobileNav() {
    const location = useLocation();
    const navigate = useNavigate();
    const currentSong = usePlayerStore(s => s.currentSong);
    const queueCount = usePlayerStore(s => s.queue.length);
    const [moreOpen, setMoreOpen] = useState(false);
    const moreContainerRef = useRef<HTMLDivElement>(null);
    const moreButtonRef = useRef<HTMLButtonElement>(null);
    const native = isNative();

    const isMoreRouteActive =
        location.pathname === '/queue' || location.pathname === '/now-playing';

    useEffect(() => {
        if (!moreOpen) return;
        const handlePointerDown = (event: PointerEvent) => {
            if (moreContainerRef.current && !moreContainerRef.current.contains(event.target as Node)) {
                setMoreOpen(false);
            }
        };
        const handleKeyDown = (event: KeyboardEvent) => {
            if (event.key === 'Escape') {
                setMoreOpen(false);
                moreButtonRef.current?.focus();
            }
        };
        document.addEventListener('pointerdown', handlePointerDown);
        document.addEventListener('keydown', handleKeyDown);
        return () => {
            document.removeEventListener('pointerdown', handlePointerDown);
            document.removeEventListener('keydown', handleKeyDown);
        };
    }, [moreOpen]);

    const goTo = (path: string) => {
        setMoreOpen(false);
        navigate(path);
    };

    return (
        <nav
            aria-label="Mobile navigation"
            className="pointer-events-none mx-auto flex w-full max-w-[480px] items-center justify-between gap-2.5 px-3 pt-0.5 pb-[max(12px,env(safe-area-inset-bottom))] min-[390px]:gap-3 min-[390px]:px-4 min-[390px]:pb-[max(14px,env(safe-area-inset-bottom))]"
        >
            {/* Inset floating rounded capsule containing 3 evenly spaced primary actions */}
            <div
                role="group"
                aria-label="Primary sections"
                className="pointer-events-auto grid h-14 min-w-0 flex-1 grid-cols-3 items-center gap-1 rounded-full border border-[var(--border-strong)] bg-card p-[5px] shadow-[0_8px_24px_rgba(20,25,35,0.08),0_2px_6px_rgba(20,25,35,0.04)]"
            >
                {PRIMARY_ITEMS.map(({ to, label, icon: Icon }) => {
                    const isActive = location.pathname === to;
                    return (
                        <NavLink
                            key={to}
                            to={to}
                            end={to === '/'}
                            aria-label={label}
                            title={label}
                            onClick={() => setMoreOpen(false)}
                            className={cn(
                                'inline-flex h-11 min-w-11 w-full items-center justify-center rounded-full border transition-all duration-150 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                                isActive
                                    ? 'border-primary/22 bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                                    : 'border-transparent bg-transparent text-secondary-foreground hover:bg-surface-hover hover:text-foreground',
                            )}
                        >
                            <Icon
                                className="size-[22px] shrink-0"
                                strokeWidth={isActive ? 2.25 : 1.9}
                                aria-hidden="true"
                            />
                            <span className="sr-only">{label}</span>
                        </NavLink>
                    );
                })}
            </div>

            {/* Separate circular More control on the right */}
            <div ref={moreContainerRef} className="pointer-events-auto relative shrink-0">
                {moreOpen && (
                    <div
                        role="menu"
                        aria-label="More options"
                        className="absolute right-0 bottom-[calc(100%+10px)] z-50 w-52 rounded-2xl border border-[var(--border-strong)] bg-card p-1.5 shadow-[0_14px_34px_rgba(20,25,35,0.16)]"
                    >
                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => goTo('/queue')}
                            className={cn(
                                'flex w-full min-h-11 items-center justify-between gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition-colors',
                                location.pathname === '/queue'
                                    ? 'bg-[var(--brand-soft)] text-[var(--brand-ink)] font-semibold'
                                    : 'text-foreground hover:bg-surface-hover',
                            )}
                        >
                            <span className="flex items-center gap-2.5">
                                <ListMusic className="size-4 shrink-0 text-primary" aria-hidden="true" />
                                <span>Queue</span>
                            </span>
                            {queueCount > 0 && (
                                <span className="rounded-full bg-surface px-2 py-0.5 text-[11px] font-semibold tabular-nums text-secondary-foreground">
                                    {queueCount}
                                </span>
                            )}
                        </button>

                        {currentSong && (
                            <button
                                type="button"
                                role="menuitem"
                                onClick={() => goTo('/now-playing')}
                                className="flex w-full min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium text-foreground transition-colors hover:bg-surface-hover"
                            >
                                <Disc3 className="size-4 shrink-0 text-[var(--progress-accent)]" aria-hidden="true" />
                                <span>Now Playing</span>
                            </button>
                        )}

                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setMoreOpen(false);
                                useCatalogStore.getState().openSettings();
                            }}
                            className="flex w-full min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium text-foreground transition-colors hover:bg-surface-hover"
                        >
                            <Settings className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span>Settings</span>
                        </button>

                        <button
                            type="button"
                            role="menuitem"
                            onClick={() => {
                                setMoreOpen(false);
                                useUIStore.getState().setHelpDialogOpen(true);
                            }}
                            className="flex w-full min-h-11 items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium text-foreground transition-colors hover:bg-surface-hover"
                        >
                            <HelpCircle className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                            <span>Shortcuts &amp; Guide</span>
                        </button>

                        {!native && (
                            <a
                                role="menuitem"
                                href={MOBILE_APP_URL}
                                target="_blank"
                                rel="noopener noreferrer"
                                onClick={() => setMoreOpen(false)}
                                className="mt-1 flex w-full min-h-11 items-center justify-between gap-2 rounded-xl border-t border-border px-3 py-2 text-[13px] font-medium text-primary transition-colors hover:bg-surface-hover"
                            >
                                <span className="flex items-center gap-2.5">
                                    <Smartphone className="size-4 shrink-0" aria-hidden="true" />
                                    <span>Get Mobile App</span>
                                </span>
                                <ExternalLink className="size-3.5 shrink-0" aria-hidden="true" />
                            </a>
                        )}
                    </div>
                )}

                <button
                    ref={moreButtonRef}
                    type="button"
                    aria-label="More"
                    title="More"
                    aria-expanded={moreOpen}
                    aria-haspopup="menu"
                    onClick={() => setMoreOpen((prev) => !prev)}
                    className={cn(
                        'inline-flex size-14 items-center justify-center rounded-full border shadow-[0_8px_24px_rgba(20,25,35,0.08),0_2px_6px_rgba(20,25,35,0.04)] transition-all duration-150 active:scale-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                        moreOpen || isMoreRouteActive
                            ? 'border-primary bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                            : 'border-[var(--border-strong)] bg-card text-foreground hover:bg-surface-hover',
                    )}
                >
                    <MoreHorizontal className="size-[22px] shrink-0" aria-hidden="true" />
                    <span className="sr-only">More</span>
                </button>
            </div>
        </nav>
    );
}
