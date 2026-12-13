import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';
import { VitePWA, type ManifestOptions } from 'vite-plugin-pwa';

const isHmrDisabled = process.env.DISABLE_HMR === 'true';

const pwaManifest: Partial<ManifestOptions> = {
  id: '/',
  name: 'OBLIVION',
  short_name: 'OBLIVION',
  description: 'Çevrimdışı EPUB ve TXT kitap ve novel okuyucu',
  start_url: '/',
  scope: '/',
  display: 'standalone',
  orientation: 'any',
  background_color: '#09080E',
  theme_color: '#09080E',
  lang: 'tr',
  icons: [
    {
      src: '/icon-192.png',
      sizes: '192x192',
      type: 'image/png',
      purpose: 'any'
    },
    {
      src: '/icon-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'any'
    },
    {
      src: '/icon-maskable-512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable'
    }
  ],
  share_target: {
    action: '/',
    method: 'GET',
    enctype: 'application/x-www-form-urlencoded',
    params: {
      title: 'share-title',
      text: 'share-text',
      url: 'share-url'
    }
  }
};

function devPwaFallbackPlugin(): Plugin {
  const devSwScript = `
self.addEventListener('install', () => {
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((k) => k === 'oblivion-app-shell-runtime' || k.startsWith('workbox-'))
            .map((k) => caches.delete(k))
        )
      )
      .catch(() => undefined)
      .then(() => self.clients.claim())
  );
});

function dispatchTtsControlCommand(command) {
  const commandId = Date.now() + '_' + Math.random().toString(36).slice(2, 9);
  const payload = { type: 'OBLIVION_TTS_COMMAND', command, commandId };
  try {
    if (typeof BroadcastChannel !== 'undefined') {
      const channel = new BroadcastChannel('oblivion-tts-controls');
      channel.postMessage(payload);
      channel.close();
    }
  } catch {}

  return self.clients
    .matchAll({ type: 'window', includeUncontrolled: true })
    .then((clientList) => {
      for (const client of clientList) {
        try {
          client.postMessage(payload);
        } catch {}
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
      if (action === 'stop') notification.close();
      event.waitUntil(
        dispatchTtsControlCommand(action).then((clientList) => {
          if (!clientList || clientList.length === 0) notification.close();
          return clientList;
        })
      );
      return;
    }
    event.waitUntil(
      dispatchTtsControlCommand('focus').then((clientList) => {
        for (const client of clientList) {
          if ('focus' in client) return client.focus();
        }
        if (self.clients.openWindow) return self.clients.openWindow('/');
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
            if ('focus' in client) return client.focus();
          }
          if (self.clients.openWindow) return self.clients.openWindow('/');
          return undefined;
        })
    );
  }
});
`;

  return {
    name: 'oblivion-dev-pwa-fallback',
    apply: 'serve',
    transformIndexHtml(html) {
      if (html.includes('rel="manifest"')) {
        return html;
      }
      return html.replace(
        '</head>',
        '    <link rel="manifest" href="/manifest.json" />\n  </head>'
      );
    },
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0];
        // Neutralize vite-plugin-pwa dev HMR virtual entry even if a stale cached HTML requests it
        if (cleanPath === '/@vite-plugin-pwa/pwa-entry-point-loaded') {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end('export default function registerDevSW() {}\n');
          return;
        }
        if (cleanPath === '/manifest.json' || cleanPath === '/manifest.webmanifest') {
          res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
          res.end(JSON.stringify(pwaManifest, null, 2));
          return;
        }
        if (cleanPath === '/sw-dev.js') {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.end(devSwScript);
          return;
        }
        next();
      });
    }
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      VitePWA({
        strategies: 'injectManifest',
        srcDir: 'src',
        filename: 'sw.js',
        registerType: 'autoUpdate',
        manifestFilename: 'manifest.json',
        includeAssets: [
          'favicon.ico',
          'favicon.png',
          'apple-touch-icon.png',
          'icon-192.png',
          'icon-512.png',
          'icon-maskable-512.png'
        ],
        manifest: pwaManifest,
        injectManifest: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff,woff2}'],
          maximumFileSizeToCacheInBytes: 5 * 1024 * 1024
        },
        devOptions: {
          // Disabled in dev because vite-plugin-pwa calls import.meta.hot.send() synchronously
          // before Vite 8's WebSocket transport connects (or when HMR is disabled), throwing ws.send TypeError.
          enabled: false,
          type: 'module'
        }
      }),
      devPwaFallbackPlugin(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, { recursive: true, force: true });
          }
        }
      }
    ],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: !isHmrDisabled,
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: isHmrDisabled ? null : {},
    },
  };
});
