/**
 * Service worker «Мафии» (§4.9, UI-10): оболочка приложения и медиапакет лежат в
 * кэше, поэтому PWA открывается офлайн и не дёргает сеть за звуком. Партия
 * офлайн не играется — сокет всегда идёт в сеть.
 *
 * Стратегии:
 * - навигация — сеть, при обрыве кэш `index.html` (офлайн-оболочка);
 * - `/assets/` (хеши Vite) и `/media/` — кэш, затем сеть;
 * - остальные GET — сеть с обновлением кэша, при обрыве кэш.
 */
const VERSION = 'mafia-v1';
const SHELL_CACHE = `${VERSION}-shell`;
const MEDIA_CACHE = `${VERSION}-media`;

const SHELL = [
  '/',
  '/host',
  '/play',
  '/manifest.webmanifest',
  '/favicon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/apple-touch-icon.png',
];

const NEVER_CACHE = ['/socket.io', '/api/', '/health', '/r/'];

self.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL_CACHE);
      await Promise.all(
        SHELL.map((url) => cache.add(new Request(url, { cache: 'reload' })).catch(() => undefined)),
      );
      await self.skipWaiting();
    })(),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(
        names.filter((name) => !name.startsWith(VERSION)).map((name) => caches.delete(name)),
      );
      await self.clients.claim();
    })(),
  );
});

function isCacheable(request, url) {
  if (request.method !== 'GET') {
    return false;
  }
  if (url.origin !== self.location.origin) {
    return false;
  }
  if (NEVER_CACHE.some((prefix) => url.pathname.startsWith(prefix))) {
    return false;
  }
  // Частичные ответы (Range) кэшировать нельзя: иначе плеер получит обрывок.
  return !request.headers.has('range');
}

async function put(cacheName, request, response) {
  if (!response || response.status !== 200 || response.type !== 'basic') {
    return response;
  }
  const cache = await caches.open(cacheName);
  await cache.put(request, response.clone());
  return response;
}

async function networkFirst(request) {
  try {
    const response = await fetch(request);
    return await put(SHELL_CACHE, request, response);
  } catch (error) {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) {
      return cached;
    }
    const shell = await caches.match('/');
    if (request.mode === 'navigate' && shell) {
      return shell;
    }
    throw error;
  }
}

async function cacheFirst(request, cacheName) {
  const cached = await caches.match(request);
  if (cached) {
    return cached;
  }
  const response = await fetch(request);
  return put(cacheName, request, response);
}

async function staleWhileRevalidate(event, request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then((response) => put(SHELL_CACHE, request, response))
    .catch(() => undefined);
  if (cached) {
    event.waitUntil(network);
    return cached;
  }
  const response = await network;
  if (response) {
    return response;
  }
  throw new Error('нет сети и нет кэша');
}

/** Ответ для навигации, когда нет ни сети, ни кэша. */
function offlinePage() {
  return new Response(
    '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
      '<title>Нет связи</title><body style="background:#0b0b12;color:#f5f1e6;font:16px system-ui;padding:24px">' +
      '<h1 style="color:#e8b64c">Нет связи</h1><p>Откройте приложение, когда появится интернет. ' +
      'Партия без сети не идёт.</p></body>',
    { headers: { 'Content-Type': 'text/html; charset=utf-8' }, status: 200 },
  );
}

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  if (!isCacheable(event.request, url)) {
    return;
  }

  if (event.request.mode === 'navigate') {
    event.respondWith(
      networkFirst(event.request).catch(() => offlinePage()),
    );
    return;
  }

  if (url.pathname.startsWith('/media/') || url.pathname.startsWith('/assets/')) {
    event.respondWith(cacheFirst(event.request, MEDIA_CACHE));
    return;
  }

  event.respondWith(staleWhileRevalidate(event, event.request));
});
