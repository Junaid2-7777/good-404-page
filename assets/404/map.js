// 404 — the station map (scene 1 + 2): an evacuation floor plan whose
// corridors and rooms spell 404, the visitor's junction close-up, and the
// breaker trip for the quick exit.
//
// Rendering model
//   • The whole plan is rasterised ONCE into a 640×300 offscreen canvas
//     (pixel-level region map → auto walls → per-pixel shading → props).
//   • Every frame we copy that canvas into a "world" buffer, draw the few
//     animated overlays (lamp pools, the listener's red light, meters, dust,
//     the marker) and blit the world through an integer-snapped camera.
//   • Lighting is palette-pure: lamp pools and the red light are pre-baked
//     recolourings of the static pixels (dithered), never alpha blends.
//
// Public API: see createStationMap() at the bottom.

import { C } from './palette.js';
import { makeCanvas, rng, hexToRgb, rgbToHex, bayer, BAYER4, clamp, lerp, smooth, ease } from './pixel.js';
import { drawText, measureText, EM, CAP_TOP } from './font.js';
import { buildSprites, HOTSPOTS } from './map-sprites.js';
import { CELL, MAP_W, MAP_H, DIAG_WALL, DIGITS, LINKS, BREAKER, JUNCTION } from './map-layout.js';

const W = MAP_W;
const H = MAP_H;
const N = W * H;
const WALL_R = 4;            // wall thickness grown around floors (px)
const ZOOM_J = 3;            // junction zoom (integer → crisp)
const ZOOM_TIME = 0.9;
const INTRO_TIME = 1.2;
const BREAKER_TIME = 1.6;
const BREAK_CELL = 4;        // granularity of the red stain spreading through the plan
// sign plate height in glyph pixels: 3 px padding + ink (cap top → descender) + 3 px
const PLATE_H = EM - CAP_TOP + 6;

/* ------------------------------------------------------------------ */
/* colour helpers (palette-pure remaps)                                */
/* ------------------------------------------------------------------ */

const RGB = {};
for (const hex of Object.values(C)) RGB[hex] = hexToRgb(hex);
const key = (r, g, b) => (r << 16) | (g << 8) | b;
const KEY = {}; // hex → int key
for (const hex of Object.values(C)) { const [r, g, b] = RGB[hex]; KEY[hex] = key(r, g, b); }

/** Build an int-key → [r,g,b] remap from a hex → hex table (identity for missing). */
function remap(table) {
  const m = new Map();
  for (const hex of Object.values(C)) {
    const to = table[hex] || hex;
    m.set(KEY[hex], RGB[to]);
  }
  return m;
}

// one step brighter (lamp light)
const LIGHT = remap({
  [C.void]: C.ink, [C.ink]: C.soot, [C.ink2]: C.soot, [C.cabinet]: C.soot, [C.soot]: C.umber0,
  [C.umber0]: C.umber1, [C.umber1]: C.umber2, [C.umber2]: C.umber3, [C.umber3]: C.umber4,
  [C.umber4]: C.tan, [C.tan]: C.sand, [C.sand]: C.paper, [C.paper]: C.bone,
  [C.olive0]: C.olive1, [C.olive1]: C.olive2, [C.olive2]: C.olive3, [C.olive3]: C.olive4,
  [C.olive4]: C.olive5, [C.olive5]: C.sand,
  [C.amber0]: C.amber1, [C.amber1]: C.amber2, [C.amber2]: C.amber3, [C.amber3]: C.amber4, [C.amber4]: C.amber5,
});
// warm cast (olive → umber/amber), used near the lamp tube
const WARM = remap({
  [C.olive1]: C.umber1, [C.olive2]: C.umber2, [C.olive3]: C.umber3, [C.olive4]: C.umber4,
  [C.olive5]: C.tan, [C.umber4]: C.amber2, [C.tan]: C.amber3, [C.sand]: C.amber4, [C.soot]: C.amber0,
  [C.umber0]: C.amber0, [C.umber1]: C.amber0, [C.umber2]: C.amber1, [C.umber3]: C.amber1,
});
// one step darker (the listener's unlit room)
const DARK = remap({
  [C.olive0]: C.ink, [C.olive1]: C.olive0, [C.olive2]: C.olive1, [C.olive3]: C.olive2,
  [C.olive4]: C.olive3, [C.olive5]: C.olive4,
  [C.soot]: C.ink, [C.umber0]: C.soot, [C.umber1]: C.umber0, [C.umber2]: C.umber1, [C.umber3]: C.umber2,
  [C.umber4]: C.umber3, [C.tan]: C.umber3, [C.sand]: C.umber4, [C.paper]: C.tan, [C.bone]: C.sand,
  [C.amber1]: C.amber0, [C.amber2]: C.amber1, [C.amber3]: C.amber1, [C.amber4]: C.amber2,
  [C.green]: C.green0,
});

const lum = ([r, g, b]) => 0.3 * r + 0.59 * g + 0.11 * b;
/** Luminance → red ramp. `bright` for the listener's light / breaker flash. */
function redOf(rgb, x, y, bright) {
  const Y = lum(rgb);
  const d = bayer(x, y);
  if (bright) {
    if (Y < 14) return RGB[C.red0];
    if (Y < 60) return d < 0.35 ? RGB[C.red1] : RGB[C.red0];
    if (Y < 120) return d < 0.5 ? RGB[C.red2] : RGB[C.red1];
    if (Y < 165) return RGB[C.red2];
    return d < 0.5 ? RGB[C.red3] : RGB[C.red2];
  }
  if (Y < 16) return RGB[C.void];
  if (Y < 50) return d < 0.5 ? RGB[C.red0] : RGB[C.void];
  if (Y < 120) return RGB[C.red0];
  if (Y < 165) return d < 0.25 ? RGB[C.red2] : RGB[C.red1];
  return d < 0.6 ? RGB[C.red2] : RGB[C.red1];
}

/* ------------------------------------------------------------------ */
/* deterministic noise                                                 */
/* ------------------------------------------------------------------ */

function makeNoise(seed) {
  const h = (x, y, k) => {
    let n = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(k | 0, 1274126177) ^ seed;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
  };
  const vn = (x, y, s, k) => {
    const gx = x / s, gy = y / s;
    const x0 = Math.floor(gx), y0 = Math.floor(gy);
    const fx = smooth(gx - x0), fy = smooth(gy - y0);
    const a = h(x0, y0, k), b = h(x0 + 1, y0, k), c = h(x0, y0 + 1, k), d = h(x0 + 1, y0 + 1, k);
    return lerp(lerp(a, b, fx), lerp(c, d, fx), fy);
  };
  return { h, vn };
}

/* ------------------------------------------------------------------ */
/* plan rasteriser                                                     */
/* ------------------------------------------------------------------ */

function inZone(z, x, y) { return x >= z[0] && y >= z[1] && x < z[2] && y < z[3]; }

function buildPlan(seed, S) {
  const { h: hsh, vn } = makeNoise(seed);
  const reg = new Int16Array(N).fill(-1);
  const regions = [];
  const doors = [];
  const lamps = [];
  const props = [];

  /* 1. regions (floors) ------------------------------------------------ */
  DIGITS.forEach((D, di) => {
    const clips = D.clips.map((c) => ({ ...c, wz: c.wz || c.fz }));
    D._clips = clips;
    const floorOK = (lx, ly) => {
      for (const c of clips) if (inZone(c.fz, lx, ly) && c.a * lx + c.b * ly < c.c) return false;
      return true;
    };
    const paint = (id, rc) => {
      for (let ly = rc[1] * CELL; ly < rc[3] * CELL; ly++) {
        for (let lx = rc[0] * CELL; lx < rc[2] * CELL; lx++) {
          if (floorOK(lx, ly)) reg[(D.oy + ly) * W + D.ox + lx] = id;
        }
      }
    };
    const corr = regions.length;
    regions.push({ id: corr, digit: di, kind: 'corr', name: 'corridor' });
    D.corridors.forEach((rc) => paint(corr, rc));
    D._rooms = {};
    for (const [name, rc] of Object.entries(D.rooms)) {
      const id = regions.length;
      const listener = di === JUNCTION.digit && name === JUNCTION.listenerRoom;
      regions.push({ id, digit: di, kind: 'room', name, listener });
      D._rooms[name] = id;
      paint(id, rc);
    }
    D._corr = corr;
    // door gaps join the room on the swing side
    for (const [axis, cx, cy, swing, hinge] of D.doors) {
      const x = D.ox + cx * CELL, y = D.oy + cy * CELL;
      const w = axis === 'h' ? 12 : 4, hh = axis === 'h' ? 4 : 12;
      const sx = swing === 'left' ? x - 1 : swing === 'right' ? x + 4 : x + 6;
      const sy = swing === 'up' ? y - 1 : swing === 'down' ? y + 4 : y + 6;
      const ox = swing === 'left' ? x + 4 : swing === 'right' ? x - 1 : x + 6;
      const oy = swing === 'up' ? y + 4 : swing === 'down' ? y - 1 : y + 6;
      let owner = reg[sy * W + sx];
      if (owner < 0) owner = reg[oy * W + ox];
      for (let j = y; j < y + hh; j++) for (let i = x; i < x + w; i++) reg[j * W + i] = owner;
      doors.push({ axis, x, y, swing, hinge, digit: di, owner });
    }
    D.lamps.forEach(([lx, ly, o]) => lamps.push({ x: D.ox + lx, y: D.oy + ly, o, digit: di, region: corr }));
    D.props.forEach(([name, lx, ly]) => props.push({ name, x: D.ox + lx, y: D.oy + ly, digit: di }));
  });

  /* 2. walls: Chebyshev dilation of the floor, minus floor, diagonal clips */
  const floor = new Uint8Array(N);
  for (let i = 0; i < N; i++) floor[i] = reg[i] >= 0 ? 1 : 0;
  const hd = new Uint8Array(N);
  const ps = new Int32Array(Math.max(W, H) + 1);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) ps[x + 1] = ps[x] + floor[y * W + x];
    for (let x = 0; x < W; x++) hd[y * W + x] = ps[Math.min(W, x + WALL_R + 1)] - ps[Math.max(0, x - WALL_R)] > 0 ? 1 : 0;
  }
  const wall = new Uint8Array(N);
  for (let x = 0; x < W; x++) {
    for (let y = 0; y < H; y++) ps[y + 1] = ps[y] + hd[y * W + x];
    for (let y = 0; y < H; y++) {
      const i = y * W + x;
      if (!floor[i] && ps[Math.min(H, y + WALL_R + 1)] - ps[Math.max(0, y - WALL_R)] > 0) wall[i] = 1;
    }
  }
  for (const D of DIGITS) {
    for (const c of D._clips) {
      const z = c.wz;
      for (let ly = z[1]; ly < z[3]; ly++) {
        for (let lx = z[0]; lx < z[2]; lx++) {
          const i = (D.oy + ly) * W + D.ox + lx;
          if (wall[i] && c.a * lx + c.b * ly < c.c - DIAG_WALL) wall[i] = 0;
        }
      }
    }
  }

  /* 3. edge / distance helpers --------------------------------------- */
  const solid = (i) => floor[i] || wall[i];
  const e1 = new Uint8Array(N), e2 = new Uint8Array(N);
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (floor[i] && (!floor[i - 1] || !floor[i + 1] || !floor[i - W] || !floor[i + W])) e1[i] = 1;
    }
  }
  for (let y = 1; y < H - 1; y++) {
    for (let x = 1; x < W - 1; x++) {
      const i = y * W + x;
      if (floor[i] && !e1[i] && (e1[i - 1] || e1[i + 1] || e1[i - W] || e1[i + W])) e2[i] = 1;
    }
  }
  // distance to the wall above / below inside the same region (for drips & gradients)
  const dTop = new Int16Array(N), dBot = new Int16Array(N);
  for (let y = 1; y < H; y++) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (floor[i]) dTop[i] = reg[i - W] === reg[i] ? dTop[i - W] + 1 : 0;
  }
  for (let y = H - 2; y >= 0; y--) for (let x = 0; x < W; x++) {
    const i = y * W + x;
    if (floor[i]) dBot[i] = reg[i + W] === reg[i] ? dBot[i + W] + 1 : 0;
  }
  // region bounding boxes
  for (const r of regions) r.box = [W, H, 0, 0];
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const id = reg[y * W + x];
    if (id < 0) continue;
    const b = regions[id].box;
    if (x < b[0]) b[0] = x; if (y < b[1]) b[1] = y;
    if (x + 1 > b[2]) b[2] = x + 1; if (y + 1 > b[3]) b[3] = y + 1;
  }

  /* 4. per-pixel shading ---------------------------------------------- */
  const { c: staticC, g: sg } = makeCanvas(W, H);
  const img = sg.createImageData(W, H);
  const d = img.data;
  const put = (i, rgb) => { const k = i * 4; d[k] = rgb[0]; d[k + 1] = rgb[1]; d[k + 2] = rgb[2]; d[k + 3] = 255; };
  const P = (hex) => RGB[hex];

  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const i = y * W + x;
      if (floor[i]) {
        const id = reg[i];
        const R = regions[id];
        const dt = dTop[i], db = dBot[i];
        const hgt = dt + db + 1;
        const t = dt / hgt;
        const bz = bayer(x, y);
        const sp = hsh(x, y, 5);
        let c;
        if (R.kind === 'corr') {
          c = C.olive3;
          const n = vn(x, y, 7, 91 + R.digit);
          if (n < 0.32 && bz < (0.32 - n) * 2.6) c = C.olive2;
          else if (n > 0.7 && bz < (n - 0.7) * 2.2) c = C.olive4;
          if (sp < 0.035) c = C.olive2; else if (sp > 0.975) c = C.olive4; else if (sp > 0.996) c = C.olive5;
          // short stains running down from the north wall
          const ca = hsh(x, 1, id), cb = hsh(x, 2, id);
          if (ca < 0.12 && dt < 2 + cb * 6) c = ca < 0.04 ? C.olive1 : C.olive2;
          if (e2[i]) c = bz < 0.6 ? C.olive2 : c;
          if (e1[i]) c = C.ink;
        } else {
          // rooms: dark stained back wall, streaks and drips from the top
          c = C.olive1;
          if (bz < (1 - t / 0.5) * 0.85) c = C.olive2;
          const ca = hsh(x, 1, id), cb = hsh(x, 2, id), cc = hsh(x, 3, id);
          if (t < 0.55 && ca > 0.84 && bz < 0.75 - t) c = C.olive2;
          const n = vn(x, y, 6, 17 + id);
          if (n > 0.72 && bz < (n - 0.72) * 3) c = C.umber1;
          else if (n < 0.24 && bz < (0.24 - n) * 3) c = C.olive0;
          if (sp < 0.03) c = C.olive0; else if (sp > 0.988) c = C.olive3;
          const drip = 2 + cb * hgt * 0.6;
          if (cc < 0.3 && dt < drip) c = cc < 0.08 ? C.ink : C.olive0;
          else if (cc < 0.3 && dt < drip + 2 && cb > 0.5) c = C.olive0;
          if (dt <= 1) c = C.olive0;
          if (e2[i] && bz < 0.5) c = C.olive0;
          if (e1[i]) c = C.ink;
        }
        put(i, P(c));
      } else if (wall[i]) {
        let c = C.sand;
        const r = hsh(x, y, 7);
        if (r < 0.1) c = C.paper; else if (r < 0.34) c = C.tan; else if (r > 0.975) c = C.umber3;
        const ch = vn(x, y, 3, 55);
        if (ch > 0.78) c = ch > 0.86 ? C.umber3 : C.umber4;      // worn chips
        const outer = !solid(i - 1) || !solid(i + 1) || !solid(i - W) || !solid(i + W);
        if (outer) c = r < 0.5 ? C.tan : C.umber4;
        if (outer && !solid(i + W)) c = C.umber3;                // shadowed underside
        put(i, P(c));
      } else {
        const near = (x > 0 && wall[i - 1]) || (x < W - 1 && wall[i + 1]) || (y > 0 && wall[i - W]) || (y < H - 1 && wall[i + W]);
        put(i, P(near ? C.soot : C.void));
      }
    }
  }
  sg.putImageData(img, 0, 0);

  /* 5. doors, props --------------------------------------------------- */
  for (const dr of doors) drawDoor(sg, dr);
  for (const p of props) {
    const spr = S[p.name];
    if (spr) sg.drawImage(spr, p.x, p.y);
  }
  drawPipes(sg, { reg, floor, regions, doors, props, S, hsh });
  // breaker panel at the dead end of the left 4's crossbar
  const BD = DIGITS[BREAKER.digit];
  const breakerPos = { x: BD.ox + BREAKER.x, y: BD.oy + BREAKER.y };
  sg.drawImage(S.breaker, breakerPos.x, breakerPos.y);
  // the trapdoor in the junction corridor (closed, umber)
  const JD = DIGITS[JUNCTION.digit];
  const hatchPos = { x: JD.ox + JUNCTION.hatch[0], y: JD.oy + JUNCTION.hatch[1] };
  sg.drawImage(S.hatch, hatchPos.x, hatchPos.y);

  /* 6. the listener's room: keep a red-lit copy, then darken it ------- */
  const lr = regions.find((r) => r.listener);
  let listener = null;
  if (lr) {
    const [bx0, by0, bx1, by1] = lr.box;
    const bw = bx1 - bx0, bh = by1 - by0;
    const src = sg.getImageData(bx0, by0, bw, bh);
    const dim = new ImageData(bw, bh), hot = new ImageData(bw, bh);
    for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) {
      const gi = (by0 + y) * W + bx0 + x;
      if (reg[gi] !== lr.id) continue;
      const k = (y * bw + x) * 4;
      const rgb = [src.data[k], src.data[k + 1], src.data[k + 2]];
      const a = redOf(rgb, bx0 + x, by0 + y, false), b = redOf(rgb, bx0 + x, by0 + y, true);
      // dim copy: a touch brighter than the breaker red so the pool reads
      const Y = lum(rgb);
      const a2 = Y > 120 ? RGB[C.red1] : Y > 30 ? RGB[C.red0] : RGB[C.void];
      dim.data.set([a2[0], a2[1], a2[2], 255], k);
      hot.data.set([b[0], b[1], b[2], 255], k);
      const dk = DARK.get(key(rgb[0], rgb[1], rgb[2])) || rgb;
      const dk2 = DARK.get(key(dk[0], dk[1], dk[2])) || dk;
      src.data[k] = dk2[0]; src.data[k + 1] = dk2[1]; src.data[k + 2] = dk2[2];
    }
    sg.putImageData(src, bx0, by0);
    const cd = makeCanvas(bw, bh); cd.g.putImageData(dim, 0, 0);
    const ch = makeCanvas(bw, bh); ch.g.putImageData(hot, 0, 0);
    listener = { box: [bx0, by0, bw, bh], dim: cd.c, hot: ch.c, tmp: makeCanvas(bw, bh) };
  }

  /* 7. lamp pools: three baked intensities per lamp ------------------- */
  const full = sg.getImageData(0, 0, W, H).data;
  lamps.forEach((L) => {
    const rx = L.o === 'h' ? 36 : 14, ry = L.o === 'h' ? 14 : 36;
    L.pools = [0.55, 0.85, 1.1].map((strength) => bakePool(full, reg, L, rx, ry, strength));
  });

  return { staticC, reg, floor, wall, regions, doors, lamps, props, listener, breakerPos, hatchPos };
}

/**
 * Service pipes hugging a side wall in some rooms (seeded), routed around
 * props and door swings: 2px umber run with tan joints and a small elbow.
 */
function drawPipes(g, { reg, floor, regions, doors, props, S, hsh }) {
  const busy = new Uint8Array(N);
  const mark = (x, y, w, h) => {
    for (let j = Math.max(0, y); j < Math.min(H, y + h); j++)
      for (let i = Math.max(0, x); i < Math.min(W, x + w); i++) busy[j * W + i] = 1;
  };
  for (const p of props) { const s = S[p.name]; if (s) mark(p.x - 1, p.y - 1, s.width + 2, s.height + 2); }
  for (const d of doors) mark(d.x - 14, d.y - 14, 32, 32);
  const free = (x, y) => x >= 0 && y >= 0 && x < W && y < H && floor[y * W + x] && !busy[y * W + x];
  for (const r of regions) {
    if (r.kind !== 'room' || r.listener) continue;
    const roll = hsh(r.id, 7, 3);
    if (roll > 0.55) continue;
    const [x0, y0, x1, y1] = r.box;
    const left = hsh(r.id, 8, 3) < 0.5;
    const px = left ? x0 + 2 + ((hsh(r.id, 9, 3) * 3) | 0) : x1 - 4 - ((hsh(r.id, 9, 3) * 3) | 0);
    // find the first floor row of this column under the top wall
    let ty = y0;
    while (ty < y1 && reg[ty * W + px] !== r.id) ty++;
    const len = 8 + ((hsh(r.id, 10, 3) * (y1 - ty) * 0.45) | 0);
    let ok = true;
    for (let y = ty + 1; y < ty + len + 3 && ok; y++) if (!free(px, y) || !free(px + 1, y)) ok = false;
    if (!ok) continue;
    for (let y = ty + 1; y < ty + len; y++) {
      g.fillStyle = (y - ty) % 7 === 0 ? C.tan : C.umber3; g.fillRect(px, y, 1, 1);
      g.fillStyle = (y - ty) % 7 === 0 ? C.umber3 : C.umber1; g.fillRect(px + 1, y, 1, 1);
    }
    // elbow toward the room's middle + valve
    const dir = left ? 1 : -1;
    const ey = ty + len;
    for (let k = 0; k < 5; k++) {
      const ex = px + (left ? k : 1 - k);
      if (!free(ex, ey) || !free(ex, ey + 1)) break;
      g.fillStyle = C.umber3; g.fillRect(ex, ey, 1, 1);
      g.fillStyle = C.umber1; g.fillRect(ex, ey + 1, 1, 1);
    }
    g.fillStyle = C.tan; g.fillRect(px + (dir > 0 ? 0 : 0), ey - 1, 2, 1);
  }
}

/** Bake a dithered light pool for one lamp at one strength (transparent elsewhere). */
function bakePool(full, reg, L, rx, ry, strength) {
  const x0 = Math.max(0, L.x - rx), y0 = Math.max(0, L.y - ry);
  const x1 = Math.min(W, L.x + rx + 1), y1 = Math.min(H, L.y + ry + 1);
  const { c, g } = makeCanvas(x1 - x0, y1 - y0);
  const im = g.createImageData(x1 - x0, y1 - y0);
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      const gi = y * W + x;
      if (reg[gi] !== L.region) continue;
      const dx = (x - L.x) / rx, dy = (y - L.y) / ry;
      const dd = Math.sqrt(dx * dx + dy * dy);
      if (dd >= 1) continue;
      const I = Math.pow(1 - dd, 1.25) * strength * 3.2;
      let s = Math.floor(I);
      if (bayer(x, y) < I - s) s++;
      if (s <= 0) continue;
      const k = gi * 4;
      let rgb = [full[k], full[k + 1], full[k + 2]];
      const step = (m) => { rgb = m.get(key(rgb[0], rgb[1], rgb[2])) || rgb; };
      step(LIGHT);
      if (s >= 2) step(WARM);
      if (s >= 3) step(LIGHT);
      const o = ((y - y0) * (x1 - x0) + (x - x0)) * 4;
      im.data[o] = rgb[0]; im.data[o + 1] = rgb[1]; im.data[o + 2] = rgb[2]; im.data[o + 3] = 255;
    }
  }
  g.putImageData(im, 0, 0);
  return { c, x: x0, y: y0 };
}

/** Floor-plan door symbol: a swung leaf and a quarter-circle arc. */
function drawDoor(g, d) {
  const r = 11;
  const px = (x, y, col) => { g.fillStyle = col; g.fillRect(x | 0, y | 0, 1, 1); };
  // hinge point (first pixel inside the swing side), leaf direction, arc sweep direction
  let hx, hy, lx, ly, ax, ay;
  if (d.axis === 'h') {
    const dir = d.swing === 'up' ? -1 : 1;
    hy = d.swing === 'up' ? d.y - 1 : d.y + 4;
    hx = d.hinge === 'a' ? d.x : d.x + 11;
    lx = 0; ly = dir;
    ax = d.hinge === 'a' ? 1 : -1; ay = 0;
  } else {
    const dir = d.swing === 'left' ? -1 : 1;
    hx = d.swing === 'left' ? d.x - 1 : d.x + 4;
    hy = d.hinge === 'a' ? d.y : d.y + 11;
    lx = dir; ly = 0;
    ax = 0; ay = d.hinge === 'a' ? 1 : -1;
  }
  // arc: 2px (tan rim, sand body) with an ink shadow toward the hinge
  const at = (rad, t) => [
    hx + Math.round(lx * rad * Math.cos(t) + ax * rad * Math.sin(t)),
    hy + Math.round(ly * rad * Math.cos(t) + ay * rad * Math.sin(t)),
  ];
  for (let a = 0; a <= 90; a += 1.5) {
    const t = (a * Math.PI) / 180;
    px(...at(r - 2, t), C.ink);
  }
  for (let a = 0; a <= 90; a += 1.5) {
    const t = (a * Math.PI) / 180;
    px(...at(r - 1, t), C.sand);
    px(...at(r, t), a < 25 ? C.paper : C.tan);
  }
  // leaf: 2px (paper edge + sand) with an ink line on the hinge side
  for (let k = 0; k <= r; k++) {
    px(hx + lx * k, hy + ly * k, C.paper);
    px(hx + lx * k + ax, hy + ly * k + ay, C.sand);
    px(hx + lx * k + ax * 2, hy + ly * k + ay * 2, C.ink);
  }
  px(hx, hy, C.bone);
}

/* ------------------------------------------------------------------ */
/* breaker wiring graph                                                */
/* ------------------------------------------------------------------ */

function buildWiring(plan) {
  const nodes = new Map(); // "x,y" → { x, y, edges: [], t }
  const node = (x, y) => {
    const k = x + ',' + y;
    let n = nodes.get(k);
    if (!n) { n = { x, y, edges: [], t: Infinity, deg: 0 }; nodes.set(k, n); }
    return n;
  };
  const edges = [];
  const addPoly = (pts) => {
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = node(pts[i][0], pts[i][1]), b = node(pts[i + 1][0], pts[i + 1][1]);
      const len = Math.abs(a.x - b.x) + Math.abs(a.y - b.y);
      if (!len) continue;
      const e = { a, b, len };
      a.edges.push(e); b.edges.push(e); a.deg++; b.deg++;
      edges.push(e);
    }
  };
  for (const D of DIGITS) for (const poly of D.wires) addPoly(poly.map(([x, y]) => [D.ox + x, D.oy + y]));
  for (const poly of LINKS) addPoly(poly);
  // Dijkstra from the breaker (tiny graph → simple O(n²))
  const src = node(BREAKER.wire[0], BREAKER.wire[1]);
  src.t = 0;
  const open = new Set([src]);
  while (open.size) {
    let best = null;
    for (const n of open) if (!best || n.t < best.t) best = n;
    open.delete(best);
    for (const e of best.edges) {
      const o = e.a === best ? e.b : e.a;
      if (best.t + e.len < o.t) { o.t = best.t + e.len; open.add(o); }
    }
  }
  let maxD = 0;
  for (const n of nodes.values()) if (n.t < Infinity) maxD = Math.max(maxD, n.t);
  const speed = maxD / 1.2; // px per second: reach the far end at 1.2 s
  for (const n of nodes.values()) n.t = n.t / speed;

  // red stain arrival per 8×8 cell: multi-source Dijkstra seeded from the wires
  const gw = Math.ceil(W / BREAK_CELL), gh = Math.ceil(H / BREAK_CELL);
  const cellT = new Float32Array(gw * gh).fill(Infinity);
  for (const e of edges) {
    const steps = Math.max(1, Math.round(e.len / 4));
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const x = lerp(e.a.x, e.b.x, f), y = lerp(e.a.y, e.b.y, f);
      const t = Math.min(e.a.t + (f * e.len) / speed, e.b.t + ((1 - f) * e.len) / speed);
      const ci = Math.floor(y / BREAK_CELL) * gw + Math.floor(x / BREAK_CELL);
      if (t < cellT[ci]) cellT[ci] = t;
    }
  }
  const spread = (BREAK_CELL / (speed * 0.45)); // seconds per cell away from the wire
  for (let pass = 0; pass < 6; pass++) {        // cheap relaxation (both directions)
    for (let y = 0; y < gh; y++) for (let x = 0; x < gw; x++) {
      const i = y * gw + x;
      let t = cellT[i];
      if (x > 0) t = Math.min(t, cellT[i - 1] + spread);
      if (y > 0) t = Math.min(t, cellT[i - gw] + spread);
      cellT[i] = t;
    }
    for (let y = gh - 1; y >= 0; y--) for (let x = gw - 1; x >= 0; x--) {
      const i = y * gw + x;
      let t = cellT[i];
      if (x < gw - 1) t = Math.min(t, cellT[i + 1] + spread);
      if (y < gh - 1) t = Math.min(t, cellT[i + gw] + spread);
      cellT[i] = t;
    }
  }
  // only cells that contain building pixels need recolouring
  const cells = [];
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
    let any = false;
    for (let y = cy * BREAK_CELL; y < Math.min(H, (cy + 1) * BREAK_CELL) && !any; y++) {
      for (let x = cx * BREAK_CELL; x < Math.min(W, (cx + 1) * BREAK_CELL); x++) {
        const i = y * W + x;
        if (plan.floor[i] || plan.wall[i]) { any = true; break; }
      }
    }
    if (any) cells.push({ x: cx * BREAK_CELL, y: cy * BREAK_CELL, t: Math.min(cellT[cy * gw + cx], 1.35) });
  }
  cells.sort((a, b) => a.t - b.t);
  const cellAt = (x, y) => cellT[Math.floor(y / BREAK_CELL) * gw + Math.floor(x / BREAK_CELL)];
  return { nodes: [...nodes.values()], edges, speed, cells, cellAt };
}

/* ------------------------------------------------------------------ */
/* dither overlay patterns                                             */
/* ------------------------------------------------------------------ */

function makePatterns(g, color) {
  const out = [];
  for (let k = 0; k <= 16; k++) {
    const { c, g: pg } = makeCanvas(4, 4);
    pg.fillStyle = color;
    for (let y = 0; y < 4; y++) for (let x = 0; x < 4; x++) if (BAYER4[y][x] < k) pg.fillRect(x, y, 1, 1);
    out.push(g.createPattern(c, 'repeat'));
  }
  return out;
}

/** Dithered disc mask (opaque pixels where lit) for compositing a light. */
function discMask(r, power) {
  const { c, g } = makeCanvas(r * 2 + 1, r * 2 + 1);
  g.fillStyle = '#fff';
  for (let y = -r; y <= r; y++) for (let x = -r; x <= r; x++) {
    const d = Math.sqrt(x * x + y * y) / r;
    if (d < 1 && bayer(x + r, y + r) < Math.pow(1 - d, power) * 1.6) g.fillRect(x + r, y + r, 1, 1);
  }
  return c;
}

/* ------------------------------------------------------------------ */
/* public factory                                                      */
/* ------------------------------------------------------------------ */

/**
 * createStationMap({ seed, reducedMotion }) → station map scene.
 *   width/height  640×300 internal art pixels
 *   update(dt, sample)  sample = signal timeline sample ({ level, on, source, … }) or null
 *   render(g)           draws into a 640×300 context
 *   intro(), zoomToJunction(), zoomToMap(), tripBreaker() → Promise
 *   setExits({ home, alt, secret }), setSelected(id), hitTest(x, y) → id|null
 *   doorRects() → [{ id, label, x, y, w, h }] junction hit areas (screen px) for DOM overlays
 */
export function createStationMap({ seed = 0x404, reducedMotion = false } = {}) {
  const S = buildSprites();
  const plan = buildPlan(seed >>> 0, S);
  const R = rng((seed ^ 0x51ed270b) >>> 0);   // layout variations
  const A = rng((seed ^ 0x2c1b3c6d) >>> 0);   // animation randomness

  const world = makeCanvas(W, H);
  const wg = world.g;
  const voidPat = makePatterns(wg, C.void);

  /* lamps: seeded dead/sputtering lamp, intro order ------------------- */
  const lamps = plan.lamps;
  const deadIdx = R.int(0, lamps.length - 1);
  const sputterIdx = (deadIdx + 3 + R.int(0, 4)) % lamps.length;
  lamps.forEach((L, i) => {
    L.dead = i === deadIdx;
    L.sputter = i === sputterIdx;
    L.flick = 0;          // seconds of flicker burst left
    L.flickOff = false;
    L.order = 0;
    L.killAt = Infinity;  // breaker
  });
  [...lamps].sort((a, b) => a.x - b.x || a.y - b.y).forEach((L, i) => { L.order = i; });

  /* animated widgets inside props ------------------------------------ */
  const widgets = [];
  for (const p of plan.props) {
    const hs = HOTSPOTS[p.name];
    if (!hs) continue;
    widgets.push({ type: p.name, x: p.x, y: p.y, hs, phase: A() * 10, inListener: plan.reg[(p.y + 4) * W + p.x + 4] >= 0 && plan.regions[plan.reg[(p.y + 4) * W + p.x + 4]].listener });
  }

  /* the junction ------------------------------------------------------ */
  const JD = DIGITS[JUNCTION.digit];
  const marker = { x: JD.ox + JUNCTION.marker[0], y: JD.oy + JUNCTION.marker[1] };
  const jDoors = {
    home: { gx: JD.ox + JUNCTION.doors.home.gap[0], gy: JD.oy + JUNCTION.doors.home.gap[1] },
    alt: { gx: JD.ox + JUNCTION.doors.alt.gap[0], gy: JD.oy + JUNCTION.doors.alt.gap[1] },
  };
  const camMap = { left: 0, top: 0, w: W };
  const jw = W / ZOOM_J;
  const camJ = {
    left: clamp(Math.round((marker.x - jw / 2) * ZOOM_J) / ZOOM_J, 0, W - jw),
    top: clamp(Math.round((marker.y - 6 - (H / ZOOM_J) / 2) * ZOOM_J) / ZOOM_J, 0, H - H / ZOOM_J),
    w: jw,
  };

  /* listener light ---------------------------------------------------- */
  const L = plan.listener;
  const lightMaskOuter = discMask(24, 1.2);
  const lightMaskInner = discMask(11, 1.6);
  const lite = L ? {
    x: L.box[2] * 0.3, y: L.box[3] * 0.4, tx: L.box[2] * 0.6, ty: L.box[3] * 0.5, wait: 0, glow: 0,
  } : null;

  /* dust -------------------------------------------------------------- */
  const corrPixels = [];
  for (let i = 0; i < N; i += 7) {
    const id = plan.reg[i];
    if (id >= 0 && plan.regions[id].kind === 'corr') corrPixels.push(i);
  }
  const dust = [];
  const spawnDust = (p) => {
    const i = corrPixels[(A() * corrPixels.length) | 0];
    p.x = i % W; p.y = (i / W) | 0;
    p.vx = (A() - 0.5) * 2.2; p.vy = (A() - 0.6) * 1.6;
    p.life = 3 + A() * 5; p.age = 0;
    p.col = A() < 0.3 ? C.paper : C.sand;
    return p;
  };
  if (!reducedMotion) for (let i = 0; i < 22; i++) { const p = spawnDust({}); p.age = A() * p.life; dust.push(p); }

  /* state ------------------------------------------------------------- */
  let time = 0;
  let level = 0, on = false, source = null;
  let exits = { home: { label: '/' }, alt: null, secret: null };
  let selected = 'home';
  const cam = { ...camMap };
  let tween = null;          // { from, to, t, resolve }
  let view = 'map';          // 'map' | 'junction'
  let jReveal = 0;           // 0..1 junction overlays (arrows grow)
  let introT = Infinity;     // seconds since intro() (Infinity = not running / done)
  let introResolve = null;
  let brk = null;            // breaker state
  let dashT = 0;

  /* -------------------------------------------------------------------- */
  /* update                                                               */
  /* -------------------------------------------------------------------- */

  function update(dt, sample) {
    dt = clamp(dt || 0, 0, 0.1);
    time += dt;
    level = sample && typeof sample.level === 'number' ? clamp(sample.level, 0, 1) : 0;
    on = !!(sample && sample.on);
    source = sample ? sample.source || null : null;
    if (!reducedMotion) dashT += dt;

    // camera
    if (tween) {
      tween.t += dt / ZOOM_TIME;
      const e = ease.inOutCubic(clamp(tween.t, 0, 1));
      const a = tween.from, b = tween.to;
      cam.w = Math.exp(lerp(Math.log(a.w), Math.log(b.w), e));
      const ca = [a.left + a.w / 2, a.top + (a.w * H) / W / 2];
      const cb = [b.left + b.w / 2, b.top + (b.w * H) / W / 2];
      const cx = lerp(ca[0], cb[0], e), cy = lerp(ca[1], cb[1], e);
      cam.left = clamp(cx - cam.w / 2, 0, W - cam.w);
      cam.top = clamp(cy - (cam.w * H) / W / 2, 0, H - (cam.w * H) / W);
      if (tween.t >= 1) {
        Object.assign(cam, b);
        const done = tween.resolve;
        tween = null;
        if (done) done();
      }
    }
    if (view === 'junction' && !tween) jReveal = Math.min(1, jReveal + dt / 0.45);
    else jReveal = 0;

    // intro
    if (introT < Infinity) {
      introT += dt;
      if (introT >= INTRO_TIME) {
        introT = Infinity;
        if (introResolve) { const r = introResolve; introResolve = null; r(); }
      }
    }

    // lamps
    const below = source === 'below' && level > 0.1;
    for (const Lm of lamps) {
      if (reducedMotion) { Lm.flickOff = false; continue; }
      if (Lm.flick > 0) {
        Lm.flick -= dt;
        Lm.flickOff = A() < 0.45;
        if (Lm.flick <= 0) Lm.flickOff = false;
      } else {
        const rate = Lm.sputter ? 0.6 : below ? 0.9 : 0.025;
        if (A() < rate * dt) Lm.flick = 0.08 + A() * (Lm.sputter ? 0.4 : 0.22);
      }
    }

    // listener light drifts slowly between points in its room
    if (lite) {
      const [, , bw, bh] = L.box;
      lite.wait -= dt;
      const dx = lite.tx - lite.x, dy = lite.ty - lite.y;
      const dist = Math.hypot(dx, dy);
      const sp = reducedMotion ? 2 : 6;
      if (dist > 0.5) { lite.x += (dx / dist) * Math.min(dist, sp * dt); lite.y += (dy / dist) * Math.min(dist, sp * dt); }
      else if (lite.wait <= 0) {
        lite.tx = 8 + A() * (bw - 16); lite.ty = 10 + A() * (bh - 18); lite.wait = 1.5 + A() * 3;
      }
      const want = below ? 1 : 0;
      lite.glow += (want - lite.glow) * Math.min(1, dt * 6);
    }

    // dust
    for (const p of dust) {
      p.age += dt;
      p.x += p.vx * dt; p.y += p.vy * dt;
      const i = (p.y | 0) * W + (p.x | 0);
      if (p.age > p.life || p.x < 0 || p.y < 0 || p.x >= W || p.y >= H || plan.reg[i] < 0) spawnDust(p);
    }

    // breaker
    if (brk) {
      brk.t += dt;
      if (brk.t >= BREAKER_TIME && brk.resolve) { const r = brk.resolve; brk.resolve = null; r(); }
    }
  }

  /* -------------------------------------------------------------------- */
  /* world (map-space) rendering                                          */
  /* -------------------------------------------------------------------- */

  function lampState(Lm) {
    if (Lm.dead) return -1;
    if (brk && brk.t >= Lm.killAt) return -1;
    if (introT < Infinity) {
      const onAt = 0.35 + Lm.order * 0.045;
      if (introT < onAt) return -1;
      if (!reducedMotion && introT < onAt + 0.22) return ((introT - onAt) * 22) % 2 < 1 ? 1 : -1;
    }
    if (Lm.flickOff) return 0;
    if (reducedMotion) return 1;
    if (source === 'below' && level > 0.1) return 0;   // knocks from below make lamps sag
    return level > 0.15 ? 2 : 1;
  }

  function drawListener() {
    if (!lite) return;
    const [bx, by, bw, bh] = L.box;
    const t = L.tmp;
    const lx = Math.round(lite.x), ly = Math.round(lite.y);
    const pass = (mask, img) => {
      t.g.globalCompositeOperation = 'source-over';
      t.g.clearRect(0, 0, bw, bh);
      t.g.drawImage(mask, lx - (mask.width >> 1), ly - (mask.height >> 1));
      t.g.globalCompositeOperation = 'source-in';
      t.g.drawImage(img, 0, 0);
      t.g.globalCompositeOperation = 'source-over';
      wg.drawImage(t.c, bx, by);
    };
    pass(lightMaskOuter, L.dim);
    pass(lightMaskInner, L.hot);
    // the light itself: a small red bar, brighter when the floor answers
    const bright = lite.glow > 0.5;
    wg.fillStyle = C.red1; wg.fillRect(bx + lx - 4, by + ly - 2, 9, 4);
    wg.fillStyle = bright ? C.red4 : C.red3; wg.fillRect(bx + lx - 3, by + ly - 1, 7, 2);
    if (bright) { wg.fillStyle = C.bone; wg.fillRect(bx + lx - 1, by + ly - 1, 3, 1); }
  }

  function drawWidgets() {
    const hot = level > 0.15;
    for (const w of widgets) {
      if (w.inListener) continue;
      const ph = time * 1.3 + w.phase;
      if (w.type === 'console') {
        for (const [mx, my, mw, mh] of w.hs.meters) {
          const v = clamp(level * 0.85 + Math.sin(ph * 3.1 + mx) * 0.06 + 0.08, 0, 1);
          const nx = Math.round(w.x + mx + v * (mw - 1));
          wg.fillStyle = C.paper; wg.fillRect(w.x + mx, w.y + my + 1, mw, mh - 1);
          wg.fillStyle = C.ink;
          // needle: pivots at the bottom centre of the meter
          const px0 = w.x + mx + (mw >> 1), py0 = w.y + my + mh - 1;
          const steps = mh;
          for (let s = 0; s < steps; s++) {
            const f = s / (steps - 1);
            wg.fillRect(Math.round(lerp(px0, nx, f)), py0 - s, 1, 1);
          }
          wg.fillStyle = v > 0.75 ? C.red2 : C.umber2;
          wg.fillRect(w.x + mx + mw - 2, w.y + my, 2, 1);
        }
        const [lx, ly] = w.hs.led;
        wg.fillStyle = hot ? C.amber4 : C.amber1; wg.fillRect(w.x + lx, w.y + ly, 1, 1);
      } else if (w.type === 'monitor') {
        const [sx, sy, sw, sh] = w.hs.screen;
        wg.fillStyle = C.ink; wg.fillRect(w.x + sx, w.y + sy, sw, sh);
        wg.fillStyle = C.amber0;
        for (let x = 0; x < sw; x += 4) wg.fillRect(w.x + sx + x, w.y + sy + (sh >> 1), 1, 1);
        wg.fillStyle = hot ? C.amber4 : C.amber2;
        const amp = 0.6 + level * (sh / 2 - 0.6);
        for (let x = 0; x < sw; x++) {
          const yv = Math.sin((x + time * 14) * 0.9) * amp * (0.6 + 0.4 * Math.sin(x * 0.37 + time * 3));
          wg.fillRect(w.x + sx + x, w.y + sy + Math.round(sh / 2 - 0.5 + yv), 1, 1);
        }
      } else if (w.type === 'dish') {
        const [lx, ly] = w.hs.led;
        wg.fillStyle = hot ? C.amber4 : (Math.sin(time * 2) > 0.6 ? C.amber2 : C.amber0);
        wg.fillRect(w.x + lx, w.y + ly, 2, 2);
      } else if (w.type === 'reelDeck') {
        const turn = !reducedMotion && level > 0.1 && ((time * 8) | 0) % 2 === 1;
        if (turn) for (const [rx, ry] of w.hs.reels) wg.drawImage(S.reelB, w.x + rx, w.y + ry);
        const [lx, ly] = w.hs.led;
        wg.fillStyle = on ? C.amber4 : C.amber1; wg.fillRect(w.x + lx, w.y + ly, 1, 1);
      } else if (w.type === 'rack') {
        w.hs.leds.forEach(([lx, ly], i) => {
          const blink = reducedMotion ? i % 2 : Math.sin(ph * (2 + i) + i * 1.7) > 0.3;
          wg.fillStyle = blink ? (i % 2 ? C.green : C.amber3) : (i % 2 ? C.green0 : C.amber0);
          wg.fillRect(w.x + lx, w.y + ly, 1, 1);
        });
      }
    }
  }

  function drawMarker() {
    if (brk && brk.t > brk.markerAt) {
      // power cut: a dim ember of the marker remains
      wg.fillStyle = C.amber0;
      for (let r = 0; r < 4; r++) wg.fillRect(marker.x - r, marker.y - 2 + r, r * 2 + 1, 1);
      return;
    }
    const mx = marker.x - 4, my = marker.y - 3;
    if (!reducedMotion) {
      // gentle pulse: a dithered amber halo that breathes
      const k = (Math.sin(time * 2.6) + 1) / 2;
      const rr = 6 + Math.round(k * 3);
      wg.fillStyle = C.amber1;
      for (let y = -rr; y <= rr; y++) for (let x = -rr; x <= rr; x++) {
        const d = Math.sqrt(x * x + y * y);
        if (d > rr - 1 && d <= rr && bayer(x + marker.x, y + marker.y) < 0.55 - k * 0.3) wg.fillRect(marker.x + x, marker.y + y, 1, 1);
      }
    }
    wg.drawImage(S.marker, mx, my);
    if (!reducedMotion && Math.sin(time * 2.6) > 0.55) { wg.fillStyle = C.amber5; wg.fillRect(marker.x, marker.y - 1, 1, 1); }
  }

  function drawBreaker() {
    const T = brk.t;
    // 1. the red stain: copy cells into the persistent layer as they are reached
    const lay = brk.layer.g;
    while (brk.ci < brk.cells.length && brk.cells[brk.ci].t <= T) {
      const c = brk.cells[brk.ci++];
      lay.drawImage(brk.bright, c.x, c.y, BREAK_CELL, BREAK_CELL, c.x, c.y, BREAK_CELL, BREAK_CELL);
      brk.pending.push(c);
    }
    while (brk.pending.length && brk.pending[0].t + 0.28 <= T) {
      const c = brk.pending.shift();
      lay.drawImage(brk.dark, c.x, c.y, BREAK_CELL, BREAK_CELL, c.x, c.y, BREAK_CELL, BREAK_CELL);
    }
    wg.drawImage(brk.layer.c, 0, 0);
    // 2. traces: grow along every edge from whichever end is reached first
    const sp = brk.wiring.speed;
    for (const pass of [0, 1]) {
      for (const e of brk.wiring.edges) {
        for (const [from, to] of [[e.a, e.b], [e.b, e.a]]) {
          if (T <= from.t) continue;
          const len = Math.min(e.len, (T - from.t) * sp);
          const dx = Math.sign(to.x - from.x), dy = Math.sign(to.y - from.y);
          const x0 = Math.min(from.x, from.x + dx * len), y0 = Math.min(from.y, from.y + dy * len);
          const w = dx ? len + 1 : 1, h = dy ? len + 1 : 1;
          if (pass === 0) { wg.fillStyle = C.red0; wg.fillRect(x0 - 1, y0 - 1, w + 2, h + 2); }
          else {
            wg.fillStyle = C.red2; wg.fillRect(x0, y0, w, h);
            if (len < e.len) { wg.fillStyle = C.red4; wg.fillRect(from.x + dx * len - 1, from.y + dy * len - 1, 3, 3); }
          }
        }
      }
    }
    for (const n of brk.wiring.nodes) {
      if (n.deg === 2 || T < n.t) continue;
      const fresh = T - n.t < 0.2;
      wg.fillStyle = C.red0; wg.fillRect(n.x - 2, n.y - 2, 5, 5);
      wg.fillStyle = fresh ? C.red4 : C.red3;
      wg.fillRect(n.x - 2, n.y - 2, 5, 1); wg.fillRect(n.x - 2, n.y + 2, 5, 1);
      wg.fillRect(n.x - 2, n.y - 1, 1, 3); wg.fillRect(n.x + 2, n.y - 1, 1, 3);
    }
    // breaker spark
    if (T < 0.25 && !reducedMotion) {
      const b = plan.breakerPos;
      wg.fillStyle = C.red4; wg.fillRect(b.x + 2, b.y + 3, 4, 3);
      wg.fillStyle = C.bone; wg.fillRect(b.x + 3, b.y + 4, 2, 1);
    }
  }

  function renderWorld() {
    wg.drawImage(plan.staticC, 0, 0);
    if (!brk || brk.t < 0.4) drawListener();

    // lamp pools + fixtures
    for (const Lm of lamps) {
      const st = lampState(Lm);
      if (st >= 0) {
        const pool = Lm.pools[st];
        wg.drawImage(pool.c, pool.x, pool.y);
      }
    }
    drawWidgets();

    // secret trapdoor glows red once unlocked
    if (exits.secret) {
      const h = plan.hatchPos;
      wg.drawImage(S.hatchRed, h.x, h.y);
      if (!reducedMotion && Math.sin(time * 3) > 0) { wg.fillStyle = C.red3; wg.fillRect(h.x + 6, h.y + 5, 2, 2); }
    }

    if (brk) drawBreaker();

    for (const Lm of lamps) {
      const st = lampState(Lm);
      const set = Lm.o === 'h' ? S.lampH : S.lampV;
      const spr = st < 0 ? set.off : st === 2 ? set.hot : set.on;
      if (brk && brk.t >= Lm.killAt) {
        // tube burnt out under the red stain: a dark red sliver
        wg.fillStyle = C.red1;
        wg.fillRect(Lm.x - (spr.width >> 1) + 1, Lm.y - (spr.height >> 1) + 1, spr.width - 2, spr.height - 2);
        continue;
      }
      wg.drawImage(spr, Lm.x - (spr.width >> 1), Lm.y - (spr.height >> 1));
    }

    drawMarker();

    if (!brk) {
      for (const p of dust) {
        const a = p.age / p.life;
        if (a < 0.1 || a > 0.9 || ((p.age * 3) | 0) % 4 === 3) continue;
        wg.fillStyle = p.col; wg.fillRect(p.x | 0, p.y | 0, 1, 1);
      }
    }

    // intro: the plan fades up through an ordered dither
    if (introT < Infinity) {
      const k = 1 - smooth(clamp((introT - 0.05) / 0.8, 0, 1));
      const idx = Math.round(k * 16);
      if (idx > 0) { wg.fillStyle = voidPat[idx]; wg.fillRect(0, 0, W, H); }
    }
  }

  /* -------------------------------------------------------------------- */
  /* junction overlay (screen space)                                      */
  /* -------------------------------------------------------------------- */

  const toScreen = (x, y, c = cam) => {
    const z = W / c.w;
    return [(x - c.left) * z, (y - c.top) * z];
  };

  function signScale() {
    const labels = [exits.home, exits.alt].filter(Boolean).map((e) => e.label || '');
    const widest = Math.max(0, ...labels.map((s) => measureText(s, { scale: 2, tight: true })));
    return widest + 16 <= 150 ? 2 : 1;
  }

  /** Junction door layout in screen px (final camera). */
  function junctionLayout() {
    const out = [];
    const sc = signScale();
    const [mx, my] = toScreen(marker.x, marker.y, camJ);
    for (const id of ['home', 'alt']) {
      const ex = exits[id];
      if (!ex) continue;
      const d = jDoors[id];
      const [dx, dy] = toScreen(d.gx + 6, d.gy, camJ);
      const label = ex.label || '';
      const tw = measureText(label, { scale: sc, tight: true });
      const pw = tw + 8 * sc, ph = PLATE_H * sc;
      const px = Math.round(clamp(dx - pw / 2, 4, W - pw - 4));
      const py = Math.round(dy - 44 - ph);
      out.push({ id, label, door: [dx, dy], plate: [px, py, pw, ph], scale: sc, marker: [mx, my] });
    }
    if (exits.secret) {
      const h = plan.hatchPos;
      const [hx, hy] = toScreen(h.x, h.y, camJ);
      const hw = S.hatch.width * ZOOM_J, hh = S.hatch.height * ZOOM_J;
      const label = exits.secret.label || '';
      const tw = measureText(label, { scale: 1, tight: true });
      const pw = tw + 8, ph = PLATE_H;
      out.push({ id: 'secret', label, door: [hx + hw / 2, hy], hatch: [hx, hy, hw, hh], plate: [Math.round(hx + hw + 8), Math.round(hy + hh / 2 - ph / 2), pw, ph], scale: 1, marker: [mx, my] });
    }
    return out;
  }

  function dashedCurve(g, pts, grow, color, dashOffset) {
    // pts = cubic bezier control points in screen px; draws 2×2 dashes
    const [p0, p1, p2, p3] = pts;
    const samples = [];
    let len = 0, prev = null;
    for (let i = 0; i <= 90; i++) {
      const t = i / 90, u = 1 - t;
      const x = u * u * u * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t * t * t * p3[0];
      const y = u * u * u * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t * t * t * p3[1];
      if (prev) len += Math.hypot(x - prev[0], y - prev[1]);
      samples.push([x, y, len]);
      prev = [x, y];
    }
    const maxL = len * grow;
    let last = samples[0];
    for (const pass of [0, 1]) {
      g.fillStyle = pass ? color : C.ink;
      for (const [x, y, l] of samples) {
        if (l > maxL) break;
        if (((l - dashOffset) % 12 + 12) % 12 > 7) continue;
        if (pass) g.fillRect(Math.round(x) - 1, Math.round(y) - 1, 3, 3);
        else g.fillRect(Math.round(x) - 2, Math.round(y) - 2, 5, 5);
        last = [x, y, l];
      }
    }
    return { len, end: samples[samples.length - 1], before: samples[samples.length - 4], tip: last };
  }

  function arrowHead(g, x, y, dir, color) {
    // chunky chevron with its tip at (x, y); dir = -1 points up, 1 points down
    x = Math.round(x); y = Math.round(y);
    const row = (i) => y - dir * i * 2 - (dir > 0 ? 1 : 0);
    g.fillStyle = C.ink;
    for (let i = 0; i < 5; i++) g.fillRect(x - i - 2, row(i) - 1, i * 2 + 4, 4);
    g.fillStyle = color;
    for (let i = 0; i < 5; i++) g.fillRect(x - i - 1, row(i), i * 2 + 2, 2);
  }

  function plate(g, x, y, w, h, color, label, scale) {
    g.fillStyle = C.ink; g.fillRect(x - 1, y - 1, w + 2, h + 2);
    g.fillStyle = color; g.fillRect(x, y, w, h);
    g.fillStyle = C.ink2; g.fillRect(x + scale, y + scale, w - scale * 2, h - scale * 2);
    // centre the ink (capital top … descender bottom) inside the plate
    drawText(g, label, x + w / 2, y + 3 * scale - CAP_TOP * scale, { color, scale, align: 'center' });
  }

  function drawJunction(g) {
    if (jReveal <= 0) return;
    const grow = reducedMotion ? 1 : ease.outCubic(jReveal);
    const off = dashT * 14;
    for (const it of junctionLayout()) {
      const sel = selected === it.id;
      const isSecret = it.id === 'secret';
      const color = isSecret ? (sel ? C.red4 : C.red3) : sel ? C.amber3 : C.bone;
      const [mx, my] = it.marker;
      const [dx, dy] = it.door;
      if (isSecret) {
        const [hx, hy, hw, hh] = it.hatch;
        const start = [mx, my + 12], end = [hx + hw / 2, hy - 12];
        dashedCurve(g, [start, [start[0], start[1] + 6], [end[0], end[1] - 6], end], grow, color, off);
        if (grow >= 1) arrowHead(g, end[0], end[1] + 9, 1, color);
        g.fillStyle = sel ? C.red4 : C.red2;
        g.fillRect(hx - 3, hy - 3, hw + 6, 2); g.fillRect(hx - 3, hy + hh + 1, hw + 6, 2);
        g.fillRect(hx - 3, hy - 1, 2, hh + 2); g.fillRect(hx + hw + 1, hy - 1, 2, hh + 2);
      } else {
        const start = [mx + Math.sign(dx - mx) * 3, my - 14];
        const end = [dx, dy - 22];
        dashedCurve(g, [start, [start[0], start[1] - 16], [dx, dy + 30], end], grow, color, off);
        if (grow >= 1) arrowHead(g, end[0], end[1] - 10, -1, color);
      }
      if (grow >= 0.6) {
        const [px, py, pw, ph] = it.plate;
        plate(g, px, py, pw, ph, color, it.label, it.scale);
      }
    }
  }

  /* -------------------------------------------------------------------- */
  /* render                                                               */
  /* -------------------------------------------------------------------- */

  function render(g) {
    renderWorld();
    g.imageSmoothingEnabled = false;
    g.fillStyle = C.void;
    g.fillRect(0, 0, W, H);
    const z = W / cam.w;
    if (z === 1 && cam.left === 0 && cam.top === 0) {
      g.drawImage(world.c, 0, 0);
    } else {
      const left = Math.round(cam.left * z) / z, top = Math.round(cam.top * z) / z;
      g.drawImage(world.c, left, top, cam.w, (cam.w * H) / W, 0, 0, W, H);
    }
    if (view === 'junction' && !tween) drawJunction(g);
  }

  /* -------------------------------------------------------------------- */
  /* actions                                                              */
  /* -------------------------------------------------------------------- */

  function startTween(to) {
    if (tween && tween.resolve) tween.resolve();
    tween = null;
    if (reducedMotion) { Object.assign(cam, to); return Promise.resolve(); }
    return new Promise((resolve) => { tween = { from: { ...cam }, to: { ...to }, t: 0, resolve }; });
  }

  function intro() {
    if (introResolve) { introResolve(); introResolve = null; }
    if (reducedMotion) { introT = Infinity; return Promise.resolve(); }
    introT = 0;
    return new Promise((resolve) => { introResolve = resolve; });
  }

  function zoomToJunction() {
    view = 'junction';
    jReveal = reducedMotion ? 1 : 0;
    return startTween(camJ);
  }

  function zoomToMap() {
    view = 'map';
    jReveal = 0;
    return startTween(camMap);
  }

  /** Wiring graph + red recolourings of the plan (cached; ~30 ms, prepared when idle). */
  let brkAssets = null;
  function breakerAssets() {
    if (brkAssets) return brkAssets;
    const wiring = buildWiring(plan);
    const src = plan.staticC.getContext('2d').getImageData(0, 0, W, H);
    const dark = new ImageData(W, H), bright = new ImageData(W, H);
    for (let i = 0, y = 0; y < H; y++) for (let x = 0; x < W; x++, i += 4) {
      const rgb = [src.data[i], src.data[i + 1], src.data[i + 2]];
      const a = redOf(rgb, x, y, false), b = redOf(rgb, x, y, true);
      dark.data[i] = a[0]; dark.data[i + 1] = a[1]; dark.data[i + 2] = a[2]; dark.data[i + 3] = 255;
      bright.data[i] = b[0]; bright.data[i + 1] = b[1]; bright.data[i + 2] = b[2]; bright.data[i + 3] = 255;
    }
    const dk = makeCanvas(W, H); dk.g.putImageData(dark, 0, 0);
    const br = makeCanvas(W, H); br.g.putImageData(bright, 0, 0);
    brkAssets = { wiring, dark: dk.c, bright: br.c };
    return brkAssets;
  }
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => breakerAssets(), { timeout: 5000 });
  else setTimeout(() => breakerAssets(), 2500);

  function tripBreaker() {
    if (brk) return brk.promise || Promise.resolve();
    const { wiring, dark, bright } = breakerAssets();
    brk = {
      t: 0, wiring, cells: wiring.cells, ci: 0, pending: [],
      dark, bright, layer: makeCanvas(W, H),
      markerAt: wiring.cellAt(marker.x, marker.y) + 0.1,
      resolve: null, promise: null,
    };
    for (const Lm of lamps) Lm.killAt = wiring.cellAt(Lm.x, Lm.y) + 0.05;
    if (reducedMotion) {
      brk.t = BREAKER_TIME + 1;
      return Promise.resolve();
    }
    brk.promise = new Promise((resolve) => { brk.resolve = resolve; });
    return brk.promise;
  }

  function setExits(e = {}) {
    exits = { home: e.home || { label: '/' }, alt: e.alt || null, secret: e.secret || null };
    if (!exits[selected]) selected = 'home';
  }

  function setSelected(id) { selected = id; }

  function doorRects() {
    const out = [];
    for (const it of junctionLayout()) {
      const [px, py, pw, ph] = it.plate;
      if (it.id === 'secret') {
        const [hx, hy, hw, hh] = it.hatch;
        const x0 = Math.min(hx - 6, px), y0 = Math.min(hy - 6, py);
        const x1 = Math.max(hx + hw + 6, px + pw), y1 = Math.max(hy + hh + 6, py + ph);
        out.push({ id: it.id, label: it.label, x: x0, y: y0, w: x1 - x0, h: y1 - y0 });
      } else {
        const [dx, dy] = it.door;
        const x0 = Math.min(px, dx - 30), x1 = Math.max(px + pw, dx + 30);
        out.push({ id: it.id, label: it.label, x: x0, y: py - 4, w: x1 - x0, h: dy + 14 - (py - 4) });
      }
    }
    return out;
  }

  function hitTest(x, y) {
    if (view !== 'junction') return null;
    // secret first: its rect is small and sits inside the corridor
    const rects = doorRects().sort((a, b) => (a.id === 'secret' ? -1 : b.id === 'secret' ? 1 : 0));
    for (const r of rects) if (x >= r.x && y >= r.y && x < r.x + r.w && y < r.y + r.h) return r.id;
    return null;
  }

  return {
    width: W,
    height: H,
    update,
    render,
    intro,
    zoomToJunction,
    zoomToMap,
    setExits,
    setSelected,
    tripBreaker,
    hitTest,
    doorRects,
    get view() { return tween ? 'zooming' : view; },
  };
}
