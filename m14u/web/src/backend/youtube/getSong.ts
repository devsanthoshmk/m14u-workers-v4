import type { ProviderBudget } from '../providerBudget.js';

/** Public provider metadata only; no player challenge, audio formats or editorial enrichment. */
export async function getSong(budget: ProviderBudget, id: string) {
  const sourceUrl = `https://www.youtube.com/watch?v=${id}`;
  const url = new URL('https://www.youtube.com/oembed');
  url.searchParams.set('url', sourceUrl);
  url.searchParams.set('format', 'json');
  const response = await budget.fetch(url);
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('YouTube metadata unavailable');
  const value: unknown = await response.json();
  if (!value || typeof value !== 'object') throw new Error('Invalid YouTube metadata');
  const data = value as Record<string, unknown>;
  if (typeof data.title !== 'string' || !data.title.trim() || data.type !== 'video') {
    throw new Error('Invalid YouTube metadata');
  }
  return {
    id,
    title: data.title,
    author: typeof data.author_name === 'string' ? data.author_name : '',
    authorId: '', // oEmbed does not establish a music artist identity.
    authorRole: 'uploader',
    durationSec: null,
    img: typeof data.thumbnail_url === 'string' && data.thumbnail_url.startsWith('https://') ? data.thumbnail_url : '',
    sourceUrl,
    type: 'song' as const,
  };
}
