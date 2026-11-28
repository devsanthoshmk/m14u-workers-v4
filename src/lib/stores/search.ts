import { create } from 'zustand';
import type { TrackItem, YTListItem } from '@/types/music';
import { useCatalogStore } from '@/stores/catalogStore';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import { catalogSearchClient, type CatalogSearchDiscovery } from '@/services/catalog';

let activeSearch: AbortController | undefined;
let activeSuggestions: AbortController | undefined;

export type SearchDiscovery = CatalogSearchDiscovery;

export interface SearchState {
  query: string;
  results: (TrackItem | YTListItem)[];
  suggestions: string[];
  isLoading: boolean;
  error: string | null;
  filter: string;
  discovery: SearchDiscovery | null;

  search: (query: string, filter?: string) => Promise<void>;
  getSuggestions: (query: string) => Promise<void>;
  clearSearch: () => void;
}

export async function searchWithResults(query: string, filter = 'all'): Promise<SearchState['results'] | undefined> {
  const { setState, getState } = useSearchStore;
  if (!query.trim()) {
    getState().clearSearch();
    return;
  }

  activeSearch?.abort();
  const request = new AbortController();
  activeSearch = request;
  const isCurrent = () => activeSearch === request && !request.signal.aborted;

  const { languages, language } = useListeningPreferences.getState();
  const targetLanguages = languages.length > 0 ? languages : language;
  setState({ isLoading: true, error: null, results: [], discovery: null, query, filter: filter || 'all' });

  try {
    const results = await catalogSearchClient.search({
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
    });
    if (!isCurrent()) return;
    setState({ results, isLoading: false });
    return results;
  } catch (err) {
    if (!isCurrent()) return;
    setState({
      error: err instanceof Error ? err.message : 'Search failed',
      isLoading: false,
      results: [],
    });
  }
}

export async function getSuggestionsWithResults(query: string): Promise<string[] | undefined> {
  const { setState } = useSearchStore;
  activeSuggestions?.abort();
  if (!query.trim()) {
    activeSuggestions = undefined;
    setState({ suggestions: [] });
    return;
  }

  const request = new AbortController();
  activeSuggestions = request;
  const isCurrent = () => activeSuggestions === request && !request.signal.aborted;

  try {
    const suggestions = await catalogSearchClient.suggest({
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

export const useSearchStore = create<SearchState>((set) => ({
  query: '',
  results: [],
  suggestions: [],
  isLoading: false,
  error: null,
  filter: 'all',
  discovery: null,

  search: async (query, filter) => {
    await searchWithResults(query, filter);
  },

  getSuggestions: async (query) => {
    await getSuggestionsWithResults(query);
  },

  clearSearch: () => {
    activeSearch?.abort();
    activeSearch = undefined;
    activeSuggestions?.abort();
    activeSuggestions = undefined;
    set({ query: '', results: [], suggestions: [], discovery: null, error: null, isLoading: false });
  },
}));

useCatalogStore.subscribe((state, previous) => {
  if (state.provider !== previous.provider) useSearchStore.getState().clearSearch();
});

useListeningPreferences.subscribe((state, previous) => {
  const curLangs = state.languages.join(',');
  const prevLangs = previous.languages.join(',');
  if (curLangs === prevLangs && state.language === previous.language) return;
  const { query, filter } = useSearchStore.getState();
  activeSuggestions?.abort();
  activeSuggestions = undefined;
  useSearchStore.setState({ suggestions: [] });
  if (query.trim()) void searchWithResults(query, filter);
});
