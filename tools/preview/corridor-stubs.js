// Harness-only stand-ins for the modules other agents are writing
// (signal.js, characters.js, audio.js). They follow the SPEC contracts closely
// enough to play the corridor; the harness swaps in the real modules via ?real=.

import { C } from '/assets/404/palette.js';

/* ------------------------------------------------------------------ */
/* signal stub: Morse timeline with the spec's timing                   */
/* ------------------------------------------------------------------ */

export const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
};

export function stubLetters(word = 'WROK', belowFrom = 99) {
  return [...word].map((ch, i) => ({ ch, code: MORSE[ch] || '.', source: i >= belowFrom ? 'below' : 'radio' }));
}

export function createTimeline(letters, { unit = 0.12, farnsworth = 2.2, tail = 0.16 } = {}) {
  const pulses = [];
  const letterSpans = [];
  let t = 0;
  letters.forEach((L, li) => {
    const t0 = t;
    [...L.code].forEach((s, pi) => {
      const len = s === '-' ? 3 : 1;
      pulses.push({ t0: t, t1: t + len * unit, kind: s === '-' ? 'dash' : 'dot', letterIndex: li, pulseIndex: pi, source: L.source });
      t += len * unit;
      if (pi < L.code.length - 1) t += unit;
    });
    letterSpans.push({ t0, t1: t });
    if (li < letters.length - 1) t += 3 * unit * farnsworth;
  });
  t += 7 * unit * farnsworth;
  const duration = t;
  // level falls below 0.1 exactly `tail` seconds after a pulse ends
  const k = Math.log(10) / tail;

  function sample(tAbs) {
    const tw = ((tAbs % duration) + duration) % duration;
    let cur = null, prev = null, next = null;
    for (const p of pulses) {
      if (tw >= p.t0 && tw < p.t1) { cur = p; break; }
      if (p.t1 <= tw) prev = p;
      if (p.t0 > tw && !next) next = p;
    }
    if (!cur && !next) next = pulses[0];
    if (!prev && !cur) prev = pulses[pulses.length - 1];
    const since = cur ? 0 : (tw - prev.t1 + duration) % duration;
    const level = cur ? 1 : Math.exp(-k * since);
    const masked = level > 0.1;
    const ref = cur || prev;
    const li = cur ? cur.letterIndex : next.letterIndex;
    const span = letterSpans[li];
    let gap = 'none';
    if (!cur) {
      if (prev && next && prev.letterIndex === next.letterIndex) gap = 'intra';
      else if (next === pulses[0]) gap = 'word';
      else gap = 'letter';
    }
    return {
      t: tw, on: !!cur, level, masked,
      maskKind: masked ? ref.kind : null,
      source: masked ? ref.source : null,
      letterIndex: li,
      pulseIndex: cur ? cur.pulseIndex : -1,
      letterProgress: Math.max(0, Math.min(1, (tw - span.t0) / (span.t1 - span.t0))),
      gap,
      quietFor: masked ? 0 : since - tail,
      nextPulseIn: cur ? 0 : (next.t0 - tw + duration) % duration,
    };
  }
  return { duration, unit, pulses, letterSpans, sample, edges: () => [] };
}

/* ------------------------------------------------------------------ */
/* characters stub: flat silhouettes                                    */
/* ------------------------------------------------------------------ */

export function createCharacters() {
  const PLAYER_H = 72;
  return {
    PLAYER_H,
    drawPlayer(g, x, footY, pose) {
      x = Math.round(x);
      const bob = pose.state === 'walk' ? Math.round(Math.sin(pose.phase * Math.PI * 4)) : 0;
      const lean = pose.state === 'flinch' ? -3 * pose.facing : 0;
      g.fillStyle = C.cloth1; g.fillRect(x - 5, footY - 30, 10, 30);
      g.fillStyle = C.ink; g.fillRect(x - 6, footY - 3, 12, 3);
      g.fillStyle = C.jacket2; g.fillRect(x - 7 + lean, footY - 58 + bob, 14, 30);
      g.fillStyle = C.skin2; g.fillRect(x - 4 + lean + pose.facing * 2, footY - 68 + bob, 8, 10);
      g.fillStyle = C.jacket1; g.fillRect(x - 5 + lean, footY - 72 + bob, 11, 5);
      if (pose.state === 'exit') { g.fillStyle = C.skin2; g.fillRect(x + 7, footY - 44, 8, 3); }
    },
    drawListener(g, x, groundY, pose, underY) {
      x = Math.round(x);
      const f = pose.facing;
      g.fillStyle = C.pale1;
      g.fillRect(x - 26, groundY - 30, 44, 22); // torso
      g.fillRect(x - 30, groundY - 10, 12, 10); // knees
      g.fillStyle = C.pale2;
      const hx = x + f * 20;
      const headTop = pose.state === 'listen' || pose.state === 'knock' ? underY + 2 : underY + 14;
      g.fillRect(hx - 6, headTop, 12, 14);
      g.fillStyle = C.pale3; g.fillRect(hx - f * 4 - 2, headTop + 3, 4, 7); // ear
      if (pose.state === 'reach' || pose.state === 'knock') { g.fillStyle = C.pale3; g.fillRect(hx + f * 8, underY, 3, groundY - underY - 20); }
      if (pose.alert > 0.05) {
        g.fillStyle = C.amber3;
        const n = Math.ceil(pose.alert * 3);
        for (let i = 0; i < n; i++) g.fillRect(hx - f * 6 - 6 + i * 4, headTop - 4 - (i & 1), 1, 3);
      }
      g.fillStyle = C.red3; g.fillRect(hx + f * 3, headTop + 5, 1, 1);
    },
    listenerHeadX(x, pose) { return x + pose.facing * 20; },
    drawHand(g, x, floorY, t) {
      const h = Math.min(14, Math.round(t * 60));
      g.fillStyle = C.pale4;
      for (let i = 0; i < 4; i++) g.fillRect(Math.round(x) - 5 + i * 3, floorY + 8 - h + (i & 1) * 2, 2, h);
    },
  };
}

/* ------------------------------------------------------------------ */
/* audio stub: counts calls so the harness can show them                */
/* ------------------------------------------------------------------ */

export function createAudioStub() {
  const log = [];
  const calls = {};
  const rec = (name, arg) => {
    calls[name] = (calls[name] || 0) + 1;
    if (name !== 'crawl') { log.push(`${name}(${arg === undefined ? '' : arg})`); if (log.length > 8) log.shift(); }
  };
  let crawlLevel = 0;
  return {
    log, calls,
    get crawlLevel() { return crawlLevel; },
    enabled: false,
    setEnabled() { return Promise.resolve(); },
    transmit(on, s) { rec('transmit', `${on},${s}`); },
    knock(k) { rec('knock', k); },
    footstep(m) { rec('footstep', m); },
    creak(l) { rec('creak', l); },
    crawl(l) { crawlLevel = l; rec('crawl', l); },
    breaker() { rec('breaker'); },
    door() { rec('door'); },
    caught() { rec('caught'); },
    ui(k) { rec('ui', k); },
    key(d) { rec('key', d); },
    ambience(s) { rec('ambience', s); },
    dispose() {},
  };
}
