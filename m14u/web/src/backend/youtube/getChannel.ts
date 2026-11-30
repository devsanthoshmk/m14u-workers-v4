import { YTNodes } from 'youtubei.js';
import { getClient, getThumbnail, formatDuration } from './utils.js';

import type { ProviderBudget } from '../providerBudget.js';

export default async function(budget: ProviderBudget, id: string) {
  const yt = await getClient(budget);
  const channel = await yt.getChannel(id);
  const metadata = channel.metadata;
  const videoTab = await channel.getVideos();

  const name = metadata.title?.toString() || '';
  const img = getThumbnail(metadata.avatar || []);

  const items = videoTab.videos.map((item) => {
    if (item.is(YTNodes.Video)) {
      const video = item.as(YTNodes.Video);
      const views = video.short_view_count?.toString() || video.view_count?.toString();
      const published = video.published?.toString()?.replace('Streamed ', '');
      const subtext = (views || '') + (published ? ' • ' + published : '');
      return {
        id: video.id,
        title: video.title?.toString() || '',
        author: name,
        authorId: id,
        duration: formatDuration(video.duration?.text?.toString()),
        subtext,
        type: 'video' as const
      };
    }
    return null;
  }).filter((item): item is NonNullable<typeof item> => item !== null);

  return {
    id: id,
    name,
    img,
    items,
    type: 'channel' as const
  };
}
