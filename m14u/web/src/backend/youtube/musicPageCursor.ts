const MAX_CURSOR_LENGTH = 8192;
const MAX_PAGE = 100;
const CURSOR_AGE_MS = 30 * 60 * 1000;
const TOKEN_PATTERN = /^[A-Za-z0-9_+=/%-]+$/;
const encoder = new TextEncoder();

export function isContinuation(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 4096 && TOKEN_PATTERN.test(value);
}

export function isVisitorData(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 512 && TOKEN_PATTERN.test(value);
}

export async function fingerprint(value: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(hash))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export interface PlaylistMetadata {
  name: string;
  img: string;
  count: number | null;
  author?: string;
}

export function boundedPlaylistMetadata(name: string, img: string, count: number | null, author?: string): PlaylistMetadata {
  return {
    name: name.trim().slice(0, 250) || 'Unknown Playlist',
    img: validArtwork(img) ? img : '',
    count,
    ...(author?.trim() && { author: author.trim().slice(0, 250) }),
  };
}

function validArtwork(value: unknown): value is string {
  return typeof value === 'string' && (value === '' ||
    (value.length <= 500 && /^https:\/\/[!-~]+$/.test(value)));
}

function validPlaylistMetadata(value: unknown): value is PlaylistMetadata {
  if (typeof value !== 'object' || value === null) return false;
  const { name, img, count, author } = value as Record<string, unknown>;
  return typeof name === 'string' && name.trim().length > 0 && name.length <= 250 &&
    validArtwork(img) && (author === undefined || (typeof author === 'string' && author.length <= 250)) && (count === null || (typeof count === 'number' && Number.isSafeInteger(count) && count >= 0));
}

interface Cursor {
  v: 1;
  key: string;
  token: string;
  visitor: string;
  expires: number;
  page: number;
  recent: string[];
  playlist?: PlaylistMetadata;
}

function validCursor(value: unknown, key: string): value is Cursor {
  if (typeof value !== 'object' || value === null) return false;
  const { v, key: actualKey, token, visitor, expires, page, recent, playlist } = value as Record<string, unknown>;
  const now = Date.now();
  return v === 1 && actualKey === key && isContinuation(token) && isVisitorData(visitor) &&
    typeof expires === 'number' && Number.isSafeInteger(expires) && expires > now && expires <= now + CURSOR_AGE_MS &&
    typeof page === 'number' && Number.isSafeInteger(page) && page > 0 && page < MAX_PAGE &&
    (playlist === undefined || validPlaylistMetadata(playlist)) &&
    Array.isArray(recent) && recent.length <= 8 &&
    recent.every((item: unknown) => typeof item === 'string' && /^[A-Za-z0-9_-]{43}$/.test(item));
}

export function readMusicCursor(raw: string, key: string): Cursor | null {
  if (raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw)) return null;
  try {
    const bytes = Uint8Array.from(atob(raw.replace(/-/g, '+').replace(/_/g, '/')), char => char.charCodeAt(0));
    const cursor: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    return validCursor(cursor, key) ? cursor : null;
  } catch {
    return null;
  }
}

export async function nextMusicCursor(
  key: string,
  token: string,
  visitor: string | undefined,
  previous: Cursor | null,
  playlist?: PlaylistMetadata,
): Promise<string | null> {
  const page = (previous?.page ?? 0) + 1;
  if (!isContinuation(token) || !isVisitorData(visitor) || page >= MAX_PAGE) return null;
  const hash = await fingerprint(token);
  if (token === previous?.token || previous?.recent.includes(hash)) return null;
  const cursor: Cursor = {
    v: 1, key, token, visitor, page,
    expires: previous?.expires ?? Date.now() + CURSOR_AGE_MS,
    recent: [...(previous?.recent ?? []), hash].slice(-8),
    ...(playlist ? { playlist } : {}),
  };
  const encoded = btoa(String.fromCharCode(...encoder.encode(JSON.stringify(cursor))))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  return encoded.length <= MAX_CURSOR_LENGTH ? encoded : null;
}
