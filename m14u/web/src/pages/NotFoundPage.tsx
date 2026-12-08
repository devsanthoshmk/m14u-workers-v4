/**
 * NotFoundPage — Friendly 404.
 */

import { useNavigate } from 'react-router-dom';
import { Home } from 'lucide-react';
import { BrandLogo } from '@/components/BrandLogo';
import { useRestoreRouteScroll } from '@/lib/utils/routeScrollState';

export function NotFoundPage() {
    useRestoreRouteScroll(true);
    const navigate = useNavigate();

    return (
        <div className="flex items-center justify-center h-full px-4">
            <div className="text-center space-y-4 animate-fade-in">
                <div className="flex justify-center">
                    <div className="flex h-20 w-20 items-center justify-center rounded-2xl bg-surface">
                        <BrandLogo className="size-12" alt="M14U" />
                    </div>
                </div>
                <h1 className="text-4xl font-bold font-heading">404</h1>
                <p className="text-muted-foreground">This page doesn't exist</p>
                <button
                    onClick={() => navigate('/')}
                    className="inline-flex items-center gap-2 px-6 py-3 rounded-xl bg-primary text-primary-foreground font-semibold hover:bg-primary/90 transition-all"
                >
                    <Home className="h-4 w-4" />
                    Go Home
                </button>
            </div>
        </div>
    );
}
