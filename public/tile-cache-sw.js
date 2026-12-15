/* Earth Twin tile cache.
 *
 * Map tiles (imagery, elevation, labels) are fetched cache-first from the browser's Cache Storage,
 * so revisiting a place is instant and costs no bandwidth. Only tile requests to known tile hosts are
 * touched; everything else (the app, APIs, Google 3D tiles, anything with credentials) goes straight
 * to the network untouched.
 *
 *  - cache-first; entries older than REFRESH_AFTER_MS are re-fetched in the background
 *    (stale-while-revalidate) and anything older than MAX_AGE_MS is not served stale
 *  - bounded: when more than MAX_ENTRIES are stored the oldest are evicted
 *  - opaque (no-cors) responses are never stored: each one is billed ~7 MB against the storage quota
 */
const CACHE = 'earth-twin-tiles-v1';
const MAX_ENTRIES = 9000; // ~150-250 MB at typical tile sizes
const MAX_AGE_MS = 30 * 24 * 3600 * 1000;
const REFRESH_AFTER_MS = 7 * 24 * 3600 * 1000;
const TRIM_EVERY = 64; // stores between size checks

const TILE_HOSTS = [
  /^services\.arcgisonline\.com$/,
  /^elevation-tiles-prod\.s3\.amazonaws\.com$/,
  /^[abc]\.tile\.openstreetmap\.org$/,
  /^([abcd]\.)?basemaps\.cartocdn\.com$/,
  /^tiles\.openfreemap\.org$/,
  /^gibs\.earthdata\.nasa\.gov$/
];
// .../tile/{z}/{y}/{x}  or  .../{z}/{x}/{y}[.png|.jpg|.pbf|.webp|.mvt]
const TILE_PATH = /\/(tile\/)?\d{1,2}\/\d+\/\d+(\.\w{2,5})?$/;

const isTileRequest = (url) =>
  TILE_HOSTS.some((re) => re.test(url.hostname)) && TILE_PATH.test(url.pathname);

self.addEventListener('install', () => self.skipWaiting());

self.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      const names = await caches.keys();
      await Promise.all(names.filter((n) => n.startsWith('earth-twin-tiles-') && n !== CACHE).map((n) => caches.delete(n)));
      await self.clients.claim();
    })()
  );
});

let storesSinceTrim = 0;

async function store(cache, request, response) {
  const blob = await response.blob();
  const headers = new Headers(response.headers);
  headers.set('x-cached-at', String(Date.now()));
  await cache.put(request, new Response(blob, { status: response.status, statusText: response.statusText, headers }));
  if (++storesSinceTrim >= TRIM_EVERY) {
    storesSinceTrim = 0;
    const keys = await cache.keys(); // insertion order: oldest first
    const extra = keys.length - MAX_ENTRIES;
    for (let i = 0; i < extra; i++) await cache.delete(keys[i]);
  }
}

const cacheable = (res) => res && res.ok && (res.type === 'basic' || res.type === 'cors');

async function refresh(cache, request) {
  try {
    const res = await fetch(request);
    if (cacheable(res)) await store(cache, request, res);
  } catch (e) {
    /* offline: keep what we have */
  }
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (!isTileRequest(url)) return;

  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(req);
      if (hit) {
        const age = Date.now() - Number(hit.headers.get('x-cached-at') || 0);
        if (age < MAX_AGE_MS) {
          if (age > REFRESH_AFTER_MS) event.waitUntil(refresh(cache, req));
          return hit;
        }
      }
      try {
        const res = await fetch(req);
        if (cacheable(res)) event.waitUntil(store(cache, req, res.clone()));
        return res;
      } catch (e) {
        if (hit) return hit; // offline: stale beats nothing
        throw e;
      }
    })()
  );
});

self.addEventListener('message', (event) => {
  const port = event.ports && event.ports[0];
  if (!port) return;
  const type = event.data && event.data.type;
  event.waitUntil(
    (async () => {
      const cache = await caches.open(CACHE);
      if (type === 'stats') {
        const keys = await cache.keys();
        port.postMessage({ entries: keys.length, maxEntries: MAX_ENTRIES });
      } else if (type === 'clear') {
        const keys = await cache.keys();
        await Promise.all(keys.map((k) => cache.delete(k)));
        port.postMessage({ cleared: keys.length });
      }
    })()
  );
});
