#!/usr/bin/env node
// 404 — deployment checker (zero dependencies, Node 18+).
//
//   node tools/check-404.mjs [baseUrl]      default: http://localhost:4040
//   node tools/check-404.mjs https://good-404-page.vercel.app
//
// Verifies the hackathon hard rules that a server can break:
//   • '/' is 200; shallow, nested and trailing-slash misses are a real 404 (no redirects)
//     and serve the 404 page (marker: data-page="404");
//   • every asset the page references (HTML → CSS/JS → imports, url(), asset paths) is 200
//     with a sensible MIME type, all subresources are root-relative and self-hosted;
//   • /sw.js is 200 JavaScript; /api/notes is 200 JSON.
// Prints a ✓/✗ table and exits 1 if anything failed.

const BASE = (process.argv[2] || 'http://localhost:4040').replace(/\/+$/, '');
const MARKER = 'data-page="404"';
const TIMEOUT_MS = 15000;
const MAX_ASSETS = 200;

const MISSING = ['/this-route-does-not-exist', '/deep/lost/page', '/a/b/c/', '/wrok'];

const ASSET_EXT = 'm?js|css|json|woff2?|ttf|otf|png|webp|svg|gif|jpe?g|ogg|mp3|wav|webmanifest|ico';
const QUOTED_REF = new RegExp(`(['"\`])((?:\\.{1,2}/|/)[\\w\\-./%@~]+\\.(?:${ASSET_EXT}))(?:[?#][^'"\`\\s]*)?\\1`, 'gi');
const CSS_URL = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/gi;
const MIME = {
  js: /javascript/, mjs: /javascript/, css: /text\/css/, json: /json/,
  woff: /font\/woff|application\/(x-)?font-woff|octet-stream/, woff2: /font\/woff2|octet-stream/,
  ttf: /font\/ttf|font\/sfnt|application\/(x-)?font|octet-stream/, png: /image\/png/, webp: /image\/webp/,
  svg: /image\/svg\+xml/, ico: /image\/(x-icon|vnd\.microsoft\.icon)/,
};

const rows = [];
const record = (ok, code, path, note = '') => rows.push({ ok, code: String(code), path, note });

async function get(path, init = {}) {
  return fetch(BASE + path, {
    redirect: 'manual', // a 30x must fail the 404 checks, not be followed
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'user-agent': 'check-404/1 (+local deploy checker)' },
    ...init,
  });
}

function isRedirect(res) {
  return res.status >= 300 && res.status < 400;
}

// ---------------------------------------------------------------------------
// Pages

async function checkPage(path, expected) {
  try {
    const res = await get(path);
    const body = await res.text();
    if (isRedirect(res)) {
      record(false, res.status, path, `redirect → ${res.headers.get('location') || '?'}`);
      return null;
    }
    if (res.status !== expected) {
      record(false, res.status, path, `expected ${expected}`);
      return null;
    }
    if (expected !== 404) {
      record(true, res.status, path);
      return body;
    }
    const type = res.headers.get('content-type') || '';
    if (!/text\/html/.test(type)) record(false, res.status, path, `not HTML (${type || 'no type'})`);
    else if (!body.includes(MARKER)) record(false, res.status, path, `status ok, but 404 page marker ${MARKER} missing`);
    else record(true, res.status, path, '404 page served');
    return body; // still scanned for assets even if the marker is missing
  } catch (err) {
    record(false, 'ERR', path, err.cause?.code || err.name || String(err));
    return null;
  }
}

// ---------------------------------------------------------------------------
// HTML hygiene: root-relative, self-hosted subresources

const SKIP_SCHEMES = /^(?:#|mailto:|tel:|data:|blob:|javascript:|about:)/i;
const FETCHING_RELS = /\b(?:stylesheet|preload|modulepreload|prefetch|icon|apple-touch-icon|manifest|preconnect|dns-prefetch)\b/i;

function checkHtmlUrls(html) {
  let bad = 0;
  for (const m of html.matchAll(/\b(?:src|href|poster)\s*=\s*["']([^"']*)["']/gi)) {
    const v = m[1].trim();
    if (!v || SKIP_SCHEMES.test(v) || v.startsWith('/') || /^[a-z][a-z0-9+.-]*:/i.test(v)) continue;
    record(false, 'REL', v, 'relative URL in 404 page breaks nested paths — use /assets/404/…');
    bad++;
  }
  const external = [];
  for (const m of html.matchAll(/<(?:script|img|source|audio|video|iframe|embed|track)\b[^>]*?\bsrc\s*=\s*["']([^"']+)["']/gi)) {
    if (/^(?:https?:)?\/\//i.test(m[1])) external.push(m[1]);
  }
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    const rel = (tag.match(/\brel\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    const href = (tag.match(/\bhref\s*=\s*["']([^"']+)["']/i) || [])[1] || '';
    if (FETCHING_RELS.test(rel) && /^(?:https?:)?\/\//i.test(href)) external.push(href);
  }
  for (const url of external) {
    record(false, 'EXT', url, 'external request — self-host it');
    bad++;
  }
  if (!bad) record(true, 'OK', '404 page URLs', 'root-relative, no external subresources');
}

// ---------------------------------------------------------------------------
// Assets: crawl references from the served 404 page

function findRefs(text, baseUrl) {
  // Inline data: URIs (e.g. an SVG noise filter's url(#n)) are not fetches — drop them first.
  text = text.replace(/url\(\s*(['"])data:[\s\S]*?\1\s*\)/g, '');
  const out = new Set();
  const origin = new URL(BASE).origin;
  const add = (raw) => {
    if (!raw || raw.startsWith('data:') || raw.includes('${')) return;
    try {
      const u = new URL(raw, baseUrl);
      if (u.origin === origin && !u.pathname.startsWith('/api/')) out.add(u.pathname);
    } catch { /* not a URL */ }
  };
  for (const m of text.matchAll(QUOTED_REF)) add(m[2]);
  // url() only means a fetch in CSS/HTML; in JS it would match `new URL(x)`.
  if (/\.css$|\.html$|\/[^.]*$/i.test(new URL(baseUrl).pathname)) for (const m of text.matchAll(CSS_URL)) add(m[1]);
  return out;
}

function externalImports(text) {
  const found = [];
  for (const m of text.matchAll(/(?:\bfrom|\bimport\s*\(?|@import(?:\s+url\()?)\s*['"]((?:https?:)?\/\/[^'"]+)['"]/gi)) found.push(m[1]);
  return found;
}

async function checkAssets(html, pageUrl) {
  const queue = [...findRefs(html, pageUrl)];
  const seen = new Set();
  let count = 0;
  while (queue.length && seen.size < MAX_ASSETS) {
    const path = queue.shift();
    if (seen.has(path) || path === '/sw.js') continue; // the worker is checked on its own below
    seen.add(path);
    try {
      const res = await get(path);
      const ext = (path.match(/\.([a-z0-9]+)$/i) || [])[1]?.toLowerCase() || '';
      const type = res.headers.get('content-type') || '';
      if (res.status !== 200) {
        record(false, res.status, path, isRedirect(res) ? 'redirect' : 'broken asset');
        await res.arrayBuffer().catch(() => {});
        continue;
      }
      if (MIME[ext] && !MIME[ext].test(type)) {
        record(false, res.status, path, `wrong MIME: ${type || 'none'}`);
        await res.arrayBuffer().catch(() => {});
        continue;
      }
      if (/^(?:m?js|css)$/.test(ext)) {
        const text = await res.text();
        for (const url of externalImports(text)) record(false, 'EXT', `${path} → ${url}`, 'external import');
        for (const ref of findRefs(text, BASE + path)) if (!seen.has(ref)) queue.push(ref);
      } else {
        await res.arrayBuffer();
      }
      record(true, res.status, path, type.split(';')[0]);
      count++;
    } catch (err) {
      record(false, 'ERR', path, err.cause?.code || err.name || String(err));
    }
  }
  if (!seen.size) record(false, '—', '/assets/404/*', 'the 404 page references no assets');
  return count;
}

// ---------------------------------------------------------------------------
// Service worker and guestbook API

async function checkServiceWorker() {
  try {
    const res = await get('/sw.js');
    const type = res.headers.get('content-type') || '';
    await res.arrayBuffer();
    const ok = res.status === 200 && /javascript/.test(type);
    record(ok, res.status, '/sw.js', ok ? type.split(';')[0] : `expected 200 JavaScript (${type || 'no type'})`);
  } catch (err) {
    record(false, 'ERR', '/sw.js', err.cause?.code || err.name || String(err));
  }
}

async function checkNotes() {
  try {
    const res = await get('/api/notes');
    const text = await res.text();
    if (res.status !== 200) return record(false, res.status, '/api/notes', 'expected 200');
    let data;
    try { data = JSON.parse(text); } catch { return record(false, res.status, '/api/notes', 'not JSON'); }
    const shapeOk = typeof data.enabled === 'boolean' && Array.isArray(data.notes) && Number.isFinite(data.count);
    record(shapeOk, res.status, '/api/notes', shapeOk
      ? `JSON · guestbook ${data.enabled ? 'shared' : 'off (local only)'} · ${data.count} notes`
      : 'JSON shape should be { enabled, notes[], count }');
  } catch (err) {
    record(false, 'ERR', '/api/notes', err.cause?.code || err.name || String(err));
  }
}

// ---------------------------------------------------------------------------

function printTable() {
  const codeW = Math.max(4, ...rows.map((r) => r.code.length));
  const pathW = Math.min(48, Math.max(4, ...rows.map((r) => r.path.length)));
  console.log(`\n404 checks against ${BASE}\n`);
  console.log(`   ${'code'.padEnd(codeW)}  ${'path'.padEnd(pathW)}  note`);
  console.log(`   ${'-'.repeat(codeW)}  ${'-'.repeat(pathW)}  ${'-'.repeat(24)}`);
  for (const r of rows) {
    const path = r.path.length > pathW ? `${r.path.slice(0, pathW - 1)}…` : r.path;
    console.log(`${r.ok ? '✓' : '✗'}  ${r.code.padEnd(codeW)}  ${path.padEnd(pathW)}  ${r.note}`);
  }
  const failed = rows.filter((r) => !r.ok).length;
  console.log(`\n${failed ? `✗ ${failed} of ${rows.length} checks failed` : `✓ all ${rows.length} checks passed`}\n`);
  return failed;
}

async function main() {
  await checkPage('/', 200);
  let page404 = null;
  for (const path of MISSING) {
    const body = await checkPage(path, 404);
    if (path === '/deep/lost/page' && body) page404 = body; // nested: the hardest case for asset URLs
    page404 ||= body;
  }
  if (page404) {
    checkHtmlUrls(page404);
    await checkAssets(page404, `${BASE}/deep/lost/page`);
  } else {
    record(false, '—', '/assets/404/*', 'skipped: no 404 page to scan');
  }
  await checkServiceWorker();
  await checkNotes();
  process.exitCode = printTable() ? 1 : 0;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
