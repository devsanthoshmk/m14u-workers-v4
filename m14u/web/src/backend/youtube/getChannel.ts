import { YTNodes, type Helpers, type IParsedResponse } from 'youtubei.js/cf-worker';
import { InvalidCatalogRequest, TrackNotFound } from '../catalogErrors.js';
import type { ProviderBudget } from '../providerBudget.js';
import { formatDuration, getClient, getThumbnail, isNotFoundError, isTimeoutError } from './utils.js';

interface ChannelVideoItem {
  id: string;
  title: string;
  author: string;
  authorId: string;
  duration: string;
  subtext: string;
  type: 'video';
}

function formatSubtext(views?: string, published?: string): string {
  const cleanPublished = published?.replace('Streamed ', '');
  return (views || '') + (cleanPublished ? ' • ' + cleanPublished : '');
}

function mapVideoNode(node: Helpers.YTNode | null | undefined, channelName: string, channelId: string): ChannelVideoItem | null {
  if (!node) return null;

  if (node.is(YTNodes.RichItem)) {
    return mapVideoNode(node.as(YTNodes.RichItem).content, channelName, channelId);
  }

  if (node.is(YTNodes.Video, YTNodes.VideoCard)) {
    const video = node.as(YTNodes.Video, YTNodes.VideoCard);
    const videoId = video.video_id || video.id;
    if (!videoId) return null;
    const views = video.short_view_count?.toString() || video.view_count?.toString();
    return {
      id: videoId,
      title: video.title?.toString() || '',
      author: channelName || video.author?.name || '',
      authorId: channelId,
      duration: formatDuration(video.duration?.text?.toString()),
      subtext: formatSubtext(views, video.published?.toString()),
      type: 'video',
    };
  }

  if (node.is(YTNodes.GridVideo)) {
    const video = node.as(YTNodes.GridVideo);
    const videoId = video.video_id || video.id;
    if (!videoId) return null;
    const views = video.short_view_count?.toString() || video.views?.toString();
    return {
      id: videoId,
      title: video.title?.toString() || '',
      author: channelName || video.author?.name || '',
      authorId: channelId,
      duration: formatDuration(video.duration?.toString()),
      subtext: formatSubtext(views, video.published?.toString()),
      type: 'video',
    };
  }

  if (node.is(YTNodes.CompactVideo)) {
    const video = node.as(YTNodes.CompactVideo);
    const videoId = video.video_id || video.id;
    if (!videoId) return null;
    const views = video.short_view_count?.toString() || video.view_count?.toString();
    return {
      id: videoId,
      title: video.title?.toString() || '',
      author: channelName || video.author?.name || '',
      authorId: channelId,
      duration: formatDuration(video.duration?.text?.toString()),
      subtext: formatSubtext(views, video.published?.toString()),
      type: 'video',
    };
  }

  return null;
}

function collectVideosFromNodes(nodes: readonly Helpers.YTNode[] | undefined, channelName: string, channelId: string): ChannelVideoItem[] {
  if (!nodes?.length) return [];
  const items: ChannelVideoItem[] = [];
  const seen = new Set<string>();
  for (const node of nodes) {
    const mapped = mapVideoNode(node, channelName, channelId);
    if (!mapped || seen.has(mapped.id)) continue;
    seen.add(mapped.id);
    items.push(mapped);
  }
  return items;
}

function collectVideosFromPage(page: IParsedResponse | undefined, channelName: string, channelId: string): ChannelVideoItem[] {
  if (!page?.contents_memo) return [];
  const candidates: Helpers.YTNode[] = [
    ...page.contents_memo.getType(YTNodes.RichItem),
    ...page.contents_memo.getType(YTNodes.Video, YTNodes.VideoCard, YTNodes.GridVideo, YTNodes.CompactVideo),
  ];
  for (const shelf of page.contents_memo.getType(YTNodes.Shelf)) {
    const content = shelf.as(YTNodes.Shelf).content;
    if (content && 'items' in content && Array.isArray(content.items)) {
      candidates.push(...(content.items as Helpers.YTNode[]));
    }
  }
  for (const shelf of page.contents_memo.getType(YTNodes.RichShelf)) {
    candidates.push(...shelf.as(YTNodes.RichShelf).contents);
  }
  return collectVideosFromNodes(candidates, channelName, channelId);
}

function extractChannelHeader(page: IParsedResponse): { name: string; img: string } {
  const errorAlert = page.alerts?.find(alert => alert.is(YTNodes.Alert) && alert.as(YTNodes.Alert).alert_type === 'ERROR');
  if (errorAlert) throw new TrackNotFound();

  const metadataNode = page.metadata?.item();
  const metadata = metadataNode?.is(YTNodes.ChannelMetadata) ? metadataNode.as(YTNodes.ChannelMetadata) : undefined;
  const header = page.header?.item();
  if (!metadata && !header && !page.contents) throw new TrackNotFound();

  let name = metadata?.title?.toString() || '';
  let img = getThumbnail(metadata?.avatar || []);

  if (header?.is(YTNodes.ChannelMobileHeader)) {
    name ||= header.as(YTNodes.ChannelMobileHeader).title?.toString() || '';
  } else if (header?.is(YTNodes.C4TabbedHeader)) {
    const c4 = header.as(YTNodes.C4TabbedHeader);
    name ||= c4.author?.name || '';
    img ||= getThumbnail(c4.author?.thumbnails || []);
  } else if (header?.is(YTNodes.PageHeader)) {
    const pageHeader = header.as(YTNodes.PageHeader);
    name ||= pageHeader.page_title || pageHeader.content?.title?.text?.toString() || '';
    const image = pageHeader.content?.image;
    if (!img && image?.is(YTNodes.DecoratedAvatarView)) {
      img = getThumbnail(image.as(YTNodes.DecoratedAvatarView).avatar?.image || []);
    }
  } else if (header?.is(YTNodes.InteractiveTabbedHeader)) {
    name ||= header.as(YTNodes.InteractiveTabbedHeader).title?.toString() || '';
  }

  return { name, img };
}

function isVideosTab(tab: YTNodes.Tab): boolean {
  const segment = tab.endpoint?.metadata?.url?.split('/').pop();
  if (segment === 'videos') return true;
  return tab.title?.toLowerCase() === 'videos';
}

function isValidChannelId(id: string): boolean {
  return /^UC[\w-]{2,}$/.test(id);
}

function isInvalidChannelArgumentError(err: unknown): boolean {
  return err instanceof Error && /INVALID_ARGUMENT|request contains an invalid argument|invalid channel id/i.test(err.message);
}

export default async function(budget: ProviderBudget, id: string) {
  if (!isValidChannelId(id)) {
    throw new InvalidCatalogRequest('Invalid channel ID');
  }
  const yt = await getClient(budget);

  if (typeof yt.actions?.execute === 'function') {
    try {
      const initialPage = await yt.actions.execute('/browse', { browseId: id, client: 'MWEB', parse: true });
      const { name, img } = extractChannelHeader(initialPage);
      const tabs = initialPage.contents_memo?.getType(YTNodes.Tab) ?? [];
      const videosTab = tabs.find(tab => isVideosTab(tab.as(YTNodes.Tab)))?.as(YTNodes.Tab);

      let targetPage: IParsedResponse = initialPage;
      if (videosTab && !videosTab.selected && videosTab.endpoint) {
        try {
          targetPage = await videosTab.endpoint.call(yt.actions, { client: 'MWEB', parse: true });
        } catch (err) {
          if (isTimeoutError(err, budget)) throw err;
          budget.markDegraded();
          targetPage = initialPage;
        }
      }

      let items = collectVideosFromPage(targetPage, name, id);
      if (targetPage !== initialPage && items.length === 0) {
        items = collectVideosFromPage(initialPage, name, id);
      }

      return { id, name, img, items, type: 'channel' as const };
    } catch (err) {
      if (err instanceof TrackNotFound || err instanceof InvalidCatalogRequest || isTimeoutError(err, budget)) throw err;
      if (isNotFoundError(err)) throw new TrackNotFound();
      if (isInvalidChannelArgumentError(err)) throw new InvalidCatalogRequest('Invalid channel ID');
      if (typeof yt.getChannel !== 'function') throw err;
      budget.markDegraded();
    }
  }

  let channel;
  try {
    channel = await yt.getChannel(id);
  } catch (err) {
    if (isTimeoutError(err, budget)) throw err;
    if (isNotFoundError(err)) throw new TrackNotFound();
    if (isInvalidChannelArgumentError(err)) throw new InvalidCatalogRequest('Invalid channel ID');
    throw err;
  }

  const name = channel.metadata?.title?.toString() || '';
  const img = getThumbnail(channel.metadata?.avatar || []);

  let videoFeed;
  if (channel.has_videos) {
    try {
      videoFeed = await channel.getVideos();
    } catch (err) {
      if (isTimeoutError(err, budget)) throw err;
      budget.markDegraded();
    }
  }

  const videoNodes = videoFeed?.videos ?? channel.videos;
  let items = collectVideosFromPage(videoFeed?.page, name, id);
  if (!items.length) items = collectVideosFromNodes(videoNodes, name, id);
  if (!items.length) items = collectVideosFromPage(channel.page, name, id);

  return {
    id,
    name,
    img,
    items,
    type: 'channel' as const,
  };
}
