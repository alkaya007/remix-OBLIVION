const APP_SHELL_CACHE = 'oblivion-app-shell-v3';
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|json)$/i;
const HTML_LOCAL_URL_RE = /(?:src|href)=["']((?:\/|\.\.?\/)[^"'#?]+(?:\?[^"'#]*)?)["']/gi;
const NAV_FETCH_TIMEOUT_MS = 4500;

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

async function fetchSingle(rawUrl) {
  const response = await fetch(new Request(rawUrl, { cache: 'reload' }));
  if (!response || !response.ok) {
    throw new Error(`HTTP ${response ? response.status : 0} for ${rawUrl}`);
  }
  return response;
}

async function fetchAndStoreSingle(cache, rawUrl) {
  const response = await fetchSingle(rawUrl);
  const clean = await cloneCleanResponse(response);
  if (clean) {
    await cache.put(rawUrl, clean);
  }
  return response;
}

function normalizeLocalAssetUrl(rawHref) {
  if (!rawHref) return null;
  try {
    const resolved = new URL(rawHref, self.location.origin);
    if (resolved.origin !== self.location.origin) return null;
    if (resolved.pathname.startsWith('/api/')) return null;
    if (resolved.pathname.startsWith('/@')) return null;
    if (resolved.pathname.startsWith('/src/')) return null;
    if (resolved.pathname.startsWith('/node_modules/')) return null;
    if (resolved.pathname === '/sw.js' || resolved.pathname === '/sw-dev.js') return null;
    if (
      resolved.pathname.startsWith('/assets/') ||
      STATIC_ASSET_EXT_RE.test(resolved.pathname)
    ) {
      return resolved.pathname;
    }
  } catch {
    return null;
  }
  return null;
}

function extractStaticUrlsFromHtml(htmlText) {
  const urls = new Set([
    '/manifest.json',
    '/icon-192.png',
    '/icon-512.png',
    '/favicon.ico',
    '/favicon.png',
    '/apple-touch-icon.png'
  ]);
  if (!htmlText) return Array.from(urls);

  HTML_LOCAL_URL_RE.lastIndex = 0;
  let match;
  while ((match = HTML_LOCAL_URL_RE.exec(htmlText)) !== null) {
    const normalized = normalizeLocalAssetUrl(match[1]);
    if (normalized) {
      urls.add(normalized);
    }
  }
  return Array.from(urls);
}

async function fetchWithTimeout(request, timeoutMs) {
  if (typeof AbortController === 'undefined') {
    return fetch(request);
  }
  const controller = new AbortController();
  const timerId = setTimeout(() => {
    try {
      controller.abort();
    } catch {
      // Ignore abort errors
    }
  }, timeoutMs);
  try {
    return await fetch(request, { signal: controller.signal });
  } finally {
    clearTimeout(timerId);
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(APP_SHELL_CACHE);

        // 1) '/', '/index.html' ve '/manifest.json' dosyalarını atomik olmayan şekilde ayrı ayrı çek
        const [rootRes, indexRes, manifestRes] = await Promise.allSettled([
          fetchSingle('/'),
          fetchSingle('/index.html'),
          fetchAndStoreSingle(cache, '/manifest.json')
        ]);

        let startUrlPath = '/';
        if (manifestRes.status === 'fulfilled' && manifestRes.value) {
          try {
            const manifestJson = await manifestRes.value.clone().json();
            if (manifestJson && typeof manifestJson.start_url === 'string') {
              const parsedStart = new URL(manifestJson.start_url, self.location.origin);
              if (parsedStart.origin === self.location.origin) {
                startUrlPath = parsedStart.pathname + parsedStart.search;
              }
            }
          } catch {
            // Manifest parse hatasını sessizce yoksay
          }
        }

        const primaryHtmlResponse =
          indexRes.status === 'fulfilled'
            ? indexRes.value
            : rootRes.status === 'fulfilled'
              ? rootRes.value
              : null;

        if (primaryHtmlResponse) {
          const htmlKeys = new Set(['/', '/index.html', startUrlPath]);
          await Promise.allSettled(
            Array.from(htmlKeys).map(async (key) => {
              const clean = await cloneCleanResponse(primaryHtmlResponse);
              if (clean) {
                await cache.put(key, clean);
              }
            })
          );

          // 2) HTML içindeki tüm yerel JS/CSS/ikon/manifest varlıklarını regex ile bulup tek tek önbellekle
          try {
            const htmlText = await primaryHtmlResponse.clone().text();
            const assetUrls = extractStaticUrlsFromHtml(htmlText);
            if (assetUrls.length > 0) {
              await Promise.allSettled(
                assetUrls.map((assetUrl) => fetchAndStoreSingle(cache, assetUrl))
              );
            }
          } catch {
            // HTML ayrıştırma hatası SW kurulumunu bozmasın
          }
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
            .filter(
              (key) =>
                (key.startsWith('oblivion-app-shell-') && key !== APP_SHELL_CACHE) ||
                key.startsWith('workbox-')
            )
            .map((key) => caches.delete(key))
        );
      } catch {
        // Eski önbellek temizleme hatası aktivasyonu durdurmasın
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

  // Dış kaynak, /api/*, Vite dev yolları ve /sw.js isteklerine kesinlikle dokunma
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/@')) return;
  if (url.pathname.startsWith('/node_modules/')) return;
  if (url.pathname.startsWith('/src/')) return;
  if (url.pathname === '/sw.js' || url.pathname === '/sw-dev.js') return;

  const acceptHeader = request.headers ? request.headers.get('accept') || '' : '';
  const isHtmlNavigation =
    request.mode === 'navigate' || acceptHeader.includes('text/html');

  // 1) Sayfa gezinmesi / soğuk başlangıç: Network-First (zaman aşımlı) + APP_SHELL_CACHE fallback
  if (isHtmlNavigation) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        try {
          const networkResponse = await fetchWithTimeout(request, NAV_FETCH_TIMEOUT_MS);
          if (networkResponse && networkResponse.ok) {
            try {
              const cleanReq = await cloneCleanResponse(networkResponse);
              const cleanIndex = await cloneCleanResponse(networkResponse);
              const cleanRoot = await cloneCleanResponse(networkResponse);
              if (cleanReq) await cache.put(request, cleanReq);
              if (cleanIndex) await cache.put('/index.html', cleanIndex);
              if (cleanRoot) await cache.put('/', cleanRoot);
            } catch {
              // Kota hatalarını sessizce yoksay
            }
            return networkResponse;
          }
          // Sunucu 5xx vb. döndürdüyse de eldeki önbelleğe düş
          const cachedOnBadStatus =
            (await cache.match(request, { ignoreSearch: true })) ||
            (await cache.match('/index.html', { ignoreSearch: true })) ||
            (await cache.match('/', { ignoreSearch: true }));
          return cachedOnBadStatus || networkResponse;
        } catch {
          const cachedFallback =
            (await cache.match(request, { ignoreSearch: true })) ||
            (await cache.match('/index.html', { ignoreSearch: true })) ||
            (await cache.match('/', { ignoreSearch: true }));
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

  // 2) Aynı origin statik dosyalar (/assets/*, JS, CSS, ikonlar, fontlar, manifest):
  //    APP_SHELL_CACHE'ten anında döndür (ignoreSearch:true) + arka planda güncelle
  const isStaticUiAsset =
    url.pathname.startsWith('/assets/') || STATIC_ASSET_EXT_RE.test(url.pathname);
  if (!isStaticUiAsset) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      const cachedResponse =
        (await cache.match(request, { ignoreSearch: true })) ||
        (await cache.match(url.pathname, { ignoreSearch: true }));

      const networkFetchPromise = fetch(request)
        .then(async (networkResponse) => {
          if (networkResponse && networkResponse.ok) {
            try {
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
