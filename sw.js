/* 404 — service worker ("Works offline" side quest). Scope: '/'.
 *
 * Network-first for every same-origin GET. Online responses are passed through
 * untouched (a missing page keeps its real HTTP 404). Only when the network fails:
 *   • navigations get a cached copy of the page if there is one (e.g. '/'),
 *     otherwise the cached /404.html re-wrapped with status 404 Not Found;
 *   • assets come from the cache.
 * /api/ is never intercepted. No console output.
 *
 * Install precaches PRECACHE, then follows the references it finds inside the
 * cached HTML/CSS/JS (imports, url(), asset paths), so split modules such as
 * map-*.js or corridor-*.js are picked up without editing this file.
 * Bump VERSION whenever the shipped files change.
 */

const VERSION = '404-v2-2026-11-30';
const CACHE_PREFIX = 'station404-';
const CACHE = CACHE_PREFIX + VERSION;

// Seed list. Missing entries are skipped quietly (each file is cached on its own), but
// a missing file still shows as a failed request in DevTools, so list only files that
// ship. Fonts, glyph data and split modules (map-*.js, corridor-*.js) are found by the
// crawl through style.css and the import graph.
const PRECACHE = [
  '/404.html',
  '/assets/404/style.css',
  '/assets/404/app.js',
  '/assets/404/palette.js',
  '/assets/404/pixel.js',
  '/assets/404/font.js',
  '/assets/404/signal.js',
  '/assets/404/routes.js',
  '/assets/404/audio.js',
  '/assets/404/map.js',
  '/assets/404/characters.js',
  '/assets/404/corridor.js',
  '/assets/404/i18n.js',
  '/', // so an offline visit to the site root still shows the root page
];

const OFFLINE_PAGE = '/404.html';
const MATCH = { ignoreSearch: true, ignoreVary: true }; // offline lookups: '?v=2' or Vary must not miss
const MAX_FILES = 120; // crawl safety net
const CRAWLABLE = /\.(?:html|m?js|css)$/i;
const ASSET_EXT = 'm?js|css|json|woff2?|ttf|otf|png|webp|svg|gif|jpe?g|ogg|mp3|wav|webmanifest|ico';
// Quoted relative or root-relative path literals ending in an asset extension
// (an optional query/hash is allowed after the extension).
const QUOTED_REF = new RegExp(`(['"\`])((?:\\.{1,2}/|/)[\\w\\-./%@~]+\\.(?:${ASSET_EXT}))(?:[?#][^'"\`\\s]*)?\\1`, 'gi');
// CSS url() references, quoted or not. Only applied to CSS/HTML, never to JS.
const CSS_URL = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi;
const HAS_CSS = /\.css$|\.html$|\/$/i;

const sameOrigin = (url) => url.origin === self.location.origin;

/** Same-origin files worth keeping offline: /404.html, /, /assets/**, root icons. */
function isCacheablePath(pathname) {
  return (
    pathname === OFFLINE_PAGE ||
    pathname === '/' ||
    pathname.startsWith('/assets/') ||
    /^\/[\w.-]+\.(?:ico|png|svg|webmanifest)$/i.test(pathname)
  );
}

/** Asset references found in an HTML/CSS/JS text, resolved against its URL. */
function findRefs(text, base) {
  // Inline data: URIs (an SVG filter's url(#n), etc.) are not fetches.
  text = text.replace(/url\(\s*(['"])data:[\s\S]*?\1\s*\)/g, '');
  const out = new Set();
  const add = (raw) => {
    if (!raw || raw.startsWith('data:') || raw.includes('${') || /^(#|%23)/i.test(raw)) return;
    try {
      const u = new URL(raw, base);
      if (sameOrigin(u) && isCacheablePath(u.pathname)) out.add(u.pathname);
    } catch { /* not a URL */ }
  };
  for (const m of text.matchAll(QUOTED_REF)) add(m[2]);
  if (HAS_CSS.test(base.pathname)) for (const m of text.matchAll(CSS_URL)) add(m[1]);
  return out;
}

/** Fetch one file into the cache; returns its text when it should be crawled. */
async function cacheOne(cache, path) {
  try {
    const url = new URL(path, self.location.origin);
    const res = await fetch(url, { cache: 'no-cache', credentials: 'same-origin' });
    // /404.html may legitimately come back as a 404 on some hosts; keep it anyway.
    const usable = res.ok || (path === OFFLINE_PAGE && res.status === 404);
    if (!usable || res.type !== 'basic') return null;
    const crawl = CRAWLABLE.test(url.pathname) || path === '/';
    const text = crawl ? await res.clone().text() : null;
    await cache.put(url, res);
    return text;
  } catch {
    return null; // offline during install, or the file does not exist yet
  }
}

/** Precache the seed list plus everything it references (breadth-first, bounded). */
async function precache() {
  const cache = await caches.open(CACHE);
  const seen = new Set();
  let queue = PRECACHE.slice();
  while (queue.length && seen.size < MAX_FILES) {
    const batch = [...new Set(queue)].filter((p) => !seen.has(p)).slice(0, MAX_FILES - seen.size);
    queue = [];
    batch.forEach((p) => seen.add(p));
    const texts = await Promise.all(batch.map((p) => cacheOne(cache, p)));
    texts.forEach((text, i) => {
      if (!text) return;
      const base = new URL(batch[i], self.location.origin);
      for (const ref of findRefs(text, base)) if (!seen.has(ref)) queue.push(ref);
    });
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(precache().catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith(CACHE_PREFIX) && k !== CACHE).map((k) => caches.delete(k))))
      .catch(() => {})
      .then(() => self.clients.claim())
  );
});

/** The cached 404 page, re-wrapped so the offline answer is still an honest 404. */
async function offline404(cache) {
  const page = await cache.match(OFFLINE_PAGE, MATCH);
  if (!page) return Response.error();
  const body = await page.blob();
  const headers = new Headers({
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  return new Response(body, { status: 404, statusText: 'Not Found', headers });
}

/** Keep a fresh copy of successful same-origin asset responses (never alters `res`). */
function remember(request, res, pathname) {
  if (res.status !== 200 || res.type !== 'basic' || request.headers.has('range')) return null;
  if (!isCacheablePath(pathname)) return null;
  const copy = res.clone();
  return caches
    .open(CACHE)
    .then((cache) => cache.put(request, copy))
    .catch(() => {});
}

async function networkFirst(event, url) {
  const { request } = event;
  const isNav = request.mode === 'navigate';
  try {
    const res = await fetch(request);
    // Online: hand the response back exactly as the server sent it.
    if (!isNav || url.pathname === '/' || url.pathname === OFFLINE_PAGE) {
      const saving = remember(request, res, url.pathname);
      if (saving) event.waitUntil(saving);
    }
    return res;
  } catch {
    // Offline (or the network dropped the request).
    const cache = await caches.open(CACHE);
    const hit = await cache.match(request, MATCH);
    if (hit) return hit;
    if (isNav) return offline404(cache);
    return Response.error();
  }
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  let url;
  try { url = new URL(request.url); } catch { return; }
  if (!sameOrigin(url) || url.pathname.startsWith('/api/')) return;
  event.respondWith(networkFirst(event, url));
});
