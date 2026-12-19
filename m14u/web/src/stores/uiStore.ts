/**
 * UI Store — controls transient UI state like panels, modals, and locale.
 */

import { create } from 'zustand';
import { isAudioQuality, type AudioQuality } from '@/lib/modules/playback/audioQuality';
import { persist, createJSONStorage } from 'zustand/middleware';
import type { SavedRef } from '@/services/music';
import type { ChannelRef } from '@/services/music/domain';
import type { ArtistGalleryTarget } from '@/services/music/homeCollections';
import { STORAGE_KEYS } from '@/utils/constants';

export const PANEL_WIDTHS = {
    SIDEBAR_DEFAULT: 220,
    SIDEBAR_MIN: 180,
    SIDEBAR_MAX: 360,
    RIGHT_DEFAULT: 340,
    RIGHT_MIN: 260,
    RIGHT_MAX: 540,
    MAIN_MIN: 320,
} as const;

export function clampPanelWidth(width: number, min: number, max: number): number {
    if (!Number.isFinite(width)) return min;
    return Math.min(max, Math.max(min, Math.round(width)));
}

export type SavedLibraryTarget = { kind: 'provider'; ref: SavedRef | ChannelRef } |
    { kind: 'local'; id: string } | ArtistGalleryTarget;

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
    if (preference === 'dark') return 'dark';
    if (preference === 'light') return 'light';
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
        return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
    }
    return 'light';
}

export function applyThemePreference(preference: ThemePreference): ResolvedTheme {
    const resolved = resolveTheme(preference);
    if (typeof document !== 'undefined') {
        const root = document.documentElement;
        root.classList.toggle('dark', resolved === 'dark');
        root.dataset.theme = resolved;
        root.style.colorScheme = resolved;
        const themeMeta = document.querySelector('meta[name="theme-color"]');
        if (themeMeta) {
            themeMeta.setAttribute('content', resolved === 'dark' ? '#12161d' : '#f3f5f8');
        }
    }
    if (typeof localStorage !== 'undefined') {
        try {
            localStorage.setItem(STORAGE_KEYS.THEME, preference);
        } catch {
            // Ignore quota or restricted storage errors
        }
    }
    return resolved;
}

function readInitialThemePreference(): ThemePreference {
    if (typeof localStorage === 'undefined') return 'system';
    try {
        const stored = localStorage.getItem(STORAGE_KEYS.THEME);
        if (stored === 'light' || stored === 'dark' || stored === 'system') {
            return stored;
        }
    } catch {
        // Ignore storage access errors
    }
    return 'system';
}

export type HomeFilterId = 'liked' | 'alreadyPlayed' | 'inQueue' | 'trending';

export const HOME_FILTER_IDS: readonly HomeFilterId[] = [
    'liked',
    'alreadyPlayed',
    'inQueue',
    'trending',
] as const;

interface UIStore {
    // Panel visibility
    isQueueOpen: boolean;
    isLyricsOpen: boolean;
    isHistoryOpen: boolean;
    isSidebarOpen: boolean;
    isSearchFocused: boolean;
    isHelpDialogOpen: boolean;
    savedLibraryDetailRequest: { target: SavedLibraryTarget } | null;
    openSavedLibraryDetail: (target: SavedLibraryTarget) => void;
    closeSavedLibraryDetail: () => void;

    // Desktop panel widths (px)
    sidebarWidth: number;
    rightPanelWidth: number;

    // Locale & theme
    userLocale: string;
    onboardingDone: boolean;
    themePreference: ThemePreference;
    audioQuality: AudioQuality;
    setAudioQuality: (quality: AudioQuality) => void;
    setThemePreference: (theme: ThemePreference) => void;
    toggleTheme: () => void;

    // Recent searches
    recentSearches: string[];
    searchViewMode: 'list' | 'grid';

    // Mobile now playing
    isNowPlayingExpanded: boolean;

    // Snackbar
    snackbar: string;

    // Global Top section language filter & Home attribute filters
    globalTopLanguage: string;
    setGlobalTopLanguage: (language: string) => void;
    homeFilters: HomeFilterId[];
    toggleHomeFilter: (filter: HomeFilterId) => void;
    setHomeFilters: (filters: HomeFilterId[]) => void;
    clearHomeFilters: () => void;

    // Actions
    toggleQueue: () => void;
    setQueueOpen: (open: boolean) => void;
    toggleLyrics: () => void;
    setLyricsOpen: (open: boolean) => void;
    toggleHistory: () => void;
    setHistoryOpen: (open: boolean) => void;
    setHelpDialogOpen: (open: boolean) => void;
    toggleSidebar: () => void;
    setSidebarOpen: (open: boolean) => void;
    setSidebarWidth: (width: number) => void;
    setRightPanelWidth: (width: number) => void;
    resetSidebarWidth: () => void;
    resetRightPanelWidth: () => void;
    setSearchFocused: (focused: boolean) => void;
    setUserLocale: (locale: string) => void;
    setOnboardingDone: () => void;
    addRecentSearch: (query: string) => void;
    clearRecentSearches: () => void;
    removeRecentSearch: (query: string) => void;
    setSearchViewMode: (mode: 'list' | 'grid') => void;
    setNowPlayingExpanded: (expanded: boolean) => void;
    setSnackbar: (message: string) => void;
}

export const useUIStore = create<UIStore>()(
    persist(
        (set, get) => ({
            isQueueOpen: false,
            isLyricsOpen: false,
            isHistoryOpen: false,
            isSidebarOpen: true,
            isSearchFocused: false,
            isHelpDialogOpen: false,
            savedLibraryDetailRequest: null,
            openSavedLibraryDetail: target => set({ savedLibraryDetailRequest: { target } }),
            closeSavedLibraryDetail: () => set({ savedLibraryDetailRequest: null }),
            sidebarWidth: PANEL_WIDTHS.SIDEBAR_DEFAULT,
            rightPanelWidth: PANEL_WIDTHS.RIGHT_DEFAULT,
            userLocale: '',
            onboardingDone: false,
            themePreference: readInitialThemePreference(),
            audioQuality: 'auto',
            setAudioQuality: (quality) => {
                if (isAudioQuality(quality) && get().audioQuality !== quality) set({ audioQuality: quality });
            },
            recentSearches: [],
            searchViewMode: 'list',
            isNowPlayingExpanded: false,
            snackbar: '',
            globalTopLanguage: '',
            homeFilters: [],

            setGlobalTopLanguage: (language: string) => set({ globalTopLanguage: language }),
            toggleHomeFilter: (filter) => set((s) => ({
                homeFilters: s.homeFilters.includes(filter)
                    ? s.homeFilters.filter((item) => item !== filter)
                    : [...s.homeFilters, filter],
            })),
            setHomeFilters: (filters) => set({
                homeFilters: Array.from(new Set(filters)),
            }),
            clearHomeFilters: () => set({ homeFilters: [] }),

            toggleQueue: () => set(s => ({
                isQueueOpen: !s.isQueueOpen,
                isLyricsOpen: !s.isQueueOpen ? false : s.isLyricsOpen,
                isHistoryOpen: !s.isQueueOpen ? false : s.isHistoryOpen,
            })),
            setQueueOpen: (open) => set(s => ({
                isQueueOpen: open,
                isLyricsOpen: open ? false : s.isLyricsOpen,
                isHistoryOpen: open ? false : s.isHistoryOpen,
            })),

            toggleLyrics: () => set(s => ({
                isLyricsOpen: !s.isLyricsOpen,
                isQueueOpen: !s.isLyricsOpen ? false : s.isQueueOpen,
                isHistoryOpen: !s.isLyricsOpen ? false : s.isHistoryOpen,
            })),
            setLyricsOpen: (open) => set(s => ({
                isLyricsOpen: open,
                isQueueOpen: open ? false : s.isQueueOpen,
                isHistoryOpen: open ? false : s.isHistoryOpen,
            })),

            toggleHistory: () => set(s => ({
                isHistoryOpen: !s.isHistoryOpen,
                isQueueOpen: !s.isHistoryOpen ? false : s.isQueueOpen,
                isLyricsOpen: !s.isHistoryOpen ? false : s.isLyricsOpen,
            })),
            setHistoryOpen: (open) => set(s => ({
                isHistoryOpen: open,
                isQueueOpen: open ? false : s.isQueueOpen,
                isLyricsOpen: open ? false : s.isLyricsOpen,
            })),
            setHelpDialogOpen: (open) => set({ isHelpDialogOpen: open }),

            toggleSidebar: () => set(s => ({ isSidebarOpen: !s.isSidebarOpen })),
            setSidebarOpen: (open) => set({ isSidebarOpen: open }),
            setSidebarWidth: (width) => set({
                sidebarWidth: clampPanelWidth(width, PANEL_WIDTHS.SIDEBAR_MIN, PANEL_WIDTHS.SIDEBAR_MAX),
            }),
            setRightPanelWidth: (width) => set({
                rightPanelWidth: clampPanelWidth(width, PANEL_WIDTHS.RIGHT_MIN, PANEL_WIDTHS.RIGHT_MAX),
            }),
            resetSidebarWidth: () => set({ sidebarWidth: PANEL_WIDTHS.SIDEBAR_DEFAULT }),
            resetRightPanelWidth: () => set({ rightPanelWidth: PANEL_WIDTHS.RIGHT_DEFAULT }),

            setSearchFocused: (focused) => set({ isSearchFocused: focused }),

            setUserLocale: (locale) => set({ userLocale: locale }),
            setOnboardingDone: () => set({ onboardingDone: true }),
            setThemePreference: (theme) => {
                const next: ThemePreference = theme === 'light' || theme === 'dark' || theme === 'system'
                    ? theme
                    : 'system';
                applyThemePreference(next);
                set({ themePreference: next });
            },
            toggleTheme: () => set((state) => {
                const next: ThemePreference = resolveTheme(state.themePreference) === 'dark' ? 'light' : 'dark';
                applyThemePreference(next);
                return { themePreference: next };
            }),

            addRecentSearch: (query) => set(state => {
                const filtered = state.recentSearches.filter(s => s !== query);
                return {
                    recentSearches: [query, ...filtered].slice(0, 20),
                };
            }),
            clearRecentSearches: () => set({ recentSearches: [] }),
            removeRecentSearch: (query) => set(state => ({
                recentSearches: state.recentSearches.filter(s => s !== query),
            })),
            setSearchViewMode: (mode) => set({ searchViewMode: mode }),
            setNowPlayingExpanded: (expanded) => set({ isNowPlayingExpanded: expanded }),
            setSnackbar: (message) => set({ snackbar: message }),
        }),
        {
            name: STORAGE_KEYS.USER_LOCALE,
            storage: createJSONStorage(() => localStorage),
            partialize: (state) => ({
                userLocale: state.userLocale,
                onboardingDone: state.onboardingDone,
                themePreference: state.themePreference,
                audioQuality: state.audioQuality,
                recentSearches: state.recentSearches,
                sidebarWidth: state.sidebarWidth,
                rightPanelWidth: state.rightPanelWidth,
            }),
            merge: (persisted, current) => {
                const saved = persisted as Partial<UIStore> | undefined;
                const audioQuality = isAudioQuality(saved?.audioQuality) ? saved.audioQuality : 'auto';
                return { ...current, ...saved, audioQuality, setAudioQuality: current.setAudioQuality };
            },
            onRehydrateStorage: () => (state) => {
                if (state) {
                    applyThemePreference(state.themePreference);
                }
            },
        }
    )
);
