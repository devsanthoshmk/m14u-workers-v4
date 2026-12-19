import { bundledForegroundResolverEnabled, signedForegroundResolverConfigured } from '@/lib/modules/resolver/foregroundConfig';
import { API_BASE_URL } from '@/utils/constants';
import { getCachedNativeCapabilities, isNative } from '@/lib/utils/platform';
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import { jioSaavnSearchOrigin } from '@/services/jiosaavn/jiosaavn';
import { useListeningPreferences, MUSIC_LANGUAGES } from '@/stores/listeningPreferences';
import type { WebCatalog } from '@/stores/catalogStore';

// Compatibility for the discovery verifiers and existing consumers.
export * from './music/homeSongShelves';

export interface ResolverDiagnostics {
    platform: string;
    catalogName: string;
    catalogSourceUrl: string;
    listeningLanguage: string;
    streamPrimary: string;
    liveResolverStatus: string;
    liveResolverVersion?: number;
    audioEngine: string;
    nativeCapabilities?: NativeCapabilities;
}

export function getDiagnostics(provider: WebCatalog): ResolverDiagnostics {
    const native = isNative();
    const prefs = useListeningPreferences.getState();
    const langs = prefs.languages.length > 0
        ? prefs.languages
        : prefs.language ? [prefs.language] : [];

    let langLabel = 'No preference';
    if (langs.length > 0) {
        const labels = langs.map(code => {
            const opt = MUSIC_LANGUAGES.find(l => l.value === code);
            return opt?.value ? opt.label : code;
        });
        langLabel = labels.join(', ');
    }

    const baseUrl = API_BASE_URL.replace(/\/+$/, '') || '(relative /api)';

    const caps = native ? getCachedNativeCapabilities() : undefined;
    let liveResolverStatus = 'Not configured';
    let liveResolverVersion: number | undefined;

    if (caps?.nativeYouTube) {
        liveResolverStatus = 'Managed by the Android playback service (v2)';
    } else if (native && signedForegroundResolverConfigured) {
        liveResolverStatus = 'Configured';
        try {
            const cached = localStorage.getItem('m14u.live-resolver.v1');
            if (cached) {
                const parsed = JSON.parse(cached) as { version?: number };
                if (parsed?.version) {
                    liveResolverVersion = parsed.version;
                    liveResolverStatus = `Active (v${parsed.version})`;
                }
            } else {
                liveResolverStatus = 'Ready (no cached bundle)';
            }
        } catch {
            liveResolverStatus = 'Configured (cache unavailable)';
        }
    }

    if (native) {
        const engineDetails = caps
            ? `Media3 / ExoPlayer (NativePlayback v${caps.abiVersion}${caps.headlessResolver ? ', headless JS' : ''})`
            : 'Media3 / ExoPlayer (NativePlayback)';
        return {
            platform: 'Android (Capacitor Native)',
            catalogName: 'YouTube Music (Direct worker catalog)',
            catalogSourceUrl: `${baseUrl}/api/*?catalog=youtube`,
            listeningLanguage: langLabel,
            streamPrimary: caps?.nativeYouTube
                ? 'Native signed resolver (v2 headless)'
                : bundledForegroundResolverEnabled
                ? 'Foreground JS resolver (youtubei.js)'
                : signedForegroundResolverConfigured
                ? 'Signed foreground JS resolver (v1)'
                : 'YouTube resolver unavailable',
            liveResolverStatus,
            liveResolverVersion,
            audioEngine: engineDetails,
            ...(caps ? { nativeCapabilities: caps } : {}),
        };
    }

    if (provider === 'jiosaavn') {
        return {
            platform: 'Web Browser',
            catalogName: 'JioSaavn',
            catalogSourceUrl: `${jioSaavnSearchOrigin}/api/search/songs`,
            listeningLanguage: langLabel,
            streamPrimary: 'Vercel (302) → Cloudflare Worker (302) → Render (AAC byte-ranges)',
            liveResolverStatus: 'Web uses direct audio endpoints',
            audioEngine: 'HTML5 Audio (HTMLAudioElement)',
        };
    }

    return {
        platform: 'Web Browser',
        catalogName: 'Open Audio (Audius, Jamendo, Free To Use)',
        catalogSourceUrl: `${baseUrl}/api/* (Open Federated)`,
        listeningLanguage: langLabel,
        streamPrimary: 'Worker /api/stream (Direct audio format)',
        liveResolverStatus: 'Web uses direct audio endpoints',
        audioEngine: 'HTML5 Audio (HTMLAudioElement)',
    };
}
