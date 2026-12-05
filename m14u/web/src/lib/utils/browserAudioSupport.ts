import type { AudioStream } from '@/types/music';
import { isNative } from '@/lib/utils/platform';

export const BROWSER_UNSUPPORTED_PLAYBACK_ERROR =
    'This browser is not supported for audio playback — install the M14U app or use Chrome, Firefox, or Brave.';

export class BrowserUnsupportedPlaybackError extends Error {
    constructor(message: string = BROWSER_UNSUPPORTED_PLAYBACK_ERROR) {
        super(message);
        this.name = 'BrowserUnsupportedPlaybackError';
    }
}

export function isBrowserUnsupportedPlaybackError(error: unknown): boolean {
    if (error instanceof BrowserUnsupportedPlaybackError) return true;
    return typeof error === 'string' && error === BROWSER_UNSUPPORTED_PLAYBACK_ERROR;
}

export type AudioCanPlayFn = (mimeType: string) => CanPlayTypeResult | '';

export interface BrowserAudioCompatibility {
    /** True when browser probes are unavailable (SSR, native, or minimal test stubs). */
    canProbe: boolean;
    aacMp4: boolean;
    mp3: boolean;
    /** True when the browser supports M14U's primary web playback format (AAC-LC in MP4). */
    supported: boolean;
}

const AAC_MP4_PROBES = [
    'audio/mp4; codecs="mp4a.40.2"',
    'audio/mp4; codecs="mp4a.40"',
] as const;

function resolveCanPlayFn(canPlay?: AudioCanPlayFn): AudioCanPlayFn | null {
    if (typeof canPlay === 'function') return canPlay;
    if (typeof Audio === 'function') {
        const probe = new Audio();
        if (typeof probe?.canPlayType === 'function') {
            return (mimeType: string) => probe.canPlayType(mimeType);
        }
    }
    if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
        const probe = document.createElement('audio');
        if (typeof probe?.canPlayType === 'function') {
            return (mimeType: string) => probe.canPlayType(mimeType);
        }
    }
    return null;
}

/**
 * Checks whether the current browser can play M14U's primary web audio streams.
 * Returns `{ supported: true, canProbe: false }` on native Android, SSR, or test stubs without `canPlayType`.
 */
export function getBrowserAudioCompatibility(canPlay?: AudioCanPlayFn): BrowserAudioCompatibility {
    if (!canPlay && isNative()) {
        return { canProbe: false, aacMp4: true, mp3: true, supported: true };
    }
    const probe = resolveCanPlayFn(canPlay);
    if (!probe) {
        return { canProbe: false, aacMp4: true, mp3: true, supported: true };
    }
    const aacMp4 = AAC_MP4_PROBES.some(type => probe(type) !== '');
    const mp3 = probe('audio/mpeg') !== '';
    return {
        canProbe: true,
        aacMp4,
        mp3,
        supported: aacMp4,
    };
}

/**
 * Checks if a resolved AudioStream is playable in the current browser.
 * Only rejects when `canPlayType` explicitly reports `""` for the stream's MIME/codec.
 */
export function canBrowserPlayAudioStream(stream: Pick<AudioStream, 'type' | 'encoding'>, canPlay?: AudioCanPlayFn): boolean {
    if (!canPlay && isNative()) return true;
    const probe = resolveCanPlayFn(canPlay);
    if (!probe) return true;

    const rawMime = stream.type?.trim();
    if (!rawMime) return true;

    const lowerMime = rawMime.toLowerCase();
    if (lowerMime.includes('codecs=')) {
        return probe(rawMime) !== '';
    }

    const encoding = stream.encoding?.trim().toLowerCase();
    if (lowerMime === 'audio/mp4' && (!encoding || encoding === 'aac' || encoding.startsWith('mp4a'))) {
        return AAC_MP4_PROBES.some(type => probe(type) !== '');
    }

    return probe(rawMime) !== '';
}
