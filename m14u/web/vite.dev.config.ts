import { defineConfig, mergeConfig } from 'vite';
import baseConfig from './vite.config';
import { localServices } from './src/backend/localServices.mjs';

export default defineConfig(({ command, isPreview }) =>
  mergeConfig(baseConfig, command === 'serve' && !isPreview
    ? { define: { 'import.meta.env.M14U_LOCAL_SERVICES': JSON.stringify(localServices) } }
    : {}),
);
