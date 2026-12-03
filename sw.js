const SHELL_CACHE = 'velofit-shell-v5';
const AI_CACHE = 'velofit-ai-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon-180.png',
  './js/kb.js',
  './js/units.js',
  './js/biomechanics.js',
  './js/demo-generator.js',
  './js/pose-postprocessor.js',
  './js/pose.worker.mjs',
  './js/pose-service.js',
  './js/storage.js',
  './js/canvas-editor.js',
  './js/camera.js',
  './js/video-analyzer.js',
  './js/history-ui.js',
  './js/app.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(SHELL_CACHE).then((cache) => cache.addAll(SHELL_ASSETS))
  );
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== SHELL_CACHE && k !== AI_CACHE)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigation requests: serve cached index.html when offline
  if (request.mode === 'navigate') {
    event.respondWith(
      caches.match('./index.html').then((cached) => {
        if (cached) {
          fetch(request)
            .then((resp) => {
              if (resp && resp.ok) {
                caches.open(SHELL_CACHE).then((c) => c.put('./index.html', resp.clone()));
              }
            })
            .catch(() => {});
          return cached;
        }
        return fetch(request).catch(() => caches.match('./index.html'));
      })
    );
    return;
  }

  // Runtime AI assets (vendor/mediapipe/**): cache-first in AI_CACHE
  if (url.pathname.includes('/vendor/mediapipe/')) {
    event.respondWith(
      caches.open(AI_CACHE).then(async (cache) => {
        const hit = await cache.match(request);
        if (hit) return hit;
        try {
          const resp = await fetch(request);
          if (resp && resp.ok) {
            cache.put(request, resp.clone()).catch(() => {});
          }
          return resp;
        } catch (err) {
          return new Response('Offline: AI model asset unavailable', {
            status: 503,
            statusText: 'Service Unavailable'
          });
        }
      })
    );
    return;
  }

  // App shell assets: cache-first with network fallback
  event.respondWith(
    caches.match(request).then((cached) => {
      if (cached) return cached;
      return fetch(request).then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(request, copy)).catch(() => {});
        }
        return resp;
      });
    })
  );
});
