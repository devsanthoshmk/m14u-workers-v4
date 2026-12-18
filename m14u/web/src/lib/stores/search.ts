import { create } from 'zustand';
import type { TrackItem, YTListItem } from '@/types/music';
import { useCatalogStore } from '@/stores/catalogStore';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import type { CatalogSearchDiscovery } from '@/services/catalog';
import type { ExploreSearchPage } from '@/services/catalog/search';
import type { MusicLocale } from '@/services/music/ports';
import { appMusic } from '@/services/music/appCollections';

let activeSearch: AbortController | undefined;
let activeSuggestions: AbortController | undefined;
let loadNextPage: ExploreSearchPage['loadNext'];

const languageCodes: Readonly<Record<string, string>> = {
  english: 'en', tamil: 'ta', hindi: 'hi', telugu: 'te', kannada: 'kn', malayalam: 'ml',
  bengali: 'bn', marathi: 'mr', punjabi: 'pa', korean: 'ko', japanese: 'ja',
  spanish: 'es', french: 'fr', german: 'de', arabic: 'ar', portuguese: 'pt',
};

function listeningLocale(language: string): MusicLocale | undefined {
  const code = languageCodes[language];
  return code ? { language: code } : undefined;
}

const emptyPagination = {
  nextCursor: null,
  completeness: null,
  isLoadingMore: false,
  loadMoreError: null,
} as const;

export type SearchDiscovery = CatalogSearchDiscovery;
export type SearchSource = 'ui' | 'console';

export interface SearchRequestOptions {
  source?: SearchSource;
  locale?: MusicLocale;
}

export interface SearchState {
  query: string;
  results: (TrackItem | YTListItem)[];
  suggestions: string[];
  isLoading: boolean;
  nextCursor: string | null;
  completeness: ExploreSearchPage['completeness'] | null;
  isLoadingMore: boolean;
  loadMoreError: string | null;
  isEnrichmentPending: boolean;
  error: string | null;
  filter: string;
  discovery: SearchDiscovery | null;
  searchOwner: SearchSource | null;
  suggestionsOwner: SearchSource | null;
  searchGeneration: number;
  uiDebounce: { term: string; generation: number } | null;

  search: (query: string, filter?: string, options?: SearchRequestOptions) => Promise<void>;
  loadMore: (source?: SearchSource) => Promise<void>;
  getSuggestions: (query: string, options?: SearchRequestOptions) => Promise<void>;
  clearSearch: () => void;
  clearUiSearch: () => void;
  clearUiSearchLane: () => void;
  setUiDebounce: (term: string, generation: number) => void;
  clearUiDebounce: () => void;
}

export async function searchWithResults(
  query: string,
  filter = 'all',
  options?: SearchRequestOptions,
): Promise<SearchState['results'] | undefined> {
  const source: SearchSource = options?.source ?? 'console';
  const { setState, getState } = useSearchStore;
  if (!query.trim()) {
    if (source === 'ui') {
      getState().clearUiSearchLane();
    } else {
      getState().clearSearch();
    }
    return;
  }

  activeSearch?.abort();
  const request = new AbortController();
  activeSearch = request;
  loadNextPage = undefined;
  const isCurrent = () => activeSearch === request && !request.signal.aborted;

  const { languages, language } = useListeningPreferences.getState();
  const targetLanguages = languages.length > 0 ? languages : language;
  const nextGeneration = getState().searchGeneration + 1;
  let enrichmentPending = false;
  setState({
    ...emptyPagination,
    isLoading: true,
    isEnrichmentPending: false,
    error: null,
    results: [],
    discovery: null,
    query,
    filter: filter || 'all',
    searchOwner: source,
    searchGeneration: nextGeneration,
    uiDebounce: null,
  });

  try {
    const page = await appMusic.explore({
      query,
      filter,
      languages: targetLanguages,
      locale: options?.locale ?? listeningLocale(languages[0] ?? language),
      signal: request.signal,
      onMatch: (match) => {
        if (!isCurrent()) return;
        const currentResults = getState().results;
        if (!currentResults.some(track => track.id === match.id)) {
          setState({ results: [match, ...currentResults] });
        }
      },
      onDiscovery: (discovery) => {
        if (!isCurrent()) return;
        setState({ discovery });
      },
      onEnrichmentStateChange: (pending) => {
        if (!isCurrent()) return;
        enrichmentPending = pending;
        setState({ isEnrichmentPending: pending });
      },
    });
    if (!isCurrent()) return;
    loadNextPage = page.loadNext;
    setState({
      results: page.items,
      nextCursor: page.nextCursor,
      completeness: page.completeness,
      isLoading: false,
      isEnrichmentPending: enrichmentPending,
    });
    return page.items;
  } catch (err) {
    if (!isCurrent()) return;
    setState({
      error: err instanceof Error ? err.message : 'Search failed',
      isLoading: false,
      isEnrichmentPending: false,
      results: [],
    });
  }
}

async function loadMore(source: SearchSource = 'console'): Promise<void> {
  const { getState, setState } = useSearchStore;
  const { nextCursor, searchOwner, isLoadingMore } = getState();
  const request = activeSearch;
  if (!request || request.signal.aborted || !loadNextPage || !nextCursor || searchOwner !== source || isLoadingMore) return;

  const readPage = loadNextPage;
  const isCurrent = () => activeSearch === request && !request.signal.aborted;
  setState({ isLoadingMore: true, loadMoreError: null });
  try {
    const page = await readPage(request.signal);
    if (!isCurrent()) return;
    const { results } = getState();
    const seen = new Set(results.map(item => `${item.type}:${item.id}`));
    const added = page.items.filter(item => {
      const key = `${item.type}:${item.id}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
    loadNextPage = page.loadNext;
    setState({
      results: [...results, ...added],
      nextCursor: page.nextCursor,
      completeness: page.completeness,
      isLoadingMore: false,
    });
  } catch (error) {
    if (!isCurrent()) return;
    setState({
      isLoadingMore: false,
      loadMoreError: error instanceof Error ? error.message : 'Search continuation failed',
    });
  }
}

export async function getSuggestionsWithResults(
  query: string,
  options?: SearchRequestOptions,
): Promise<string[] | undefined> {
  const source: SearchSource = options?.source ?? 'console';
  const { setState, getState } = useSearchStore;
  if (!query.trim()) {
    const currentOwner = getState().suggestionsOwner;
    if (currentOwner === source || currentOwner === null) {
      activeSuggestions?.abort();
      activeSuggestions = undefined;
      setState({ suggestions: [], suggestionsOwner: null });
    }
    return;
  }

  activeSuggestions?.abort();
  const request = new AbortController();
  activeSuggestions = request;
  const isCurrent = () => activeSuggestions === request && !request.signal.aborted;
  setState({ suggestionsOwner: source });

  try {
    const { languages, language } = useListeningPreferences.getState();
    const suggestions = await appMusic.suggest({
      query,
      locale: options?.locale ?? listeningLocale(languages[0] ?? language),
      signal: request.signal,
    });
    if (!isCurrent()) return;
    setState({ suggestions });
    return suggestions;
  } catch {
    if (!isCurrent()) return;
    setState({ suggestions: [] });
  }
}

export const useSearchStore = create<SearchState>((set, get) => ({
  ...emptyPagination,
  query: '',
  results: [],
  suggestions: [],
  isLoading: false,
  isEnrichmentPending: false,
  error: null,
  filter: 'all',
  discovery: null,
  searchOwner: null,
  suggestionsOwner: null,
  searchGeneration: 0,
  uiDebounce: null,

  search: async (query, filter, options) => {
    await searchWithResults(query, filter, options);
  },

  loadMore,

  getSuggestions: async (query, options) => {
    await getSuggestionsWithResults(query, options);
  },

  clearSearch: () => {
    activeSearch?.abort();
    activeSearch = undefined;
    loadNextPage = undefined;
    activeSuggestions?.abort();
    activeSuggestions = undefined;
    set((state) => ({
      ...emptyPagination,
      query: '',
      results: [],
      suggestions: [],
      discovery: null,
      error: null,
      isLoading: false,
      isEnrichmentPending: false,
      searchOwner: null,
      suggestionsOwner: null,
      uiDebounce: null,
      searchGeneration: state.searchGeneration + 1,
    }));
  },

  clearUiSearchLane: () => {
    const { searchOwner, uiDebounce } = get();
    if (searchOwner !== 'ui') {
      if (uiDebounce) set({ uiDebounce: null });
      return;
    }
    activeSearch?.abort();
    activeSearch = undefined;
    loadNextPage = undefined;
    set((state) => ({
      ...emptyPagination,
      query: '',
      results: [],
      discovery: null,
      error: null,
      isLoading: false,
      isEnrichmentPending: false,
      searchOwner: null,
      uiDebounce: null,
      searchGeneration: state.searchGeneration + 1,
    }));
  },

  clearUiSearch: () => {
    const { searchOwner, suggestionsOwner, uiDebounce } = get();
    const next: Partial<SearchState> = {};

    if (uiDebounce) {
      next.uiDebounce = null;
    }

    if (searchOwner === 'ui') {
      activeSearch?.abort();
      activeSearch = undefined;
      loadNextPage = undefined;
      Object.assign(next, emptyPagination);
      next.query = '';
      next.results = [];
      next.discovery = null;
      next.error = null;
      next.isLoading = false;
      next.isEnrichmentPending = false;
      next.searchOwner = null;
      next.searchGeneration = get().searchGeneration + 1;
    }

    if (suggestionsOwner === 'ui') {
      activeSuggestions?.abort();
      activeSuggestions = undefined;
      next.suggestions = [];
      next.suggestionsOwner = null;
    }

    if (Object.keys(next).length > 0) {
      set(next);
    }
  },

  setUiDebounce: (term, generation) => {
    set({ uiDebounce: { term, generation } });
  },

  clearUiDebounce: () => {
    if (get().uiDebounce !== null) set({ uiDebounce: null });
  },
}));

useCatalogStore.subscribe((state, previous) => {
  if (state.provider !== previous.provider) useSearchStore.getState().clearSearch();
});

useListeningPreferences.subscribe((state, previous) => {
  const curLangs = state.languages.join(',');
  const prevLangs = previous.languages.join(',');
  if (curLangs === prevLangs && state.language === previous.language) return;
  const { query, filter, searchOwner } = useSearchStore.getState();
  activeSuggestions?.abort();
  activeSuggestions = undefined;
  useSearchStore.setState({ suggestions: [], suggestionsOwner: null });
  if (query.trim()) {
    void searchWithResults(query, filter, { source: searchOwner ?? 'console' });
  }
});
