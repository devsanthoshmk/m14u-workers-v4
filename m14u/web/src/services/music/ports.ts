import type { Entities, Kind, Lyrics, Page, PlaybackResolution, Provider, Ref, Result, Song } from './domain';

export interface RequestContext {
  signal?: AbortSignal;
  provider?: Provider;
  locale?: MusicLocale;
}

export interface MusicLocale {
  language?: string;
  region?: string;
}

export interface SearchRequest<K extends Kind> extends PageRequest {
  query: string;
  kind: K;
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

export interface MusicProvider {
  search<K extends Kind>(request: SearchRequest<K>, signal: AbortSignal): Promise<Result<Page<Entities[K]>>>;
  details<K extends Kind>(ref: Ref<K>, page: PageRequest, signal: AbortSignal): Promise<Result<Entities[K]>>;
  artistSongs(ref: Ref<'artist'>, page: PageRequest, signal: AbortSignal): Promise<Result<Page<Song>>>;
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
