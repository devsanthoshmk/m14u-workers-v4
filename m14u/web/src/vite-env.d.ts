/// <reference types="vite/client" />

interface ImportMetaEnv {
    readonly M14U_LOCAL_SERVICES?: typeof import('./backend/localServices.mjs').localServices;
    readonly VITE_JIOSAAVN_API_URL?: string;
    readonly VITE_JIOSAAVN_FALLBACK_URL?: string;
    readonly VITE_JIOSAAVN_DISCOVERY?: string;
    readonly VITE_JIOSAAVN_VERCEL_COMMIT?: string;
    readonly VITE_JIOSAAVN_WORKER_URL?: string;
}

interface ImportMeta {
    readonly env: ImportMetaEnv;
}
