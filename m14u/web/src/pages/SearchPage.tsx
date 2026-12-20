/** SearchPage — Debounced music search and playback from results. */

import { useCallback, useEffect, useRef, useState } from 'react';
import { Search, X, Clock, Loader2, MoreHorizontal, Tv } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useUIStore } from '@/stores/uiStore';
import { useSearchStore } from '@/lib/stores/search';
import { SongRow } from '@/components/song/SongRow';
import { SongCard } from '@/components/song/SongCard';
import { formatArtistName } from '@/utils/format';
import { DEBOUNCE } from '@/utils/constants';
import { catalogApi } from '@/services/catalog/apiClient';
import { isNative } from '@/lib/utils/platform';
import { useCatalogStore } from '@/stores/catalogStore';
import type { TrackItem } from '@/types/music';
import { useSlowLoading } from '@/hooks/useSlowLoading';
import { playCatalogSelection } from '@/services/catalogPlayback';
import { MobileAppPromo } from '@/components/MobileAppPromo';
import { useRestoreRouteScroll } from '@/lib/utils/routeScrollState';

const SUGGESTIONS = ['Lofi', 'Jazz', 'Ambient', 'Piano'];

const focusRing = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary';

export function SearchPage() {
    const location = useLocation();
    const navigate = useNavigate();
    const query = new URLSearchParams(location.search).get('q') ?? '';
    const [visibleRecentCount, setVisibleRecentCount] = useState(3);
    const [isComposing, setIsComposing] = useState(false);
    const [openDiscoveryState, setOpenDiscoveryState] = useState<{
        provider: string;
        loaded: boolean;
        openCatalog: boolean;
        tracks: TrackItem[];
    }>({ provider: '', loaded: false, openCatalog: false, tracks: [] });
    const provider = useCatalogStore(s => s.provider);
    const openDiscoveryLoaded =
        isNative() ||
        provider !== 'open-audio' ||
        (openDiscoveryState.provider === provider && openDiscoveryState.loaded);
    const discovery =
        provider === 'open-audio' && openDiscoveryState.provider === provider
            ? { openCatalog: openDiscoveryState.openCatalog, tracks: openDiscoveryState.tracks }
            : { openCatalog: false, tracks: [] };
    const inputRef = useRef<HTMLInputElement>(null);
    const suggestionsHeadingRef = useRef<HTMLHeadingElement>(null);
    const pendingQueryEditRef = useRef<{ term: string; generation: number } | null>(null);
    const term = query.trim();

    const search = useSearchStore(s => s.search);
    const searchedTerm = useSearchStore(s => s.query);
    const results = useSearchStore(s => s.results);
    const songDiscovery = useSearchStore(s => s.discovery);
    const loading = useSearchStore(s => s.isLoading);
    const nextCursor = useSearchStore(s => s.nextCursor);
    const loadMore = useSearchStore(s => s.loadMore);
    const isLoadingMore = useSearchStore(s => s.isLoadingMore);
    const loadMoreError = useSearchStore(s => s.loadMoreError);
    const isEnrichmentPending = useSearchStore(s => s.isEnrichmentPending);
    const error = useSearchStore(s => s.error);
    const searchOwner = useSearchStore(s => s.searchOwner);
    const searchGeneration = useSearchStore(s => s.searchGeneration);
    const uiDebounce = useSearchStore(s => s.uiDebounce);
    const setUiDebounce = useSearchStore(s => s.setUiDebounce);
    const clearUiDebounce = useSearchStore(s => s.clearUiDebounce);
    const clearUiSearch = useSearchStore(s => s.clearUiSearch);
    const openDetail = useUIStore(s => s.openSavedLibraryDetail);
    const viewMode = useUIStore(s => s.searchViewMode);
    const setViewMode = useUIStore(s => s.setSearchViewMode);
    const recentSearches = useUIStore(s => s.recentSearches);
    const addRecentSearch = useUIStore(s => s.addRecentSearch);
    const removeRecentSearch = useUIStore(s => s.removeRecentSearch);
    const clearRecentSearches = useUIStore(s => s.clearRecentSearches);

    const runSearch = useCallback((value: string, retry = false) => {
        const currentState = useSearchStore.getState();
        if (
            !value ||
            (currentState.searchOwner === 'ui' &&
                currentState.query === value &&
                !(retry && currentState.error))
        ) {
            return;
        }
        addRecentSearch(value);
        void search(value, undefined, { source: 'ui' });
    }, [addRecentSearch, search]);

    useEffect(() => {
        if (isComposing) return;
        const edit = pendingQueryEditRef.current;
        pendingQueryEditRef.current = null;
        if (!term) {
            clearUiSearch();
            return;
        }
        const { searchOwner: owner, searchGeneration: scheduledGeneration } = useSearchStore.getState();
        if (owner === 'console' && (edit?.term !== term || edit.generation !== scheduledGeneration)) return;
        setUiDebounce(term, scheduledGeneration);
        const timer = window.setTimeout(() => {
            clearUiDebounce();
            if (useSearchStore.getState().searchGeneration !== scheduledGeneration) return;
            runSearch(term);
        }, DEBOUNCE.SEARCH);
        return () => {
            window.clearTimeout(timer);
            clearUiDebounce();
        };
    }, [term, isComposing, runSearch, provider, clearUiSearch, setUiDebounce, clearUiDebounce]);

    useEffect(() => () => clearUiSearch(), [clearUiSearch]);

    useEffect(() => {
        if ((location.state as { focusSearch?: boolean } | null)?.focusSearch) {
            inputRef.current?.focus();
        }
    }, [location.key, location.state]);

    useEffect(() => {
        if (isNative() || provider !== 'open-audio') return;
        const request = new AbortController();
        void catalogApi.searchDiscovery(request.signal)
            .then(({ openCatalog, tracks }) => {
                if (!request.signal.aborted) {
                    setOpenDiscoveryState({
                        provider,
                        loaded: true,
                        openCatalog: Boolean(openCatalog),
                        tracks: openCatalog !== undefined ? tracks : [],
                    });
                }
            })
            .catch(() => {
                if (!request.signal.aborted) {
                    setOpenDiscoveryState({
                        provider,
                        loaded: true,
                        openCatalog: false,
                        tracks: [],
                    });
                }
            });
        return () => request.abort();
    }, [provider]);

    const updateQuery = (value: string) => {
        const params = new URLSearchParams(location.search);
        if (value) params.set('q', value);
        else params.delete('q');
        const nextQueryString = params.toString();
        const nextSearch = nextQueryString ? `?${nextQueryString}` : '';
        if (nextSearch === location.search) return;
        if (value.trim() !== term) {
            clearUiSearch();
            pendingQueryEditRef.current = { term: value.trim(), generation: useSearchStore.getState().searchGeneration };
        }
        navigate({ pathname: location.pathname, search: nextSearch, hash: location.hash }, { replace: true, state: location.state });
    };

    const clearQuery = () => {
        updateQuery('');
        inputRef.current?.focus();
    };

    const selectSuggestion = (value: string) => {
        updateQuery(value);
        runSearch(value, true);
        inputRef.current?.focus();
    };

    const uiOwned = searchOwner === 'ui';
    const consoleTookOver = Boolean(term && searchOwner === 'console');
    const current = Boolean(term && uiOwned && searchedTerm === term);
    const isDebounceScheduled = Boolean(term && uiDebounce?.term === term && uiDebounce.generation === searchGeneration);
    const songs = current ? results.filter((r): r is TrackItem => r.type === 'song' || r.type === 'video') : [];
    const channels = current ? results.filter(result => result.type === 'channel') : [];
    const resultCount = songs.length + channels.length;
    const pending = Boolean(term && !consoleTookOver && (isDebounceScheduled || (current && loading)));
    const searchClearedIdle = Boolean(term && !pending && !consoleTookOver && !current);
    const slowSearch = useSlowLoading(current && loading, term);
    const slowDiscovery = useSlowLoading(current && Boolean(songDiscovery?.loading), term);
    const searchStatus = slowSearch ? 'Still searching. The music service may be waking up.' : 'Searching…';
    const failed = current && Boolean(error);
    const empty = current && !loading && !failed && !nextCursor && resultCount === 0;
    const resultsLabel = current && songDiscovery ? 'JioSaavn results' : `${resultCount} ${resultCount === 1 ? 'result' : 'results'}`;
    const announcement = pending ? searchStatus
        : consoleTookOver ? `Console search ran for “${searchedTerm}”. Search again to show results for “${term}”.`
        : searchClearedIdle ? `Search results cleared. Search again for “${term}”.`
        : failed ? 'Search couldn’t load.'
        : empty ? `No songs found for “${term}”.`
        : resultCount ? `${resultsLabel} for “${term}”.`
        : '';

    const openDiscoveryNeeded = !isNative() && provider === 'open-audio' && (!term || empty);
    const isSearchScrollReady = !term
        ? (!openDiscoveryNeeded || openDiscoveryLoaded)
        : current && !loading && !isEnrichmentPending && !songDiscovery?.loading && (!openDiscoveryNeeded || openDiscoveryLoaded);

    useRestoreRouteScroll(isSearchScrollReady);

    const handlePlayFromResults = (index: number) => {
        void playCatalogSelection(songs, index);
    };

    return (
        <div className="pb-8">
            <header className="sticky top-0 z-10 border-b border-border/50 bg-background/95 backdrop-blur-md">
                <div className="mx-auto max-w-6xl px-4 py-3 sm:px-6 md:px-8 md:py-5">
                    <h1 className="mb-2 font-heading text-xl font-bold tracking-tight md:mb-3 md:text-2xl">Search</h1>
                    <form
                        role="search"
                        aria-label="Music"
                        className="relative max-w-2xl"
                        onSubmit={(event) => {
                            event.preventDefault();
                            if (!isComposing) runSearch(term, true);
                        }}
                    >
                        <Search aria-hidden="true" className="pointer-events-none absolute left-3.5 top-1/2 h-5 w-5 -translate-y-1/2 text-muted-foreground" />
                        <input
                            ref={inputRef}
                            type="search"
                            aria-label="Search music"
                            enterKeyHint="search"
                            autoComplete="off"
                            value={query}
                            onChange={(event) => updateQuery(event.target.value)}
                            onCompositionStart={() => setIsComposing(true)}
                            onCompositionEnd={() => setIsComposing(false)}
                            onKeyDown={(event) => {
                                if (event.key === 'Escape' && query && !event.nativeEvent.isComposing) {
                                    event.preventDefault();
                                    clearQuery();
                                }
                            }}
                            placeholder={discovery.openCatalog ? 'Search by title, artist, or genre' : 'Search for tracks'}
                            className={`h-12 w-full rounded-xl border border-[var(--border-strong)] bg-card pl-11 pr-12 text-base text-foreground placeholder:text-muted-foreground [&::-webkit-search-cancel-button]:hidden ${focusRing}`}
                        />
                        {query && (
                            <button
                                type="button"
                                aria-label="Clear search"
                                onClick={clearQuery}
                                className={`absolute right-1 top-1/2 grid h-10 w-10 -translate-y-1/2 place-items-center rounded-lg text-muted-foreground hover:bg-surface-hover hover:text-foreground ${focusRing}`}
                            >
                                <X aria-hidden="true" className="h-4 w-4" />
                            </button>
                        )}
                    </form>
                    {discovery.openCatalog && (
                        <p className="mt-2 text-xs text-muted-foreground">This catalog focuses on open and independent music. Try a genre like jazz or lo-fi.</p>
                    )}
                </div>
            </header>

            <div className="mx-auto max-w-6xl px-4 pt-5 sm:px-6 md:px-8 md:pt-7">
                <p role="status" className="sr-only">{announcement}</p>
                {!term && (
                    <div className="max-w-2xl space-y-7">
                        {recentSearches.length > 0 && (
                            <section aria-labelledby="recent-searches-heading">
                                <div className="mb-2 flex flex-wrap items-center justify-between gap-x-4">
                                    <h2 id="recent-searches-heading" className="font-heading text-base font-bold">Recent searches</h2>
                                    <button
                                        type="button"
                                        aria-label="Clear all recent searches"
                                        onClick={() => {
                                            suggestionsHeadingRef.current?.focus();
                                            clearRecentSearches();
                                            setVisibleRecentCount(3);
                                        }}
                                        className={`min-h-10 rounded-md px-2 text-sm text-muted-foreground hover:text-foreground ${focusRing}`}
                                    >
                                        Clear all
                                    </button>
                                </div>
                                <ul className="flex flex-wrap gap-2">
                                    {recentSearches.slice(0, visibleRecentCount).map((entry) => (
                                        <li key={entry} className="flex min-w-0 max-w-full items-stretch rounded-full bg-surface">
                                            <button
                                                type="button"
                                                onClick={() => selectSuggestion(entry)}
                                                className={`flex min-h-11 min-w-0 items-center gap-2 rounded-l-full py-2 pl-3 pr-1 text-left text-sm hover:bg-surface-hover ${focusRing}`}
                                            >
                                                <Clock aria-hidden="true" className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                                                <span className="wrap-break-word wrap-anywhere">{entry}</span>
                                            </button>
                                            <button
                                                type="button"
                                                aria-label={`Remove “${entry}” from recent searches`}
                                                onClick={(event) => {
                                                    const item = event.currentTarget.closest('li');
                                                    const next = (item?.nextElementSibling ?? item?.previousElementSibling)?.querySelector<HTMLButtonElement>('button:last-child');
                                                    (next ?? suggestionsHeadingRef.current)?.focus();
                                                    removeRecentSearch(entry);
                                                }}
                                                className={`grid w-11 shrink-0 place-items-center rounded-r-full text-muted-foreground hover:bg-surface-hover hover:text-foreground ${focusRing}`}
                                            >
                                                <X aria-hidden="true" className="h-3.5 w-3.5" />
                                            </button>
                                        </li>
                                    ))}
                                    {recentSearches.length > visibleRecentCount && (
                                        <li>
                                            <button
                                                type="button"
                                                aria-label="Show more recent searches"
                                                title="Show more recent searches"
                                                onClick={(event) => {
                                                    const previous = event.currentTarget.closest('li')?.previousElementSibling;
                                                    previous?.querySelector('button')?.focus();
                                                    setVisibleRecentCount(count => count + 3);
                                                }}
                                                className={`grid size-11 place-items-center rounded-full bg-surface text-muted-foreground hover:bg-surface-hover hover:text-foreground ${focusRing}`}
                                            >
                                                <MoreHorizontal aria-hidden="true" className="size-5" />
                                            </button>
                                        </li>
                                    )}
                                </ul>
                            </section>
                        )}
                        <section aria-labelledby="suggested-searches-heading">
                            <h2 id="suggested-searches-heading" ref={suggestionsHeadingRef} tabIndex={-1} className="mb-3 w-fit rounded-sm font-heading text-base font-bold focus:outline-primary">
                                {discovery.openCatalog ? 'Try these searches' : 'Try a search'}
                            </h2>
                            <ul className="flex flex-wrap gap-2">
                                {(discovery.openCatalog ? SUGGESTIONS : []).map((suggestion) => (
                                    <li key={suggestion}>
                                        <button type="button" onClick={() => selectSuggestion(suggestion)} className={`min-h-11 rounded-full bg-surface px-4 text-sm hover:bg-surface-hover hover:text-primary ${focusRing}`}>
                                            {suggestion}
                                        </button>
                                    </li>
                                ))}
                            </ul>
                            {!discovery.openCatalog && <p className="text-sm text-muted-foreground">Start with a song title or an artist’s name.</p>}
                        </section>
                    </div>
                )}

                {pending && (
                    <div aria-hidden="true" className="flex items-center gap-3 py-4 text-sm text-muted-foreground">
                        <Loader2 className="h-5 w-5 shrink-0 text-primary motion-safe:animate-spin" />
                        {searchStatus}
                    </div>
                )}

                {(consoleTookOver || searchClearedIdle) && (
                    <div className="mb-6 max-w-2xl rounded-xl border border-border bg-surface px-4 py-5 sm:px-5">
                        <h2 className="font-heading font-bold wrap-anywhere">
                            {consoleTookOver
                                ? `Search results updated from console${searchedTerm ? ` (“${searchedTerm}”)` : ''}`
                                : `Search cleared`}
                        </h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                            {consoleTookOver
                                ? `The console command owns the shared search results. Run this search again to show UI results for “${term}”.`
                                : `Search results were cleared. Run this search again to show results for “${term}”.`}
                        </p>
                        <button
                            type="button"
                            onClick={() => { inputRef.current?.focus(); runSearch(term, true); }}
                            className={`mt-3 min-h-11 rounded-lg bg-primary px-4 text-sm font-semibold text-primary-foreground hover:bg-primary/90 ${focusRing}`}
                        >
                            Search “{term}”
                        </button>
                    </div>
                )}

                {(failed || (empty && !songDiscovery)) && (
                    <div className="max-w-2xl rounded-xl border border-border bg-surface px-4 py-5 sm:px-5">
                        <h2 className="font-heading font-bold wrap-anywhere">{announcement}</h2>
                        <p className="mt-1 text-sm text-muted-foreground">
                            {failed ? 'The music service may still be starting. Try your search again.' : discovery.openCatalog
                                ? 'That recording may not be in our open catalog. Try the artist’s name, a shorter title, or a genre.'
                                : 'Check the spelling or try a different song or artist.'}
                        </p>
                        {empty && discovery.openCatalog && (
                            <ul className="mt-3 flex flex-wrap gap-2">
                                {SUGGESTIONS.map(suggestion => (
                                    <li key={suggestion}><button type="button" onClick={() => selectSuggestion(suggestion)} className={`min-h-11 rounded-full bg-surface-hover px-4 text-sm ${focusRing}`}>{suggestion}</button></li>
                                ))}
                            </ul>
                        )}
                        {failed && (
                            <button type="button" onClick={() => { inputRef.current?.focus(); runSearch(term, true); }} className={`mt-3 min-h-11 rounded-lg bg-surface-hover px-4 text-sm font-medium ${focusRing}`}>
                                Try again
                            </button>
                        )}
                        <MobileAppPromo
                            className="mt-4"
                            title={failed ? 'Skip web search errors with the Mobile App' : 'Didn’t find what you wanted?'}
                            description={failed
                                ? 'If you were using the M14U mobile app, you wouldn’t get search or service errors like this — the mobile app uses YouTube Music.'
                                : 'If you were using the M14U mobile app, you wouldn’t run into missing tracks or catalog limits — the mobile app uses YouTube Music.'}
                        />
                    </div>
                )}

                {current && songDiscovery && (
                    <section aria-labelledby="similar-songs-heading" className="mb-6 max-w-2xl rounded-xl bg-surface px-4 py-5 sm:px-5">
                        <h2 id="similar-songs-heading" className="font-heading font-bold wrap-anywhere">
                            Looking for “{songDiscovery.song.title}” by {formatArtistName(songDiscovery.song.author)}?
                        </h2>
                        <p role="status" className="mt-1 text-sm text-muted-foreground">
                            We found it on YouTube Music, but couldn’t find a matching track on JioSaavn.{' '}
                            {songDiscovery.loading ? (slowDiscovery
                                ? 'Still checking for similar songs. The music service is taking longer than usual.'
                                : 'Checking similar songs on JioSaavn…')
                                : songDiscovery.alternatives.length ? (songDiscovery.sameArtist
                                    ? 'No similar songs matched. Try these other songs by the artist on JioSaavn.'
                                    : 'Try these similar songs on JioSaavn.')
                                : 'No matching alternatives found.'}
                        </p>
                        <MobileAppPromo
                            className="mt-4"
                            title="Play this exact song on the M14U Mobile App"
                            description="If you were using the mobile app, you wouldn’t get missing-match issues like this because the mobile app uses YouTube Music directly."
                        />
                        {songDiscovery.alternatives.length > 0 && (
                            <div className="mt-4">
                                <h3 id="alternatives-heading" className="mb-2 font-heading text-sm font-bold text-foreground">
                                    Alternatives
                                </h3>
                                {songDiscovery.alternatives.map((song, index) => (
                                    <SongRow key={song.id} song={song} index={index} onPlay={() => void playCatalogSelection(songDiscovery.alternatives, index)} />
                                ))}
                            </div>
                        )}
                    </section>
                )}

                {(!term || empty) && discovery.tracks.length > 0 && (
                    <section aria-labelledby="discovery-heading" className="mt-6 max-w-2xl border-t border-border pt-4">
                        <h2 id="discovery-heading" className="mb-2 font-heading text-base font-bold">{empty ? 'Play something else' : 'Start listening'}</h2>
                        {discovery.tracks.map((song, index) => (
                            <SongRow key={song.id} song={song} index={index} onPlay={() => void playCatalogSelection(discovery.tracks, index)} />
                        ))}
                    </section>
                )}

                {channels.length > 0 && (
                    <section aria-labelledby="channel-results-heading" className="mb-6">
                        <h2 id="channel-results-heading" className="mb-3 font-heading text-base font-bold">YouTube channels</h2>
                        <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {channels.map(channel => (
                                <li key={channel.id} className="min-w-0">
                                    <button
                                        type="button"
                                        onClick={() => openDetail({ kind: 'provider', ref: { provider: 'youtube', kind: 'channel', id: channel.id } })}
                                        className={`flex min-h-11 w-full items-center gap-3 rounded-xl bg-surface p-3 text-left text-sm font-semibold hover:bg-surface-hover ${focusRing}`}
                                    >
                                        <Tv aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
                                        <span className="min-w-0 wrap-anywhere">{formatArtistName(channel.name)}</span>
                                    </button>
                                </li>
                            ))}
                        </ul>
                    </section>
                )}

                {songs.length > 0 && (
                    <section aria-labelledby="search-results-heading">
                        <div className="mb-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
                            <h2 id="search-results-heading" className="font-heading text-base font-bold">
                                {channels.length ? 'Tracks' : resultsLabel}
                            </h2>
                            <div role="group" aria-label="Results layout" className="flex gap-1 rounded-lg bg-surface p-1">
                                {(['list', 'grid'] as const).map(mode => (
                                    <button key={mode} type="button" aria-pressed={viewMode === mode} onClick={() => setViewMode(mode)}
                                        className={`min-h-9 rounded-md px-3 text-sm font-medium ${focusRing} ${viewMode === mode ? 'bg-card text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground'}`}>
                                        {mode === 'list' ? 'List' : 'Grid'}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {viewMode === 'list' ? (
                            <div className="space-y-0.5">
                                {songs.map((song, i) => (
                                    <SongRow key={`${song.id}-${i}`} song={song} index={i} showIndex onPlay={() => handlePlayFromResults(i)} />
                                ))}
                            </div>
                        ) : (
                            <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,8.5rem),1fr))] gap-2 sm:gap-3">
                                {songs.map((song, i) => (
                                    <SongCard key={`${song.id}-${i}`} song={song} index={i} onPlay={() => handlePlayFromResults(i)} />
                                ))}
                            </div>
                        )}
                        <MobileAppPromo
                            className="mt-6 max-w-2xl"
                            dismissible
                            title="Didn’t find the exact song you wanted?"
                            description="If you were using the M14U mobile app, you wouldn’t run into limited or unreliable web results — the mobile app uses YouTube Music directly."
                        />
                    </section>
                )}
                {current && nextCursor && (
                    <div className="mt-4">
                        <button type="button" disabled={isLoadingMore}
                            onClick={() => void loadMore('ui')}
                            className={`min-h-11 rounded-lg bg-surface-hover px-4 text-sm font-medium disabled:opacity-60 ${focusRing}`}>
                            {isLoadingMore ? 'Loading more…' : 'Load more'}
                        </button>
                        {loadMoreError && <p role="status" className="mt-2 text-sm text-muted-foreground">Couldn’t load more results. Try again.</p>}
                    </div>
                )}
            </div>
        </div>
    );
}
