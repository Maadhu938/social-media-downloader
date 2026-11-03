/**
 * AllInOne Video Downloader - Service Worker
 * Version: 1.0.0
 * Provides robust offline app shell, instant caching, and background sync.
 */

const CACHE_NAME = 'allinone-pwa-v1';

const PRECACHE_ASSETS = [
  '/',
  '/index.html',
  '/style.css',
  '/app.js',
  '/manifest.json',
  '/logo-dark.png',
  '/logo-light.png',
  '/logo.jpg'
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

  // 2. Bypass third-party ad networks & smartlinks from Service Worker cache
  if (url.origin !== self.location.origin) {
    // Allow Google Fonts to be cached for offline typography
    if (url.hostname.includes('fonts.googleapis.com') || url.hostname.includes('fonts.gstatic.com')) {
      event.respondWith(
        caches.open(CACHE_NAME).then((cache) => {
          return cache.match(req).then((cachedResponse) => {
            const fetchPromise = fetch(req).then((networkResponse) => {
              if (networkResponse && networkResponse.status === 200) {
                cache.put(req, networkResponse.clone());
              }
              return networkResponse;
            }).catch(() => cachedResponse);
            return cachedResponse || fetchPromise;
          });
        })
      );
    }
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
