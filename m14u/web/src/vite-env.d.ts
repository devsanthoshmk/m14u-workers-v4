/// <reference types="vite/client" />

interface ImportMetaEnv {
    readonly VITE_JIOSAAVN_API_URL?: string;
    readonly VITE_JIOSAAVN_FALLBACK_URL?: string;
    readonly VITE_JIOSAAVN_DISCOVERY?: string;
    readonly VITE_JIOSAAVN_VERCEL_COMMIT?: string;
    readonly VITE_JIOSAAVN_RENDER_COMMIT?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
