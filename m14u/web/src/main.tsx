import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import './index.css';
import App from './App';
import { initializePlayback } from './playbackRuntime';
import { configureStreamRuntime } from '@/lib/modules/getStreamData';
import { isNative } from '@/lib/utils/platform';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import { initializeSaavnFallback } from '@/services/jiosaavn/saavnFallbackRuntime';
import { registerConsoleAPI } from '@/lib/testing';

initializeSaavnFallback(isNative);
if (isNative()) {
  configureStreamRuntime({
    allowSaavnFallback: () => useSaavnFallbackStore.getState().enabled,
    resolveYouTube: async (id, signal) => {
      const { resolveAndroidForeground } = await import('@/lib/modules/resolver/androidForeground');
      return resolveAndroidForeground(id, signal);
    },
  });
}

void initializePlayback().then(() => {
  registerConsoleAPI();

  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <BrowserRouter>
        <App />
      </BrowserRouter>
    </StrictMode>,
  );
});
