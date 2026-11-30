// 404 — "Guestbook of the lost" (Vercel Node.js serverless function, no dependencies).
//
// Notes are templated: a note is two small integers { a, b } that index phrase
// fragments in assets/404/i18n.js (NOTE_PARTS), plus a server timestamp.
// No free text is ever accepted or stored.
//
//   GET  /api/notes            → 200 { enabled, notes: [{ a, b, ts }] (newest 12), count }
//   POST /api/notes  {a, b}    → 200 { ok: true, enabled: true, note, count }
//                               → 200 { ok: false, reason: 'invalid' | 'slow' | 'unavailable', enabled }
//
// Storage: Upstash Redis over its REST API. Set either pair of env vars
// (the Vercel Marketplace Upstash integration injects the KV_* pair):
//   KV_REST_API_URL + KV_REST_API_TOKEN   or   UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN
// Without them the guestbook reports { enabled: false } and the page keeps notes locally.
// Every expected outcome is HTTP 200 so the browser console stays clean.

'use strict';

const { createHash } = require('node:crypto');

const MAX_INDEX = 63; // accepted range for a and b (NOTE_PARTS may grow up to 64 entries)
const SHOW = 12; // notes returned by GET
const KEEP = 200; // notes kept in the list
const RATE_SECONDS = 300; // one note per visitor per 5 minutes
const DAILY_MAX = 3; // notes per visitor per day
const HOURLY_MAX = 60; // notes per hour from everyone together (flood guard)
const TIMEOUT_MS = 4000;
const MAX_BODY = 1024; // bytes

const KEY_LIST = 'station404:notes';
const KEY_TOTAL = 'station404:notes:total';
const KEY_RATE = 'station404:rate:';
const KEY_DAY = 'station404:day:';
const KEY_HOUR = 'station404:hour';

/** Upstash REST credentials, or null when the guestbook is not configured. */
function redisConfig() {
  const env = process.env;
  const pairs = [
    [env.KV_REST_API_URL, env.KV_REST_API_TOKEN],
    [env.UPSTASH_REDIS_REST_URL, env.UPSTASH_REDIS_REST_TOKEN],
  ];
  for (const [url, token] of pairs) {
    if (url && token) return { url: url.replace(/\/+$/, ''), token };
  }
  return null;
}

/** POST a command (or a pipeline of commands) to Upstash; throws on any failure. */
async function redis(cfg, body, pipeline = false) {
  const init = {
    method: 'POST',
    headers: { Authorization: `Bearer ${cfg.token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(TIMEOUT_MS);
  const res = await fetch(pipeline ? `${cfg.url}/pipeline` : cfg.url, init);
  if (!res.ok) throw new Error(`redis ${res.status}`);
  const data = await res.json();
  const list = pipeline ? data : [data];
  for (const item of list) if (item && item.error) throw new Error('redis error');
  return pipeline ? list.map((item) => item.result) : data.result;
}

function send(res, status, payload, extra = {}) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
  res.end(JSON.stringify(payload));
}

/** Integer in [0, MAX_INDEX] from a number or a short digit string; otherwise null. */
function toIndex(v) {
  if (typeof v === 'string' && /^\d{1,2}$/.test(v)) v = Number(v);
  return Number.isInteger(v) && v >= 0 && v <= MAX_INDEX ? v : null;
}

/** Parse a stored list entry, dropping anything malformed. */
function parseNote(raw) {
  try {
    const n = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const a = toIndex(n && n.a);
    const b = toIndex(n && n.b);
    const ts = Number(n && n.ts);
    return a === null || b === null || !Number.isFinite(ts) ? null : { a, b, ts };
  } catch {
    return null;
  }
}

/** Request body as an object (Vercel pre-parses JSON; plain Node gives us a stream). */
async function readBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === 'object' && !Buffer.isBuffer(req.body)) return req.body;
    return JSON.parse(String(req.body) || '{}');
  }
  let raw = '';
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > MAX_BODY) throw new Error('too large');
  }
  return JSON.parse(raw || '{}');
}

/** Short salted hash of the caller's IP: enough for rate limits, useless for tracking. */
function visitorKey(req) {
  const fwd = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
  const ip = fwd || String(req.headers['x-real-ip'] || '') || (req.socket && req.socket.remoteAddress) || 'unknown';
  return createHash('sha256').update(`station404|${ip}`).digest('hex').slice(0, 20);
}

async function list(cfg) {
  const [items, length, total] = await redis(
    cfg,
    [
      ['LRANGE', KEY_LIST, '0', String(SHOW - 1)],
      ['LLEN', KEY_LIST],
      ['GET', KEY_TOTAL],
    ],
    true
  );
  const notes = (Array.isArray(items) ? items : []).map(parseNote).filter(Boolean);
  const count = Math.max(Number(length) || 0, Number(total) || 0);
  return { enabled: true, notes, count };
}

async function add(cfg, req, body) {
  const a = toIndex(body && body.a);
  const b = toIndex(body && body.b);
  if (a === null || b === null) return { ok: false, reason: 'invalid', enabled: true };

  // The same words as the newest note on the wall: refuse the echo.
  const latest = parseNote(await redis(cfg, ['LINDEX', KEY_LIST, '0']));
  if (latest && latest.a === a && latest.b === b) return { ok: false, reason: 'duplicate', enabled: true };

  const who = visitorKey(req);
  // SET key NX EX → 'OK' the first time, null while the window is still open.
  const fresh = await redis(cfg, ['SET', KEY_RATE + who, '1', 'NX', 'EX', String(RATE_SECONDS)]);
  if (fresh !== 'OK') return { ok: false, reason: 'slow', enabled: true, retryIn: RATE_SECONDS };

  // Per-visitor daily cap and an overall hourly cap. SET … NX EX creates each
  // counter with its expiry once; INCR keeps that expiry (works on any Redis).
  const [, today, , hour] = await redis(
    cfg,
    [
      ['SET', KEY_DAY + who, '0', 'EX', '86400', 'NX'],
      ['INCR', KEY_DAY + who],
      ['SET', KEY_HOUR, '0', 'EX', '3600', 'NX'],
      ['INCR', KEY_HOUR],
    ],
    true
  );
  if (Number(today) > DAILY_MAX) return { ok: false, reason: 'limit', enabled: true };
  if (Number(hour) > HOURLY_MAX) return { ok: false, reason: 'busy', enabled: true };

  const note = { a, b, ts: Date.now() };
  const [, , total] = await redis(
    cfg,
    [
      ['LPUSH', KEY_LIST, JSON.stringify(note)],
      ['LTRIM', KEY_LIST, '0', String(KEEP - 1)],
      ['INCR', KEY_TOTAL],
    ],
    true
  );
  return { ok: true, enabled: true, note, count: Number(total) || 1 };
}

module.exports = async (req, res) => {
  const method = req.method || 'GET';
  const cfg = redisConfig();

  if (method === 'GET' || method === 'HEAD') {
    if (!cfg) return send(res, 200, { enabled: false, notes: [], count: 0 });
    try {
      return send(res, 200, await list(cfg));
    } catch {
      return send(res, 200, { enabled: false, notes: [], count: 0 });
    }
  }

  if (method === 'POST') {
    if (!cfg) return send(res, 200, { ok: false, enabled: false });
    let body;
    try {
      body = await readBody(req);
    } catch {
      return send(res, 200, { ok: false, reason: 'invalid', enabled: true });
    }
    try {
      return send(res, 200, await add(cfg, req, body));
    } catch {
      return send(res, 200, { ok: false, reason: 'unavailable', enabled: false });
    }
  }

  return send(res, 405, { ok: false, reason: 'method' }, { Allow: 'GET, HEAD, POST' });
};
