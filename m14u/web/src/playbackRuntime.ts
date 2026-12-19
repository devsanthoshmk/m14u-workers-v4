import { createBrowserPlaybackTransport } from '@/lib/modules/playback/browserTransport';
import { getNativeCapabilities, isAndroid, isNative } from '@/lib/utils/platform';
import { initializePlayerStore } from '@/stores/playerStore';

export async function initializePlayback(): Promise<void> {
    const dedupeSelection = !isNative();
    const storage = () => localStorage;
    if (isAndroid()) {
        const { createNativePlaybackBridge } = await import('@/lib/modules/playback/nativeBridge');
        initializePlayerStore({ connect: createNativePlaybackBridge, getCapabilities: getNativeCapabilities, dedupeSelection }, storage);
    } else {
        initializePlayerStore({ browser: createBrowserPlaybackTransport(), dedupeSelection }, storage);
    }
}
