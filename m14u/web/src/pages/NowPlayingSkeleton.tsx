export function NowPlayingSkeleton() {
    return (
        <section
            aria-label="Now playing"
            aria-busy="true"
            className="relative flex h-full flex-col overflow-hidden bg-[#090a0f] text-foreground"
        >
            <p role="status" className="sr-only">Loading Now Playing…</p>

            <header aria-hidden="true" className="mx-auto flex w-full max-w-7xl shrink-0 items-center justify-between px-4 py-2 sm:px-8 sm:py-3">
                <div className="size-10 rounded-full bg-white/8" />
                <div className="flex flex-col items-center gap-2">
                    <div className="h-3 w-24 rounded bg-white/[0.08]" />
                    <div className="h-2.5 w-32 rounded bg-white/[0.05]" />
                </div>
                <div className="size-10 rounded-full bg-white/[0.08]" />
            </header>

            <div
                aria-hidden="true"
                className="motion-safe:animate-pulse motion-reduce:animate-none mx-auto grid min-h-0 w-full max-w-7xl flex-1 grid-cols-1 items-center gap-6 overflow-y-auto px-4 py-4 sm:px-8 lg:grid-cols-[minmax(340px,440px)_minmax(0,1fr)] lg:gap-8 xl:gap-14"
            >
                <div className="mx-auto aspect-square w-full max-w-[min(100%,380px)] rounded-3xl bg-white/[0.07] ring-1 ring-white/10 lg:max-w-[400px]" />

                <div className="mx-auto flex w-full max-w-xl flex-col gap-6">
                    <div className="space-y-3">
                        <div className="h-7 w-3/4 rounded bg-white/[0.08] sm:h-8" />
                        <div className="h-4 w-1/2 rounded bg-white/[0.06]" />
                        <div className="h-3 w-2/5 rounded bg-white/[0.04]" />
                    </div>

                    <div className="space-y-3">
                        <div className="h-1.5 w-full rounded-full bg-white/[0.08]" />
                        <div className="flex justify-between">
                            <div className="h-3 w-8 rounded bg-white/[0.05]" />
                            <div className="h-3 w-8 rounded bg-white/[0.05]" />
                        </div>
                    </div>

                    <div className="flex items-center justify-center gap-6">
                        <div className="size-10 rounded-full bg-white/[0.06]" />
                        <div className="size-14 rounded-full bg-white/[0.12]" />
                        <div className="size-10 rounded-full bg-white/[0.06]" />
                    </div>
                </div>
            </div>
        </section>
    );
}
