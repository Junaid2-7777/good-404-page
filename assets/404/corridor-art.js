// 404 — corridor environment art (pre-rendered once per corridor).
//
// Everything static is baked into one world-sized canvas (1152×270 art px):
// ceiling, cables, peeling wallpaper, wainscot, props, floor deck and the
// crawlspace. Things that move or light up are returned as small sprites plus
// anchor positions so corridor.js only has to draw the moving parts per frame.
//
// Lamp light is not painted dots: we pre-compute a "lit" copy of each cone
// region (every palette colour remapped to a warmer, brighter neighbour) and
// reveal it through an ordered-dither falloff mask at four intensity levels.

import { C, PALETTE } from './palette.js';
import {
  makeCanvas, rng, bayer, ditherGlow,
  px, rect, line, ellipse, nearest, hexToRgb, clamp,
} from './pixel.js';
import { drawText, measureText, CAP_TOP, EM, LINE_H } from './font.js';

/** drawText positioned by the top of the capitals (font metrics stay in font.js). */
const capText = (g, str, x, capY, o) => drawText(g, str, x, capY - CAP_TOP, o);

/* ------------------------------------------------------------------ */
/* geometry (shared with corridor.js)                                  */
/* ------------------------------------------------------------------ */

export const WORLD_W = 1152;
export const H = 270;
export const DECK_Y = 172;      // back edge of the visible floor top
export const FLOOR_Y = 178;     // walking surface (feet)
export const UNDER_Y = 186;     // underside of the boards
export const GROUND_Y = 256;    // crawlspace dirt
export const BOARD_W = 24;
export const RAIL_Y = 126;
export const LAMPS = [64, 320, 576, 832];
export const DOOR = { x0: 1064, x1: 1116, top: 92, bottom: 176, cx: 1090 };
export const WIN = { x0: 120, y0: 54, x1: 202, y1: 120 };
export const SKY = { w: 190, h: WIN.y1 - WIN.y0, parallax: 0.5, mastX: 122, mastY: 9 };
export const REELS = [{ x: 775, y: 112 }, { x: 813, y: 112 }];
export const VU = [{ x: 841, y: 103 }, { x: 861, y: 103 }];
export const ACTIVITY = { x: 845, y: 121 };
export const ON_AIR = { x: 770, y: 64, w: 44, h: 13 };
export const ANTENNA = { x: 906, y: 95 };
// two staggered columns between the cork board and the pipes, one on the wainscot under the plaque
export const CHALK_SLOTS = [[506, 46], [626, 60], [506, 92], [626, 100], [232, 138]];

/**
 * Cool accents (palette ramps teal = radio phosphor, violet = night sky / cool shadow).
 * Fallbacks are the palette's published values so the art never breaks mid-update.
 */
export const ACC = {
  teal0: C.teal0 || '#0f3b3f', teal1: C.teal1 || '#1b6b6b', teal2: C.teal2 || '#2fa79a', teal3: C.teal3 || '#6fe0c8',
  violet0: C.violet0 || '#1a1230', violet1: C.violet1 || '#2e1f4f', violet2: C.violet2 || '#4b3478',
};

const LAMP_BULB_Y = 43;
const CONE = { w: 150, h: 212, top: 26 };

/* ------------------------------------------------------------------ */
/* small pixel helpers                                                 */
/* ------------------------------------------------------------------ */

/* The bake runs on a software canvas (willReadFrequently): there, 1px fills are
   ~3x cheaper than on a GPU canvas (and patterns are far slower), so dithering
   is plain per-pixel with one fillStyle per call. */
function softCanvas(w, h) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  const g = c.getContext('2d', { willReadFrequently: true });
  g.imageSmoothingEnabled = false;
  return { c, g };
}

/** Same contract as pixel.js ditherRect (bayer(x, y) < t). */
function dRect(g, x, y, w, h, a, b, t) {
  if (a) { g.fillStyle = a; g.fillRect(x, y, w, h); }
  if (t <= 0) return;
  g.fillStyle = b;
  for (let j = y; j < y + h; j++) for (let i = x; i < x + w; i++) if (bayer(i, j) < t) g.fillRect(i, j, 1, 1);
}

/** Dithered vertical gradient (like pixel.js ditherGradientV), one fill per row. */
function gradV(g, x, y, w, h, colors) {
  const n = colors.length - 1;
  for (let j = 0; j < h; j++) {
    const f = (j / Math.max(1, h - 1)) * n;
    const i0 = Math.min(n - 1, Math.floor(f));
    dRect(g, x, y + j, w, 1, colors[i0], colors[i0 + 1], f - i0);
  }
}

/** Collects pixels per colour, then paints each colour in one go. */
function pixelBatch() {
  const lists = new Map();
  return {
    add(x, y, col) { let l = lists.get(col); if (!l) lists.set(col, (l = [])); l.push(x, y); },
    flush(g) { for (const [col, l] of lists) { g.fillStyle = col; for (let i = 0; i < l.length; i += 2) g.fillRect(l[i], l[i + 1], 1, 1); } lists.clear(); },
  };
}

/** Point-in-polygon (pixel centre). */
function inPoly(pts, x, y) {
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i], [xj, yj] = pts[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

/** Crisp polygon fill (no anti-aliasing). Optionally marks a mask instead. */
function fillPoly(g, pts, color, mask = null, mw = 0) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of pts) { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); }
  if (color) g.fillStyle = color;
  for (let y = Math.floor(y0); y <= Math.ceil(y1); y++) {
    for (let x = Math.floor(x0); x <= Math.ceil(x1); x++) {
      if (!inPoly(pts, x + 0.5, y + 0.5)) continue;
      if (mask) { if (x >= 0 && x < mw && y >= 0) mask[y * mw + x] = 1; } else g.fillRect(x, y, 1, 1);
    }
  }
}

/** Irregular blob polygon around (cx, cy). */
function blob(R, cx, cy, rx, ry, n = 9, jag = 0.45) {
  const pts = [];
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2 + R.range(-0.2, 0.2);
    const k = 1 - jag / 2 + R() * jag;
    pts.push([cx + Math.cos(a) * rx * k, cy + Math.sin(a) * ry * k]);
  }
  return pts;
}

/** Downward-pointing torn tooth (peeled paper hanging off the ceiling line). */
function tooth(R, x, top, w, depth) {
  const tip = x + w * R.range(0.3, 0.7);
  const pts = [[x, top], [x + w, top]];
  pts.push([x + w - R.range(0, w * 0.25), top + depth * R.range(0.2, 0.5)]);
  pts.push([tip + R.range(0, 2), top + depth]);
  pts.push([tip - R.range(1, 3), top + depth * R.range(0.75, 0.95)]);
  pts.push([x + R.range(0, w * 0.25), top + depth * R.range(0.15, 0.45)]);
  return pts;
}

/** Sagging cable (parabola) with a 1px highlight. */
function cable(g, x0, x1, y0, y1, sag, col, hi) {
  let prev = null;
  for (let x = x0; x <= x1; x++) {
    const t = (x - x0) / Math.max(1, x1 - x0);
    const y = Math.round(y0 + (y1 - y0) * t + sag * 4 * t * (1 - t));
    const ya = prev === null ? y : Math.min(prev, y);
    const yb = prev === null ? y : Math.max(prev, y);
    rect(g, x, ya, 1, yb - ya + 2, col);
    if (yb - ya <= 1 && hi) px(g, x, y, hi);
    prev = y;
  }
}

/** Vertical pipe segment, 4px wide, light from the left. */
function pipeV(g, x, y0, y1) {
  rect(g, x, y0, 1, y1 - y0, C.soot);
  rect(g, x + 1, y0, 1, y1 - y0, C.umber3);
  rect(g, x + 2, y0, 1, y1 - y0, C.umber2);
  rect(g, x + 3, y0, 1, y1 - y0, C.umber0);
  rect(g, x + 4, y0, 1, y1 - y0, C.ink);
}
/** Horizontal pipe segment, 4px tall, light from above. */
function pipeH(g, x0, x1, y) {
  rect(g, x0, y, x1 - x0, 1, C.soot);
  rect(g, x0, y + 1, x1 - x0, 1, C.umber3);
  rect(g, x0, y + 2, x1 - x0, 1, C.umber2);
  rect(g, x0, y + 3, x1 - x0, 1, C.umber0);
  rect(g, x0, y + 4, x1 - x0, 1, C.ink);
}
function flange(g, x, y, vertical) {
  if (vertical) { rect(g, x - 1, y, 7, 3, C.umber2); rect(g, x - 1, y, 7, 1, C.umber4); rect(g, x - 1, y + 2, 7, 1, C.soot); }
  else { rect(g, x, y - 1, 3, 7, C.umber2); rect(g, x, y - 1, 1, 7, C.umber4); rect(g, x + 2, y - 1, 1, 7, C.soot); }
}

/** Bevelled box (light top-left, dark bottom-right) with a 1px dark outline. */
function box(g, x, y, w, h, base, hi, lo, outline = C.ink) {
  rect(g, x, y, w, h, outline);
  rect(g, x + 1, y + 1, w - 2, h - 2, base);
  rect(g, x + 1, y + 1, w - 2, 1, hi);
  rect(g, x + 1, y + 1, 1, h - 2, hi);
  rect(g, x + 1, y + h - 2, w - 2, 1, lo);
  rect(g, x + w - 2, y + 1, 1, h - 2, lo);
}

function screw(g, x, y) { px(g, x, y, C.sand); px(g, x + 1, y, C.umber1); px(g, x, y + 1, C.umber1); px(g, x + 1, y + 1, C.soot); }

/* ------------------------------------------------------------------ */
/* the world layer                                                     */
/* ------------------------------------------------------------------ */

function paintCeiling(g, R) {
  rect(g, 0, 0, WORLD_W, 22, C.void);
  // ceiling boards seen from below
  rect(g, 0, 3, WORLD_W, 5, C.umber0);
  dRect(g, 0, 3, WORLD_W, 2, null, C.ink, 0.55);
  for (let x = R.int(0, 9); x < WORLD_W; x += R.int(14, 26)) rect(g, x, 3, 1, 5, C.ink);
  // main beam
  rect(g, 0, 8, WORLD_W, 9, C.umber1);
  rect(g, 0, 8, WORLD_W, 1, C.umber3);
  rect(g, 0, 9, WORLD_W, 1, C.umber2);
  rect(g, 0, 16, WORLD_W, 1, C.soot);
  for (let i = 0; i < 220; i++) {
    rect(g, R.int(0, WORLD_W), R.int(10, 15), R.int(4, 20), 1, R.chance(0.6) ? C.umber0 : C.umber2);
  }
  // beam joints + bolts
  for (let x = 96; x < WORLD_W; x += 192) { rect(g, x, 8, 1, 9, C.ink); rect(g, x + 1, 9, 1, 7, C.umber2); }
  for (let x = 30; x < WORLD_W; x += 64) { px(g, x, 12, C.soot); px(g, x, 11, C.tan); px(g, x + 1, 12, C.ink); }
}

function paintWallpaper(g, R, mask) {
  const top = 22, bot = RAIL_Y;
  rect(g, 0, top, WORLD_W, bot - top, C.olive2);
  // printed motif: dotted pinstripes + small diamonds
  for (let x = 0; x < WORLD_W; x += 12) {
    for (let y = top; y < bot; y += 2) px(g, x, y, C.olive3);
    const off = ((x / 12) & 1) * 7;
    for (let y = top + 6 + off; y < bot - 3; y += 14) {
      const cx = x + 6;
      px(g, cx, y - 2, C.olive3); px(g, cx - 1, y - 1, C.olive3); px(g, cx + 1, y - 1, C.olive3);
      px(g, cx - 2, y, C.olive3); px(g, cx + 2, y, C.olive3); px(g, cx, y, C.olive1);
      px(g, cx - 1, y + 1, C.olive3); px(g, cx + 1, y + 1, C.olive3); px(g, cx, y + 2, C.olive3);
    }
  }
  // grime: ceiling shadow band + wall-bottom darkening + water stains
  for (let y = top; y < top + 16; y++) dRect(g, 0, y, WORLD_W, 1, null, C.olive1, 1 - (y - top) / 16);
  for (let y = top; y < top + 6; y++) dRect(g, 0, y, WORLD_W, 1, null, C.olive0, 0.8 - (y - top) / 7);
  for (let y = bot - 10; y < bot; y++) dRect(g, 0, y, WORLD_W, 1, null, C.olive1, ((y - bot + 10) / 10) * 0.5);
  for (let i = 0; i < 46; i++) {
    const x = R.int(0, WORLD_W), y = R.int(top + 8, bot - 8);
    ditherGlow(g, x, y, R.int(8, 26), R.int(6, 18), R.pick([C.olive1, C.olive1, C.umber1, C.olive0]), R.range(0.35, 0.8));
  }
  // peeled regions → mask (1 = exposed backing)
  for (let x = -4; x < WORLD_W;) {
    const w = R.int(5, 20);
    const big = R.chance(0.18);
    const depth = big ? R.int(26, 58) : R.int(4, 22);
    fillPoly(g, tooth(R, x, top - 1, w, depth), null, mask, WORLD_W);
    x += w - R.int(0, 3);
  }
  for (let i = 0; i < 26; i++) {
    const cx = R.int(0, WORLD_W), cy = R.int(top + 30, bot - 18);
    fillPoly(g, blob(R, cx, cy, R.int(5, 16), R.int(5, 13), R.int(7, 11)), null, mask, WORLD_W);
  }
  // rising rot from the chair rail (paper lifting off above it)
  for (let x = 0; x < WORLD_W;) {
    const w = R.int(6, 16);
    if (R.chance(0.35)) {
      const d = R.int(6, 20), tip = x + w * R.range(0.3, 0.7);
      fillPoly(g, [[x, bot], [x + w, bot], [tip + 1, bot - d], [tip - 1, bot - d * 0.8]], null, mask, WORLD_W);
    }
    x += w + R.int(4, 30);
  }
}

/** Paint the exposed backing wherever the peel mask is set, with lips + shadows. */
function paintPeel(g, R, mask) {
  const pb = pixelBatch();
  for (let y = 22; y < RAIL_Y; y++) {
    for (let x = 0; x < WORLD_W; x++) {
      const i = y * WORLD_W + x;
      if (mask[i]) {
        const up = y > 22 && !mask[i - WORLD_W];
        const n = bayer(x, y);
        let col = n < 0.18 ? C.umber0 : n < 0.85 ? C.umber1 : C.soot;
        if (y < 34 && bayer(x, y) < (34 - y) / 14) col = C.soot;
        if (up) col = C.soot;
        pb.add(x, y, col);
      } else {
        // paper edge: pale curled lip below, dark lip above
        const below = y > 22 && mask[i - WORLD_W];
        const side = (x > 0 && mask[i - 1]) || (x < WORLD_W - 1 && mask[i + 1]);
        if (below) pb.add(x, y, C.olive4);
        else if (side && bayer(x, y) < 0.6) pb.add(x, y, C.olive3);
      }
    }
  }
  pb.flush(g);
  // plaster cracks in bigger exposed patches
  for (let i = 0; i < 70; i++) {
    const x = R.int(0, WORLD_W), y = R.int(26, RAIL_Y - 4);
    if (!mask[y * WORLD_W + x]) continue;
    let cx = x, cy = y;
    for (let k = 0; k < R.int(3, 8); k++) {
      if (!mask[cy * WORLD_W + cx]) break;
      px(g, cx, cy, C.soot);
      cx += R.int(-1, 1); cy += R.chance(0.6) ? 1 : 0;
    }
  }
  // hanging curled strips of paper
  for (let i = 0; i < 18; i++) {
    const x = R.int(6, WORLD_W - 8), y = R.int(24, 70);
    if (!mask[y * WORLD_W + x]) continue;
    const len = R.int(8, 22), lean = R.chance(0.5) ? 1 : -1;
    for (let k = 0; k < len; k++) {
      const sx = x + Math.round((k / len) * lean * 3);
      px(g, sx, y + k, C.olive3); px(g, sx + 1, y + k, C.olive2); px(g, sx + 2, y + k, C.olive1);
      if (k === 0) px(g, sx + 1, y, C.olive4);
    }
    const ex = x + lean * 3, ey = y + len;
    px(g, ex, ey, C.olive4); px(g, ex + 1, ey, C.olive4); px(g, ex + 1, ey + 1, C.olive3); px(g, ex + 2, ey - 1, C.olive4);
  }
}

function paintDrips(g, R) {
  for (let i = 0; i < 90; i++) {
    const x = R.int(0, WORLD_W), y0 = R.int(22, 44), len = R.int(6, R.chance(0.3) ? 90 : 40);
    const rust = R.chance(0.3);
    const core = rust ? C.umber1 : C.olive1, edge = rust ? C.umber0 : C.olive0;
    for (let y = y0; y < Math.min(RAIL_Y - 1, y0 + len); y++) {
      px(g, x, y, (y - y0) % 7 === 3 ? edge : core);
      if (len > 30 && y < y0 + len * 0.4) px(g, x + 1, y, core);
    }
    const ye = Math.min(RAIL_Y - 2, y0 + len);
    px(g, x, ye, edge); px(g, x, ye + 1, edge); px(g, x - 1, ye, core);
  }
}

function paintWainscot(g, R) {
  // chair rail
  rect(g, 0, RAIL_Y, WORLD_W, 1, C.umber3);
  rect(g, 0, RAIL_Y + 1, WORLD_W, 3, C.umber2);
  rect(g, 0, RAIL_Y + 4, WORLD_W, 1, C.umber1);
  rect(g, 0, RAIL_Y + 5, WORLD_W, 1, C.soot);
  for (let i = 0; i < 40; i++) rect(g, R.int(0, WORLD_W), RAIL_Y + 1 + R.int(0, 2), R.int(1, 5), 1, C.umber1);
  // vertical planks
  const y0 = RAIL_Y + 6, y1 = 166;
  for (let x = 0; x < WORLD_W; x += 7) {
    const base = R.chance(0.7) ? C.umber1 : C.umber2;
    rect(g, x, y0, 7, y1 - y0, base);
    rect(g, x, y0, 1, y1 - y0, C.soot);
    rect(g, x + 1, y0, 1, y1 - y0, base === C.umber1 ? C.umber2 : C.umber3);
    for (let k = 0; k < 3; k++) {
      const gx = x + R.int(2, 6), gy = y0 + R.int(0, 30), gl = R.int(4, 18);
      rect(g, gx, gy, 1, gl, R.chance(0.5) ? C.umber0 : base === C.umber1 ? C.umber2 : C.umber1);
    }
    if (R.chance(0.15)) { const ky = R.int(y0 + 4, y1 - 6); px(g, x + 4, ky, C.soot); px(g, x + 3, ky, C.umber0); }
  }
  // rot rising from the floor + dirt
  for (let y = y0; y < y1; y++) {
    const t = clamp((y - (y1 - 16)) / 16, 0, 1);
    dRect(g, 0, y, WORLD_W, 1, null, C.soot, t * 0.8);
  }
  for (let x = 0; x < WORLD_W;) {
    const w = R.int(3, 9), d = R.int(5, 24), tip = x + w * R.range(0.3, 0.7);
    fillPoly(g, [[x, y1], [x + w, y1], [tip + 1, y1 - d], [tip, y1 - d - 2]], C.ink2);
    x += w + R.int(3, 24);
  }
  // scratches catching light
  for (let i = 0; i < 50; i++) {
    const x = R.int(0, WORLD_W), y = R.int(y0 + 2, y1 - 12);
    line(g, x, y, x + R.int(-2, 2), y + R.int(3, 9), C.umber3);
  }
  // baseboard
  rect(g, 0, 166, WORLD_W, 1, C.umber3);
  rect(g, 0, 167, WORLD_W, 4, C.umber1);
  rect(g, 0, 171, WORLD_W, 1, C.soot);
  for (let i = 0; i < 60; i++) rect(g, R.int(0, WORLD_W), R.int(167, 170), R.int(2, 8), 1, R.chance(0.5) ? C.umber0 : C.umber2);
}

/** Floor deck: top surface 172–178, board ends (face) 178–186, nails + seams. */
/** Cool indigo shadow pooling in the corridor's far corners and low along the wainscot. */
function paintCoolShadows(g) {
  for (let y = 22; y < DECK_Y; y++) {
    for (const [x0, w, flip] of [[0, 56, false], [WORLD_W - 44, 44, true]]) {
      for (let x = x0; x < x0 + w; x++) {
        const t = flip ? (x - x0) / w : 1 - (x - x0) / w;
        if (bayer(x, y) < t * t * 0.6) px(g, x, y, ACC.violet0);
      }
    }
  }
  for (let y = 156; y < 166; y++) dRect(g, 0, y, WORLD_W, 1, null, ACC.violet0, ((y - 156) / 10) * 0.35);
}

function paintFloor(g, R) {
  for (let i = 0; i * BOARD_W < WORLD_W; i++) {
    const x = i * BOARD_W;
    const tone = R.pick([C.umber3, C.umber3, C.umber3, C.umber2, C.umber4]);
    rect(g, x, DECK_Y, BOARD_W, 6, tone);
    rect(g, x, DECK_Y, BOARD_W, 1, C.soot);
    dRect(g, x, DECK_Y + 1, BOARD_W, 1, null, C.umber1, 0.5);
    for (let k = 0; k < 5; k++) {
      const gx = x + R.int(1, BOARD_W - 4);
      rect(g, gx, DECK_Y + R.int(1, 4), R.int(2, 6), 1, R.pick([C.umber2, C.umber1, C.umber4]));
    }
    if (tone !== C.umber2) dRect(g, x + 6, DECK_Y + 3, 12, 2, null, C.tan, 0.12);
    // front lip + end grain
    rect(g, x, FLOOR_Y, BOARD_W, 1, C.umber4);
    rect(g, x, FLOOR_Y + 1, BOARD_W, 6, C.umber2);
    rect(g, x, FLOOR_Y + 7, BOARD_W, 1, C.umber1);
    for (let k = 0; k < 3; k++) rect(g, x + R.int(1, 18), FLOOR_Y + R.int(2, 5), R.int(3, 8), 1, C.umber1);
    if (R.chance(0.4)) rect(g, x + R.int(2, 16), FLOOR_Y + 1, R.int(2, 5), 1, C.umber3);
    // nails
    for (const nx of [x + 3, x + BOARD_W - 4]) {
      px(g, nx, FLOOR_Y + 3, C.ink); px(g, nx, FLOOR_Y + 2, C.tan);
      px(g, nx, DECK_Y + 4, C.soot); px(g, nx, DECK_Y + 3, C.sand);
    }
    // seam (gap between boards)
    rect(g, x, DECK_Y, 1, UNDER_Y - DECK_Y, C.ink);
  }
}

function paintCrawlspace(g, R) {
  gradV(g, 0, UNDER_Y, WORLD_W, H - UNDER_Y, [C.soot, C.ink2, C.ink, C.ink, C.ink, C.void]);
  // a faint cool indigo haze in the deep dark, so the amber leaks read warm against it
  for (let y = 198; y < 252; y++) dRect(g, 0, y, WORLD_W, 1, null, ACC.violet0, Math.sin(((y - 198) / 54) * Math.PI) * 0.3);
  rect(g, 0, UNDER_Y, WORLD_W, 2, C.ink);
  dRect(g, 0, UNDER_Y + 2, WORLD_W, 2, null, C.ink, 0.5);
  // back foundation wall: faint courses of blocks
  for (let y = 196; y < 244; y += 8) {
    const off = ((y / 8) & 1) * 10;
    for (let x = -off; x < WORLD_W; x += 20) if (R.chance(0.6)) rect(g, x, y, 1, 7, R.chance(0.5) ? ACC.violet0 : C.ink2);
    dRect(g, 0, y, WORLD_W, 1, null, ACC.violet0, 0.5);
  }
  // posts + braces
  for (let x = 48; x < WORLD_W; x += 96) {
    const top = UNDER_Y + 2, bot = GROUND_Y + 2;
    line(g, x - 1, 206, x - 18, top, C.umber0); line(g, x - 1, 207, x - 18, top + 1, C.ink2);
    line(g, x + 7, 206, x + 24, top, C.umber0); line(g, x + 7, 207, x + 24, top + 1, C.ink2);
    rect(g, x, top, 7, bot - top, C.umber1);
    rect(g, x, top, 1, bot - top, C.umber2);
    rect(g, x + 5, top, 1, bot - top, C.umber0);
    rect(g, x + 6, top, 1, bot - top, C.soot);
    for (let k = 0; k < 4; k++) rect(g, x + R.int(1, 4), R.int(top + 2, bot - 12), 1, R.int(4, 14), C.umber0);
    for (let y = top; y < bot; y++) dRect(g, x, y, 7, 1, null, C.ink2, clamp((y - top) / (bot - top), 0, 1) * 0.6);
    rect(g, x - 3, bot - 4, 13, 6, C.soot); rect(g, x - 3, bot - 4, 13, 1, C.umber0);
  }
  // dirt: ground band + mounds
  for (let y = GROUND_Y - 4; y < H; y++) dRect(g, 0, y, WORLD_W, 1, null, C.umber0, clamp(0.85 - (y - GROUND_Y) / 20, 0.25, 0.85));
  for (let i = 0; i < 60; i++) {
    const cx = R.int(0, WORLD_W), w = R.int(6, 30), h = R.int(2, 7), cy = GROUND_Y + R.int(-1, 8);
    ellipse(g, cx, cy, w, h, C.umber0);
    for (let x = cx - w; x <= cx + w; x++) if (bayer(x, cy - h) < 0.5) px(g, x, cy - h + (Math.abs(x - cx) > w * 0.6 ? 1 : 0), C.umber1);
  }
  for (let i = 0; i < 500; i++) px(g, R.int(0, WORLD_W), R.int(GROUND_Y - 2, H), R.pick([C.soot, C.umber1, C.ink2]));
  // junk
  const junk = [
    [22, 'crate'], [170, 'can'], [262, 'bottle'], [350, 'coil'], [452, 'crate'], [540, 'shoe'],
    [660, 'bottle'], [744, 'radio'], [826, 'can'], [930, 'crate'], [1010, 'coil'], [1092, 'bottle'],
  ];
  for (const [x, kind] of junk) junkItem(g, R, x, kind);
}

function junkItem(g, R, x, kind) {
  const y = GROUND_Y;
  if (kind === 'crate') {
    box(g, x, y - 12, 16, 13, C.umber1, C.umber2, C.umber0);
    rect(g, x + 1, y - 7, 14, 1, C.soot); line(g, x + 2, y - 11, x + 13, y - 1, C.umber0);
  } else if (kind === 'can') {
    rect(g, x, y - 5, 4, 5, C.umber2); rect(g, x, y - 5, 4, 1, C.umber3); rect(g, x + 3, y - 4, 1, 4, C.umber0);
    rect(g, x + 6, y - 2, 5, 3, C.umber1); px(g, x + 6, y - 2, C.umber3);
  } else if (kind === 'bottle') {
    rect(g, x, y - 3, 9, 3, C.olive1); rect(g, x + 9, y - 2, 3, 1, C.olive1); px(g, x + 2, y - 3, C.olive4); px(g, x + 3, y - 3, C.olive3);
  } else if (kind === 'coil') {
    for (let k = 0; k < 3; k++) {
      const r = 6 - k;
      for (let a = 0; a < 40; a++) {
        const t = (a / 40) * Math.PI * 2;
        px(g, Math.round(x + Math.cos(t) * r + k), Math.round(y - 3 + Math.sin(t) * r * 0.4), k === 1 ? C.umber1 : C.ink2);
      }
    }
  } else if (kind === 'shoe') {
    rect(g, x, y - 4, 7, 4, C.cloth0); rect(g, x + 5, y - 2, 5, 2, C.cloth0); rect(g, x, y - 1, 10, 1, C.ink); px(g, x + 1, y - 4, C.cloth1);
  } else if (kind === 'radio') {
    box(g, x, y - 10, 18, 10, C.umber1, C.umber2, C.umber0);
    for (let k = 0; k < 3; k++) rect(g, x + 2, y - 8 + k * 2, 7, 1, C.soot);
    px(g, x + 13, y - 6, C.umber3); px(g, x + 14, y - 6, C.soot);
    line(g, x + 16, y - 10, x + 22, y - 18, C.umber0);
  }
}

function paintCeilingFront(g, R) {
  // shadow under the beam onto the wall top
  dRect(g, 0, 17, WORLD_W, 1, null, C.ink, 0.75);
  dRect(g, 0, 18, WORLD_W, 1, null, C.soot, 0.5);
  // service pipe along the ceiling
  pipeH(g, 0, WORLD_W, 17);
  for (let x = 70; x < WORLD_W; x += 150) flange(g, x, 17, false);
  for (let x = 140; x < WORLD_W; x += 150) { rect(g, x, 14, 2, 3, C.soot); rect(g, x - 1, 22, 4, 1, C.soot); }
  // sagging cables in three runs
  const runs = [
    { y: 16, col: C.ink, hi: C.umber1, step: [70, 130], sag: [10, 26] },
    { y: 17, col: C.soot, hi: C.umber2, step: [90, 160], sag: [14, 34] },
    { y: 16, col: C.ink2, hi: C.umber0, step: [50, 100], sag: [6, 16] },
  ];
  for (const run of runs) {
    let x = R.int(-40, 0);
    while (x < WORLD_W) {
      const nx = x + R.int(run.step[0], run.step[1]);
      cable(g, x, nx, run.y + R.int(0, 2), run.y + R.int(0, 2), R.int(run.sag[0], run.sag[1]), run.col, run.hi);
      rect(g, nx - 1, run.y - 1, 3, 2, C.umber2); px(g, nx, run.y - 2, C.umber3);
      x = nx;
    }
  }
  // a cable that came loose and hangs down
  cable(g, 668, 700, 18, 60, 6, C.ink, C.umber1);
  rect(g, 699, 60, 3, 3, C.umber2); px(g, 700, 63, C.amber1);
}

/* ------------------------------------------------------------------ */
/* props                                                               */
/* ------------------------------------------------------------------ */

function paintWindowFrame(g, R) {
  const { x0, y0, x1, y1 } = WIN;
  box(g, x0 - 5, y0 - 5, x1 - x0 + 10, y1 - y0 + 10, C.umber2, C.umber3, C.umber0);
  rect(g, x0 - 1, y0 - 1, x1 - x0 + 2, y1 - y0 + 2, C.soot);
  // sill
  rect(g, x0 - 8, y1 + 4, x1 - x0 + 16, 2, C.umber3);
  rect(g, x0 - 8, y1 + 6, x1 - x0 + 16, 3, C.umber1);
  rect(g, x0 - 8, y1 + 9, x1 - x0 + 16, 1, C.soot);
  for (let i = 0; i < 9; i++) { const x = R.int(x0 - 6, x1 + 6); rect(g, x, y1 + 10, 1, R.int(3, 16), C.olive1); }
  // clear the opening (sky shows through), then glass + mullions
  g.clearRect(x0, y0, x1 - x0, y1 - y0);
  const mx = Math.round((x0 + x1) / 2), my = Math.round((y0 + y1) / 2);
  const panes = [
    { x: x0, y: y0, w: mx - 1 - x0, h: my - 1 - y0, hole: [[0.2, 0.1], [0.75, 0.05], [0.9, 0.5], [0.55, 0.95], [0.35, 0.6], [0.1, 0.8]] },
    { x: mx + 2, y: y0, w: x1 - mx - 2, h: my - 1 - y0, hole: null },
    { x: x0, y: my + 2, w: mx - 1 - x0, h: y1 - my - 2, hole: [[0, 0], [0.7, 0], [0.4, 0.45], [0.55, 1], [0, 1]] },
    { x: mx + 2, y: my + 2, w: x1 - mx - 2, h: y1 - my - 2, hole: [[0.6, 1], [1, 0.35], [1, 1]] },
  ];
  for (const p of panes) {
    const hole = p.hole && p.hole.map(([u, v]) => [p.x + u * p.w, p.y + v * p.h]);
    for (let y = p.y; y < p.y + p.h; y++) {
      for (let x = p.x; x < p.x + p.w; x++) {
        const open = hole && inPoly(hole, x + 0.5, y + 0.5);
        if (open) {
          const edge = !inPoly(hole, x - 0.5, y + 0.5) || !inPoly(hole, x + 1.5, y + 0.5) || !inPoly(hole, x + 0.5, y - 0.5) || !inPoly(hole, x + 0.5, y + 1.5);
          if (edge && bayer(x, y) < 0.7) px(g, x, y, bayer(x, y) < 0.3 ? C.olive5 : C.olive2);
          continue;
        }
        const grime = (y - p.y) / p.h;
        const b = bayer(x, y);
        if (b < 0.45 + grime * 0.35) px(g, x, y, b < 0.12 ? C.olive2 : C.olive0);
      }
    }
    // reflection streaks on intact glass
    if (!p.hole || p.hole.length < 4) {
      line(g, p.x + 4, p.y + p.h - 6, p.x + 12, p.y + 3, C.olive3);
      line(g, p.x + 8, p.y + p.h - 4, p.x + 15, p.y + 7, C.olive2);
    }
  }
  // cracks in the intact pane
  line(g, mx + 6, y0 + 4, mx + 18, y0 + 16, C.olive4);
  line(g, mx + 18, y0 + 16, mx + 30, y0 + 14, C.olive4);
  line(g, mx + 18, y0 + 16, mx + 22, my - 3, C.olive3);
  // mullions
  rect(g, mx - 1, y0, 3, y1 - y0, C.umber2); rect(g, mx - 1, y0, 1, y1 - y0, C.umber3); rect(g, mx + 1, y0, 1, y1 - y0, C.soot);
  rect(g, x0, my - 1, x1 - x0, 3, C.umber2); rect(g, x0, my - 1, x1 - x0, 1, C.umber3); rect(g, x0, my + 1, x1 - x0, 1, C.soot);
  // junction box + conduit beside the window
  rect(g, 219, 22, 2, 62, C.umber1); rect(g, 220, 22, 1, 62, C.umber2);
  box(g, 212, 82, 16, 20, C.umber2, C.umber3, C.umber1);
  rect(g, 215, 86, 10, 1, C.soot); rect(g, 215, 97, 10, 1, C.soot); screw(g, 214, 84); screw(g, 224, 98);
  line(g, 222, 102, 226, 126, C.ink);
}

export function paintSky() {
  const { c, g } = makeCanvas(SKY.w, SKY.h);
  gradV(g, 0, 0, SKY.w, SKY.h, [C.void, ACC.violet0, ACC.violet0, ACC.violet1, ACC.violet2]);
  const R = rng(0x5a7);
  for (let i = 0; i < 14; i++) px(g, R.int(0, SKY.w), R.int(0, SKY.h - 26), R.pick([ACC.violet2, C.umber3]));
  // a couple of real stars (placed to show through the broken panes)
  for (const [sx, sy] of [[104, 8], [150, 14], [60, 20], [176, 6]]) {
    px(g, sx, sy, C.bone); px(g, sx - 1, sy, ACC.violet2); px(g, sx + 1, sy, ACC.violet2); px(g, sx, sy - 1, ACC.violet2); px(g, sx, sy + 1, ACC.violet2);
  }
  // low cloud bands
  for (let i = 0; i < 6; i++) {
    const y = R.int(8, 36), x = R.int(-20, SKY.w);
    for (let k = 0; k < 3; k++) dRect(g, x + k * 4, y + k, R.int(30, 60), 1, null, C.soot, 0.6);
  }
  // distant masts (lattice silhouettes) + hills
  const mast = (mx, top, base, col) => {
    for (let y = top; y < SKY.h; y++) {
      const hw = Math.round(((y - top) / (base - top)) * 5) + 1;
      px(g, mx - hw, y, col); px(g, mx + hw, y, col);
      if ((y - top) % 5 === 0) line(g, mx - hw, y, mx + hw, y, col);
      if ((y - top) % 10 === 2) { line(g, mx - hw, y, mx + hw, y + 4, col); line(g, mx + hw, y, mx - hw, y + 4, col); }
    }
    px(g, mx, top - 1, col); px(g, mx, top - 2, col);
  };
  mast(SKY.mastX, SKY.mastY + 2, SKY.h, C.umber0);
  mast(38, 34, SKY.h + 20, C.soot);
  for (let x = 0; x < SKY.w; x++) {
    const hy = Math.round(SKY.h - 8 - Math.sin(x * 0.045) * 4 - Math.sin(x * 0.13 + 1) * 2);
    rect(g, x, hy, 1, SKY.h - hy, C.ink);
  }
  dRect(g, 0, SKY.h - 14, SKY.w, 3, null, C.olive1, 0.25);
  return c;
}

function paintPlaque(g) {
  const lines = ['BEACON', 'STATION', '404 kHz'];
  const tw = Math.max(...lines.map((s) => measureText(s)));
  const w = tw + 30, h = 40, x = 320 - Math.round(w / 2), y = 66;
  rect(g, x + 2, y + 2, w, h, C.soot); // drop shadow
  box(g, x, y, w, h, C.tan, C.sand, C.umber3, C.umber0);
  ditherGlow(g, x + w * 0.7, y + h * 0.7, 18, 10, C.umber4, 0.7);
  ditherGlow(g, x + 8, y + 6, 10, 6, C.umber4, 0.4);
  for (const [sx, sy] of [[x + 2, y + 2], [x + w - 4, y + 2], [x + 2, y + h - 4], [x + w - 4, y + h - 4]]) screw(g, sx, sy);
  lines.forEach((s, i) => capText(g, s, x + 6, y + 6 + i * 10, { color: C.umber0 }));
  // little lattice-mast icon with signal arcs
  const ix = x + w - 12, iy = y + 12;
  for (let k = 0; k < 18; k++) { const hw = Math.round(k / 4); px(g, ix - hw, iy + k, C.umber1); px(g, ix + hw, iy + k, C.umber1); if (k % 4 === 1) line(g, ix - hw, iy + k, ix + hw, iy + k, C.umber2); }
  px(g, ix, iy - 2, C.umber0); px(g, ix, iy - 1, C.umber0);
  for (const r of [4, 7]) for (let a = -0.9; a <= 0.9; a += 0.25) {
    px(g, Math.round(ix + Math.cos(a) * r), Math.round(iy - 2 + Math.sin(a) * r), C.umber2);
    px(g, Math.round(ix - Math.cos(a) * r), Math.round(iy - 2 + Math.sin(a) * r), C.umber2);
  }
}

function paintCorkBoard(g, R) {
  const x = 392, y = 60, w = 110, h = 62;
  rect(g, x + 2, y + 2, w, h, C.soot);
  box(g, x, y, w, h, C.umber2, C.umber3, C.umber1, C.ink);
  rect(g, x + 3, y + 3, w - 6, h - 6, C.umber4);
  for (let i = 0; i < 420; i++) px(g, R.int(x + 3, x + w - 4), R.int(y + 3, y + h - 4), R.pick([C.umber3, C.tan, C.umber3, C.umber2]));
  const note = (nx, ny, nw, nh, col = C.paper) => {
    rect(g, nx + 1, ny + 1, nw, nh, C.umber1);
    rect(g, nx, ny, nw, nh, col);
    dRect(g, nx, ny + nh - 3, nw, 3, null, C.sand, 0.5);
    px(g, nx + nw - 1, ny + nh - 1, C.umber3); px(g, nx + nw - 2, ny + nh - 1, C.sand); px(g, nx + nw - 1, ny + nh - 2, C.sand);
  };
  const pin = (px0, py0, col = C.amber2) => { px(g, px0, py0, col); px(g, px0 + 1, py0, col); px(g, px0, py0 + 1, C.umber0); px(g, px0, py0 - 1, C.amber4); };
  const scribble = (nx, ny, nw, rows) => {
    for (let r = 0; r < rows; r++) {
      let cx = nx;
      while (cx < nx + nw - 2) { const l = R.int(2, 6); rect(g, cx, ny + r * 3, Math.min(l, nx + nw - cx), 1, C.umber2); cx += l + 1; }
    }
  };
  // the secret note: "IT ANSWERS ··· −−− ···"
  const sw = Math.max(measureText('IT ANSWERS') + 8, 62);
  note(x + 5, y + 5, sw, 27);
  capText(g, 'IT ANSWERS', x + 9, y + 9, { color: C.umber0 });
  let mx = x + 9; const my = y + 22;
  const dot = () => { rect(g, mx, my, 2, 2, C.umber0); mx += 4; };
  const dash = () => { rect(g, mx, my, 6, 2, C.umber0); mx += 8; };
  dot(); dot(); dot(); mx += 3; dash(); dash(); dash(); mx += 3; dot(); dot(); dot();
  pin(x + 5 + sw / 2, y + 6);
  // other notes
  note(x + sw + 10, y + 6, 22, 18, C.sand); scribble(x + sw + 12, y + 9, 18, 4); pin(x + sw + 20, y + 7, C.bone);
  note(x + 6, y + 36, 24, 20); scribble(x + 8, y + 40, 20, 5); pin(x + 17, y + 37);
  // polaroid of a mast
  note(x + 34, y + 37, 22, 21, C.sand);
  rect(g, x + 36, y + 39, 18, 13, C.ink2);
  for (let k = 0; k < 11; k++) { const hw = Math.round(k / 4); px(g, x + 45 - hw, y + 41 + k, C.umber2); px(g, x + 45 + hw, y + 41 + k, C.umber2); }
  px(g, x + 45, y + 40, C.red2);
  pin(x + 44, y + 38, C.bone);
  // map scrap with a circled 404
  note(x + 60, y + 35, 30, 22, C.paper);
  capText(g, '404', x + 63, y + 41, { color: C.umber1 });
  line(g, x + 62, y + 52, x + 86, y + 52, C.umber2); line(g, x + 76, y + 37, x + 76, y + 55, C.umber3);
  pin(x + 75, y + 36);
  note(x + 94, y + 34, 12, 24, C.sand); scribble(x + 95, y + 38, 10, 6);
}

function paintBench(g) {
  const x = 432, w = 78;
  // backrest slats on the wainscot
  rect(g, x + 2, 138, w - 4, 5, C.umber2); rect(g, x + 2, 138, w - 4, 1, C.umber3); rect(g, x + 2, 142, w - 4, 1, C.soot);
  rect(g, x + 2, 145, w - 4, 3, C.umber2); rect(g, x + 2, 145, w - 4, 1, C.umber3);
  // shadow under the seat
  for (let y = 154; y < 172; y++) dRect(g, x + 2, y, w - 4, 1, null, C.ink, 0.55);
  // seat
  rect(g, x, 150, w, 2, C.umber3); rect(g, x, 152, w, 2, C.umber2); rect(g, x, 154, w, 1, C.soot);
  line(g, x + 30, 151, x + 46, 151, C.umber2);
  // legs
  for (const lx of [x + 4, x + w - 7]) { rect(g, lx, 155, 3, 23, C.umber1); rect(g, lx, 155, 1, 23, C.umber2); rect(g, lx + 2, 155, 1, 23, C.soot); }
  rect(g, x + 4, 140, 3, 10, C.umber1); rect(g, x + w - 7, 140, 3, 10, C.umber1);
  rect(g, x + 7, 168, w - 14, 2, C.umber1);
}

function paintPipes(g) {
  pipeV(g, 742, 22, 140); flange(g, 742, 60, true); flange(g, 742, 110, true);
  pipeH(g, 742, 757, 140);
  rect(g, 741, 136, 7, 9, C.umber2); rect(g, 741, 136, 7, 1, C.umber3); rect(g, 746, 136, 2, 9, C.umber0);
  pipeV(g, 866, 22, 89); flange(g, 866, 70, true);
  pipeV(g, 727, 22, 32); rect(g, 726, 32, 7, 4, C.umber2); rect(g, 726, 32, 7, 1, C.umber3); // capped stub
  // rust stains under the pipe joints
  for (const [x, y] of [[743, 63], [743, 113], [867, 73]]) for (let k = 0; k < 14; k++) if (k % 3 !== 2) px(g, x + (k % 2), y + 3 + k, C.umber1);
}

function paintReelDeck(g, R) {
  const x = 756, y = 96, w = 76, h = 82;
  rect(g, x + 2, y + 2, w, h - 6, C.ink);
  box(g, x, y, w, h - 6, C.umber1, C.umber2, C.umber0);
  // reel plate
  rect(g, x + 3, y + 3, w - 6, 30, C.ink2);
  rect(g, x + 3, y + 3, w - 6, 1, C.soot);
  // tape path + heads
  line(g, REELS[0].x, REELS[0].y + 11, REELS[0].x + 10, y + 30, C.umber0);
  line(g, REELS[1].x, REELS[1].y + 11, REELS[1].x - 10, y + 30, C.umber0);
  rect(g, REELS[0].x + 10, y + 30, REELS[1].x - REELS[0].x - 20, 1, C.umber0);
  box(g, x + 31, y + 26, 14, 6, C.umber3, C.tan, C.umber2);
  // control strip: counter, knobs
  rect(g, x + 3, y + 35, w - 6, 16, C.umber2);
  rect(g, x + 3, y + 35, w - 6, 1, C.umber3);
  rect(g, x + 7, y + 38, 20, 11, C.ink);
  capText(g, '404', x + 8, y + 40, { color: ACC.teal3 });
  for (const kx of [x + 36, x + 50, x + 64]) {
    ellipse(g, kx, y + 43, 4, 4, C.ink); ellipse(g, kx, y + 43, 3, 3, C.umber3); px(g, kx - 1, y + 41, C.sand); px(g, kx, y + 40, C.ink);
  }
  // speaker grille
  rect(g, x + 6, y + 54, w - 12, 18, C.ink);
  for (let yy = y + 55; yy < y + 71; yy++) for (let xx = x + 7; xx < x + w - 7; xx++) px(g, xx, yy, (xx + yy) % 2 ? C.umber0 : C.soot);
  for (let yy = y + 55; yy < y + 71; yy += 2) px(g, x + 7 + ((yy * 7) % (w - 14)), yy, C.umber2);
  // feet
  rect(g, x + 4, y + h - 6, 6, 6, C.soot); rect(g, x + w - 10, y + h - 6, 6, 6, C.soot);
  // a cable hanging from the deck to the floor
  cable(g, x + w - 4, x + w + 6, y + 50, FLOOR_Y - 2, 4, C.ink, C.umber1);
}

function paintRack(g) {
  const x = 836, y = 88, w = 46, h = 90;
  rect(g, x + 2, y + 2, w, h, C.ink);
  box(g, x, y, w, h, C.umber1, C.umber2, C.umber0);
  // panel 1: indicator row
  box(g, x + 2, y + 3, w - 4, 9, C.umber2, C.umber3, C.umber1);
  for (let k = 0; k < 5; k++) { rect(g, x + 6 + k * 7, y + 6, 3, 3, C.ink); px(g, x + 7 + k * 7, y + 7, k >= 3 ? ACC.teal1 : C.amber0); }
  // panel 2: VU meters (faces; needles are live)
  box(g, x + 2, y + 13, w - 4, 17, C.umber2, C.umber3, C.umber1);
  for (const m of VU) {
    rect(g, m.x - 1, m.y - 1, 20, 14, C.ink);
    rect(g, m.x, m.y, 18, 12, ACC.teal0);
    dRect(g, m.x, m.y, 18, 4, null, ACC.teal1, 0.25);
    for (let k = 0; k <= 6; k++) {
      const a = -Math.PI / 2 - 0.9 + (k / 6) * 1.8;
      px(g, Math.round(m.x + 9 + Math.cos(a) * 9), Math.round(m.y + 11 + Math.sin(a) * 9), k > 4 ? C.amber2 : ACC.teal2);
    }
    rect(g, m.x + 8, m.y + 10, 3, 2, C.soot);
  }
  // panel 3: activity lamp + dials
  box(g, x + 2, y + 31, w - 4, 12, C.umber2, C.umber3, C.umber1);
  rect(g, ACTIVITY.x - 1, ACTIVITY.y - 1, 6, 6, C.ink);
  rect(g, ACTIVITY.x, ACTIVITY.y, 4, 4, C.amber0);
  capText(g, 'TX', x + 17, y + 34, { color: C.umber0 });
  ellipse(g, x + 37, y + 37, 3, 3, ACC.teal1); ellipse(g, x + 37, y + 37, 2, 2, C.ink); px(g, x + 37, y + 35, ACC.teal3);
  // panel 4: vents + telegraph-style switch
  box(g, x + 2, y + 44, w - 4, 42, C.umber1, C.umber2, C.umber0);
  for (let k = 0; k < 7; k++) { rect(g, x + 6, y + 48 + k * 5, w - 12, 2, C.ink); rect(g, x + 6, y + 50 + k * 5, w - 12, 1, C.umber2); }
  for (const sy of [y + 4, y + h - 6]) { screw(g, x + 1, sy); screw(g, x + w - 3, sy); }
}

function paintAntennaDesk(g) {
  const x = 886, w = 40;
  // little desk
  rect(g, x, 140, w, 3, C.umber3); rect(g, x, 143, w, 2, C.umber1); rect(g, x, 145, w, 1, C.soot);
  for (const lx of [x + 2, x + w - 5]) { rect(g, lx, 146, 3, 32, C.umber1); rect(g, lx, 146, 1, 32, C.umber2); }
  box(g, x + 4, 150, 18, 14, C.umber1, C.umber2, C.umber0); rect(g, x + 10, 156, 6, 1, C.sand);
  // model base + lattice mast
  box(g, x + 10, 132, 20, 8, C.umber2, C.umber3, C.umber1);
  const mx = ANTENNA.x, top = ANTENNA.y + 3;
  for (let yy = top; yy < 132; yy++) {
    const hw = Math.round(((yy - top) / (132 - top)) * 7);
    px(g, mx - hw, yy, C.tan); px(g, mx + hw, yy, C.umber2);
    if ((yy - top) % 6 === 0) line(g, mx - hw, yy, mx + hw, yy, C.umber3);
    if ((yy - top) % 6 === 3 && hw > 1) { line(g, mx - hw, yy - 3, mx + hw, yy + 3, C.umber2); }
  }
  rect(g, mx, ANTENNA.y, 1, 3, C.umber3);
  rect(g, ANTENNA.x - 1, ANTENNA.y - 2, 3, 3, C.red1);
  // telegraph key on the desk
  rect(g, x + 26, 136, 12, 4, C.umber1); rect(g, x + 27, 134, 9, 2, C.umber3); rect(g, x + 35, 132, 3, 3, C.ink);
}

function paintOnAirBox(g, lit) {
  const { x, y, w, h } = ON_AIR;
  box(g, x, y, w, h, lit ? C.amber2 : C.umber0, lit ? C.amber4 : C.umber1, lit ? C.amber1 : C.soot, C.ink);
  capText(g, 'ON AIR', x + Math.round((w - measureText('ON AIR', { tight: true })) / 2), y + 3, { color: lit ? C.amber5 : C.umber2 });
}

function paintClockAndCabinet(g, R) {
  // stopped wall clock at 4:04
  const cx = 984, cy = 58;
  ellipse(g, cx + 1, cy + 1, 11, 11, C.soot);
  ellipse(g, cx, cy, 11, 11, C.umber2);
  ellipse(g, cx, cy, 9, 9, C.sand);
  ditherGlow(g, cx + 3, cy + 4, 8, 6, C.tan, 0.8);
  for (let k = 0; k < 12; k++) { const a = (k / 12) * Math.PI * 2; px(g, Math.round(cx + Math.cos(a) * 7), Math.round(cy + Math.sin(a) * 7), C.umber1); }
  const hand = (frac, len) => { const a = frac * Math.PI * 2 - Math.PI / 2; line(g, cx, cy, Math.round(cx + Math.cos(a) * len), Math.round(cy + Math.sin(a) * len), C.ink); };
  hand((4 + 4 / 60) / 12, 4); hand(4 / 60, 7);
  line(g, cx - 6, cy - 4, cx + 2, cy + 7, C.paper); // cracked glass
  rect(g, cx, cy - 13, 1, 2, C.umber1);
  // filing cabinet with a drawer ajar
  const x = 942, y = 116, w = 28, h = 62;
  rect(g, x + 2, y + 2, w, h, C.ink);
  box(g, x, y, w, h, C.olive2, C.olive3, C.olive1);
  for (let k = 0; k < 4; k++) {
    const dy = y + 3 + k * 15;
    const out = k === 1 ? 3 : 0;
    box(g, x + 2 - out, dy, w - 4 + out, 13, C.olive2, C.olive4, C.olive1);
    rect(g, x + 10 - out, dy + 5, 8, 2, C.umber3); rect(g, x + 10 - out, dy + 6, 8, 1, C.soot);
    rect(g, x + 11 - out, dy + 2, 6, 2, C.paper);
  }
  for (let i = 0; i < 40; i++) px(g, R.int(x + 1, x + w - 2), R.int(y + 1, y + h - 2), C.umber1);
  // papers spilling out of the open drawer
  rect(g, x - 2, y + 17, 9, 2, C.paper); rect(g, x - 1, y + 16, 6, 1, C.sand);
  // mop leaning by the door
  line(g, 1040, 108, 1046, 172, C.umber2); line(g, 1041, 108, 1047, 172, C.umber1);
  for (let k = 0; k < 7; k++) line(g, 1044 + k - 3, 168, 1043 + k * 2 - 6, 177, k % 2 ? C.sand : C.tan);
  rect(g, 1018, 164, 14, 14, C.umber1); rect(g, 1018, 164, 14, 1, C.umber3); rect(g, 1019, 166, 12, 1, C.ink); // bucket
}

function paintDoorFrame(g, exit) {
  const { x0, x1, top, bottom } = DOOR;
  rect(g, x0 - 7, top - 7, x1 - x0 + 14, bottom - top + 9, C.ink);
  box(g, x0 - 6, top - 6, x1 - x0 + 12, bottom - top + 8, C.umber2, C.umber3, C.umber1);
  rect(g, x0 - 1, top - 1, x1 - x0 + 2, bottom - top + 3, C.soot);
  rect(g, x0, top, x1 - x0, bottom - top + 2, C.ink);
  // sign above the door: destination painted on a board
  const label = String(exit.label || 'Home').toUpperCase();
  let path = String(exit.path || '/');
  const maxW = 116;
  while (measureText(path) > maxW - 10 && path.length > 2) path = path.slice(0, -2) + '…';
  const w = clamp(Math.max(measureText(label), measureText(path)) + 12, 56, maxW);
  // two lines: label caps at +4, path caps 10 px lower; height leaves room for descenders
  const pathTop = 14 - CAP_TOP;
  const sh = Math.max(24, pathTop + EM + 1);
  const sx = DOOR.cx - Math.round(w / 2), sy = DOOR.top - 6 - sh - 4;
  line(g, sx + 6, 22, sx + 6, sy, C.ink); line(g, sx + w - 7, 22, sx + w - 7, sy, C.ink);
  rect(g, sx + 2, sy + 2, w, sh, C.soot);
  box(g, sx, sy, w, sh, C.paper, C.bone, C.sand, C.umber0);
  ditherGlow(g, sx + w * 0.8, sy + sh - 6, 14, 6, C.sand, 0.8);
  capText(g, label, DOOR.cx, sy + 4, { color: C.umber1, align: 'center' });
  drawText(g, path, DOOR.cx, sy + pathTop, { color: C.ink, align: 'center' });
}

/** Door panel sprite (closed; corridor.js squashes it as it swings open). */
function makeDoorPanel(R) {
  const w = DOOR.x1 - DOOR.x0, h = DOOR.bottom - DOOR.top;
  const { c, g } = makeCanvas(w, h);
  rect(g, 0, 0, w, h, C.umber2);
  for (let i = 0; i < 40; i++) rect(g, R.int(0, w), R.int(0, h), 1, R.int(4, 20), R.chance(0.5) ? C.umber1 : C.umber3);
  for (let i = 0; i < 7; i++) ditherGlow(g, R.int(4, w - 4), R.int(4, h - 4), R.int(3, 8), R.int(4, 12), C.tan, 0.6);
  rect(g, 0, 0, w, 1, C.umber3); rect(g, 0, 0, 1, h, C.umber3); rect(g, w - 1, 0, 1, h, C.umber0); rect(g, 0, h - 1, w, 1, C.umber0);
  // wire-mesh window
  box(g, 13, 10, 26, 20, C.umber1, C.umber0, C.umber3);
  for (let y = 12; y < 28; y++) for (let x = 15; x < 37; x++) px(g, x, y, (x + y) % 3 === 0 ? C.umber2 : (x - y) % 3 === 0 ? C.umber1 : C.ink);
  // lower panel
  rect(g, 8, 38, w - 16, 34, C.umber1); rect(g, 8, 38, w - 16, 1, C.umber0); rect(g, 8, 38, 1, 34, C.umber0);
  rect(g, 9, 71, w - 17, 1, C.umber3); rect(g, w - 9, 39, 1, 33, C.umber3);
  // knob + lock plate
  rect(g, w - 8, 40, 4, 10, C.umber3); px(g, w - 7, 47, C.ink);
  rect(g, w - 9, 42, 3, 3, C.sand); px(g, w - 9, 42, C.bone); px(g, w - 7, 44, C.umber2);
  // hinges + kick plate
  rect(g, 0, 8, 2, 7, C.soot); rect(g, 0, h - 16, 2, 7, C.soot);
  rect(g, 2, h - 8, w - 4, 6, C.umber3); rect(g, 2, h - 8, w - 4, 1, C.tan);
  px(g, 4, h - 5, C.umber1); px(g, w - 5, h - 5, C.umber1);
  return c;
}

/** One reel rotation frame (3-fold symmetric, so 8 frames cover 120°). */
function makeReelFrames(glow) {
  const frames = [];
  const r = 11;
  const face = glow ? [C.amber1, C.amber2, C.amber3] : [C.umber1, C.umber2, C.umber3];
  for (let f = 0; f < 8; f++) {
    const { c, g } = makeCanvas(2 * r + 2, 2 * r + 2);
    const rot = (f / 8) * ((Math.PI * 2) / 3);
    for (let y = -r; y <= r; y++) {
      for (let x = -r; x <= r; x++) {
        const d = Math.hypot(x, y);
        if (d > r + 0.3) continue;
        let col;
        if (d > r - 0.9) col = glow ? C.amber0 : C.umber0;
        else if (d < 2) col = C.ink;
        else if (d < 3.4) col = glow ? C.amber4 : C.sand;
        else {
          let a = Math.atan2(y, x) - rot;
          a = ((a % (Math.PI * 2 / 3)) + Math.PI * 2 / 3) % (Math.PI * 2 / 3);
          const win = Math.abs(a - Math.PI / 3) < 0.42 && d > 4.2 && d < r - 2;
          if (win) col = d < 7 ? C.umber0 : C.ink2;
          else col = x + y < -4 ? face[2] : x + y > 6 ? face[0] : face[1];
        }
        px(g, x + r + 1, y + r + 1, col);
      }
    }
    frames.push(c);
  }
  return frames;
}

/* ------------------------------------------------------------------ */
/* lighting                                                            */
/* ------------------------------------------------------------------ */

/** Palette colour → [lit1, lit2] warmer/brighter neighbours. */
function makeLitLUT() {
  const lut = new Map();
  const a = hexToRgb(C.amber3);
  for (const hex of PALETTE) {
    const [r, g, b] = hexToRgb(hex);
    const lit = (t, gain) => {
      const q = [r + (a[0] - r) * t, g + (a[1] - g) * t, b + (a[2] - b) * t].map((v) => clamp(Math.round(v * gain + 6), 0, 255));
      return nearest(q[0], q[1], q[2]);
    };
    let l1 = lit(0.1, 1.22), l2 = lit(0.2, 1.45);
    if (l1.join() === [r, g, b].join()) l1 = lit(0.16, 1.3);
    if (l2.join() === l1.join()) l2 = lit(0.26, 1.5);
    lut.set((r << 16) | (g << 8) | b, [l1, l2]);
  }
  return lut;
}

/** Cone light strength (0..1) at a pixel relative to the bulb. */
function coneK(dx, y) {
  const by = LAMP_BULB_Y;
  const r = Math.hypot(dx, y - by);
  let k = 0;
  if (y < by - 2) {
    k = r < 22 ? 0.35 * (1 - r / 22) : 0; // spill onto ceiling / wall above the shade
  } else if (y <= UNDER_Y) {
    const t = (y - by) / (FLOOR_Y - by);
    const hw = 8 + t * 60;
    const e = Math.abs(dx) / hw;
    if (e < 1) k = (1 - 0.5 * Math.min(1, t)) * Math.pow(1 - e * e, 0.8);
    if (r < 18) k = Math.max(k, 1 - r / 18);
  }
  if (y >= DECK_Y - 2 && y <= UNDER_Y) {
    const d = Math.hypot(dx / 66, (y - FLOOR_Y + 3) / 9);
    if (d < 1) k = Math.max(k, 0.9 * (1 - d));
  }
  return clamp(k, 0, 1);
}

const LEVELS = [0.62, 0.75, 0.88, 1.0];

/** Build the 4 intensity frames for one lamp from the baked world pixels. */
function makeConeFrames(worldData, lut, lx) {
  const x0 = lx - CONE.w / 2, y0 = CONE.top;
  const frames = [];
  for (const I of LEVELS) {
    const { c, g } = makeCanvas(CONE.w, CONE.h);
    const img = g.createImageData(CONE.w, CONE.h);
    const d = img.data;
    for (let y = 0; y < CONE.h; y++) {
      const wy = y0 + y;
      for (let x = 0; x < CONE.w; x++) {
        const wx = x0 + x;
        if (wx < 0 || wx >= WORLD_W) continue;
        const o = (y * CONE.w + x) * 4;
        // light leaking through the board seams into the crawlspace
        if (wy > UNDER_Y + 1) {
          const seam = ((wx % BOARD_W) + BOARD_W) % BOARD_W;
          const dist = Math.abs(wx - lx);
          if ((seam === 0 || seam === 1) && dist < 56) {
            const len = (1 - dist / 56) * 40 * I;
            const fy = wy - UNDER_Y;
            if (fy < len && bayer(wx, wy) < (1 - fy / len) * (seam === 0 ? 0.75 : 0.3)) {
              const col = hexToRgb(fy < len * 0.35 && seam === 0 ? C.amber2 : fy < len * 0.7 ? C.amber1 : C.amber0);
              d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255;
            }
          }
          continue;
        }
        const k = coneK(wx - lx, wy) * I;
        if (k <= 0) continue;
        const wo = (wy * WORLD_W + wx) * 4;
        if (worldData[wo + 3] === 0) continue;
        const b = bayer(wx, wy);
        let tier = 0;
        if (k > 0.5) tier = b < (k - 0.5) * 2 ? 2 : 1;
        else if (b < k * 2) tier = 1;
        if (!tier) continue;
        const key = (worldData[wo] << 16) | (worldData[wo + 1] << 8) | worldData[wo + 2];
        let lit = lut.get(key);
        if (!lit) {
          const n = nearest(worldData[wo], worldData[wo + 1], worldData[wo + 2]);
          lit = lut.get((n[0] << 16) | (n[1] << 8) | n[2]);
          lut.set(key, lit);
        }
        const col = lit[tier - 1];
        d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    frames.push(c);
  }
  return { x: x0, y: y0, frames };
}

/** Lamp fixture: cord + dome shade (baked); bulb is drawn live. */
function paintLamp(g, lx) {
  rect(g, lx, 17, 1, 17, C.ink);
  rect(g, lx - 2, 16, 5, 2, C.umber2);
  rect(g, lx - 2, 33, 5, 2, C.umber3);
  // dome
  for (let y = 0; y < 8; y++) {
    const hw = Math.round(3 + (y / 7) * 8);
    rect(g, lx - hw, 35 + y, hw * 2 + 1, 1, y < 2 ? C.umber3 : C.umber2);
    px(g, lx - hw, 35 + y, C.umber4); px(g, lx + hw, 35 + y, C.umber1);
    if (y > 1) px(g, lx - hw + 1, 35 + y, C.umber3);
  }
  rect(g, lx - 11, 42, 23, 1, C.umber1);
  rect(g, lx - 10, 43, 21, 1, C.amber1);
}

/* ------------------------------------------------------------------ */
/* loose boards                                                        */
/* ------------------------------------------------------------------ */

/** Sprites for a loose board: raised (askew) and pressed flat, copied from the world. */
function makeLooseSprites(world, i, R) {
  const x = i * BOARD_W, h = UNDER_Y - DECK_Y;
  const flat = makeCanvas(BOARD_W, h + 3);
  flat.g.drawImage(world, x, DECK_Y, BOARD_W, h, 0, 0, BOARD_W, h);
  const raised = makeCanvas(BOARD_W, h + 3);
  const lift = R.chance(0.5) ? 1 : -1; // which end sticks up
  for (let k = 0; k < BOARD_W; k++) {
    const t = lift > 0 ? 1 - k / (BOARD_W - 1) : k / (BOARD_W - 1);
    const dy = Math.round(t * 3);
    raised.g.drawImage(world, x + k, DECK_Y, 1, h, k, 3 - dy, 1, h);
  }
  // popped nail at the high end
  const nx = lift > 0 ? 3 : BOARD_W - 4;
  px(raised.g, nx, 2, C.sand); px(raised.g, nx, 3, C.umber3); px(raised.g, nx, 1, C.bone);
  // dark gap under the raised end + scuffed edge highlight
  rect(raised.g, lift > 0 ? 0 : BOARD_W - 6, h + 1, 6, 2, C.ink);
  return { i, x, flat: flat.c, raised: raised.c, lift };
}

/* ------------------------------------------------------------------ */
/* chalk notes                                                         */
/* ------------------------------------------------------------------ */

function wrap(text, maxChars) {
  const words = String(text).replace(/\s+/g, ' ').trim().split(' ');
  const lines = [];
  let cur = '';
  for (const w of words) {
    const next = cur ? cur + ' ' + w : w;
    if (next.length > maxChars && cur) { lines.push(cur); cur = w; } else cur = next;
  }
  if (cur) lines.push(cur);
  if (lines.length > 2) { lines.length = 2; lines[1] = lines[1].slice(0, maxChars - 1) + '…'; }
  return lines.map((l) => (l.length > maxChars ? l.slice(0, maxChars - 1) + '…' : l));
}

/** Render guestbook notes as scratchy chalk onto a transparent world-wide layer. */
export function paintChalk(notes, marks = []) {
  const { c, g } = makeCanvas(WORLD_W, 176);
  paintMarks(g, marks);
  const list = (notes || []).slice(0, CHALK_SLOTS.length);
  list.forEach((n, idx) => {
    const [sx, sy] = CHALK_SLOTS[idx];
    const lines = wrap(n && n.text ? n.text : '', 14);
    const th = LINE_H + EM + 2;
    const tmp = makeCanvas(100, th);
    lines.forEach((l, k) => drawText(tmp.g, l, 1, 1 + k * LINE_H, { color: C.bone }));
    const img = tmp.g.getImageData(0, 0, 100, th);
    const R = rng(0xc4a1 + idx * 977);
    const d = img.data;
    for (let i = 0; i < d.length; i += 4) {
      if (!d[i + 3]) continue;
      const x = (i / 4) % 100, y = ((i / 4) / 100) | 0;
      const keep = bayer(x + idx, y) < 0.66 && R() > 0.1;
      if (!keep) { d[i + 3] = 0; continue; }
      const col = hexToRgb(R() < 0.38 ? C.pale3 : C.bone);
      d[i] = col[0]; d[i + 1] = col[1]; d[i + 2] = col[2]; d[i + 3] = 255;
    }
    tmp.g.putImageData(img, 0, 0);
    g.drawImage(tmp.c, sx, sy);
    // underline scratch
    const uw = Math.min(90, lines[0] ? measureText(lines[0]) : 20);
    const uy = sy + (lines.length - 1) * LINE_H + CAP_TOP + 10;
    for (let x = sx + 2; x < sx + 4 + uw; x += 1) if (R() < 0.55) px(g, x, uy + (x % 7 === 0 ? 1 : 0), C.pale3);
  });
  return c;
}

/**
 * Returning visitors find the wall remembers them: a chalk cross and "YOU" where
 * the listener caught them on an earlier visit to the same address.
 */
function paintMarks(g, marks) {
  (marks || []).slice(-6).forEach((m, i) => {
    const x = Math.round(Math.max(24, Math.min(WORLD_W - 40, m)));
    const y = 132 + (i % 2) * 6; // on the wainscot, clear of the window
    const R = rng(0x7e11 + i * 131 + x);
    const chalk = () => (R() < 0.3 ? C.pale3 : C.bone);
    for (let k = -4; k <= 4; k++) {
      if (R() < 0.85) px(g, x + k, y + k, chalk());
      if (R() < 0.85) px(g, x + k, y - k, chalk());
    }
    const tmp = makeCanvas(24, LINE_H + 2);
    drawText(tmp.g, 'YOU', 1, 1, { color: C.bone });
    const img = tmp.g.getImageData(0, 0, 24, LINE_H + 2);
    for (let p = 0; p < img.data.length; p += 4) {
      if (!img.data[p + 3]) continue;
      if (R() < 0.25) img.data[p + 3] = 0;
    }
    tmp.g.putImageData(img, 0, 0);
    g.drawImage(tmp.c, x - 9, y + 7);
  });
}

/* ------------------------------------------------------------------ */
/* rugs                                                                */
/* ------------------------------------------------------------------ */

/**
 * A worn runner rug lying on the planks (x0..x1): faded red field, umber border
 * stripes, a small diamond motif, threadbare patches, a lip draped over the
 * floor edge and fringe at both ends. Footfalls on it are silent.
 */
function paintRug(g, R, x0, x1) {
  const w = x1 - x0;
  const top = DECK_Y + 1;               // back edge on the deck
  // top surface
  rect(g, x0, top, w, 1, C.red0);
  rect(g, x0, top + 1, w, 1, C.umber3);
  rect(g, x0, top + 2, w, 3, C.red1);
  rect(g, x0, top + 5, w, 1, C.umber3);
  // diamond motif along the middle
  for (let x = x0 + 4; x < x1 - 3; x += 8) {
    px(g, x, top + 3, C.red0); px(g, x - 1, top + 3, C.umber2); px(g, x + 1, top + 3, C.umber2);
    px(g, x, top + 2, C.umber2); px(g, x, top + 4, C.umber2);
  }
  // draped lip over the front edge of the boards
  rect(g, x0, FLOOR_Y, w, 1, C.red1);
  rect(g, x0, FLOOR_Y + 1, w, 1, C.umber2);
  rect(g, x0, FLOOR_Y + 2, w, 1, C.red0);
  for (let x = x0; x < x1; x += 2) px(g, x, FLOOR_Y + 3, R.chance(0.7) ? C.sand : C.tan);
  // wear: threadbare dither + scuffs
  for (let y = top + 1; y < FLOOR_Y + 3; y++) for (let x = x0; x < x1; x++) if (bayer(x, y) < 0.12 && R() < 0.6) px(g, x, y, C.umber2);
  for (let i = 0; i < 3; i++) { const sx = R.int(x0 + 4, x1 - 10); rect(g, sx, top + 2 + R.int(0, 2), R.int(3, 7), 1, C.red0); }
  // fringe at both ends
  for (let y = top + 1; y < FLOOR_Y + 3; y += 2) {
    px(g, x0 - 1, y, C.sand); px(g, x0 - 2, y + (R.chance(0.5) ? 1 : 0), C.tan);
    px(g, x1, y, C.sand); px(g, x1 + 1, y + (R.chance(0.5) ? 1 : 0), C.tan);
  }
}

/* ------------------------------------------------------------------ */
/* entry point                                                         */
/* ------------------------------------------------------------------ */

/**
 * Bake every static layer for one corridor.
 * @param {{ exit:{label:string,path:string}, loose:number[], rugs?:{x0:number,x1:number}[] }} opts
 */
export function buildCorridorArt({ exit, loose, rugs = [] }) {
  const R = rng(0x404c0de); // fixed art seed: the room always looks the same
  const { c: bake, g } = softCanvas(WORLD_W, H);
  const mask = new Uint8Array(WORLD_W * H);

  paintCeiling(g, R);
  paintWallpaper(g, R, mask);
  paintPeel(g, R, mask);
  paintDrips(g, R);
  paintWainscot(g, R);
  paintCeilingFront(g, R);
  paintCoolShadows(g);
  paintFloor(g, R);
  paintCrawlspace(g, R);

  paintWindowFrame(g, R);
  paintPlaque(g);
  paintCorkBoard(g, R);
  paintBench(g);
  paintPipes(g);
  paintReelDeck(g, R);
  paintRack(g);
  paintAntennaDesk(g);
  paintOnAirBox(g, false);
  paintClockAndCabinet(g, R);
  paintDoorFrame(g, exit);
  for (const lx of LAMPS) paintLamp(g, lx);

  // rugs lie on the planks (seeded per address; never over loose boards)
  const RR = rng(0x7a9 + rugs.length);
  for (const r of rugs) paintRug(g, RR, r.x0, r.x1);

  // loose boards: copy sprites, then cut the slots out of the deck
  const looseSprites = loose.map((i) => makeLooseSprites(bake, i, R));
  for (const s of looseSprites) {
    rect(g, s.x, DECK_Y, BOARD_W, UNDER_Y - DECK_Y, C.ink);
    rect(g, s.x + 1, UNDER_Y - 2, BOARD_W - 2, 2, C.void);
  }

  const data = g.getImageData(0, 0, WORLD_W, H).data;
  const lut = makeLitLUT();
  const cones = LAMPS.map((lx) => ({ lx, ...makeConeFrames(data, lut, lx) }));

  // runtime copy on a regular (GPU-friendly) canvas: drawn every frame
  const { c: world, g: wg } = makeCanvas(WORLD_W, H);
  wg.drawImage(bake, 0, 0);

  const onAir = makeCanvas(ON_AIR.w, ON_AIR.h);
  onAir.g.translate(-ON_AIR.x, -ON_AIR.y);
  paintOnAirBox(onAir.g, true);

  return {
    world,
    sky: paintSky(),
    cones,
    loose: looseSprites,
    reelFrames: [makeReelFrames(true), makeReelFrames(false)],
    doorPanel: makeDoorPanel(R),
    onAir: onAir.c,
  };
}
