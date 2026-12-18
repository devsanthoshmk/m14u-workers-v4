import { X } from 'lucide-react';
import { isAndroid, isNative } from '@/lib/utils/platform';
import type { NativeCapabilities } from '@/plugins/NativePlayback';
import { useAndroidAppUpdateStore } from '@/stores/androidAppUpdateStore';
import {
    ANDROID_APK_DOWNLOAD_URL,
    ANDROID_OBTAINIUM_URL,
    MIN_ANDROID_BRIDGE_VERSION_CODE,
} from '@/utils/constants';

export function AndroidAppUpdateLinks() {
    const linkClass = 'rounded-lg border border-border bg-surface px-2.5 py-1.5 text-xs font-semibold text-foreground hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring';
    return (
        <div className="flex flex-wrap gap-2">
            <a className={linkClass} href={ANDROID_OBTAINIUM_URL} target="_blank" rel="noopener noreferrer">Add to Obtainium</a>
            <a className={linkClass} href={ANDROID_APK_DOWNLOAD_URL} target="_blank" rel="noopener noreferrer">Download APK</a>
        </div>
    );
}

export function AndroidAppUpdateNotice({ capabilities }: { capabilities: NativeCapabilities | null }) {
    const dismissed = useAndroidAppUpdateStore(state => state.dismissed);
    const dismiss = useAndroidAppUpdateStore(state => state.dismiss);

    if (!isNative() || !isAndroid() || !capabilities || dismissed ||
        (capabilities.versionCode ?? 0) >= MIN_ANDROID_BRIDGE_VERSION_CODE) return null;

    return (
        <div role="region" aria-label="Android app update" className="flex shrink-0 items-start justify-between gap-2 border-b border-border bg-surface px-3 py-2">
            <div className="space-y-1.5">
                <p className="text-xs text-foreground"><strong>Update the M14U Android app.</strong> Install the latest APK for playback support.</p>
                <AndroidAppUpdateLinks />
            </div>
            <button type="button" onClick={dismiss} aria-label="Dismiss Android app update" className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg text-muted-foreground hover:bg-surface-hover focus-visible:ring-2 focus-visible:ring-ring">
                <X className="size-4" aria-hidden="true" />
            </button>
        </div>
    );
}
