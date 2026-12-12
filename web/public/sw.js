// Keeps the app shell on the phone so it opens at once, with or without signal.
// List data is not handled here: Firestore keeps its own offline copy.
//
// The page is served from the cache (a launch never waits on the network) and fetched
// again in the background. When the fresh page differs from the cached one (a deploy),
// the worker tells the open app, which reloads into it while nothing is in progress.
// History: stale-while-revalidate with no notice ran old code on the first launch after
// a deploy (2026-12-11); network-first fixed that but put a round trip on every launch
// (2026-12-12). Built assets have hashed names and are cached as they are fetched.
const CACHE = 'shell-v3';
const PAGE = '/index.html';

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', (e) => e.waitUntil((async () => {
  for (const name of await caches.keys()) if (name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

// Fetches the page, stores it, and tells the app if it changed since `before` (text).
async function refreshPage(cache, before, clientId) {
  const res = await fetch(PAGE, { cache: 'no-cache' });
  if (!res.ok) return res;
  const text = await res.clone().text();
  await cache.put(PAGE, res.clone());
  if (before !== null && before !== text) {
    // Drop built assets the new page no longer uses (the running page has its own loaded).
    for (const req of await cache.keys()) {
      const path = new URL(req.url).pathname;
      if (path.startsWith('/assets/') && !text.includes(path)) await cache.delete(req);
    }
    // The launching client may not exist yet while its page is still loading: retry briefly.
    for (let i = 0; i < 20; i++) {
      const targets = (clientId ? [await self.clients.get(clientId)] : await self.clients.matchAll({ type: 'window' })).filter(Boolean);
      if (targets.length) { targets.forEach((c) => c.postMessage({ type: 'page-updated' })); break; }
      await new Promise((r) => setTimeout(r, 250));
    }
  }
  return res;
}

async function page(e) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(PAGE);
  const before = cached ? await cached.clone().text() : null;
  const fresh = refreshPage(cache, before, e.resultingClientId);
  if (cached) { e.waitUntil(fresh.catch(() => {})); return cached; }
  return fresh;
}

self.addEventListener('message', (e) => {
  if (e.data?.type !== 'check-page') return;
  e.waitUntil((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(PAGE);
    await refreshPage(cache, cached ? await cached.text() : null, e.source?.id).catch(() => {});
  })());
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/__/')) return;
  if (e.request.mode === 'navigate') { e.respondWith(page(e)); return; }
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const cached = await cache.match(e.request);
    // Only real files are kept: a missing asset answered with the page must not stick.
    const fresh = fetch(e.request).then((res) => {
      if (res.ok && !(res.headers.get('content-type') || '').includes('text/html')) cache.put(e.request, res.clone());
      return res;
    });
    if (cached) { fresh.catch(() => {}); return cached; }
    return fresh;
  })());
});
