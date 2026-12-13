import type { TrackItem, YTListItem } from '@/types/music';
import { toPlayerTrack } from './appAdapters';
import { withDeadline } from './deadline';
import { fail, ok, type Album, type Artist, type Playlist, type Result, type Song } from './domain';
import type { createMusicGateway } from './gateway';

type Gateway = Pick<ReturnType<typeof createMusicGateway>,
  'getAlbum' | 'getArtist' | 'getArtistSongs' | 'getPlaylist' | 'getChannel' | 'getArtistGallery'>;

export interface ListView {
  id: string;
  name: string;
  type: 'album' | 'artist' | 'playlist' | 'channel';
  items: TrackItem[];
  img?: string;
  author?: string;
  year?: string;
  albums?: YTListItem[];
  hasContinuation?: boolean;
}

function toCard(entity: Album | Artist | Playlist): YTListItem {
  return {
    id: entity.ref.provider === 'jiosaavn' ? `jiosaavn:${entity.ref.id}` : entity.ref.id,
    name: entity.name,
    type: entity.kind,
    img: entity.artwork ?? '',
    ...(entity.kind === 'album' && entity.year && { year: entity.year }),
    ...(entity.kind === 'album' && entity.artists.length > 0 && { author: entity.artists.map(artist => artist.name).join(', ') }),
    ...(entity.kind === 'playlist' && entity.author && { author: entity.author }),
  };
}

const LIST_TIMEOUT_MS = 15_000;
const MAX_PLAYLIST_CONTINUATIONS = 12;

export function createAppMusicLists(youtube: Gateway, jiosaavn: Gateway) {
  function collection<K extends 'album' | 'artist' | 'playlist'>(kind: K, id: string) {
    if (id.startsWith('jiosaavn:')) return {
      gateway: jiosaavn,
      ref: { kind, provider: 'jiosaavn' as const, id: id.slice('jiosaavn:'.length) },
    };
    return { gateway: youtube, ref: { kind, provider: 'youtube' as const, id } };
  }

  return {
    async album(id: string, signal: AbortSignal): Promise<Result<ListView>> {
      const { gateway, ref } = collection('album', id);
      const result = await gateway.getAlbum(ref, { signal });
      if (!result.ok) return result;
      const album = result.data;
      return ok({
        id, name: album.name, type: 'album', img: album.artwork ?? undefined,
        author: album.artists.map(artist => artist.name).join(', ') || undefined, year: album.year,
        items: album.tracks?.items.map(toPlayerTrack) ?? [],
      });
    },

    async artist(id: string, signal: AbortSignal): Promise<Result<ListView>> {
      const { gateway, ref } = collection('artist', id);
      const result = await gateway.getArtist(ref, { signal });
      if (!result.ok) return result;
      const artist = result.data;
      const tracks = artist.tracks ? ok(artist.tracks) : await gateway.getArtistSongs(ref, {}, { signal });
      if (!tracks.ok) return tracks;
      return ok({
        id, name: artist.name, type: 'artist', img: artist.artwork ?? undefined,
        items: tracks.data.items.map(toPlayerTrack), albums: artist.albums?.map(toCard),
      });
    },

    async playlist(id: string, all: boolean, signal: AbortSignal): Promise<Result<ListView>> {
      const { gateway, ref } = collection('playlist', id);
      return withDeadline(signal, LIST_TIMEOUT_MS, async requestSignal => {
        const context = { signal: requestSignal };
        const initial = await gateway.getPlaylist(ref, {}, context);
        if (!initial.ok) return initial;
        const playlist = initial.data;
        const mapTrack = (song: Song): TrackItem => ({
          ...toPlayerTrack(song), type: ref.provider === 'youtube' ? 'video' : 'song',
        });
        const items = playlist.tracks?.items.map(mapTrack) ?? [];
        let page = playlist.tracks;
        const seen = new Set<string>();
        for (let count = 0; all && page?.nextCursor && count < MAX_PLAYLIST_CONTINUATIONS; count++) {
          const cursor = page.nextCursor;
          if (seen.has(cursor)) return fail('invalid-response', 'Playlist repeated its continuation');
          seen.add(cursor);
          const next = await gateway.getPlaylist(ref, { cursor }, context);
          if (!next.ok) return next;
          page = next.data.tracks;
          if (!page) return fail('invalid-response', 'Playlist continuation is missing tracks');
          items.push(...page.items.map(mapTrack));
        }
        return ok({
          id, name: playlist.name, type: 'playlist', img: playlist.artwork ?? undefined, author: playlist.author, items,
          ...(page?.nextCursor ? { hasContinuation: true } : page?.completeness === 'complete' && { hasContinuation: false }),
        });
      });
    },

    async channel(id: string, signal: AbortSignal): Promise<Result<ListView>> {
      const result = await youtube.getChannel({ id, provider: 'youtube', kind: 'channel' }, { signal });
      if (!result.ok) return result;
      return ok({
        id, name: result.data.name, type: 'channel', img: result.data.artwork ?? undefined,
        items: result.data.videos.map(song => ({ ...toPlayerTrack(song), type: 'video' })),
      });
    },

    async gallery(ids: string[], signal: AbortSignal): Promise<Result<ListView>> {
      const refs = ids.slice(0, 12).map(id => ({ id, kind: 'artist' as const, provider: 'youtube' as const }));
      const result = await youtube.getArtistGallery(refs, { signal });
      if (!result.ok) return result;
      const { userArtists, relatedArtists, relatedPlaylists } = result.data;
      return ok({
        id: 'gallery', name: 'Your Library', type: 'playlist', items: [],
        albums: [...userArtists, ...relatedArtists, ...relatedPlaylists].map(toCard),
      });
    },
  };
}
