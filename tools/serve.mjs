#!/usr/bin/env node
// Zero-dependency local server that behaves like the static host in production:
//   • real files are served with 200,
//   • any missing path (shallow or nested) gets /404.html with HTTP 404,
//   • /api/notes is emulated in memory so the guestbook works offline-dev.
// Usage: node tools/serve.mjs [port]   (default 4040)

import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const PORT = Number(process.argv[2] || process.env.PORT || 4040);

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.ogg': 'audio/ogg',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

// In-memory guestbook (mirrors api/notes.js contract).
const notes = [];

async function tryFile(p) {
  try {
    const s = await stat(p);
    if (s.isDirectory()) return tryFile(join(p, 'index.html'));
    return p;
  } catch {
    return null;
  }
}

function send(res, status, body, type, extra = {}) {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...extra,
  });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    pathname = url.pathname;
  }

  if (pathname === '/api/notes') {
    if (req.method === 'POST') {
      let raw = '';
      for await (const chunk of req) raw += chunk;
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { /* ignore */ }
      const a = Number(body.a), b = Number(body.b);
      if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a > 63 || b > 63) {
        return send(res, 200, JSON.stringify({ ok: false, reason: 'invalid' }), TYPES['.json']);
      }
      if (notes[0] && notes[0].a === a && notes[0].b === b) {
        return send(res, 200, JSON.stringify({ ok: false, reason: 'duplicate', enabled: true }), TYPES['.json']);
      }
      notes.unshift({ a, b, ts: Date.now() });
      notes.length = Math.min(notes.length, 50);
      return send(res, 200, JSON.stringify({ ok: true, enabled: true }), TYPES['.json']);
    }
    return send(res, 200, JSON.stringify({ enabled: true, notes: notes.slice(0, 12), count: notes.length }), TYPES['.json']);
  }

  const target = normalize(join(ROOT, pathname));
  const inside = target === ROOT || target.startsWith(ROOT + sep);
  const file = inside ? await tryFile(target) : null;

  if (file) {
    const body = await readFile(file);
    return send(res, 200, req.method === 'HEAD' ? undefined : body, TYPES[extname(file).toLowerCase()] || 'application/octet-stream');
  }

  const fallback = await readFile(join(ROOT, '404.html')).catch(() => Buffer.from('Not found'));
  return send(res, 404, req.method === 'HEAD' ? undefined : fallback, TYPES['.html']);
});

server.listen(PORT, () => {
  console.log(`404 dev server → http://localhost:${PORT}/  (try http://localhost:${PORT}/wrok)`);
});
