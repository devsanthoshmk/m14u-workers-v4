import { YTNodes } from 'youtubei.js/cf-worker';
import type { ProviderBudget } from '../providerBudget.js';
import { getClient, getThumbnail, stringField } from './utils.js';

interface ChartPlaylist {
  id: string;
  name: string;
  img: string;
  type: 'playlist';
}

export async function getCharts(budget: ProviderBudget, region: string) {
  // The parser identifies the chart shelves by the supplied English display names.
  const yt = await getClient(budget, { lang: 'en', location: region === 'ZZ' ? 'US' : region });
  const response = await yt.actions.execute('/browse', {
    browseId: 'FEmusic_charts',
    client: 'YTMUSIC',
    formData: { selectedValues: [region] },
    parse: true,
  });
  const shelves = response.contents_memo?.getType(YTNodes.MusicCarouselShelf)
    .filter(shelf => ['Video charts', 'Languages'].includes(shelf.header?.title.toString() ?? ''));
  if (!shelves?.length) throw new Error('YouTube chart shelves unavailable');

  const playlists = new Map<string, ChartPlaylist>();
  for (const shelf of shelves) {
    for (const row of shelf.contents.filterType(YTNodes.MusicTwoRowItem)) {
      const browseId = stringField(row.endpoint?.payload, 'browseId');
      const name = row.title.toString().trim();
      if (!browseId || !/^VL[\w-]{2,128}$/.test(browseId) || !name) continue;
      const id = browseId.slice(2);
      if (playlists.has(id)) continue;
      playlists.set(id, { id, name, img: getThumbnail(row.thumbnail ?? []), type: 'playlist' });
    }
  }
  if (playlists.size === 0 && shelves.some(shelf => shelf.contents.length > 0)) {
    throw new Error('YouTube chart playlists unavailable');
  }
  return { region, playlists: [...playlists.values()] };
}
