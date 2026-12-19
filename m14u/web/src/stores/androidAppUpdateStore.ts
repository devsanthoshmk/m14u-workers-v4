import { create } from 'zustand';
import { MIN_ANDROID_BRIDGE_VERSION_CODE } from '@/utils/constants';

const dismissalKey = `m14u-android-update-dismissed-${MIN_ANDROID_BRIDGE_VERSION_CODE}`;

function wasDismissed(): boolean {
    try {
        return sessionStorage.getItem(dismissalKey) === '1';
    } catch {
        return false;
    }
}

export const useAndroidAppUpdateStore = create<{ dismissed: boolean; dismiss: () => void }>((set) => ({
    dismissed: wasDismissed(),
    dismiss: () => {
        set({ dismissed: true });
        try {
            sessionStorage.setItem(dismissalKey, '1');
        } catch {
            // The mounted app can still dismiss the notice when storage is unavailable.
        }
    },
}));
