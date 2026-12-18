export type Provider = 'youtube' | 'jiosaavn' | 'open-audio';
export type Kind = 'song' | 'album' | 'artist' | 'playlist';
export type Ref<K extends Kind = Kind> = Readonly<{ provider: Provider; kind: K; id: string }>;

export interface Total {
  value: number;
  accuracy: 'exact' | 'estimated';
  scope: 'provider' | 'filtered';
}

export interface Page<T> {
  items: T[];
  nextCursor: string | null;
  pageCount: number;
  total: Total | null;
  completeness: 'complete' | 'partial' | 'unknown';
}

interface Entity<K extends Kind> {
  kind: K;
  ref: Ref<K>;
  name: string;
  artwork: string | null;
  sourceUrl: string | null;
}

export interface ArtistCredit {
  name: string;
  ref: Ref<'artist'> | null;
  role: string | null;
}

export interface Song extends Entity<'song'> {
  artists: ArtistCredit[];
  album: { name: string | null; ref: Ref<'album'> | null } | null;
  durationSeconds: number | null;
  language: string | null;
  releaseDate: string | null;
  label: string | null;
  tags?: readonly string[];
  licenseLabel?: string;
  licenseUrl?: string;
}

export interface Album extends Entity<'album'> {
  language?: string;
  artists: ArtistCredit[];
  description: string | null;
  tracks: Page<Song> | null;
  year?: string;
}

export interface Artist extends Entity<'artist'> {
  description: string | null;
  tracks?: Page<Song>;
  albums?: Album[];
}

export interface Playlist extends Entity<'playlist'> {
  language?: string;
  description: string | null;
  author?: string;
  tracks: Page<Song> | null;
}

export type ChannelRef = Readonly<{ provider: 'youtube'; kind: 'channel'; id: string }>;
export interface Channel {
  ref: ChannelRef;
  name: string;
  artwork: string | null;
  videos: Song[];
}

export interface ArtistGallery {
  userArtists: Artist[];
  relatedArtists: Artist[];
  relatedPlaylists: Playlist[];
}

export interface Entities {
  song: Song;
  album: Album;
  artist: Artist;
  playlist: Playlist;
}

export interface Lyrics {
  text: string;
  copyright: string | null;
}

export type PlaybackResolution =
  | { kind: 'native'; ref: Ref<'song'> }
  | { kind: 'direct'; ref: Ref<'song'>; sources: readonly {
      url: string; mimeType: string | null; expiresAtMs: number | null;
    }[] };

export type ErrorCode =
  | 'invalid-input' | 'unsupported' | 'cancelled' | 'timeout' | 'not-found'
  | 'rate-limited' | 'unavailable' | 'invalid-response' | 'storage';

export interface MusicError {
  code: ErrorCode;
  message: string;
  status?: number;
  retryAfter?: string;
}

export type Warning = 'origin-fallback' | 'rows-omitted' | 'pagination-stalled';
export type Result<T> = { ok: true; data: T; warnings: Warning[] } | { ok: false; error: MusicError };

export function isProvider(value: unknown): value is Provider {
  return value === 'youtube' || value === 'jiosaavn' || value === 'open-audio';
}

export function isKind(value: unknown): value is Kind {
  return value === 'song' || value === 'album' || value === 'artist' || value === 'playlist';
}

export function validId(provider: Provider, kind: Kind, id: unknown): id is string {
  return typeof id === 'string' && (
    provider === 'open-audio' ? kind === 'song' && (/^(?:audius|openverse|freetouse|commons):[\w.-]{1,256}$/.test(id) ||
        /^archive:[\w.-]{1,192}:(?:[\w.!~*'()-]|%[\dA-F]{2}){1,500}$/i.test(id)) :
      provider === 'jiosaavn' ? /^[\w-]{1,64}$/.test(id) :
      kind === 'song' ? /^[\w-]{11}$/.test(id) : /^[\w-]{2,128}$/.test(id)
  );
}

export function refKey(ref: Ref): string {
  return `${ref.provider}:${ref.kind}:${ref.id}`;
}

export function ok<T>(data: T, warnings: Warning[] = []): Result<T> {
  return { ok: true, data, warnings };
}

export function fail<T>(code: ErrorCode, message: string, extra?: Pick<MusicError, 'status' | 'retryAfter'>): Result<T> {
  return { ok: false, error: { code, message, ...extra } };
}
