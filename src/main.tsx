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
import App from './App.tsx';
import { ErrorBoundary } from './components/ErrorBoundary.tsx';
import { requestPersistentStorage } from './services/db';
import './utils/theme';
import './index.css';

const PRELOAD_RELOAD_GUARD_KEY = 'oblivion_vite_preload_reload_at';
const PRELOAD_RELOAD_COOLDOWN_MS = 30_000;

if (typeof window !== 'undefined') {
  window.addEventListener('vite:preloadError', (event) => {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      event.preventDefault();
      return;
    }
    try {
      const lastReloadAt = Number(
        window.sessionStorage.getItem(PRELOAD_RELOAD_GUARD_KEY) || '0'
      );
      if (
        Number.isFinite(lastReloadAt) &&
        Date.now() - lastReloadAt < PRELOAD_RELOAD_COOLDOWN_MS
      ) {
        return;
      }
      window.sessionStorage.setItem(PRELOAD_RELOAD_GUARD_KEY, String(Date.now()));
    } catch {
      return;
    }
    event.preventDefault();
    window.location.reload();
  });

  void requestPersistentStorage()
    .then((granted) => {
      if (!granted) {
        window.addEventListener(
          'pointerdown',
          () => {
            void requestPersistentStorage().catch(() => false);
          },
          { once: true, passive: true }
        );
      }
    })
    .catch(() => false);
}

if (typeof window !== 'undefined' && 'serviceWorker' in navigator) {
  const syncLiveShellAssetsToSw = () => {
    if (navigator.onLine === false) return;
    try {
      const urls = new Set<string>(['/', '/index.html', '/manifest.json']);
      document.querySelectorAll<HTMLScriptElement>('script[src]').forEach((el) => {
        const src = el.getAttribute('src');
        if (src) urls.add(src);
      });
      document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"][href]').forEach((el) => {
        const href = el.getAttribute('href');
        if (href) urls.add(href);
      });
      void navigator.serviceWorker.ready
        .then((reg) => {
          const worker = reg.active || navigator.serviceWorker.controller;
          worker?.postMessage({
            type: 'OBLIVION_ENSURE_APP_SHELL',
            urls: Array.from(urls)
          });
        })
        .catch(() => {});
    } catch {
      // Non-fatal
    }
  };

  const registerAppShellSw = () => {
    void navigator.serviceWorker
      .register('/sw.js', { scope: '/', updateViaCache: 'none' })
      .then((reg) => {
        (window as unknown as { __oblivionSwRegisterError?: string | null }).__oblivionSwRegisterError = null;
        if (navigator.onLine !== false) {
          void reg.update().catch(() => {});
          syncLiveShellAssetsToSw();
        }
      })
      .catch((err: unknown) => {
        const reason =
          err instanceof Error && err.message
            ? err.message
            : typeof err === 'string' && err
              ? err
              : 'Kayıt başarısız';
        (window as unknown as { __oblivionSwRegisterError?: string | null }).__oblivionSwRegisterError = reason;
      });
  };

  navigator.serviceWorker.addEventListener('controllerchange', syncLiveShellAssetsToSw);

  if (document.readyState === 'complete') {
    registerAppShellSw();
  } else {
    window.addEventListener('load', registerAppShellSw, { once: true });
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

const rootEl = document.getElementById('root');
if (rootEl) {
  const bootWin = window as unknown as {
    __OBLIVION_BOOTED__?: boolean;
    __oblivionAppMounted?: boolean;
    __oblivionDisableBootErrorHandler?: () => void;
  };
  bootWin.__OBLIVION_BOOTED__ = true;
  bootWin.__oblivionAppMounted = true;
  bootWin.__oblivionDisableBootErrorHandler?.();
  rootEl.querySelectorAll('[data-oblivion-boot-error="1"]').forEach((el) => el.remove());
  createRoot(rootEl).render(<RootApp />);
}
