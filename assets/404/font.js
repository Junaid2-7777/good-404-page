// 404 — "Signal404", the station's hand-made monospace pixel font, for canvas.
//
// Glyph bitmaps live in ./font/glyphs.json (single source of truth) and are
// compiled by tools/build_font.py into ./font/glyphs.js (imported below, so
// there is no async init) and into ./font/signal404(.ttf|.woff) +
// signal404-bold.woff for DOM text.
//
// Grid (art pixels, y down from the top of the line box):
//   rows 0-1  accents on capitals (Á É Ñ), row 2 gap
//   rows 3-9  capitals / ascenders / digits (cap height 7), x-height rows 5-9
//   row  9    sits on the baseline (baseline = y + ASCENT)
//   rows 10-11 descenders (g j p q y , ¿ ¡)
// Each glyph is 5 px wide in a 6 px cell; bold smears 1 px right (6 px in a 7 px cell)
// without closing 1 px counters, so m w M W … ü stay readable.
//
// DOM: crisp when font-size = N × EM px (12, 24, 36, 48 …) and font-size × devicePixelRatio
// is a whole multiple of EM. line-height: 1 (= normal) for one-liners; for paragraphs
// keep the extra leading an even number of glyph pixels, e.g. line-height: calc(14 / 12).

import { C } from './palette.js';
import { makeCanvas } from './pixel.js';
import { METRICS, GLYPHS, ALIASES, FALLBACK } from './font/glyphs.js';

/** Advance of one regular glyph (5 px ink + 1 px gap). */
export const CELL_W = METRICS.cellW;
/** Top of line box → baseline. */
export const ASCENT = METRICS.ascent;
/** Baseline → bottom of the descenders. */
export const DESCENT = METRICS.descent;
/** Default line pitch for '\n' (EM + 1 px, so descenders never touch the accents below). */
export const LINE_H = METRICS.lineH;
/** Glyph box height (ASCENT + DESCENT); CSS is pixel-perfect at multiples of this. */
export const EM = METRICS.ascent + METRICS.descent;
/** Extra advance of the bold smear (bold advance = CELL_W + BOLD_EXTRA). */
export const BOLD_EXTRA = METRICS.boldExtra;
/** Ink metrics, handy for optical alignment: y + CAP_TOP is the top of a capital. */
export const CAP_H = METRICS.capHeight;
export const X_H = METRICS.xHeight;
export const CAP_TOP = METRICS.capTop;
export const X_TOP = METRICS.xTop;

const SLOT_W = CELL_W + BOLD_EXTRA; // atlas slot fits a bold glyph
const COLS = 16;
const KEYS = Object.keys(GLYPHS);
const INDEX = new Map(KEYS.map((k, i) => [k, i]));
const FALLBACK_INDEX = INDEX.get(FALLBACK);
const BLANK = KEYS.map((k) => GLYPHS[k].every((r) => r === 0));
const MAX_ATLASES = 48;
const atlases = new Map(); // `${color}|${bold}|${scale}` → canvas (insertion order = LRU)

/** Atlas index for a character: exact → alias → base letter without accents → replacement box. */
function glyphIndex(ch) {
  let i = INDEX.get(ch);
  if (i !== undefined) return i;
  const alias = ALIASES[ch];
  if (alias !== undefined) i = INDEX.get(alias);
  if (i === undefined) {
    const base = ch.normalize('NFD')[0];
    if (base !== ch) i = INDEX.get(base) ?? INDEX.get(ALIASES[base]);
  }
  if (i === undefined) i = FALLBACK_INDEX;
  INDEX.set(ch, i); // memoise lookups for odd characters too
  return i;
}

/** True when `ch` has its own glyph (no alias / accent stripping / box). */
export const hasGlyph = (ch) => Object.prototype.hasOwnProperty.call(GLYPHS, ch);

function buildAtlas(color, bold, scale) {
  const rows = Math.ceil(KEYS.length / COLS);
  const { c, g } = makeCanvas(COLS * SLOT_W * scale, rows * EM * scale);
  g.fillStyle = color;
  KEYS.forEach((k, i) => {
    if (BLANK[i]) return;
    const ox = (i % COLS) * SLOT_W, oy = ((i / COLS) | 0) * EM;
    GLYPHS[k].forEach((row, y) => {
      if (bold) row |= (row << 1) & ~(row >> 1); // smear right, keep 1px counters open
      for (let x = 0; row >> x; ) {
        if (!((row >> x) & 1)) { x++; continue; }
        const x0 = x;
        while ((row >> x) & 1) x++;
        g.fillRect((ox + x0) * scale, (oy + y) * scale, (x - x0) * scale, scale);
      }
    });
  });
  return c;
}

function atlasFor(color, bold, scale) {
  const key = `${color}|${bold ? 1 : 0}|${scale}`;
  let a = atlases.get(key);
  if (a) {
    atlases.delete(key); // refresh LRU position
  } else {
    a = buildAtlas(color, bold, scale);
    if (atlases.size >= MAX_ATLASES) atlases.delete(atlases.keys().next().value);
  }
  atlases.set(key, a);
  return a;
}

// NFC first so decomposed accents (a + U+0301) find their precomposed glyph.
const splitLines = (str) => String(str ?? '').normalize('NFC').replace(/\r\n?/g, '\n').split('\n');
const toScale = (s) => Math.max(1, Math.round(Number(s) || 1));

/**
 * Width in pixels of the widest line: glyph count × advance × scale.
 * The advance includes the 1 px letter gap after the last glyph, so pieces can be
 * chained (x += measureText(a)). Pass `tight: true` for the ink width (gap excluded),
 * which is what `align: 'center' | 'right'` in drawText uses.
 */
export function measureText(str, { scale = 1, bold = false, tight = false } = {}) {
  const s = toScale(scale);
  const adv = (bold ? SLOT_W : CELL_W) * s;
  let w = 0;
  for (const line of splitLines(str)) {
    const n = Array.from(line).length;
    w = Math.max(w, n ? n * adv - (tight ? s : 0) : 0);
  }
  return w;
}

/**
 * Draw `str` with its line box's top-left (or top-centre / top-right) at x, y.
 *  color   any canvas colour (default bone)
 *  scale   integer pixel scale
 *  align   'left' | 'center' | 'right' — per line, on the ink width
 *  shadow  colour of a drop shadow 1 glyph-pixel down-right (scale px), or null
 *  bold    1 px horizontal smear (counters kept open), advance CELL_W + 1
 *  lineH   line pitch in glyph pixels for '\n' (default LINE_H)
 * Returns the advance width of the widest line (same as measureText).
 */
export function drawText(g, str, x, y, {
  color = C.bone, scale = 1, align = 'left', shadow = null, bold = false, lineH = LINE_H,
} = {}) {
  const s = toScale(scale);
  const adv = (bold ? SLOT_W : CELL_W) * s;
  const sw = SLOT_W * s, sh = EM * s;
  const main = atlasFor(color, bold, s);
  const shade = shadow ? atlasFor(shadow, bold, s) : null;
  const lines = splitLines(str);
  let widest = 0;
  for (let li = 0; li < lines.length; li++) {
    const chars = Array.from(lines[li]);
    const n = chars.length;
    widest = Math.max(widest, n * adv);
    if (!n) continue;
    const ink = n * adv - s;
    const left = Math.round(align === 'center' ? x - ink / 2 : align === 'right' ? x - ink : x);
    const top = Math.round(y + li * lineH * s);
    for (let pass = shade ? 0 : 1; pass < 2; pass++) {
      const atlas = pass ? main : shade;
      const off = pass ? 0 : s;
      for (let i = 0; i < n; i++) {
        const gi = glyphIndex(chars[i]);
        if (BLANK[gi]) continue;
        g.drawImage(
          atlas,
          (gi % COLS) * sw, ((gi / COLS) | 0) * sh, sw, sh,
          left + i * adv + off, top + off, sw, sh,
        );
      }
    }
  }
  return widest;
}
