import type { AudioStream } from '@/types/music';

export const idFromURL = (link: string | null) => link?.match(/(https?:\/\/)?((www\.)?(youtube(-nocookie)?|youtube.googleapis)\.com.*(v\/|v=|vi=|vi\/|e\/|embed\/|user\/.*\/u\/\d+\/)|youtu\.be\/)([_0-9a-z-]+)/i)?.[7];

export function shuffle<T>(array: T[]): T[] {
  let currentIndex = array.length;

  while (currentIndex != 0) {
    const randomIndex = Math.floor(Math.random() * currentIndex);
    currentIndex--;
    [array[currentIndex], array[randomIndex]] = [
      array[randomIndex], array[currentIndex]];
  }
  return array;
}

export function parseDuration(d: string): number {
  const parts = d.split(':').map(Number);
  if (parts.length === 3) return parts[0] * 3600 + parts[1] * 60 + parts[2];
  if (parts.length === 2) return parts[0] * 60 + parts[1];
  if (parts.length === 1) return parts[0] * 60;
  return 0;
}

export function convertSStoHHMMSS(seconds: number): string {
  if (seconds < 0) return '';
  if (seconds === Infinity) return 'Emergency Mode';
  const hh = Math.floor(seconds / 3600);
  seconds %= 3600;
  const mm = Math.floor(seconds / 60);
  const ss = Math.floor(seconds % 60);
  let mmStr = String(mm);
  let ssStr = String(ss);
  if (mm < 10) mmStr = '0' + mmStr;
  if (ss < 10) ssStr = '0' + ssStr;
  return (hh > 0 ?
    hh + ':' : '') + `${mmStr}:${ssStr}`;
}

type QualityLevel = 'worst' | 'low' | 'medium' | 'high';

const itagMap: Record<QualityLevel, number[]> = {
  worst: [600, 249, 251],
  low: [249, 600, 251],
  medium: [251, 250, 249],
  high: [251]
};

export function preferredStream(audioStreams: AudioStream[], quality: string = 'medium') {
  const q = (quality in itagMap) ? quality as QualityLevel : 'medium';
  const targetItags = itagMap[q];

  const streamMap = new Map<number, AudioStream>();
  for (const stream of audioStreams) {
    const match = stream.url.match(/itag=(\d+)/);
    if (match) streamMap.set(parseInt(match[1]), stream);
  }

  for (const itag of targetItags) {
    const stream = streamMap.get(itag);
    if (stream) return stream;
  }

  return audioStreams.find(s => s.type.startsWith('audio/'));
}

export function handleXtags(audioStreams: AudioStream[]) {
  return audioStreams;
}
