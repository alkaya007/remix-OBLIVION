const APP_SHELL_CACHE = 'oblivion-app-shell-v2';
const CORE_SHELL_URLS = ['/', '/index.html', '/manifest.json'];
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|json)$/i;
const PRIMARY_BUNDLE_EXT_RE = /\.(?:js|mjs|css)$/i;
const ASSET_TAG_RE = /<(?:script|link)\b[^>]*(?:src|href)=["'](\/assets\/[^"']+|\/registerSW\.js)["'][^>]*>/gi;
const INJECTED_MANIFEST = self.__WB_MANIFEST || [];

async function cloneCleanResponse(response) {
  if (!response || !response.ok) return null;
  if (!response.redirected) {
    return response.clone();
  }
  const body = await response.clone().arrayBuffer();
  const headers = new Headers(response.headers);
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

async function fetchAndCacheSingle(cache, rawUrl) {
  const response = await fetch(new Request(rawUrl, { cache: 'reload' }));
  if (!response || !response.ok) {
    throw new Error(`HTTP ${response ? response.status : 0} for ${rawUrl}`);
  }
  const clean = await cloneCleanResponse(response);
  if (clean) {
    await cache.put(rawUrl, clean);
  }
  return response;
}

function extractAssetUrlsFromHtml(htmlText) {
  const urls = new Set();
  if (htmlText) {
    let match;
    ASSET_TAG_RE.lastIndex = 0;
    while ((match = ASSET_TAG_RE.exec(htmlText)) !== null) {
      const assetUrl = match[1];
      if (assetUrl && assetUrl.startsWith('/')) {
        urls.add(assetUrl);
      }
    }
  }
  for (const entry of INJECTED_MANIFEST) {
    const rawUrl = typeof entry === 'string' ? entry : entry && entry.url;
    if (!rawUrl) continue;
    const cleanPath = rawUrl.split('?')[0].replace(/^\.\//, '');
    const normalized = cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
    if (
      PRIMARY_BUNDLE_EXT_RE.test(normalized) ||
      normalized === '/icon-192.png' ||
      normalized === '/icon-512.png'
    ) {
      urls.add(normalized);
    }
  }
  return Array.from(urls);
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(APP_SHELL_CACHE);

        // Kritik dosyaları atomik olmayan şekilde ayrı ayrı önbelleğe al (cache.addAll kullanma)
        const results = await Promise.allSettled(
          CORE_SHELL_URLS.map((url) => fetchAndCacheSingle(cache, url))
        );

        // /index.html başarıyla çekildiyse içindeki /assets/* JS ve CSS paketlerini ayıklayıp önbelleğe ekle
        const htmlResult = results[1];
        const rootResult = results[0];
        const htmlResponse =
          htmlResult && htmlResult.status === 'fulfilled'
            ? htmlResult.value
            : rootResult && rootResult.status === 'fulfilled'
              ? rootResult.value
              : null;

        let htmlText = '';
        if (htmlResponse) {
          try {
            htmlText = await htmlResponse.clone().text();
          } catch {
            htmlText = '';
          }
        }

        const assetUrls = extractAssetUrlsFromHtml(htmlText);
        if (assetUrls.length > 0) {
          await Promise.allSettled(
            assetUrls.map((assetUrl) => fetchAndCacheSingle(cache, assetUrl))
          );
        }
      } catch {
        // Kurulum hata toleranslı tamamlanır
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
        await Promise.allSettled(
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

  // Dış kaynak, /api/*, Vite dev yolları ve SW betiklerine kesinlikle dokunma
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/@')) return;
  if (url.pathname === '/sw.js' || url.pathname === '/sw-dev.js') return;

  const acceptHeader = request.headers ? request.headers.get('accept') || '' : '';
  const isHtmlNavigation =
    request.mode === 'navigate' || acceptHeader.includes('text/html');

  // 1) Sayfa gezinmesi / HTML açılışı: Network-First + ignoreSearch:true Cache Fallback
  if (isHtmlNavigation) {
    event.respondWith(
      (async () => {
        try {
          const networkResponse = await fetch(request);
          if (networkResponse && networkResponse.ok) {
            try {
              const cache = await caches.open(APP_SHELL_CACHE);
              const cleanForReq = await cloneCleanResponse(networkResponse);
              const cleanForIndex = await cloneCleanResponse(networkResponse);
              const cleanForRoot = await cloneCleanResponse(networkResponse);
              if (cleanForReq) await cache.put(request, cleanForReq);
              if (cleanForIndex) await cache.put('/index.html', cleanForIndex);
              if (cleanForRoot) await cache.put('/', cleanForRoot);
            } catch {
              // Kota hatalarını sessizce yoksay
            }
          }
          return networkResponse;
        } catch {
          const cachedFallback =
            (await caches.match(request, { ignoreSearch: true })) ||
            (await caches.match('/index.html', { ignoreSearch: true })) ||
            (await caches.match('/', { ignoreSearch: true }));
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

  // 2) Statik arayüz dosyaları (/assets/*, JS, CSS, ikonlar, fontlar, manifest):
  //    ignoreSearch:true ile önbellekten anında döndür + arka planda güncelle
  const isStaticUiAsset =
    url.pathname.startsWith('/assets/') || STATIC_ASSET_EXT_RE.test(url.pathname);
  if (!isStaticUiAsset) return;

  event.respondWith(
    (async () => {
      const cachedResponse =
        (await caches.match(request, { ignoreSearch: true })) ||
        (await caches.match(url.pathname, { ignoreSearch: true }));

      const networkFetchPromise = fetch(request)
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            try {
              const cache = await caches.open(APP_SHELL_CACHE);
              const clean = await cloneCleanResponse(networkResponse);
              if (clean) {
                await cache.put(request, clean);
              }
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
