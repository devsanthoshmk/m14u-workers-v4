import { getNativeCapabilities } from '@/lib/utils/platform';
import NativePlayback from '@/plugins/NativePlayback';
import { toPlayerTrack } from '@/services/music/appAdapters';
import { jioSaavnAudioUrl } from './jiosaavn';
import { configureSaavnFallbackRuntime, raceWithSignal } from './saavnFallback';

const PROBE_VIDEO_ID = 'pIWaVJPl0-c';
const ENABLED_STORAGE_KEY = 'm14u-android-saavn-fallback';

function readEnabledPreference(): boolean {
    try {
        return localStorage.getItem(ENABLED_STORAGE_KEY) !== 'false';
    } catch {
        return true;
    }
}

function writeEnabledPreference(enabled: boolean): void {
    try {
        if (enabled) {
            localStorage.removeItem(ENABLED_STORAGE_KEY);
        } else {
            localStorage.setItem(ENABLED_STORAGE_KEY, 'false');
        }
    } catch {
        // Ignore storage write failures in restricted environments.
    }
}

async function defaultProbeYouTubeHealth(signal: AbortSignal): Promise<void> {
    const capabilities = await getNativeCapabilities();
    signal.throwIfAborted();
    if (capabilities.nativeYouTube) {
        await raceWithSignal(NativePlayback.probeYouTube(), signal);
        return;
    }
    const [{ resolveYouTubeStreams, configureYouTubeEvaluator }, { capacitorFetch, evaluatePlayerScript }, { CapacitorHttp }] =
        await Promise.all([
            import('@/lib/modules/resolver/core'),
            import('@/lib/modules/resolver/capacitorTransport'),
            import('@capacitor/core'),
        ]);

    configureYouTubeEvaluator(evaluatePlayerScript);
    const streams = await resolveYouTubeStreams(PROBE_VIDEO_ID, { fetch: capacitorFetch, signal });
    signal.throwIfAborted();

    const format = streams.adaptiveFormats.find(item => typeof item.url === 'string' && item.url.length > 0);
    if (!format) {
        throw new Error('YouTube probe returned no audio formats');
    }

    const mediaUrl = new URL(format.url);
    if (mediaUrl.protocol !== 'https:' || !mediaUrl.hostname.endsWith('.googlevideo.com')) {
        throw new Error('YouTube probe returned invalid media host');
    }

    const response = await raceWithSignal(
        CapacitorHttp.request({
            url: mediaUrl.href,
            method: 'GET',
            headers: { Range: 'bytes=0-0' },
            responseType: 'text',
            connectTimeout: 2500,
            readTimeout: 3500,
        }),
        signal,
    );
    signal.throwIfAborted();

    if (response.status !== 200 && response.status !== 206) {
        throw new Error(`YouTube media probe failed (${response.status})`);
    }
}

export function initializeSaavnFallback(canFallback: () => boolean): void {
    configureSaavnFallbackRuntime({
        canFallback,
        isOnline: () => typeof navigator === 'undefined' || navigator.onLine !== false,
        isHidden: () => typeof document !== 'undefined' && document.hidden,
        readEnabled: readEnabledPreference,
        writeEnabled: writeEnabledPreference,
        recordingLinks: async () => {
            if (!globalThis.indexedDB) return undefined;
            const { appAndroidRecordingLinks } = await import('@/services/music/appCollections');
            return appAndroidRecordingLinks;
        },
        searchJioSaavn: async (query, signal) => {
            const { appAndroidRecordingLinks } = await import('@/services/music/appCollections');
            const result = await appAndroidRecordingLinks.search(query, signal);
            if (!result.ok) throw new Error(result.error.message);
            return result.data.items.map(toPlayerTrack);
        },
        jioSaavnAudioUrl,
        probeYouTubeHealth: defaultProbeYouTubeHealth,
    });
}
