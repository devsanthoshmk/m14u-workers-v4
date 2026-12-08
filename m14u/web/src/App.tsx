import { Activity, lazy, Suspense, useEffect, useState, type ComponentType } from 'react';
import { matchPath, Route, Routes, useLocation } from 'react-router-dom';
import { isNative } from '@/lib/utils/platform';
import { AppShell } from '@/components/layout/AppShell';
import { RouteErrorBoundary, RouteImportError } from '@/components/layout/RouteErrorBoundary';
import { HomeScrollContainer, RouteScrollContainer } from '@/components/layout/RouteScroll';
import { NowPlayingSkeleton } from '@/pages/NowPlayingSkeleton';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function lazyRoute<T extends ComponentType<any>>(
  importer: () => Promise<{ default: T }>,
) {
  return lazy<T>(() =>
    importer().catch((err: unknown) => {
      throw new RouteImportError(err);
    }),
  );
}

const HomePage = lazyRoute(() =>
  import('@/pages/HomePage').then((module) => ({ default: module.HomePage })),
);
const SearchPage = lazyRoute(() =>
  import('@/pages/SearchPage').then((module) => ({ default: module.SearchPage })),
);
const FavoritesPage = lazyRoute(() =>
  import('@/pages/FavoritesPage').then((module) => ({ default: module.FavoritesPage })),
);
const NowPlayingPage = lazyRoute(() =>
  import('@/pages/NowPlayingPage').then((module) => ({ default: module.NowPlayingPage })),
);
const QueuePage = lazyRoute(() =>
  import('@/pages/QueuePage').then((module) => ({ default: module.QueuePage })),
);
const NotFoundPage = lazyRoute(() =>
  import('@/pages/NotFoundPage').then((module) => ({ default: module.NotFoundPage })),
);

function RoutePageFallback() {
  return (
    <div className="flex h-full min-h-[200px] w-full items-center justify-center p-6 text-sm text-muted-foreground">
      Loading…
    </div>
  );
}

function App() {
  const location = useLocation();
  const isHome = matchPath('/', location.pathname) !== null;
  const [hasVisitedHome, setHasVisitedHome] = useState(isHome);

  if (isHome && !hasVisitedHome) {
    setHasVisitedHome(true);
  }

  useEffect(() => {
    if (isNative()) {
      void import('@/lib/modules/liveResolver').then(({ checkForLiveResolverUpdate }) => {
        checkForLiveResolverUpdate();
      });
    }
  }, []);

  return (
    <AppShell>
      {hasVisitedHome && (
        <Activity mode={isHome ? 'visible' : 'hidden'} name="home">
          <HomeScrollContainer active={isHome}>
            <RouteErrorBoundary>
              <Suspense fallback={<RoutePageFallback />}>
                <HomePage isActive={isHome} />
              </Suspense>
            </RouteErrorBoundary>
          </HomeScrollContainer>
        </Activity>
      )}

      {!isHome && (
        <RouteErrorBoundary key={location.pathname}>
          <RouteScrollContainer>
            <Suspense fallback={<RoutePageFallback />}>
              <Routes>
                <Route path="/search" element={<SearchPage />} />
                <Route path="/favorites" element={<FavoritesPage />} />
                <Route
                  path="/now-playing"
                  element={
                    <Suspense fallback={<NowPlayingSkeleton />}>
                      <NowPlayingPage />
                    </Suspense>
                  }
                />
                <Route path="/queue" element={<QueuePage />} />
                <Route path="*" element={<NotFoundPage />} />
              </Routes>
            </Suspense>
          </RouteScrollContainer>
        </RouteErrorBoundary>
      )}
    </AppShell>
  );
}

export default App;
