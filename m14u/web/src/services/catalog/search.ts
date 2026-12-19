import type { TrackItem } from '@/types/music';
import { rankSongsByLanguage } from '@/lib/utils/musicLanguage';
import { anyAbortSignal, timeoutAbortSignal } from '@/lib/modules/resolver/abortSignal';
import type * as SaavnDiscovery from '@/services/music/saavnDiscovery';
import type { CatalogSearchRoute } from './policy';
import { toPlayerTrack } from '@/services/music/appAdapters';
import { isKind, type Entities, type Kind, type Page } from '@/services/music/domain';
import type { createMusicGateway } from '@/services/music/gateway';
import type { BlendedSearchFilter, MusicLocale } from '@/services/music/ports';
import type {
  CatalogSuggestInput,
  CatalogSearchDiscovery,
  CatalogSearchInput,
  CatalogSearchItem,
} from './types';

type Enrichment = Pick<typeof SaavnDiscovery, 'findYouTubeSong' | 'findSaavnMatch' | 'findSaavnAlternatives' | 'findMoreByArtist'>;

async function enrichSaavnSearch(
  enrichment: Enrichment,
  seedLookup: ReturnType<typeof SaavnDiscovery.findYouTubeSong>,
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

    const match = await enrichment.findSaavnMatch(seed, results, enrichSignal);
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
      alternatives = await enrichment.findSaavnAlternatives(seed, results, recCombined.signal).catch(() => []);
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
        const tracks = await enrichment.findMoreByArtist(seed, results, artistCombined.signal);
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

interface ExploreSearchInput extends CatalogSearchInput {
  locale?: MusicLocale;
  cursor?: string;
}

export interface ExploreSearchPage extends Pick<Page<CatalogSearchItem>, 'items' | 'nextCursor' | 'completeness'> {
  loadNext?: (signal: AbortSignal) => Promise<ExploreSearchPage>;
}

function parseSearchLanguages(languages: string | readonly string[] | undefined): string[] | undefined {
  if (!languages) return undefined;
  const parts = typeof languages === 'string'
    ? languages.split(',')
    : languages;
  const cleaned = parts.map(part => part.trim()).filter(Boolean);
  return cleaned.length ? cleaned : undefined;
}

export function createCatalogSearchClient(
  capture: () => { route: CatalogSearchRoute['kind']; gateway: ExploreGateway },
  enrichment?: Enrichment,
) {
  async function search(input: ExploreSearchInput): Promise<ExploreSearchPage> {
    const { query, filter = 'all', languages = '', locale, cursor, signal, onMatch, onDiscovery, onEnrichmentStateChange } = input;
    signal.throwIfAborted();
    const { route, gateway } = capture();
    if (route === 'android-youtube' && isBlendedFilter(filter)) {
      if (cursor !== undefined) throw new Error('Blended search has no continuation');
      const result = await gateway.searchBlended(query, filter, { signal, locale });
      signal.throwIfAborted();
      if (!result.ok) throw new Error(result.error.message);
      return {
        items: rankSongsByLanguage(result.data, languages, query),
        nextCursor: null,
        completeness: result.warnings.length ? 'partial' : 'unknown',
      };
    }

    const kind = isKind(filter) ? filter : 'song';
    const requestLanguages = parseSearchLanguages(languages);
    async function readPage(requestSignal: AbortSignal, pageCursor?: string): Promise<ExploreSearchPage> {
      requestSignal.throwIfAborted();
      const result = await gateway.search(
        { kind, query, locale, cursor: pageCursor, ...(requestLanguages && { languages: requestLanguages }) },
        { signal: requestSignal },
      );
      requestSignal.throwIfAborted();
      if (!result.ok) throw new Error(result.error.message);
      const { items, nextCursor, completeness } = result.data;
      return {
        items: rankSongsByLanguage(items.map(asSearchItem), languages, query),
        nextCursor,
        completeness,
        ...(nextCursor && { loadNext: (nextSignal: AbortSignal) => readPage(nextSignal, nextCursor) }),
      };
    }

    const page = await readPage(signal, cursor);
    signal.throwIfAborted();
    if (enrichment && cursor === undefined && route === 'web-jiosaavn' && kind === 'song') {
      const tracks = page.items.filter((item): item is TrackItem => item.type === 'song');
      if (tracks.length < 5) {
        const seedTimeout = timeoutAbortSignal(8000);
        const seedCombined = anyAbortSignal([signal, seedTimeout.signal]);
        const seed = enrichment.findYouTubeSong(query, seedCombined.signal)
          .catch(() => undefined)
          .finally(() => {
            seedCombined.cleanup();
            seedTimeout.cleanup();
          });
        onEnrichmentStateChange?.(true);
        void enrichSaavnSearch(enrichment, seed, tracks, signal, { onMatch, onDiscovery, onEnrichmentStateChange });
      }
    }
    return page;
  }

  return {
    search,
    async suggest({ query, signal, locale }: CatalogSuggestInput & { locale?: MusicLocale }) {
      const { gateway } = capture();
      const result = await gateway.suggest(query, { signal, locale });
      signal.throwIfAborted();
      if (!result.ok) throw new Error(result.error.message);
      return result.data;
    },
  };
}
