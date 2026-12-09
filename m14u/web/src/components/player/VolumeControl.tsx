/**
 * VolumeControl — Volume slider with mute toggle.
 * Compact horizontal slider with speaker icon that reflects volume level.
 */

import * as Slider from '@radix-ui/react-slider';
import { usePlayerStore } from '@/stores/playerStore';
import { Volume, Volume1, Volume2, VolumeX } from 'lucide-react';

export function VolumeControl() {
    const volume = usePlayerStore(s => s.volume);
    const isMuted = usePlayerStore(s => s.isMuted);
    const setVolume = usePlayerStore(s => s.setVolume);
    const toggleMute = usePlayerStore(s => s.toggleMute);

    const effectiveVolume = isMuted ? 0 : volume;

    const VolumeIcon =
        isMuted || effectiveVolume === 0
            ? VolumeX
            : effectiveVolume < 0.33
                ? Volume
                : effectiveVolume < 0.66
                    ? Volume1
                    : Volume2;

    return (
        <div className="flex items-center gap-1 group">
            <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted || effectiveVolume === 0 ? 'Unmute' : 'Mute'}
                aria-pressed={isMuted}
                className="inline-flex size-9 items-center justify-center rounded-full text-muted-foreground hover:text-foreground hover:bg-surface-hover active:scale-95 transition-all focus-visible:outline-2 focus-visible:outline-ring"
                title="Mute (M)"
            >
                <VolumeIcon className="h-4 w-4" aria-hidden="true" />
            </button>

            <div className="w-0 overflow-hidden can-hover:group-hover:w-24 group-focus-within:w-24 touch-only:w-20 transition-all duration-200">
                <Slider.Root
                    className="relative flex items-center w-full h-7 cursor-pointer select-none touch-none px-1"
                    value={[effectiveVolume * 100]}
                    max={100}
                    step={1}
                    aria-label="Playback volume"
                    onValueChange={(val) => setVolume(val[0] / 100)}
                >
                    <Slider.Track className="relative h-1 w-full rounded-full bg-muted">
                        <Slider.Range className="absolute h-full rounded-full bg-foreground" />
                    </Slider.Track>
                    <Slider.Thumb
                        aria-label="Volume level"
                        className="block h-3 w-3 rounded-full bg-card border border-[var(--border-strong)] shadow-sm focus-visible:outline-2 focus-visible:outline-ring"
                    />
                </Slider.Root>
            </div>
        </div>
    );
}
