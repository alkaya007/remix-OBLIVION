import '@fontsource/cinzel/600.css';
import '@fontsource/cinzel/700.css';
import '@fontsource/lora/400.css';
import '@fontsource/lora/400-italic.css';
import '@fontsource/lora/500.css';
import '@fontsource/lora/600.css';
import '@fontsource/lora/700.css';
import '@fontsource/plus-jakarta-sans/400.css';
import '@fontsource/plus-jakarta-sans/500.css';
import '@fontsource/plus-jakarta-sans/600.css';
import '@fontsource/plus-jakarta-sans/700.css';
import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { registerSW } from 'virtual:pwa-register';
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { requestPersistentStorage } from './services/db';
import './index.css';

if (typeof window !== 'undefined') {
  void requestPersistentStorage().then((granted) => {
    if (!granted) {
      window.addEventListener(
        'pointerdown',
        () => {
          void requestPersistentStorage();
        },
        { once: true, passive: true }
      );
    }
  });
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  if (import.meta.env.DEV) {
    window.addEventListener(
      'load',
      () => {
        void navigator.serviceWorker
          .register('/sw-dev.js', { scope: '/', updateViaCache: 'none' })
          .catch(() => {});
      },
      { once: true }
    );
  } else {
    registerSW({
      immediate: true
    });
  }
}

function RootApp() {
  const [resetKey, setResetKey] = useState(0);
  return (
    <ErrorBoundary
      variant="fullscreen"
      resetKey={resetKey}
      onReturnToLibrary={() => setResetKey((prev) => prev + 1)}
      onResetSettings={() => setResetKey((prev) => prev + 1)}
    >
      <App key={resetKey} />
    </ErrorBoundary>
  );
}

createRoot(document.getElementById('root')!).render(<RootApp />);
