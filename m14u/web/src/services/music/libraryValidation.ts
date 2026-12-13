import { isKind, isProvider, refKey, validId, type Kind } from './domain';
import type { LibrarySnapshot, RecordingLink } from './library';

const record = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const denseArray = (value: unknown): value is unknown[] => {
  if (!Array.isArray(value)) return false;
  for (let index = 0; index < value.length; index++) if (!Object.hasOwn(value, index)) return false;
  return true;
};
const nullableText = (value: unknown) => value === null || typeof value === 'string';
const nonempty = (value: unknown) => typeof value === 'string' && value.trim().length > 0;
const integer = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function reference(value: unknown, kind?: Kind) {
  return record(value) && isProvider(value.provider) && isKind(value.kind) &&
    (!kind || value.kind === kind) && validId(value.provider, value.kind, value.id);
}
function song(value: unknown) {
  if (!record(value)) return false;
  return value.kind === 'song' && reference(value.ref, 'song') && nonempty(value.name) &&
    nullableText(value.artwork) && nullableText(value.sourceUrl) &&
    denseArray(value.artists) && value.artists.every(artist => record(artist) && nonempty(artist.name) &&
      (artist.ref === null || reference(artist.ref, 'artist')) && nullableText(artist.role)) &&
    (value.album === null || (record(value.album) && nullableText(value.album.name) &&
      (value.album.ref === null || reference(value.album.ref, 'album')))) &&
    (value.durationSeconds === null || (typeof value.durationSeconds === 'number' && Number.isFinite(value.durationSeconds) && value.durationSeconds > 0)) &&
    nullableText(value.language) && nullableText(value.releaseDate) && nullableText(value.label) &&
    (value.licenseLabel === undefined || typeof value.licenseLabel === 'string') &&
    (value.licenseUrl === undefined || (typeof value.licenseUrl === 'string' && value.licenseUrl.startsWith('https://')));
}

function validRecordingLinks(value: unknown): boolean {
  if (!denseArray(value) || value.length > 2_000) return false;
  const keys = new Set<string>();
  return value.every(entry => {
    if (!record(entry) || !reference(entry.original, 'song') || !song(entry.alternate) || !integer(entry.verifiedAtMs)) return false;
    const { original, alternate } = entry as unknown as RecordingLink;
    if (original.provider === alternate.ref.provider) return false;
    const key = `${refKey(original)}:${alternate.ref.provider}`;
    if (keys.has(key)) return false;
    keys.add(key);
    return true;
  });
}

/** Fail closed without overwriting damaged data. Missing saved is a supported older schema. */
export function validateLibrarySnapshot(value: unknown): LibrarySnapshot {
  if (!record(value) || !denseArray(value.liked) || !value.liked.every(ref => reference(ref, 'song')) ||
    (value.saved !== undefined && (!denseArray(value.saved) || !value.saved.every(ref =>
      reference(ref) && record(ref) && ref.kind !== 'song'))) ||
    (value.recordingLinks !== undefined && !validRecordingLinks(value.recordingLinks)) ||
    !denseArray(value.history) || !value.history.every(entry => record(entry) && reference(entry.ref, 'song') && integer(entry.playedAtMs)) ||
    !denseArray(value.collections) || !value.collections.every(collection => {
      if (!record(collection) || !nonempty(collection.id) || !nonempty(collection.name) || !denseArray(collection.entries)) return false;
      const seen = new Set<unknown>();
      return collection.entries.every(entry => {
        if (!record(entry) || !nonempty(entry.occurrenceId) || seen.has(entry.occurrenceId) || !song(entry.song)) return false;
        seen.add(entry.occurrenceId);
        return true;
      });
    }) || new Set(value.collections.map(collection => (collection as Record<string, unknown>).id)).size !== value.collections.length) {
    throw new Error('Corrupt music library snapshot');
  }
  return { ...value, saved: value.saved ?? [] } as unknown as LibrarySnapshot;
}
