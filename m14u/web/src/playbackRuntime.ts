import { createBrowserPlaybackTransport } from '@/lib/modules/playback/browserTransport';
import { getNativeCapabilities, isAndroid, isNative } from '@/lib/utils/platform';
import { initializePlayerStore, usePlayerStore } from '@/stores/playerStore';
import { useUIStore } from '@/stores/uiStore';

export async function initializePlayback(): Promise<void> {
    const dedupeSelection = !isNative();
    const storage = () => localStorage;
    if (isAndroid()) {
        const { createNativePlaybackBridge } = await import('@/lib/modules/playback/nativeBridge');
        initializePlayerStore({ connect: createNativePlaybackBridge, getCapabilities: getNativeCapabilities, dedupeSelection }, storage);
    } else {
        initializePlayerStore({ browser: createBrowserPlaybackTransport(), dedupeSelection }, storage);
    }
    const apply = usePlayerStore.getState().applyAudioQuality;
    await apply(useUIStore.getState().audioQuality);
    useUIStore.subscribe((state, previous) => {
        if (state.audioQuality !== previous.audioQuality) void apply(state.audioQuality);
    });
}
