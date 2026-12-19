import { AUDIO_QUALITY_OPTIONS, audioQualityLabel, isAudioQuality } from '@/lib/modules/playback/audioQuality';
import { useUIStore } from '@/stores/uiStore';

export function AudioQualitySelect() {
    const quality = useUIStore(state => state.audioQuality);
    const setQuality = useUIStore(state => state.setAudioQuality);

    return (
        <label className="flex items-center justify-between gap-3 text-sm font-medium">
            Audio Quality
            <select
                className="rounded-lg border border-border bg-surface px-2 py-1.5 text-foreground"
                value={quality}
                onChange={event => {
                    const value = event.currentTarget.value;
                    if (isAudioQuality(value)) setQuality(value);
                }}
            >
                {AUDIO_QUALITY_OPTIONS.map(option => (
                    <option key={option} value={option}>{audioQualityLabel(option)}</option>
                ))}
            </select>
        </label>
    );
}
