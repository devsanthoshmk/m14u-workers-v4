import { validId, type ArtistCredit, type Entities, type Kind, type Page, type Provider, type Ref, type Song } from './domain';

export const row = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
export const text = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim() : null;
export const count = (value: unknown) =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;

const html: Readonly<Record<string, string>> = {
  '&amp;': '&', '&quot;': '"', '&#039;': "'", '&#39;': "'", '&lt;': '<', '&gt;': '>',
};

function display(value: unknown, decode: boolean) {
  const source = text(value);
  return decode ? source?.replace(/&(?:amp|quot|#0?39|lt|gt);/g, entity => html[entity]) ?? null : source;
}

function https(value: unknown) {
  const url = text(value);
  return url?.startsWith('https://') ? url : null;
}

function cover(value: unknown) {
  if (!Array.isArray(value)) return https(value);
  return value.map(item => https(row(item).url ?? row(item).link)).filter(Boolean).at(-1) ?? null;
}

function ref<K extends Kind>(provider: Provider, kind: K, id: unknown): Ref<K> | null {
  return validId(provider, kind, id) ? { provider, kind, id } : null;
}

const NON_MUSICAL_ROLES = new Set(['starring', 'actor', 'actress']);

function artistCredits(item: ReturnType<typeof row>, provider: Provider, decode: boolean): ArtistCredit[] {
  const groups = row(item.artists);
  const primary = Array.isArray(groups.primary) && groups.primary.length ? groups.primary : null;
  const all = Array.isArray(groups.all) && groups.all.length ? groups.all : null;
  const artists = Array.isArray(item.artists) ? item.artists
    : primary ?? (all ? all.filter(value => !NON_MUSICAL_ROLES.has((text(row(value).role) ?? '').toLowerCase())) : []);
  const seenIds = new Set<string>();
  const seenNames = new Set<string>();
  const credits: ArtistCredit[] = [];
  for (const value of artists) {
    const artist = row(value);
    const name = display(artist.name, decode);
    if (!name) continue;
    const artistRef = ref(provider, 'artist', artist.id);
    const idKey = artistRef?.id;
    const nameKey = name.toLowerCase();
    if ((idKey && seenIds.has(idKey)) || seenNames.has(nameKey)) continue;
    if (idKey) seenIds.add(idKey);
    seenNames.add(nameKey);
    credits.push({ name, ref: artistRef, role: text(artist.role) });
  }
  const author = display(item.author ?? item.primaryArtists ?? item.singers, decode);
  return credits.length || !author
    ? credits
    : [{ name: author, ref: ref(provider, 'artist', item.authorId), role: text(item.authorRole) }];
}

function seconds(duration: unknown) {
  if (typeof duration === 'number') return Number.isFinite(duration) && duration > 0 ? duration : null;
  if (typeof duration !== 'string') return null;
  if (/^\d+$/.test(duration)) return seconds(Number(duration));
  if (!/^(?:\d+:)?\d+:\d{2}$/.test(duration)) return null;
  return seconds(duration.split(':').reduce((result, part) => result * 60 + Number(part), 0));
}

export function normalizeEntity<K extends Kind>(
  provider: Provider,
  kind: K,
  value: unknown,
  decode = false,
  tracks: Page<Song> | null = null,
): Entities[K] | null {
  const item = row(value);
  const name = display(item.name ?? item.title, decode);
  const identity = ref(provider, kind, item.id);
  if (!identity || !name) return null;
  const base = { name, artwork: cover(item.image ?? item.img ?? item.thumbnails), sourceUrl: https(item.sourceUrl ?? item.url ?? item.shareUrl) };
  const description = display(item.description, decode);
  const language = text(item.language)?.toLowerCase();
  const entityBase = <T extends Kind>(entityKind: T) => ({
    ...base, kind: entityKind, ref: { provider, kind: entityKind, id: identity.id },
  });
  let entity: Entities[Kind];
  switch (kind) {
    case 'song': {
      const rawAlbum = row(item.album);
      const albumName = display(rawAlbum.name, decode);
      const albumRef = ref(provider, 'album', rawAlbum.id ?? rawAlbum.albumId ?? item.albumId);
      entity = {
        ...entityBase('song'),
        artists: artistCredits(item, provider, decode),
        album: albumName || albumRef ? { name: albumName, ref: albumRef } : null,
        durationSeconds: seconds(item.durationSec ?? item.duration),
        language: language ?? null,
        releaseDate: text(item.releaseDate),
        label: display(item.label, decode),
        ...(provider === 'open-audio' && {
          ...(Array.isArray(item.tags) && { tags: item.tags.flatMap(tag => text(tag) ?? []).slice(0, 8) }),
          licenseLabel: text(item.licenseLabel) ?? undefined,
          licenseUrl: https(item.licenseUrl) ?? undefined,
        }),
      };
      break;
    }
    case 'album': {
      const year = text(item.year);
      entity = { ...entityBase('album'), description, tracks, ...(language && { language }), artists: artistCredits(item, provider, decode), ...(year && { year }) };
      break;
    }
    case 'playlist': {
      const author = display(item.author, decode);
      entity = { ...entityBase('playlist'), description, tracks, ...(language && { language }), ...(author && { author }) };
      break;
    }
    case 'artist': {
      const rawAlbums = Array.isArray(item.albums) && item.albums.length ? item.albums
        : Array.isArray(item.topAlbums) ? item.topAlbums
          : Array.isArray(item.albums) ? item.albums : null;
      entity = {
        ...entityBase('artist'), description, ...(tracks && { tracks }),
        ...(rawAlbums && {
          albums: rawAlbums.map(album => normalizeEntity(provider, 'album', album, decode)).filter(album => album !== null),
        }),
      };
      break;
    }
  }
  // The same kind supplies the discriminant, reference and switch branch.
  return entity as Entities[K];
}
