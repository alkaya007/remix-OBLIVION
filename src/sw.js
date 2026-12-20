const APP_SHELL_CACHE = 'oblivion-app-shell-v1';
const CORE_SHELL_URLS = ['/', '/index.html', '/manifest.json'];
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|json)$/i;
const PRIMARY_BUNDLE_EXT_RE = /\.(?:js|mjs|css)$/i;
const INJECTED_MANIFEST = self.__WB_MANIFEST || [];

function collectInitialShellUrls() {
  const urls = new Set(CORE_SHELL_URLS);
  for (const entry of INJECTED_MANIFEST) {
    const rawUrl = typeof entry === 'string' ? entry : entry && entry.url;
    if (!rawUrl) continue;
    const cleanPath = rawUrl.split('?')[0].replace(/^\.\//, '');
    const normalized = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
    if (
      PRIMARY_BUNDLE_EXT_RE.test(normalized) ||
      normalized === '/icon-192.png' ||
      normalized === '/icon-512.png' ||
      normalized === '/manifest.json'
    ) {
      urls.add(normalized);
    }
  }
  return Array.from(urls);
}

async function safeCacheUrl(cache, rawUrl) {
  try {
    const request = new Request(rawUrl, { cache: 'reload' });
    const response = await fetch(request);
    if (response && response.ok && response.type === 'basic') {
      await cache.put(rawUrl, response.clone());
    }
  } catch {
    // Tek bir dosya başarısız olsa bile SW kurulumu asla kırılmasın
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(APP_SHELL_CACHE);
        const shellUrls = collectInitialShellUrls();
        await Promise.all(shellUrls.map((url) => safeCacheUrl(cache, url)));
      } catch {
        // Kurulum hata toleranslı devam etsin
      }
      await self.skipWaiting();
    })()
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const keys = await caches.keys();
        await Promise.all(
          keys
            .filter((key) => key.startsWith('oblivion-app-shell-') && key !== APP_SHELL_CACHE)
            .map((key) => caches.delete(key))
        );
      } catch {
        // Önbellek temizleme hatası aktivasyonu durdurmasın
      }
      await self.clients.claim();
    })()
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (!request || request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Dış kaynak, /api/*, Vite dev yolları ve SW betiklerine dokunma
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/@')) return;
  if (url.pathname === '/sw.js' || url.pathname === '/sw-dev.js') return;

  // 1) Sayfa gezinmesi (uçak modunda sıfırdan açılış / SPA yönlendirme): Network-First + Cache Fallback
  if (request.mode === 'navigate') {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
            try {
              await cache.put(request, networkResponse.clone());
              await cache.put('/index.html', networkResponse.clone());
              if (url.pathname === '/') {
                await cache.put('/', networkResponse.clone());
              }
            } catch {
              // Kota veya depolama hatalarını sessizce yoksay
            }
          }
          return networkResponse;
        } catch {
          const cachedFallback =
            (await cache.match(request, { ignoreSearch: true })) ||
            (await cache.match('/index.html')) ||
            (await cache.match('/'));
          if (cachedFallback) {
            return cachedFallback;
          }
          return new Response('Çevrimdışı uygulama kabuğu önbellekte bulunamadı.', {
            status: 503,
            statusText: 'Offline',
            headers: { 'Content-Type': 'text/plain; charset=utf-8' }
          });
        }
      })()
    );
    return;
  }

  // 2) Statik arayüz dosyaları (/assets/*, JS, CSS, ikonlar, fontlar, manifest): Stale-While-Revalidate
  const isStaticUiAsset =
    url.pathname.startsWith('/assets/') || STATIC_ASSET_EXT_RE.test(url.pathname);
  if (!isStaticUiAsset) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      const cachedResponse = await cache.match(request);

      const networkFetchPromise = fetch(request)
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.ok && networkResponse.type === 'basic') {
            try {
              await cache.put(request, networkResponse.clone());
            } catch {
              // Kota hatalarını sessizce yoksay
            }
          }
          return networkResponse;
        })
        .catch(() => null);

      if (cachedResponse) {
        event.waitUntil(networkFetchPromise);
        return cachedResponse;
      }

      const networkResponse = await networkFetchPromise;
      if (networkResponse) {
        return networkResponse;
      }

      return new Response('', { status: 504, statusText: 'Offline' });
    })()
  );
});

function dispatchTtsControlCommand(command) {
  const commandId = `${Date.now()}_${Math.random().toString(36).slice(2, 9)}`;
  const payload = { type: 'OBLIVION_TTS_COMMAND', command, commandId };

  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('oblivion-tts-controls');
      channel.postMessage(payload);
      channel.close();
    }
  } catch {
    // Ignore BroadcastChannel errors
  }

  return self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clientList) => {
      for (const client of clientList) {
        try {
          client.postMessage(payload);
        } catch {
          // Ignore individual client errors
        }
      }
      return clientList;
    });
}

self.addEventListener('notificationclick', (event) => {
  const notification = event.notification;
  const action = event.action || '';

  if (notification && notification.tag === 'oblivion-tts-panel') {
    if (
      action === 'prev' ||
      action === 'toggle' ||
      action === 'next' ||
      action === 'stop' ||
      action === 'continue_wake_check'
    ) {
      if (action === 'stop') {
        notification.close();
      }
      event.waitUntil(
        dispatchTtsControlCommand(action).then((clientList) => {
          if (!clientList || clientList.length === 0) {
            notification.close();
          }
          return clientList;
        })
      );
      return;
    }

    event.waitUntil(
      dispatchTtsControlCommand('focus').then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) {
            return client.focus();
          }
        }
        if (self.clients.openWindow) {
          return self.clients.openWindow('/');
        }
        return undefined;
      })
    );
    return;
  }

  if (notification && notification.tag === 'oblivion-download-progress') {
    event.waitUntil(
      self.clients
        .matchAll({ type: 'window', includeUncontrolled: true })
        .then((clientList) => {
          for (const client of clientList) {
            if ('focus' in client) {
              return client.focus();
            }
          }
          if (self.clients.openWindow) {
            return self.clients.openWindow('/');
          }
          return undefined;
        })
    );
  }
});
