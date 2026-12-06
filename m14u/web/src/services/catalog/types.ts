import type { TrackItem, YTListItem } from '@/types/music';

export type CatalogSearchItem = TrackItem | YTListItem;

export interface CatalogSearchDiscovery {
  song: Pick<TrackItem, 'title' | 'author'>;
  alternatives: TrackItem[];
  loading: boolean;
  sameArtist?: boolean;
}

export interface CatalogSearchInput {
  query: string;
  filter?: string;
  languages?: string | readonly string[];
  signal: AbortSignal;
  onMatch?: (track: TrackItem) => void;
  onDiscovery?: (discovery: CatalogSearchDiscovery) => void;
  onEnrichmentStateChange?: (pending: boolean) => void;
}

export interface CatalogSuggestInput {
  query: string;
  signal: AbortSignal;
}

export interface CatalogSearchClient {
  search: (input: CatalogSearchInput) => Promise<CatalogSearchItem[]>;
  suggest: (input: CatalogSuggestInput) => Promise<string[]>;
}
