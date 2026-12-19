import {
  ItemSectionContinuation, MusicPlaylistShelfContinuation, MusicShelfContinuation, Parser, ReloadContinuationItemsCommand,
  YTNodes, type Helpers, type Innertube,
} from 'youtubei.js/cf-worker';
import { artistSongMapper } from './getArtist.js';
import { getClient, getThumbnail, listMapper, streamMapper, stringField } from './utils.js';
import { boundedPlaylistMetadata, fingerprint, nextMusicCursor, readMusicCursor, type PlaylistMetadata } from './musicPageCursor.js';
import type { ProviderBudget } from '../providerBudget.js';

type Filter = 'song' | 'artist' | 'album' | 'playlist';
type Operation = 'search' | 'playlist' | 'artist-songs';

export async function parseMusicPageRequest(operation: Operation, params: URLSearchParams) {
  const target = params.get(operation === 'search' ? 'q' : 'id')?.trim();
  const filter = params.get('f');
  const lang = params.get('hl') ?? 'en';
  const location = params.get('gl') ?? 'US';
  if (!target || !/^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(lang) || !/^[A-Z]{2}$/.test(location)) return null;
  if (operation === 'search') {
    if (target.length > 160 || !isFilter(filter)) return null;
  } else if (filter !== null || !/^[\w-]{2,128}$/.test(target)) {
    return null;
  }

  // Playlist cursors issued for the previous WEB client cannot resume on YTMUSIC.
  const source = operation === 'playlist' || filter === 'playlist' ? 'youtube-music-playlist' : 'youtube';
  const key = await fingerprint(JSON.stringify([source, operation, target, filter, lang, location]));
  const rawCursor = params.get('cursor');
  const cursor = rawCursor === null ? null : readMusicCursor(rawCursor, key);
  if (rawCursor !== null && !cursor) return null;
  if (cursor && (operation === 'playlist') !== Boolean(cursor.playlist)) return null;

  return { operation, target, filter, lang, location, key, cursor };
}

function isFilter(value: string | null): value is Filter {
  return value === 'song' || value === 'album' || value === 'artist' || value === 'playlist';
}

interface SourcePage {
  nodes: Helpers.YTNode[];
  token?: string | null;
  playlist?: PlaylistMetadata;
  uncertain?: boolean;
  hasContinuation?: boolean;
}

function continuationFrom(nodes: readonly Helpers.YTNode[], endpoint: 'SEARCH' | 'BROWSE') {
  const sentinel = nodes.find(node => node.is(YTNodes.ContinuationItem))?.as(YTNodes.ContinuationItem);
  if (!sentinel) return {};
  const payload: unknown = sentinel.endpoint.payload;
  const token = stringField(payload, 'request') === `CONTINUATION_REQUEST_TYPE_${endpoint}`
    ? stringField(payload, 'token')
    : undefined;
  return { token, hasContinuation: true };
}

async function firstPage(yt: Innertube, { operation, target, filter, lang }: MusicPageRequest): Promise<SourcePage> {
  if (operation === 'playlist') {
    const playlist = await yt.music.getPlaylist(target);
    const shelf = playlist.page.contents_memo?.getType(YTNodes.MusicPlaylistShelf)[0];
    const header = playlist.header?.is(YTNodes.MusicEditablePlaylistDetailHeader)
      ? playlist.header.as(YTNodes.MusicEditablePlaylistDetailHeader).header : playlist.header;
    if (!header?.is(YTNodes.MusicResponsiveHeader, YTNodes.MusicDetailHeader) || !header.title?.text) {
      throw new Error('Unrecognized YouTube Music playlist header');
    }
    const thumbnail = header.is(YTNodes.MusicResponsiveHeader) ? header.thumbnail?.contents : header.thumbnails;
    const author = header.is(YTNodes.MusicResponsiveHeader) ? header.strapline_text_one?.text : header.author?.name;
    const count = lang.startsWith('en') ? playlistCount(header.second_subtitle.text) : null;
    const sentinel = continuationFrom(playlist.items, 'BROWSE');
    return {
      nodes: playlist.items,
      ...sentinel,
      token: shelf?.continuation ?? sentinel.token,
      hasContinuation: playlist.has_continuation || sentinel.hasContinuation,
      playlist: boundedPlaylistMetadata(header.title.text, getThumbnail(thumbnail ?? []), count, author),
    };
  }
  if (operation === 'artist-songs') {
    const artist = await yt.music.getArtist(target);
    const shelves = artist.sections.filterType(YTNodes.MusicShelf);
    const featured = shelves.find(shelf => shelf.title?.text === 'Top songs') ??
      shelves.find(shelf => shelf.contents.some(item => item.item_type === 'song'));
    if (featured?.endpoint) {
      // The SDK selects the artist's all-songs shelf by its English title.
      // Use the selected public browse ID directly so localized titles also work.
      const payload: unknown = featured.endpoint.payload;
      const browseId = stringField(payload, 'browseId');
      const browseParams = stringField(payload, 'params');
      if (browseId && /^[\w-]{2,128}$/.test(browseId)) {
        const response = await yt.actions.execute('/browse', { browseId, params: browseParams, client: 'YTMUSIC', parse: true });
        const shelf = response.contents_memo?.getType(YTNodes.MusicPlaylistShelf)[0];
        if (shelf) {
          const sentinel = continuationFrom(shelf.contents, 'BROWSE');
          return { nodes: shelf.contents, ...sentinel, token: shelf.continuation ?? sentinel.token };
        }
      }
    }
    return { nodes: featured?.contents ?? [], uncertain: true };
  }
  const results = await yt.music.search(target, { type: filter ?? undefined });
  const shelf = results.contents?.find(node => node.is(YTNodes.MusicShelf))?.as(YTNodes.MusicShelf);
  const nodes = shelf?.contents ?? [];
  const sentinel = continuationFrom(nodes, 'SEARCH');
  return { nodes, ...sentinel, token: shelf?.continuation ?? sentinel.token,
    hasContinuation: results.has_continuation || sentinel.hasContinuation };
}

function playlistCount(subtitle: string | undefined): number | null {
  for (const part of subtitle?.split('•') ?? []) {
    const raw = /^(\d+|\d{1,3}(?:,\d{3})+) (?:tracks?|songs?)$/i.exec(part.trim())?.[1];
    if (raw) {
      const count = Number(raw.replaceAll(',', ''));
      if (Number.isSafeInteger(count)) return count;
    }
  }
  return null;
}

function musicPlaylistRow(node: Helpers.YTNode) {
  if (!node.is(YTNodes.MusicResponsiveListItem) || node.item_type !== 'playlist' || !node.id) return null;
  const id = node.id.replace(/^VL/, '');
  if (!/^[\w-]{2,128}$/.test(id) || id.startsWith('RD') || !node.title) return null;
  return { id, name: node.title, img: getThumbnail(node.thumbnails), type: 'playlist' };
}

function musicTrackRow(node: Helpers.YTNode) {
  if (!node.is(YTNodes.MusicResponsiveListItem) || !node.id || !node.title) return null;
  if (node.item_type !== 'song' && node.item_type !== 'video' && node.item_type !== 'non_music_track') return null;
  const track = streamMapper(node);
  const author = node.artists?.[0] ?? node.authors?.[0];
  return track && author ? { ...track, author: author.name, authorId: author.channel_id ?? '' } : track;
}

// Keep linked credits for local artist filters without changing legacy mappers.
function linkedCredits(node: Helpers.YTNode) {
  if (!node.is(YTNodes.MusicResponsiveListItem)) return [];
  return (node.artists ?? []).filter(artist => artist.name).map(artist => ({
    id: artist.channel_id ?? '', name: artist.name, role: null,
  }));
}

type MusicPageRequest = NonNullable<Awaited<ReturnType<typeof parseMusicPageRequest>>>;

async function continuePage(yt: Innertube, { operation }: MusicPageRequest, token: string): Promise<SourcePage> {
  const endpoint = operation === 'search' ? '/search' : '/browse';
  const response = await yt.actions.execute(endpoint, { continuation: token, client: 'YTMUSIC' });
  if (!response.success) throw new Error('YouTube continuation request failed');
  const page = Parser.parseResponse(response.data);
  const content = page.continuation_contents;
  if (content?.is(MusicShelfContinuation, MusicPlaylistShelfContinuation, ItemSectionContinuation)) {
    const shelf = content.as(MusicShelfContinuation, MusicPlaylistShelfContinuation, ItemSectionContinuation);
    const nodes = shelf.contents ?? [];
    const sentinel = continuationFrom(nodes, endpoint === '/search' ? 'SEARCH' : 'BROWSE');
    return { nodes, ...sentinel, token: shelf.continuation ?? sentinel.token };
  }

  const actions = [
    ...(page.on_response_received_actions ?? []),
    ...(page.on_response_received_commands ?? []),
    ...(page.on_response_received_endpoints ?? []),
  ];
  const append = actions.find(node => node.is(YTNodes.AppendContinuationItemsAction, ReloadContinuationItemsCommand));
  const items = append?.as(YTNodes.AppendContinuationItemsAction, ReloadContinuationItemsCommand).contents;
  if (!items) throw new Error('Unrecognized YouTube continuation response');
  return { nodes: items, ...continuationFrom(items, endpoint === '/search' ? 'SEARCH' : 'BROWSE') };
}

export async function getMusicPage(budget: ProviderBudget, request: MusicPageRequest) {
  const { cursor, key, operation, target, filter } = request;
  const yt = await getClient(budget, { lang: request.lang, location: request.location, visitor_data: cursor?.visitor });
  const page = cursor ? await continuePage(yt, request, cursor.token) : await firstPage(yt, request);

  const items = page.nodes.flatMap(node => {
    if ((operation === 'artist-songs' || filter === 'song') && node.is(YTNodes.MusicResponsiveListItem)) {
      const type = node.as(YTNodes.MusicResponsiveListItem).item_type;
      if (type !== 'song' && type !== 'video') return [];
    }
    const item = operation === 'playlist' ? musicTrackRow(node)
      : operation === 'artist-songs' ? artistSongMapper(node, target, '')
      : filter === 'playlist' ? musicPlaylistRow(node)
      : filter === 'song' ? streamMapper(node) : listMapper(node);
    if (!item?.id || (operation === 'search' && item.type !== filter)) return [];
    if (operation === 'playlist' || operation === 'artist-songs' || filter === 'song') {
      const artists = linkedCredits(node);
      if (artists.length) return [{ ...item, artists, author: artists[0].name, authorId: artists[0].id }];
    }
    return [item];
  });

  const rowsOmitted = operation === 'playlist' &&
    items.length !== page.nodes.filter(node => !node.is(YTNodes.ContinuationItem)).length;
  const playlist = page.playlist ?? cursor?.playlist;
  const count = playlist?.count;
  const total = count == null ? null : { value: count, accuracy: 'estimated', scope: 'provider' };
  const nextCursor = page.token
    ? await nextMusicCursor(key, page.token, cursor?.visitor ?? yt.session.context.client.visitorData, cursor, playlist)
    : null;
  let completeness: 'complete' | 'partial' | 'unknown' = 'complete';
  if (nextCursor) completeness = 'partial';
  else if (page.token || page.uncertain || page.hasContinuation) completeness = 'unknown';

  return {
    items, nextCursor, pageCount: items.length, total, completeness,
    ...(rowsOmitted && { rowsOmitted }),
    ...(playlist ? { playlist: { id: target, name: playlist.name, img: playlist.img, ...(playlist.author && { author: playlist.author }), type: 'playlist' } } : {}),
  };
}
