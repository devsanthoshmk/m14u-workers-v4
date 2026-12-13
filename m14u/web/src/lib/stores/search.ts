import { create } from 'zustand';
import type { TrackItem, YTListItem } from '@/types/music';
import { useCatalogStore } from '@/stores/catalogStore';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import type { CatalogSearchDiscovery } from '@/services/catalog';
import { appMusic } from '@/services/music/appCollections';

let activeSearch: AbortController | undefined;
let activeSuggestions: AbortController | undefined;

export type SearchDiscovery = CatalogSearchDiscovery;
export type SearchSource = 'ui' | 'console';

export interface SearchRequestOptions {
  source?: SearchSource;
}

export interface SearchState {
  query: string;
  results: (TrackItem | YTListItem)[];
  suggestions: string[];
  isLoading: boolean;
  isEnrichmentPending: boolean;
  error: string | null;
  filter: string;
  discovery: SearchDiscovery | null;
  searchOwner: SearchSource | null;
  suggestionsOwner: SearchSource | null;
  searchGeneration: number;
  uiDebounce: { term: string; generation: number } | null;

  search: (query: string, filter?: string, options?: SearchRequestOptions) => Promise<void>;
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
  const isCurrent = () => activeSearch === request && !request.signal.aborted;

  const { languages, language } = useListeningPreferences.getState();
  const targetLanguages = languages.length > 0 ? languages : language;
  const nextGeneration = getState().searchGeneration + 1;
  let enrichmentPending = false;
  setState({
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
    const results = await appMusic.explore({
      query,
      filter,
      languages: targetLanguages,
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
    setState({ results, isLoading: false, isEnrichmentPending: enrichmentPending });
    return results;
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
    const suggestions = await appMusic.suggest({
      query,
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

  getSuggestions: async (query, options) => {
    await getSuggestionsWithResults(query, options);
  },

  clearSearch: () => {
    activeSearch?.abort();
    activeSearch = undefined;
    activeSuggestions?.abort();
    activeSuggestions = undefined;
    set((state) => ({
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
    set((state) => ({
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
