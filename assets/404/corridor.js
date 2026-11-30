// 404 — the corridor: side-view stealth walk toward the lit door.
//
// Walk while the transmitter crackles (Morse pulses mask footsteps). Stop when
// it goes quiet: a step in silence creaks a board and the listener in the
// crawlspace crawls toward that spot. Loose boards only stay quiet under a dash.
//
// Static art lives in corridor-art.js (baked once). This file owns gameplay
// state, the camera and the per-frame drawing of moving parts only.
//
// Contract (SPEC "corridor.js (F)"):
//   createCorridor({ signal, timeline, timelineRef, exit, seed, reducedMotion, characters,
//                    audio, notes, announce, onExit, onCaught })
//   → { height, width, resize, update, render, getHud, secretAnswer, setNotes, setTimeline }
// Gameplay reads only the `sample` passed to update(); the timeline is kept for reference.

import { C } from './palette.js';
import { makeCanvas, rng, hash32, bayer, clamp, smooth, px, rect } from './pixel.js';
import {
  buildCorridorArt, paintChalk, WORLD_W, H, DECK_Y, FLOOR_Y, UNDER_Y, GROUND_Y, BOARD_W,
  LAMPS, DOOR, WIN, SKY, REELS, VU, ACTIVITY, ON_AIR, ANTENNA,
} from './corridor-art.js';

/* ------------------------------------------------------------------ */
/* tuning                                                              */
/* ------------------------------------------------------------------ */

export const TUNING = {
  walk: 60,            // px/s forward (tuned for ~35-40 s crossings by a careful player)
  back: 30,            // px/s when walking back toward the start
  step: 0.36,          // s between footfalls
  firstStep: 0.12,     // s from pressing a key to the first footfall
  crawl: 26,           // listener crawl speed toward a creak
  lunge: 70,           // listener speed when the creak is close
  lungeRange: 90,      // px: within this distance it lunges
  agitation: 0.6,      // speed bonus per extra creak heard in quick succession
  agitationDecay: 0.2, // per second
  huntMax: 82,         // px/s cap for an agitated crawl
  huntAgit: 1.5,       // agitation at which it tracks the visitor instead of the last creak
  huntMemory: 1.4,     // s it keeps tracking after the latest creak
  wander: 12,          // px/s drifting back to its patrol spot
  catchR: 30,          // px: creak this close to its head = caught
  catchRLoud: 38,      // loose-board creaks carry further
  listenTime: 2.5,     // s it listens after reaching a creak
  caughtTime: 0.9,     // s before respawn
  caughtTimeReduced: 0.35,
  push: 160,           // px the listener is pushed away from the checkpoint on respawn
  nearR: 50,           // announce('near') radius
  nearCooldown: 6,     // s between 'near' announcements
  exitDelay: 0.9,      // s from touching the door to onExit()
  exitDelayReduced: 0.15,
};

const START_X = LAMPS[0];
const CHECKPOINTS = [LAMPS[0], LAMPS[2]];   // start lamp + middle lamp
const DOOR_TRIGGER = DOOR.x0 - 8;
const MIN_X = 18;
const NOTES_H = 176; // chalk layer: wall + wainscot

/* ------------------------------------------------------------------ */
/* loose boards from the path seed                                     */
/* ------------------------------------------------------------------ */

/** 3–5 board indices, never in the first/last 120 px, never adjacent, never under a checkpoint. */
export function pickLooseBoards(seed) {
  const R = rng((seed ^ 0x9e3779b9) >>> 0);
  const n = 3 + R.int(0, 2);
  const lo = Math.ceil(120 / BOARD_W);
  const hi = Math.floor((WORLD_W - 120) / BOARD_W) - 1;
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

  const looseIdx = pickLooseBoards(seed);
  const looseSet = new Set(looseIdx);
  const art = buildCorridorArt({ exit, loose: looseIdx });
  const marks = Array.isArray(opts.marks) ? opts.marks : [];
  let chalk = paintChalk(opts.notes || [], marks);

  let width = 480;
  // the app may hand us the timeline directly, as a ref object or as a getter
  let timeline = opts.timeline || null;
  const currentTimeline = () => timeline
    || (typeof opts.timelineRef === 'function' ? opts.timelineRef() : opts.timelineRef && opts.timelineRef.current) || null;
  const fx = rng(seed ^ 0x51f7); // cosmetic randomness (dust etc.)

  /* ---------------- state ---------------- */
  let time = 0;
  let camX = 0;
  let last = null;               // last signal sample
  let caughtCount = 0;
  const reached = new Set();     // checkpoint indices already announced
  let checkpoint = CHECKPOINTS[0];
  let looseAnnounced = false;
  let nearFlag = false, lastNear = -99;

  const player = {
    x: START_X, facing: 1, walking: false, phase: 0, stepTimer: 0, stoppedFor: 99, state: 'idle', flinchT: 0,
  };
  const L = {
    x: WORLD_W / 3 - 20, facing: 1, state: 'listen', phase: 0, alert: 0,
    target: null, listenT: 0, retreatT: 0, patrol: WORLD_W / 3 - 20, speed: 0, crawlSent: -1,
    agit: 0,                     // rises with every creak, decays; a trail of creaks makes it hunt faster
  };
  let caught = null;             // { t, x }
  let exiting = null;            // { t, fired }
  let sos = null;                // { t, pulses, i }
  let prevBelowOn = false;

  const dips = new Map();        // board index → seconds left (creak dip)
  const jolts = new Map();       // board index → seconds left (knock from below)
  const dust = [];               // { x, y, vx, vy, life, col, g }
  let shake = 0;

  const lampLv = LAMPS.map(() => 0.6);
  const lampDip = LAMPS.map(() => 0);
  let reelAngle = 0, reelSpeed = 0;
  const vu = VU.map(() => 0);
  let doorOpen = 0;
  const spillCache = [];

  /* ---------------- helpers ---------------- */
  const listenerPose = () => ({ state: L.state, phase: L.phase, facing: L.facing, alert: L.alert, t: time });
  const lHead = () => headX(L.x, listenerPose());
  const boardAt = (x) => Math.floor(x / BOARD_W);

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

  /* ---------------- footfalls ---------------- */
  function footfall(sample) {
    const x = player.x;
    const b = boardAt(x);
    const loose = looseSet.has(b);
    if (loose) {
      if (sample.masked && sample.maskKind === 'dash') { sfx('footstep', true); return; }
      creak(x, true);
      return;
    }
    if (sample.masked) { sfx('footstep', true); return; }
    creak(x, false);
  }

  function creak(x, loud) {
    sfx('creak', loud);
    announce('creak', { x, loud });
    dips.set(boardAt(x), 0.24);
    puff(x, loud ? 12 : 7, true);
    if (loud && !reduced()) shake = 0.28;
    const r = loud ? TUNING.catchRLoud : TUNING.catchR;
    if (!caught && Math.abs(lHead() - x) <= r && L.retreatT <= 0) { getCaught(x); return; }
    L.target = x;
    L.listenT = 0;
    L.retreatT = 0;
    L.agit = Math.min(4, L.agit + (loud ? 2 : 1));
    L.lastCreak = time;
  }

  function getCaught(x) {
    caught = { t: 0, x };
    caughtCount++;
    face(Math.sign(x - lHead()) || L.facing);
    setListenerHead(x + -L.facing * 4);
    L.state = 'reach'; L.target = null; L.alert = 1;
    player.state = 'flinch'; player.walking = false;
    sfx('caught');
    sfx('crawl', 0); L.crawlSent = 0;
    if (!reduced()) shake = 0.35;
    onCaught(caughtCount, x);
    announce('caught', { count: caughtCount });
  }

  function respawn() {
    caught = null;
    player.x = checkpoint; player.facing = 1; player.walking = false; player.state = 'idle'; player.stoppedFor = 99;
    let hx = checkpoint + TUNING.push;
    if (hx > DOOR.x0 - 30) hx = checkpoint - TUNING.push;
    L.facing = hx > checkpoint ? 1 : -1;
    setListenerHead(hx);
    L.patrol = L.x; L.target = null; L.alert = 0; L.agit = 0; L.listenT = 1.5; L.retreatT = 0.9; L.state = 'retreat';
    dust.length = 0;
    snapCamera();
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
    L.target = null; L.listenT = 0;
  }

  /* ---------------- update ---------------- */
  function update(dt, sample, input = {}) {
    dt = Math.min(Math.max(dt || 0, 0), 0.1);
    time += dt;
    const s = sample || { masked: false, on: false, level: 0, maskKind: null, source: null };
    last = s;
    const rm = reduced();

    if (!reached.has(0)) { reached.add(0); announce('checkpoint', { index: 0 }); }

    // --- player ---
    if (exiting) {
      exiting.t += dt;
      doorOpen = rm ? 1 : Math.min(1, doorOpen + dt / 0.55);
      if (!exiting.fired && exiting.t >= (rm ? TUNING.exitDelayReduced : TUNING.exitDelay)) { exiting.fired = true; onExit(); }
    } else if (caught) {
      caught.t += dt;
      if (caught.t >= (rm ? TUNING.caughtTimeReduced : TUNING.caughtTime)) respawn();
    } else {
      const dir = (input.right ? 1 : 0) - (input.left ? 1 : 0);
      if (dir) {
        if (!player.walking || player.facing !== dir) {
          player.walking = true;
          player.facing = dir;
          player.stepTimer = TUNING.firstStep;
          player.phase = 0.5 - TUNING.firstStep / (2 * TUNING.step);
        }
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
        player.state = player.walking ? 'walk' : (player.stoppedFor < 0.7 || danger ? 'hold' : 'idle');
      }

      // checkpoints, loose warning, door
      CHECKPOINTS.forEach((cp, i) => {
        if (!reached.has(i) && player.x >= cp) { reached.add(i); checkpoint = cp; announce('checkpoint', { index: i }); if (i === 1) L.patrol = Math.max(L.patrol, cp + 220); }
      });
      if (!looseAnnounced) {
        for (const i of looseIdx) {
          const d = i * BOARD_W + BOARD_W / 2 - player.x;
          if (d > -12 && d < 44) { looseAnnounced = true; announce('loose'); break; }
        }
      }
      if (!caught && player.x >= DOOR_TRIGGER) {
        exiting = { t: 0, fired: false };
        player.state = 'exit'; player.facing = 1; player.walking = false;
        sfx('door');
        sfx('crawl', 0);
        announce('door', { label: exit.label, path: exit.path });
      }
    }
    if (exiting) player.state = 'exit';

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
      if (sos.t >= sos.end) { sos = null; L.state = 'listen'; L.alert = 0; L.listenT = 2; L.target = null; }
    } else if (belowOn) {
      // the answering letters are knocked from down here: stop and rap the boards
      if (!prevBelowOn) knockFx();
      L.state = 'knock';
      L.phase = (L.phase + dt * 3) % 1;
    } else if (L.retreatT > 0) {
      L.retreatT -= dt;
      L.state = 'retreat';
      L.x += L.facing * 10 * dt;
      L.phase = (L.phase + dt * 0.8) % 1;
      speed = 10;
    } else if (L.target !== null) {
      // Creak after creak: it stops following old sounds and hunts the walker itself.
      const hunting = L.agit >= TUNING.huntAgit && time - (L.lastCreak ?? -99) < TUNING.huntMemory && !exiting;
      if (hunting) L.target = player.x;
      const d = L.target - lHead();
      if (Math.abs(d) < 2) {
        L.target = null; L.listenT = TUNING.listenTime; L.state = 'listen';
      } else {
        face(Math.sign(d));
        const close = Math.abs(d) < TUNING.lungeRange;
        const boost = TUNING.agitation * Math.max(0, L.agit - 1); // a lone creak: spec speeds
        speed = close ? TUNING.lunge * (1 + boost * 0.4) : Math.min(TUNING.huntMax, TUNING.crawl * (1 + boost));
        if (hunting) speed = Math.max(speed, TUNING.huntMax);
        L.x += Math.sign(d) * Math.min(Math.abs(d), speed * dt);
        L.state = close ? 'lunge' : 'crawl';
        L.phase = (L.phase + dt * speed / 34) % 1;
      }
    } else if (L.listenT > 0) {
      L.listenT -= dt;
      L.state = 'listen';
      L.phase = (L.phase + dt * 0.5) % 1;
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
    L.agit = Math.max(0, L.agit - dt * TUNING.agitationDecay);
    L.x = clamp(L.x, 30, WORLD_W - 30);

    // alert: rises while it's quiet and the visitor is close above it
    if (!caught && !sos) {
      const dist = Math.abs(lHead() - player.x);
      const want = !s.masked && dist < 140 && !exiting ? smooth(1 - dist / 140) : L.target !== null ? 0.35 : 0;
      L.alert += (want - L.alert) * Math.min(1, dt * (want > L.alert ? 4 : 1.5));
      // proximity announcement (rate-limited, with hysteresis)
      if (dist < TUNING.nearR && !nearFlag && time - lastNear > TUNING.nearCooldown && !exiting) {
        nearFlag = true; lastNear = time; announce('near');
      } else if (dist > TUNING.nearR + 30) nearFlag = false;
    }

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

    // lamps: brighten with the signal level, occasional dip while quiet
    for (let i = 0; i < LAMPS.length; i++) {
      if (rm) { lampLv[i] = 0.75; continue; }
      if (lampDip[i] > 0) lampDip[i] -= dt;
      else if (!s.masked && fx() < dt * 0.25) lampDip[i] = fx.range(0.05, 0.14);
      const target = (lampDip[i] > 0 ? 0.42 : 0.55) + 0.45 * (s.level || 0);
      const k = target > lampLv[i] ? 16 : 4;
      lampLv[i] += (target - lampLv[i]) * Math.min(1, dt * k);
    }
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
    camX += (camTarget() - camX) * Math.min(1, dt * 3.2);
    camX = clamp(camX, 0, WORLD_W - width);
  }

  /* ---------------- render ---------------- */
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

    // 1. night sky through the window (parallax)
    if (vis(WIN.x0, WIN.x1)) {
      const ww = WIN.x1 - WIN.x0;
      const src = clamp(Math.round(SKY.w - ww - SKY.parallax * camX), 0, SKY.w - ww);
      g.drawImage(art.sky, src, 0, ww, SKY.h, WIN.x0 - cx, WIN.y0, ww, SKY.h);
      const mx = SKY.mastX - src;
      if (mx >= 1 && mx < ww - 1 && (time % 2.4) < 0.5) {
        rect(g, WIN.x0 - cx + mx - 1, WIN.y0 + SKY.mastY - 1, 3, 3, C.red1);
        px(g, WIN.x0 - cx + mx, WIN.y0 + SKY.mastY, C.red4);
      }
    }

    // 2. baked world
    g.drawImage(art.world, cx, 0, W, H, 0, 0, W, H);

    // 3. lamp cones (dithered lit overlays) + bulbs
    art.cones.forEach((cone, i) => {
      if (!vis(cone.x, cone.x + 150)) return;
      const f = lampFrame(i);
      g.drawImage(cone.frames[f], cone.x - cx, cone.y);
      const bx = cone.lx - cx;
      rect(g, bx - 2, 43, 5, 2, bulbColor(f));
      px(g, bx, 45, f >= 2 ? C.bone : C.amber4);
    });

    // 4. chalk notes (guestbook)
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
        for (let r = 2; r <= 9; r++) px(g, Math.round(ox + Math.cos(a) * r), Math.round(oy + Math.sin(a) * r), C.ink);
      });
      if (s.on && s.source === 'radio') {
        rect(g, ACTIVITY.x - cx, ACTIVITY.y, 4, 4, C.amber4);
        rect(g, ACTIVITY.x + 1 - cx, ACTIVITY.y + 1, 2, 2, C.amber5);
      }
    }
    if (vis(ANTENNA.x - 12, ANTENNA.x + 12) && (time % 1.6) < 0.8) {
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

    // 7. exit door: light under it grows as you approach, then it swings open
    if (vis(DOOR.x0 - 80, DOOR.x1 + 80)) drawDoor(g, cx);

    // 8. characters
    if (chars) {
      if (vis(L.x - 60, L.x + 60)) chars.drawListener(g, Math.round(L.x - cx), GROUND_Y, listenerPose(), UNDER_Y);
      // walk/hold use the gait phase; flinch/exit are one-shot animations (phase = progress)
      let phase = player.phase;
      if (player.state === 'flinch' && caught) phase = clamp(caught.t / 0.5, 0, 1);
      if (player.state === 'exit' && exiting) phase = clamp(exiting.t / 0.6, 0, 1);
      chars.drawPlayer(g, Math.round(player.x - cx), FLOOR_Y, {
        state: player.state, phase, facing: player.facing, t: time,
      });
      if (caught) chars.drawHand(g, Math.round(caught.x - cx), FLOOR_Y, caught.t);
    }

    // 9. knock marks during the SOS answer: little ticks springing off the boards
    if (sos) {
      const cur = sos.pulses.find((q) => sos.t >= q.t0 && sos.t < q.t1);
      if (cur) {
        const hx = Math.round(lHead() - cx), n = cur.kind === 'dash' ? 4 : 2;
        for (let k = -n; k <= n; k++) if (k) rect(g, hx + k * 3, FLOOR_Y - 4 - (Math.abs(k) & 1), 1, 2, C.amber3);
      }
    }

    // 10. dust
    for (const d of dust) px(g, Math.round(d.x - cx), Math.round(d.y), d.col);

    // 11. caught: a burst of muffled static (never with reduced motion)
    if (caught && !rm) {
      const k = 1 - caught.t / TUNING.caughtTime;
      const n = Math.round(380 * k);
      for (let i = 0; i < n; i++) px(g, (fx() * W) | 0, (fx() * H) | 0, fx() < 0.5 ? C.pale3 : C.ink);
      if (k > 0.4) for (let i = 0; i < 2; i++) rect(g, 0, (fx() * H) | 0, W, 1, C.pale1);
    }
    g.restore();
  }

  function drawBoardShift(g, i, cx, dy) {
    const x = i * BOARD_W;
    if (looseSet.has(i) || x + BOARD_W < cx || x > cx + width) return;
    const h = UNDER_Y - DECK_Y;
    rect(g, x - cx, dy > 0 ? DECK_Y : UNDER_Y - 1, BOARD_W, 1, C.ink);
    g.drawImage(art.world, x, DECK_Y, BOARD_W, h, x - cx, DECK_Y + dy, BOARD_W, h);
  }

  function drawDoor(g, cx) {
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
    } else {
      g.drawImage(art.doorPanel, DOOR.x0 - cx, DOOR.top);
    }
  }

  /* ---------------- public API ---------------- */
  function resize(aspect) {
    width = clamp(Math.round(H * (aspect || 16 / 9)), 320, 480);
    camX = clamp(camX, 0, WORLD_W - width);
  }

  function getHud() {
    const hx = lHead();
    const nearLoose = looseIdx.some((i) => {
      const d = i * BOARD_W + BOARD_W / 2 - player.x;
      return d > -14 && d < 36;
    });
    return {
      progress: clamp((player.x - START_X) / (DOOR_TRIGGER - START_X), 0, 1),
      nearLoose,
      listenerNear: Math.abs(hx - player.x) < TUNING.nearR + 10,
      state: last && last.masked ? 'safe' : 'quiet',
      caughtCount,
    };
  }

  function setNotes(list) { chalk = paintChalk(list || [], marks); }

  /** The app swaps timelines (e.g. "Slow signal"); samples keep coming through update(). */
  function setTimeline(tl) { timeline = tl || null; }

  /** Harness/debug view of the internal state (not part of the contract). `{ x }` teleports the visitor. */
  function debug(cmd) {
    if (cmd && Number.isFinite(cmd.x)) { player.x = clamp(cmd.x, MIN_X, DOOR_TRIGGER - 1); snapCamera(); }
    return {
      player: { x: Math.round(player.x), state: player.state, phase: +player.phase.toFixed(2) },
      listener: { x: Math.round(L.x), head: Math.round(lHead()), state: L.state, target: L.target === null ? null : Math.round(L.target), alert: +L.alert.toFixed(2), agit: +L.agit.toFixed(2), speed: Math.round(L.speed), patrol: Math.round(L.patrol) },
      camX: Math.round(camX), loose: looseIdx.map((i) => i * BOARD_W), checkpoint, caught: !!caught, exiting: !!exiting, sos: !!sos,
    };
  }

  snapCamera();
  // warm the lazy door-light caches now so the approach never hitches
  for (let i = 0; i <= 4; i++) getSpill(i);
  getDoorLight();

  return {
    height: H,
    get width() { return width; },
    resize, update, render, getHud, secretAnswer, setNotes, setTimeline, debug,
    get timeline() { return currentTimeline(); },
  };
}
