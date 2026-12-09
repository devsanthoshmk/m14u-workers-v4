import { Component, type ErrorInfo, type ReactNode } from 'react';
import { RefreshCw, AlertTriangle } from 'lucide-react';

export class RouteImportError extends Error {
    override readonly cause: unknown;

    constructor(cause: unknown) {
        super(cause instanceof Error ? cause.message : 'Failed to load page module');
        this.name = 'RouteImportError';
        this.cause = cause;
    }
}

function isRouteChunkError(error: Error): boolean {
    if (error instanceof RouteImportError) return true;
    const msg = error.message || '';
    return (
        error.name === 'ChunkLoadError' ||
        msg.includes('Failed to fetch dynamically imported module') ||
        msg.includes('Importing a module script failed') ||
        msg.includes('error loading dynamically imported module')
    );
}

interface RouteErrorBoundaryProps {
    children: ReactNode;
}

interface RouteErrorBoundaryState {
    error: Error | null;
}

export class RouteErrorBoundary extends Component<RouteErrorBoundaryProps, RouteErrorBoundaryState> {
    state: RouteErrorBoundaryState = { error: null };

    static getDerivedStateFromError(error: Error): RouteErrorBoundaryState {
        return { error };
    }

    componentDidCatch(error: Error, info: ErrorInfo): void {
        console.error('[RouteErrorBoundary]', error, info.componentStack);
    }

    private handleRetry = () => {
        if (this.state.error && isRouteChunkError(this.state.error)) {
            window.location.reload();
            return;
        }
        this.setState({ error: null });
    };

    render() {
        const { error } = this.state;
        if (!error) return this.props.children;

        const isChunkFailure = isRouteChunkError(error);

        return (
            <div className="flex h-full min-h-[240px] w-full items-center justify-center p-6">
                <div className="w-full max-w-md rounded-2xl border border-border bg-surface p-6 text-center space-y-4">
                    <div className="mx-auto flex size-12 items-center justify-center rounded-full bg-amber-500/12 text-amber-700 dark:text-amber-300">
                        <AlertTriangle className="size-6" aria-hidden="true" />
                    </div>
                    <div className="space-y-1.5">
                        <h2 className="font-heading text-lg font-bold text-foreground">
                            {isChunkFailure ? 'Page failed to load' : 'Something went wrong'}
                        </h2>
                        <p className="text-sm text-muted-foreground">
                            {isChunkFailure
                                ? 'A newer app version may be available or the connection dropped. Reload to load this page.'
                                : 'This view hit an unexpected error. Playback and navigation are still available.'}
                        </p>
                    </div>
                    <button
                        type="button"
                        onClick={this.handleRetry}
                        className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground hover:bg-primary/90 transition-colors"
                    >
                        <RefreshCw className="size-4" aria-hidden="true" />
                        {isChunkFailure ? 'Reload' : 'Try again'}
                    </button>
                </div>
            </div>
        );
    }
}
