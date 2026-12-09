import { YTNodes, type Helpers } from 'youtubei.js';
import { getClient, getThumbnail, formatDuration } from './utils.js';
import type { YTPlaylistItem, YTItem } from '@/types/music';
import { MAX_PLAYLIST_CONTINUATIONS, type ProviderBudget } from '../providerBudget.js';

export default async function(budget: ProviderBudget, id: string, all?: boolean): Promise<YTPlaylistItem> {
  const yt = await getClient(budget);
  let playlist = await yt.getPlaylist(id);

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
    id: id,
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
