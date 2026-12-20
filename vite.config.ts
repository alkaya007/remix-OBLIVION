import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import { defineConfig, type Plugin } from 'vite';

const isHmrDisabled = process.env.DISABLE_HMR === 'true';

function pwaDevHeadersPlugin(): Plugin {
  return {
    name: 'oblivion-pwa-dev-headers',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use((req, res, next) => {
        const cleanPath = (req.url || '').split('?')[0];
        // Neutralize legacy vite-plugin-pwa dev entry if an older cached tab requests it
        if (cleanPath === '/@vite-plugin-pwa/pwa-entry-point-loaded' || cleanPath === '/registerSW.js') {
          res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          res.end('// Handled directly by src/main.tsx\n');
          return;
        }
        if (cleanPath === '/sw.js') {
          const swPath = path.resolve(__dirname, 'public/sw.js');
          if (fs.existsSync(swPath)) {
            res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
            res.setHeader('Service-Worker-Allowed', '/');
            res.end(fs.readFileSync(swPath));
            return;
          }
        }
        if (cleanPath === '/manifest.json' || cleanPath === '/manifest.webmanifest') {
          const manifestPath = path.resolve(__dirname, 'public/manifest.json');
          if (fs.existsSync(manifestPath)) {
            res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
            res.setHeader('Cache-Control', 'no-cache');
            res.end(fs.readFileSync(manifestPath));
            return;
          }
        }
        if (cleanPath === '/sw-assets.json') {
          const distManifestPath = path.resolve(__dirname, 'dist/sw-assets.json');
          res.setHeader('Content-Type', 'application/json; charset=utf-8');
          res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
          if (fs.existsSync(distManifestPath)) {
            res.end(fs.readFileSync(distManifestPath));
          } else {
            res.end(
              JSON.stringify([
                '/',
                '/index.html',
                '/manifest.json',
                '/favicon.ico',
                '/favicon.png',
                '/icon-192.png',
                '/icon-512.png',
                '/icon-maskable-512.png',
                '/apple-touch-icon.png'
              ])
            );
          }
          return;
        }
        next();
      });
    }
  };
}

function collectDistFilesRecursive(baseDir: string, currentDir: string, out: Set<string>): void {
  const entries = fs.readdirSync(currentDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      collectDistFilesRecursive(baseDir, fullPath, out);
      continue;
    }
    if (!entry.isFile()) continue;

    const relPosix = path.relative(baseDir, fullPath).split(path.sep).join('/');
    if (!relPosix) continue;
    if (
      relPosix === 'sw.js' ||
      relPosix === 'sw-dev.js' ||
      relPosix === 'sw-assets.json' ||
      relPosix === 'registerSW.js' ||
      relPosix.endsWith('.map')
    ) {
      continue;
    }
    out.add(`/${relPosix}`);
  }
}

function emitSwAssetsManifestPlugin(): Plugin {
  const writeManifest = () => {
    const distDir = path.resolve(__dirname, 'dist');
    if (!fs.existsSync(distDir)) return;

    const urls = new Set<string>(['/', '/index.html']);
    collectDistFilesRecursive(distDir, distDir, urls);

    const sortedUrls = Array.from(urls).sort((a, b) => {
      if (a === '/') return -1;
      if (b === '/') return 1;
      if (a === '/index.html') return -1;
      if (b === '/index.html') return 1;
      return a.localeCompare(b);
    });

    const outputPath = path.join(distDir, 'sw-assets.json');
    fs.writeFileSync(outputPath, `${JSON.stringify(sortedUrls, null, 2)}\n`, 'utf-8');
  };

  return {
    name: 'oblivion-emit-sw-assets-manifest',
    apply: 'build',
    writeBundle(): void {
      writeManifest();
    },
    closeBundle(error?: Error): void {
      if (error) return;
      writeManifest();
    }
  };
}

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      pwaDevHeadersPlugin(),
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
      },
      emitSwAssetsManifestPlugin()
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
