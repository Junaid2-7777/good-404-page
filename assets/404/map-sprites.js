// 404 — station map furniture sprites.
// Every prop is authored pixel-by-pixel: either as literal rows or with a tiny
// character-grid painter (explicit coordinates, no anti-aliasing), then turned
// into a canvas with sprite(rows, map). Built once, cached by the map.

import { C } from './palette.js';
import { sprite } from './pixel.js';

/** Character → palette colour. '.' is transparent. */
export const PAL = {
  k: C.ink, K: C.soot, v: C.void,
  0: C.umber0, 1: C.umber1, 2: C.umber2, 3: C.umber3, 4: C.umber4,
  t: C.tan, s: C.sand, p: C.paper, b: C.bone,
  o: C.olive1, O: C.olive2, q: C.olive3, Q: C.olive4, w: C.olive5,
  a: C.amber1, A: C.amber2, y: C.amber3, Y: C.amber4, Z: C.amber5,
  g: C.teal3, G: C.teal1, // phosphor screens
  r: C.red1, R: C.red2, e: C.red3, E: C.red4,
};

/** Minimal character-grid painter (explicit pixel placement). */
function grid(w, h) {
  const cells = Array.from({ length: h }, () => Array(w).fill('.'));
  const api = {
    w, h,
    p(x, y, ch) { if (y >= 0 && y < h && x >= 0 && x < w) cells[y][x] = ch; return api; },
    f(x, y, ww, hh, ch) {
      for (let j = y; j < y + hh; j++) for (let i = x; i < x + ww; i++) api.p(i, j, ch);
      return api;
    },
    box(x, y, ww, hh, edge, fill) {
      api.f(x, y, ww, hh, edge);
      if (fill) api.f(x + 1, y + 1, ww - 2, hh - 2, fill);
      return api;
    },
    stamp(x, y, rows) {
      rows.forEach((r, j) => [...r].forEach((ch, i) => { if (ch !== '.') api.p(x + i, y + j, ch); }));
      return api;
    },
    ellipse(cx, cy, rx, ry, ch) {
      for (let y = -ry; y <= ry; y++) {
        const ww = Math.round(rx * Math.sqrt(Math.max(0, 1 - (y * y) / (ry * ry + 0.0001))));
        api.f(cx - ww, cy + y, ww * 2 + 1, 1, ch);
      }
      return api;
    },
    line(x0, y0, x1, y1, ch) {
      const dx = Math.abs(x1 - x0), sx = x0 < x1 ? 1 : -1;
      const dy = -Math.abs(y1 - y0), sy = y0 < y1 ? 1 : -1;
      let err = dx + dy;
      for (;;) {
        api.p(x0, y0, ch);
        if (x0 === x1 && y0 === y1) break;
        const e2 = 2 * err;
        if (e2 >= dy) { err += dy; x0 += sx; }
        if (e2 <= dx) { err += dx; y0 += sy; }
      }
      return api;
    },
    rows() { return cells.map((r) => r.join('')); },
    done() { return sprite(api.rows(), PAL); },
  };
  return api;
}

/* ------------------------------------------------------------------ */
/* literal sprites                                                     */
/* ------------------------------------------------------------------ */

// 11×11 tape reel: sand rim, three dark spoke holes, hub.
const REEL = [
  '...kkkkk...',
  '.kkpsssskk.',
  '.kpkkskksk.',
  'kskkkskkksk',
  'ksskssskssk',
  'kssskpksssk',
  'ksssskssssk',
  'ktsskkksstk',
  '.ktskkkstk.',
  '.kktttttkk.',
  '...kkkkk...',
];
// second frame: reel turned 60 degrees — swapped while transmitting.
const REEL_B = [
  '...kkkkk...',
  '.kkpsssskk.',
  '.kpskkkssk.',
  'ksssskssssk',
  'ksssssssssk',
  'kssskpksssk',
  'kskkssskksk',
  'ktkkkskkktk',
  '.ktssssstk.',
  '.kktttttkk.',
  '...kkkkk...',
];

// 7×10 office chair, front view.
const CHAIR = [
  '.kkkkk.',
  'k23332k',
  'k34443k',
  'k34443k',
  'k23332k',
  '.kkkkk.',
  'kk222kk',
  'k22222k',
  '.k.k.k.',
  'k..k..k',
];

// 9×6 visitor marker (amber triangle, pointing up).
const MARKER = [
  '....k....',
  '...kYk...',
  '..kYyyk..',
  '.kYyyyyk.',
  'kYyyyyyAk',
  'kkkkkkkkk',
];

/* ------------------------------------------------------------------ */
/* painted sprites                                                     */
/* ------------------------------------------------------------------ */

function reelDeck() {
  const s = grid(26, 21);
  s.stamp(1, 0, REEL).stamp(14, 0, REEL);
  s.f(5, 5, 1, 1, 'k').f(18, 5, 1, 1, 'k');
  // transport panel
  s.f(0, 10, 26, 1, 'k');
  s.f(0, 11, 26, 1, 'k').f(1, 11, 24, 1, 'p');
  s.f(0, 12, 26, 1, 'k').f(1, 12, 24, 1, 's');
  [2, 5, 18, 21].forEach((x) => s.f(x, 12, 2, 1, 'k'));
  s.f(8, 12, 9, 1, '1');           // tape head slot
  s.p(24, 12, 'y');                // record lamp
  s.f(0, 13, 26, 1, 'k').f(1, 13, 24, 1, 't');
  s.f(0, 14, 26, 1, 'k').f(1, 14, 24, 1, '2');
  // cabinet with two doors
  s.box(0, 15, 26, 5, 'k', '3');
  s.f(1, 15, 24, 1, '4');
  s.f(12, 15, 2, 5, 'k');
  s.f(9, 17, 2, 1, 's').f(15, 17, 2, 1, 's');
  s.f(1, 20, 2, 1, 'k').f(23, 20, 2, 1, 'k');
  return s.done();
}

function console_() {
  const s = grid(32, 18);
  // meter bridge
  s.box(3, 0, 26, 7, 'k', '2');
  s.f(4, 1, 24, 1, '3');
  s.box(5, 1, 9, 5, 'k', 'p').box(15, 1, 9, 5, 'k', 'p');
  for (let i = 0; i < 7; i += 2) { s.p(6 + i, 2, 't'); s.p(16 + i, 2, 't'); }
  s.p(25, 2, 'y').p(25, 4, 'G').p(26, 3, 'a');
  // desk
  s.box(0, 6, 32, 12, 'k', '3');
  s.f(1, 7, 30, 1, 's');
  s.f(1, 8, 30, 1, 't');
  for (let i = 0; i < 8; i++) {
    const x = 3 + i * 3;
    s.f(x, 9, 1, 5, 'k');
    s.p(x, 10 + ((i * 5) % 3), 'p');
  }
  s.box(26, 9, 4, 4, 'k', 's').p(27, 10, 'p');
  s.f(1, 15, 30, 1, '2');
  s.f(2, 16, 28, 1, '1');
  return s.done();
}

function cabinet(h = 16) {
  const s = grid(9, h);
  s.box(0, 0, 9, h, 'k', 't');
  s.f(1, 1, 7, 1, 's');
  const n = Math.floor((h - 2) / 5);
  for (let i = 0; i < n; i++) {
    const y = 2 + i * 5;
    s.box(1, y, 7, 5, '2', '4');
    s.f(3, y + 1, 3, 1, 'k');
    s.p(4, y + 2, 'p');
  }
  return s.done();
}

function instrumentCabinet() {
  // tall equipment cabinet with glowing instrument windows (like the reference)
  const s = grid(13, 21);
  s.box(0, 0, 13, 21, 'k', '2');
  s.f(1, 1, 11, 1, 't');
  for (let r = 0; r < 3; r++) {
    const y = 3 + r * 5;
    s.box(1, y, 11, 4, 'k', '1');
    for (let c = 0; c < 4; c++) s.p(2 + c * 3, y + 1, (r + c) % 3 ? 'y' : 'A').p(3 + c * 3, y + 2, 'a');
  }
  s.f(1, 18, 11, 1, '3');
  s.f(1, 19, 11, 1, '1');
  return s.done();
}

function shelf() {
  const s = grid(14, 18);
  s.box(0, 0, 14, 18, 'k', '1');
  const books = 'st4Aq3pts4';
  [5, 10, 15].forEach((y, k) => {
    s.f(1, y, 12, 1, 't');
    let x = 1 + k;
    for (let i = 0; i < 7 && x < 12; i++) {
      const hh = 2 + ((i + k) % 3);
      s.f(x, y - hh, 1, hh, books[(i * 3 + k) % books.length]);
      x += 1 + ((i + k) % 2);
    }
  });
  s.f(9, 12, 3, 3, '4').f(9, 12, 3, 1, 't');
  return s.done();
}

function desk() {
  const s = grid(22, 15);
  // CRT terminal
  s.box(3, 0, 9, 8, 'k', 't');
  s.box(4, 1, 7, 5, 'k', 'O');
  s.p(5, 2, 'Q').p(5, 3, 'q');
  s.f(4, 6, 7, 1, '4');
  // paper + mug
  s.f(13, 6, 5, 1, 'p').f(14, 5, 3, 1, 'b');
  s.f(19, 5, 2, 2, 's');
  // desk
  s.box(0, 7, 22, 3, 'k', 't');
  s.f(1, 8, 20, 1, 's');
  s.box(1, 9, 4, 6, 'k', '3');
  s.box(15, 9, 6, 6, 'k', '3');
  s.f(17, 11, 2, 1, 's');
  return s.done();
}

function box(w = 9, h = 8) {
  const s = grid(w, h);
  s.box(0, 0, w, h, 'k', '4');
  s.f(1, 1, w - 2, 1, 't');
  s.f(Math.floor(w / 2), 1, 1, h - 2, 's');
  s.f(1, h - 2, w - 2, 1, '3');
  return s.done();
}

function crate(n = 10) {
  const s = grid(n, n);
  s.box(0, 0, n, n, 'k', '3');
  s.box(1, 1, n - 2, n - 2, 't', '2');
  s.line(2, 2, n - 3, n - 3, 't').line(n - 3, 2, 2, n - 3, 't');
  return s.done();
}

function stairs(w, h) {
  const s = grid(w, h);
  s.f(0, 0, w, h, 'k');
  for (let y = 1; y + 3 <= h; y += 4) {
    s.f(1, y, w - 2, 1, 's');
    s.f(1, y + 1, w - 2, 1, 't');
    s.f(1, y + 2, w - 2, 1, '3');
  }
  return s.done();
}

function dish() {
  const s = grid(24, 22);
  // mount + base
  s.box(9, 11, 5, 7, 'k', '3').f(10, 12, 1, 5, '4');
  s.box(4, 17, 16, 5, 'k', '2').f(5, 18, 14, 1, 't');
  s.line(11, 12, 7, 17, 'k').line(12, 12, 16, 17, 'k');
  // dish bowl (tilted ellipse) with rim and inner shade
  s.ellipse(10, 7, 9, 6, 'k');
  s.ellipse(10, 7, 8, 5, 's');
  s.ellipse(11, 8, 6, 3, 't');
  s.ellipse(12, 9, 3, 1, '4');
  s.p(4, 4, 'p').p(5, 3, 'p').p(6, 3, 'p');
  // feed arm + horn
  s.line(11, 8, 19, 2, 'k').line(12, 8, 20, 2, '3');
  s.box(19, 0, 4, 4, 'k', 't');
  s.p(20, 1, 'y'); // feed lamp (animated by the map)
  return s.done();
}

function brokenWindow() {
  const s = grid(26, 16);
  s.box(0, 0, 26, 16, 'k', 't');
  s.f(1, 1, 24, 1, 's');
  s.box(2, 2, 22, 12, 'k', 'k');
  for (let c = 0; c < 3; c++) {
    for (let r = 0; r < 2; r++) {
      const x = 3 + c * 7, y = 3 + r * 5;
      s.f(x, y, 6, 4, 'O');
      s.p(x + 4, y, 'q').p(x + 3, y + 1, 'q').p(x + 2, y + 2, 'Q');
    }
  }
  // the smashed panes: jagged black holes with shards
  s.f(3, 3, 6, 4, 'k').p(3, 3, 'O').p(4, 3, 'O').p(3, 4, 'q').p(8, 6, 'O').p(7, 6, 'q');
  s.f(10, 8, 4, 4, 'k').p(10, 8, 'O').p(13, 11, 'O').p(12, 11, 'q').p(11, 8, 'Q');
  s.p(5, 5, 'Q').p(6, 4, 'q');
  s.f(2, 14, 22, 1, '3');
  return s.done();
}

function towerPoster() {
  const s = grid(14, 18);
  s.box(0, 0, 14, 18, 'k', '3');
  s.f(1, 1, 12, 16, 'p');
  s.f(1, 13, 12, 4, 's');
  // lattice tower
  s.line(7, 4, 4, 15, 'k').line(7, 4, 10, 15, 'k');
  s.line(5, 11, 9, 11, 'k').line(6, 8, 8, 8, 'k');
  s.line(5, 11, 8, 8, '2').line(9, 11, 6, 8, '2');
  s.p(7, 3, 'k').p(7, 2, 'A');
  // radiating arcs
  s.p(4, 2, '2').p(3, 3, '2').p(3, 4, '2').p(10, 2, '2').p(11, 3, '2').p(11, 4, '2');
  s.p(2, 1, '3').p(1, 2, '3').p(12, 1, '3').p(13, 2, '3');
  return s.done();
}

function waveMonitor() {
  const s = grid(26, 18);
  s.box(2, 0, 22, 12, 'k', '4');
  s.f(3, 1, 20, 1, 't');
  s.box(4, 2, 18, 9, 'k', 'k'); // screen (waveform drawn live)
  s.box(0, 11, 26, 7, 'k', '3');
  s.f(1, 12, 24, 1, 's');
  for (let i = 0; i < 5; i++) s.f(3 + i * 4, 14, 2, 2, i === 2 ? 'y' : 'k');
  s.f(1, 16, 24, 1, '2');
  return s.done();
}

function rack() {
  const s = grid(10, 20);
  s.box(0, 0, 10, 20, 'k', '1');
  for (let i = 0; i < 4; i++) {
    const y = 2 + i * 4;
    s.box(1, y, 8, 3, 'k', '3');
    s.p(2, y + 1, i % 2 ? 'G' : 'y').p(4, y + 1, 'k').p(5, y + 1, 'k').p(6, y + 1, 'k');
  }
  s.f(1, 18, 8, 1, '2');
  return s.done();
}

function breakerPanel() {
  const s = grid(8, 11);
  s.box(0, 0, 8, 11, 'k', '4');
  s.f(1, 1, 6, 1, 't');
  s.box(2, 3, 4, 6, 'k', '1');
  s.f(3, 4, 2, 2, 's'); // lever (up = live)
  s.p(6, 9, 'R');
  return s.done();
}

function deskLamp() {
  return sprite([
    '.kkk..',
    'ktttk.',
    'kYYYk.',
    '.k.k..',
    '..k...',
    '..k...',
    '.kkk..',
  ], PAL);
}

function hatch(red) {
  // floor hatch / trapdoor, 14×12. red=true for the unlocked secret.
  const s = grid(14, 12);
  const edge = red ? 'k' : 'o', fill = red ? 'r' : 'O', hi = red ? 'R' : 'q';
  s.box(0, 0, 14, 12, 'k', edge);
  s.box(1, 1, 12, 10, red ? 'R' : edge, fill);
  for (let y = 3; y < 10; y += 3) s.f(2, y, 10, 1, red ? '0' : edge);
  s.f(2, 2, 10, 1, hi);
  s.f(5, 5, 4, 2, red ? 'E' : '3'); // ring pull
  s.f(6, 5, 2, 2, 'k');
  return s.done();
}

function lampFixture(vertical, state) {
  // state: 'off' | 'on' | 'hot'
  const rowsH = {
    off: ['kkkkkkkkkk', 'k23333332k', 'kkkkkkkkkk'],
    on: ['kkkkkkkkkk', 'kAyyyyyyAk', 'kkkkkkkkkk'],
    hot: ['kkkkkkkkkk', 'kyYZZZZYyk', 'kkkkkkkkkk'],
  }[state];
  if (!vertical) return sprite(rowsH, PAL);
  const rows = [];
  for (let x = 0; x < rowsH[0].length; x++) rows.push(rowsH.map((r) => r[x]).join(''));
  return sprite(rows, PAL);
}

/** Build every sprite once. */
export function buildSprites() {
  return {
    reel: sprite(REEL, PAL),
    reelB: sprite(REEL_B, PAL),
    reelDeck: reelDeck(),
    console: console_(),
    cabinet: cabinet(16),
    cabinetTall: cabinet(21),
    instrument: instrumentCabinet(),
    shelf: shelf(),
    desk: desk(),
    chair: sprite(CHAIR, PAL),
    box: box(9, 8),
    boxSmall: box(7, 6),
    crate: crate(10),
    stairsV: stairs(20, 49),
    stairsS: stairs(18, 25),
    dish: dish(),
    window: brokenWindow(),
    poster: towerPoster(),
    monitor: waveMonitor(),
    rack: rack(),
    breaker: breakerPanel(),
    deskLamp: deskLamp(),
    hatch: hatch(false),
    hatchRed: hatch(true),
    marker: sprite(MARKER, PAL),
    lampH: { off: lampFixture(false, 'off'), on: lampFixture(false, 'on'), hot: lampFixture(false, 'hot') },
    lampV: { off: lampFixture(true, 'off'), on: lampFixture(true, 'on'), hot: lampFixture(true, 'hot') },
  };
}

/** Animated hot-spots inside sprites (relative to the sprite's top-left). */
export const HOTSPOTS = {
  console: { meters: [[6, 2, 7, 3], [16, 2, 7, 3]], led: [25, 2] },
  monitor: { screen: [5, 3, 16, 7] },
  dish: { led: [20, 1] },
  reelDeck: { reels: [[1, 0], [14, 0]], led: [24, 12] },
  rack: { leds: [[2, 3], [2, 7], [2, 11], [2, 15]] },
};
