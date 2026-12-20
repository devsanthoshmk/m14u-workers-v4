import type { Entities, Kind, Song, Warning } from './domain';

type CollageSlot =
  | { state: 'track'; ref: Song['ref']; url: string | null }
  | { state: 'empty' | 'pending' | 'unknown' };

export type ArtworkDescriptor =
  | { kind: 'image'; shape: 'round' | 'square'; url: string | null }
  | { kind: 'collage'; shape: 'square'; slots: readonly [CollageSlot, CollageSlot, CollageSlot, CollageSlot] };

export function collectionArtwork(
  songs: readonly Song[],
  remaining: 'empty' | 'pending' | 'unknown',
  positionsKnown = true,
): ArtworkDescriptor {
  function slot(index: number): CollageSlot {
    if (!positionsKnown) return { state: 'unknown' };
    const song = songs[index];
    return song ? { state: 'track', ref: song.ref, url: song.artwork } : { state: remaining };
  }
  return { kind: 'collage', shape: 'square', slots: [slot(0), slot(1), slot(2), slot(3)] };
}

export function entityArtwork(
  entity: Entities[Kind],
  warnings: readonly Warning[] = [],
  tracksRequested = false,
): ArtworkDescriptor {
  switch (entity.kind) {
    case 'artist':
    case 'song':
      return { kind: 'image', shape: entity.kind === 'artist' ? 'round' : 'square', url: entity.artwork };
    case 'album':
    case 'playlist': {
      // YouTube exposes a playlist cover in search and playlist metadata.
      if (entity.kind === 'playlist' && entity.ref.provider === 'youtube' && entity.artwork) {
        return { kind: 'image', shape: 'square', url: entity.artwork };
      }
      const tracks = entity.tracks;
      const remaining = tracks
        ? tracks.nextCursor ? 'pending' : tracks.completeness === 'complete' ? 'empty' : 'unknown'
        : tracksRequested ? 'unknown' : 'pending';
      return collectionArtwork(tracks?.items ?? [], remaining, !warnings.includes('rows-omitted'));
    }
  }
}
