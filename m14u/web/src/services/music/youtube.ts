import type { CatalogSearchItem } from '@/services/catalog/types';
import { fail, ok, validId, type Entities, type Page, type Kind, type Ref, type Result } from './domain';
import { createHttpProvider, normalizePage, parseSuggestions, unpaged, youtubePage, type HttpProviderOptions } from './http';
import { normalizeEntity, row, text } from './normalize';
import type { MusicLocale, MusicProvider, PageRequest, Query } from './ports';

const localeQuery = (locale?: MusicLocale) => ({
  hl: locale?.language ?? 'en',
  gl: locale?.region ?? 'US',
});

function blendedItem(value: unknown): CatalogSearchItem | null {
  const item = row(value);
  const { id, type } = item;
  if (type === 'song' || type === 'video') {
    const title = text(item.title);
    if (!title || !validId('youtube', 'song', id)) return null;
    return {
      id, title, type, author: text(item.author) ?? '', authorId: text(item.authorId) ?? '',
      duration: text(item.duration) ?? '', subtext: text(item.subtext) ?? undefined,
      albumId: text(item.albumId) ?? undefined, img: text(item.img) ?? undefined,
    };
  }
  if (type === 'album' || type === 'artist' || type === 'playlist' || type === 'channel') {
    const name = text(item.name);
    if (!name || !validId('youtube', 'artist', id)) return null;
    return {
      id, name, type, img: text(item.img) ?? '', author: text(item.author) ?? undefined,
      playlistId: text(item.playlistId) ?? undefined, year: text(item.year) ?? undefined,
      description: text(item.description) ?? undefined, videoCount: text(item.videoCount) ?? undefined,
      subscribers: text(item.subscribers) ?? undefined,
    };
  }
  return null;
}

export function createYouTubeMusicProvider(options: HttpProviderOptions): MusicProvider {
  const get = createHttpProvider(options);

  function getPage<K extends Kind>(path: string, kind: K, query: Query, page: PageRequest, signal: AbortSignal) {
    return get<Page<Entities[K]>>(path, query, signal, (payload, scope, token) => {
      const source = youtubePage(payload);
      return source ? normalizePage('youtube', kind, source, scope, token)
        : fail('invalid-response', 'Invalid YouTube page response');
    }, page.cursor, cursor => ({ ...query, cursor }));
  }

  return {
    search(request, signal) {
      const query = { ...localeQuery(request.locale), q: request.query, f: request.kind };
      return getPage('music/search', request.kind, query, request, signal);
    },

    searchBlended(query, filter, signal) {
      return get('search', { q: query, catalog: 'youtube', f: filter === 'all' ? undefined : filter }, signal, payload => {
        if (!Array.isArray(payload)) return fail('invalid-response', 'Invalid YouTube search response');
        const items = payload.flatMap(item => blendedItem(item) ?? []);
        if (payload.length && !items.length) return fail('invalid-response', 'YouTube search contains no valid rows');
        return ok(items, items.length === payload.length ? [] : ['rows-omitted']);
      });
    },

    suggest(query, signal) {
      return get('search-suggestions', { q: query, music: 'true', catalog: 'youtube' }, signal, parseSuggestions);
    },

    async details<K extends Kind>(ref: Ref<K>, page: PageRequest, signal: AbortSignal): Promise<Result<Entities[K]>> {
      if (ref.kind === 'playlist') {
        const query = { ...localeQuery(page.locale), id: ref.id };
        return get<Entities[K]>('music/playlist', query, signal, (payload, scope, token) => {
          const source = youtubePage(payload);
          const metadata = row(row(payload).playlist);
          if (!source || metadata.id !== ref.id) return fail('invalid-response', 'Invalid YouTube playlist response');
          const tracks = normalizePage('youtube', 'song', source, scope, token, { preserveOccurrences: true });
          if (!tracks.ok) return tracks;
          const entity = normalizeEntity('youtube', ref.kind, metadata, false, tracks.data);
          return entity ? ok(entity, tracks.warnings) : fail('invalid-response', 'Invalid YouTube playlist metadata');
        }, page.cursor, cursor => ({ ...query, cursor }));
      }
      const path = ref.kind === 'song' ? 'music/song' : ref.kind;
      return get<Entities[K]>(path, { id: ref.id, trackContract: ref.kind === 'album' ? 'gateway-v1' : undefined }, signal, (payload, scope) => {
        const data = row(payload);
        if (data.id !== ref.id) return fail('invalid-response', 'Invalid YouTube entity response');
        const tracks = (ref.kind === 'album' || ref.kind === 'artist') && Array.isArray(data.items)
          ? normalizePage('youtube', 'song', {
              ...unpaged(data.items), rowsOmitted: data.tracksRowsOmitted === true, completeness: data.tracksComplete === true ? 'complete' : 'unknown',
            }, scope, undefined, { preserveOccurrences: true })
          : null;
        if (tracks && !tracks.ok) return tracks;
        const meta = ref.kind === 'song' ? { ...data, authorId: null, authorRole: 'uploader' } : data;
        const entity = normalizeEntity('youtube', ref.kind, meta, false, tracks?.data ?? null);
        return entity ? ok(entity, tracks?.warnings) : fail('invalid-response', 'Invalid YouTube entity');
      });
    },

    channel(ref, signal) {
      return get('channel', { id: ref.id }, signal, (payload, scope) => {
        const data = row(payload);
        if (data.id !== ref.id || typeof data.name !== 'string' || !Array.isArray(data.items)) {
          return fail('invalid-response', 'Invalid YouTube channel response');
        }
        const videos = normalizePage('youtube', 'song', unpaged(data.items), scope);
        if (!videos.ok) return videos;
        return ok({
          ref, name: data.name, artwork: typeof data.img === 'string' ? data.img : null, videos: videos.data.items,
        }, videos.warnings);
      });
    },

    gallery(refs, signal) {
      return get('gallery', { id: refs.map(ref => ref.id).join(',') }, signal, payload => {
        const data = row(payload);
        const { userArtists, relatedArtists, relatedPlaylists } = data;
        if (!Array.isArray(userArtists) || !Array.isArray(relatedArtists) || !Array.isArray(relatedPlaylists)) {
          return fail('invalid-response', 'Invalid YouTube gallery response');
        }
        const normalize = <K extends 'artist' | 'playlist'>(kind: K, items: unknown[]) =>
          items.map(item => normalizeEntity('youtube', kind, item)).filter(item => item !== null);
        return ok({
          userArtists: normalize('artist', userArtists),
          relatedArtists: normalize('artist', relatedArtists),
          relatedPlaylists: normalize('playlist', relatedPlaylists),
        });
      });
    },

    artistSongs(ref, page, signal) {
      return getPage('music/artist-songs', 'song', { ...localeQuery(page.locale), id: ref.id }, page, signal);
    },

    chartPlaylists(region, signal) {
      return get('music/charts', { region }, signal, (payload, scope) => {
        const data = row(payload);
        if (data.region !== region || !Array.isArray(data.playlists)) return fail('invalid-response', 'Invalid chart response');
        return normalizePage('youtube', 'playlist', unpaged(data.playlists), scope);
      });
    },

    recommend(ref, signal) {
      return get('up-next', { id: ref.id }, signal, (payload, scope) => {
        if (!Array.isArray(payload)) return fail('invalid-response', 'Invalid YouTube recommendations');
        const songs = payload.filter(song => row(song).id !== ref.id);
        return normalizePage<'song'>('youtube', 'song', unpaged(songs), scope);
      });
    },

    async lyrics() {
      return fail('unsupported', 'YouTube lyrics are unavailable');
    },
  };
}
