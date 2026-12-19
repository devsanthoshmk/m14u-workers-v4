import type { CatalogSearchItem } from '@/services/catalog/types';
import type { ArtistGallery, Channel, ChannelRef, Entities, Kind, Lyrics, Page, PlaybackResolution, Provider, Ref, Result, Song } from './domain';

export interface RequestContext {
  signal?: AbortSignal;
  provider?: Provider;
  locale?: MusicLocale;
  languages?: readonly string[];
}

export interface MusicLocale {
  language?: string;
  region?: string;
}

export interface SearchRequest<K extends Kind> extends PageRequest {
  query: string;
  kind: K;
  languages?: readonly string[];
}

export interface PageRequest {
  locale?: MusicLocale;
  cursor?: string;
  limit?: number;
}

export interface PlatformPolicy {
  defaultProvider: Provider;
  metadataProviders: readonly Provider[];
  playbackProviders: readonly Provider[];
}

export interface PlaybackPort {
  resolve(ref: Ref<'song'>, signal: AbortSignal): Promise<Result<PlaybackResolution>>;
}

export type BlendedSearchFilter = 'all' | 'video' | 'channel' | 'relevance' | 'upload_date' | 'view_count';

export interface MusicProvider {
  channel?(ref: ChannelRef, signal: AbortSignal): Promise<Result<Channel>>;
  gallery?(refs: readonly Ref<'artist'>[], signal: AbortSignal): Promise<Result<ArtistGallery>>;
  search<K extends Kind>(request: SearchRequest<K>, signal: AbortSignal): Promise<Result<Page<Entities[K]>>>;
  searchBlended?(query: string, filter: BlendedSearchFilter, signal: AbortSignal): Promise<Result<CatalogSearchItem[]>>;
  suggest?(query: string, signal: AbortSignal): Promise<Result<string[]>>;

  details<K extends Kind>(ref: Ref<K>, page: PageRequest, signal: AbortSignal): Promise<Result<Entities[K]>>;
  artistSongs(ref: Ref<'artist'>, page: PageRequest, signal: AbortSignal): Promise<Result<Page<Song>>>;
  chartPlaylists?(region: string, signal: AbortSignal): Promise<Result<Page<Entities['playlist']>>>;
  featured?(signal: AbortSignal): Promise<Result<Page<Song>>>;
  recommend(ref: Ref<'song'>, signal: AbortSignal): Promise<Result<Page<Song>>>;
  lyrics(ref: Ref<'song'>, signal: AbortSignal): Promise<Result<Lyrics>>;
}

export interface JsonResponse {
  status: number;
  body: unknown;
  retryAfter?: string;
}

export type Query = Readonly<Record<string, string | number | undefined>>;
export type MusicTransport = (url: string, signal: AbortSignal) => Promise<JsonResponse>;
export type MusicOrigin = (path: string, query: Query) => string;
