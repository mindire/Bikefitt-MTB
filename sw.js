const SHELL_CACHE = 'velofit-shell-v29';
const AI_CACHE = 'velofit-ai-v1';

const SHELL_ASSETS = [
  './',
  './index.html',
  './manifest.json',
  './css/styles.css?v=29',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/icon-maskable-512.png',
  './icons/apple-touch-icon-180.png',
  './js/kb.js?v=25',
  './js/units.js',
  './js/i18n-locales.js?v=29',
  './js/i18n.js?v=29',
  './js/biomechanics.js?v=28',
  './js/demo-generator.js',
  './js/pose-postprocessor.js?v=21',
  './js/pose.worker.mjs?v=29',
  './js/pose-service.js?v=29',
  './js/storage.js?v=25',
  './js/canvas-editor.js?v=29',
  './js/camera.js?v=29',
  './js/video-analyzer.js?v=29',
  './js/diagrams.js?v=29',
  './images/cyclist-tape-guide.jpg',
  './images/tape-instruction-side.jpg',
  './images/tape-instruction-rear.jpg',
  './images/cyclist-anatomy-base.jpg',
  './images/demo-mtb.jpg',
  './images/closeup-knee.jpg',
  './images/closeup-back-neck.jpg',
  './images/closeup-hands-wrist.jpg',
  './images/closeup-foot-ankle.jpg',
  './images/closeup-saddle.jpg',
  './js/history-ui.js?v=29',
  './js/app.js?v=29'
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

  // Large AI assets (vendor/mediapipe/**): cache-first in AI_CACHE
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
        } catch (_) {
          return new Response('Offline: AI model asset unavailable', {
            status: 503,
            statusText: 'Service Unavailable'
          });
        }
      })
    );
    return;
  }

  // App shell (HTML, CSS, JS): Network-First so updates apply immediately, with offline cache fallback
  event.respondWith(
    fetch(request)
      .then((resp) => {
        if (resp && resp.ok) {
          const copy = resp.clone();
          caches.open(SHELL_CACHE).then((c) => c.put(request, copy)).catch(() => {});
        }
        return resp;
      })
      .catch(() =>
        caches.match(request).then((cached) => {
          if (cached) return cached;
          if (request.mode === 'navigate') return caches.match('./index.html');
          return new Response('Offline', { status: 503 });
        })
      )
  );
});
