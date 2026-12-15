import { clientsClaim } from 'workbox-core';
import {
  cleanupOutdatedCaches,
  createHandlerBoundToURL,
  precacheAndRoute
} from 'workbox-precaching';
import { ExpirationPlugin } from 'workbox-expiration';
import { NavigationRoute, registerRoute } from 'workbox-routing';
import { StaleWhileRevalidate } from 'workbox-strategies';

self.skipWaiting();
clientsClaim();

const manifest = self.__WB_MANIFEST || [];
precacheAndRoute(manifest);
cleanupOutdatedCaches();

const hasIndexPrecache = manifest.some((entry) => {
  const url = typeof entry === 'string' ? entry : entry.url;
  return url === 'index.html' || url === '/index.html';
});

if (hasIndexPrecache) {
  registerRoute(
    new NavigationRoute(createHandlerBoundToURL('/index.html'), {
      denylist: [/^\/api\//]
    })
  );
}

const precachedPathnames = new Set(
  manifest
    .map((entry) => {
      const rawUrl = typeof entry === 'string' ? entry : entry.url;
      if (!rawUrl) return '';
      const cleanPath = rawUrl.split('?')[0].replace(/^\.\//, '');
      return cleanPath.startsWith('/') ? cleanPath : `/${cleanPath}`;
    })
    .filter(Boolean)
);

registerRoute(
  ({ request, url }) =>
    request.mode !== 'navigate' &&
    url.origin === self.location.origin &&
    !url.pathname.startsWith('/api/') &&
    !url.pathname.startsWith('/@') &&
    !precachedPathnames.has(url.pathname),
  new StaleWhileRevalidate({
    cacheName: 'oblivion-app-shell-runtime',
    plugins: [
      new ExpirationPlugin({
        maxEntries: 120,
        maxAgeSeconds: 60 * 60 * 24 * 30
      })
    ]
  })
);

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

    // Tapping the notification body itself opens/focuses the reader window and signals focus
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
