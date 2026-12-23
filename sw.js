/**
 * ClipHarbor - Service Worker
 * Version: 1.0.0
 * Caches the application shell and same-origin static assets.
 */

const CACHE_NAME = 'clipharbor-pwa-v14';

const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/style.css',
  '/app.js',
  '/assets/youtube-save.js',
  '/manifest.json',
  '/assets/figtree-normal.woff2',
  '/assets/newsreader-italic.woff2',
  '/assets/newsreader-normal.woff2',
  '/assets/symbols.svg',
  '/favicon.svg',
  '/favicon.ico',
  '/assets/icon-32.png',
  '/assets/icon-192.png',
  '/assets/icon-512.png',
  '/assets/touch-icon.png',
  '/assets/maskable-512.png'
];

// Install Event - Precache critical App Shell
self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(PRECACHE_ASSETS).catch((err) => {
        console.warn('[SW] Precache partial error (ignored):', err);
      });
    }).then(() => self.skipWaiting())
  );
});

// Activate Event - Clean up stale previous caches & take control immediately
self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

// Fetch Event
self.addEventListener('fetch', (event) => {
  const req = event.request;

  // Only intercept GET requests
  if (req.method !== 'GET') {
    return;
  }

  const url = new URL(req.url);

  // 1. NEVER cache dynamic serverless API calls, streaming mux endpoints, or file downloads
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.startsWith('/mux') ||
    url.searchParams.has('filename') ||
    req.headers.has('range')
  ) {
    return;
  }

  if (url.origin !== self.location.origin) return;

  // Keep download routing and verification in sync with the deployed API.
  if (url.pathname === '/app.js' || url.pathname === '/assets/youtube-save.js') {
    event.respondWith((async () => {
      const cache = await caches.open(CACHE_NAME);
      try {
        const response = await fetch(req, {cache:'no-cache'});
        if (response.ok) {
          await cache.put(req, response.clone()).catch(() => {});
          return response;
        }
        return await cache.match(req) || response;
      } catch {
        return await cache.match(req) || Response.error();
      }
    })());
    return;
  }

  // 3. Navigation requests (HTML pages) -> Network First with Offline Cache Fallback
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200) {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkResponse;
        })
        .catch(() => {
          return caches.match(req).then((cached) => {
            return cached || caches.match('/') || caches.match('/index.html');
          });
        })
    );
    return;
  }

  // 4. Same-origin Static Assets (CSS, JS, Logos) -> Stale While Revalidate
  event.respondWith(
    caches.match(req).then((cachedResponse) => {
      const fetchPromise = fetch(req)
        .then((networkResponse) => {
          if (networkResponse && networkResponse.status === 200 && networkResponse.type === 'basic') {
            const clone = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(req, clone));
          }
          return networkResponse;
        })
        .catch(() => cachedResponse);

      return cachedResponse || fetchPromise;
    })
  );
});

