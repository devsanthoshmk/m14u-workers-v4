export const AUDIO_QUALITY_OPTIONS = ['auto', '320', '160', '96'] as const;
export type AudioQuality = typeof AUDIO_QUALITY_OPTIONS[number];
export type ExplicitAudioQuality = Exclude<AudioQuality, 'auto'>;

export function isAudioQuality(value: unknown): value is AudioQuality {
    return AUDIO_QUALITY_OPTIONS.some(option => option === value);
}

export function audioQualityLabel(quality: AudioQuality): string {
    return quality === 'auto' ? 'Auto' : `${quality} kbps`;
}
