import { ReloadContinuationItemsCommand, YTNodes, type Helpers, type IParsedResponse } from 'youtubei.js/cf-worker';
import type { YTItem, YTPlaylistItem } from '@/types/music';
import { TrackNotFound } from '../catalogErrors.js';
import { MAX_PLAYLIST_CONTINUATIONS, type ProviderBudget } from '../providerBudget.js';
import { formatDuration, getClient, getThumbnail, isNotFoundError, isTimeoutError, streamMapper, stringField } from './utils.js';

function mapMusicPlaylistItem(node: Helpers.YTNode): YTItem | null {
  if (!node.is(YTNodes.MusicResponsiveListItem)) return null;
  const item = node.as(YTNodes.MusicResponsiveListItem);
  if (!item.id || !item.title) return null;
  if (item.item_type !== 'song' && item.item_type !== 'video' && item.item_type !== 'non_music_track') return null;

  const track = streamMapper(item);
  if (!track) return null;
  const credit = item.artists?.[0] ?? item.authors?.[0];
  return credit?.name ? { ...track, author: credit.name, authorId: credit.channel_id ?? '' } : track;
}

function mapBrowsePlaylistItem(node: Helpers.YTNode): YTItem | null {
  const playlistVideo = playlistVideoMapper(node);
  if (playlistVideo) return playlistVideo;

  const musicItem = mapMusicPlaylistItem(node);
  if (musicItem) return musicItem;

  if (node.is(YTNodes.Video, YTNodes.VideoCard, YTNodes.CompactVideo)) {
    const video = node.as(YTNodes.Video, YTNodes.VideoCard, YTNodes.CompactVideo);
    const id = video.video_id || video.id;
    if (!id) return null;
    const views = video.short_view_count?.toString() || video.view_count?.toString();
    const published = video.published?.toString()?.replace('Streamed ', '');
    return {
      id,
      title: video.title?.toString() || '',
      author: video.author?.name || 'Unknown',
      authorId: video.author?.id || '',
      duration: formatDuration(video.duration?.text?.toString()),
      subtext: (views || '') + (published ? ' • ' + published : ''),
      type: 'video',
    };
  }

  if (node.is(YTNodes.GridVideo)) {
    const video = node.as(YTNodes.GridVideo);
    const id = video.video_id || video.id;
    if (!id) return null;
    return {
      id,
      title: video.title?.toString() || '',
      author: video.author?.name || 'Unknown',
      authorId: video.author?.id || '',
      duration: formatDuration(video.duration?.toString()),
      subtext: video.short_view_count?.toString() || video.views?.toString() || '',
      type: 'video',
    };
  }

  return null;
}

function extractMusicHeader(rawHeader: Helpers.YTNode | undefined) {
  const header = rawHeader?.is(YTNodes.MusicEditablePlaylistDetailHeader)
    ? rawHeader.as(YTNodes.MusicEditablePlaylistDetailHeader).header
    : rawHeader;

  if (header?.is(YTNodes.MusicResponsiveHeader)) {
    const h = header.as(YTNodes.MusicResponsiveHeader);
    return {
      name: h.title?.text || '',
      author: h.strapline_text_one?.text || '',
      img: getThumbnail(h.thumbnail?.contents || []),
    };
  }

  if (header?.is(YTNodes.MusicDetailHeader)) {
    const h = header.as(YTNodes.MusicDetailHeader);
    return {
      name: h.title?.text || '',
      author: h.author?.name || '',
      img: getThumbnail(h.thumbnails || []),
    };
  }

  return null;
}

function extractBrowsePlaylistMetadata(page: IParsedResponse) {
  const errorAlert = page.alerts?.find(alert => alert.is(YTNodes.Alert) && alert.as(YTNodes.Alert).alert_type === 'ERROR');
  if (errorAlert) throw new TrackNotFound();

  const memo = page.contents_memo;
  const musicHeader = extractMusicHeader(memo?.getType(YTNodes.MusicResponsiveHeader, YTNodes.MusicEditablePlaylistDetailHeader, YTNodes.MusicDetailHeader)[0]);
  const playlistHeader = memo?.getType(YTNodes.PlaylistHeader)[0]?.as(YTNodes.PlaylistHeader)
    ?? page.header?.item()?.as(YTNodes.PlaylistHeader);
  const metadata = page.metadata?.item()?.is(YTNodes.PlaylistMetadata)
    ? page.metadata.item().as(YTNodes.PlaylistMetadata)
    : undefined;
  const primary = page.sidebar_memo?.getType(YTNodes.PlaylistSidebarPrimaryInfo)[0]?.as(YTNodes.PlaylistSidebarPrimaryInfo);
  const secondary = page.sidebar_memo?.getType(YTNodes.PlaylistSidebarSecondaryInfo)[0]?.as(YTNodes.PlaylistSidebarSecondaryInfo);

  const thumbNode = primary?.thumbnail_renderer?.is(YTNodes.PlaylistVideoThumbnail, YTNodes.PlaylistCustomThumbnail)
    ? primary.thumbnail_renderer.as(YTNodes.PlaylistVideoThumbnail, YTNodes.PlaylistCustomThumbnail).thumbnail
    : undefined;

  if (!musicHeader && !playlistHeader && !metadata && !primary && !page.contents) {
    throw new TrackNotFound();
  }

  const name = musicHeader?.name || metadata?.title || playlistHeader?.title?.toString() || 'Unknown Playlist';
  const owner = secondary?.owner?.is(YTNodes.VideoOwner) ? secondary.owner.as(YTNodes.VideoOwner).author : undefined;
  const author = musicHeader?.author || owner?.name || playlistHeader?.author?.name || 'Unknown';
  const img = musicHeader?.img || getThumbnail(thumbNode || []);
  return { name, author, img };
}

function browseContinuationToken(nodes: readonly Helpers.YTNode[] | undefined): string | null {
  const sentinel = nodes?.find(node => node.is(YTNodes.ContinuationItem))?.as(YTNodes.ContinuationItem);
  if (!sentinel) return null;
  const payload: unknown = sentinel.endpoint?.payload;
  return stringField(payload, 'token') ?? null;
}

function collectBrowseNodes(page: IParsedResponse): Helpers.YTNode[] {
  const nodes: Helpers.YTNode[] = [];
  if (page.contents_memo) {
    nodes.push(
      ...page.contents_memo.getType(YTNodes.PlaylistVideo),
      ...page.contents_memo.getType(YTNodes.MusicResponsiveListItem),
      ...page.contents_memo.getType(YTNodes.Video, YTNodes.VideoCard, YTNodes.CompactVideo, YTNodes.GridVideo),
      ...page.contents_memo.getType(YTNodes.ContinuationItem),
    );
  }
  if (page.continuation_contents_memo) {
    nodes.push(
      ...page.continuation_contents_memo.getType(YTNodes.PlaylistVideo),
      ...page.continuation_contents_memo.getType(YTNodes.MusicResponsiveListItem),
      ...page.continuation_contents_memo.getType(YTNodes.Video, YTNodes.VideoCard, YTNodes.CompactVideo, YTNodes.GridVideo),
      ...page.continuation_contents_memo.getType(YTNodes.ContinuationItem),
    );
  }
  for (const action of page.on_response_received_actions ?? []) {
    if (action.is(YTNodes.AppendContinuationItemsAction, ReloadContinuationItemsCommand)) {
      nodes.push(...(action.as(YTNodes.AppendContinuationItemsAction, ReloadContinuationItemsCommand).contents ?? []));
    }
  }
  return nodes;
}

export default async function(budget: ProviderBudget, id: string, all?: boolean): Promise<YTPlaylistItem> {
  const yt = await getClient(budget);
  let lastError: unknown;

  if (typeof yt.music?.getPlaylist === 'function') {
    try {
      let playlist = await yt.music.getPlaylist(id);
      const header = extractMusicHeader(playlist.header);
      const items = (playlist.items ?? []).map(mapMusicPlaylistItem).filter((item): item is YTItem => item !== null);
      if (!header && !items.length) throw new TrackNotFound();

      if (all) {
        for (let page = 0; page < MAX_PLAYLIST_CONTINUATIONS && playlist.has_continuation; page++) {
          budget.checkDeadline();
          playlist = await playlist.getContinuation();
          items.push(...(playlist.items ?? []).map(mapMusicPlaylistItem).filter((item): item is YTItem => item !== null));
        }
      }

      return {
        id,
        name: header?.name || 'Unknown Playlist',
        author: header?.author || 'Unknown',
        img: header?.img || '',
        type: 'playlist',
        items,
        hasContinuation: Boolean(playlist.has_continuation),
      };
    } catch (err) {
      if (isTimeoutError(err, budget)) throw err;
      if (err instanceof TrackNotFound || isNotFoundError(err)) {
        lastError = new TrackNotFound();
      } else {
        lastError = err;
      }
      if (typeof yt.actions?.execute !== 'function' && typeof yt.getPlaylist !== 'function') {
        throw lastError;
      }
      budget.markDegraded();
    }
  }

  if (typeof yt.actions?.execute === 'function') {
    try {
      const browseId = id.startsWith('VL') ? id : `VL${id}`;
      let page = await yt.actions.execute('/browse', { browseId, client: 'MWEB', parse: true });
      const { name, author, img } = extractBrowsePlaylistMetadata(page);
      let nodes = collectBrowseNodes(page);
      const items = nodes.map(mapBrowsePlaylistItem).filter((item): item is YTItem => item !== null);
      let token = browseContinuationToken(nodes);

      if (all) {
        for (let step = 0; step < MAX_PLAYLIST_CONTINUATIONS && token; step++) {
          budget.checkDeadline();
          page = await yt.actions.execute('/browse', { continuation: token, client: 'MWEB', parse: true });
          nodes = collectBrowseNodes(page);
          items.push(...nodes.map(mapBrowsePlaylistItem).filter((item): item is YTItem => item !== null));
          token = browseContinuationToken(nodes);
        }
      }

      return {
        id,
        name,
        author,
        img,
        type: 'playlist',
        items,
        hasContinuation: Boolean(token),
      };
    } catch (err) {
      if (isTimeoutError(err, budget)) throw err;
      if (err instanceof TrackNotFound || isNotFoundError(err)) throw new TrackNotFound();
      if (lastError instanceof TrackNotFound) throw lastError;
      if (typeof yt.getPlaylist !== 'function') throw err;
      budget.markDegraded();
    }
  }

  let playlist;
  try {
    playlist = await yt.getPlaylist(id);
  } catch (err) {
    if (isTimeoutError(err, budget)) throw err;
    if (isNotFoundError(err) || lastError instanceof TrackNotFound) throw new TrackNotFound();
    throw err;
  }

  const { info } = playlist;
  const name = info.title || 'Unknown Playlist';
  const author = info.author.name || 'Unknown';
  const img = getThumbnail(info.thumbnails || []);

  const allItems = playlist.items.map(playlistVideoMapper).filter(item => item !== null);

  if (all) {
    // Return the accumulated prefix and let hasContinuation signal truncation.
    for (let page = 0; page < MAX_PLAYLIST_CONTINUATIONS && playlist.has_continuation; page++) {
      budget.checkDeadline();
      playlist = await playlist.getContinuation();
      allItems.push(...playlist.items.map(playlistVideoMapper).filter(item => item !== null));
    }
  }

  return {
    id,
    name,
    author,
    img,
    type: 'playlist' as const,
    items: allItems,
    hasContinuation: playlist.has_continuation
  };
}

export function playlistVideoMapper(item: Helpers.YTNode): YTItem | null {
  if (!item.is(YTNodes.PlaylistVideo)) return null;

  const video = item.as(YTNodes.PlaylistVideo);
  return {
    id: video.id,
    title: video.title.toString(),
    author: video.author.name,
    authorId: video.author.id,
    duration: formatDuration(video.duration.text),
    subtext: video.video_info?.toString() || '',
    type: 'video',
  };
}
