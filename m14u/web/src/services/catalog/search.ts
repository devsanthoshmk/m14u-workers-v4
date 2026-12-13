import type { TrackItem } from '@/types/music';
import { rankSongsByLanguage } from '@/lib/utils/musicLanguage';
import { anyAbortSignal, timeoutAbortSignal } from '@/lib/modules/resolver/abortSignal';
import { findMoreByArtist, findSaavnAlternatives, findSaavnMatch, findYouTubeSong } from '@/services/jiosaavn/saavnDiscovery';
import type { CatalogSearchRoute } from './policy';
import { toPlayerTrack } from '@/services/music/appAdapters';
import { isKind, type Entities, type Kind } from '@/services/music/domain';
import type { createMusicGateway } from '@/services/music/gateway';
import type { BlendedSearchFilter } from '@/services/music/ports';
import type {
  CatalogSearchClient,
  CatalogSearchDiscovery,
  CatalogSearchInput,
  CatalogSearchItem,
} from './types';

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

type ExploreGateway = Pick<ReturnType<typeof createMusicGateway>, 'search' | 'searchBlended' | 'suggest'>;

function asSearchItem(entity: Entities[Kind]): CatalogSearchItem {
  if (entity.kind === 'song') return toPlayerTrack(entity);
  return {
    id: entity.ref.provider === 'jiosaavn' ? `jiosaavn:${entity.ref.id}` : entity.ref.id,
    name: entity.name,
    img: entity.artwork ?? '',
    type: entity.kind,
    description: entity.description ?? undefined,
    ...(entity.kind === 'album' && {
      author: entity.artists.map(artist => artist.name).join(', '),
      year: entity.year,
    }),
    ...(entity.kind === 'playlist' && { author: entity.author }),
  };
}

function isBlendedFilter(filter: string): filter is BlendedSearchFilter {
  return filter === 'all' || filter === 'video' || filter === 'channel' ||
    filter === 'relevance' || filter === 'upload_date' || filter === 'view_count';
}

export function createCatalogSearchClient(
  capture: () => { route: CatalogSearchRoute['kind']; gateway: ExploreGateway },
): CatalogSearchClient {
  async function search(input: CatalogSearchInput): Promise<CatalogSearchItem[]> {
    const { query, filter = 'all', languages = '', signal, onMatch, onDiscovery, onEnrichmentStateChange } = input;
    signal.throwIfAborted();
    const { route, gateway } = capture();
    if (route === 'android-youtube' && isBlendedFilter(filter)) {
      const result = await gateway.searchBlended(query, filter, { signal });
      signal.throwIfAborted();
      if (!result.ok) throw new Error(result.error.message);
      return rankSongsByLanguage(result.data, languages, query);
    }

    const kind = isKind(filter) ? filter : 'song';
    const primary = gateway.search({ kind, query }, { signal });
    let seed: ReturnType<typeof findYouTubeSong> | undefined;
    let seedRequest: AbortController | undefined;
    if (route === 'web-jiosaavn' && kind === 'song') {
      const seedTimeout = timeoutAbortSignal(8000);
      seedRequest = new AbortController();
      const seedCombined = anyAbortSignal([signal, seedTimeout.signal, seedRequest.signal]);
      seed = findYouTubeSong(query, seedCombined.signal)
        .catch(() => undefined)
        .finally(() => {
          seedCombined.cleanup();
          seedTimeout.cleanup();
        });
    }

    const result = await primary;
    signal.throwIfAborted();
    if (!result.ok) {
      seedRequest?.abort();
      throw new Error(result.error.message);
    }
    const results = rankSongsByLanguage(result.data.items.map(asSearchItem), languages, query);
    if (seed) {
      const tracks = results.filter((item): item is TrackItem => item.type === 'song');
      onEnrichmentStateChange?.(true);
      void enrichSaavnSearch(seed, tracks, signal, { onMatch, onDiscovery, onEnrichmentStateChange });
    }
    return results;
  }

  return {
    search,
    async suggest({ query, signal }) {
      const { gateway } = capture();
      const result = await gateway.suggest(query, { signal });
      signal.throwIfAborted();
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
  };
}
