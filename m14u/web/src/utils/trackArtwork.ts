import type { TrackItem } from '@/types/music';
import { getThumbnail } from './format';

/**
 * Exact upstream placeholder assets confirmed to return HTTP 200 image/png generic icons
 * (preventing <img onError> from firing when a provider artist/item lacks real photography).
 */
const EVIDENCED_PROVIDER_PLACEHOLDER_URLS = new Set([
    'https://www.jiosaavn.com/_i/3.0/artist-default-music.png',
    'https://www.jiosaavn.com/_i/3.0/artist-default-film.png',
]);

const JIOSAAVN_HOST_RE = /^(?:[^/]+\.)?(?:jiosaavn\.com|saavncdn\.com)$/i;
const JIOSAAVN_PLACEHOLDER_PATH_RE = /^\/_i\/[^/]+\/artist-default(?:-(?:music|film))?(?:[-_]\d+x\d+)?\.(?:png|jpe?g|webp)$/i;

/**
 * Presentation-layer artwork URL guard: returns `null` for blank values and evidenced upstream
 * placeholder image URLs so artwork components render the seeded M14U-mark fallback instead.
 */
export function resolvePresentationArtworkUrl(url: string | null | undefined): string | null {
    if (typeof url !== 'string') return null;
    const trimmed = url.trim();
    if (!trimmed) return null;
    try {
        const parsed = new URL(trimmed.startsWith('//') ? `https:${trimmed}` : trimmed);
        if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
            const host = parsed.hostname.toLowerCase();
            const canonical = `https://${host}${parsed.pathname}`;
            if (
                EVIDENCED_PROVIDER_PLACEHOLDER_URLS.has(canonical) ||
                (JIOSAAVN_HOST_RE.test(host) && JIOSAAVN_PLACEHOLDER_PATH_RE.test(parsed.pathname))
            ) {
                return null;
            }
        }
    } catch {
        // Non-absolute / relative local asset paths pass through unchanged.
    }
    return trimmed;
}

export function compactTrackArtworkUrls(track: TrackItem, size: number): string[] {
    return [...new Set([
        track.img,
        track.thumbnails && getThumbnail(track.thumbnails, size),
        ...trackArtworkUrls(track),
    ].map(resolvePresentationArtworkUrl).filter((url): url is string => !!url))];
}

export function trackArtworkUrls(track: TrackItem): string[] {
    const thumbnails = [...(track.thumbnails ?? [])].sort((a, b) => b.width - a.width);
    const supplied = [track.img, ...thumbnails.map(image => image.url)]
        .map(resolvePresentationArtworkUrl)
        .filter((url): url is string => typeof url === 'string' && url.startsWith('https://'));
    const covers = supplied.flatMap(url => {
        const googleCover = url.replace(
            /^(https:\/\/(?:[^/]+\.)?(?:googleusercontent\.com|ggpht\.com)\/[^?]+)=w\d+-h\d+[^?]*$/,
            '$1=w800-h800',
        );
        if (googleCover !== url) return [googleCover];
        const saavnCover = url.replace(
            /^(https:\/\/(?:[^/]+\.)?saavncdn\.com\/[^?#]+?)([_-])\d+x\d+(\.[a-zA-Z0-9]+(?:\?.*)?)$/,
            '$1$2500x500$3',
        );
        return saavnCover === url ? [] : [saavnCover];
    });
    const id = track.videoId || track.id;
    const youtube = /^[\w-]{11}$/.test(id) ? `https://i.ytimg.com/vi/${id}` : '';
    return [...new Set([
        ...covers,
        ...thumbnails
            .filter(image => image.width >= 800)
            .map(image => resolvePresentationArtworkUrl(image.url))
            .filter((url): url is string => typeof url === 'string' && url.startsWith('https://')),
        ...(youtube ? [`${youtube}/maxresdefault.jpg`, `${youtube}/sddefault.jpg`, `${youtube}/hqdefault.jpg`] : []),
        ...supplied,
    ])];
}
