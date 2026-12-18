export const bundledForegroundResolverEnabled = import.meta.env.VITE_YOUTUBE_JS_RESOLVER !== 'false';
export const signedForegroundResolverConfigured = Boolean(
    import.meta.env.VITE_RESOLVER_MANIFEST_URL && import.meta.env.VITE_RESOLVER_PUBLIC_KEY,
);
