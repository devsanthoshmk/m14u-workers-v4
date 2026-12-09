/** Desktop navigation and the listener's locally saved music. */
import { useState } from 'react';
import { NavLink } from 'react-router-dom';
import { Home, Compass, Library, ListMusic, History, Settings, Heart } from 'lucide-react';
import { MobileAppPromo } from '@/components/MobileAppPromo';
import { CollectionArtwork } from '@/components/home/CollectionArtwork';
import { cn } from '@/lib/utils';
import { useCatalogStore } from '@/stores/catalogStore';
import { useUIStore, type SavedLibraryTarget } from '@/stores/uiStore';
import { useSavedLibrary } from '@/hooks/useSavedLibrary';
import { refKey, type SavedRef } from '@/services/music';

const NAV_ITEMS = [
    { to: '/', icon: Home, label: 'Home' },
    { to: '/search', icon: Compass, label: 'Explore' },
    { to: '/favorites', icon: Library, label: 'Library' },
    { to: '/queue', icon: ListMusic, label: 'Queue' },
] as const;
const rowClass = 'flex h-10 w-full items-center gap-3 rounded-lg border px-3 text-left text-[14px] transition-colors focus-visible:outline-2 focus-visible:outline-primary';
const inactiveClass = 'border-transparent font-medium text-secondary-foreground hover:bg-surface-hover hover:text-foreground';
const activeClass = 'border-primary/25 bg-[var(--brand-soft)] font-semibold text-[var(--brand-ink)]';
const groups: { kind: SavedRef['kind']; title: string; empty: string }[] = [
    { kind: 'playlist', title: 'Saved playlists', empty: 'Save playlists you want to revisit.' },
    { kind: 'album', title: 'Albums', empty: 'Keep favorite albums here.' },
    { kind: 'artist', title: 'Artists', empty: 'Save artists you love.' },
];

export function Sidebar({ onSelect, onExplore, active = true }: {
    onSelect: (target: SavedLibraryTarget) => void;
    onExplore: () => void;
    active?: boolean;
}) {
    const [visibleCount, setVisibleCount] = useState(12);
    const library = useSavedLibrary({ active, visibleCount });
    const historyOpen = useUIStore(state => state.isHistoryOpen);
    const settingsOpen = useCatalogStore(state => state.dialog === 'settings');
    const empty = (copy: string) => (
        <p className="px-1 text-xs leading-relaxed text-muted-foreground">
            {copy} <button type="button" onClick={onExplore} className="font-semibold text-primary hover:underline focus-visible:outline-2 focus-visible:outline-primary">Explore</button>
        </p>
    );
    return (
        <aside className="flex h-full w-full min-w-0 flex-col gap-4 overflow-y-auto bg-background px-3.5 py-4 scrollbar-thin">
            <nav aria-label="App sections" className="flex flex-col gap-1.5">
                {NAV_ITEMS.map(({ to, icon: Icon, label }) => (
                    <NavLink key={to} to={to} end={to === '/'} className={({ isActive }) => cn(rowClass, isActive ? activeClass : inactiveClass)}>
                        <Icon className="size-[18px] shrink-0" aria-hidden="true" /><span>{label}</span>
                    </NavLink>
                ))}
                <button type="button" aria-pressed={historyOpen} onClick={() => useUIStore.getState().toggleHistory()} className={cn(rowClass, historyOpen ? activeClass : inactiveClass)}>
                    <History className="size-[18px] shrink-0" aria-hidden="true" /><span>History</span>
                </button>
                <button type="button" aria-pressed={settingsOpen} onClick={() => useCatalogStore.getState().openSettings()} className={cn(rowClass, settingsOpen ? activeClass : inactiveClass)}>
                    <Settings className="size-[18px] shrink-0" aria-hidden="true" /><span>Settings</span>
                </button>
            </nav>
            <div className="h-px shrink-0 bg-border/45" aria-hidden="true" />
            <NavLink to="/favorites" className="flex items-center gap-2.5 rounded-lg px-1 py-1.5 text-[13px] font-semibold text-secondary-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-primary">
                <Heart className="size-4 text-primary" aria-hidden="true" />Liked songs
            </NavLink>
            {library.status === 'loading' && <p role="status" className="px-1 text-xs text-muted-foreground">Loading saved music…</p>}
            {library.error && <p role="alert" className="px-1 text-xs text-muted-foreground">{library.error}</p>}
            {library.status === 'ready' && <>
                <section aria-label="Your playlists" className="space-y-2">
                    <h2 className="px-1 font-heading text-[13px] font-semibold text-secondary-foreground">Your playlists</h2>
                    {library.playlists.length === 0 ? empty('Create a playlist from collection details.') : library.playlists.map(playlist => (
                        <button key={playlist.id} type="button" onClick={() => onSelect({ kind: 'local', id: playlist.id })} className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary">
                            <span className="size-9 shrink-0 overflow-hidden rounded-lg"><CollectionArtwork cover={playlist.cover} seed={playlist.id} /></span>
                            <span className="min-w-0"><span className="block truncate text-[13px] font-semibold">{playlist.name}</span><span className="block text-[11px] text-muted-foreground">{playlist.entries.length} tracks</span></span>
                        </button>
                    ))}
                </section>
                {groups.map(group => {
                    const saved = library.saved.filter(ref => ref.kind === group.kind);
                    const visible = library.saved.slice(0, visibleCount).filter(ref => ref.kind === group.kind);
                    return <section key={group.kind} aria-label={group.title} className="space-y-2">
                        <h2 className="px-1 font-heading text-[13px] font-semibold text-secondary-foreground">{group.title}</h2>
                        {saved.length === 0 ? empty(group.empty) : visible.map(ref => {
                            const entry = library.entries.find(item => refKey(item.ref) === refKey(ref));
                            const detail = entry?.result.ok ? entry.result.data : null;
                            const name = detail?.entity.name || `${group.kind === 'artist' ? 'Artist' : group.kind === 'album' ? 'Album' : 'Playlist'} ${ref.id}`;
                            return <button key={refKey(ref)} type="button" onClick={() => onSelect({ kind: 'provider', ref })} title={name} className="flex w-full items-center gap-2.5 rounded-lg p-1.5 text-left hover:bg-surface-hover focus-visible:outline-2 focus-visible:outline-primary">
                                <span className="size-9 shrink-0 overflow-hidden rounded-lg"><CollectionArtwork cover={detail?.cover ?? null} seed={refKey(ref)} shapeHint={ref.kind === 'artist' ? 'round' : 'square'} /></span>
                                <span className="min-w-0"><span className="block truncate text-[13px] font-semibold">{name}</span><span className="block text-[11px] text-muted-foreground">{entry && !entry.result.ok ? 'Details unavailable' : ref.provider === 'jiosaavn' ? 'JioSaavn' : 'YouTube'}</span></span>
                            </button>;
                        })}
                        {visible.length < saved.length && <p className="px-1 text-xs text-muted-foreground">{saved.length - visible.length} more saved</p>}
                    </section>;
                })}
                {visibleCount < library.saved.length && <button type="button" onClick={() => setVisibleCount(count => count + 12)} className="px-1 text-left text-xs font-semibold text-primary hover:underline">Show more saved music</button>}
            </>}
            <div className="flex-1" />
            <MobileAppPromo variant="sidebar" title="M14U Mobile App" />
            <div className="px-1 text-[11px] text-muted-foreground">M14U · {new Date().getFullYear()}</div>
        </aside>
    );
}
