// 404 — trailer composer.
// Renders a ~48 s trailer frame by frame from the REAL game modules (map,
// corridor, characters, font), with meme-style captions, and logs every sound
// event so tools/trailer/soundtrack.py can score it in sync.
// Deterministic: same code → same frames. 960×540, upscaled 2× by ffmpeg.

import { C } from '../../assets/404/palette.js';
import { makeCanvas } from '../../assets/404/pixel.js';
import { drawText, measureText, EM } from '../../assets/404/font.js';
import { deriveSignal, createTimeline } from '../../assets/404/signal.js';
import { createStationMap } from '../../assets/404/map.js';
import { createCharacters } from '../../assets/404/characters.js';
import { createCorridor } from '../../assets/404/corridor.js';

const W = 960, H = 540, FPS = 30, SUB = 2, DT = 1 / (FPS * SUB);
const out = document.getElementById('out');
const g = out.getContext('2d');
g.imageSmoothingEnabled = false;

/* ------------------------------------------------------------------ */
/* world                                                               */
/* ------------------------------------------------------------------ */

const signal = deriveSignal('/wrok');
const tl = createTimeline(signal.letters, { unit: 0.12, farnsworth: 1.6, tail: 0.18 });
const chars = createCharacters();
const mapBuf = makeCanvas(640, 300);
const corBuf = makeCanvas(480, 270);
const noise = makeNoise();

let T = 0;                 // global time (s)
const events = [];
const music = [];
const ev = (type, extra = {}) => events.push({ t: +T.toFixed(4), type, ...extra });
const cue = (name) => music.push({ t: +T.toFixed(4), cue: name });

// one Morse clock for whatever scene is broadcasting
const sig = { t: 0, toneOn: false };
function sigStep(dt, audible = true) {
  const prev = sig.t;
  sig.t += dt;
  if (audible) {
    for (const e of tl.edges(prev, sig.t)) {
      const on = e.type === 'on';
      if (on !== sig.toneOn) { sig.toneOn = on; ev('tone', { on }); }
    }
  } else if (sig.toneOn) { sig.toneOn = false; ev('tone', { on: false }); }
  return tl.sample(sig.t);
}
function silence() { if (sig.toneOn) { sig.toneOn = false; ev('tone', { on: false }); } }

/** A fake audio engine for the corridor: it records instead of playing. */
function recorder() {
  let crawl = -1, heart = -1;
  return {
    enabled: true,
    footstep: (masked) => ev('footstep', { masked: !!masked }),
    creak: (loud) => ev('creak', { loud: !!loud }),
    crawl: (level) => { const l = Math.round((level || 0) * 10) / 10; if (l !== crawl) { crawl = l; ev('crawl', { level: l }); } },
    heartbeat: (level) => { const l = Math.round((level || 0) * 5) / 5; if (l !== heart) { heart = l; ev('heartbeat', { level: l }); } },
    caught: () => ev('caught'),
    door: () => ev('door'),
    clink: () => ev('clink'),
    whoosh: () => ev('whoosh'),
    lock: (kind) => ev('lock', { kind: kind || 'click' }),
    knock: (kind) => ev('knock', { kind: kind || 'dot' }),
    transmit() {}, ui() {}, key() {}, ambience() {}, breaker() {}, tick() {},
  };
}

let map = null;
let cor = null;
const st = {};             // per-run scratch state

function newCorridor() {
  st.exited = false; st.caught = 0; st.caughtAt = null;
  cor = createCorridor({
    signal, timeline: tl, timelineRef: () => tl,
    exit: { label: 'Work', path: '/#projects', href: '#' },
    seed: signal.seed, reducedMotion: false, characters: chars, audio: recorder(),
    notes: [{ text: 'Listen for the static' }], marks: [],
    announce: () => {}, onExit: () => { st.exited = true; },
    onCaught: (n) => { st.caught = n; st.caughtAt = T; },
  });
  cor.resize(16 / 9);
}

/* ------------------------------------------------------------------ */
/* drawing helpers                                                     */
/* ------------------------------------------------------------------ */

function makeNoise() {
  const { c, g: n } = makeCanvas(480, 270);
  const img = n.createImageData(480, 270);
  let s = 0x404;
  const r = () => ((s = (s * 1103515245 + 12345) >>> 0) / 4294967296);
  for (let i = 0; i < img.data.length; i += 4) {
    const v = r();
    const k = v < 0.5 ? 0 : 1;
    img.data[i] = k ? 241 : 18; img.data[i + 1] = k ? 214 : 12; img.data[i + 2] = k ? 170 : 20; img.data[i + 3] = r() < 0.6 ? 255 : 0;
  }
  n.putImageData(img, 0, 0);
  return c;
}

const fill = (color) => { g.fillStyle = color; g.fillRect(0, 0, W, H); };
const rect = (x, y, w, h, color) => { g.fillStyle = color; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };
const text = (s, x, y, o = {}) => drawText(g, s, Math.round(x), Math.round(y), { shadow: C.void, ...o });
const tw = (s, scale) => measureText(s, { scale, tight: true });

function drawMap(dim = 0) {
  map.render(mapBuf.g);
  fill(C.void);
  g.drawImage(mapBuf.c, 0, 0, 640, 300, 0, 64, 960, 450);
  if (dim) { g.fillStyle = `rgba(6,5,10,${dim})`; g.fillRect(0, 0, W, H); }
}

function drawCorridor() {
  cor.render(corBuf.g);
  g.drawImage(corBuf.c, 0, 0, cor.width, cor.height, 0, 0, W, H);
}

function staticBurst(lt) {
  if (lt > 0.42) return;
  const a = 1 - lt / 0.42;
  g.globalAlpha = 0.85 * a;
  const ox = (Math.floor(lt * 97) % 7) * 13, oy = (Math.floor(lt * 61) % 5) * 11;
  g.drawImage(noise, ox, oy, 480 - ox, 270 - oy, 0, 0, W - ox * 2, H - oy * 2);
  g.drawImage(noise, 0, 0, 480, 270, W - ox * 2, H - oy * 2, W, H);
  g.globalAlpha = 1;
}

/** Caption with a dark plate and a little pop-in. pos: 'top' | 'mid' | 'low' | y. */
function drawCaption(c, lt) {
  const age = lt - c.at;
  const scale = c.scale || 3;
  const lines = String(c.text).split('\n');
  const lh = EM * scale + 8;
  const w = Math.max(...lines.map((l) => tw(l, scale)));
  const h = lines.length * lh + 18;
  let y = c.pos === 'mid' ? (H - h) / 2 : c.pos === 'low' ? H - h - 22 : typeof c.pos === 'number' ? c.pos : 18;
  const pop = age < 0.1 ? [8, 4, 2][Math.floor(age * 30)] || 0 : 0;
  y += pop;
  const x = (W - w) / 2;
  if (c.plate !== false) {
    g.fillStyle = 'rgba(6,5,10,0.86)';
    g.fillRect(Math.round(x - 18), Math.round(y), Math.round(w + 36), h);
    rect(x - 18, y, 4, h, c.edge || C.amber3);
  }
  lines.forEach((l, i) => text(l, (W - tw(l, scale)) / 2, y + 10 + i * lh, { scale, color: c.color || C.bone }));
}

/** The Morse meter, top-right, as in the real HUD. */
function drawMeter(sample) {
  const x0 = W - 300, y0 = 20;
  g.fillStyle = 'rgba(6,5,10,0.8)'; g.fillRect(x0 - 12, y0 - 10, 296, 112);
  signal.letters.forEach((L, i) => {
    const x = x0 + i * 40;
    const cur = i === sample.letterIndex;
    if (cur) rect(x - 6, y0 - 4, 36, 44, C.amber3);
    text(L.ch, x + 3, y0 + 2, { scale: 3, color: cur ? C.void : C.teal2, shadow: null });
  });
  const L = signal.letters[sample.letterIndex];
  let px = x0;
  if (L) [...L.code].forEach((ch, i) => {
    const w = ch === '-' ? 40 : 12;
    rect(px, y0 + 52, w, 8, i === sample.pulseIndex ? C.amber3 : C.umber1);
    px += w + 6;
  });
  const walk = sample.masked;
  rect(x0, y0 + 74, 14, 14, walk ? C.green : C.red4);
  text(walk ? 'WALK' : 'STOP', x0 + 24, y0 + 70, { scale: 2, color: walk ? C.green : C.red4 });
}

function drawBars(code, entered, x, y, scale = 1) {
  let px = x;
  [...code].forEach((ch, i) => {
    const w = (ch === '-' ? 48 : 16) * scale;
    rect(px, y, w, 16 * scale, i < entered ? C.amber3 : C.umber1);
    px += w + 12 * scale;
  });
  return px - x;
}

/* ------------------------------------------------------------------ */
/* the script                                                          */
/* ------------------------------------------------------------------ */

const S = [];
const seg = (o) => S.push(o);

// 1 — POV: you typo a URL
seg({
  dur: 3.3,
  enter() { cue('intro'); silence(); },
  events: [
    { at: 0.62, type: 'key' }, { at: 0.86, type: 'key' }, { at: 1.08, type: 'key' }, { at: 1.31, type: 'key' },
    { at: 1.85, type: 'enter' },
  ],
  captions: [{ at: 0.15, to: 3.3, text: 'POV: you typo a URL', scale: 4 }],
  draw(lt) {
    fill(C.void);
    const typed = 'wrok'.slice(0, [0.62, 0.86, 1.08, 1.31].filter((t) => lt >= t).length);
    const bx = 130, by = 236, bw = 700, bh = 64;
    rect(bx, by, bw, bh, C.ink2); rect(bx, by, bw, 3, C.umber2); rect(bx, by + bh - 3, bw, 3, C.umber2);
    rect(bx, by, 3, bh, C.umber2); rect(bx + bw - 3, by, 3, bh, C.umber2);
    [C.red4, C.amber3, C.green].forEach((col, i) => rect(bx + 20 + i * 22, by + 26, 12, 12, col));
    const url = 'good-404-page.vercel.app/' + typed;
    text(url, bx + 110, by + 20, { scale: 2, color: C.sand });
    if (lt < 1.85 && Math.floor(lt * 3) % 2 === 0) rect(bx + 110 + tw(url, 2) + 6, by + 18, 12, 28, C.bone);
    if (lt > 1.85) {
      const flash = lt < 1.95;
      if (flash) fill('rgba(241,230,214,0.25)');
      if (lt > 2.15) {
        rect(380, 330, 200, 56, C.red2);
        text('HTTP 404', 400 + 2, 340, { scale: 3, color: C.bone });
      }
    }
  },
});

// 2 — loader → the station map
seg({
  dur: 3.4,
  enter() { cue('groove'); map = createStationMap({ seed: signal.seed, reducedMotion: false }); map.setExits({ home: { label: '/' }, alt: { label: '/#projects' }, secret: null }); st.intro = false; },
  captions: [
    { at: 0.1, to: 1.5, text: 'most 404 pages: "oops!"', scale: 3 },
    { at: 1.5, to: 3.4, text: 'this one is a haunted radio station', scale: 3, edge: C.teal2 },
  ],
  events: [{ at: 1.5, type: 'sting', kind: 'reveal' }],
  step(dt, lt) { const s = sigStep(dt, lt > 0.8); if (lt > 0.75 && !st.intro) { st.intro = true; map.intro(); } map.update(dt, s); },
  draw(lt) {
    if (lt < 0.8) {
      fill(C.void);
      const s = 16, w = tw('404', s);
      text('404', (W - w) / 2, 150, { scale: s, color: C.sand });
      rect(380, 380, 200, 6, C.umber1); rect(380, 380, 200 * Math.min(1, lt / 0.7), 6, C.amber3);
    } else drawMap();
  },
});

// 3 — your typo, in Morse
seg({
  dur: 3.6,
  enter() { sig.t = 0; },
  captions: [{ at: 0.1, to: 3.6, text: 'it broadcasts your typo in Morse', scale: 3, edge: C.teal2 }],
  step(dt) { const s = sigStep(dt); map.update(dt, s); st.sample = s; },
  draw() {
    drawMap(0.72);
    text('/wrok', (W - tw('/wrok', 6)) / 2, 128, { scale: 6, color: C.amber4 });
    const s = st.sample || tl.sample(0);
    signal.letters.forEach((L, i) => {
      const cx = 165 + i * 210;
      const cur = i === s.letterIndex && s.gap !== 'word';
      if (cur) rect(cx - 50, 228, 100, 100, C.amber3);
      text(L.ch, cx - tw(L.ch, 6) / 2, 240, { scale: 6, color: cur ? C.void : C.bone, shadow: cur ? null : C.void });
      const bw = [...L.code].reduce((a, ch) => a + (ch === '-' ? 48 : 16) + 12, -12);
      let px = cx - bw / 2;
      [...L.code].forEach((ch, k) => {
        const w = ch === '-' ? 48 : 16;
        const lit = cur && (k < s.pulseIndex || (k === s.pulseIndex && s.on));
        rect(px, 352, w, 16, lit ? C.amber3 : C.umber2);
        px += w + 12;
      });
    });
  },
});

// 4 — it guesses what you meant
seg({
  dur: 2.9,
  enter() { map.zoomToJunction(); map.setSelected('home'); },
  events: [{ at: 1.3, type: 'ui', kind: 'move' }, { at: 2.25, type: 'ui', kind: 'select' }],
  captions: [
    { at: 0.15, to: 1.5, text: 'it guesses what you meant...', scale: 3 },
    { at: 1.5, to: 2.9, text: 'Work? Work.', scale: 4, color: C.amber4 },
  ],
  step(dt, lt) { if (lt > 1.3 && !st.sel) { st.sel = true; map.setSelected('alt'); } map.update(dt, sigStep(dt)); },
  draw() { drawMap(); },
});

// 5 — the corridor: something is listening
seg({
  capPos: 'low',
  dur: 2.7,
  enter() { ev('static'); cue('tense'); silence(); sig.t = 0; newCorridor(); },
  captions: [
    { at: 0.25, to: 1.3, text: 'but something under the floor...', scale: 3, edge: C.red3 },
    { at: 1.3, to: 2.7, text: '...is listening', scale: 4, color: C.red4, edge: C.red3 },
  ],
  events: [{ at: 1.3, type: 'sting', kind: 'reveal' }],
  step(dt) { cor.update(dt, sigStep(dt), { left: false, right: false }); },
  draw(lt) { drawCorridor(); staticBurst(lt); },
});

// 6 — the rules
seg({
  capPos: 'low',
  dur: 6.6,
  enter() { cue('groove'); if (cor.skipIntro) cor.skipIntro(); st.hist = []; },
  captions: [
    { at: 0.1, to: 2.3, text: 'WALK while it crackles', scale: 4, color: C.green, edge: C.green },
    { at: 2.3, to: 4.6, text: 'FREEZE when it goes quiet', scale: 4, color: C.red4, edge: C.red3 },
    { at: 4.6, to: 6.6, text: 'easy.', scale: 4 },
  ],
  step(dt) {
    const s = sigStep(dt);
    st.hist.push(s.masked);
    const hud = cor.getHud();
    const lag = 9;
    const go = st.hist.length > lag && st.hist[st.hist.length - 1 - lag] && s.masked && (!hud.nearLoose || s.maskKind === 'dash');
    cor.update(dt, s, { left: false, right: go });
    st.sample = s;
  },
  draw() { drawCorridor(); drawMeter(st.sample || tl.sample(0)); },
});

// 7 — speedrun strat
seg({
  capPos: 'low',
  max: 9,
  until: (lt) => st.caughtAt != null && T - st.caughtAt > 2.6,
  enter() { cue('chase'); st.caughtAt = null; st.react = false; },
  captions: [{ at: 0.1, to: 99, text: 'speedrun strat: just hold  →', scale: 3, id: 'strat' }],
  step(dt, lt) {
    const s = sigStep(dt);
    const caught = st.caughtAt != null;
    cor.update(dt, s, { left: false, right: !caught && lt > 1.1 }); // let the joke land first
    st.sample = s;
    if (caught && !st.react) {
      st.react = true;
      cue('stop'); ev('sting', { kind: 'record' });
      st.dyn = [{ at: lt + 0.55, to: 99, text: '(it did not like that)', scale: 4, color: C.red4, edge: C.red3, pos: 'mid' }];
      st.failAt = lt + 0.6;
    }
    if (st.failAt && lt >= st.failAt) { st.failAt = 0; ev('sting', { kind: 'fail' }); }
  },
  hideIf: (c) => c.id === 'strat' && st.caughtAt != null,
  draw() { drawCorridor(); drawMeter(st.sample || tl.sample(0)); },
});

// 8 — pro tip: bolts
seg({
  capPos: 'low',
  max: 6.5,
  until: (lt) => st.throwAt != null && T - st.throwAt > 2.0,
  enter() {
    st.dyn = null; ev('static'); cue('groove');
    const d = cor.debug().decoys.filter((x) => x > 0)[0] || 450;
    cor.debug({ x: d - 36 });
    st.throwAt = null; st.pickAt = null;
  },
  captions: [{ at: 0.2, to: 99, text: 'pro tip: throw bolts', scale: 4, color: C.amber4 }],
  step(dt, lt) {
    const s = sigStep(dt);
    const hud = cor.getHud();
    if (hud.decoys > 0 && st.pickAt == null) st.pickAt = lt;
    const walk = st.pickAt == null && s.masked;
    if (st.pickAt != null && st.throwAt == null && lt - st.pickAt > 0.5) { cor.throwDecoy(); st.throwAt = T; st.dyn = [{ at: lt + 0.9, to: 99, text: "(it's not very smart)", scale: 3, pos: 'mid' }]; }
    cor.update(dt, s, { left: false, right: walk });
    st.sample = s;
  },
  draw(lt) { drawCorridor(); drawMeter(st.sample || tl.sample(0)); staticBurst(lt); },
});

// 9 — the door's password
seg({
  capPos: 'low',
  max: 7,
  until: () => st.exitAt != null && T - st.exitAt > 0.7,
  enter() { st.dyn = null; ev('static'); cue('tense'); cor.debug({ x: 1044 }); st.atDoor = null; st.exitAt = null; st.keys = null; },
  captions: [],
  step(dt, lt) {
    const s = sigStep(dt);
    const hud = cor.getHud();
    if (hud.atDoor && st.atDoor == null) {
      st.atDoor = lt;
      st.dyn = [
        { at: lt + 0.1, to: lt + 1.2, text: "the door's password?", scale: 3 },
        { at: lt + 1.2, to: 99, text: 'your own typo.', scale: 4, color: C.amber4 },
      ];
      const k0 = lt + 1.2;
      st.keys = [[k0, k0 + 0.13, '.'], [k0 + 0.45, k0 + 0.9, '-'], [k0 + 1.15, k0 + 1.6, '-']];
    }
    if (st.keys) for (const k of st.keys) {
      if (!k.down && lt >= k[0]) { k.down = true; ev('telegraph', { on: true }); }
      if (!k.up && lt >= k[1]) { k.up = true; ev('telegraph', { on: false }); cor.keyed(k[2]); }
    }
    if (hud.lock && hud.lock.open && !st.opened) { st.opened = true; ev('sting', { kind: 'success' }); }
    if (st.exited && st.exitAt == null) st.exitAt = T;
    cor.update(dt, s, { left: false, right: st.atDoor == null });
    st.sample = s;
    st.hud = hud;
  },
  draw(lt) {
    drawCorridor();
    const lock = st.hud && st.hud.lock;
    if (lock && st.atDoor != null && !lock.open) {
      const w = 360, x = (W - w) / 2, y = 250;
      g.fillStyle = 'rgba(6,5,10,0.88)'; g.fillRect(x, y, w, 96);
      rect(x, y, w, 3, C.amber3); rect(x, y + 93, w, 3, C.amber3);
      text('W', x + 34, y + 26, { scale: 5, color: C.bone });
      drawBars(lock.code, (lock.entered || '').length, x + 110, y + 40, 1);
    }
    staticBurst(lt);
  },
});

// 10 — rage-quit
seg({
  dur: 4.1,
  enter() {
    st.dyn = null; ev('static'); silence();
    map = createStationMap({ seed: signal.seed, reducedMotion: false });
    map.setExits({ home: { label: '/' }, alt: { label: '/#projects' }, secret: null });
    map.intro();
    for (let i = 0; i < 200; i++) map.update(DT, tl.sample(i * DT));
  },
  captions: [
    { at: 0.15, to: 2.0, text: 'or rage-quit in style', scale: 4, color: C.red4, edge: C.red3 },
    { at: 2.1, to: 4.1, text: 'Signal cut. Returning home.', scale: 3, pos: 'low', plate: true },
  ],
  step(dt, lt) {
    if (lt >= 0.55 && !st.trip) { st.trip = true; map.tripBreaker(); ev('breaker'); cue('breaker'); }
    map.update(dt, tl.sample(lt));
  },
  draw(lt) { drawMap(); staticBurst(lt); },
});

// 11 — receipts
seg({
  dur: 4.9,
  enter() { cue('outro'); },
  events: [0.2, 0.32, 0.44, 0.56, 0.68, 0.8, 0.92].map((at) => ({ at, type: 'key' })).concat([{ at: 1.05, type: 'enter' }]),
  captions: [],
  step(dt, lt) {
    map.update(dt, tl.sample(lt));
    for (const [i, at] of [1.7, 2.25, 2.8, 3.35].entries()) if (lt >= at && !st['b' + i]) { st['b' + i] = true; ev('pop'); }
  },
  draw(lt) {
    drawMap(0.82);
    const x = 120, y = 70, w = 720;
    rect(x, y, w, 128, C.ink2); rect(x, y, w, 26, C.umber1);
    [C.red4, C.amber3, C.green].forEach((col, i) => rect(x + 12 + i * 18, y + 8, 10, 10, col));
    const cmd = '$ curl -I good-404-page.vercel.app/wrok';
    const n = Math.max(0, Math.min(cmd.length, Math.floor((lt - 0.2) / 0.72 * cmd.length)));
    text(cmd.slice(0, n), x + 20, y + 42, { scale: 2, color: C.sand });
    if (lt > 1.1) { text('HTTP/2 404', x + 20, y + 80, { scale: 3, color: C.red4 }); text('a real one.', x + 300, y + 86, { scale: 2, color: C.teal3 }); }
    const rows = ['real HTTP 404 on every missing path', 'works offline + 3 languages', '~90 KB, zero frameworks, zero trackers', 'every pixel & sound made in code'];
    rows.forEach((r, i) => {
      if (lt < [1.7, 2.25, 2.8, 3.35][i]) return;
      text('▶', 150, 236 + i * 58, { scale: 3, color: C.amber3 });
      text(r, 200, 236 + i * 58, { scale: 3, color: C.bone });
    });
  },
});

// 12 — end card
seg({
  dur: 4.6,
  enter() { ev('sting', { kind: 'reveal' }); },
  cues: [{ at: 3.2, cue: 'end' }],
  step(dt, lt) { map.update(dt, tl.sample(lt)); },
  draw(lt) {
    drawMap(0.9);
    const s = 18, w = tw('404', s);
    const x = (W - w) / 2;
    text('4', x, 70, { scale: s, color: C.amber3 });
    text('0', x + tw('4', s) + 18, 70, { scale: s, color: C.bone });
    text('4', x + w - tw('4', s), 70, { scale: s, color: C.amber3 });
    const sub = 'a haunted radio station for lost links';
    text(sub, (W - tw(sub, 2)) / 2, 330, { scale: 2, color: C.sand });
    if (lt > 0.5) {
      const url = 'good-404-page.vercel.app/anything';
      text(url, (W - tw(url, 3)) / 2, 386, { scale: 3, color: C.teal3 });
    }
    if (lt > 1.0) {
      const cr = 'haX.baby 404 Hackathon';
      text(cr, (W - tw(cr, 2)) / 2, 456, { scale: 2, color: C.tan });
    }
  },
});

/* ------------------------------------------------------------------ */
/* runner                                                              */
/* ------------------------------------------------------------------ */

function* frames() {
  let segStart = 0;
  for (const s of S) {
    let lt = 0;
    T = segStart;
    for (const k of Object.keys(st)) delete st[k];
    s.enter && s.enter();
    const fired = new Set();
    for (;;) {
      // scheduled events, cues and caption pops for this frame window
      const win = [lt, lt + 1 / FPS];
      for (const e of s.events || []) if (!fired.has(e) && e.at >= win[0] && e.at < win[1]) { fired.add(e); T = segStart + e.at; const { at, ...rest } = e; ev(rest.type, rest); }
      for (const c of s.cues || []) if (!fired.has(c) && c.at >= win[0] && c.at < win[1]) { fired.add(c); T = segStart + c.at; cue(c.cue); }
      const caps = (s.captions || []).concat(st.dyn || []);
      for (const c of caps) if (!fired.has(c.text + c.at) && c.at >= win[0] && c.at < win[1]) { fired.add(c.text + c.at); T = segStart + c.at; ev('pop'); }
      for (let i = 0; i < SUB; i++) { T = segStart + lt; s.step && s.step(DT, lt); lt += DT; }
      T = segStart + lt;
      s.draw(lt);
      for (const c of caps) if (lt >= c.at && lt < c.to && !(s.hideIf && s.hideIf(c))) drawCaption({ pos: s.capPos, ...c }, lt);
      yield T;
      const done = s.until ? s.until(lt) || lt >= s.max : lt >= s.dur - 1e-6;
      if (done) break;
    }
    segStart += lt;
  }
  T = segStart;
}

async function render({ sink = null, limit = Infinity } = {}) {
  events.length = 0; music.length = 0;
  sig.t = 0; sig.toneOn = false;
  const log = document.getElementById('log');
  let n = 0;
  for (const t of frames()) {
    if (sink) {
      const blob = await new Promise((r) => out.toBlob(r, 'image/png'));
      await fetch(`${sink}/frame/${n}`, { method: 'POST', body: blob });
    }
    n++;
    if (n % 30 === 0) log.textContent = `frame ${n} · ${t.toFixed(1)} s`;
    if (n >= limit) break;
  }
  silence();
  const data = { fps: FPS, duration: +(n / FPS).toFixed(3), music, events };
  if (sink) await fetch(`${sink}/events`, { method: 'POST', body: JSON.stringify(data, null, 1) });
  log.textContent = `done: ${n} frames, ${(n / FPS).toFixed(2)} s, ${events.length} events`;
  return { frames: n, duration: n / FPS, events: events.length, cues: music.length };
}

/** Render without saving up to `seconds` and leave that frame on screen. */
async function preview(seconds) { return render({ limit: Math.round(seconds * FPS) }); }

window.render = render;
window.preview = preview;
