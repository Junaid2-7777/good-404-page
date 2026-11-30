// 404 — tiny pixel-art toolkit shared by every scene.
// Everything is drawn into small low-resolution canvases and scaled up with
// nearest-neighbour sampling by the app, so 1 unit here = 1 art pixel.

import { PALETTE } from './palette.js';

/* ------------------------------------------------------------------ */
/* canvases                                                            */
/* ------------------------------------------------------------------ */

/** Create an offscreen canvas + 2D context with smoothing disabled. */
export function makeCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(w));
  c.height = Math.max(1, Math.round(h));
  const g = c.getContext('2d', { willReadFrequently: false });
  g.imageSmoothingEnabled = false;
  return { c, g };
}

/* ------------------------------------------------------------------ */
/* deterministic randomness                                            */
/* ------------------------------------------------------------------ */

/** FNV-1a 32-bit hash of a string. */
export function hash32(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** mulberry32 PRNG → function returning floats in [0, 1). */
export function rng(seed) {
  let a = seed >>> 0;
  const r = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  r.int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1)); // inclusive
  r.pick = (arr) => arr[Math.floor(r() * arr.length)];
  r.chance = (p) => r() < p;
  r.range = (lo, hi) => lo + r() * (hi - lo);
  return r;
}

/* ------------------------------------------------------------------ */
/* colour                                                              */
/* ------------------------------------------------------------------ */

export function hexToRgb(hex) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

export function rgbToHex(r, g, b) {
  return '#' + ((1 << 24) | (r << 16) | (g << 8) | b).toString(16).slice(1);
}

/** Linear mix of two hex colours (t = 0 → a, 1 → b). */
export function mix(a, b, t) {
  const A = hexToRgb(a), B = hexToRgb(b);
  return rgbToHex(
    Math.round(A[0] + (B[0] - A[0]) * t),
    Math.round(A[1] + (B[1] - A[1]) * t),
    Math.round(A[2] + (B[2] - A[2]) * t),
  );
}

/** rgba() string from a hex colour. */
export function rgba(hex, a) {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r},${g},${b},${a})`;
}

const lutCache = new Map();
function paletteRGB(pal) {
  let entry = lutCache.get(pal);
  if (!entry) {
    entry = { rgb: pal.map(hexToRgb), memo: new Map() };
    lutCache.set(pal, entry);
  }
  return entry;
}

/** Nearest palette colour (perceptually weighted RGB distance). Returns [r,g,b]. */
export function nearest(r, g, b, pal = PALETTE) {
  const P = paletteRGB(pal);
  const key = (r << 16) | (g << 8) | b;
  const hit = P.memo.get(key);
  if (hit) return hit;
  let best = P.rgb[0], bd = Infinity;
  for (const c of P.rgb) {
    const dr = r - c[0], dg = g - c[1], db = b - c[2];
    const rm = (r + c[0]) / 2;
    const d = (2 + rm / 256) * dr * dr + 4 * dg * dg + (2 + (255 - rm) / 256) * db * db;
    if (d < bd) { bd = d; best = c; }
  }
  P.memo.set(key, best);
  return best;
}

/* ------------------------------------------------------------------ */
/* ordered dithering                                                   */
/* ------------------------------------------------------------------ */

/** 4×4 Bayer matrix, values 0..15. */
export const BAYER4 = [
  [0, 8, 2, 10],
  [12, 4, 14, 6],
  [3, 11, 1, 9],
  [15, 7, 13, 5],
];

/** Bayer threshold in (0,1) for an art pixel. */
export const bayer = (x, y) => (BAYER4[y & 3][x & 3] + 0.5) / 16;

/** Fill a rect with `a`, sprinkling `b` with ordered dithering at density t (0..1). */
export function ditherRect(g, x, y, w, h, a, b, t) {
  if (a) { g.fillStyle = a; g.fillRect(x, y, w, h); }
  if (t <= 0) return;
  g.fillStyle = b;
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      if (bayer(x + i, y + j) < t) g.fillRect(x + i, y + j, 1, 1);
    }
  }
}

/**
 * Vertical banded gradient through a list of colours with dithered seams.
 * Looks like a 16-bit sky / wall falloff, never a smooth CSS gradient.
 */
export function ditherGradientV(g, x, y, w, h, colors) {
  const n = colors.length - 1;
  for (let j = 0; j < h; j++) {
    const f = (j / Math.max(1, h - 1)) * n;
    const i0 = Math.min(n - 1, Math.floor(f));
    const t = f - i0;
    for (let i = 0; i < w; i++) {
      g.fillStyle = bayer(x + i, y + j) < t ? colors[i0 + 1] : colors[i0];
      g.fillRect(x + i, y + j, 1, 1);
    }
  }
}

/**
 * Dithered radial light pool: brightens pixels toward `color` inside radius r.
 * strength 0..1. Use on pre-rendered layers (it's per-pixel).
 */
export function ditherGlow(g, cx, cy, rx, ry, color, strength = 1) {
  g.fillStyle = color;
  const x0 = Math.floor(cx - rx), x1 = Math.ceil(cx + rx);
  const y0 = Math.floor(cy - ry), y1 = Math.ceil(cy + ry);
  for (let y = y0; y <= y1; y++) {
    for (let x = x0; x <= x1; x++) {
      const dx = (x - cx) / rx, dy = (y - cy) / ry;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d >= 1) continue;
      const k = (1 - d) * (1 - d) * strength;
      if (bayer(x, y) < k) g.fillRect(x, y, 1, 1);
    }
  }
}

/* ------------------------------------------------------------------ */
/* primitives (all integer pixels, no anti-aliasing)                   */
/* ------------------------------------------------------------------ */

export function px(g, x, y, color) {
  g.fillStyle = color;
  g.fillRect(x | 0, y | 0, 1, 1);
}

export function rect(g, x, y, w, h, color) {
  g.fillStyle = color;
  g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h));
}

/** Bresenham line. */
export function line(g, x0, y0, x1, y1, color) {
  x0 |= 0; y0 |= 0; x1 |= 0; y1 |= 0;
  g.fillStyle = color;
  const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
  const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
  let err = dx + dy;
  for (;;) {
    g.fillRect(x0, y0, 1, 1);
    if (x0 === x1 && y0 === y1) break;
    const e2 = 2 * err;
    if (e2 >= dy) { err += dy; x0 += sx; }
    if (e2 <= dx) { err += dx; y0 += sy; }
  }
}

/** Filled pixel ellipse. */
export function ellipse(g, cx, cy, rx, ry, color) {
  g.fillStyle = color;
  for (let y = -ry; y <= ry; y++) {
    const w = Math.round(rx * Math.sqrt(Math.max(0, 1 - (y * y) / (ry * ry + 0.0001))));
    g.fillRect(Math.round(cx - w), Math.round(cy + y), w * 2 + 1, 1);
  }
}

/** Speckle noise: `density` share of pixels in the rect get a random colour from `colors`. */
export function speckle(g, x, y, w, h, colors, density, rand) {
  const n = Math.round(w * h * density);
  for (let i = 0; i < n; i++) {
    g.fillStyle = colors[(rand() * colors.length) | 0];
    g.fillRect(x + ((rand() * w) | 0), y + ((rand() * h) | 0), 1, 1);
  }
}

/* ------------------------------------------------------------------ */
/* sprites                                                             */
/* ------------------------------------------------------------------ */

/**
 * Build a sprite from string rows. Each char maps to a colour via `map`;
 * '.' and ' ' are transparent.
 *   sprite(['.aa.', 'abba'], { a: C.umber2, b: C.amber3 })
 */
export function sprite(rows, map) {
  const h = rows.length, w = Math.max(...rows.map((r) => r.length));
  const { c, g } = makeCanvas(w, h);
  for (let y = 0; y < h; y++) {
    const row = rows[y];
    for (let x = 0; x < row.length; x++) {
      const ch = row[x];
      if (ch === '.' || ch === ' ') continue;
      const col = map[ch];
      if (!col) continue;
      g.fillStyle = col;
      g.fillRect(x, y, 1, 1);
    }
  }
  return c;
}

/** Draw a canvas/sprite at integer coords, optionally mirrored horizontally. */
export function blit(g, src, x, y, flip = false) {
  x = Math.round(x); y = Math.round(y);
  if (!flip) { g.drawImage(src, x, y); return; }
  g.save();
  g.translate(x + src.width, y);
  g.scale(-1, 1);
  g.drawImage(src, 0, 0);
  g.restore();
}

/**
 * Turn an anti-aliased vector drawing into crisp pixel art, in place:
 *  1. alpha is thresholded to 0/255,
 *  2. every colour snaps to the nearest palette entry,
 *  3. optional 1px outline is added around the silhouette.
 * Draw characters/props with normal canvas paths, then pixelize().
 */
export function pixelize(canvas, { threshold = 0.5, palette = PALETTE, outline = null, outlineInner = false } = {}) {
  const g = canvas.getContext('2d');
  const w = canvas.width, h = canvas.height;
  const img = g.getImageData(0, 0, w, h);
  const d = img.data;
  const cut = Math.round(threshold * 255);
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] < cut) { d[i + 3] = 0; continue; }
    // un-premultiply-ish: canvas data is straight alpha already
    const [r, gg, b] = nearest(d[i], d[i + 1], d[i + 2], palette);
    d[i] = r; d[i + 1] = gg; d[i + 2] = b; d[i + 3] = 255;
  }
  if (outline) {
    const [or, og, ob] = hexToRgb(outline);
    const solid = new Uint8Array(w * h);
    for (let i = 0; i < w * h; i++) solid[i] = d[i * 4 + 3] ? 1 : 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        const on = solid[i];
        const n =
          (x > 0 && solid[i - 1]) || (x < w - 1 && solid[i + 1]) ||
          (y > 0 && solid[i - w]) || (y < h - 1 && solid[i + w]);
        let paint = false;
        if (!on && n) paint = true; // outer outline
        if (outlineInner && on) {
          const edge =
            x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
            !solid[i - 1] || !solid[i + 1] || !solid[i - w] || !solid[i + w];
          if (edge) paint = true;
        }
        if (paint) {
          const k = i * 4;
          d[k] = or; d[k + 1] = og; d[k + 2] = ob; d[k + 3] = 255;
        }
      }
    }
  }
  g.putImageData(img, 0, 0);
  return canvas;
}

/** Render `fn(g)` into a fresh w×h canvas, pixelize it, return the canvas. */
export function bake(w, h, fn, opts) {
  const { c, g } = makeCanvas(w, h);
  g.imageSmoothingEnabled = false;
  fn(g, c);
  return pixelize(c, opts);
}

/* ------------------------------------------------------------------ */
/* misc                                                                */
/* ------------------------------------------------------------------ */

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;
export const smooth = (t) => t * t * (3 - 2 * t);
export const ease = {
  outCubic: (t) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: (t) => 1 + 2.70158 * Math.pow(t - 1, 3) + 1.70158 * Math.pow(t - 1, 2),
};

/** Shared reduced-motion flag (read live). */
export const prefersReducedMotion = () =>
  typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
