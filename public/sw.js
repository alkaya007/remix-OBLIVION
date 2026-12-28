const APP_SHELL_CACHE = 'oblivion-app-shell-v6';
const SW_ASSETS_MANIFEST_URL = '/sw-assets.json';
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|json)$/i;
const CORE_ASSET_EXT_RE = /\.(?:js|mjs|css)$/i;
const HTML_LOCAL_URL_RE = /(?:src|href)=["']((?:\/|\.\.?\/)[^"'#?]+(?:\?[^"'#]*)?)["']/gi;
const CRITICAL_EXTERNAL_HOSTS = new Set([
  'cdn.tailwindcss.com',
  'fonts.googleapis.com',
  'fonts.gstatic.com'
]);
const NAV_FETCH_TIMEOUT_MS = 4500;
const PRECACHE_CONCURRENCY = 10;
const MATCH_OPTIONS = { ignoreSearch: true, ignoreVary: true };

function isHtmlPath(pathname) {
  return pathname === '/' || pathname === '/index.html' || pathname.endsWith('.html');
}

function isCoreAssetPath(pathname) {
  return (
    isHtmlPath(pathname) ||
    pathname === '/manifest.json' ||
    pathname === '/manifest.webmanifest' ||
    CORE_ASSET_EXT_RE.test(pathname)
  );
}

function isValidHtmlResponse(response) {
  if (!response || !response.ok) return false;
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  return !ct || ct.includes('text/html');
}

function isValidAssetResponse(pathname, response) {
  if (!response || !response.ok) return false;
  if (isHtmlPath(pathname)) {
    return isValidHtmlResponse(response);
  }
  const ct = (response.headers.get('content-type') || '').toLowerCase();
  // Never cache an SPA HTML fallback page as a JS/CSS/font/JSON/icon asset
  if (ct.includes('text/html')) return false;
  return true;
}

function resolveCleanContentType(pathname, existingType) {
  if (/\.m?js$/i.test(pathname)) return 'application/javascript; charset=utf-8';
  if (/\.css$/i.test(pathname)) return 'text/css; charset=utf-8';
  if (pathname === '/manifest.json' || pathname === '/manifest.webmanifest') {
    return 'application/manifest+json; charset=utf-8';
  }
  if (/\.json$/i.test(pathname)) return 'application/json; charset=utf-8';
  if (isHtmlPath(pathname)) return 'text/html; charset=utf-8';
  return existingType || '';
}

async function cloneCleanResponseForPath(pathname, response) {
  if (!response || (!response.ok && response.type !== 'opaque')) return null;
  if (response.type === 'opaque') {
    return response.clone();
  }
  const body = await response.clone().arrayBuffer();
  const headers = new Headers(response.headers);
  headers.delete('vary');
  const cleanCt = resolveCleanContentType(pathname, headers.get('content-type'));
  if (cleanCt) {
    headers.set('content-type', cleanCt);
  }
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function normalizeLocalAssetUrl(rawHref) {
  if (!rawHref || typeof rawHref !== 'string') return null;
  try {
    const resolved = new URL(rawHref, self.location.origin);
    if (resolved.origin !== self.location.origin) return null;
    if (resolved.pathname.startsWith('/api/')) return null;
    if (resolved.pathname.startsWith('/@')) return null;
    if (resolved.pathname.startsWith('/src/')) return null;
    if (resolved.pathname.startsWith('/node_modules/')) return null;
    if (
      resolved.pathname === '/sw.js' ||
      resolved.pathname === '/sw-dev.js' ||
      resolved.pathname === '/sw-assets.json' ||
      resolved.pathname === '/registerSW.js'
    ) {
      return null;
    }
    if (
      isHtmlPath(resolved.pathname) ||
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

async function fetchSingle(rawUrl) {
  const response = await fetch(new Request(rawUrl, { cache: 'reload' }));
  if (!response || !response.ok) {
    throw new Error(`HTTP ${response ? response.status : 0} for ${rawUrl}`);
  }
  return response;
}

async function fetchAndStoreSingle(cache, rawUrl) {
  const normalized = normalizeLocalAssetUrl(rawUrl);
  if (!normalized) return null;
  const pathname = new URL(normalized, self.location.origin).pathname;
  const response = await fetchSingle(pathname);
  if (!isValidAssetResponse(pathname, response)) {
    throw new Error(`Invalid MIME for ${pathname}`);
  }
  const clean = await cloneCleanResponseForPath(pathname, response);
  if (clean) {
    await cache.put(pathname, clean);
  }
  return response;
}

async function runInBatches(items, batchSize, worker) {
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    await Promise.allSettled(slice.map((item) => worker(item)));
  }
}

function extractCoreStaticUrlsFromHtml(htmlText) {
  const urls = new Set(['/manifest.json']);
  if (!htmlText) return Array.from(urls);

  HTML_LOCAL_URL_RE.lastIndex = 0;
  let match;
  while ((match = HTML_LOCAL_URL_RE.exec(htmlText)) !== null) {
    const normalized = normalizeLocalAssetUrl(match[1]);
    if (normalized && !isHtmlPath(normalized) && CORE_ASSET_EXT_RE.test(normalized)) {
      urls.add(normalized);
    }
  }
  return Array.from(urls);
}

async function ensureHtmlCoreAssetsCached(cache, htmlText) {
  if (!htmlText) return;
  const urls = extractCoreStaticUrlsFromHtml(htmlText);
  const missing = [];
  for (const assetUrl of urls) {
    const pathname = new URL(assetUrl, self.location.origin).pathname;
    const hit = await cache.match(pathname);
    if (!hit) missing.push(pathname);
  }
  if (missing.length > 0) {
    await Promise.allSettled(missing.map((pathname) => fetchAndStoreSingle(cache, pathname)));
  }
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

async function resolveManifestStartPath(manifestResponse) {
  if (!manifestResponse || !manifestResponse.ok) return '/';
  try {
    const manifestJson = await manifestResponse.clone().json();
    if (manifestJson && typeof manifestJson.start_url === 'string') {
      const parsedStart = new URL(manifestJson.start_url, self.location.origin);
      if (parsedStart.origin === self.location.origin) {
        return parsedStart.pathname;
      }
    }
  } catch {
    // Ignore manifest parse error
  }
  return '/';
}

async function readBuildAssetList() {
  try {
    const res = await fetch(new Request(SW_ASSETS_MANIFEST_URL, { cache: 'reload' }));
    if (!res || !res.ok) return null;
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    if (ct.includes('text/html')) return null;
    const list = await res.json();
    if (!Array.isArray(list) || list.length === 0) return null;

    const normalized = new Set();
    for (const entry of list) {
      const cleanPath = normalizeLocalAssetUrl(entry);
      if (cleanPath) normalized.add(cleanPath);
    }
    return Array.from(normalized);
  } catch {
    return null;
  }
}

// Stage 1 (strictly awaited in install): HTML shell, manifest, and ALL .js/.css bundles (~5 files)
async function precacheCoreShell(cache, manifestList) {
  const [rootRes, indexRes, manifestRes] = await Promise.allSettled([
    fetchSingle('/'),
    fetchSingle('/index.html'),
    fetchAndStoreSingle(cache, '/manifest.json')
  ]);

  const startUrlPath =
    manifestRes.status === 'fulfilled'
      ? await resolveManifestStartPath(manifestRes.value)
      : '/';

  const primaryHtml =
    indexRes.status === 'fulfilled' && isValidHtmlResponse(indexRes.value)
      ? indexRes.value
      : rootRes.status === 'fulfilled' && isValidHtmlResponse(rootRes.value)
        ? rootRes.value
        : null;

  if (primaryHtml) {
    const htmlKeys = new Set(['/', '/index.html', startUrlPath]);
    await Promise.allSettled(
      Array.from(htmlKeys).map(async (key) => {
        const pathname = new URL(key, self.location.origin).pathname;
        const clean = await cloneCleanResponseForPath(pathname, primaryHtml);
        if (clean) {
          await cache.put(pathname, clean);
        }
      })
    );
  }

  // Collect every JS & CSS bundle from both sw-assets.json and primaryHtml
  const coreBundles = new Set();
  if (Array.isArray(manifestList)) {
    for (const assetPath of manifestList) {
      if (CORE_ASSET_EXT_RE.test(assetPath)) {
        coreBundles.add(assetPath);
      }
    }
  }
  if (primaryHtml) {
    try {
      const htmlText = await primaryHtml.clone().text();
      for (const u of extractCoreStaticUrlsFromHtml(htmlText)) {
        if (CORE_ASSET_EXT_RE.test(u)) {
          coreBundles.add(u);
        }
      }
    } catch {
      // Non-fatal
    }
  }

  if (coreBundles.size > 0) {
    await Promise.allSettled(
      Array.from(coreBundles).map((assetPath) => fetchAndStoreSingle(cache, assetPath))
    );
  }
}

// Stage 2 (background after core install/activate): fonts and icons in small batches
async function precacheSecondaryAssets(cache, manifestList) {
  const list = Array.isArray(manifestList) ? manifestList : await readBuildAssetList();
  const secondarySet = new Set([
    '/icon-192.png',
    '/icon-512.png',
    '/icon-maskable-512.png',
    '/favicon.ico',
    '/favicon.png',
    '/apple-touch-icon.png'
  ]);
  if (Array.isArray(list)) {
    for (const assetPath of list) {
      if (!isCoreAssetPath(assetPath)) {
        secondarySet.add(assetPath);
      }
    }
  }

  const missing = [];
  for (const assetPath of secondarySet) {
    const pathname = new URL(assetPath, self.location.origin).pathname;
    const hit = await cache.match(pathname);
    if (!hit) missing.push(pathname);
  }

  if (missing.length > 0) {
    await runInBatches(missing, PRECACHE_CONCURRENCY, (pathname) =>
      fetchAndStoreSingle(cache, pathname)
    );
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(APP_SHELL_CACHE);
        const manifestList = await readBuildAssetList();
        // Stage 1: strictly cache core HTML + manifest + JS + CSS first
        await precacheCoreShell(cache, manifestList);
      } catch {
        // Install completes tolerantly
      }
      // Do NOT call self.skipWaiting() automatically:
      // First-time installs activate immediately; updates stay silently in 'waiting'
      // until the user taps "Güncelle ve Yenile" or restarts the app cleanly.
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
        // Cleanup errors must not block activation
      }
      await self.clients.claim();
      // Stage 2: warm remaining fonts & icons in small batches without ever blocking core startup
      try {
        const cache = await caches.open(APP_SHELL_CACHE);
        await precacheSecondaryAssets(cache, null);
      } catch {
        // Secondary font/icon failures never affect app boot
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  const data = event && event.data;
  if (!data || typeof data !== 'object') return;
  if (data.type === 'SKIP_WAITING') {
    void self.skipWaiting();
    return;
  }
  if (data.type === 'OBLIVION_ENSURE_APP_SHELL' && Array.isArray(data.urls)) {
    event.waitUntil(
      (async () => {
        try {
          const cache = await caches.open(APP_SHELL_CACHE);
          const missing = [];
          for (const rawUrl of data.urls) {
            const normalized = normalizeLocalAssetUrl(rawUrl);
            if (!normalized) continue;
            const hit = await cache.match(normalized, MATCH_OPTIONS);
            if (!hit) missing.push(normalized);
          }
          if (missing.length > 0) {
            await Promise.allSettled(
              missing.map((pathname) => fetchAndStoreSingle(cache, pathname))
            );
          }
        } catch {
          // Non-fatal proactive cache sync
        }
      })()
    );
  }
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

  // Handle critical external CDN/font requests with cache-first + offline safe fallback
  if (url.origin !== self.location.origin) {
    if (!CRITICAL_EXTERNAL_HOSTS.has(url.hostname)) return;
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const cached = await cache.match(request, MATCH_OPTIONS);
        if (cached) return cached;
        try {
          const networkRes = await fetch(request);
          if (networkRes && (networkRes.ok || networkRes.type === 'opaque')) {
            try {
              const clean = await cloneCleanResponseForPath(url.pathname, networkRes);
              if (clean) await cache.put(request, clean);
            } catch {
              // Ignore quota errors
            }
          }
          return networkRes;
        } catch {
          const isCss = request.destination === 'style' || url.pathname.endsWith('.css');
          if (isCss) {
            return new Response('', {
              status: 200,
              headers: {
                'Content-Type': 'text/css; charset=utf-8'
              }
            });
          }
          return new Response('', { status: 503, statusText: 'Offline' });
        }
      })()
    );
    return;
  }

  // Never intercept /api/*, Vite dev paths, /sw.js, or /sw-assets.json
  if (url.pathname.startsWith('/api/')) return;
  if (url.pathname.startsWith('/@')) return;
  if (url.pathname.startsWith('/node_modules/')) return;
  if (url.pathname.startsWith('/src/')) return;
  if (
    url.pathname === '/sw.js' ||
    url.pathname === '/sw-dev.js' ||
    url.pathname === '/sw-assets.json' ||
    url.pathname === '/registerSW.js'
  ) {
    return;
  }

  const acceptHeader = request.headers ? request.headers.get('accept') || '' : '';
  const isHtmlNavigation =
    request.mode === 'navigate' ||
    (request.destination === 'document' && acceptHeader.includes('text/html'));

  // 1) Page navigation / cold start: instant cached fallback when offline, Network-First when online
  if (isHtmlNavigation) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        const matchCachedShell = async () =>
          (await cache.match('/index.html', MATCH_OPTIONS)) ||
          (await cache.match('/', MATCH_OPTIONS)) ||
          (await cache.match(request, MATCH_OPTIONS)) ||
          (await caches.match('/index.html', MATCH_OPTIONS));

        if (self.navigator && self.navigator.onLine === false) {
          const instantOffline = await matchCachedShell();
          if (instantOffline) return instantOffline;
        }

        try {
          const networkResponse = await fetchWithTimeout(request, NAV_FETCH_TIMEOUT_MS);
          if (isValidHtmlResponse(networkResponse)) {
            const htmlCloneForAssets = networkResponse.clone();
            try {
              const cleanIndex = await cloneCleanResponseForPath('/index.html', networkResponse);
              const cleanRoot = await cloneCleanResponseForPath('/', networkResponse);
              if (cleanIndex) await cache.put('/index.html', cleanIndex);
              if (cleanRoot) await cache.put('/', cleanRoot);
            } catch {
              // Ignore quota errors
            }
            event.waitUntil(
              htmlCloneForAssets
                .text()
                .then((htmlText) => ensureHtmlCoreAssetsCached(cache, htmlText))
                .catch(() => {})
            );
            return networkResponse;
          }
          const cachedOnBadStatus = await matchCachedShell();
          return cachedOnBadStatus || networkResponse;
        } catch {
          const cachedFallback = await matchCachedShell();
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

  // 2) Same-origin static assets (/assets/*, JS, CSS, fonts, icons, manifest):
  //    Match pure url.pathname FIRST with ignoreSearch + ignoreVary to bypass crossorigin/cors mismatches
  const isStaticUiAsset =
    url.pathname.startsWith('/assets/') || STATIC_ASSET_EXT_RE.test(url.pathname);
  if (!isStaticUiAsset) return;

  const isJsBundle = /\.m?js$/i.test(url.pathname);
  const isCssBundle = /\.css$/i.test(url.pathname);
  const isImmutableHashedAsset = url.pathname.startsWith('/assets/');

  event.respondWith(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      const hit =
        (await cache.match(url.pathname, MATCH_OPTIONS)) ||
        (await cache.match(request, MATCH_OPTIONS));

      if (hit) {
        if (!isImmutableHashedAsset) {
          event.waitUntil(
            fetch(request)
              .then(async (networkResponse) => {
                if (isValidAssetResponse(url.pathname, networkResponse)) {
                  const clean = await cloneCleanResponseForPath(url.pathname, networkResponse);
                  if (clean) {
                    await cache.put(url.pathname, clean);
                  }
                }
              })
              .catch(() => {})
          );
        }
        return hit;
      }

      try {
        const networkResponse = await fetch(request);
        if (isValidAssetResponse(url.pathname, networkResponse)) {
          try {
            const clean = await cloneCleanResponseForPath(url.pathname, networkResponse);
            if (clean) {
              await cache.put(url.pathname, clean);
            }
          } catch {
            // Ignore quota errors
          }
        }
        return networkResponse;
      } catch {
        // Never break offline app boot for missing secondary fonts/icons/styles
        if (isJsBundle) {
          return new Response('', {
            status: 504,
            statusText: 'Offline',
            headers: { 'Content-Type': 'application/javascript; charset=utf-8' }
          });
        }
        if (isCssBundle) {
          return new Response('', {
            status: 200,
            headers: { 'Content-Type': 'text/css; charset=utf-8' }
          });
        }
        return new Response(null, { status: 204, statusText: 'No Content' });
      }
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
