const APP_SHELL_CACHE = 'oblivion-app-shell-v4';
const SW_ASSETS_MANIFEST_URL = '/sw-assets.json';
const STATIC_ASSET_EXT_RE = /\.(?:js|mjs|css|png|jpg|jpeg|svg|ico|webp|woff|woff2|json)$/i;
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

async function cloneCleanResponse(response) {
  if (!response || (!response.ok && response.type !== 'opaque')) return null;
  if (response.type === 'opaque') {
    return response.clone();
  }
  // Always strip Vary and unwrap redirected responses so cache.match never fails on
  // crossorigin/Accept/Origin header differences during airplane-mode cold launch
  const needsRebuild = response.redirected || response.headers.has('vary');
  if (!needsRebuild) {
    return response.clone();
  }
  const body = await response.clone().arrayBuffer();
  const headers = new Headers(response.headers);
  headers.delete('vary');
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
  const response = await fetchSingle(normalized);
  if (!isValidAssetResponse(normalized, response)) {
    throw new Error(`Invalid MIME for ${normalized}`);
  }
  const clean = await cloneCleanResponse(response);
  if (clean) {
    await cache.put(normalized, clean);
  }
  return response;
}

async function runInBatches(items, batchSize, worker) {
  for (let i = 0; i < items.length; i += batchSize) {
    const slice = items.slice(i, i + batchSize);
    await Promise.allSettled(slice.map((item) => worker(item)));
  }
}

function extractStaticUrlsFromHtml(htmlText) {
  const urls = new Set([
    '/manifest.json',
    '/icon-192.png',
    '/icon-512.png',
    '/icon-maskable-512.png',
    '/favicon.ico',
    '/favicon.png',
    '/apple-touch-icon.png'
  ]);
  if (!htmlText) return Array.from(urls);

  HTML_LOCAL_URL_RE.lastIndex = 0;
  let match;
  while ((match = HTML_LOCAL_URL_RE.exec(htmlText)) !== null) {
    const normalized = normalizeLocalAssetUrl(match[1]);
    if (normalized && !isHtmlPath(normalized)) {
      urls.add(normalized);
    }
  }
  return Array.from(urls);
}

async function ensureHtmlAssetsCached(cache, htmlText) {
  if (!htmlText) return;
  const urls = extractStaticUrlsFromHtml(htmlText);
  const missing = [];
  for (const assetUrl of urls) {
    const hit = await cache.match(assetUrl, MATCH_OPTIONS);
    if (!hit) missing.push(assetUrl);
  }
  if (missing.length > 0) {
    await runInBatches(missing, PRECACHE_CONCURRENCY, (assetUrl) =>
      fetchAndStoreSingle(cache, assetUrl)
    );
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
        return parsedStart.pathname + parsedStart.search;
      }
    }
  } catch {
    // Ignore manifest parse error
  }
  return '/';
}

async function precacheFromBuildManifest(cache) {
  const res = await fetch(new Request(SW_ASSETS_MANIFEST_URL, { cache: 'reload' }));
  if (!res || !res.ok) return false;
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  if (ct.includes('text/html')) return false;

  const list = await res.json();
  if (!Array.isArray(list) || list.length === 0) return false;

  const normalizedSet = new Set();
  for (const entry of list) {
    const normalized = normalizeLocalAssetUrl(entry);
    if (normalized) {
      normalizedSet.add(normalized);
    }
  }

  // Always cache HTML shell first so '/' and '/index.html' are guaranteed present
  const htmlUrls = Array.from(normalizedSet).filter((u) => isHtmlPath(u));
  const nonHtmlUrls = Array.from(normalizedSet).filter((u) => !isHtmlPath(u));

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
    const htmlKeys = new Set(['/', '/index.html', startUrlPath, ...htmlUrls]);
    await Promise.allSettled(
      Array.from(htmlKeys).map(async (key) => {
        const clean = await cloneCleanResponse(primaryHtml);
        if (clean) {
          await cache.put(key, clean);
        }
      })
    );
  }

  // Filter out /manifest.json if already cached above, and cache every single JS/CSS/font/icon
  const remainingAssets = nonHtmlUrls.filter((u) => u !== '/manifest.json');
  await runInBatches(remainingAssets, PRECACHE_CONCURRENCY, (assetUrl) =>
    fetchAndStoreSingle(cache, assetUrl)
  );

  // Also ensure any script/style referenced in primaryHtml is cached
  if (primaryHtml) {
    try {
      const htmlText = await primaryHtml.clone().text();
      await ensureHtmlAssetsCached(cache, htmlText);
    } catch {
      // Non-fatal
    }
  }

  return true;
}

async function precacheFallbackFromHtml(cache) {
  const [rootRes, indexRes, manifestRes] = await Promise.allSettled([
    fetchSingle('/'),
    fetchSingle('/index.html'),
    fetchAndStoreSingle(cache, '/manifest.json')
  ]);

  const startUrlPath =
    manifestRes.status === 'fulfilled'
      ? await resolveManifestStartPath(manifestRes.value)
      : '/';

  const primaryHtmlResponse =
    indexRes.status === 'fulfilled' && isValidHtmlResponse(indexRes.value)
      ? indexRes.value
      : rootRes.status === 'fulfilled' && isValidHtmlResponse(rootRes.value)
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

    try {
      const htmlText = await primaryHtmlResponse.clone().text();
      const assetUrls = extractStaticUrlsFromHtml(htmlText);
      if (assetUrls.length > 0) {
        await runInBatches(assetUrls, PRECACHE_CONCURRENCY, (assetUrl) =>
          fetchAndStoreSingle(cache, assetUrl)
        );
      }
    } catch {
      // HTML parse errors should not block SW install
    }
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(APP_SHELL_CACHE);
        let manifestSucceeded = false;
        try {
          manifestSucceeded = await precacheFromBuildManifest(cache);
        } catch {
          manifestSucceeded = false;
        }
        if (!manifestSucceeded) {
          await precacheFallbackFromHtml(cache);
        }
      } catch {
        // Install completes tolerantly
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
        // Cleanup errors must not block activation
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
              const clean = await cloneCleanResponse(networkRes);
              if (clean) await cache.put(request, clean);
            } catch {
              // Ignore quota errors
            }
          }
          return networkRes;
        } catch {
          const isCss = request.destination === 'style' || url.pathname.endsWith('.css');
          return new Response('', {
            status: 200,
            headers: {
              'Content-Type': isCss ? 'text/css; charset=utf-8' : 'text/plain; charset=utf-8'
            }
          });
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

  // 1) Page navigation / cold start: Network-First (with timeout) + APP_SHELL_CACHE fallback
  if (isHtmlNavigation) {
    event.respondWith(
      (async () => {
        const cache = await caches.open(APP_SHELL_CACHE);
        try {
          const networkResponse = await fetchWithTimeout(request, NAV_FETCH_TIMEOUT_MS);
          if (isValidHtmlResponse(networkResponse)) {
            const htmlCloneForAssets = networkResponse.clone();
            try {
              const cleanReq = await cloneCleanResponse(networkResponse);
              const cleanIndex = await cloneCleanResponse(networkResponse);
              const cleanRoot = await cloneCleanResponse(networkResponse);
              if (cleanReq) await cache.put(url.pathname, cleanReq);
              if (cleanIndex) await cache.put('/index.html', cleanIndex);
              if (cleanRoot) await cache.put('/', cleanRoot);
            } catch {
              // Ignore quota errors
            }
            // Keep cached JS/CSS bundles in sync with freshly fetched HTML
            event.waitUntil(
              htmlCloneForAssets
                .text()
                .then((htmlText) => ensureHtmlAssetsCached(cache, htmlText))
                .catch(() => {})
            );
            return networkResponse;
          }
          const cachedOnBadStatus =
            (await cache.match(request, MATCH_OPTIONS)) ||
            (await cache.match('/index.html', MATCH_OPTIONS)) ||
            (await cache.match('/', MATCH_OPTIONS));
          return cachedOnBadStatus || networkResponse;
        } catch {
          const cachedFallback =
            (await cache.match(request, MATCH_OPTIONS)) ||
            (await cache.match('/index.html', MATCH_OPTIONS)) ||
            (await cache.match('/', MATCH_OPTIONS));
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
  //    Cache-First (instant hit with ignoreSearch + ignoreVary) + safe background update
  const isStaticUiAsset =
    url.pathname.startsWith('/assets/') || STATIC_ASSET_EXT_RE.test(url.pathname);
  if (!isStaticUiAsset) return;

  const isImmutableHashedAsset = url.pathname.startsWith('/assets/');

  event.respondWith(
    (async () => {
      const cache = await caches.open(APP_SHELL_CACHE);
      const cachedResponse =
        (await cache.match(request, MATCH_OPTIONS)) ||
        (await cache.match(url.pathname, MATCH_OPTIONS));

      if (cachedResponse) {
        // For non-hashed static files (manifest, icons), silently refresh in background
        if (!isImmutableHashedAsset) {
          event.waitUntil(
            fetch(request)
              .then(async (networkResponse) => {
                if (isValidAssetResponse(url.pathname, networkResponse)) {
                  const clean = await cloneCleanResponse(networkResponse);
                  if (clean) {
                    await cache.put(url.pathname, clean);
                  }
                }
              })
              .catch(() => {})
          );
        }
        return cachedResponse;
      }

      try {
        const networkResponse = await fetch(request);
        if (isValidAssetResponse(url.pathname, networkResponse)) {
          try {
            const clean = await cloneCleanResponse(networkResponse);
            if (clean) {
              await cache.put(url.pathname, clean);
            }
          } catch {
            // Ignore quota errors
          }
        }
        return networkResponse;
      } catch {
        return new Response('', { status: 504, statusText: 'Offline' });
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
