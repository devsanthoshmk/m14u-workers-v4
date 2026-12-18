import { useCallback, useState, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import {
    Search,
    Play,
    Pause,
    RefreshCw,
    Sparkles,
    Disc3,
    Languages,
    ShieldCheck,
    AlertCircle,
    ChevronLeft,
    ChevronRight,
    ChevronDown,
    Globe,
    Heart,
    Check,
    ListPlus,
} from 'lucide-react';
import { MobileAppPromo } from '@/components/MobileAppPromo';
import { Button } from '@/components/ui/button';
import { Link } from 'react-router-dom';
import { usePlayerStore } from '@/stores/playerStore';
import { useUIStore, type HomeFilterId } from '@/stores/uiStore';
import { SongCard } from '@/components/song/SongCard';
import { TrackArtwork } from '@/components/song/TrackArtwork';
import { compactTrackArtworkUrls } from '@/utils/trackArtwork';
import { matchesCatalog, useCatalogStore } from '@/stores/catalogStore';
import { toPlayerTrack } from '@/services/music/appAdapters';
import { playCatalogSelection } from '@/services/catalogPlayback';
import { useListeningPreferences, MUSIC_LANGUAGES } from '@/stores/listeningPreferences';
import { normalizeMusicLanguages } from '@/lib/utils/musicLanguage';
import { useHomeRevealToken, useHomeScrollReadiness } from '@/lib/utils/routeScrollState';
import { useHomeCollections } from '@/hooks/useHomeCollections';
import {
    BrowseCategoriesShelf,
    GeneratedMixesShelf,
    ProviderCollectionShelf,
    ProviderEntityCard,
    UserPlaylistsShelf,
} from '@/components/home/CollectionShelves';
import { HomeCollectionSheet } from '@/components/home/HomeCollectionSheet';
import { AddToPlaylistDialog } from '@/components/home/AddToPlaylistDialog';
import { isNative } from '@/lib/utils/platform';
import { LOCALE_OPTIONS } from '@/utils/constants';
import { cn } from '@/lib/utils';
import { refKey, type ImportSource, type PresentedEntity } from '@/services/music';
import { FALLBACK_OPEN_TRACKS, type LanguageShelfData } from '@/services/homeDiscovery';
import { appMusic } from '@/services/music/appCollections';
import type { TrackItem } from '@/types/music';
import {
    computeShelfScrollState,
    getQuickPicksLayout,
    type ShelfScrollState,
} from './quickPicksLayout';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const EMPTY_SHELF_SCROLL_STATE: ShelfScrollState = {
    hasOverflow: false,
    canPrev: false,
    canNext: false,
};

const ALL_GLOBAL_TOP_OPTIONS = [
    { value: '', label: 'All languages', shortLabel: 'ALL' },
    ...LOCALE_OPTIONS.map((o) => ({ ...o, shortLabel: o.label })),
];

const HOME_FILTER_OPTIONS: ReadonlyArray<{ id: HomeFilterId; label: string }> = [
    { id: 'liked', label: 'Liked' },
    { id: 'alreadyPlayed', label: 'Already played' },
    { id: 'inQueue', label: 'In queue' },
    { id: 'trending', label: 'Trending' },
];

const EMPTY_LANGUAGE_SHELVES: LanguageShelfData[] = [];

export function HomePage({ isActive = true }: { isActive?: boolean }) {
    const history = usePlayerStore(s => s.listeningHistory);
    const favorites = usePlayerStore(s => s.favorites);
    const queue = usePlayerStore(s => s.queue);
    const currentSongId = usePlayerStore(s => s.currentSong?.id);
    const isPlaying = usePlayerStore(s => s.isPlaying);
    const togglePlay = usePlayerStore(s => s.togglePlay);
    const toggleFavorite = usePlayerStore(s => s.toggleFavorite);
    const removeFromHistory = usePlayerStore(s => s.removeFromHistory);
    const setQueue = usePlayerStore(s => s.setQueue);

    const provider = useCatalogStore(s => s.provider);
    const openSettings = useCatalogStore(s => s.openSettings);
    const chooseCatalog = useCatalogStore(s => s.choose);

    const languages = useListeningPreferences(s => s.languages);
    const normalizedLanguages = useMemo(() => normalizeMusicLanguages(languages), [languages]);
    const globalTopLanguage = useUIStore(s => s.globalTopLanguage);
    const setGlobalTopLanguage = useUIStore(s => s.setGlobalTopLanguage);
    const homeFilters = useUIStore(s => s.homeFilters);
    const toggleHomeFilter = useUIStore(s => s.toggleHomeFilter);
    const clearHomeFilters = useUIStore(s => s.clearHomeFilters);

    const native = isNative();
    const home = useHomeCollections({ active: isActive, loadSongs: false });
    const revealToken = useHomeRevealToken();
    const revealTokenRef = useRef(revealToken);
    useLayoutEffect(() => {
        revealTokenRef.current = revealToken;
    }, [revealToken]);

    const [openPopover, setOpenPopover] = useState<'language' | 'filters' | null>(null);
    const [quickImportState, setQuickImportState] = useState<{ source: ImportSource; label: string; scope: string } | null>(null);
    const filterBarRef = useRef<HTMLElement>(null);

    useEffect(() => {
        if (!openPopover) return;
        const handleOutside = (event: PointerEvent) => {
            if (filterBarRef.current && !filterBarRef.current.contains(event.target as Node)) {
                setOpenPopover(null);
            }
        };
        const handleEscape = (event: KeyboardEvent) => {
            if (event.key === 'Escape') setOpenPopover(null);
        };
        document.addEventListener('pointerdown', handleOutside);
        document.addEventListener('keydown', handleEscape);
        return () => {
            document.removeEventListener('pointerdown', handleOutside);
            document.removeEventListener('keydown', handleEscape);
        };
    }, [openPopover]);

    // Recently played filtered by catalog
    const recent = useMemo(
        () => history.filter(({ song }) => matchesCatalog(provider, song.id)),
        [history, provider],
    );
    const recentShelfRef = useRef<HTMLDivElement>(null);
    const [recentColumns, setRecentColumns] = useState(0);
    const recentCount = recent.length;
    useEffect(() => {
        const shelf = recentShelfRef.current;
        const card = shelf?.firstElementChild;
        if (!shelf || !card) return;
        const measure = () => {
            const gap = parseFloat(getComputedStyle(shelf).columnGap) || 0;
            const width = card.getBoundingClientRect().width;
            if (width > 0) setRecentColumns(Math.max(1, Math.floor((shelf.clientWidth + gap) / (width + gap))));
        };
        const observer = new ResizeObserver(measure);
        observer.observe(shelf);
        observer.observe(card);
        return () => observer.disconnect();
    }, [recentCount, provider]);
    const recentRows = recentColumns > 0 && recentCount >= recentColumns * 2 ? 2 : 1;
    const seedTrack = recent[0]?.song || history[0]?.song || null;

    // Discovery states (completedKey is stored atomically with the payload it describes)
    const [androidState, setAndroidState] = useState<{
        completedKey: string | null;
        settledKey: string | null;
        data: { seed: TrackItem | null; tracks: TrackItem[] };
    }>({
        completedKey: null,
        settledKey: null,
        data: { seed: null, tracks: [] },
    });
    const [openAudioState, setOpenAudioState] = useState<{
        completedKey: string | null;
        settledKey: string | null;
        tracks: TrackItem[];
    }>({
        completedKey: null,
        settledKey: null,
        tracks: FALLBACK_OPEN_TRACKS,
    });
    const [forYouState, setForYouState] = useState<{
        completedKey: string | null;
        settledKey: string | null;
        data: { seed: TrackItem | null; tracks: TrackItem[] };
    }>({
        completedKey: null,
        settledKey: null,
        data: { seed: null, tracks: [] },
    });

    // JioSaavn language shelves (one shelf per selected language)
    const [shelvesState, setShelvesState] = useState<{
        completedKey: string | null;
        settledKey: string | null;
        shelves: LanguageShelfData[];
    }>({
        completedKey: null,
        settledKey: null,
        shelves: [],
    });

    // JioSaavn Global Top section (local language filter)
    const [globalTopState, setGlobalTopState] = useState<{
        completedKey: string | null;
        settledKey: string | null;
        tracks: TrackItem[];
        error: string | null;
    }>({
        completedKey: null,
        settledKey: null,
        tracks: [],
        error: null,
    });

    const [reloadKey, setReloadKey] = useState(0);
    const retryDiscovery = useCallback(() => setReloadKey(k => k + 1), [setReloadKey]);

    const androidData = androidState.data;
    const openAudioTracks = openAudioState.tracks;
    const jioSaavnForYou = forYouState.data;
    const jioSaavnShelves = normalizedLanguages.length === 0 ? EMPTY_LANGUAGE_SHELVES : shelvesState.shelves;
    const globalTopTracks = globalTopState.tracks;

    const androidCompletedKeyRef = useRef(androidState.completedKey);
    const openAudioCompletedKeyRef = useRef(openAudioState.completedKey);
    const forYouCompletedKeyRef = useRef(forYouState.completedKey);
    const shelvesCompletedKeyRef = useRef(shelvesState.completedKey);
    const globalTopCompletedKeyRef = useRef(globalTopState.completedKey);
    useLayoutEffect(() => {
        androidCompletedKeyRef.current = androidState.completedKey;
        openAudioCompletedKeyRef.current = openAudioState.completedKey;
        forYouCompletedKeyRef.current = forYouState.completedKey;
        shelvesCompletedKeyRef.current = shelvesState.completedKey;
        globalTopCompletedKeyRef.current = globalTopState.completedKey;
    }, [
        androidState.completedKey,
        openAudioState.completedKey,
        forYouState.completedKey,
        shelvesState.completedKey,
        globalTopState.completedKey,
    ]);

    const languagesKey = normalizedLanguages.join(',');
    const androidDiscoveryKey = JSON.stringify([
        'android',
        native,
        home.catalogKey,
        provider,
        languagesKey,
        seedTrack?.id ?? '',
        seedTrack?.author ?? '',
        seedTrack?.title ?? '',
        reloadKey,
    ]);
    const openAudioDiscoveryKey = JSON.stringify(['open-audio', native, provider, reloadKey]);
    const currentDiscoveryKey = native ? androidDiscoveryKey : openAudioDiscoveryKey;
    const forYouKey = JSON.stringify(['saavn-for-you', native, provider, languagesKey, seedTrack?.id ?? '', reloadKey]);
    const shelvesKey = JSON.stringify(['shelves', native, provider, languagesKey, reloadKey]);
    const globalTopKey = JSON.stringify(['global-top', native, provider, globalTopLanguage, reloadKey]);

    const [discoveryAttempt, setDiscoveryAttempt] = useState(() => ({ key: currentDiscoveryKey, attempt: 1 }));
    if (discoveryAttempt.key !== currentDiscoveryKey) {
        setDiscoveryAttempt({ key: currentDiscoveryKey, attempt: discoveryAttempt.attempt + 1 });
    }
    const [forYouAttempt, setForYouAttempt] = useState(() => ({ key: forYouKey, attempt: 1 }));
    if (forYouAttempt.key !== forYouKey) {
        setForYouAttempt({ key: forYouKey, attempt: forYouAttempt.attempt + 1 });
    }
    const [shelvesAttempt, setShelvesAttempt] = useState(() => ({ key: shelvesKey, attempt: 1 }));
    if (shelvesAttempt.key !== shelvesKey) {
        setShelvesAttempt({ key: shelvesKey, attempt: shelvesAttempt.attempt + 1 });
    }
    const [globalTopAttempt, setGlobalTopAttempt] = useState(() => ({ key: globalTopKey, attempt: 1 }));
    if (globalTopAttempt.key !== globalTopKey) {
        setGlobalTopAttempt({ key: globalTopKey, attempt: globalTopAttempt.attempt + 1 });
    }

    const discoveryRevealTag = `${currentDiscoveryKey}#reveal:${revealToken}#attempt:${discoveryAttempt.attempt}`;
    const forYouRevealTag = `${forYouKey}#reveal:${revealToken}#attempt:${forYouAttempt.attempt}`;
    const shelvesRevealTag = `${shelvesKey}#reveal:${revealToken}#attempt:${shelvesAttempt.attempt}`;
    const globalTopRevealTag = `${globalTopKey}#reveal:${revealToken}#attempt:${globalTopAttempt.attempt}`;

    const isGeneralLoading = native
        ? androidState.completedKey !== currentDiscoveryKey && androidState.settledKey !== discoveryRevealTag
        : provider === 'open-audio'
        ? openAudioState.completedKey !== currentDiscoveryKey && openAudioState.settledKey !== discoveryRevealTag
        : false;

    const isForYouLoading =
        !native &&
        provider === 'jiosaavn' &&
        forYouState.completedKey !== forYouKey &&
        forYouState.settledKey !== forYouRevealTag;

    const isShelvesLoading =
        !native &&
        provider === 'jiosaavn' &&
        normalizedLanguages.length > 0 &&
        shelvesState.completedKey !== shelvesKey &&
        shelvesState.settledKey !== shelvesRevealTag;

    const isGlobalTopLoading =
        !native &&
        provider === 'jiosaavn' &&
        globalTopState.completedKey !== globalTopKey &&
        globalTopState.settledKey !== globalTopRevealTag;

    const globalTopError =
        globalTopState.completedKey === globalTopKey ? null : globalTopState.error;

    const activeLanguagesLabel = languages.length > 0
        ? languages
              .map(code => MUSIC_LANGUAGES.find(l => l.value === code)?.label || code)
              .join(', ')
        : '';

    const globalTopLanguageOption = ALL_GLOBAL_TOP_OPTIONS.find(o => o.value === globalTopLanguage);
    const globalTopLanguageLabel = globalTopLanguageOption?.value ? globalTopLanguageOption.label : '';

    // Load Android or Open Audio discovery
    useEffect(() => {
        if (!isActive || (provider === 'jiosaavn' && !native)) return;
        const completedKey = native ? androidCompletedKeyRef.current : openAudioCompletedKeyRef.current;
        if (completedKey === currentDiscoveryKey) return;

        let isMounted = true;
        const controller = new AbortController();
        const settledTag = `${currentDiscoveryKey}#reveal:${revealTokenRef.current}#attempt:${discoveryAttempt.attempt}`;

        async function loadContent() {
            try {
                if (native) {
                    const result = await appMusic.home.recommendations(seedTrack, languages, controller.signal);
                    if (!isMounted || controller.signal.aborted) return;
                    setAndroidState({
                        completedKey: result.ok ? currentDiscoveryKey : null,
                        settledKey: result.ok ? currentDiscoveryKey : settledTag,
                        data: { seed: result.seed, tracks: result.tracks },
                    });
                } else if (provider === 'open-audio') {
                    const result = await appMusic.home.featuredAudio(controller.signal);
                    if (!isMounted || controller.signal.aborted) return;
                    setOpenAudioState({
                        completedKey: result.ok ? currentDiscoveryKey : null,
                        settledKey: result.ok ? currentDiscoveryKey : settledTag,
                        tracks: result.tracks,
                    });
                }
            } catch (err) {
                if (isMounted && !controller.signal.aborted) {
                    console.warn('[HomePage] Discovery failed:', err);
                    if (native) {
                        setAndroidState(prev => ({
                            completedKey: null,
                            settledKey: settledTag,
                            data: prev.data,
                        }));
                    } else if (provider === 'open-audio') {
                        setOpenAudioState({
                            completedKey: null,
                            settledKey: settledTag,
                            tracks: FALLBACK_OPEN_TRACKS,
                        });
                    }
                }
            }
        }

        void loadContent();

        return () => {
            isMounted = false;
            controller.abort();
        };
    }, [isActive, native, provider, languages, languagesKey, seedTrack, reloadKey, currentDiscoveryKey, discoveryAttempt.attempt]);

    // Load JioSaavn For You personalized picks
    useEffect(() => {
        if (!isActive || native || provider !== 'jiosaavn') return;
        if (forYouCompletedKeyRef.current === forYouKey) return;

        let isMounted = true;
        const controller = new AbortController();
        const settledTag = `${forYouKey}#reveal:${revealTokenRef.current}#attempt:${forYouAttempt.attempt}`;
        const recentSongs = recent.map(r => r.song);

        async function loadForYou() {
            try {
                const result = await appMusic.home.personalized({
                    recentTracks: recentSongs,
                    languages,
                    limit: 14,
                    signal: controller.signal,
                });
                if (!isMounted || controller.signal.aborted) return;
                setForYouState({
                    completedKey: result.ok ? forYouKey : null,
                    settledKey: result.ok ? forYouKey : settledTag,
                    data: { seed: result.seed, tracks: result.tracks },
                });
            } catch (err) {
                if (isMounted && !controller.signal.aborted) {
                    console.warn('[HomePage] For You failed:', err);
                    setForYouState(prev => ({
                        completedKey: null,
                        settledKey: settledTag,
                        data: prev.data,
                    }));
                }
            }
        }

        void loadForYou();

        return () => {
            isMounted = false;
            controller.abort();
        };
    }, [isActive, native, provider, languages, recent, reloadKey, forYouKey, forYouAttempt.attempt]);

    // Load JioSaavn separate language shelves (bounded concurrency, no omission)
    useEffect(() => {
        if (!isActive || native || provider !== 'jiosaavn' || normalizedLanguages.length === 0) return;
        if (shelvesCompletedKeyRef.current === shelvesKey) return;

        let isMounted = true;
        const controller = new AbortController();
        const settledTag = `${shelvesKey}#reveal:${revealTokenRef.current}#attempt:${shelvesAttempt.attempt}`;
        const expectedCount = normalizedLanguages.length;

        async function loadShelves() {
            try {
                const results = await appMusic.home.languageShelves(languages, controller.signal);
                if (!isMounted || controller.signal.aborted) return;
                const isComplete =
                    results.length === expectedCount && results.every(shelf => !shelf.error);
                setShelvesState({
                    completedKey: isComplete ? shelvesKey : null,
                    settledKey: isComplete ? shelvesKey : settledTag,
                    shelves: results,
                });
            } catch (err) {
                if (isMounted && !controller.signal.aborted) {
                    console.warn('[HomePage] Shelves failed:', err);
                    setShelvesState(prev => ({
                        completedKey: null,
                        settledKey: settledTag,
                        shelves: prev.shelves,
                    }));
                }
            }
        }

        void loadShelves();

        return () => {
            isMounted = false;
            controller.abort();
        };
    }, [isActive, native, provider, languages, languagesKey, normalizedLanguages.length, reloadKey, shelvesKey, shelvesAttempt.attempt]);

    // Load JioSaavn Global Top section with local filter
    useEffect(() => {
        if (!isActive || native || provider !== 'jiosaavn') return;
        if (globalTopCompletedKeyRef.current === globalTopKey) return;

        let isMounted = true;
        const controller = new AbortController();
        const settledTag = `${globalTopKey}#reveal:${revealTokenRef.current}#attempt:${globalTopAttempt.attempt}`;

        async function loadGlobalTop() {
            try {
                const tracks = await appMusic.home.topTracks(globalTopLanguage, controller.signal);
                if (!isMounted || controller.signal.aborted) return;
                setGlobalTopState({
                    completedKey: globalTopKey,
                    settledKey: globalTopKey,
                    tracks,
                    error: null,
                });
            } catch (err) {
                if (isMounted && !controller.signal.aborted) {
                    console.warn('[HomePage] Global Top failed:', err);
                    setGlobalTopState({
                        completedKey: null,
                        settledKey: settledTag,
                        tracks: [],
                        error: err instanceof Error ? err.message : 'Failed to load Global Top',
                    });
                }
            }
        }

        void loadGlobalTop();

        return () => {
            isMounted = false;
            controller.abort();
        };
    }, [isActive, native, provider, globalTopLanguage, reloadKey, globalTopKey, globalTopAttempt.attempt]);

    const discoveryLaneReady = !isGeneralLoading;
    const forYouLaneReady = !isForYouLoading;
    const shelvesLaneReady = !isShelvesLoading;
    const globalTopLaneReady = !isGlobalTopLoading;

    useHomeScrollReadiness(isActive && discoveryLaneReady && forYouLaneReady && shelvesLaneReady && globalTopLaneReady);

    const handlePlayAll = useCallback((tracks: TrackItem[], startIndex = 0) => {
        if (tracks.length === 0) return;
        void setQueue(tracks, startIndex);
    }, [setQueue]);

    const playTrackList = useCallback((tracks: TrackItem[], index: number) => {
        void playCatalogSelection(tracks, index);
    }, []);

    // Real store-backed sets for multi-select attribute filters
    const favoriteIds = useMemo(
        () => new Set(favorites.map(f => f.song.id).filter(Boolean)),
        [favorites],
    );
    const playedIds = useMemo(
        () => new Set(history.map(h => h.song.id).filter(Boolean)),
        [history],
    );
    const queuedIds = useMemo(
        () => new Set(queue.map(q => q.song.id).filter(Boolean)),
        [queue],
    );
    const trendingIds = useMemo(() => {
        const list = native
            ? androidData.tracks
            : provider === 'open-audio'
                ? openAudioTracks
                : globalTopTracks;
        return new Set(list.map(t => t.id).filter(Boolean));
    }, [native, provider, androidData.tracks, openAudioTracks, globalTopTracks]);

    const matchesHomeFilters = useCallback((track: TrackItem): boolean => {
        if (homeFilters.length === 0) return true;
        for (const filter of homeFilters) {
            if (filter === 'liked' && !favoriteIds.has(track.id)) return false;
            if (filter === 'alreadyPlayed' && !playedIds.has(track.id)) return false;
            if (filter === 'inQueue' && !queuedIds.has(track.id)) return false;
            if (filter === 'trending' && !trendingIds.has(track.id)) return false;
        }
        return true;
    }, [homeFilters, favoriteIds, playedIds, queuedIds, trendingIds]);

    const filteredRecent = useMemo(
        () => recent.filter(({ song }) => matchesHomeFilters(song)),
        [recent, matchesHomeFilters],
    );

    const rawForYouTracks = useMemo(() => {
        if (native) return androidData.tracks;
        if (provider === 'open-audio') return openAudioTracks;
        return jioSaavnForYou.tracks.length > 0 ? jioSaavnForYou.tracks : globalTopTracks;
    }, [native, provider, androidData.tracks, openAudioTracks, jioSaavnForYou.tracks, globalTopTracks]);

    const filteredForYouTracks = useMemo(
        () => rawForYouTracks.filter(matchesHomeFilters),
        [rawForYouTracks, matchesHomeFilters],
    );

    const rawQuickPicks = useMemo(() => {
        if (native) return androidData.tracks;
        if (provider === 'open-audio') return openAudioTracks;
        return globalTopTracks;
    }, [native, provider, androidData.tracks, openAudioTracks, globalTopTracks]);

    const filteredQuickPicks = useMemo(
        () => rawQuickPicks.filter(matchesHomeFilters),
        [rawQuickPicks, matchesHomeFilters],
    );

    const filteredLanguageShelves = useMemo(
        () => jioSaavnShelves.map((shelf) => ({
            ...shelf,
            tracks: shelf.tracks.filter(matchesHomeFilters),
        })),
        [jioSaavnShelves, matchesHomeFilters],
    );

    type ForYouSlot =
        | { kind: 'track'; song: TrackItem; index: number }
        | { kind: 'entity'; item: PresentedEntity<'artist'> | PresentedEntity<'album'> | PresentedEntity<'playlist'> };

    const forYouMixedItems = useMemo((): ForYouSlot[] => {
        const songSlots: ForYouSlot[] = filteredForYouTracks.map((song, index) => ({
            kind: 'track',
            song,
            index,
        }));
        if (homeFilters.length > 0) return songSlots;

        const collectionPool: Array<PresentedEntity<'artist'> | PresentedEntity<'album'> | PresentedEntity<'playlist'>> = [];
        const artistsList = home.sections.artists.status === 'ready' ? home.sections.artists.items : [];
        const albumsList = home.sections.albums.status === 'ready' ? home.sections.albums.items : [];
        const playlistList = home.sections.providerPlaylists.status === 'ready' ? home.sections.providerPlaylists.items : [];

        const maxCollections = Math.min(6, Math.max(artistsList.length, albumsList.length, playlistList.length));
        for (let i = 0; i < maxCollections; i++) {
            if (artistsList[i]) collectionPool.push(artistsList[i]);
            if (playlistList[i]) collectionPool.push(playlistList[i]);
            else if (albumsList[i]) collectionPool.push(albumsList[i]);
        }

        if (collectionPool.length === 0) return songSlots;

        const mixed: ForYouSlot[] = [];
        let c = 0;
        for (let s = 0; s < songSlots.length; s++) {
            mixed.push(songSlots[s]);
            if (c < collectionPool.length && s < 10) {
                mixed.push({ kind: 'entity', item: collectionPool[c++] });
            }
        }
        return mixed;
    }, [
        filteredForYouTracks,
        homeFilters.length,
        home.sections.artists.status,
        home.sections.artists.items,
        home.sections.albums.status,
        home.sections.albums.items,
        home.sections.providerPlaylists.status,
        home.sections.providerPlaylists.items,
    ]);

    const hasActiveFilters = homeFilters.length > 0 || (!native && provider === 'jiosaavn' && Boolean(globalTopLanguage));
    const hasFilterEmptyState =
        homeFilters.length > 0 &&
        !isGeneralLoading &&
        !isForYouLoading &&
        !isGlobalTopLoading &&
        !isShelvesLoading &&
        filteredRecent.length === 0 &&
        filteredForYouTracks.length === 0 &&
        filteredQuickPicks.length === 0 &&
        filteredLanguageShelves.every((s) => s.tracks.length === 0);

    const filterStatusSummary = useMemo(() => {
        const parts: string[] = [];
        if (!native && provider === 'jiosaavn' && globalTopLanguageLabel) {
            parts.push(`Language: ${globalTopLanguageLabel}`);
        }
        if (homeFilters.length > 0) {
            const labels = HOME_FILTER_OPTIONS
                .filter(opt => homeFilters.includes(opt.id))
                .map(opt => opt.label);
            parts.push(labels.join(', '));
        }
        return parts.length > 0 ? parts.join(' · ') : 'Showing all home shelves';
    }, [native, provider, globalTopLanguageLabel, homeFilters]);

    const forYouScrollRef = useRef<HTMLDivElement>(null);
    const quickPicksSectionRef = useRef<HTMLElement>(null);
    const quickPicksScrollRef = useRef<HTMLDivElement>(null);
    const [quickPicksContainerWidth, setQuickPicksContainerWidth] = useState(0);
    const [quickPicksScroll, setQuickPicksScroll] = useState<ShelfScrollState>(EMPTY_SHELF_SCROLL_STATE);

    const scrollShelf = useCallback((ref: React.RefObject<HTMLDivElement | null>, dir: -1 | 1) => {
        ref.current?.scrollBy({ left: dir * 360, behavior: 'smooth' });
    }, []);

    const scrollQuickPicks = useCallback((dir: -1 | 1) => {
        const el = quickPicksScrollRef.current;
        if (!el) return;
        const step = Math.max(340, Math.round(el.clientWidth * 0.7));
        el.scrollBy({ left: dir * step, behavior: 'smooth' });
    }, []);

    const handleResetAllFilters = useCallback(() => {
        clearHomeFilters();
        if (!native && provider === 'jiosaavn' && globalTopLanguage) {
            setGlobalTopLanguage('');
        }
    }, [clearHomeFilters, native, provider, globalTopLanguage, setGlobalTopLanguage]);

    const quickImportScope = `${revealToken}:${native}:${provider}:${languagesKey}`;
    const quickImportTarget = useMemo(
        () => (isActive && quickImportState?.scope === quickImportScope
            ? { source: quickImportState.source, label: quickImportState.label }
            : null),
        [isActive, quickImportState, quickImportScope],
    );

    const isQuickPicksLoading = (!native && provider === 'jiosaavn' && isGlobalTopLoading)
        || ((native || provider === 'open-audio') && isGeneralLoading);
    const isQuickPicksError = !isQuickPicksLoading && !native && provider === 'jiosaavn' && Boolean(globalTopError);
    const quickPicksLayout = useMemo(
        () => getQuickPicksLayout(filteredQuickPicks.length, quickPicksContainerWidth),
        [filteredQuickPicks.length, quickPicksContainerWidth],
    );

    useIsomorphicLayoutEffect(() => {
        if (!isActive) return;
        const section = quickPicksSectionRef.current;
        if (!section) return;
        const measure = () => {
            const nextWidth = Math.round(section.clientWidth);
            if (nextWidth > 0) {
                setQuickPicksContainerWidth((prev) => (prev === nextWidth ? prev : nextWidth));
            }
        };
        measure();
        if (typeof ResizeObserver === 'undefined') return;
        const observer = new ResizeObserver(measure);
        observer.observe(section);
        return () => observer.disconnect();
    }, [hasFilterEmptyState, isActive, revealToken]);

    useIsomorphicLayoutEffect(() => {
        if (!isActive) return;
        const el = quickPicksScrollRef.current;
        if (isQuickPicksLoading || isQuickPicksError || quickPicksLayout.mode !== 'shelf' || !el) {
            setQuickPicksScroll((prev) => (prev.hasOverflow || prev.canPrev || prev.canNext ? EMPTY_SHELF_SCROLL_STATE : prev));
            return;
        }
        const updateScroll = () => {
            const next = computeShelfScrollState(el.scrollLeft, el.clientWidth, el.scrollWidth);
            setQuickPicksScroll((prev) => (
                prev.hasOverflow === next.hasOverflow
                && prev.canPrev === next.canPrev
                && prev.canNext === next.canNext
                    ? prev
                    : next
            ));
        };
        updateScroll();
        el.addEventListener('scroll', updateScroll, { passive: true });
        if (typeof ResizeObserver === 'undefined') {
            return () => el.removeEventListener('scroll', updateScroll);
        }
        const observer = new ResizeObserver(updateScroll);
        observer.observe(el);
        return () => {
            el.removeEventListener('scroll', updateScroll);
            observer.disconnect();
        };
    }, [isActive, revealToken, isQuickPicksLoading, isQuickPicksError, quickPicksLayout.mode, filteredQuickPicks, quickPicksContainerWidth]);

    const showQuickPicksArrows = !isQuickPicksLoading
        && !isQuickPicksError
        && quickPicksLayout.mode === 'shelf'
        && quickPicksScroll.hasOverflow;

    const quickPicksResponsiveGridClass = quickPicksLayout.columns === 1
        ? 'grid-cols-1'
        : quickPicksLayout.columns === 2
            ? 'grid-cols-1 sm:grid-cols-2'
            : quickPicksLayout.columns === 3
                ? 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3'
                : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4';

    return useMemo(() => (
        <div className="w-full min-h-full px-3 sm:px-5 lg:px-7 py-3.5 md:py-5 pb-6 space-y-6 md:space-y-8">
            <HomeCollectionSheet
                selection={home.selection}
                userPlaylists={home.sections.userPlaylists.items}
                onClose={home.closeSelection}
                onPlay={home.play}
                onPlayRow={home.playRow}
                onLoadMore={home.loadMore}
                onRetrySelection={() => {
                    if (home.selection?.target) {
                        void home.select(home.selection.target);
                    }
                }}
                onCreatePlaylist={home.createPlaylist}
                onEditPlaylist={home.editPlaylist}
                onImportInto={home.importInto}
                onOpenLocalPlaylist={(id) => {
                    void home.select({ kind: 'local', id });
                }}
            />

            <AddToPlaylistDialog
                target={quickImportTarget}
                userPlaylists={home.sections.userPlaylists.items}
                onClose={() => setQuickImportState(null)}
                onCreatePlaylist={home.createPlaylist}
                onImportInto={home.importInto}
                onOpenPlaylist={(id) => {
                    void home.select({ kind: 'local', id });
                }}
            />

            {/* ─── Desktop Filter Bar ─── */}
            <section
                ref={filterBarRef}
                aria-label="Home feed filters"
                className="hidden md:flex items-center justify-between flex-wrap gap-3 pb-1"
            >
                <div className="flex items-center gap-2.5 flex-wrap">
                    {!native && provider === 'jiosaavn' && (
                        <div className="relative">
                            <button
                                type="button"
                                aria-expanded={openPopover === 'language'}
                                aria-haspopup="listbox"
                                onClick={() => setOpenPopover(prev => prev === 'language' ? null : 'language')}
                                className={cn(
                                    'inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                                    globalTopLanguage
                                        ? 'border-primary bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                                        : 'border-[var(--border-strong)] bg-card text-foreground hover:bg-surface-hover',
                                )}
                            >
                                <span>Language: {globalTopLanguageLabel || 'ALL'}</span>
                                <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                            </button>

                            {openPopover === 'language' && (
                                <div
                                    role="listbox"
                                    aria-label="Select Global Top language"
                                    className="absolute left-0 top-[calc(100%+6px)] z-40 max-h-72 min-w-[224px] overflow-y-auto rounded-[14px] border border-[var(--border-strong)] bg-card p-2 shadow-[0_14px_34px_rgba(20,25,35,0.12)] scrollbar-thin"
                                >
                                    {ALL_GLOBAL_TOP_OPTIONS.map((option) => {
                                        const selected = globalTopLanguage === option.value;
                                        return (
                                            <button
                                                key={option.value || 'all'}
                                                type="button"
                                                role="option"
                                                aria-selected={selected}
                                                onClick={() => {
                                                    setGlobalTopLanguage(option.value);
                                                    setOpenPopover(null);
                                                }}
                                                className={cn(
                                                    'flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
                                                    selected
                                                        ? 'bg-[var(--brand-soft)] font-semibold text-[var(--brand-ink)]'
                                                        : 'font-medium text-foreground hover:bg-surface-hover',
                                                )}
                                            >
                                                <span>{option.label}</span>
                                                <span
                                                    aria-hidden="true"
                                                    className={cn(
                                                        'inline-flex size-4 items-center justify-center rounded border text-[11px]',
                                                        selected
                                                            ? 'border-primary bg-primary text-primary-foreground'
                                                            : 'border-[var(--border-strong)]',
                                                    )}
                                                >
                                                    {selected && <Check className="size-3" />}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Multi-select attribute filters dropdown */}
                    <div className="relative">
                        <button
                            type="button"
                            aria-expanded={openPopover === 'filters'}
                            aria-haspopup="true"
                            onClick={() => setOpenPopover(prev => prev === 'filters' ? null : 'filters')}
                            className={cn(
                                'inline-flex h-9 items-center gap-2 rounded-lg border px-3.5 text-[13px] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                                homeFilters.length > 0
                                    ? 'border-primary bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                                    : 'border-[var(--border-strong)] bg-card text-foreground hover:bg-surface-hover',
                            )}
                        >
                            <span>
                                {homeFilters.length > 0 ? `Filters (${homeFilters.length})` : 'Filters'}
                            </span>
                            <ChevronDown className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        </button>

                        {openPopover === 'filters' && (
                            <div
                                role="group"
                                aria-label="Multi-select home filters"
                                className="absolute left-0 top-[calc(100%+6px)] z-40 min-w-[224px] rounded-[14px] border border-[var(--border-strong)] bg-card p-2 shadow-[0_14px_34px_rgba(20,25,35,0.12)]"
                            >
                                {HOME_FILTER_OPTIONS.map((opt) => {
                                    const selected = homeFilters.includes(opt.id);
                                    return (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            role="checkbox"
                                            aria-checked={selected}
                                            onClick={() => toggleHomeFilter(opt.id)}
                                            className={cn(
                                                'flex w-full items-center justify-between gap-2.5 rounded-lg px-2.5 py-2 text-left text-[13px] transition-colors',
                                                selected
                                                    ? 'bg-[var(--brand-soft)] font-semibold text-[var(--brand-ink)]'
                                                    : 'font-medium text-foreground hover:bg-surface-hover',
                                            )}
                                        >
                                            <span>{opt.label}</span>
                                            <span
                                                aria-hidden="true"
                                                className={cn(
                                                    'inline-flex size-4 items-center justify-center rounded border text-[11px]',
                                                    selected
                                                        ? 'border-primary bg-primary text-primary-foreground'
                                                        : 'border-[var(--border-strong)]',
                                                )}
                                            >
                                                {selected && <Check className="size-3" />}
                                            </span>
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>

                    <div className="flex items-center gap-2 pl-1 text-[12.5px] text-secondary-foreground">
                        <span>{filterStatusSummary}</span>
                        {hasActiveFilters && (
                            <button
                                type="button"
                                onClick={handleResetAllFilters}
                                className="rounded-md px-2 py-1 text-[12.5px] font-semibold text-primary hover:bg-[var(--brand-soft)] transition-colors"
                            >
                                Clear filters
                            </button>
                        )}
                    </div>
                </div>

                {/* Active catalog & listening language badges */}
                <div className="flex items-center gap-2 flex-wrap">
                    <button
                        type="button"
                        onClick={openSettings}
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-card px-3 py-1 text-xs font-semibold text-foreground hover:bg-surface-hover transition-colors"
                        title="Catalog settings"
                    >
                        <Disc3 className="size-3.5 text-primary" aria-hidden="true" />
                        <span>{home.catalogKey === 'android-youtube' ? 'YouTube' : home.catalogKey === 'web-open-audio' ? 'Open Audio' : 'JioSaavn'}</span>
                    </button>

                    {activeLanguagesLabel && (
                        <button
                            type="button"
                            onClick={openSettings}
                            className="inline-flex items-center gap-1.5 rounded-full border border-primary/25 bg-[var(--brand-soft)] px-3 py-1 text-xs font-semibold text-[var(--brand-ink)] hover:bg-primary/15 transition-colors"
                            title="Change listening languages"
                        >
                            <Languages className="size-3.5" aria-hidden="true" />
                            <span>{activeLanguagesLabel}</span>
                        </button>
                    )}
                </div>
            </section>

            {/* ─── Mobile Filter Chip Rows (2 rows matching Gemini mobile composition) ─── */}
            <section aria-label="Filters and languages" className="flex flex-col gap-2 md:hidden">
                <div role="group" aria-label="Attribute filters" className="-mx-3 px-3 flex items-center gap-2 overflow-x-auto py-0.5 scrollbar-none">
                    {HOME_FILTER_OPTIONS.map((opt) => {
                        const pressed = homeFilters.includes(opt.id);
                        return (
                            <button
                                key={opt.id}
                                type="button"
                                aria-pressed={pressed}
                                onClick={() => toggleHomeFilter(opt.id)}
                                className={cn(
                                    'h-8 shrink-0 rounded-full border px-3.5 text-[12.5px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                                    pressed
                                        ? 'border-primary bg-primary text-primary-foreground'
                                        : 'border-[var(--border-strong)] bg-card text-secondary-foreground hover:bg-surface-hover hover:text-foreground',
                                )}
                            >
                                {opt.label}
                            </button>
                        );
                    })}
                </div>

                {!native && provider === 'jiosaavn' && (
                    <div
                        role="tablist"
                        aria-label="Global Top language filter"
                        className="-mx-3 px-3 flex items-center gap-2 overflow-x-auto py-0.5 scrollbar-none"
                    >
                        {ALL_GLOBAL_TOP_OPTIONS.map((item) => {
                            const selected = globalTopLanguage === item.value;
                            return (
                                <button
                                    key={item.value || 'all'}
                                    type="button"
                                    role="tab"
                                    aria-selected={selected}
                                    onClick={() => setGlobalTopLanguage(item.value)}
                                    className={cn(
                                        'h-8 shrink-0 rounded-full border px-3.5 text-[12.5px] font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                                        selected
                                            ? 'border-foreground bg-foreground text-background'
                                            : 'border-[var(--border-strong)] bg-card text-secondary-foreground hover:bg-surface-hover hover:text-foreground',
                                    )}
                                >
                                    {item.shortLabel}
                                </button>
                            );
                        })}
                    </div>
                )}

                {homeFilters.length > 0 && (
                    <div className="flex items-center justify-between gap-2 px-0.5 text-xs text-secondary-foreground">
                        <span className="truncate">{filterStatusSummary}</span>
                        <button
                            type="button"
                            onClick={handleResetAllFilters}
                            className="shrink-0 font-semibold text-primary hover:underline"
                        >
                            Clear
                        </button>
                    </div>
                )}
            </section>

            {/* ─── Empty Filtered State ─── */}
            {hasFilterEmptyState && (
                <div className="rounded-[14px] border border-dashed border-[var(--border-strong)] bg-card px-6 py-9 text-center space-y-3">
                    <h2 className="font-heading text-[17px] font-bold text-foreground">
                        No tracks match your current filters
                    </h2>
                    <p className="text-sm text-secondary-foreground">
                        Adjust your attribute filters or language selection to bring Home shelves back into view.
                    </p>
                    <button
                        type="button"
                        onClick={handleResetAllFilters}
                        className="inline-flex h-9 items-center rounded-lg border border-[var(--border-strong)] bg-card px-4 text-[13px] font-semibold text-foreground hover:bg-surface-hover transition-colors"
                    >
                        Reset all filters
                    </button>
                </div>
            )}

            {/* ─── 1. For You Shelf ─── */}
            {!hasFilterEmptyState && (isForYouLoading || isGeneralLoading || filteredForYouTracks.length > 0) && (
                <section aria-labelledby="heading-for-you" className="space-y-3">
                    <div className="flex items-start justify-between gap-2 sm:gap-3">
                        <div className="min-w-0">
                            <h2 id="heading-for-you" className="font-heading text-lg md:text-xl font-bold tracking-[-0.02em] leading-tight text-foreground flex items-center gap-2">
                                {native && <Sparkles className="size-4 text-primary shrink-0" aria-hidden="true" />}
                                <span>
                                    {native
                                        ? androidData.seed
                                            ? 'Recommended for you'
                                            : 'Music picks'
                                        : 'For You'}
                                </span>
                            </h2>
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                                {native
                                    ? androidData.seed
                                        ? `Inspired by “${androidData.seed.title}”`
                                        : activeLanguagesLabel
                                            ? `Picks for ${activeLanguagesLabel}`
                                            : 'Picks from your active catalog'
                                    : provider === 'open-audio'
                                        ? 'Freely licensed open catalog from independent creators'
                                        : jioSaavnForYou.seed
                                            ? `Inspired by “${jioSaavnForYou.seed.title}”`
                                            : activeLanguagesLabel
                                                ? `Picks for ${activeLanguagesLabel}`
                                                : 'Picks from JioSaavn'}
                            </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
                            <div className="hidden md:flex items-center gap-1.5">
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={() => scrollShelf(forYouScrollRef, -1)}
                                    aria-label="Scroll For You left"
                                    className="size-[30px] rounded-full text-secondary-foreground shadow-none"
                                >
                                    <ChevronLeft className="size-4" aria-hidden="true" />
                                </Button>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="icon"
                                    onClick={() => scrollShelf(forYouScrollRef, 1)}
                                    aria-label="Scroll For You right"
                                    className="size-[30px] rounded-full text-secondary-foreground shadow-none"
                                >
                                    <ChevronRight className="size-4" aria-hidden="true" />
                                </Button>
                            </div>
                            {filteredForYouTracks.length > 0 && (
                                <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => handlePlayAll(filteredForYouTracks)}
                                    className="h-8 gap-1.5 rounded-lg px-3 text-xs font-semibold shadow-xs"
                                >
                                    <Play className="size-3 translate-x-[0.5px]" fill="currentColor" aria-hidden="true" />
                                    <span>Play all</span>
                                </Button>
                            )}
                        </div>
                    </div>

                    {((native || provider === 'open-audio') && isGeneralLoading) || (!native && provider === 'jiosaavn' && isForYouLoading) ? (
                        <ShelfRowSkeleton count={6} />
                    ) : forYouMixedItems.length > 0 ? (
                        <div
                            ref={forYouScrollRef}
                            role="region"
                            aria-labelledby="heading-for-you"
                            className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 flex gap-2.5 sm:gap-3.5 md:gap-4 overflow-x-auto overscroll-x-contain pb-1 scrollbar-none snap-x"
                        >
                            {forYouMixedItems.map((entry) => {
                                if (entry.kind === 'entity') {
                                    return (
                                        <ProviderEntityCard
                                            key={`fy-entity-${refKey(entry.item.entity.ref)}`}
                                            item={entry.item}
                                            onSelect={(item) => void home.select({ kind: 'provider', ref: item.entity.ref })}
                                            onVisibleCover={home.hydrateCover}
                                        />
                                    );
                                }
                                const trackRef = home.songRef(entry.song);
                                const trackLabel = entry.song.name || entry.song.title || 'Track';
                                return (
                                    <div key={`fy-track-${entry.song.id}`} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 snap-start">
                                        <SongCard
                                            song={entry.song}
                                            index={entry.index}
                                            onPlay={() => playTrackList(filteredForYouTracks, entry.index)}
                                            onAddToPlaylist={
                                                trackRef
                                                    ? () => setQuickImportState({ source: trackRef, label: trackLabel, scope: quickImportScope })
                                                    : undefined
                                            }
                                        />
                                    </div>
                                );
                            })}
                        </div>
                    ) : native && androidData.tracks.length === 0 ? (
                        <div className="rounded-2xl border border-border bg-card p-6 text-center space-y-3">
                            <p className="text-sm text-secondary-foreground">
                                Could not load recommendations right now. Check your internet connection or search for a track.
                            </p>
                            <button
                                type="button"
                                onClick={retryDiscovery}
                                className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-card px-4 py-2 text-xs font-semibold text-foreground hover:bg-surface-hover transition-colors"
                            >
                                <RefreshCw className="size-3.5" aria-hidden="true" />
                                <span>Try again</span>
                            </button>
                        </div>
                    ) : null}
                </section>
            )}

            {/* ─── 2. Quick Picks (adaptive compact grid for sparse results; 3-row horizontal shelf when overflowing/mobile) ─── */}
            {!hasFilterEmptyState && (
                <section ref={quickPicksSectionRef} aria-labelledby="heading-quick-picks" className="space-y-3">
                    <div className="flex items-start justify-between gap-2 sm:gap-3">
                        <div className="min-w-0">
                            <h2 id="heading-quick-picks" className="font-heading text-lg md:text-xl font-bold tracking-[-0.02em] leading-tight text-foreground flex items-center gap-2">
                                {!native && provider === 'open-audio' ? (
                                    <ShieldCheck className="size-5 text-emerald-700 dark:text-emerald-400 shrink-0" aria-hidden="true" />
                                ) : !native && provider === 'jiosaavn' ? (
                                    <Globe className="size-4 text-primary shrink-0" aria-hidden="true" />
                                ) : null}
                                <span>
                                    {native
                                        ? 'Quick picks'
                                        : provider === 'open-audio'
                                            ? 'Quick picks'
                                            : globalTopLanguageLabel
                                                ? `Quick picks · ${globalTopLanguageLabel}`
                                                : 'Quick picks'}
                                </span>
                            </h2>
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                                {native
                                    ? 'Tap any track to start native playback'
                                    : provider === 'open-audio'
                                        ? 'Freely licensed music from independent creators, Jamendo (Openverse), and Free To Use'
                                        : globalTopLanguageLabel
                                            ? `Trending and popular ${globalTopLanguageLabel} tracks on JioSaavn`
                                            : 'Trending and popular music across JioSaavn'}
                            </p>
                        </div>

                        <div className="flex items-center gap-2 shrink-0 pt-0.5">
                            {showQuickPicksArrows && (
                                <div className="hidden md:flex items-center gap-1.5">
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        disabled={!quickPicksScroll.canPrev}
                                        onClick={() => scrollQuickPicks(-1)}
                                        aria-label="Scroll Quick picks left"
                                        className="size-[30px] rounded-full text-secondary-foreground shadow-none disabled:opacity-35"
                                    >
                                        <ChevronLeft className="size-4" aria-hidden="true" />
                                    </Button>
                                    <Button
                                        type="button"
                                        variant="outline"
                                        size="icon"
                                        disabled={!quickPicksScroll.canNext}
                                        onClick={() => scrollQuickPicks(1)}
                                        aria-label="Scroll Quick picks right"
                                        className="size-[30px] rounded-full text-secondary-foreground shadow-none disabled:opacity-35"
                                    >
                                        <ChevronRight className="size-4" aria-hidden="true" />
                                    </Button>
                                </div>
                            )}

                            {filteredQuickPicks.length > 0 && (
                                <Button
                                    type="button"
                                    size="sm"
                                    onClick={() => handlePlayAll(filteredQuickPicks)}
                                    className="h-8 gap-1.5 rounded-lg px-3 text-xs font-semibold shadow-xs"
                                >
                                    <Play className="size-3 translate-x-[0.5px]" fill="currentColor" aria-hidden="true" />
                                    <span>{provider === 'open-audio' && !native ? 'Play featured' : 'Play all'}</span>
                                </Button>
                            )}
                        </div>
                    </div>

                    {/* Open Audio Verified License Callout */}
                    {!native && provider === 'open-audio' && (
                        <div className="rounded-xl border border-emerald-600/25 bg-emerald-600/8 px-4 py-3 flex items-start gap-3">
                            <ShieldCheck className="size-5 text-emerald-700 dark:text-emerald-400 shrink-0 mt-0.5" aria-hidden="true" />
                            <div className="text-xs text-secondary-foreground leading-relaxed">
                                <span className="font-semibold text-foreground">Verified Open Licenses:</span> Tracks in this section are distributed under Creative Commons or open terms with verified creator attribution. Stream, discover, and support independent music.
                            </div>
                        </div>
                    )}

                    {isQuickPicksLoading ? (
                        <div className="space-y-2.5">
                            {!native && provider === 'jiosaavn' && (
                                <p className="text-xs text-muted-foreground animate-pulse">
                                    Loading Global Top tracks…
                                </p>
                            )}
                            <QuickPicksSkeleton />
                        </div>
                    ) : isQuickPicksError ? (
                        <div className="rounded-2xl border border-border bg-card p-6 text-center space-y-3">
                            <AlertCircle className="size-6 text-[var(--progress-accent)] mx-auto" aria-hidden="true" />
                            <h3 className="text-sm font-semibold text-foreground">
                                JioSaavn service is warming up
                            </h3>
                            <p className="text-xs text-secondary-foreground max-w-md mx-auto leading-relaxed">
                                The Render free service may be spinning up from idle (30–60 seconds). You can retry or switch to Open Audio for immediate playback.
                            </p>
                            <div className="flex items-center justify-center gap-3 pt-1 flex-wrap">
                                <button
                                    type="button"
                                    onClick={retryDiscovery}
                                    className="inline-flex items-center gap-2 rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:bg-primary/90 transition-colors"
                                >
                                    <RefreshCw className="size-3.5" aria-hidden="true" />
                                    <span>Retry</span>
                                </button>
                                <button
                                    type="button"
                                    onClick={() => chooseCatalog('open-audio')}
                                    className="inline-flex items-center gap-2 rounded-lg border border-[var(--border-strong)] bg-card px-4 py-2 text-xs font-semibold text-foreground hover:bg-surface-hover transition-colors"
                                >
                                    Switch to Open Audio
                                </button>
                            </div>
                            <MobileAppPromo
                                className="mt-4 max-w-lg mx-auto text-left"
                                title="Avoid warm-up and catalog errors on Mobile"
                                description="If you use the M14U mobile app, you won’t get any of these service errors — the mobile app uses YouTube Music directly."
                            />
                        </div>
                    ) : filteredQuickPicks.length > 0 ? (
                        <div
                            ref={quickPicksLayout.mode === 'shelf' ? quickPicksScrollRef : undefined}
                            role="region"
                            aria-labelledby="heading-quick-picks"
                            data-quick-picks-mode={quickPicksLayout.mode}
                            data-quick-picks-columns={quickPicksLayout.columns}
                            style={quickPicksLayout.mode === 'grid' && quickPicksContainerWidth > 0 ? {
                                gridTemplateColumns: `repeat(${quickPicksLayout.columns}, minmax(0, 1fr))`,
                                maxWidth: quickPicksLayout.maxGridWidth ? `${quickPicksLayout.maxGridWidth}px` : undefined,
                            } : quickPicksLayout.mode === 'grid' && quickPicksLayout.maxGridWidth ? {
                                maxWidth: `${quickPicksLayout.maxGridWidth}px`,
                            } : undefined}
                            className={cn(
                                quickPicksLayout.mode === 'shelf'
                                    ? '-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 grid grid-flow-col grid-rows-3 auto-cols-[276px] min-[375px]:auto-cols-[332px] sm:auto-cols-[348px] md:auto-cols-[356px] lg:auto-cols-[340px] xl:auto-cols-[380px] gap-x-3.5 sm:gap-x-4 gap-y-2 overflow-x-auto overscroll-x-contain pb-1.5 scrollbar-none snap-x'
                                    : cn('grid grid-flow-row gap-x-3.5 sm:gap-x-4 gap-y-2 w-full', quickPicksContainerWidth === 0 && quickPicksResponsiveGridClass),
                            )}
                        >
                            {filteredQuickPicks.map((track, index) => {
                                const title = track.name || track.title || 'Untitled track';
                                const artist = track.artist?.name || track.author || 'Unknown artist';
                                const isCurrent = currentSongId === track.id;
                                const isPlayingThis = isCurrent && isPlaying;
                                const isLiked = favoriteIds.has(track.id);
                                const trackRef = home.songRef(track);

                                return (
                                    <div
                                        key={`${track.id}-${index}`}
                                        className={cn(
                                            'group/qp flex min-w-0 w-full items-center gap-2 rounded-xl border px-2 py-1.5 transition-colors',
                                            quickPicksLayout.mode === 'shelf' && 'snap-start',
                                            isPlayingThis
                                                ? 'border-primary bg-card shadow-xs'
                                                : 'border-transparent can-hover:hover:border-border can-hover:hover:bg-card active:bg-card/85',
                                        )}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => {
                                                if (isCurrent) {
                                                    void togglePlay();
                                                } else {
                                                    playTrackList(filteredQuickPicks, index);
                                                }
                                            }}
                                            aria-label={`${isPlayingThis ? 'Pause' : 'Play'} ${title} by ${artist}`}
                                            className="group/row flex min-w-0 flex-1 items-center gap-2.5 text-left rounded-lg focus-visible:outline-2 focus-visible:outline-primary"
                                        >
                                            <div className="relative size-12 shrink-0 overflow-hidden rounded-lg border border-border/80 bg-surface">
                                                <TrackArtwork
                                                    seed={track.id || title}
                                                    sources={compactTrackArtworkUrls(track, 96)}
                                                    className="size-full object-cover"
                                                    lazy
                                                />
                                                <span
                                                    aria-hidden="true"
                                                    className={cn(
                                                        'absolute inset-0 inline-flex items-center justify-center bg-[#141923]/52 text-white transition-opacity',
                                                        isPlayingThis ? 'opacity-100' : 'opacity-0 can-hover:group-hover/row:opacity-100',
                                                    )}
                                                >
                                                    {isPlayingThis ? (
                                                        <Pause className="size-4" fill="currentColor" />
                                                    ) : (
                                                        <Play className="size-4 translate-x-[1px]" fill="currentColor" />
                                                    )}
                                                </span>
                                            </div>
                                            <div className="min-w-0 flex-1" title={`${title} — ${artist}`}>
                                                <span
                                                    className={cn(
                                                        'line-clamp-2 break-words text-[13.5px] font-semibold leading-snug',
                                                        isPlayingThis ? 'text-primary' : 'text-foreground',
                                                    )}
                                                >
                                                    {title}
                                                </span>
                                                <span className="mt-0.5 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                                                    <span className="truncate">{artist}</span>
                                                    {track.duration && (
                                                        <span className="shrink-0 tabular-nums opacity-85 sm:hidden">
                                                            · {track.duration}
                                                        </span>
                                                    )}
                                                </span>
                                            </div>
                                        </button>

                                        <div className="flex shrink-0 items-center gap-0.5">
                                            {trackRef && (
                                                <Button
                                                    type="button"
                                                    variant="ghost"
                                                    size="icon"
                                                    onClick={() => setQuickImportState({ source: trackRef, label: title, scope: quickImportScope })}
                                                    aria-label={`Add ${title} to playlist`}
                                                    title="Add to playlist"
                                                    className="size-8 rounded-full opacity-100 transition-opacity can-hover:opacity-40 can-hover:group-hover/qp:opacity-100 group-focus-within/qp:opacity-100 focus-visible:opacity-100 touch-only:opacity-100"
                                                >
                                                    <ListPlus className="size-3.5" aria-hidden="true" />
                                                </Button>
                                            )}
                                            <Button
                                                type="button"
                                                variant="ghost"
                                                size="icon"
                                                onClick={() => toggleFavorite(track)}
                                                aria-label={`${isLiked ? 'Remove favorite from' : 'Favorite'} ${title}`}
                                                aria-pressed={isLiked}
                                                className={cn(
                                                    'size-8 rounded-full transition-opacity',
                                                    isLiked
                                                        ? 'opacity-100 text-[var(--progress-accent)] hover:text-[var(--progress-accent)]'
                                                        : 'opacity-100 can-hover:opacity-55 can-hover:group-hover/qp:opacity-100 group-focus-within/qp:opacity-100 focus-visible:opacity-100',
                                                )}
                                            >
                                                <Heart className={cn('size-3.5', isLiked && 'fill-current')} aria-hidden="true" />
                                            </Button>
                                            {track.duration && (
                                                <span className="hidden sm:inline shrink-0 pl-1 text-xs tabular-nums text-muted-foreground">
                                                    {track.duration}
                                                </span>
                                            )}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    ) : (
                        <div className="rounded-2xl border border-border bg-card p-6 text-center text-sm text-muted-foreground">
                            No tracks found for this selection.
                        </div>
                    )}
                </section>
            )}

            {/* ─── 3. Artists Shelf (round artwork opening full artist detail & tracks) ─── */}
            {!hasFilterEmptyState && (
                <ProviderCollectionShelf
                    headingId="heading-artists"
                    sectionKey="artists"
                    title="Artists"
                    subtitle="Artists from catalog search"
                    shape="round"
                    status={home.sections.artists.status}
                    items={home.sections.artists.items}
                    errorMessage={home.sections.artists.error?.message}
                    onRetry={(key) => void home.retry(key)}
                    onSelect={(item) => void home.select({ kind: 'provider', ref: item.entity.ref })}
                />
            )}

            {/* ─── 4. Recent listens mix shelf (real generated mixes from recent history) ─── */}
            {!hasFilterEmptyState && (
                <GeneratedMixesShelf
                    status={home.sections.mixes.status}
                    mixes={home.sections.mixes.items}
                    errorMessage={home.sections.mixes.error?.message}
                    onRetry={() => void home.retry('mixes')}
                    onSelectMix={(id) => void home.select({ kind: 'mix', id })}
                />
            )}

            {/* ─── 5. Provider Playlists Shelf (2x2 collage cards) ─── */}
            {!hasFilterEmptyState && (
                <ProviderCollectionShelf
                    headingId="heading-featured-playlists"
                    sectionKey="providerPlaylists"
                    title="Catalog playlists"
                    subtitle="Open playlists from catalog browse or search"
                    shape="square"
                    status={home.sections.providerPlaylists.status}
                    items={home.sections.providerPlaylists.items}
                    errorMessage={home.sections.providerPlaylists.error?.message}
                    onRetry={(key) => void home.retry(key)}
                    onSelect={(item) => void home.select({ kind: 'provider', ref: item.entity.ref })}
                    onHydrateCover={home.hydrateCover}
                />
            )}

            {/* ─── 6. Your Playlists Shelf (local editable playlists with 2x2 collages) ─── */}
            {!hasFilterEmptyState && (
                <UserPlaylistsShelf
                    status={home.sections.userPlaylists.status}
                    playlists={home.sections.userPlaylists.items}
                    errorMessage={home.sections.userPlaylists.error?.message}
                    onRetry={() => void home.retry('userPlaylists')}
                    onSelectPlaylist={(id) => void home.select({ kind: 'local', id })}
                    onCreatePlaylist={home.createPlaylist}
                />
            )}

            {/* ─── 7. Charts Shelf (2x2 collage cards from catalog browse) ─── */}
            {!hasFilterEmptyState && (
                <ProviderCollectionShelf
                    headingId="heading-charts"
                    sectionKey="charts"
                    title="Charts"
                    subtitle={home.catalogKey === 'android-youtube' ? 'Global YouTube chart playlists' : 'JioSaavn chart playlists'}
                    shape="square"
                    status={home.sections.charts.status}
                    items={home.sections.charts.items}
                    errorMessage={home.sections.charts.error?.message}
                    onRetry={(key) => void home.retry(key)}
                    onSelect={(item) => void home.select({ kind: 'provider', ref: item.entity.ref })}
                    onHydrateCover={home.hydrateCover}
                />
            )}

            {/* ─── 8. Moods Browse Category Shelf ─── */}
            {!hasFilterEmptyState && (
                <BrowseCategoriesShelf
                    headingId="heading-moods"
                    title="Moods"
                    subtitle="Music for different moods"
                    status={home.sections.moods.status}
                    categories={home.sections.moods.items}
                    errorMessage={home.sections.moods.error?.message}
                    onRetry={() => void home.retry('moods')}
                    onSelect={({ entity }) => {
                        if (entity.kind === 'song') playTrackList([toPlayerTrack(entity)], 0);
                        else void home.select({ kind: 'provider', ref: entity.ref });
                    }}
                    onHydrateCover={home.hydrateCover}
                />
            )}

            {/* ─── 9. Genres Browse Category Shelf ─── */}
            {!hasFilterEmptyState && (
                <BrowseCategoriesShelf
                    headingId="heading-genres"
                    title="Genres"
                    subtitle="Music grouped by genre"
                    status={home.sections.genres.status}
                    categories={home.sections.genres.items}
                    errorMessage={home.sections.genres.error?.message}
                    onRetry={() => void home.retry('genres')}
                    onSelect={({ entity }) => {
                        if (entity.kind === 'song') playTrackList([toPlayerTrack(entity)], 0);
                        else void home.select({ kind: 'provider', ref: entity.ref });
                    }}
                    onHydrateCover={home.hydrateCover}
                />
            )}

            {/* ─── 10. Albums Shelf (2x2 collage cards) ─── */}
            {!hasFilterEmptyState && (
                <ProviderCollectionShelf
                    headingId="heading-albums"
                    sectionKey="albums"
                    title="Albums"
                    subtitle="Albums from catalog search"
                    shape="square"
                    status={home.sections.albums.status}
                    items={home.sections.albums.items}
                    errorMessage={home.sections.albums.error?.message}
                    onRetry={(key) => void home.retry(key)}
                    onSelect={(item) => void home.select({ kind: 'provider', ref: item.entity.ref })}
                    onHydrateCover={home.hydrateCover}
                />
            )}

            {/* ─── 7. Recently Played Shelf ─── */}
            {!hasFilterEmptyState && filteredRecent.length > 0 && (
                <section aria-labelledby="recently-played-heading" className="space-y-3">
                    <div className="flex items-start justify-between gap-2 sm:gap-3">
                        <div className="min-w-0">
                            <h2 id="recently-played-heading" className="font-heading text-lg md:text-xl font-bold tracking-[-0.02em] leading-tight text-foreground">
                                Recently played
                            </h2>
                            <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                                Jump back into what you were listening to
                            </p>
                        </div>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => handlePlayAll(filteredRecent.map(r => r.song))}
                            className="h-8 shrink-0 gap-1.5 rounded-lg px-3 text-xs font-semibold shadow-none"
                        >
                            <Play className="size-3 translate-x-[0.5px]" fill="currentColor" aria-hidden="true" />
                            <span>Play all</span>
                        </Button>
                    </div>

                    <div
                        ref={recentShelfRef}
                        role="region"
                        aria-labelledby="recently-played-heading"
                        tabIndex={filteredRecent.length > recentColumns * recentRows ? 0 : undefined}
                        className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 grid-flow-col auto-cols-[136px] sm:auto-cols-[156px] lg:auto-cols-[172px] items-start gap-2.5 sm:gap-3.5 md:gap-4 overflow-x-auto overscroll-x-contain pb-2 pt-0.5 scrollbar-thin focus-visible:outline focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-primary"
                        style={{ display: 'grid', gridTemplateColumns: 'none', gridTemplateRows: `repeat(${recentRows}, auto)` }}
                    >
                        {filteredRecent.map(({ song }, index) => {
                            const trackRef = home.songRef(song);
                            const trackLabel = song.name || song.title || 'Track';
                            return (
                                <div key={song.id} className="min-w-0">
                                    <SongCard
                                        song={song}
                                        index={index}
                                        onPlay={() => playTrackList(filteredRecent.map(r => r.song), index)}
                                        onRemoveFromHistory={() => removeFromHistory(song.id)}
                                        onAddToPlaylist={
                                            trackRef
                                                ? () => setQuickImportState({ source: trackRef, label: trackLabel, scope: quickImportScope })
                                                : undefined
                                        }
                                    />
                                </div>
                            );
                        })}
                    </div>
                </section>
            )}

            {/* ─── 4. JioSaavn Language Shelves ─── */}
            {!hasFilterEmptyState && !native && provider === 'jiosaavn' && (
                <div className="space-y-7">
                    {isShelvesLoading && languages.length > 0 ? (
                        <div className="space-y-6">
                            {languages.map((lang) => {
                                const opt = ALL_GLOBAL_TOP_OPTIONS.find(o => o.value === lang);
                                const label = opt ? opt.label : lang;
                                return (
                                    <TwoRowArtworkShelf
                                        key={lang}
                                        label={label}
                                        tracks={[]}
                                        isLoading
                                        onPlayAll={handlePlayAll}
                                    />
                                );
                            })}
                        </div>
                    ) : (
                        filteredLanguageShelves.map((shelf) => (
                            <TwoRowArtworkShelf
                                key={shelf.language}
                                label={shelf.label}
                                tracks={shelf.tracks}
                                error={shelf.error}
                                onRetry={retryDiscovery}
                                onPlayAll={handlePlayAll}
                            />
                        ))
                    )}
                </div>
            )}

            {/* ─── 8. Empty History Helper ─── */}
            {recent.length === 0 && !isGeneralLoading && !hasFilterEmptyState && (
                <section className="rounded-xl border border-border/60 bg-surface/75 px-4 py-4 sm:px-5 sm:py-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-4">
                    <div className="space-y-1 max-w-xl">
                        <h3 className="text-base sm:text-lg font-bold font-heading text-foreground">
                            Explore more music
                        </h3>
                        <p className="text-xs sm:text-sm text-secondary-foreground leading-relaxed">
                            Search for artists, titles, or genres. Songs you listen to will appear in your recently played list.
                        </p>
                    </div>
                    <Link
                        to="/search"
                        className="inline-flex items-center gap-2 rounded-xl bg-primary px-5 py-2.5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 transition-colors shadow-xs shrink-0"
                    >
                        <Search className="size-4" aria-hidden="true" />
                        <span>Search music</span>
                    </Link>
                </section>
            )}
        </div>
    ), [
        activeLanguagesLabel,
        androidData,
        chooseCatalog,
        filterStatusSummary,
        filteredForYouTracks,
        filteredLanguageShelves,
        filteredQuickPicks,
        filteredRecent,
        forYouMixedItems,
        globalTopLanguage,
        globalTopLanguageLabel,
        handlePlayAll,
        handleResetAllFilters,
        hasActiveFilters,
        hasFilterEmptyState,
        home,
        homeFilters,
        isForYouLoading,
        isGeneralLoading,
        isPlaying,
        isQuickPicksError,
        isQuickPicksLoading,
        isShelvesLoading,
        jioSaavnForYou.seed,
        languages,
        native,
        openPopover,
        openSettings,
        playTrackList,
        provider,
        quickImportScope,
        quickImportTarget,
        quickPicksContainerWidth,
        quickPicksLayout,
        quickPicksResponsiveGridClass,
        quickPicksScroll.canNext,
        quickPicksScroll.canPrev,
        recent.length,
        recentColumns,
        recentRows,
        removeFromHistory,
        retryDiscovery,
        scrollQuickPicks,
        scrollShelf,
        setGlobalTopLanguage,
        setOpenPopover,
        setQuickImportState,
        showQuickPicksArrows,
        toggleFavorite,
        toggleHomeFilter,
        togglePlay,
        currentSongId,
        favoriteIds,
    ]);
}

/** Two-row horizontally scrollable artwork shelf for a specific language */
function TwoRowArtworkShelf({
    label,
    tracks,
    isLoading,
    error,
    onRetry,
    onPlayAll,
}: {
    label: string;
    tracks: TrackItem[];
    isLoading?: boolean;
    error?: string;
    onRetry?: () => void;
    onPlayAll: (tracks: TrackItem[], startIndex?: number) => void;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);

    const scroll = (direction: 'left' | 'right') => {
        if (!scrollRef.current) return;
        const amount = direction === 'left' ? -360 : 360;
        scrollRef.current.scrollBy({ left: amount, behavior: 'smooth' });
    };

    // Group items into pairs of two for the 2-row layout
    const columns: TrackItem[][] = [];
    for (let i = 0; i < tracks.length; i += 2) {
        columns.push(tracks.slice(i, i + 2));
    }

    return (
        <section aria-label={`${label} picks`} className="space-y-3">
            <div className="flex items-start justify-between gap-2 sm:gap-3">
                <div className="min-w-0">
                    <h2 className="font-heading text-lg md:text-xl font-bold tracking-[-0.02em] leading-tight text-foreground flex items-center gap-2">
                        <Languages className="size-4 text-primary shrink-0" aria-hidden="true" />
                        <span>{label} picks</span>
                    </h2>
                    <p className="text-xs text-muted-foreground mt-0.5 line-clamp-2">
                        Search picks for {label} music on JioSaavn
                    </p>
                </div>

                <div className="flex items-center gap-2 shrink-0 pt-0.5">
                    <div className="hidden md:flex items-center gap-1.5">
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            onClick={() => scroll('left')}
                            aria-label={`Scroll ${label} shelf left`}
                            className="size-[30px] rounded-full text-secondary-foreground shadow-none"
                        >
                            <ChevronLeft className="size-4" aria-hidden="true" />
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            onClick={() => scroll('right')}
                            aria-label={`Scroll ${label} shelf right`}
                            className="size-[30px] rounded-full text-secondary-foreground shadow-none"
                        >
                            <ChevronRight className="size-4" aria-hidden="true" />
                        </Button>
                    </div>

                    {tracks.length > 0 && (
                        <Button
                            type="button"
                            size="sm"
                            onClick={() => onPlayAll(tracks, 0)}
                            className="h-8 gap-1.5 rounded-lg px-3 text-xs font-semibold shadow-xs"
                        >
                            <Play className="size-3 translate-x-[0.5px]" fill="currentColor" aria-hidden="true" />
                            <span>Play all</span>
                        </Button>
                    )}
                </div>
            </div>

            {isLoading ? (
                <div className="flex overflow-x-auto gap-3 sm:gap-4 pb-2 pt-1 scrollbar-none">
                    {Array.from({ length: 4 }).map((_, col) => (
                        <div key={col} className="flex flex-col gap-3 w-[136px] sm:w-[156px] lg:w-[172px] shrink-0">
                            <div className="aspect-square rounded-[14px] bg-surface animate-pulse" />
                            <div className="aspect-square rounded-[14px] bg-surface animate-pulse" />
                        </div>
                    ))}
                </div>
            ) : error ? (
                <div className="rounded-xl border border-border bg-card p-4 text-xs text-secondary-foreground space-y-2.5">
                    <div className="flex items-center justify-between gap-3">
                        <span>Could not load {label} picks.</span>
                        {onRetry && (
                            <button
                                type="button"
                                onClick={onRetry}
                                className="px-3 py-1 rounded-lg bg-surface hover:bg-surface-hover border border-[var(--border-strong)] text-foreground font-semibold shrink-0"
                            >
                                Retry
                            </button>
                        )}
                    </div>
                    <MobileAppPromo
                        variant="inline"
                        description="If you were using the M14U mobile app, you wouldn’t get catalog errors like this because it uses YouTube Music."
                    />
                </div>
            ) : tracks.length > 0 ? (
                <div
                    ref={scrollRef}
                    tabIndex={0}
                    role="region"
                    aria-label={`${label} music shelf`}
                    className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 flex overflow-x-auto gap-3 sm:gap-4 pb-2 pt-1 scrollbar-thin touch-pan-x overscroll-x-contain focus:outline-none focus:ring-1 focus:ring-primary/40"
                >
                    {columns.map((column, colIdx) => (
                        <div
                            key={colIdx}
                            className="flex flex-col gap-2 sm:gap-3 w-[136px] sm:w-[156px] lg:w-[172px] shrink-0"
                        >
                            {column.map((song, rowIdx) => {
                                const flatIdx = colIdx * 2 + rowIdx;
                                return (
                                    <SongCard
                                        key={song.id}
                                        song={song}
                                        index={flatIdx}
                                        onPlay={() => onPlayAll(tracks, flatIdx)}
                                    />
                                );
                            })}
                        </div>
                    ))}
                </div>
            ) : (
                <div className="rounded-xl border border-border bg-card p-4 text-xs text-muted-foreground">
                    No tracks found for {label}.
                </div>
            )}
        </section>
    );
}

function ShelfRowSkeleton({ count = 6 }: { count?: number }) {
    return (
        <div className="flex gap-3 md:gap-4 overflow-hidden">
            {Array.from({ length: count }).map((_, i) => (
                <div key={i} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 space-y-2 animate-pulse">
                    <div className="aspect-square w-full rounded-[14px] bg-surface" />
                    <div className="h-3.5 w-4/5 rounded bg-surface" />
                    <div className="h-3 w-1/2 rounded bg-surface" />
                </div>
            ))}
        </div>
    );
}

function QuickPicksSkeleton() {
    return (
        <div className="grid grid-flow-col grid-rows-3 auto-cols-[276px] min-[375px]:auto-cols-[332px] sm:auto-cols-[348px] md:auto-cols-[356px] lg:auto-cols-[340px] xl:auto-cols-[380px] gap-x-3.5 sm:gap-x-4 gap-y-2 overflow-hidden">
            {Array.from({ length: 12 }).map((_, i) => (
                <div key={i} className="flex items-center gap-2.5 p-2 animate-pulse">
                    <div className="size-12 shrink-0 rounded-lg bg-surface" />
                    <div className="flex-1 space-y-1.5">
                        <div className="h-3.5 w-3/4 rounded bg-surface" />
                        <div className="h-3 w-1/2 rounded bg-surface" />
                    </div>
                </div>
            ))}
        </div>
    );
}
