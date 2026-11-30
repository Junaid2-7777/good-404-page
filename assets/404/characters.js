// 404 — the two characters.
//   • the visitor: a cautious figure in a yellow work jacket sneaking along the boards,
//   • the listener: a gaunt grey thing on hands and knees in the crawlspace, ear to the wood.
//
// Every frame is built ONCE, at creation, by a tiny skeletal renderer:
//   1. a pose function places joints in "rig space" (x forward, y up, y = 0 is the
//      surface the character stands/kneels on),
//   2. body parts are rasterised as capsules / ellipses / polygons into an id-buffer
//      (one id per part; creation order = depth, later parts are in front),
//   3. a shading pass turns ids into palette colours with a key light from above:
//      rim highlight on exposed top edges, a dithered terminator on big volumes,
//      a darker underside, and contact shadows where a front part overlaps a back one,
//   4. hand-placed detail pixels (eyes, laces, buckle, ear folds) go on top,
//   5. pixelize() snaps to the palette and adds the 1px ink outline.
// Each frame is also cached mirrored, so drawing at runtime is a single drawImage().

import { C } from './palette.js';
import { makeCanvas, pixelize, hexToRgb, bayer, clamp, lerp, smooth, hash32 } from './pixel.js';

const TAU = Math.PI * 2;

/* ------------------------------------------------------------------ */
/* vector helpers (rig space: x forward, y up)                          */
/* ------------------------------------------------------------------ */

const add = (a, b) => [a[0] + b[0], a[1] + b[1]];
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const mul = (a, k) => [a[0] * k, a[1] * k];
const vlerp = (a, b, t) => [lerp(a[0], b[0], t), lerp(a[1], b[1], t)];
const rot = (v, a) => {
  const c = Math.cos(a), s = Math.sin(a);
  return [v[0] * c - v[1] * s, v[0] * s + v[1] * c];
};
const norm = (v) => {
  const l = Math.hypot(v[0], v[1]) || 1;
  return [v[0] / l, v[1] / l];
};
const wrap01 = (p) => ((p % 1) + 1) % 1;
const step01 = (t) => smooth(clamp(t, 0, 1));

/**
 * Two-bone IK. Returns the middle joint of a chain root → end with bone lengths l1, l2.
 * bend = +1 puts the joint counter-clockwise of root→end (knees forward for a leg
 * hanging down while facing +x), -1 clockwise (elbows pointing back).
 */
function ik(root, end, l1, l2, bend) {
  const d = sub(end, root);
  const dist = clamp(Math.hypot(d[0], d[1]), Math.abs(l1 - l2) + 0.01, l1 + l2 - 0.01);
  const a = Math.atan2(d[1], d[0]);
  const b = Math.acos(clamp((l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist), -1, 1));
  return add(root, rot([l1, 0], a + bend * b));
}

/** Points along a quadratic Bézier. */
function qbez(p0, p1, p2, n) {
  const out = [];
  for (let i = 0; i <= n; i++) {
    const t = i / n, u = 1 - t;
    out.push([
      u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
      u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    ]);
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* the rig renderer                                                    */
/* ------------------------------------------------------------------ */

const rgbCache = new Map();
const toRgb = (hex) => {
  let v = rgbCache.get(hex);
  if (!v) { v = hexToRgb(hex); rgbCache.set(hex, v); }
  return v;
};

/**
 * A frame under construction. Width must be 2*ox so the mirrored copy shares the anchor.
 * Material = { ramp: [dark → light], base: index, flat?, rim?, term?, noise? }.
 */
class Fig {
  constructor(w, h, ox, base) {
    this.w = w; this.h = h; this.ox = ox; this.base = base;
    this.id = new Int16Array(w * h).fill(-1);
    this.fixed = new Array(w * h);   // explicit colours (sprite parts)
    this.mats = [];
    this.over = [];                  // detail pixels [px, py, colour]
  }

  part(mat) { this.mats.push(mat); return this.mats.length - 1; }

  /** Rasterise every pixel whose centre passes `test(X, Y)` (rig coords). Never below ground. */
  _scan(id, minX, minY, maxX, maxY, test) {
    const { w, ox, base } = this;
    const x0 = Math.max(0, Math.floor(ox + minX)), x1 = Math.min(w - 1, Math.ceil(ox + maxX));
    const y0 = Math.max(0, Math.floor(base + 1 - maxY)), y1 = Math.min(base, Math.ceil(base + 1 - minY));
    for (let py = y0; py <= y1; py++) {
      const Y = base + 0.5 - py;
      for (let px = x0; px <= x1; px++) {
        if (test(px + 0.5 - ox, Y)) { const i = py * w + px; this.id[i] = id; this.fixed[i] = undefined; }
      }
    }
  }

  /** Tapered capsule from a (radius ra) to b (radius rb). */
  capsule(id, a, b, ra, rb = ra) {
    const r = Math.max(ra, rb);
    const dx = b[0] - a[0], dy = b[1] - a[1], L2 = dx * dx + dy * dy || 1e-6;
    this._scan(id, Math.min(a[0], b[0]) - r, Math.min(a[1], b[1]) - r, Math.max(a[0], b[0]) + r, Math.max(a[1], b[1]) + r,
      (X, Y) => {
        const t = clamp(((X - a[0]) * dx + (Y - a[1]) * dy) / L2, 0, 1);
        const qx = a[0] + dx * t - X, qy = a[1] + dy * t - Y, rr = ra + (rb - ra) * t;
        return qx * qx + qy * qy <= rr * rr;
      });
  }

  /** Polyline of capsules; radii interpolate from r0 to r1 along the points. */
  tube(id, pts, r0, r1 = r0) {
    for (let i = 0; i < pts.length - 1; i++) {
      this.capsule(id, pts[i], pts[i + 1], lerp(r0, r1, i / (pts.length - 1)), lerp(r0, r1, (i + 1) / (pts.length - 1)));
    }
  }

  /** Ellipse rotated by `a` (radians, counter-clockwise). */
  ellipse(id, c, rx, ry, a = 0) {
    const r = Math.max(rx, ry), ca = Math.cos(a), sa = Math.sin(a);
    this._scan(id, c[0] - r, c[1] - r, c[0] + r, c[1] + r, (X, Y) => {
      const dx = X - c[0], dy = Y - c[1];
      const lx = dx * ca + dy * sa, ly = -dx * sa + dy * ca;
      return (lx * lx) / (rx * rx) + (ly * ly) / (ry * ry) <= 1;
    });
  }

  /** Filled polygon (even-odd). */
  poly(id, pts) {
    let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
    for (const p of pts) { minX = Math.min(minX, p[0]); maxX = Math.max(maxX, p[0]); minY = Math.min(minY, p[1]); maxY = Math.max(maxY, p[1]); }
    this._scan(id, minX, minY, maxX, maxY, (X, Y) => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const [xi, yi] = pts[i], [xj, yj] = pts[j];
        if ((yi > Y) !== (yj > Y) && X < ((xj - xi) * (Y - yi)) / (yj - yi) + xi) inside = !inside;
      }
      return inside;
    });
  }

  /** Hand-drawn sprite rows (fixed colours). Top-left at rig (x, y). */
  sprite(id, rows, map, x, y) {
    const cx = Math.round(this.ox + x), cy = Math.round(this.base + 1 - y);
    for (let j = 0; j < rows.length; j++) {
      for (let i = 0; i < rows[j].length; i++) {
        const col = map[rows[j][i]];
        const px = cx + i, py = cy + j;
        if (!col || px < 0 || px >= this.w || py < 0 || py > this.base) continue;
        const k = py * this.w + px;
        this.id[k] = id; this.fixed[k] = col;
      }
    }
  }

  /** Pixel column/row containing a rig point. */
  pix(p) { return [Math.floor(this.ox + p[0]), Math.floor(this.base + 1 - p[1])]; }

  /** Detail pixel at a rig point (only painted where the body is). */
  dot(p, color) { const [x, y] = this.pix(p); this.over.push([x, y, color]); }

  /** Is there body at this rig point? */
  solid(p) {
    const [x, y] = this.pix(p);
    return x >= 0 && y >= 0 && x < this.w && y < this.h && this.id[y * this.w + x] >= 0;
  }

  /** Shade, add details, pixelize with an ink outline. Returns the canvas. */
  render(outline = C.ink) {
    const { w, h, id, mats } = this;
    const { c, g } = makeCanvas(w, h);
    const img = g.createImageData(w, h), d = img.data;
    const at = (x, y) => (x < 0 || y < 0 || x >= w || y >= h ? -1 : id[y * w + x]);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x, p = id[i];
        if (p < 0) continue;
        let col = this.fixed[i];
        if (!col) {
          const m = mats[p];
          let lv = m.base;
          if (!m.flat) {
            let up = 0; while (up < 24 && at(x, y - up - 1) === p) up++;
            let dn = 0; while (dn < 24 && at(x, y + dn + 1) === p) dn++;
            const span = up + dn + 1;
            const above = at(x, y - 1);
            if (up === 0) lv += above > p ? -1 : (m.rim ?? 1);          // lit top edge, or shadow under a front part
            else if (span >= 5 && up / (span - 1) + (bayer(x, y) - 0.5) * 0.3 > (m.term ?? 0.62)) lv -= 1;
            if (dn === 0 && span >= 2) lv -= 1;                          // underside
            if (at(x - 1, y) > p || at(x + 1, y) > p) lv -= 1;           // tucked behind a front part
            if (m.noise && (hash32(`${x},${y},${p}`) % 1000) / 1000 < m.noise) lv -= 1; // worn cloth
          }
          col = m.ramp[clamp(lv, 0, m.ramp.length - 1)];
        }
        const [r, gg, b] = toRgb(col);
        const k = i * 4;
        d[k] = r; d[k + 1] = gg; d[k + 2] = b; d[k + 3] = 255;
      }
    }
    for (const [x, y, col] of this.over) {
      if (x < 0 || y < 0 || x >= w || y >= h || id[y * w + x] < 0) continue;
      const [r, gg, b] = toRgb(col);
      const k = (y * w + x) * 4;
      d[k] = r; d[k + 1] = gg; d[k + 2] = b; d[k + 3] = 255;
    }
    g.putImageData(img, 0, 0);
    return pixelize(c, { outline });
  }
}

/** Horizontally mirrored copy of a canvas. */
function mirror(src) {
  const { c, g } = makeCanvas(src.width, src.height);
  g.translate(src.width, 0);
  g.scale(-1, 1);
  g.drawImage(src, 0, 0);
  return c;
}

/* ================================================================== */
/* THE VISITOR                                                         */
/* ================================================================== */

const PLAYER_H = 72;
const PW = 64, PH = 86, POX = 32, PB = 83; // canvas; row PB is the lowest body row (sole)

const JACKET = [C.jacket0, C.jacket1, C.jacket2, C.jacket3];
const CLOTH = [C.ink2, C.cloth0, C.cloth1, C.cloth2, C.cloth3];
const BOOT = [C.ink, C.soot, C.umber0, C.umber1, C.umber2, C.umber3];
const SKIN = [C.skin0, C.skin1, C.skin2, C.skin3];
const SATCHEL = [C.umber1, C.umber2, C.umber3, C.umber4, C.tan];

const PM = {
  jacket: { ramp: JACKET, base: 2 },
  jacketFar: { ramp: JACKET, base: 1, rim: 0 },
  collar: { ramp: JACKET, base: 3, rim: 0 },
  cuff: { ramp: JACKET, base: 1 },
  pants: { ramp: CLOTH, base: 3 },
  pantsFar: { ramp: CLOTH, base: 2, rim: 0 },
  roll: { ramp: CLOTH, base: 4 },
  rollFar: { ramp: CLOTH, base: 3, rim: 0 },
  boot: { ramp: BOOT, base: 3, term: 0.5 },
  bootFar: { ramp: BOOT, base: 2, rim: 0 },
  sole: { ramp: [C.ink, C.ink2, C.soot], base: 1, flat: true },
  skin: { ramp: SKIN, base: 2 },
  skinFar: { ramp: SKIN, base: 1 },
  neck: { ramp: SKIN, base: 1, rim: 0 },
  bag: { ramp: SATCHEL, base: 2, term: 0.45 },
  flap: { ramp: SATCHEL, base: 3, term: 0.7 },
  strap: { ramp: [C.umber0, C.umber1, C.umber2, C.umber3], base: 1, rim: 1 },
  head: { ramp: SKIN, base: 2, flat: true }, // sprite part (fixed colours)
};

// Head sprites, facing right. Neck joins at column 5, row 13.
// 1-4 cap (umber ramp), h hair, a-d skin ramp, e eye, w eye white, r brow, m mouth.
const HEAD_MAP = {
  1: C.umber1, 2: C.umber2, 3: C.umber3, 4: C.umber4, 5: C.tan,
  h: C.umber1, H: C.umber0,
  a: C.skin0, b: C.skin1, c: C.skin2, d: C.skin3,
  e: C.ink, w: C.paper, r: C.umber1, m: C.skin0,
};
const HEADS = {
  neutral: [
    '....11222....',
    '..1123344....',
    '.112334454...',
    '.1223344443..',
    'H111122222222',
    'Hhhbbbbbbb...',
    'Hhhbcccccdd..',
    'Hhbacccrrcd..',
    '.hbabcccecdd.',
    '.hbabccccccdd',
    '..bbcccccdc..',
    '..bbbcccmmc..',
    '...bbbcccc...',
    '....bbbbb....',
  ],
  startle: [
    '...11222.....',
    '.1123344.....',
    '112334454....',
    '1223344443...',
    'H1112222222..',
    'Hhhbbbbbbb...',
    'Hhhbcccrrdd..',
    'Hhbacccwecd..',
    '.hbabcccccdd.',
    '.hbabccccccdd',
    '..bbcccccdc..',
    '..bbbcccmmc..',
    '...bbbccmc...',
    '....bbbbb....',
  ],
  hold: [
    '....11222....',
    '..1123344....',
    '.112334454...',
    '.1223344443..',
    'H111122222222',
    'Hhhbbbbbbb...',
    'Hhhbcccrrdd..',
    'Hhbaccccccd..',
    '.hbabcccrrdd.',
    '.hbabccccccdd',
    '..bbcccccdc..',
    '..bbbccccdc..',
    '...bbbcccc...',
    '....bbbbb....',
  ],
};

/* --- feet ---------------------------------------------------------- */

const ANK = 3.5; // ankle joint height above the sole when the foot is flat
// Boot outline around the ankle (x forward, y up), sole at y = -ANK.
const BOOT_PTS = [[-3.4, -3.5], [7.4, -3.5], [8.4, -2.2], [7.6, -0.4], [3.6, 0.9], [2.6, 3.8], [-2.6, 4.0], [-3.8, -1.2]];
const SOLE_PTS = [[-3.5, -3.6], [7.6, -3.6], [8.2, -2.5], [-3.7, -2.5]];

/** Ankle position for a foot whose flat ground point is gx, rolled by `ang` (+ toes up, - heel up), lifted by `lift`. */
function ankleAt(gx, ang, lift = 0) {
  let a = [gx, ANK];
  if (ang > 0) a = add([gx - 3.4, 0], rot([3.4, ANK], ang));       // rock on the heel
  else if (ang < 0) a = add([gx + 7.4, 0], rot([-7.4, ANK], ang)); // rock on the toe
  return [a[0], a[1] + lift];
}

/** One leg of the sneaking cycle. q = 0 is heel strike. */
function sneakFoot(q, fc, S) {
  const ST = 0.62; // stance share (long double support: careful steps)
  if (q < ST) {
    const u = q / ST;
    const ang = u < 0.16 ? 0.3 * (1 - step01(u / 0.16)) : u > 0.6 ? -0.62 * step01((u - 0.6) / 0.4) : 0;
    return { ankle: ankleAt(fc + S * (1 - 2 * u), ang), ang };
  }
  const v = (q - ST) / (1 - ST);
  const ang = lerp(-0.62, 0.3, step01(v * 1.15));
  const lift = 7 * Math.sin(Math.PI * Math.pow(v, 0.85));
  return { ankle: ankleAt(fc - S + 2 * S * step01(v), ang, lift), ang };
}

/* --- poses ------------------------------------------------------------
   A pose: { hip:[x,y], lean (rad, + forward), shrug, legs:[near, far] {ankle, ang},
             arms:[near, far] {hand:[x,y] absolute | rel:[dx,dy] from shoulder | mouth:true},
             head:'neutral'|'startle'|'hold', bag: swing offset }                    */

const HIP_X = -2.5;
const FC = HIP_X + 2.5;

function walkPose(phi) {
  const S = 9.5;
  const bob = Math.cos(TAU * 2 * phi);       // +1 at footfalls
  const sw = Math.cos(TAU * phi);            // +1 when the near leg is forward
  return {
    hip: [HIP_X, 32.4 - 1.1 * bob],
    lean: 0.36 + 0.035 * bob,
    shrug: 0,
    legs: [sneakFoot(phi, FC, S), sneakFoot(wrap01(phi + 0.5), FC, S)],
    arms: [{ rel: [5.5 - 3 * sw, -13 + 0.6 * Math.abs(sw)] }, { rel: [8 + 3 * sw, -12] }],
    head: 'neutral',
    bag: -0.8 * Math.sin(TAU * 2 * phi + 0.9),
  };
}

function idlePose(breath) {
  return {
    hip: [HIP_X, 33],
    lean: 0.3 - 0.025 * breath,
    shrug: 0.9 * breath,
    legs: [{ ankle: ankleAt(FC + 5.5, 0), ang: 0 }, { ankle: ankleAt(FC - 5.5, -0.08), ang: -0.08 }],
    arms: [{ rel: [6, -13 + breath * 0.5] }, { rel: [8.5, -12.5 + breath * 0.5] }],
    head: 'neutral',
    bag: 0,
  };
}

/** Frozen mid-step (from the walk phase), shoulders tense, hand clamped over the mouth. */
function holdPose(phi) {
  const p = walkPose(phi);
  p.shrug = 1.2;
  p.lean += 0.04;
  p.arms[0] = { mouth: true };
  p.head = 'hold';
  return p;
}

/** Startled recoil; r = 0 (calm crouch) … 1 (full recoil). */
function flinchPose(r) {
  const p = idlePose(0);
  p.hip = [HIP_X - 4.5 * r, 33 + 2.4 * r];
  p.lean = lerp(0.3, -0.24, r);
  p.shrug = 1.8 * r;
  p.legs[0] = { ankle: ankleAt(FC + 5.5, 0.45 * r, 1.5 * r), ang: 0.45 * r };
  p.arms = [{ rel: vlerp([6, -13], [10.5, 0.5], r) }, { rel: vlerp([8.5, -12.5], [12, 3], r) }];
  p.head = r > 0.45 ? 'startle' : 'neutral';
  p.bag = 1.5 * r;
  return p;
}

/** Reach for the knob (0–0.35), turn it (–0.6), step through (–1). Knob at rig (16, 37). */
function exitPose(t) {
  const k = step01(t / 0.35), s = step01((t - 0.6) / 0.4);
  const knob = [16 + 6 * s, 37];
  const nearGX = lerp(FC + 5.5, FC + 17, s);
  return {
    hip: [HIP_X + 2 * k + 7 * s, lerp(33, 34.6, k) - 1.2 * Math.sin(Math.PI * s)],
    lean: lerp(0.3, 0.14, k) + 0.08 * s,
    shrug: 0.4 * k,
    legs: [
      { ankle: ankleAt(nearGX, 0.25 * Math.sin(Math.PI * s), 5 * Math.sin(Math.PI * s)), ang: 0.25 * Math.sin(Math.PI * s) },
      { ankle: ankleAt(FC - 5.5, -0.5 * s), ang: -0.5 * s },
    ],
    arms: [{ hand: vlerp([HIP_X + 9, 19], knob, k) }, { rel: [8.5, -12.5] }],
    head: 'neutral',
    bag: -1.2 * s,
  };
}

/* --- rendering ------------------------------------------------------- */

const THIGH = 16.5, SHIN = 16.2;
const UPPER = 10.5, FORE = 9.5;

function drawPlayerLeg(f, ids, hip, leg) {
  const knee = ik(hip, leg.ankle, THIGH, SHIN, +1);
  const dir = norm(sub(knee, leg.ankle));
  f.capsule(ids.leg, hip, knee, 4.0, 3.3);
  f.capsule(ids.leg, knee, add(leg.ankle, mul(dir, 4)), 3.2, 2.8);
  f.capsule(ids.roll, add(leg.ankle, mul(dir, 4.2)), add(leg.ankle, mul(dir, 5.8)), 3.4);   // rolled cuff
  f.poly(ids.boot, BOOT_PTS.map((p) => add(leg.ankle, rot(p, leg.ang))));
  f.poly(ids.sole, SOLE_PTS.map((p) => add(leg.ankle, rot(p, leg.ang))));
  return knee;
}

function drawPlayerArm(f, ids, shoulder, hand) {
  const elbow = ik(shoulder, hand, UPPER, FORE, -1);
  const wrist = add(elbow, mul(norm(sub(hand, elbow)), FORE - 1.5));
  f.capsule(ids.arm, shoulder, elbow, 3.2, 2.7);
  f.capsule(ids.arm, elbow, wrist, 2.7, 2.4);
  f.capsule(ids.cuff, wrist, add(wrist, mul(norm(sub(hand, elbow)), 0.8)), 2.4);
  f.ellipse(ids.hand, add(wrist, mul(norm(sub(hand, elbow)), 2.6)), 2.2, 2.0);
  return { elbow, wrist };
}

function renderPlayer(P) {
  const f = new Fig(PW, PH, POX, PB);
  const up = [Math.sin(P.lean), Math.cos(P.lean)];
  const fw = [Math.cos(P.lean), -Math.sin(P.lean)];
  const at = (u, v) => [P.hip[0] + up[0] * u + fw[0] * v, P.hip[1] + up[1] * u + fw[1] * v];
  const shoulder = at(16.2 + P.shrug, 0.5);
  const neck = at(18.8 + P.shrug, 2.4);
  const headTL = [Math.round(neck[0] - 5), Math.round(neck[1] + 13)];
  const mouth = [headTL[0] + 9, headTL[1] - 11];
  const target = (arm, sh) => arm.mouth ? mouth : arm.hand || add(sh, arm.rel);

  // Back to front.
  const far = { arm: f.part(PM.jacketFar), cuff: f.part(PM.cuff), hand: f.part(PM.skinFar) };
  drawPlayerArm(f, far, add(shoulder, [-0.8, 0.4]), target(P.arms[1], shoulder));

  const sole = f.part(PM.sole);
  drawPlayerLeg(f, { leg: f.part(PM.pantsFar), roll: f.part(PM.rollFar), boot: f.part(PM.bootFar), sole }, add(P.hip, [-0.6, 0]), P.legs[1]);
  const knee = drawPlayerLeg(f, { leg: f.part(PM.pants), roll: f.part(PM.roll), boot: f.part(PM.boot), sole: f.part(PM.sole) }, add(P.hip, [0.6, 0]), P.legs[0]);

  // Neck, jacket body, collar.
  f.capsule(f.part(PM.neck), at(16, 1.5), add(neck, [0.5, 2.5]), 2.4);
  const torso = f.part(PM.jacket);
  f.poly(torso, [[-6.2, -3], [5.6, -3], [6.6, 5], [7.1, 11.5], [5.4, 17.6], [0.6, 19.8], [-4.8, 18.4], [-6.7, 12.5], [-6.9, 4]]
    .map(([v, u]) => at(u, v)));
  f.poly(f.part(PM.collar), [[0.6, 19.8], [4.4, 18.6], [2.6, 16.4], [0.2, 17.6]].map(([v, u]) => at(u, v)));

  // Satchel hanging at the back hip, strap across the chest.
  const bagC = add(P.hip, [-7.2 + P.bag, -1.8]);
  f.capsule(f.part(PM.strap), at(17.4, 3.6), add(bagC, [2.2, 3.8]), 0.85);
  const bag = f.part(PM.bag);
  f.poly(bag, [[-3.9, -3.6], [3.7, -3.6], [4.4, -2.6], [4.4, 3.8], [-4.4, 3.8], [-4.4, -2.6]].map((p) => add(bagC, p)));
  f.poly(f.part(PM.flap), [[-4.8, 4.3], [4.8, 4.3], [4.8, 0.4], [3.4, -0.9], [-3.4, -0.9], [-4.8, 0.4]].map((p) => add(bagC, p)));

  // Head sprite.
  f.sprite(f.part(PM.head), HEADS[P.head], HEAD_MAP, headTL[0], headTL[1]);

  // Near arm on top.
  const near = { arm: f.part(PM.jacket), cuff: f.part(PM.cuff), hand: f.part(PM.skin) };
  const arm = drawPlayerArm(f, near, shoulder, target(P.arms[0], shoulder));

  // Details.
  f.dot(add(bagC, [0.2, -0.4]), C.amber3);                 // buckle
  f.dot(add(bagC, [0.2, -1.4]), C.umber1);
  f.dot(add(bagC, [-3.4, -2.6]), C.umber2);                // stitching
  f.dot(add(bagC, [3.0, -2.6]), C.umber2);
  const patch = vlerp(shoulder, arm.elbow, 0.38);          // amber shoulder patch
  f.dot(patch, C.amber1); f.dot(add(patch, [1, 0]), C.amber2); f.dot(add(patch, [0, -1]), C.amber1);
  for (let u = 3; u < 15; u += 3) f.dot(at(u, 6), C.jacket1);  // placket / buttons line
  for (const lg of P.legs) {                                // boot laces
    const a = lg.ankle;
    f.dot(add(a, rot([2.6, 1.4], lg.ang)), C.tan);
    f.dot(add(a, rot([3.8, 0.2], lg.ang)), C.tan);
  }
  f.dot(add(knee, [0.4, 0.6]), C.cloth3);                   // knee highlight
  return f.render();
}

/* ================================================================== */
/* THE LISTENER                                                        */
/* ================================================================== */

const LW = 176, LOX = 88;
// A hint of violet in the listener's deepest shadows (falls back to ink2 until the palette has it).
const DEEP = C.violet0 || C.ink2;
const PALE = [C.pale0, C.pale1, C.pale2, C.pale3, C.pale4];
const PALE_FAR = [DEEP, C.pale0, C.pale1, C.pale2, C.pale3];
const RAGS = [C.ink, DEEP, C.soot, C.umber0, C.umber1, C.umber2];
const RAGS2 = [C.ink, C.ink2, C.cloth0, C.cloth1, C.cloth2];

const LM = {
  skinFar: { ramp: PALE_FAR, base: 2, rim: 0 },
  skin: { ramp: PALE, base: 2 },
  bone: { ramp: PALE, base: 2, term: 0.55 },
  ear: { ramp: PALE, base: 3 },
  shirtFar: { ramp: RAGS, base: 2, rim: 0, noise: 0.06 },
  shirt: { ramp: RAGS, base: 3, noise: 0.07, term: 0.5 },
  pants: { ramp: RAGS2, base: 3, noise: 0.06, term: 0.5 },
  pantsFar: { ramp: RAGS2, base: 2, rim: 0, noise: 0.05 },
  hair: { ramp: [C.ink, C.ink2, C.soot, C.umber0], base: 1, noise: 0.3 },
  ridge: { ramp: PALE, base: 1, rim: 1 },
  maw: { ramp: [C.ink, C.ink2], base: 0, flat: true },
};

const L_UPPER = 24, L_FORE = 30;   // too long for a person: the elbows ride up like a spider's knees
// Head geometry in head space (x toward the face, y toward the crown).
const HEAD = { skullR: [6, 7.8], earC: [-1.6, 1.4], earR: [3.1, 4.9], earTilt: -0.15, base: [-1.6, -7.2] };
// Facing the viewer ("peek"): skull, and two ears cresting above it.
const FRONT = { skullR: [5.2, 7.6], earX: 5.6, earY: 4.8, earR: [2.2, 4.2], earTilt: 0.3 };
const FRONT_TOP = FRONT.earY + Math.hypot(FRONT.earR[0] * Math.sin(FRONT.earTilt), FRONT.earR[1] * Math.cos(FRONT.earTilt));

const EAR_POKE = 1.3; // when listening, the ear rises this far above the crown (it is what touches the wood)

/** Highest point of the cranium, relative to the head centre, for a head tilt `a`. */
function crownTop(a) {
  const c = rot([-0.4, 0.9], a);
  let best = [0, -Infinity];
  for (let i = 0; i < 64; i++) {
    const p = rot([HEAD.skullR[0] * Math.cos((TAU * i) / 64), HEAD.skullR[1] * Math.sin((TAU * i) / 64)], a);
    if (p[1] > best[1]) best = p;
  }
  return add(c, best);
}

/** Vertical half-extent of the (rotated) ear ellipse. */
function earExt(a) {
  const t = a + HEAD.earTilt;
  return Math.hypot(HEAD.earR[0] * Math.sin(t), HEAD.earR[1] * Math.cos(t));
}

/* --- poses ------------------------------------------------------------
   { hip, shoulder, arch, head:{c, a}, arms:[near, far] {wrist, mode, bend, lift},
     legs:[near, far] {knee, lift} }                                              */

/**
 * Crouched with the ear pressed to the boards. gap = rows of crawlspace (ground → underside).
 * opt: { knock, reach } (0..1), jaw (0 shut · 1 ajar · 2 hanging), tilt (sudden head cock), front (peek at the viewer).
 */
function listenPose(breath, gap, opt = {}) {
  const br = Math.sin(TAU * breath);
  const top = gap - 0.15;                              // ear's top lands in the first air row
  const shY = Math.min(46, gap - 24) + 0.6 * br;
  const hip = [-19, 29 + 0.4 * br], shoulder = [9, shY];
  const a = 0.95 + (opt.tilt ?? 0) + (opt.reach ? 0.1 * step01(opt.reach / 0.3) : 0);  // face turned up toward the wood
  const c = opt.front
    ? [shoulder[0] + 8, top - FRONT_TOP]
    : [shoulder[0] + 9, top - crownTop(a)[1] - EAR_POKE];
  const P = {
    hip, shoulder, arch: [-6, Math.min(gap - 12, Math.max(hip[1], shY) + 11) + 0.4 * br],
    head: { c, a: opt.front ? 0 : a, mood: opt.front ? 'front' : 'listen', jaw: opt.jaw ?? 0 },
    arms: [{ wrist: [26, 3.2], mode: 'flat', bend: 1 }, { wrist: [21, 3.2], mode: 'flat', bend: 1 }],
    legs: [{ knee: [-13, 3] }, { knee: [-17, 3] }],
  };
  if (opt.knock !== undefined) {
    // Phase 0 / 1: fist cocked below the wood; 0.5: knuckles rap the underside.
    const hit = Math.pow(Math.sin(Math.PI * clamp(opt.knock, 0, 1)), 3);
    const fist = [c[0] + 14, gap - 0.15 - 2.1 - 7 * (1 - hit)];
    P.arms[0] = { wrist: add(fist, [-1.2, -2.4]), mode: 'fist', fist, bend: -1 };
    P.knuckle = fist;
  }
  if (opt.reach !== undefined) {
    const k = step01(opt.reach / 0.3);
    const palm = vlerp([26, 3.2], [c[0] + 12, gap - 6.2], k);
    // Elbow stays low (bend -1) so the forearm drives straight up into the wood.
    P.arms[0] = { wrist: palm, mode: k > 0.6 ? 'splay' : 'flat', bend: k > 0.3 ? -1 : 1, gap, curl: 0.5 + 0.5 * Math.sin(TAU * opt.reach * 2) };
    P.shoulder = add(shoulder, [1.5 * k, 2 * k]);
  }
  return P;
}

const GAITS = {
  // Slow lateral-sequence crawl: near knee, near hand, far knee, far hand.
  crawl: { stride: 14, hip: [-17, 25], sh: [11, 25], hand: [34, 30], knee: [-15, -18], lift: 9, kneeLift: 2.5,
    offs: [0.25, 0.75, 0, 0.5], swing: 0.27, head: [10, 6], a: 0.3, arch: 9, bob: 0.9, jaw: 0, mood: 'crawl' },
  // Faster, lower, stretched trot: diagonal pairs move together.
  lunge: { stride: 22, hip: [-20, 20], sh: [14, 19], hand: [42, 38], knee: [-17, -20], lift: 7, kneeLift: 2,
    offs: [0.5, 0, 0, 0.5], swing: 0.42, head: [12, 3], a: 0.12, arch: 7, bob: 1.4, jaw: 1, mood: 'crawl' },
  // Backing off: hips high, head hung low.
  retreat: { stride: 11, hip: [-16, 27], sh: [10, 22], hand: [30, 27], knee: [-14, -17], lift: 6, kneeLift: 2,
    offs: [0.25, 0.75, 0, 0.5], swing: 0.27, head: [8, -3], a: -1.0, arch: 11, bob: 0.7, jaw: 0, mood: 'crawl' },
  // Hunting: belly almost on the dirt, elbows jutting above the back, head cranked over
  // so the ear points up at the boards, jaw hanging.
  hunt: { stride: 24, hip: [-22, 15], sh: [14, 13], hand: [31, 27], knee: [-19, -22], lift: 8, kneeLift: 2,
    offs: [0.5, 0, 0, 0.5], swing: 0.34, head: [12, 2], a: -1.05, arch: 5, bob: 0.6, jaw: 2, mood: 'cranked' },
};

// Stop-motion timing: relative hold of each baked frame. Long freezes, then a snap.
const TIMING = {
  crawl: [3, 1, 1, 2, 3, 1, 1, 2],
  lunge: [2, 1, 1, 2, 1, 1],
  retreat: [2, 1, 2, 1, 2, 1, 2, 1],
  hunt: [5, 1, 1, 1, 5, 1, 1, 1],
};
const CUM = Object.fromEntries(Object.entries(TIMING).map(([k, w]) => {
  const total = w.reduce((s, v) => s + v, 0);
  let acc = 0;
  return [k, w.map((v) => (acc += v) / total)];
}));

/** Limb on the ground slides back while planted, arcs forward while swinging. */
function gaitLimb(phase, off, swing, home, stride, lift) {
  const q = wrap01(phase - off);
  if (q < swing) {
    const v = q / swing;
    return { x: home - stride / 2 + stride * step01(v), lift: lift * Math.sin(Math.PI * v), v };
  }
  return { x: home + stride / 2 - stride * ((q - swing) / (1 - swing)), lift: 0, v: -1 };
}

function crawlPose(phase, G) {
  const [onKnee, onHand, ofKnee, ofHand] = G.offs;
  const nh = gaitLimb(phase, onHand, G.swing, G.hand[0], G.stride, G.lift);
  const fh = gaitLimb(phase, ofHand, G.swing, G.hand[1], G.stride, G.lift);
  const nk = gaitLimb(phase, onKnee, G.swing, G.knee[0], G.stride, G.kneeLift);
  const fk = gaitLimb(phase, ofKnee, G.swing, G.knee[1], G.stride, G.kneeLift);
  const b1 = Math.sin(TAU * 2 * phase), b2 = Math.sin(TAU * 2 * phase + 1.6);
  const hip = [G.hip[0] + 0.8 * b2, G.hip[1] + G.bob * b2];
  const shoulder = [G.sh[0] + 0.8 * b1, G.sh[1] + G.bob * b1];
  return {
    hip, shoulder,
    arch: [(hip[0] + shoulder[0]) / 2 - 2, Math.max(hip[1], shoulder[1]) + G.arch],
    head: { c: add(shoulder, [G.head[0] + 0.6 * b1, G.head[1] + 0.5 * b2]), a: G.a + 0.05 * b2, mood: G.mood, jaw: G.jaw },
    arms: [
      { wrist: [nh.x, 3.2 + nh.lift], mode: nh.lift > 1.2 ? 'lift' : 'flat', bend: 1 },
      { wrist: [fh.x, 3.2 + fh.lift], mode: fh.lift > 1.2 ? 'lift' : 'flat', bend: 1 },
    ],
    legs: [{ knee: [nk.x, 3 + nk.lift] }, { knee: [fk.x, 3 + fk.lift] }],
  };
}

/* --- rendering ------------------------------------------------------- */

/** Long bony fingers. mode: flat (claw on the ground) | lift (dangling) | fist | splay (pressed to the wood). */
function drawLHand(f, id, wrist, arm) {
  const R = 0.62;
  const finger = (pts) => { for (let i = 0; i < pts.length - 1; i++) f.capsule(id, pts[i], pts[i + 1], R); };
  if (arm.mode === 'fist') {
    f.ellipse(id, arm.fist, 2.3, 2.1, 0);
    f.capsule(id, wrist, arm.fist, 1.4, 1.9);
    return;
  }
  if (arm.mode === 'splay') {
    const palm = add(wrist, [0.6, 2.6]);
    f.capsule(id, wrist, palm, 1.3, 1.6);
    const roof = arm.gap - 0.6, c = arm.curl ?? 0.5;
    for (let i = 0; i < 4; i++) {
      const sx = -2.5 + i * 2.2;
      const knuckle = add(palm, [sx * 0.6, 1.6]);
      finger([palm, knuckle, [palm[0] + sx * (1.3 + 0.2 * c), roof], [palm[0] + sx * 1.9 + 1.4 * (1 - c), roof]]);
    }
    return;
  }
  const lifted = arm.mode === 'lift';
  const palmEnd = add(wrist, lifted ? [2.2, -1.6] : [3, -1.5]);
  f.capsule(id, wrist, palmEnd, 1.4, 1.2);
  // [knuckle offset, tip offset] relative to the palm end; three visible fingers + thumb.
  const F = lifted
    ? [[[2.4, -0.4], [3.0, -5.4]], [[1.8, -0.8], [1.6, -5.8]], [[1.2, -1.3], [0.2, -5.2]], [[-1.2, -1.2], [-0.6, -3.6]]]
    : [[[3.8, 1.3], [8.0, -1.6]], [[3.1, 0.6], [6.5, -1.6]], [[2.0, 0], [4.6, -1.6]], [[-1.2, -0.8], [-0.4, -1.6]]];
  for (const [k, t] of F) finger([palmEnd, add(palmEnd, k), add(palmEnd, t)]);
}

function drawLArm(f, ids, shoulder, arm, sleeve, roof) {
  let elbow = ik(shoulder, arm.wrist, L_UPPER, L_FORE, arm.bend);
  if (elbow[1] > roof) elbow = ik(shoulder, arm.wrist, L_UPPER, L_FORE, -arm.bend);   // never through the boards
  f.capsule(ids.arm, shoulder, elbow, 2.3, 1.5);
  f.ellipse(ids.arm, elbow, 1.7, 1.7);                    // bony elbow
  f.capsule(ids.arm, elbow, arm.wrist, 1.5, 1.1);
  if (sleeve) {                                           // short ragged sleeve
    const s = vlerp(shoulder, elbow, 0.38);
    f.capsule(sleeve, shoulder, s, 3.6, 3.0);
    f.capsule(sleeve, s, add(s, mul(norm(sub(elbow, shoulder)), 1.6)), 1.2);   // torn tail
  }
  drawLHand(f, ids.hand, arm.wrist, arm);
  return elbow;
}

function drawLLeg(f, ids, hip, leg) {
  const knee = leg.knee;
  f.capsule(ids.leg, hip, knee, 3.6, 2.6);
  const ankle = [knee[0] - 17, 2.2 + leg.knee[1] * 0.25 - 0.75];
  f.capsule(ids.leg, knee, add(ankle, [2, 0]), 2.7, 2.0);
  f.capsule(ids.leg, add(ankle, [3.2, 0.6]), add(ankle, [1.4, 2.4]), 1);  // frayed hem
  f.capsule(ids.foot, ankle, add(ankle, [-8, -1]), 1.6, 1.0);               // long bare foot, sole up
  f.ellipse(ids.foot, add(ankle, [-0.2, 0.2]), 1.6, 1.4);
  return ankle;
}

/** Key points of the head (rig space) for a head pose { c, a }. */
function headPoints(H) {
  const R = (x, y) => add(H.c, rot([x, y], H.a));
  if (H.mood === 'front') {
    const F = (x, y) => add(H.c, [x, y]);
    return { R: F, eyes: [F(-2.1, 0.8), F(2.1, 0.8)], ear: F(FRONT.earX, FRONT.earY), base: F(0, -7.6) };
  }
  let [ex, ey] = HEAD.earC;
  if (H.mood === 'listen' || H.mood === 'cranked') {
    // Ear pressed up (or cocked toward the boards): slide it so it crests just behind the crown.
    const top = add(H.c, crownTop(H.a));
    const ear = [top[0] - 1.4, top[1] + EAR_POKE - earExt(H.a)];
    [ex, ey] = rot(sub(ear, H.c), -H.a);
  }
  return {
    R,
    eyes: [R(3.6, 1.6)], brow: R(4.1, 2.9), mouth: R(5, -4.6), cheek: R(2.3, -2.5),
    ear: R(ex, ey), earIn: R(ex + 0.3, ey + 0.3), lobe: R(ex + 0.8, ey - 3.3),
    base: R(HEAD.base[0], HEAD.base[1]),
  };
}

/** Skull + jaw (dropping open by `jaw` 0..2) + nose + lank hair + the big ear. */
function drawLHead(f, ids, H) {
  const { R, ear } = headPoints(H);
  const a = H.a, j = H.jaw ?? 0;
  f.ellipse(ids.skull, R(-0.4, 0.9), HEAD.skullR[0], HEAD.skullR[1], a);       // tall narrow cranium
  f.ellipse(ids.skull, R(3.0 - 0.4 * j, -4.4 - 1.3 * j), 3.8, 3.4, a - 0.15 * j); // sunken jaw, hanging
  f.capsule(ids.skull, R(5.4, 1.0), R(7.4, -1.8), 1.4, 0.9);                    // long nose
  f.ellipse(ids.hair, R(-3.4, 3.0), 4.0, 6.0, a + 0.2);                         // lank hair at the back
  if (j > 0) f.ellipse(ids.maw, R(4.0, -3.4 - 0.65 * j), 2.6, 0.4 + 0.6 * j, a - 0.1 * j);   // the dark of the mouth
  f.ellipse(ids.ear, ear, HEAD.earR[0], HEAD.earR[1], a + HEAD.earTilt);
}

/** The same head turned to face the viewer: narrow skull, two ears cresting it, two sockets. */
function drawLHeadFront(f, ids, H) {
  const F = (x, y) => add(H.c, [x, y]);
  const j = H.jaw ?? 0;
  f.ellipse(ids.skull, F(0, 0.9), FRONT.skullR[0], FRONT.skullR[1]);
  f.ellipse(ids.skull, F(0, -4.8 - 0.9 * j), 3.3, 3.0);                          // narrow chin, dropping
  f.ellipse(ids.hair, F(0, 6.4), 4.4, 2.4);
  f.ellipse(ids.maw, F(0, -4.0 - 0.5 * j), 1.6, 0.4 + 0.55 * j);
  f.ellipse(ids.ear, F(-FRONT.earX, FRONT.earY), FRONT.earR[0], FRONT.earR[1], FRONT.earTilt);
  f.ellipse(ids.ear, F(FRONT.earX, FRONT.earY), FRONT.earR[0], FRONT.earR[1], -FRONT.earTilt);
}

function renderListener(P, gap) {
  const LH = gap + 6;
  const f = new Fig(LW, LH, LOX, LH - 2);
  const farSh = add(P.shoulder, [-2.5, 1]);
  const roof = gap - 3;

  // Far limbs first (darker, behind).
  drawLArm(f, { arm: f.part(LM.skinFar), hand: f.part(LM.skinFar) }, farSh, P.arms[1], f.part(LM.shirtFar), roof);
  drawLLeg(f, { leg: f.part(LM.pantsFar), foot: f.part(LM.skinFar) }, add(P.hip, [-2, 0]), P.legs[1]);

  // Pelvis, ribcage under the rags, the hunched spine.
  const spine = qbez(P.hip, P.arch, P.shoulder, 12);
  f.ellipse(f.part(LM.pants), add(P.hip, [-1, 0.5]), 6.2, 5.6, 0);
  const shirt = f.part(LM.shirt);
  f.tube(shirt, spine.slice(3), 5.8, 6.6);
  // Tatters hanging from the hem.
  for (let i = 0; i < 4; i++) {
    const s = spine[3 + i], n = norm(rot(sub(spine[4 + i], s), -Math.PI / 2));
    const root = add(s, mul(n, 5));
    f.capsule(shirt, root, add(root, add(mul(n, 2.2 + (i % 2) * 1.6), [-0.6, 0])), 0.9, 0.5);
  }
  // The rags have split along the back: a knobbly ridge of vertebrae and one shoulder blade.
  const ridge = f.part(LM.ridge);
  for (let i = 4; i <= 11; i++) {
    const tn = norm(sub(spine[i + 1], spine[i - 1])), up = [-tn[1], tn[0]];
    const r = lerp(5.8, 6.6, (i - 3) / 9);
    f.ellipse(ridge, add(spine[i], mul(up, r - (i % 2 ? 0.2 : 0.7))), 1.1, 1.0);
  }
  f.ellipse(ridge, add(spine[10], [-1.5, 2.5]), 2.8, 1.3, -0.35);

  const nearLeg = { leg: f.part(LM.pants), foot: f.part(LM.skin) };
  drawLLeg(f, nearLeg, P.hip, P.legs[0]);

  // Neck → head.
  const H = P.head, front = H.mood === 'front';
  const hd = headPoints(H);
  const neckRoot = add(P.shoulder, [1, 2.2]);
  f.capsule(f.part(LM.skin), neckRoot, hd.base, 2.4, 1.8);
  const headIds = { skull: f.part(LM.bone), hair: f.part(LM.hair), maw: f.part(LM.maw), ear: f.part(LM.ear) };
  (front ? drawLHeadFront : drawLHead)(f, headIds, H);

  // Near arm on top.
  const elbow = drawLArm(f, { arm: f.part(LM.skin), hand: f.part(LM.skin) }, P.shoulder, P.arms[0], f.part(LM.shirt), roof);

  // Details: sunken sockets (the glint goes in at runtime), cheek hollows, ear folds, neck tendon.
  const j = H.jaw ?? 0;
  if (front) {
    for (const e of hd.eyes) { f.dot(e, C.ink2); f.dot(add(e, [-1, 0]), C.ink2); f.dot(add(e, [0, 1]), C.pale0); f.dot(add(e, [-1, 1]), C.pale0); }
    f.dot(add(H.c, [0, -1.2]), C.pale1); f.dot(add(H.c, [0.5, -2.2]), C.pale1);      // nose shadow
    f.dot(add(H.c, [-3, -2.6]), C.pale1); f.dot(add(H.c, [3, -2.6]), C.pale1);      // cheek hollows
    if (j === 2) f.dot(add(H.c, [-0.5, -4.2]), C.pale3);                            // one tooth
  } else {
    const a = H.a, e = hd.eyes[0];
    f.dot(e, C.ink2); f.dot(add(e, rot([-1, 0], a)), C.ink2); f.dot(add(e, rot([0, -1], a)), C.pale0);
    f.dot(hd.brow, C.pale3);
    if (j === 0) { f.dot(hd.mouth, C.pale0); f.dot(add(hd.mouth, rot([1, 0.2], a)), C.pale0); }
    if (j === 2) f.dot(hd.R(5.2, -3.6), C.pale3);                                   // one tooth
    f.dot(hd.cheek, C.pale1); f.dot(add(hd.cheek, rot([0, -1], a)), C.pale0);
    f.dot(hd.earIn, C.pale1); f.dot(add(hd.earIn, rot([0, -1], a)), C.pale0); f.dot(hd.lobe, C.pale2);
  }
  f.dot(vlerp(neckRoot, hd.base, 0.5), C.pale1); f.dot(vlerp(neckRoot, hd.base, 0.3), C.pale1);
  for (let i = 4; i < 11; i += 3) {                                                  // slack folds hanging off the back
    f.dot(add(spine[i], [0.5, -1]), C.soot); f.dot(add(spine[i], [1.5, -2]), C.soot); f.dot(add(spine[i], [2.5, -3]), C.soot);
  }
  f.dot(add(elbow, [0, 0.6]), C.pale3);

  const canvas = f.render();
  return {
    c: canvas, flip: mirror(canvas), base: LH - 2,
    eyes: hd.eyes.map((e) => f.pix(e)), ear: hd.ear, earPix: f.pix(hd.ear), headX: front ? H.c[0] : hd.ear[0],
  };
}

/* ================================================================== */
/* THE HAND (caught moment)                                            */
/* ================================================================== */

const HW = 20, HH = 18, HOX = 10, HB = 16;

function renderHand(rise, curl, twitch) {
  const f = new Fig(HW, HH, HOX, HB);
  const id = f.part({ ramp: PALE, base: 2, term: 0.5 });
  const knuckleId = f.part({ ramp: PALE, base: 3 });
  // Four fingers through one seam, fanned a little, curling toward +x.
  const fingers = [
    { x: -4.6, len: [5.4, 4.0, 3.0], c: 0.8, tilt: 0.35 },
    { x: -1.6, len: [6.6, 4.6, 3.4], c: 0.95, tilt: 0.12 },
    { x: 1.4, len: [6.2, 4.4, 3.2], c: 1.05, tilt: -0.05 },
    { x: 4.2, len: [4.6, 3.4, 2.6], c: 1.2, tilt: -0.2 },
  ];
  const BEND = [0.05, 0.4, 0.75];   // per-joint curl: straight from the seam, hooked at the tips
  fingers.forEach((fg, i) => {
    const tw = twitch * (i % 2 ? 1 : -0.6);
    let p = [fg.x, -1], ang = Math.PI / 2 + fg.tilt;
    const pts = [p];
    fg.len.forEach((L, j) => {
      ang -= BEND[j] * curl * fg.c + tw * 0.2 * j;
      p = add(p, mul([Math.cos(ang), Math.sin(ang)], L * rise));
      pts.push(p);
    });
    for (let j = 0; j < pts.length - 1; j++) f.capsule(id, pts[j], pts[j + 1], 0.7, 0.55);
    if (rise > 0.5) f.ellipse(knuckleId, pts[1], 0.9, 0.9);
    f.dot(pts[pts.length - 1], C.pale0);    // dirt under the nail
  });
  const canvas = f.render();
  return { c: canvas };
}

/* ================================================================== */
/* public API                                                          */
/* ================================================================== */

const COUNTS = { walk: 12, idle: 4, flinch: 8, exit: 8 };
const L_COUNTS = { listen: 4, crawl: 8, lunge: 6, knock: 6, reach: 6, retreat: 8, hunt: 8 };

/** While listening, the head now and then cocks sharply and snaps back. Returns -1 or which tilt (0/1). */
function twitchAt(t, nervous) {
  const P = nervous ? 1.7 : 3.3;
  const k = Math.floor(t / P), h = hash32(`tw${k}`);
  if (h % 3 === 0) return -1;                                    // some stretches stay perfectly still
  const start = (((h >>> 4) % 100) / 100) * (P - 0.4);
  const u = t - k * P - start;
  return u >= 0 && u < 0.12 + ((h >>> 12) % 4) * 0.05 ? (h >>> 20) & 1 : -1;
}

/** Rarely, when it is very alert, the head turns to face the viewer for most of a second. */
function peekAt(t) {
  const P = 6.1, k = Math.floor(t / P), h = hash32(`pk${k}`);
  if (h % 2) return false;
  const u = t - k * P - (((h >>> 5) % 100) / 100) * (P - 1.2);
  return u >= 0 && u < 0.9;
}

/** Frame index for a stop-motion timing chart. */
function staggered(phase, cum) {
  const p = wrap01(phase ?? 0);
  let i = 0;
  while (i < cum.length - 1 && p >= cum[i]) i++;
  return i;
}
const FLINCH_R = [0.65, 1, 0.92, 0.78, 0.6, 0.4, 0.2, 0.05];

export function createCharacters() {
  /* --- bake the visitor --- */
  const bakeP = (pose) => { const c = renderPlayer(pose); return { c, flip: mirror(c) }; };
  const P = {
    walk: Array.from({ length: COUNTS.walk }, (_, i) => bakeP(walkPose(i / COUNTS.walk))),
    hold: Array.from({ length: COUNTS.walk }, (_, i) => bakeP(holdPose(i / COUNTS.walk))),
    idle: Array.from({ length: COUNTS.idle }, (_, i) => bakeP(idlePose(i / (COUNTS.idle - 1)))),
    flinch: FLINCH_R.map((r) => bakeP(flinchPose(r))),
    exit: Array.from({ length: COUNTS.exit }, (_, i) => bakeP(exitPose(i / (COUNTS.exit - 1)))),
  };

  /* --- bake the listener (per crawlspace height; 70 is the corridor's) --- */
  const lSets = new Map();
  function listenerSet(gap) {
    gap = clamp(Math.round(gap), 50, 120);
    let set = lSets.get(gap);
    if (set) return set;
    const n = L_COUNTS;
    const R = (P) => renderListener(P, gap);
    const frames = (count, fn) => Array.from({ length: count }, (_, i) => R(fn(i / count)));
    const JAWS = [0, 1, 2];
    set = {
      // [jaw][frame]: the jaw hangs further open as alert rises.
      listen: JAWS.map((jaw) => frames(n.listen, (p) => listenPose(p, gap, { jaw }))),
      twitch: JAWS.map((jaw) => [-0.34, 0.3].map((tilt) => R(listenPose(0.25, gap, { jaw, tilt })))),
      peek: JAWS.map((jaw) => R(listenPose(0.25, gap, { jaw: Math.max(1, jaw), front: true }))),
      knock: Array.from({ length: n.knock }, (_, i) => R(listenPose(0, gap, { knock: i / (n.knock - 1), jaw: 1 }))),
      reach: Array.from({ length: n.reach }, (_, i) => R(listenPose(0, gap, { reach: i / (n.reach - 1), jaw: 2 }))),
      crawl: frames(n.crawl, (p) => crawlPose(p, GAITS.crawl)),
      lunge: frames(n.lunge, (p) => crawlPose(p, GAITS.lunge)),
      retreat: frames(n.retreat, (p) => crawlPose(p, GAITS.retreat)),
      hunt: frames(n.hunt, (p) => crawlPose(p, GAITS.hunt)),
    };
    lSets.set(gap, set);
    return set;
  }
  const defaultSet = listenerSet(70);

  /* --- bake the hand: 4 frames rising, 4 frames twitching --- */
  const HAND = [
    renderHand(0.3, 0.2, 0), renderHand(0.55, 0.35, 0), renderHand(0.8, 0.6, 0), renderHand(1, 0.85, 0),
    renderHand(1, 0.95, 0.4), renderHand(1, 0.8, -0.3), renderHand(1, 1.0, 0.1), renderHand(1, 0.85, 0.5),
  ];

  /* --- frame selection --- */
  const idx = (phase, n) => clamp(Math.floor(wrap01(phase ?? 0) * n), 0, n - 1);
  const once = (phase, n) => clamp(Math.floor(clamp(phase ?? 0, 0, 1) * n), 0, n - 1);

  function playerFrame(pose) {
    const t = pose.t ?? 0;
    switch (pose.state) {
      case 'walk': return P.walk[idx(pose.phase, COUNTS.walk)];
      case 'hold': return P.hold[idx(pose.phase, COUNTS.walk)];
      case 'flinch': return P.flinch[once(pose.phase, FLINCH_R.length)];
      case 'exit': return P.exit[once(pose.phase, COUNTS.exit)];
      default: {
        const b = 0.5 - 0.5 * Math.cos((TAU * t) / 3.4);    // slow breath
        return P.idle[Math.round(b * (COUNTS.idle - 1))];
      }
    }
  }

  /**
   * Pick the baked frame. Optional pose fields: alert 0..1 (jaw drops, twitches get nervous,
   * a rare peek at the viewer above 0.7), hunting (flat fast crawl, cranked head), peek (force the stare).
   */
  function listenerFrame(pose, set) {
    const t = pose.t ?? 0, alert = clamp(pose.alert ?? 0, 0, 1), hunting = !!pose.hunting;
    const jaw = hunting || alert > 0.75 ? 2 : alert > 0.35 ? 1 : 0;
    switch (pose.state) {
      case 'knock': return set.knock[once(pose.phase, set.knock.length)];
      case 'reach': return set.reach[once(pose.phase, set.reach.length)];
      case 'crawl':
      case 'lunge':
        if (hunting) return set.hunt[staggered(pose.phase, CUM.hunt)];
        return set[pose.state][staggered(pose.phase, CUM[pose.state])];
      case 'retreat': return set.retreat[staggered(pose.phase, CUM.retreat)];
      default: {
        if (pose.peek || (alert > 0.7 && peekAt(t))) return set.peek[jaw];
        const tw = twitchAt(t, hunting || alert > 0.5);
        if (tw >= 0) return set.twitch[jaw][tw];
        return set.listen[jaw][idx(t / 3.8, set.listen[jaw].length)];
      }
    }
  }

  return {
    PLAYER_H,

    /** x = body centre, footY = floor surface (first floor row). */
    drawPlayer(g, x, footY, pose) {
      const fr = playerFrame(pose);
      let dx = 0, dy = 0;
      if (pose.state === 'hold') {                             // held breath: a tiny tremble
        const k = hash32(String(Math.floor((pose.t ?? 0) * 11))) & 7;
        dx = k === 1 ? 1 : k === 2 ? -1 : 0;
        dy = k === 3 ? 1 : 0;
      }
      g.drawImage((pose.facing ?? 1) < 0 ? fr.flip : fr.c, Math.round(x) - POX + dx, Math.round(footY) - 1 - PB + dy);
    },

    /** x = body centre, groundY = crawl ground surface, floorUndersideY = first air row under the boards. */
    drawListener(g, x, groundY, pose, floorUndersideY = groundY - 70) {
      const set = listenerSet(groundY - floorUndersideY);
      const fr = listenerFrame(pose, set);
      const flip = (pose.facing ?? 1) < 0;
      const X = Math.round(x) - LOX, Y = Math.round(groundY) - 1 - fr.base;
      g.drawImage(flip ? fr.flip : fr.c, X, Y);
      const t = pose.t ?? 0;

      // A single pinprick in each sunken socket: dim when calm, amber when alert, red when hunting.
      // It blinks now and then, never while hunting.
      const alert = clamp(pose.alert ?? 0, 0, 1);
      const hunting = !!pose.hunting || pose.state === 'lunge';
      const blink = !hunting && (hash32(String(Math.floor(t * 2.3))) % 9) === 0;
      if (!blink) {
        g.fillStyle = hunting ? C.red4 : alert > 0.6 ? C.red3 : alert > 0.25 ? C.amber2 : C.pale3;
        for (const e of fr.eyes) g.fillRect(X + (flip ? LW - 1 - e[0] : e[0]), Y + e[1], 1, 1);
      }

      // Alert: amber tick marks radiating from the ear.
      if (alert > 0.02) {
        const ex = X + (flip ? LW - 1 - fr.earPix[0] : fr.earPix[0]);
        const ey = Y + fr.earPix[1];
        const n = alert < 0.34 ? 2 : alert < 0.67 ? 3 : 4;
        const angles = [[-2.45, -0.69], [-2.45, -1.57, -0.69], [-2.75, -2.1, -1.04, -0.39]][n - 2];
        const pulse = 0.5 + 0.5 * Math.sin(t * 9);
        const L = 2 + Math.round(alert * 2 + pulse * alert);
        for (const ang of angles) {
          const ca = Math.cos(ang), sa = Math.sin(ang);
          for (let r = 0; r < L; r++) {
            const d = 5 + r;
            g.fillStyle = r === 0 ? C.amber4 : C.amber3;
            g.fillRect(Math.round(ex + ca * d), Math.round(ey + sa * d), 1, 1);
          }
        }
      }
    },

    /** World x of the listener's ear/head for the given pose. */
    listenerHeadX(x, pose) {
      const fr = listenerFrame(pose, defaultSet);
      return x + (pose.facing ?? 1) * (fr.headX + 0.5);
    },

    /** Pale fingers curling up through a board seam at x; floorY = floor surface; t = seconds since it began. */
    drawHand(g, x, floorY, t) {
      const i = t < 0.4 ? Math.floor((Math.max(0, t) / 0.4) * 4) : 4 + (Math.floor((t - 0.4) * 5) % 4);
      const fr = HAND[clamp(i, 0, HAND.length - 1)];
      g.drawImage(fr.c, Math.round(x) - HOX, Math.round(floorY) - 1 - HB);
    },
  };
}
