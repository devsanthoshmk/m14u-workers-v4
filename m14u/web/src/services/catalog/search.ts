import type { TrackItem } from '@/types/music';
import { rankSongsByLanguage } from '@/lib/utils/musicLanguage';
import { anyAbortSignal, timeoutAbortSignal } from '@/lib/modules/resolver/abortSignal';
import { searchJioSaavn } from '@/services/jiosaavn/jiosaavn';
import { findMoreByArtist, findSaavnAlternatives, findSaavnMatch, findYouTubeSong } from '@/services/jiosaavn/saavnDiscovery';
import { catalogApi } from './apiClient';
import { resolveCatalogSearchRoute } from './policy';
import type {
  CatalogSearchClient,
  CatalogSearchDiscovery,
  CatalogSearchInput,
  CatalogSearchItem,
  CatalogSuggestInput,
} from './types';

const SUGGESTION_LIMIT = 8;

async function enrichSaavnSearch(
  seedLookup: ReturnType<typeof findYouTubeSong>,
  results: TrackItem[],
  signal: AbortSignal,
  hooks?: Pick<CatalogSearchInput, 'onMatch' | 'onDiscovery' | 'onEnrichmentStateChange'>,
): Promise<void> {
  const timeout = timeoutAbortSignal(12000);
  const combined = anyAbortSignal([signal, timeout.signal]);
  const enrichSignal = combined.signal;
  let discovery: CatalogSearchDiscovery | undefined;

  try {
    const seed = await seedLookup;
    if (!seed || enrichSignal.aborted) return;

    const match = await findSaavnMatch(seed, results, enrichSignal);
    if (enrichSignal.aborted) return;

    if (match) {
      if (!results.some(track => track.id === match.id)) {
        hooks?.onMatch?.(match);
      }
      return;
    }

    discovery = { song: seed, alternatives: [], loading: true };
    hooks?.onDiscovery?.(discovery);

    const recTimeout = timeoutAbortSignal(10000);
    const recCombined = anyAbortSignal([signal, recTimeout.signal]);
    let alternatives: TrackItem[] = [];
    try {
      alternatives = await findSaavnAlternatives(seed, results, recCombined.signal).catch(() => []);
    } finally {
      recCombined.cleanup();
      recTimeout.cleanup();
    }

    if (signal.aborted) return;

    if (alternatives.length) {
      discovery = { ...discovery, alternatives };
    } else {
      const artistTimeout = timeoutAbortSignal(5000);
      const artistCombined = anyAbortSignal([signal, artistTimeout.signal]);
      try {
        const tracks = await findMoreByArtist(seed, results, artistCombined.signal);
        if (!artistCombined.signal.aborted) {
          discovery = { ...discovery, alternatives: tracks, sameArtist: true };
        }
      } finally {
        artistCombined.cleanup();
        artistTimeout.cleanup();
      }
    }
  } catch {
    // Discovery is optional; don't replace the primary search with an error.
  } finally {
    combined.cleanup();
    timeout.cleanup();
    if (discovery && !signal.aborted) {
      hooks?.onDiscovery?.({ ...discovery, loading: false });
    }
    if (!signal.aborted) {
      hooks?.onEnrichmentStateChange?.(false);
    }
  }
}

function toUniqueSuggestionTitles(tracks: TrackItem[]): string[] {
  return [...new Set(tracks.map(track => track.title))].slice(0, SUGGESTION_LIMIT);
}

export async function searchCatalog(input: CatalogSearchInput): Promise<CatalogSearchItem[]> {
  const { query, filter = 'all', languages = '', signal, onMatch, onDiscovery, onEnrichmentStateChange } = input;
  const route = resolveCatalogSearchRoute();

  if (route.kind === 'android-jiosaavn-fallback') {
    route.triggerRecoveryProbe();
    const saavnResults = await searchJioSaavn(query, signal, undefined, { allowNative: true });
    signal.throwIfAborted();
    return rankSongsByLanguage(saavnResults, languages, query);
  }

  if (route.kind === 'web-jiosaavn') {
    const primary = searchJioSaavn(query, signal);
    const seedTimeout = timeoutAbortSignal(8000);
    const seedCombined = anyAbortSignal([signal, seedTimeout.signal]);
    const seed = findYouTubeSong(query, seedCombined.signal)
      .catch(() => undefined)
      .finally(() => {
        seedCombined.cleanup();
        seedTimeout.cleanup();
      });

    const results = rankSongsByLanguage(await primary, languages, query);
    signal.throwIfAborted();
    onEnrichmentStateChange?.(true);
    void enrichSaavnSearch(seed, results, signal, { onMatch, onDiscovery, onEnrichmentStateChange });
    return results;
  }

  const data = await catalogApi.search(
    {
      query,
      filter,
      catalog: route.kind === 'android-youtube' ? 'youtube' : undefined,
    },
    signal,
  );
  signal.throwIfAborted();
  return rankSongsByLanguage(data, languages, query);
}

export async function suggestCatalog(input: CatalogSuggestInput): Promise<string[]> {
  const { query, signal } = input;
  const route = resolveCatalogSearchRoute();

  if (route.kind === 'android-jiosaavn-fallback') {
    route.triggerRecoveryProbe();
    const tracks = await searchJioSaavn(query, signal, SUGGESTION_LIMIT, { allowNative: true });
    signal.throwIfAborted();
    return toUniqueSuggestionTitles(tracks);
  }

  if (route.kind === 'web-jiosaavn') {
    const tracks = await searchJioSaavn(query, signal);
    signal.throwIfAborted();
    return toUniqueSuggestionTitles(tracks);
  }

  const suggestions = await catalogApi.searchSuggestions(
    {
      query,
      catalog: route.kind === 'android-youtube' ? 'youtube' : undefined,
    },
    signal,
  );
  signal.throwIfAborted();
  return suggestions;
}

export const catalogSearchClient: CatalogSearchClient = {
  search: searchCatalog,
  suggest: suggestCatalog,
};
