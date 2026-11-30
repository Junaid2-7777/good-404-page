// 404 — the corridor: side-view stealth walk toward the lit door.
//
// Walk while the transmitter crackles (Morse pulses mask footsteps). Stop when
// it goes quiet: a step in silence creaks a board and the listener in the
// crawlspace crawls toward that spot. Loose boards only stay quiet under a dash.
//
// Awareness: every noise raises the listener's awareness (0..3). From 2 up it is
// HUNTING: fast, wide-eared, and any step in silence near its head is a catch
// that sends you back to your last checkpoint. Stand still in the quiet and it loses you.
// Extras: worn rugs (silent footing), rusty bolts to throw as decoys, and a door
// lock that answers to the first letter of the call sign.
//
// Static art lives in corridor-art.js (baked once). This file owns gameplay
// state, the camera and the per-frame drawing of moving parts only.
//
// Contract (SPEC "corridor.js (F)" + extensions):
//   createCorridor({ signal, timeline, timelineRef, exit, seed, reducedMotion, characters,
//                    audio, notes, marks, announce, onExit, onCaught })
//   → { height, width, resize, update, render, getHud, secretAnswer, setNotes, setTimeline,
//       throwDecoy, keyed, letterTyped }
// Gameplay reads only the `sample` passed to update(); the timeline is kept for reference.

import { C } from './palette.js';
import { makeCanvas, rng, hash32, bayer, clamp, lerp, smooth, ease, px, rect, hexToRgb } from './pixel.js';
import { drawText, CAP_TOP } from './font.js';
import {
  buildCorridorArt, paintChalk, WORLD_W, H, DECK_Y, FLOOR_Y, UNDER_Y, GROUND_Y, BOARD_W,
  LAMPS, DOOR, WIN, SKY, REELS, VU, ACTIVITY, ON_AIR, ANTENNA, ACC,
} from './corridor-art.js';

/* ------------------------------------------------------------------ */
/* tuning                                                              */
/* ------------------------------------------------------------------ */

export const TUNING = {
  wary: 1.3,           // awareness it keeps after catching you (capped by catches so far)
  walk: 60,            // px/s forward (tuned for ~35-40 s crossings by a careful player)
  back: 30,            // px/s when walking back toward the start
  step: 0.36,          // s between footfalls
  firstStep: 0.12,     // s from pressing a key to the first footfall
  // listener movement
  crawl: 26,           // px/s toward a noise while not hunting
  lunge: 70,           // px/s when that noise is close
  lungeRange: 90,      // px: within this distance it lunges
  huntSpeed: 1.4,      // × walk while hunting
  wander: 12,          // px/s drifting back to its patrol spot
  retreat: 16,         // px/s backing off after giving up
  // awareness (0..awareMax): noises raise it, silence lets it fall
  awareMax: 3,
  huntAt: 2,           // aware ≥ this = HUNTING
  noiseCreak: 1,
  noiseLoose: 2,
  noiseDecoy: 0.5,
  noiseRattle: 1,
  awareHold: 2,        // s after the latest noise before awareness decays
  awareDecay: 0.3,     // per second
  listenTime: 2,       // s it listens at the last noise before giving up
  // catching
  catchR: 30,          // px: creak this close to its head = caught (calm)
  catchRAware: 46,     // grows toward this as awareness rises
  catchRHunt: 70,      // while hunting: any step in silence this close
  trackR: 110,         // while hunting it follows even masked steps this close (no catch)
  loudBonus: 8,        // loose boards carry further
  caughtTime: 0.9,     // s before respawn
  caughtTimeReduced: 0.35,
  lampsOut: 0.7,       // s the lamps stay dark after a hunting catch's respawn
  push: 160,           // px between the visitor and the calm listener on respawn
  nearR: 50,           // announce('near') radius
  nearCooldown: 6,     // s between 'near' announcements
  huntCooldown: 4,     // s between 'hunt' announcements
  // props
  pickupR: 7,          // px: walking this close to a bolt picks it up
  throwRange: 130,     // px
  throwTime: 0.62,     // s in the air
  exitDelay: 0.9,      // s from the door opening to onExit()
  introHold: 1.2,      // s the opening shot lingers on the listener
  introGlide: 1.0,     // s to glide back to the visitor
  dreadMin: 12,        // s between ambient omens (seeded in [min, max])
  dreadMax: 20,
  exitDelayReduced: 0.15,
};

const START_X = LAMPS[0];
const CHECKPOINTS = [LAMPS[0], LAMPS[2], LAMPS[3]];   // start lamp, middle lamp, last lamp before the door
const DOOR_TRIGGER = DOOR.x0 - 8;
const MIN_X = 18;
const NOTES_H = 176; // chalk layer: wall + wainscot
const EDGE = 120;    // no loose boards / rugs this close to either end

/* ------------------------------------------------------------------ */
/* seeded layout: loose boards, rugs, decoys                           */
/* ------------------------------------------------------------------ */

/** 3–5 board indices, never in the first/last 120 px, never adjacent, never under a checkpoint. */
export function pickLooseBoards(seed) {
  const R = rng((seed ^ 0x9e3779b9) >>> 0);
  const n = 3 + R.int(0, 2);
  const lo = Math.ceil(EDGE / BOARD_W);
  const hi = Math.floor((WORLD_W - EDGE) / BOARD_W) - 1;
  const banned = new Set();
  for (const cp of CHECKPOINTS) for (const d of [-14, 0, 14]) banned.add(Math.floor((cp + d) / BOARD_W));
  const out = [];
  for (let tries = 0; out.length < n && tries < 400; tries++) {
    const i = R.int(lo, hi);
    if (banned.has(i) || out.some((j) => Math.abs(i - j) < 2)) continue;
    out.push(i);
  }
  return out.sort((a, b) => a - b);
}

/** 1–2 runner rugs, 2–3 boards long, never over a loose board, never in the first/last 120 px. */
export function pickRugs(seed, loose) {
  const R = rng((seed ^ 0x2b79f00d) >>> 0);
  const n = 1 + R.int(0, 1);
  const lo = Math.ceil(EDGE / BOARD_W);
  const hi = Math.floor((WORLD_W - EDGE) / BOARD_W) - 1;
  const out = [];
  for (let tries = 0; out.length < n && tries < 400; tries++) {
    const len = 2 + R.int(0, 1);
    const i = R.int(lo, hi - len + 1);
    const boards = Array.from({ length: len }, (_, k) => i + k);
    if (boards.some((b) => loose.includes(b))) continue;
    if (out.some((r) => i < r.i + r.n + 2 && r.i < i + len + 2)) continue; // keep rugs apart
    out.push({ i, n: len, x0: i * BOARD_W, x1: (i + len) * BOARD_W });
  }
  return out.sort((a, b) => a.i - b.i);
}

/** 2–3 rusty bolts, one per stretch of the corridor, never on a loose board. */
export function pickDecoys(seed, loose) {
  const R = rng((seed ^ 0xdec0b017) >>> 0);
  const spans = [[150, 400], [430, 700], [730, 990]];
  if (R.chance(0.5)) spans.splice(1 + R.int(0, 1), 1); // 2 or 3 bolts
  const out = [];
  for (const [a, b] of spans) {
    for (let tries = 0; tries < 50; tries++) {
      const x = R.int(a, b);
      if (loose.includes(Math.floor(x / BOARD_W)) || x % BOARD_W < 3 || x % BOARD_W > BOARD_W - 4) continue;
      out.push({ x, taken: false });
      break;
    }
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* factory                                                             */
/* ------------------------------------------------------------------ */

export function createCorridor(opts = {}) {
  const exit = opts.exit || { label: 'Home', path: '/' };
  const seed = (opts.seed >>> 0) || hash32('/');
  const chars = opts.characters;
  const audio = opts.audio || null;
  const announce = typeof opts.announce === 'function' ? opts.announce : () => {};
  const onExit = typeof opts.onExit === 'function' ? opts.onExit : () => {};
  const onCaught = typeof opts.onCaught === 'function' ? opts.onCaught : () => {};
  const reduced = () => (typeof opts.reducedMotion === 'function' ? !!opts.reducedMotion() : !!opts.reducedMotion);
  const sfx = (name, ...args) => { if (audio && typeof audio[name] === 'function') audio[name](...args); };
  const headX = (x, pose) => (chars && chars.listenerHeadX ? chars.listenerHeadX(x, pose) : x + pose.facing * 20);

  // the app may hand us the timeline directly, as a ref object or as a getter
  let timeline = opts.timeline || null;
  const currentTimeline = () => timeline
    || (typeof opts.timelineRef === 'function' ? opts.timelineRef() : opts.timelineRef && opts.timelineRef.current) || null;

  const looseIdx = pickLooseBoards(seed);
  const looseSet = new Set(looseIdx);
  const rugs = pickRugs(seed, looseIdx);
  const decoys = pickDecoys(seed, looseIdx);
  const art = buildCorridorArt({ exit, loose: looseIdx, rugs });
  const marks = Array.isArray(opts.marks) ? opts.marks : [];
  let chalk = paintChalk(opts.notes || [], marks);

  // the door lock answers to the first letter of the call sign
  const first = (opts.signal && opts.signal.letters && opts.signal.letters[0])
    || (timeline && timeline.letters && timeline.letters[0]) || null;
  const lock = first && first.code
    ? { letter: String(first.ch || '?').toUpperCase(), code: first.code, entered: '', open: false, announced: false, wrongT: 0, wrong: '' }
    : null;

  let width = 480;
  const fx = rng(seed ^ 0x51f7); // cosmetic randomness (dust etc.)

  /* ---------------- state ---------------- */
  let time = 0;
  let camX = 0;
  let last = null;               // last signal sample
  let caughtCount = 0;
  let reached = new Set();       // checkpoint indices already announced
  let checkpoint = CHECKPOINTS[0];
  let looseAnnounced = false, rugAnnounced = false;
  let nearFlag = false, lastNear = -99, lastHunt = -99;

  const player = {
    x: START_X, facing: 1, lastDir: 1, walking: false, phase: 0, stepTimer: 0, stoppedFor: 99, state: 'idle',
  };
  const L = {
    x: WORLD_W / 3 - 20, facing: 1, state: 'listen', phase: 0, alert: 0,
    target: null, listenT: 0, searching: false, retreatT: 0, patrol: WORLD_W / 3 - 20, speed: 0, crawlSent: -1,
    aware: 0, lastNoise: -99,
  };
  let caught = null;             // { t, x, hunted }
  let exiting = null;            // { t, fired }
  let sos = null;                // { t, pulses, i }
  let prevBelowOn = false;
  let carried = 0;               // bolts in the visitor's pocket
  const thrown = [];             // bolts in flight / dropping through a seam
  let rattle = 0;                // door rattle timer

  const dips = new Map();        // board index → seconds left (creak dip)
  const jolts = new Map();       // board index → seconds left (knock from below)
  const dust = [];               // { x, y, vx, vy, life, col, g }
  let shake = 0;

  const lampLv = LAMPS.map(() => 0.6);
  const lampDip = LAMPS.map(() => 0);
  let lampsOut = 0;              // > 0: lamps dead (after a hunting catch)
  let reelAngle = 0, reelSpeed = 0;
  const vu = VU.map(() => 0);
  let doorOpen = 0;
  let vig = 0;                   // encroaching-dark vignette level 0..1
  const spillCache = [];

  // dread: small seeded omens far from the visitor (cosmetic only)
  const dreadR = rng((seed ^ 0xd7ead) >>> 0);
  let dreadNext = TUNING.dreadMin + dreadR() * (TUNING.dreadMax - TUNING.dreadMin);
  let dread = null;              // { kind: 'fingers'|'press', x, i, t, T }
  let trickle = 0;               // dust trickling from the boards above the listener
  let bowTick = 0;               // the plank under the visitor ticking while it listens right below
  // opening shot: start on the listener, then glide to the visitor (skipped by input / reduced motion)
  let intro = reduced() ? null : { t: 0, turned: false };

  /* ---------------- helpers ---------------- */
  const hunting = () => L.aware >= TUNING.huntAt && !exiting;
  const listenerPose = () => ({ state: L.state, phase: L.phase, facing: L.facing, alert: L.alert, hunting: hunting(), t: time });
  const lHead = () => headX(L.x, listenerPose());
  const boardAt = (x) => Math.floor(x / BOARD_W);
  const onRug = (x) => rugs.some((r) => x >= r.x0 && x < r.x1);
  const atDoor = () => player.x >= DOOR_TRIGGER - 0.5;

  function puff(x, n, up) {
    for (let i = 0; i < n; i++) {
      const below = !up || i % 2 === 1;
      dust.push({
        x: x + fx.range(-9, 9), y: below ? UNDER_Y + 1 : FLOOR_Y - 1,
        vx: fx.range(-8, 8), vy: below ? fx.range(4, 22) : fx.range(-18, -4),
        life: fx.range(0.5, 1.3), g: below ? 40 : 30,
        col: fx.pick(below ? [C.umber2, C.umber3, C.tan] : [C.umber3, C.tan, C.sand]),
      });
    }
  }

  /** Turn the listener without its head jumping (the body swings around the ear). */
  function face(dir) {
    if (dir === L.facing || !dir) return;
    const before = lHead();
    L.facing = dir;
    L.x += before - lHead();
  }

  function setListenerHead(x) { L.x += x - lHead(); }

  /** Something made a sound at x: awareness rises and the listener goes there. */
  function noise(x, amount) {
    const was = L.aware;
    L.aware = Math.min(TUNING.awareMax, L.aware + amount);
    L.lastNoise = time;
    if (was < TUNING.huntAt && L.aware >= TUNING.huntAt && time - lastHunt > TUNING.huntCooldown) {
      lastHunt = time;
      announce('hunt');
    }
    if (sos) return;
    L.target = x; L.listenT = 0; L.searching = false; L.retreatT = 0;
  }

  /* ---------------- footfalls ---------------- */
  function footfall(sample) {
    const x = player.x;
    if (onRug(x)) { sfx('footstep', true); return; }          // rugs swallow every step
    if (looseSet.has(boardAt(x))) {
      if (sample.masked && sample.maskKind === 'dash') { sfx('footstep', true); return; }
      creak(x, true);
      return;
    }
    if (sample.masked) {
      sfx('footstep', true);
      // a hunting listener close by still follows the faint steps (it cannot catch on them);
      // stand still, or walk on a rug, and it loses you
      if (hunting() && !caught && !sos && Math.abs(lHead() - x) < TUNING.trackR) { L.target = x; L.lastNoise = time; L.listenT = 0; L.searching = false; }
      return;
    }
    creak(x, false);
  }

  /** Catch radius for a creak right now: grows with awareness, widest while hunting. */
  function catchRadius(loud) {
    const r = hunting() ? TUNING.catchRHunt : lerp(TUNING.catchR, TUNING.catchRAware, clamp(L.aware / TUNING.huntAt, 0, 1));
    return r + (loud ? TUNING.loudBonus : 0);
  }

  function creak(x, loud) {
    sfx('creak', loud);
    announce('creak', { x, loud });
    dips.set(boardAt(x), 0.24);
    puff(x, loud ? 12 : 7, true);
    if (loud && !reduced()) shake = 0.28;
    if (!caught && Math.abs(lHead() - x) <= catchRadius(loud) && L.retreatT <= 0) { getCaught(x); return; }
    noise(x, loud ? TUNING.noiseLoose : TUNING.noiseCreak);
  }

  function getCaught(x) {
    const hunted = hunting();
    caught = { t: 0, x, hunted };
    caughtCount++;
    face(Math.sign(x - lHead()) || L.facing);
    setListenerHead(x + -L.facing * 4);
    L.state = 'reach'; L.target = null; L.alert = 1;
    player.state = 'flinch'; player.walking = false;
    sfx('caught');
    sfx('crawl', 0); L.crawlSent = 0;
    if (!reduced()) shake = 0.35;
    // a catch while hunting: the lamps die for a moment before you wake at your checkpoint
    if (hunted) lampsOut = (reduced() ? TUNING.caughtTimeReduced : TUNING.caughtTime) + TUNING.lampsOut;
    onCaught(caughtCount, x);
    announce('caught', { count: caughtCount, hunted });
  }

  function respawn() {
    caught = null;
    // Every catch wakes you at the last checkpoint you reached.
    player.x = checkpoint; player.facing = 1; player.lastDir = 1; player.walking = false; player.state = 'idle'; player.stoppedFor = 99;
    let hx = checkpoint + TUNING.push;
    if (hx > DOOR.x0 - 30) hx = checkpoint - TUNING.push;
    L.facing = hx > checkpoint ? 1 : -1;
    setListenerHead(hx);
    // It remembers you: still wary after a catch, so the next careless creak sets it hunting.
    L.patrol = L.x; L.target = null; L.alert = 0; L.aware = Math.min(caughtCount, TUNING.wary); L.listenT = 1.5; L.searching = false;
    L.retreatT = 0.9; L.state = 'retreat';
    dust.length = 0;
    thrown.length = 0;
    if (lock) lock.entered = '';
    snapCamera();
  }

  /* ---------------- decoys ---------------- */
  /** Flick a bolt ~130 px in the facing direction (backward if the last move was back). */
  function throwDecoy() {
    skipIntro();
    if (!carried || caught || exiting || sos) return false;
    carried--;
    const dir = player.lastDir || 1;
    const x0 = player.x + dir * 6;
    const x1 = clamp(player.x + dir * TUNING.throwRange, 16, WORLD_W - 16);
    thrown.push({ x0, x1, t: 0, landed: false });
    sfx('whoosh');
    announce('thrown', { x: x1, count: carried });
    return true;
  }

  function updateDecoys(dt) {
    if (!caught && !exiting) {
      for (const d of decoys) {
        if (d.taken || Math.abs(player.x - d.x) > TUNING.pickupR) continue;
        d.taken = true;
        carried++;
        announce('pickup', { count: carried });
      }
    }
    for (let i = thrown.length - 1; i >= 0; i--) {
      const b = thrown[i];
      b.t += dt;
      if (!b.landed && b.t >= TUNING.throwTime) {
        b.landed = true;
        sfx('clink');
        dips.set(boardAt(b.x1), 0.12);
        for (let k = 0; k < 4; k++) dust.push({ x: b.x1 + fx.range(-4, 4), y: FLOOR_Y - 1, vx: fx.range(-10, 10), vy: fx.range(-14, -4), life: fx.range(0.3, 0.7), g: 40, col: fx.pick([C.umber3, C.tan]) });
        noise(b.x1, TUNING.noiseDecoy); // a lure: it goes there, but this never catches anyone
      }
      if (b.t > TUNING.throwTime + 0.6) thrown.splice(i, 1);
    }
  }

  /* ---------------- the door lock ---------------- */
  const lockActive = () => !!(lock && !lock.open && atDoor() && !caught && !exiting);

  function openDoor() {
    exiting = { t: 0, fired: false };
    player.state = 'exit'; player.facing = 1; player.walking = false;
    sfx('door');
    sfx('crawl', 0);
    announce('door', { label: exit.label, path: exit.path });
  }

  function unlock() {
    lock.open = true;
    lock.entered = lock.code;
    sfx('lock', 'open');
    announce('lockOpen', { letter: lock.letter, code: lock.code });
    openDoor();
  }

  function rattleDoor(bad) {
    sfx('lock', 'wrong');
    announce('lockWrong', { letter: lock.letter, code: lock.code });
    lock.wrong = bad; lock.wrongT = 0.6; lock.entered = '';
    rattle = 0.35;
    noise(DOOR.cx - 10, TUNING.noiseRattle); // the handle rattles: it heard that
  }

  /** A Morse symbol from the telegraph key ('.' or '-'). Returns true if the lock took it. */
  function keyed(symbol) {
    skipIntro();
    if (!lockActive()) return false;
    const sym = symbol === '-' || symbol === 'dash' ? '-' : '.';
    const next = lock.entered + sym;
    if (!lock.code.startsWith(next)) { rattleDoor(next); return true; }
    lock.entered = next;
    sfx('lock', 'click');
    if (next === lock.code) unlock();
    return true;
  }

  /** A typed letter (accessible alternative to keying the code). */
  function letterTyped(ch) {
    skipIntro();
    if (!lockActive()) return false;
    if (String(ch).toUpperCase() === lock.letter) unlock();
    else rattleDoor(String(ch).toUpperCase());
    return true;
  }

  /* ---------------- secret: knock SOS back ---------------- */
  function secretAnswer() {
    if (exiting) return;
    const u = 0.15;
    const pulses = [];
    let t = 0.35;
    '...---...'.split('').forEach((s, i) => {
      const len = s === '-' ? 3 * u : u;
      pulses.push({ t0: t, t1: t + len, kind: s === '-' ? 'dash' : 'dot' });
      t += len + (i === 2 || i === 5 ? 3 * u : u);
    });
    sos = { t: 0, pulses, i: 0, end: t + 0.9 };
    L.target = null; L.listenT = 0; L.searching = false;
  }

  /* ---------------- update ---------------- */
  function update(dt, sample, input = {}) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    time += dt;
    const s = sample || { masked: false, on: false, level: 0, maskKind: null, source: null };
    last = s;
    const rm = reduced();

    if (!reached.has(0)) { reached.add(0); announce('checkpoint', { index: 0 }); }

    // --- opening shot: any input skips it; movement waits until it is over ---
    if (intro) {
      if (rm || exiting || caught) intro = null;
      else if (input.left || input.right) { skipIntro(); input = {}; }
      else {
        intro.t += dt;
        if (!intro.turned && intro.t > TUNING.introHold * 0.55) {
          // it slowly turns its head toward the visitor
          intro.turned = true;
          face(Math.sign(player.x - lHead()) || -1);
          L.patrol = L.x;
        }
        if (intro.t >= TUNING.introHold + TUNING.introGlide) intro = null;
        else input = {};
      }
    }

    // --- player ---
    if (exiting) {
      exiting.t += dt;
      doorOpen = rm ? 1 : Math.min(1, doorOpen + dt / 0.55);
      if (!exiting.fired && exiting.t >= (rm ? TUNING.exitDelayReduced : TUNING.exitDelay)) { exiting.fired = true; onExit(); }
    } else if (caught) {
      caught.t += dt;
      if (caught.t >= (rm ? TUNING.caughtTimeReduced : TUNING.caughtTime)) respawn();
    } else {
      let dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir > 0 && atDoor()) dir = 0; // at the lock: pressing on only leans on the door
      if (dir) {
        if (!player.walking || player.facing !== dir) {
          player.walking = true;
          player.facing = dir;
          player.stepTimer = TUNING.firstStep;
          player.phase = 0.5 - TUNING.firstStep / (2 * TUNING.step);
        }
        player.lastDir = dir;
        const v = dir > 0 ? TUNING.walk : TUNING.back;
        player.x = clamp(player.x + dir * v * dt, MIN_X, DOOR_TRIGGER);
        player.phase = (player.phase + dt / (2 * TUNING.step)) % 1;
        player.stepTimer -= dt;
        if (player.stepTimer <= 0) { player.stepTimer += TUNING.step; footfall(s); }
        player.stoppedFor = 0;
      } else {
        if (player.walking) player.stoppedFor = 0;
        player.walking = false;
        player.stoppedFor += dt;
      }
      if (!caught) {
        const danger = !s.masked && L.alert > 0.3;
        player.state = player.walking ? 'walk' : atDoor() ? 'exit' : (player.stoppedFor < 0.7 || danger ? 'hold' : 'idle');
      }

      // checkpoints, loose/rug hints, the door
      CHECKPOINTS.forEach((cp, i) => {
        if (!reached.has(i) && player.x >= cp) { reached.add(i); checkpoint = cp; announce('checkpoint', { index: i }); if (i >= 1) L.patrol = Math.max(L.patrol, Math.min(cp + 220, DOOR.x0 - 60)); }
      });
      if (!looseAnnounced) {
        for (const i of looseIdx) {
          const d = i * BOARD_W + BOARD_W / 2 - player.x;
          if (d > -12 && d < 44) { looseAnnounced = true; announce('loose'); break; }
        }
      }
      if (!rugAnnounced && onRug(player.x)) { rugAnnounced = true; announce('rug'); }
      if (!caught && atDoor()) {
        if (!lock) openDoor();
        else if (!lock.announced) { lock.announced = true; announce('lock', { letter: lock.letter, code: lock.code }); }
      }
    }
    if (exiting) player.state = 'exit';
    if (lock && lock.wrongT > 0) lock.wrongT -= dt;
    rattle = Math.max(0, rattle - dt);

    updateDecoys(dt);
    updateListener(dt, s, rm);
    updateWorld(dt, s, rm);
    updateCamera(dt);
  }

  function updateListener(dt, s, rm) {
    let speed = 0;
    const belowOn = !!(s.on && s.source === 'below');

    if (caught) {
      L.state = 'reach';
      L.phase = clamp(caught.t / 0.4, 0, 1);
    } else if (sos) {
      sos.t += dt;
      const p = sos.pulses[sos.i];
      if (p && sos.t >= p.t0) {
        if (!p.started) { p.started = true; sfx('knock', p.kind); knockFx(); }
        if (sos.t >= p.t1) sos.i++;
      }
      const cur = sos.pulses.find((q) => sos.t >= q.t0 && sos.t < q.t1);
      L.state = 'knock';
      L.phase = cur ? (sos.t - cur.t0) / (cur.t1 - cur.t0) : 0;
      L.alert = Math.max(0, L.alert - dt);
      if (sos.t >= sos.end) { sos = null; L.state = 'listen'; L.alert = 0; L.aware = 0; L.listenT = 2; L.target = null; }
    } else if (belowOn && !hunting()) {
      // the answering letters are knocked from down here: stop and rap the boards (not while hunting)
      if (!prevBelowOn) knockFx();
      L.state = 'knock';
      L.phase = (L.phase + dt * 3) % 1;
    } else if (L.retreatT > 0) {
      // backing off, away from the visitor
      L.retreatT -= dt;
      L.state = 'retreat';
      L.x += Math.sign(L.x - player.x || 1) * TUNING.retreat * dt;
      L.phase = (L.phase + dt * 0.8) % 1;
      speed = TUNING.retreat;
    } else if (L.target !== null) {
      const d = L.target - lHead();
      if (Math.abs(d) < 2) {
        // reached the last noise: listen, then give up if nothing else is heard
        L.target = null; L.listenT = TUNING.listenTime; L.searching = true; L.state = 'listen';
      } else {
        face(Math.sign(d));
        const close = Math.abs(d) < TUNING.lungeRange;
        speed = hunting() ? TUNING.walk * TUNING.huntSpeed : close ? TUNING.lunge : TUNING.crawl;
        L.x += Math.sign(d) * Math.min(Math.abs(d), speed * dt);
        L.state = close || hunting() ? 'lunge' : 'crawl';
        L.phase = (L.phase + dt * speed / 34) % 1;
      }
    } else if (L.listenT > 0) {
      L.listenT -= dt;
      L.state = 'listen';
      L.phase = (L.phase + dt * 0.5) % 1;
      if (L.listenT <= 0 && L.searching) {
        // heard nothing: it loses the trail and backs off
        L.searching = false;
        L.aware = Math.min(L.aware, TUNING.huntAt - 1);
        L.retreatT = 1.2;
      }
    } else {
      // idle: drift back to the patrol spot; if the visitor got far past, shadow them
      if (player.x - L.x > 240 && !exiting) L.patrol = clamp(player.x + 110, 60, DOOR.x0 - 60);
      const d = L.patrol - L.x;
      if (Math.abs(d) > 3) {
        face(Math.sign(d));
        speed = TUNING.wander;
        L.x += Math.sign(d) * Math.min(Math.abs(d), speed * dt);
        L.state = 'crawl';
        L.phase = (L.phase + dt * speed / 34) % 1;
      } else {
        L.state = 'listen';
        L.phase = (L.phase + dt * 0.5) % 1;
      }
    }
    prevBelowOn = belowOn;
    if (time - L.lastNoise > TUNING.awareHold) L.aware = Math.max(0, L.aware - TUNING.awareDecay * dt);
    L.x = clamp(L.x, 30, WORLD_W - 30);

    // alert (ear ticks, eye glint): full while hunting, else rises in the quiet near the visitor
    const dist = Math.abs(lHead() - player.x);
    if (!caught && !sos) {
      let want = !s.masked && dist < 140 && !exiting ? smooth(1 - dist / 140) : L.target !== null ? 0.35 : 0;
      if (hunting()) want = 1;
      L.alert += (want - L.alert) * Math.min(1, dt * (want > L.alert ? 4 : 1.5));
      // proximity announcement (rate-limited, with hysteresis)
      if (dist < TUNING.nearR && !nearFlag && time - lastNear > TUNING.nearCooldown && !exiting) {
        nearFlag = true; lastNear = time; announce('near');
      } else if (dist > TUNING.nearR + 30) nearFlag = false;
    }

    // danger vignette: awareness, plus closeness while it is quiet
    const quietNear = !s.masked && !exiting && dist < 140 ? smooth(1 - dist / 140) * 0.55 : 0;
    const want = caught ? 1 : Math.max(hunting() ? 0.75 + 0.25 * clamp(L.aware - TUNING.huntAt, 0, 1) : (L.aware / TUNING.awareMax) * 0.6, quietNear);
    vig += (want - vig) * Math.min(1, dt * 3);

    // crawl scrape level for audio
    const lvl = Math.round(clamp(speed / TUNING.lunge, 0, 1) * 20) / 20;
    if (lvl !== L.crawlSent) { L.crawlSent = lvl; sfx('crawl', lvl); }
    L.speed = speed;
  }

  function knockFx() {
    const hx = lHead();
    jolts.set(boardAt(hx), 0.12);
    for (let i = 0; i < 5; i++) {
      dust.push({ x: hx + fx.range(-10, 10), y: UNDER_Y + 1, vx: fx.range(-3, 3), vy: fx.range(2, 12), life: fx.range(0.6, 1.4), g: 30, col: fx.pick([C.umber2, C.umber3, C.tan]) });
    }
  }

  function updateWorld(dt, s, rm) {
    for (const m of [dips, jolts]) for (const [k, v] of m) { if (v - dt <= 0) m.delete(k); else m.set(k, v - dt); }
    for (let i = dust.length - 1; i >= 0; i--) {
      const d = dust[i];
      d.life -= dt; d.vy += d.g * dt; d.x += d.vx * dt; d.y += d.vy * dt;
      if (d.life <= 0 || d.y > GROUND_Y + 4) dust.splice(i, 1);
    }
    if (dust.length > 140) dust.splice(0, dust.length - 140);
    shake = Math.max(0, shake - dt);
    if (rm) shake = 0;
    lampsOut = Math.max(0, lampsOut - dt);

    // lamps: brighten with the signal level, occasional dip while quiet
    const hunt = hunting();
    for (let i = 0; i < LAMPS.length; i++) {
      if (rm) { lampLv[i] = hunt ? 0.56 : 0.75; continue; } // dimmer while it hunts, never flickering
      if (lampDip[i] > 0) lampDip[i] -= dt;
      else if ((!s.masked && fx() < dt * 0.25) || (hunt && fx() < dt * 2.4)) lampDip[i] = fx.range(0.05, hunt ? 0.2 : 0.14);
      // while it hunts the lamps sag and stutter (a dip drops below 0.4 = briefly out)
      const target = (lampDip[i] > 0 ? (hunt ? 0.3 : 0.42) : (hunt ? 0.48 : 0.55)) + (hunt ? 0.25 : 0.45) * (s.level || 0);
      const k = target > lampLv[i] ? 16 : 4;
      lampLv[i] += (target - lampLv[i]) * Math.min(1, dt * k);
    }
    // dust trickles from the boards above wherever it is, more as it grows aware
    if (!rm && !caught && L.aware > 0.4) {
      trickle -= dt;
      if (trickle <= 0) {
        trickle = fx.range(0.06, 0.22) * (TUNING.awareMax / (L.aware + 0.5));
        dust.push({ x: lHead() + fx.range(-14, 14), y: UNDER_Y + 1, vx: fx.range(-1, 1), vy: fx.range(2, 8), life: fx.range(1, 1.8), g: 34, col: fx.pick([C.umber2, C.umber3, C.tan]) });
      }
    }
    // directly beneath the visitor in the silence: the plank bows and ticks
    if (bowing() && !rm) {
      bowTick -= dt;
      if (bowTick <= 0) {
        bowTick = 0.45;
        sfx('tick');
        dust.push({ x: Math.floor(player.x / BOARD_W) * BOARD_W + fx.int(0, 1) * BOARD_W, y: UNDER_Y + 1, vx: 0, vy: 4, life: 1, g: 30, col: C.tan });
      }
    } else bowTick = 0;
    updateDread(dt, rm);

    // reels spin while the transmitter keys; needles follow the level
    const spinning = s.on || (s.masked && s.source === 'radio');
    reelSpeed += ((spinning ? 16 : 0) - reelSpeed) * Math.min(1, dt * (spinning ? 8 : 2.5));
    reelAngle = (reelAngle + reelSpeed * dt) % 8;
    VU.forEach((_, i) => {
      const target = clamp((s.level || 0) * (i ? 0.8 : 1) + (s.on && !rm ? fx.range(-0.06, 0.06) : 0), 0, 1);
      vu[i] += (target - vu[i]) * Math.min(1, dt * (target > vu[i] ? 22 : 6));
    });
  }

  function camTarget() {
    const look = player.walking ? player.facing * 26 : 0;
    return clamp(player.x - width * 0.4 + look, 0, WORLD_W - width);
  }
  function snapCamera() { camX = camTarget(); }
  function updateCamera(dt) {
    if (intro) {
      // hold on the listener, then ease back to the visitor
      const onIt = clamp(lHead() - width * 0.5, 0, WORLD_W - width);
      const u = ease.inOutCubic(clamp((intro.t - TUNING.introHold) / TUNING.introGlide, 0, 1));
      camX = lerp(onIt, camTarget(), u);
      return;
    }
    camX += (camTarget() - camX) * Math.min(1, dt * 3.2);
    camX = clamp(camX, 0, WORLD_W - width);
  }

  /** Cut the opening shot short (any input does this). */
  function skipIntro() {
    if (!intro) return;
    intro = null;
    snapCamera();
  }

  /** It is right under the visitor and the station is quiet. */
  function bowing() {
    const s = last;
    return !!(s && !s.masked && !caught && !exiting && !intro && Math.abs(lHead() - player.x) < 16);
  }

  /** Every 12–20 s (seeded) something small happens far from the visitor. Cosmetic only. */
  function updateDread(dt, rm) {
    if (dread) { dread.t += dt; if (dread.t >= dread.T) dread = null; return; }
    if (caught || exiting || intro || sos) return;
    dreadNext -= dt;
    if (dreadNext > 0) return;
    dreadNext = TUNING.dreadMin + dreadR() * (TUNING.dreadMax - TUNING.dreadMin);
    const cx = Math.round(camX), dir = player.lastDir || 1;
    const spot = (sign) => clamp(player.x + sign * (150 + dreadR() * 110), cx + 18, cx + width - 18);
    let x = spot(dir);
    if (Math.abs(x - player.x) < 120) x = spot(-dir);
    if (Math.abs(x - player.x) < 120) { dreadNext = 3; return; } // nowhere far enough on screen: soon
    let i = Math.round(x / BOARD_W);
    if (looseSet.has(i) || looseSet.has(i - 1)) i += 2;
    const kind = dreadR() < 0.5 ? 'fingers' : 'press';
    dread = { kind, i, x: i * BOARD_W, t: 0, T: kind === 'fingers' ? 3 : 1.6 };
    if (kind === 'press' && !rm) for (let k = 0; k < 3; k++) dust.push({ x: dread.x + fx.range(2, 22), y: UNDER_Y + 1, vx: 0, vy: fx.range(2, 6), life: 1.2, g: 30, col: C.umber3 });
  }

  /* ---------------- render caches ---------------- */
  function bulbColor(f) { return [C.amber3, C.amber4, C.amber5, C.bone][f]; }
  function lampFrame(i) { return clamp(Math.round(((lampLv[i] - 0.45) / 0.55) * 3), 0, 3); }

  function getSpill(level) {
    if (spillCache[level]) return spillCache[level];
    const w = 150, h = 16;
    const { c, g } = makeCanvas(w, h);
    const k = level / 4;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const wx = DOOR.cx - w / 2 + x, wy = DECK_Y - 2 + y;
        const dx = (wx - DOOR.cx) / (24 + 46 * k), dy = (wy - FLOOR_Y + 2) / 7;
        const d = Math.hypot(dx, dy);
        if (d >= 1) continue;
        const a = (1 - d) * (0.25 + 0.75 * k);
        const b = bayer(wx, wy);
        if (b < a) px(g, x, y, a > 0.6 && b < a - 0.35 ? C.amber3 : a > 0.3 ? C.amber2 : C.amber1);
      }
    }
    spillCache[level] = c;
    return c;
  }

  let doorLight = null;
  function getDoorLight() {
    if (doorLight) return doorLight;
    const w = DOOR.x1 - DOOR.x0, h = DOOR.bottom - DOOR.top + 2;
    const { c, g } = makeCanvas(w, h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const d = Math.hypot((x - w * 0.5) / (w * 0.6), (y - h * 0.62) / (h * 0.7));
      const b = bayer(x, y);
      px(g, x, y, d < 0.45 ? (b < 0.6 ? C.bone : C.amber5) : d < 0.8 ? (b < 0.5 ? C.amber5 : C.amber4) : b < 0.5 ? C.amber4 : C.amber3);
    }
    doorLight = c;
    return c;
  }

  /**
   * Encroaching darkness at the scene edges, 5 strengths, built per width: dithered
   * void that creeps inward as awareness rises, with a faint red fringe at its
   * inner edge in the strongest (hunting) frames.
   */
  let vigFrames = null;
  function buildVignette(w) {
    const dk = hexToRgb(C.void), mid = hexToRgb(ACC.violet0), r0 = hexToRgb(C.red0); // cool indigo where the dark thins
    vigFrames = { w, frames: [null] };
    for (let k = 1; k <= 5; k++) {
      const lv = k / 5;
      const { c, g } = makeCanvas(w, H);
      const img = g.createImageData(w, H);
      const d = img.data;
      const m = 20 + 70 * lv;
      for (let y = 0; y < H; y++) {
        const ey = Math.max(0, 1 - Math.min(y, H - 1 - y) / (m * 0.7));
        for (let x = 0; x < w; x++) {
          const ex = Math.max(0, 1 - Math.min(x, w - 1 - x) / m);
          const v = Math.max(ex, ey);
          if (v <= 0) continue;
          const a = Math.pow(v, 1.6) * (0.3 + 0.65 * lv);
          const b = bayer(x, y);
          let col = null;
          if (b < a) col = v > 0.55 ? dk : mid;
          else if (lv >= 0.6 && v > 0.15 && v < 0.5 && b < a + 0.12) col = r0; // red fringe where the dark begins
          if (!col) continue;
          const o = (y * w + x) * 4;
          d[o] = col[0]; d[o + 1] = col[1]; d[o + 2] = col[2]; d[o + 3] = 255;
        }
      }
      g.putImageData(img, 0, 0);
      vigFrames.frames.push(c);
    }
  }

  /* ---------------- render ---------------- */
  function render(g) {
    const W = width;
    const cx = Math.round(camX);
    const rm = reduced();
    const vis = (x0, x1) => x1 >= cx && x0 <= cx + W;
    g.save();
    g.imageSmoothingEnabled = false;
    g.fillStyle = C.void;
    g.fillRect(0, 0, W, H);
    if (shake > 0 && !rm) {
      const a = shake > 0.15 ? 2 : 1;
      g.translate(Math.round(fx.range(-a, a)), Math.round(fx.range(-a, a)));
    }
    const s = last || { on: false, level: 0, masked: false, source: null };

    // 1. night sky through the window (parallax); the mast light blinks (steady with reduced motion)
    if (vis(WIN.x0, WIN.x1)) {
      const ww = WIN.x1 - WIN.x0;
      const src = clamp(Math.round(SKY.w - ww - SKY.parallax * camX), 0, SKY.w - ww);
      g.drawImage(art.sky, src, 0, ww, SKY.h, WIN.x0 - cx, WIN.y0, ww, SKY.h);
      const mx = SKY.mastX - src;
      if (mx >= 1 && mx < ww - 1 && (rm || (time % 2.4) < 0.5)) {
        rect(g, WIN.x0 - cx + mx - 1, WIN.y0 + SKY.mastY - 1, 3, 3, C.red1);
        px(g, WIN.x0 - cx + mx, WIN.y0 + SKY.mastY, C.red4);
      }
    }

    // 2. baked world
    g.drawImage(art.world, cx, 0, W, H, 0, 0, W, H);

    // 3. lamp cones (dithered lit overlays) + bulbs; dead for a moment after a hunting catch
    const dead = lampsOut > 0 && (rm || lampsOut > 0.35 || fx() < 0.5);
    art.cones.forEach((cone, i) => {
      if (!vis(cone.x, cone.x + 150)) return;
      const bx = cone.lx - cx;
      if (dead || lampLv[i] < 0.4) { rect(g, bx - 2, 43, 5, 2, C.umber1); return; } // out (stutter)
      const f = lampFrame(i);
      g.drawImage(cone.frames[f], cone.x - cx, cone.y);
      rect(g, bx - 2, 43, 5, 2, bulbColor(f));
      px(g, bx, 45, f >= 2 ? C.bone : C.amber4);
    });

    // 4. chalk notes (guestbook) + marks
    g.drawImage(chalk, cx, 0, W, NOTES_H, 0, 0, W, NOTES_H);

    // 5. live props
    const radio = s.masked && s.source === 'radio';
    if (vis(ON_AIR.x, ON_AIR.x + ON_AIR.w) && radio) g.drawImage(art.onAir, ON_AIR.x - cx, ON_AIR.y);
    if (vis(REELS[0].x - 12, REELS[1].x + 12)) {
      const f = Math.floor(reelAngle) % 8;
      g.drawImage(art.reelFrames[0][f], REELS[0].x - 12 - cx, REELS[0].y - 12);
      g.drawImage(art.reelFrames[1][(f + 3) % 8], REELS[1].x - 12 - cx, REELS[1].y - 12);
    }
    if (vis(VU[0].x, VU[1].x + 18)) {
      VU.forEach((m, i) => {
        const a = -Math.PI / 2 - 0.9 + vu[i] * 1.8;
        const ox = m.x + 9 - cx, oy = m.y + 11;
        for (let r = 2; r <= 9; r++) px(g, Math.round(ox + Math.cos(a) * r), Math.round(oy + Math.sin(a) * r), ACC.teal3); // phosphor needle
      });
      if (s.on && s.source === 'radio') {
        rect(g, ACTIVITY.x - cx, ACTIVITY.y, 4, 4, C.amber4);
        rect(g, ACTIVITY.x + 1 - cx, ACTIVITY.y + 1, 2, 2, C.amber5);
      }
    }
    if (vis(ANTENNA.x - 12, ANTENNA.x + 12) && (rm || (time % 1.6) < 0.8)) {
      const ax = ANTENNA.x - cx, ay = ANTENNA.y - 1;
      rect(g, ax - 1, ay - 1, 3, 3, C.red3); px(g, ax, ay, C.red4);
      for (const [r, col] of [[5, C.red2], [8, C.red1]]) {
        for (let k = -2; k <= 2; k++) {
          const a = k * 0.32;
          px(g, Math.round(ax + Math.cos(a) * r), Math.round(ay + Math.sin(a) * r), col);
          px(g, Math.round(ax - Math.cos(a) * r), Math.round(ay + Math.sin(a) * r), col);
        }
      }
    }

    // 6. floorboards that move: creak dips, knocks from below, loose boards
    for (const [i] of dips) drawBoardShift(g, i, cx, 1);
    for (const [i] of jolts) drawBoardShift(g, i, cx, -1);
    for (const lb of art.loose) {
      if (!vis(lb.x, lb.x + BOARD_W)) continue;
      const on = Math.abs(player.x - (lb.x + BOARD_W / 2)) < BOARD_W / 2 + 2 && !caught;
      const wob = dips.has(lb.i) ? 1 : 0;
      if (on) g.drawImage(lb.flat, lb.x - cx, DECK_Y + 1 + wob);
      else g.drawImage(lb.raised, lb.x - cx, DECK_Y - 3 + wob);
    }

    // 6b. the plank under the visitor bows while it listens right beneath
    if (bowing() && !onRug(player.x)) drawBoardShift(g, boardAt(player.x), cx, 1);

    // 6c. omens: a board pressed from below, or fingertips through a far gap
    if (dread && vis(dread.x - 30, dread.x + 30)) drawDread(g, cx, rm);

    // 6d. its eyes: faint red pinpoints in the gap above its head, when that gap is lit
    if (!caught && !sos) {
      const hx = lHead(), sx = Math.round(hx / BOARD_W) * BOARD_W;
      const lit = LAMPS.some((lx) => Math.abs(lx - sx) < 66) && lampsOut <= 0; // inside a lamp cone
      const blink = !rm && (time % 3.1) < 0.14;
      if (lit && Math.abs(sx - hx) < 12 && vis(sx, sx) && !blink) {
        px(g, sx - cx, FLOOR_Y + 3, hunting() ? C.red3 : C.red2);
        px(g, sx - cx, FLOOR_Y + 5, hunting() ? C.red2 : C.red1);
      }
    }

    // 7. bolts lying on the boards, with a glint so they can be found
    for (const d of decoys) {
      if (d.taken || !vis(d.x - 4, d.x + 4)) continue;
      const x = d.x - cx, y = DECK_Y + 4;
      rect(g, x - 1, y, 3, 1, C.umber1); px(g, x, y - 1, C.tan); px(g, x + 1, y - 1, C.umber3);
      const glint = rm || ((time + d.x * 0.013) % 1.7) < 0.3;
      if (glint) { px(g, x + 1, y - 2, C.bone); if (!rm) { px(g, x, y - 2, C.amber4); px(g, x + 2, y - 2, C.amber4); } }
    }

    // 8. exit door: light under it grows as you approach, the lock plate, then it swings open
    if (vis(DOOR.x0 - 80, DOOR.x1 + 80)) drawDoor(g, cx, rm);

    // 9. characters
    if (chars) {
      if (vis(L.x - 60, L.x + 60)) chars.drawListener(g, Math.round(L.x - cx), GROUND_Y, listenerPose(), UNDER_Y);
      // walk/hold use the gait phase; flinch/exit are one-shot animations (phase = progress)
      let phase = player.phase;
      if (player.state === 'flinch' && caught) phase = clamp(caught.t / 0.5, 0, 1);
      if (player.state === 'exit') phase = exiting ? clamp(exiting.t / 0.6, 0, 1) : 0.35;
      chars.drawPlayer(g, Math.round(player.x - cx), FLOOR_Y, {
        state: player.state, phase, facing: player.facing, t: time,
      });
      if (caught) chars.drawHand(g, Math.round(caught.x - cx), FLOOR_Y, caught.t);
    }

    // 10. thrown bolts: a small arc, then they drop through a seam
    for (const b of thrown) {
      const u = clamp(b.t / TUNING.throwTime, 0, 1);
      let x = lerp(b.x0, b.x1, u), y = lerp(FLOOR_Y - 40, FLOOR_Y - 2, u) - 30 * 4 * u * (1 - u);
      if (b.landed) { x = b.x1; y = FLOOR_Y - 2 + (b.t - TUNING.throwTime) * 30; }
      if (y > FLOOR_Y && y < UNDER_Y) continue; // inside the board
      if (!b.landed) { // a short trail so the arc reads
        const u2 = clamp((b.t - 0.05) / TUNING.throwTime, 0, 1);
        const tx = lerp(b.x0, b.x1, u2), ty = lerp(FLOOR_Y - 40, FLOOR_Y - 2, u2) - 30 * 4 * u2 * (1 - u2);
        px(g, Math.round(tx - cx), Math.round(ty), C.umber3);
      }
      rect(g, Math.round(x - cx), Math.round(y), 2, 2, C.tan);
      px(g, Math.round(x - cx), Math.round(y), C.bone);
      px(g, Math.round(x - cx) + 1, Math.round(y) + 1, C.umber1);
    }

    // 11. knock marks during the SOS answer: little ticks springing off the boards
    if (sos) {
      const cur = sos.pulses.find((q) => sos.t >= q.t0 && sos.t < q.t1);
      if (cur) {
        const hx = Math.round(lHead() - cx), n = cur.kind === 'dash' ? 4 : 2;
        for (let k = -n; k <= n; k++) if (k) rect(g, hx + k * 3, FLOOR_Y - 4 - (Math.abs(k) & 1), 1, 2, C.amber3);
      }
    }

    // 12. dust
    for (const d of dust) px(g, Math.round(d.x - cx), Math.round(d.y), d.col);

    // 13. danger vignette (pulses while hunting; static with reduced motion)
    let v = vig;
    if (hunting() && !rm) v += 0.1 * Math.sin(time * 5.5);
    const lv = clamp(Math.round(v * 5), 0, 5);
    if (lv > 0) {
      if (!vigFrames || vigFrames.w !== W) buildVignette(W);
      g.drawImage(vigFrames.frames[lv], 0, 0);
    }

    // 14. caught: a burst of muffled static (never with reduced motion)
    if (caught && !rm) {
      const k = 1 - caught.t / TUNING.caughtTime;
      const n = Math.round(380 * k);
      for (let i = 0; i < n; i++) px(g, (fx() * W) | 0, (fx() * H) | 0, fx() < 0.5 ? C.pale3 : C.ink);
      if (k > 0.4) for (let i = 0; i < 2; i++) rect(g, 0, (fx() * H) | 0, W, 1, C.pale1);
    }
    g.restore();
  }

  /** A board pressed up from below, or pale fingertips rising through a gap and slowly withdrawing. */
  function drawDread(g, cx, rm) {
    const d = dread;
    if (d.kind === 'press') {
      if (d.t > 0.15 && d.t < 1.35) drawBoardShift(g, d.i, cx, -1);
      return;
    }
    // fingers: rise 0.7 s, hold 0.8 s, withdraw 1.5 s (a cut in and out with reduced motion)
    let k;
    if (rm) k = d.t < 1.5 ? 1 : 0;
    else k = d.t < 0.7 ? d.t / 0.7 : d.t < 1.5 ? 1 : 1 - (d.t - 1.5) / 1.5;
    const h = Math.round(clamp(k, 0, 1) * 5);
    if (!h) return;
    const sx = d.x - cx, base = FLOOR_Y - 2;
    [[-2, h - 1], [0, h], [2, h - 1], [4, h - 2]].forEach(([ox, fh]) => {
      if (fh <= 0) return;
      rect(g, sx + ox, base - fh + 1, 1, fh, C.pale2);
      px(g, sx + ox, base - fh, C.pale4);      // nail
      px(g, sx + ox + 1, base - fh + 2, C.pale0); // knuckle shadow
    });
  }

  function drawBoardShift(g, i, cx, dy) {
    const x = i * BOARD_W;
    if (looseSet.has(i) || x + BOARD_W < cx || x > cx + width) return;
    const h = UNDER_Y - DECK_Y;
    rect(g, x - cx, dy > 0 ? DECK_Y : UNDER_Y - 1, BOARD_W, 1, C.ink);
    g.drawImage(art.world, x, DECK_Y, BOARD_W, h, x - cx, DECK_Y + dy, BOARD_W, h);
  }

  function drawDoor(g, cx, rm) {
    const dist = DOOR.cx - player.x;
    const near = exiting ? 1 : smooth(clamp(1 - dist / 420, 0, 1));
    const level = exiting ? 4 : clamp(Math.round(near * 3), 0, 3);
    g.drawImage(getSpill(level), DOOR.cx - 75 - cx, DECK_Y - 2);
    const w = DOOR.x1 - DOOR.x0, h = DOOR.bottom - DOOR.top;
    // light under the door
    for (let x = DOOR.x0; x < DOOR.x1; x++) {
      const b = bayer(x, 0);
      px(g, x - cx, DOOR.bottom, near > 0.66 ? (b < 0.5 ? C.amber5 : C.amber4) : near > 0.33 ? C.amber3 : C.amber2);
      px(g, x - cx, DOOR.bottom + 1, near > 0.5 ? C.amber3 : C.amber1);
    }
    if (doorOpen > 0) {
      g.drawImage(getDoorLight(), DOOR.x0 - cx, DOOR.top);
      const pw = Math.max(3, Math.round(w * (1 - 0.82 * smooth(doorOpen))));
      g.drawImage(art.doorPanel, 0, 0, w, h, DOOR.x0 - cx, DOOR.top, pw, h);
      rect(g, DOOR.x0 + pw - cx, DOOR.top, 1, h, C.umber0);
      return;
    }
    const jig = rattle > 0 && !rm ? (Math.floor(rattle * 40) % 2 ? 1 : -1) : 0;
    const dx = DOOR.x0 - cx + jig;
    g.drawImage(art.doorPanel, dx, DOOR.top);
    if (lock) drawLockPlate(g, dx + 4, DOOR.top + 31);
  }

  /** Brass plate: the engraved letter, then the symbols keyed so far (red flash when wrong). */
  function drawLockPlate(g, x, y) {
    const w = 44, h = 11;
    rect(g, x, y, w, h, C.umber0);
    rect(g, x + 1, y + 1, w - 2, h - 2, C.amber1);
    rect(g, x + 1, y + 1, w - 2, 1, C.amber3);
    rect(g, x + 1, y + h - 2, w - 2, 1, C.amber0);
    px(g, x + 1, y + 1, C.amber4);
    drawText(g, lock.letter, x + 2, y + 2 - CAP_TOP, { color: C.umber0 });
    const wrong = lock.wrongT > 0;
    const shown = wrong ? lock.wrong : lock.entered;
    const col = wrong ? C.red3 : lock.open ? C.amber5 : C.ink;
    let sx = x + 10;
    for (const sym of shown) {
      if (sx > x + w - 4) break;
      if (sym === '-') { rect(g, sx, y + 5, 5, 2, col); sx += 7; }
      else if (sym === '.') { rect(g, sx, y + 5, 2, 2, col); sx += 4; }
    }
    if (!shown && !lock.open) for (let k = 0; k < lock.code.length; k++) px(g, x + 11 + k * 4, y + 6, C.amber0); // empty slots
  }

  /* ---------------- public API ---------------- */
  function resize(aspect) {
    width = clamp(Math.round(H * (aspect || 16 / 9)), 320, 480);
    camX = clamp(camX, 0, WORLD_W - width);
    buildVignette(width);
  }

  function getHud() {
    const hx = lHead();
    const nearLoose = looseIdx.some((i) => {
      const d = i * BOARD_W + BOARD_W / 2 - player.x;
      return d > -14 && d < 36;
    });
    const here = atDoor() && !caught;
    return {
      progress: clamp((player.x - START_X) / (DOOR_TRIGGER - START_X), 0, 1),
      nearLoose,
      listenerNear: Math.abs(hx - player.x) < TUNING.nearR + 10,
      state: last && last.masked ? 'safe' : 'quiet',
      caughtCount,
      decoys: carried,
      aware: clamp(L.aware / TUNING.awareMax, 0, 1),
      hunting: hunting(),
      atDoor: here,
      intro: !!intro,
      lock: lock && (here || lock.open) ? { letter: lock.letter, code: lock.code, entered: lock.entered, open: lock.open } : null,
    };
  }

  function setNotes(list) { chalk = paintChalk(list || [], marks); }

  /** The app swaps timelines (e.g. "Slow signal"); samples keep coming through update(). */
  function setTimeline(tl) { timeline = tl || null; }

  /** Harness/debug view of the internal state (not part of the contract). `{ x }` teleports the visitor. */
  function debug(cmd) {
    if (cmd && Number.isFinite(cmd.x)) { player.x = clamp(cmd.x, MIN_X, DOOR_TRIGGER); snapCamera(); }
    return {
      player: { x: Math.round(player.x), state: player.state, phase: +player.phase.toFixed(2) },
      listener: { x: Math.round(L.x), head: Math.round(lHead()), state: L.state, target: L.target === null ? null : Math.round(L.target), alert: +L.alert.toFixed(2), aware: +L.aware.toFixed(2), hunting: hunting(), speed: Math.round(L.speed), patrol: Math.round(L.patrol) },
      camX: Math.round(camX), loose: looseIdx.map((i) => i * BOARD_W), rugs: rugs.map((r) => [r.x0, r.x1]), decoys: decoys.map((d) => (d.taken ? -d.x : d.x)), carried,
      checkpoint, caught: !!caught, exiting: !!exiting, sos: !!sos, lock: lock && { ...lock },
      intro: !!intro, dread: dread && { kind: dread.kind, x: dread.x, t: +dread.t.toFixed(2) }, dreadNext: +dreadNext.toFixed(1), lamps: lampLv.map((v) => +v.toFixed(2)),
    };
  }

  snapCamera();
  // warm the lazy caches now so nothing hitches mid-walk
  for (let i = 0; i <= 4; i++) getSpill(i);
  getDoorLight();
  buildVignette(width);

  return {
    height: H,
    get width() { return width; },
    resize, update, render, getHud, secretAnswer, setNotes, setTimeline,
    throwDecoy, keyed, letterTyped, skipIntro, debug,
    get timeline() { return currentTimeline(); },
  };
}
