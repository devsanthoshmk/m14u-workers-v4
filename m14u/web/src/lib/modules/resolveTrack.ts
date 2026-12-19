import type { ExplicitAudioQuality } from '@/lib/modules/playback/audioQuality';
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import resolveStream from '@/lib/modules/getStreamData';

export function usesNativeYouTube(id: string, capabilities?: NativeCapabilities | null): boolean {
    return capabilities?.nativeYouTube === true && /^[A-Za-z0-9_-]{11}$/.test(id);
}

/** A direct source for browser and foreground WebView playback, or a track reference for the native player. */
export async function resolveTrack(id: string, options: { signal: AbortSignal; capabilities?: NativeCapabilities; quality?: ExplicitAudioQuality }) {
    options.signal.throwIfAborted();
    if (usesNativeYouTube(id, options.capabilities)) return { kind: 'native' as const };
    const data = await resolveStream(id, false, options.signal, options.quality);
    if ('error' in data) throw new Error(data.message || 'Failed to resolve track');
    return { kind: 'direct' as const, data };
}
