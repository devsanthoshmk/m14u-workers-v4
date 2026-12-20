import { useCallback, useEffect, useLayoutEffect, useRef, useState, type FormEvent, type ReactNode, type RefObject } from 'react';
import { ChevronLeft, ChevronRight, Plus, RefreshCw, Sparkles, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { formatArtistName } from '@/utils/format';
import { cn } from '@/lib/utils';
import { refKey, type PresentedEntity, type Result, type UserPlaylist } from '@/services/music';
import type { HomeCategory, HomeCategoryItem } from '@/services/music/homeCategorySearch';
import type { HomeMix, HomeSectionKey } from '@/services/music/homeCollections';
import { computeShelfScrollState, type ShelfScrollState } from '@/pages/quickPicksLayout';
import { ArtworkPendingPlaceholder, CollectionArtwork } from './CollectionArtwork';
import { useObservePendingCover } from './useObservePendingCover';

const useIsomorphicLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

const EMPTY_SHELF_SCROLL_STATE: ShelfScrollState = {
    hasOverflow: false,
    canPrev: false,
    canNext: false,
};

function useShelfScroll(
    scrollRef: RefObject<HTMLDivElement | null>,
    enabled: boolean,
    depKey: string | number,
): ShelfScrollState {
    const [scrollState, setScrollState] = useState<ShelfScrollState>(EMPTY_SHELF_SCROLL_STATE);

    useIsomorphicLayoutEffect(() => {
        const el = scrollRef.current;
        if (!enabled || !el) {
            setScrollState((prev) =>
                prev.hasOverflow || prev.canPrev || prev.canNext ? EMPTY_SHELF_SCROLL_STATE : prev,
            );
            return;
        }

        const updateScroll = () => {
            const next = computeShelfScrollState(el.scrollLeft, el.clientWidth, el.scrollWidth);
            setScrollState((prev) => (
                prev.hasOverflow === next.hasOverflow
                && prev.canPrev === next.canPrev
                && prev.canNext === next.canNext
                    ? prev
                    : next
            ));
        };

        updateScroll();
        el.addEventListener('scroll', updateScroll, { passive: true });
        if (typeof ResizeObserver === 'undefined') {
            window.addEventListener('resize', updateScroll);
            return () => {
                el.removeEventListener('scroll', updateScroll);
                window.removeEventListener('resize', updateScroll);
            };
        }
        const observer = new ResizeObserver(updateScroll);
        observer.observe(el);
        return () => {
            el.removeEventListener('scroll', updateScroll);
            observer.disconnect();
        };
    }, [scrollRef, enabled, depKey]);

    return scrollState;
}

export type LaneStatus = 'loading' | 'ready' | 'empty' | 'error' | 'unsupported';
type ProviderCardSectionKey = Extract<HomeSectionKey, 'artists' | 'albums' | 'providerPlaylists' | 'charts'>;

interface ShelfHeaderProps {
    headingId?: string;
    title: ReactNode;
    titleText?: string;
    subtitle?: string;
    subtitleClassName?: string;
    canScroll?: boolean;
    scrollState?: ShelfScrollState;
    onScrollLeft: () => void;
    onScrollRight: () => void;
    rightAction?: ReactNode;
}

export function ShelfHeader({
    headingId,
    title,
    titleText,
    subtitle,
    subtitleClassName,
    canScroll = true,
    scrollState,
    onScrollLeft,
    onScrollRight,
    rightAction,
}: ShelfHeaderProps) {
    const showArrows = scrollState ? scrollState.hasOverflow : canScroll;
    const canPrev = scrollState ? scrollState.canPrev : true;
    const canNext = scrollState ? scrollState.canNext : true;
    const arrowLabelTarget = titleText ?? (typeof title === 'string' ? title : 'shelf');

    return (
        <div className="flex items-start justify-between gap-2 sm:gap-3">
            <div className="min-w-0">
                <h2
                    id={headingId}
                    className="font-heading text-lg md:text-xl font-bold tracking-[-0.02em] leading-tight text-foreground"
                >
                    {title}
                </h2>
                {subtitle && (
                    <p className={cn('text-xs text-muted-foreground mt-0.5 line-clamp-2', subtitleClassName)}>{subtitle}</p>
                )}
            </div>

            <div className="flex shrink-0 items-center gap-2 pt-0.5">
                {showArrows && (
                    <div className="hidden md:flex items-center gap-1.5">
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            disabled={!canPrev}
                            onClick={onScrollLeft}
                            aria-label={`Scroll ${arrowLabelTarget} left`}
                            className="size-[30px] rounded-full text-secondary-foreground shadow-none disabled:opacity-35"
                        >
                            <ChevronLeft className="size-4" aria-hidden="true" />
                        </Button>
                        <Button
                            type="button"
                            variant="outline"
                            size="icon"
                            disabled={!canNext}
                            onClick={onScrollRight}
                            aria-label={`Scroll ${arrowLabelTarget} right`}
                            className="size-[30px] rounded-full text-secondary-foreground shadow-none disabled:opacity-35"
                        >
                            <ChevronRight className="size-4" aria-hidden="true" />
                        </Button>
                    </div>
                )}
                {rightAction}
            </div>
        </div>
    );
}

export function ShelfCarousel({
    headingId,
    sectionAriaLabel,
    title,
    titleText,
    subtitle,
    rightAction,
    hasScrollableContent,
    scrollDepKey,
    scrollStep = 360,
    regionAriaLabel,
    regionAriaLabelledBy,
    scrollClassName,
    scrollTabIndex,
    fallback,
    children,
}: {
    headingId?: string;
    sectionAriaLabel?: string;
    title: ReactNode;
    titleText: string;
    subtitle?: string;
    rightAction?: ReactNode;
    hasScrollableContent: boolean;
    scrollDepKey: string | number;
    scrollStep?: number;
    regionAriaLabel?: string;
    regionAriaLabelledBy?: string;
    scrollClassName: string;
    scrollTabIndex?: number;
    fallback?: ReactNode;
    children?: ReactNode;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollState = useShelfScroll(scrollRef, hasScrollableContent, scrollDepKey);

    const scrollByDir = (dir: -1 | 1) => {
        scrollRef.current?.scrollBy({ left: dir * scrollStep, behavior: 'smooth' });
    };

    return (
        <section
            aria-labelledby={sectionAriaLabel ? undefined : headingId}
            aria-label={sectionAriaLabel}
            className="space-y-3"
        >
            <ShelfHeader
                headingId={headingId}
                title={title}
                titleText={titleText}
                subtitle={subtitle}
                scrollState={scrollState}
                onScrollLeft={() => scrollByDir(-1)}
                onScrollRight={() => scrollByDir(1)}
                rightAction={rightAction}
            />
            {hasScrollableContent ? (
                <div
                    ref={scrollRef}
                    tabIndex={scrollTabIndex}
                    role="region"
                    aria-label={regionAriaLabel}
                    aria-labelledby={regionAriaLabel ? undefined : regionAriaLabelledBy ?? headingId}
                    className={scrollClassName}
                >
                    {children}
                </div>
            ) : (
                fallback ?? null
            )}
        </section>
    );
}

export function ProviderEntityCard<T extends PresentedEntity<'artist' | 'album' | 'playlist' | 'song'>>({
    item,
    onSelect,
    onVisibleCover,
}: {
    item: T;
    onSelect: (item: T) => void;
    onVisibleCover?: (item: PresentedEntity<'album'> | PresentedEntity<'playlist'>) => void;
}) {
    const key = refKey(item.entity.ref);
    const entity: PresentedEntity['entity'] = item.entity;
    const isArtist = entity.kind === 'artist';

    const handleVisible = useCallback(
        (visibleItem: typeof item) => {
            if (!onVisibleCover) return;
            if (visibleItem.entity.kind === 'album' || visibleItem.entity.kind === 'playlist') {
                onVisibleCover(visibleItem as PresentedEntity<'album'> | PresentedEntity<'playlist'>);
            }
        },
        [onVisibleCover],
    );

    const observerRef = useObservePendingCover(item, key, handleVisible);

    const subtitle = entity.kind === 'album' || entity.kind === 'song'
        ? entity.artists.map(artist => formatArtistName(artist.name)).filter(Boolean).join(', ') || (entity.kind === 'song' ? 'Song' : 'Album')
        : entity.description || (entity.kind === 'artist' ? 'Artist' : 'Playlist');
    const name = entity.kind === 'artist' ? formatArtistName(entity.name) : entity.name;
    const label = entity.kind === 'song' ? `Play song ${name}` : `Open ${entity.kind} ${name}`;

    return (
        <div ref={observerRef} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 snap-start">
            <button
                type="button"
                onClick={() => onSelect(item)}
                aria-label={label}
                className="group flex w-full flex-col gap-2 rounded-[14px] p-1 text-left transition-colors can-hover:hover:bg-card/80 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-primary"
            >
                <div className={cn('relative aspect-square w-full transition-transform duration-200 can-hover:group-hover:scale-[1.02]')}>
                    <CollectionArtwork
                        cover={item.cover}
                        seed={key}
                        alt={name}
                        shapeHint={isArtist ? 'round' : 'square'}
                    />
                </div>
                <div className={cn('min-w-0 w-full px-0.5', isArtist && 'text-center')}>
                    <span className="line-clamp-2 break-words text-[13.5px] font-semibold leading-snug text-foreground" title={name}>
                        {name}
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-muted-foreground" title={subtitle}>
                        {subtitle}
                    </span>
                </div>
            </button>
        </div>
    );
}

export function ProviderCollectionShelf({
    headingId,
    sectionKey,
    title,
    subtitle,
    shape = 'square',
    status,
    items,
    errorMessage,
    onRetry,
    onSelect,
    onHydrateCover,
}: {
    headingId: string;
    sectionKey: ProviderCardSectionKey;
    title: string;
    subtitle?: string;
    shape?: 'round' | 'square';
    status: LaneStatus;
    items: ReadonlyArray<PresentedEntity<'artist'> | PresentedEntity<'album'> | PresentedEntity<'playlist'>>;
    errorMessage?: string | null;
    onRetry: (key: ProviderCardSectionKey) => void;
    onSelect: (item: PresentedEntity<'artist'> | PresentedEntity<'album'> | PresentedEntity<'playlist'>) => void;
    onHydrateCover?: (item: PresentedEntity<'album'> | PresentedEntity<'playlist'>) => void;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollState = useShelfScroll(scrollRef, status === 'ready' && items.length > 0, items.length);

    if (status === 'unsupported') return null;
    if (status === 'empty' && items.length === 0) return null;

    const scrollByDir = (dir: -1 | 1) => {
        scrollRef.current?.scrollBy({ left: dir * 420, behavior: 'smooth' });
    };

    return (
        <section aria-labelledby={headingId} className="space-y-3">
            <ShelfHeader
                headingId={headingId}
                title={title}
                subtitle={subtitle}
                scrollState={scrollState}
                onScrollLeft={() => scrollByDir(-1)}
                onScrollRight={() => scrollByDir(1)}
            />

            {status === 'loading' ? (
                <div className="flex gap-3 md:gap-4 overflow-hidden">
                    {Array.from({ length: 6 }).map((_, i) => (
                        <div key={i} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 space-y-2 animate-pulse">
                            <ArtworkPendingPlaceholder
                                shape={shape}
                                className={cn(
                                    'aspect-square w-full border border-border/60',
                                    shape === 'round' ? 'rounded-full' : 'rounded-[14px]',
                                )}
                            />
                            <div className="h-3.5 w-4/5 rounded bg-surface" />
                            <div className="h-3 w-1/2 rounded bg-surface" />
                        </div>
                    ))}
                </div>
            ) : status === 'error' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/70 px-4 py-3 text-xs text-secondary-foreground">
                    <span>{errorMessage || `Could not load ${title.toLowerCase()}.`}</span>
                    <button
                        type="button"
                        onClick={() => onRetry(sectionKey)}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-3 font-semibold text-foreground hover:bg-surface-hover transition-colors"
                    >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        <span>Retry</span>
                    </button>
                </div>
            ) : (
                <div
                    ref={scrollRef}
                    role="region"
                    aria-labelledby={headingId}
                    className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 flex gap-2.5 sm:gap-3.5 md:gap-4 overflow-x-auto overscroll-x-contain pb-1 scrollbar-none snap-x"
                >
                    {items.map((item) => (
                        <ProviderEntityCard
                            key={refKey(item.entity.ref)}
                            item={item}
                            onSelect={onSelect}
                            onVisibleCover={onHydrateCover}
                        />
                    ))}
                </div>
            )}
        </section>
    );
}


export function UserPlaylistsShelf({
    status,
    playlists,
    errorMessage,
    onRetry,
    onSelectPlaylist,
    onCreatePlaylist,
}: {
    status: LaneStatus;
    playlists: UserPlaylist[];
    errorMessage?: string | null;
    onRetry: () => void;
    onSelectPlaylist: (id: string) => void;
    onCreatePlaylist: (name: string) => Promise<Result<UserPlaylist>>;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollState = useShelfScroll(scrollRef, status === 'ready' && playlists.length > 0, playlists.length);
    const [showCreateForm, setShowCreateForm] = useState(false);
    const [nameDraft, setNameDraft] = useState('');
    const [creating, setCreating] = useState(false);
    const [createError, setCreateError] = useState<string | null>(null);

    const scrollByDir = (dir: -1 | 1) => {
        scrollRef.current?.scrollBy({ left: dir * 420, behavior: 'smooth' });
    };

    const handleCreate = async (event: FormEvent) => {
        event.preventDefault();
        const trimmed = nameDraft.trim();
        if (!trimmed) {
            setCreateError('Enter a playlist name.');
            return;
        }
        setCreating(true);
        setCreateError(null);
        try {
            const result = await onCreatePlaylist(trimmed);
            if (!result.ok) {
                setCreateError(result.error.message);
                return;
            }
            setNameDraft('');
            setShowCreateForm(false);
            onSelectPlaylist(result.data.id);
        } finally {
            setCreating(false);
        }
    };

    return (
        <section aria-labelledby="heading-your-playlists" className="space-y-3">
            <ShelfHeader
                headingId="heading-your-playlists"
                title="Your playlists"
                subtitle="Saved locally on this device — create playlists and import collections"
                scrollState={scrollState}
                onScrollLeft={() => scrollByDir(-1)}
                onScrollRight={() => scrollByDir(1)}
                rightAction={
                    <button
                        type="button"
                        onClick={() => {
                            setShowCreateForm((prev) => !prev);
                            setCreateError(null);
                        }}
                        aria-expanded={showCreateForm}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-3 text-xs font-semibold text-foreground hover:bg-surface-hover transition-colors"
                    >
                        <Plus className="size-3.5 text-primary" aria-hidden="true" />
                        <span>New playlist</span>
                    </button>
                }
            />

            {showCreateForm && (
                <form
                    onSubmit={(e) => void handleCreate(e)}
                    className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-strong)] bg-card p-3"
                >
                    <input
                        type="text"
                        value={nameDraft}
                        onChange={(e) => setNameDraft(e.target.value)}
                        placeholder="Playlist name…"
                        aria-label="New playlist name"
                        autoFocus
                        className="h-9 min-w-[180px] flex-1 rounded-lg border border-[var(--border-strong)] bg-background px-3 text-xs sm:text-sm text-foreground placeholder:text-muted-foreground focus:border-primary focus:outline-none"
                    />
                    <button
                        type="submit"
                        disabled={creating || !nameDraft.trim()}
                        className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-primary px-3.5 text-xs font-semibold text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
                    >
                        <Plus className="size-3.5" aria-hidden="true" />
                        <span>{creating ? 'Creating…' : 'Create'}</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => setShowCreateForm(false)}
                        aria-label="Cancel playlist creation"
                        className="inline-flex size-9 items-center justify-center rounded-lg border border-border text-muted-foreground hover:bg-surface-hover hover:text-foreground"
                    >
                        <X className="size-4" aria-hidden="true" />
                    </button>
                    {createError && (
                        <p className="w-full text-xs text-destructive">{createError}</p>
                    )}
                </form>
            )}

            {status === 'loading' ? (
                <div className="flex gap-3 md:gap-4 overflow-hidden">
                    {Array.from({ length: 4 }).map((_, i) => (
                        <div key={i} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 space-y-2 animate-pulse">
                            <ArtworkPendingPlaceholder className="aspect-square w-full rounded-[14px] border border-border/60" />
                            <div className="h-3.5 w-3/4 rounded bg-surface" />
                            <div className="h-3 w-1/2 rounded bg-surface" />
                        </div>
                    ))}
                </div>
            ) : status === 'error' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/70 px-4 py-3 text-xs text-secondary-foreground">
                    <span>{errorMessage || 'Could not load your playlists.'}</span>
                    <button
                        type="button"
                        onClick={onRetry}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-3 font-semibold text-foreground hover:bg-surface-hover"
                    >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        <span>Retry</span>
                    </button>
                </div>
            ) : playlists.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-strong)] bg-surface/50 px-4 py-4">
                    <p className="text-xs sm:text-sm text-secondary-foreground">
                        No playlists saved yet. Create a playlist or import songs from any album or featured playlist.
                    </p>
                </div>
            ) : (
                <div
                    ref={scrollRef}
                    role="region"
                    aria-labelledby="heading-your-playlists"
                    className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 flex gap-2.5 sm:gap-3.5 md:gap-4 overflow-x-auto overscroll-x-contain pb-1 scrollbar-none snap-x"
                >
                    {playlists.map((playlist) => (
                        <div key={playlist.id} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 snap-start">
                            <button
                                type="button"
                                onClick={() => onSelectPlaylist(playlist.id)}
                                aria-label={`Open playlist ${playlist.name}`}
                                className="group flex w-full flex-col gap-2 rounded-[14px] p-1 text-left transition-colors can-hover:hover:bg-card/80 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-primary"
                            >
                                <div className="relative aspect-square w-full transition-transform duration-200 can-hover:group-hover:scale-[1.02]">
                                    <CollectionArtwork
                                        cover={playlist.cover}
                                        seed={playlist.id}
                                        alt={playlist.name}
                                        shapeHint="square"
                                    />
                                </div>
                                <div className="min-w-0 w-full px-0.5">
                                    <span className="line-clamp-2 break-words text-[13.5px] font-semibold leading-snug text-foreground" title={playlist.name}>
                                        {playlist.name}
                                    </span>
                                    <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                                        {playlist.entries.length === 0
                                            ? 'Empty playlist'
                                            : `${playlist.entries.length} ${playlist.entries.length === 1 ? 'track' : 'tracks'}`}
                                    </span>
                                </div>
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}


export function GeneratedMixesShelf({
    status,
    mixes,
    errorMessage,
    onRetry,
    onSelectMix,
}: {
    status: LaneStatus;
    mixes: HomeMix[];
    errorMessage?: string | null;
    onRetry: () => void;
    onSelectMix: (id: string) => void;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const scrollState = useShelfScroll(scrollRef, status === 'ready' && mixes.length > 0, mixes.length);

    if (status === 'unsupported') return null;
    if ((status === 'empty' || status === 'ready') && mixes.length === 0) return null;

    const scrollByDir = (dir: -1 | 1) => {
        scrollRef.current?.scrollBy({ left: dir * 420, behavior: 'smooth' });
    };

    return (
        <section aria-labelledby="heading-your-mixes" className="space-y-3">
            <ShelfHeader
                headingId="heading-your-mixes"
                title="Recent listens mix"
                subtitle="Generated automatically from your recent listening history"
                scrollState={scrollState}
                onScrollLeft={() => scrollByDir(-1)}
                onScrollRight={() => scrollByDir(1)}
            />

            {status === 'loading' ? (
                <div className="flex gap-3 md:gap-4 overflow-hidden">
                    {Array.from({ length: 4 }).map((_, i) => (
                        <div key={i} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 space-y-2 animate-pulse">
                            <ArtworkPendingPlaceholder className="aspect-square w-full rounded-[14px] border border-border/60" />
                            <div className="h-3.5 w-3/4 rounded bg-surface" />
                            <div className="h-3 w-1/2 rounded bg-surface" />
                        </div>
                    ))}
                </div>
            ) : status === 'error' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/70 px-4 py-3 text-xs text-secondary-foreground">
                    <span>{errorMessage || 'Could not build generated mixes.'}</span>
                    <button
                        type="button"
                        onClick={onRetry}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-3 font-semibold text-foreground hover:bg-surface-hover"
                    >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        <span>Retry</span>
                    </button>
                </div>
            ) : (
                <div
                    ref={scrollRef}
                    role="region"
                    aria-labelledby="heading-your-mixes"
                    className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 flex gap-2.5 sm:gap-3.5 md:gap-4 overflow-x-auto overscroll-x-contain pb-1 scrollbar-none snap-x"
                >
                    {mixes.map((mix) => (
                        <div key={mix.id} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 snap-start">
                            <button
                                type="button"
                                onClick={() => onSelectMix(mix.id)}
                                aria-label={`Open generated mix ${mix.name}`}
                                className="group flex w-full flex-col gap-2 rounded-[14px] p-1 text-left transition-colors can-hover:hover:bg-card/80 active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-primary"
                            >
                                <div className="relative aspect-square w-full transition-transform duration-200 can-hover:group-hover:scale-[1.02]">
                                    <CollectionArtwork
                                        cover={mix.cover}
                                        seed={mix.id}
                                        alt={mix.name}
                                        shapeHint="square"
                                    />
                                    <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-card/90 px-1.5 py-0.5 text-[10px] font-semibold text-foreground border border-border/70">
                                        <Sparkles className="size-2.5 text-primary" aria-hidden="true" />
                                        Mix
                                    </span>
                                </div>
                                <div className="min-w-0 w-full px-0.5">
                                    <span className="line-clamp-2 break-words text-[13.5px] font-semibold leading-snug text-foreground" title={mix.name}>
                                        {mix.name}
                                    </span>
                                    <span className="mt-0.5 block truncate text-[12px] text-muted-foreground">
                                        {mix.tracks.length} {mix.tracks.length === 1 ? 'track' : 'tracks'} · Generated
                                    </span>
                                </div>
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </section>
    );
}

export function BrowseCategoriesShelf({
    headingId,
    title,
    subtitle,
    status,
    categories,
    errorMessage,
    onRetry,
    onSelect,
    onHydrateCover,
}: {
    headingId: string;
    title: string;
    subtitle: string;
    status: LaneStatus;
    categories: HomeCategory[];
    errorMessage?: string | null;
    onRetry: () => void;
    onSelect: (item: HomeCategoryItem) => void;
    onHydrateCover?: (item: PresentedEntity<'album'> | PresentedEntity<'playlist'>) => void;
}) {
    const scrollRef = useRef<HTMLDivElement>(null);
    const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');

    const nonEmptyCategories = categories.filter((category) => category.items.length > 0);
    const activeCategory =
        selectedCategoryId === 'all'
            ? null
            : nonEmptyCategories.find((cat) => cat.id === selectedCategoryId) ?? null;

    const visibleItems: HomeCategoryItem[] = activeCategory
        ? activeCategory.items
        : nonEmptyCategories.flatMap((cat) => cat.items).filter((item, idx, arr) => {
            const key = refKey(item.entity.ref);
            return arr.findIndex((other) => refKey(other.entity.ref) === key) === idx;
        }).slice(0, 16);

    const scrollState = useShelfScroll(
        scrollRef,
        status === 'ready' && visibleItems.length > 0,
        `${selectedCategoryId}:${visibleItems.length}`,
    );

    if (status === 'unsupported') return null;
    if ((status === 'empty' || status === 'ready') && nonEmptyCategories.length === 0) return null;

    const scrollByDir = (dir: -1 | 1) => {
        scrollRef.current?.scrollBy({ left: dir * 420, behavior: 'smooth' });
    };

    return (
        <section aria-labelledby={headingId} className="space-y-3">
            <ShelfHeader
                headingId={headingId}
                title={title}
                subtitle={subtitle}
                scrollState={scrollState}
                onScrollLeft={() => scrollByDir(-1)}
                onScrollRight={() => scrollByDir(1)}
            />

            {status === 'ready' && nonEmptyCategories.length > 1 && (
                <div
                    role="tablist"
                    aria-label={`${title} categories`}
                    className="-mx-3 px-3 sm:mx-0 sm:px-0 flex items-center gap-2 overflow-x-auto py-0.5 scrollbar-none"
                >
                    <button
                        type="button"
                        role="tab"
                        aria-selected={!activeCategory}
                        onClick={() => setSelectedCategoryId('all')}
                        className={cn(
                            'h-8 shrink-0 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                            !activeCategory
                                ? 'border-primary bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                                : 'border-[var(--border-strong)] bg-card text-secondary-foreground hover:bg-surface-hover hover:text-foreground',
                        )}
                    >
                        All
                    </button>
                    {nonEmptyCategories.map((category) => {
                        const selected = activeCategory?.id === category.id;
                        return (
                            <button
                                key={category.id}
                                type="button"
                                role="tab"
                                aria-selected={selected}
                                onClick={() => setSelectedCategoryId(category.id)}
                                className={cn(
                                    'h-8 shrink-0 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition-colors focus-visible:outline-2 focus-visible:outline-primary',
                                    selected
                                        ? 'border-primary bg-[var(--brand-soft)] text-[var(--brand-ink)]'
                                        : 'border-[var(--border-strong)] bg-card text-secondary-foreground hover:bg-surface-hover hover:text-foreground',
                                )}
                            >
                                {category.name}
                            </button>
                        );
                    })}
                </div>
            )}

            {status === 'loading' ? (
                <div className="flex gap-3 md:gap-4 overflow-hidden">
                    {Array.from({ length: 5 }).map((_, i) => (
                        <div key={i} className="w-[136px] sm:w-[156px] lg:w-[172px] shrink-0 space-y-2 animate-pulse">
                            <ArtworkPendingPlaceholder className="aspect-square w-full rounded-[14px] border border-border/60" />
                            <div className="h-3.5 w-4/5 rounded bg-surface" />
                            <div className="h-3 w-1/2 rounded bg-surface" />
                        </div>
                    ))}
                </div>
            ) : status === 'error' ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card/70 px-4 py-3 text-xs text-secondary-foreground">
                    <span>{errorMessage || `Could not load ${title.toLowerCase()}.`}</span>
                    <button
                        type="button"
                        onClick={onRetry}
                        className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--border-strong)] bg-card px-3 font-semibold text-foreground hover:bg-surface-hover"
                    >
                        <RefreshCw className="size-3.5" aria-hidden="true" />
                        <span>Retry</span>
                    </button>
                </div>
            ) : (
                <div
                    ref={scrollRef}
                    role="region"
                    aria-labelledby={headingId}
                    className="-mx-3 px-3 sm:-mx-5 sm:px-5 lg:-mx-7 lg:px-7 scroll-px-3 sm:scroll-px-5 lg:scroll-px-7 flex gap-2.5 sm:gap-3.5 md:gap-4 overflow-x-auto overscroll-x-contain pb-1 scrollbar-none snap-x"
                >
                    {visibleItems.map((item) => (
                        <ProviderEntityCard
                            key={refKey(item.entity.ref)}
                            item={item}
                            onSelect={onSelect}
                            onVisibleCover={onHydrateCover}
                        />
                    ))}
                </div>
            )}
        </section>
    );
}
