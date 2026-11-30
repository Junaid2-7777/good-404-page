// Tests for assets/404/signal.js — run with: node tools/test-signal.mjs
// Covers the address → call sign rules and the timing invariants the
// corridor depends on (durations, gaps, masking, wrap-around, edges).

import assert from 'node:assert/strict';
import {
  MORSE, decodeMorse, pulseSummary, safeDecode, foldText, deriveSignal, createTimeline,
} from '../assets/404/signal.js';

let passed = 0;
const failures = [];
function test(name, fn) {
  try {
    fn();
    passed++;
  } catch (err) {
    failures.push({ name, err });
  }
}

const EPS = 1e-9;
const near = (a, b, msg, eps = 1e-9) => assert.ok(Math.abs(a - b) <= eps, `${msg}: ${a} ≉ ${b}`);
const chars = (signal) => signal.letters.map((l) => l.ch).join('');
const sources = (signal) => signal.letters.map((l) => l.source).join(',');

/* ------------------------------------------------------------------ */
/* Morse table                                                         */
/* ------------------------------------------------------------------ */

test('MORSE covers A–Z and 0–9 with unique codes', () => {
  const keys = Object.keys(MORSE);
  assert.equal(keys.length, 36);
  for (const ch of 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789') assert.match(MORSE[ch], /^[.-]{1,5}$/, ch);
  assert.equal(new Set(Object.values(MORSE)).size, 36);
  assert.ok(Object.isFrozen(MORSE));
});

test('decodeMorse round-trips every code and rejects junk', () => {
  for (const [ch, code] of Object.entries(MORSE)) assert.equal(decodeMorse(code), ch);
  assert.equal(decodeMorse('...'), 'S');
  assert.equal(decodeMorse(' ·–– '), 'W'); // typographic dot and dash
  assert.equal(decodeMorse('......'), null);
  assert.equal(decodeMorse(''), null);
  assert.equal(decodeMorse('abc'), null);
  assert.equal(decodeMorse(null), null);
});

test('pulseSummary accepts characters, codes and letter objects', () => {
  assert.deepEqual(pulseSummary('W'), ['dot', 'dash', 'dash']);
  assert.deepEqual(pulseSummary('w'), ['dot', 'dash', 'dash']);
  assert.deepEqual(pulseSummary('0'), ['dash', 'dash', 'dash', 'dash', 'dash']);
  assert.deepEqual(pulseSummary('-.-'), ['dash', 'dot', 'dash']);
  assert.deepEqual(pulseSummary({ ch: 'K', code: '-.-', source: 'radio' }), ['dash', 'dot', 'dash']);
  assert.deepEqual(pulseSummary({ ch: 'E' }), ['dot']);
  assert.deepEqual(pulseSummary('?'), []);
  assert.deepEqual(pulseSummary(undefined), []);
});

/* ------------------------------------------------------------------ */
/* text helpers                                                        */
/* ------------------------------------------------------------------ */

test('safeDecode never throws and keeps good escapes around bad ones', () => {
  assert.equal(safeDecode('/caf%C3%A9'), '/café');
  assert.equal(safeDecode('%E0%A4%A'), '%E0%A4%A');
  assert.equal(safeDecode('/a%20b/%ZZ/%E0%A4'), '/a b/%ZZ/%E0%A4');
  assert.equal(safeDecode('/ok%2Fhere%'), '/ok/here%');
  assert.equal(safeDecode(undefined), '');
});

test('foldText lowercases and strips diacritics', () => {
  assert.equal(foldText('Résumé'), 'resume');
  assert.equal(foldText('ＷＯＲＫ'), 'work');
  assert.equal(foldText('Straße'), 'strasse');
  assert.equal(foldText('Ørsted-Łódź'), 'orsted-lodz');
});

/* ------------------------------------------------------------------ */
/* deriveSignal                                                        */
/* ------------------------------------------------------------------ */

test('/wrok → W R O K, all from the radio, with the documented codes', () => {
  const s = deriveSignal('/wrok');
  assert.equal(s.path, '/wrok');
  assert.equal(chars(s), 'WROK');
  assert.deepEqual(s.letters.map((l) => l.code), ['.--', '.-.', '---', '-.-']);
  assert.equal(sources(s), 'radio,radio,radio,radio');
  assert.ok(Number.isInteger(s.seed) && s.seed >= 0 && s.seed <= 0xffffffff);
});

test('/radio keeps all five letters', () => {
  const s = deriveSignal('/radio');
  assert.equal(chars(s), 'RADIO');
  assert.ok(s.letters.every((l) => l.source === 'radio'));
});

test('/basement plays the first six letters, the whole path seeds', () => {
  const s = deriveSignal('/basement');
  assert.equal(chars(s), 'BASEME');
  assert.notEqual(s.seed, deriveSignal('/baseme').seed);
});

test('/wo → W O + two seeded knocks from below', () => {
  const s = deriveSignal('/wo');
  assert.equal(s.letters.length, 4);
  assert.equal(chars(s).slice(0, 2), 'WO');
  assert.equal(sources(s), 'radio,radio,below,below');
  for (const l of s.letters.slice(2)) {
    assert.match(l.ch, /^[A-Z]$/);
    assert.equal(l.code, MORSE[l.ch]);
  }
});

test('/ and /--- become four seeded knocks', () => {
  for (const p of ['/', '/---', '', '///']) {
    const s = deriveSignal(p);
    assert.equal(s.letters.length, 4, p);
    assert.ok(s.letters.every((l) => l.source === 'below' && /^[A-Z]$/.test(l.ch)), p);
  }
  assert.equal(deriveSignal('').path, '/');
  assert.notEqual(deriveSignal('/').seed, deriveSignal('/---').seed);
});

test('digits are letters: /404 → 4 0 4 + one knock', () => {
  const s = deriveSignal('/404');
  assert.equal(chars(s).slice(0, 3), '404');
  assert.equal(sources(s), 'radio,radio,radio,below');
  assert.equal(s.letters[1].code, '-----');
});

test('separators are skipped and Unicode is folded', () => {
  assert.equal(chars(deriveSignal('/caf%C3%A9')), 'CAFE');
  assert.equal(deriveSignal('/caf%C3%A9').path, '/café');
  assert.equal(chars(deriveSignal('/w-r_o.k/')), 'WROK');
  assert.equal(chars(deriveSignal('/deep/lost/page')), 'DEEPLO');
  assert.equal(chars(deriveSignal('/R%C3%A9sum%C3%A9')), 'RESUME');
  assert.equal(chars(deriveSignal('/ＷＲＯＫ')), 'WROK');
});

test('every letter count stays within 4..6', () => {
  for (const p of ['/', '/a', '/ab', '/abc', '/abcd', '/abcde', '/abcdef', '/abcdefg', '/this-route-does-not-exist']) {
    const n = deriveSignal(p).letters.length;
    assert.ok(n >= 4 && n <= 6, `${p} → ${n}`);
  }
});

test('malformed and hostile paths are safe', () => {
  assert.doesNotThrow(() => deriveSignal('/%E0%A4%A'));
  assert.doesNotThrow(() => deriveSignal(undefined));
  assert.doesNotThrow(() => deriveSignal(42));
  const s = deriveSignal('/evil%E2%80%AEkrow%0A');
  assert.ok(!/[‮\n]/.test(s.path), 'bidi override and newline stripped from display');
  assert.equal(deriveSignal('/wrok?x=1#frag').path, '/wrok');
});

test('deterministic: same path → same seed and letters', () => {
  for (const p of ['/wrok', '/wo', '/', '/x/y', '/caf%C3%A9']) {
    assert.deepEqual(deriveSignal(p), deriveSignal(p));
  }
  // Case, encoding and trailing slashes don't change the encounter.
  assert.deepEqual(deriveSignal('/WO').letters, deriveSignal('/wo').letters);
  assert.equal(deriveSignal('/WO/').seed, deriveSignal('/wo').seed);
  assert.equal(deriveSignal('/caf%C3%A9').seed, deriveSignal('/café').seed);
});

test('different paths → different seeds (1000 paths, no collisions)', () => {
  const seeds = new Set();
  for (let i = 0; i < 1000; i++) seeds.add(deriveSignal(`/lost-${i}/page${i % 7}`).seed);
  assert.equal(seeds.size, 1000);
  assert.notEqual(deriveSignal('/wo').seed, deriveSignal('/w/o').seed);
});

test('padding letters vary between paths', () => {
  const pads = new Set();
  for (let i = 0; i < 50; i++) pads.add(chars(deriveSignal(`/${String.fromCharCode(97 + (i % 26))}${i}`)).slice(2));
  assert.ok(pads.size > 40, `only ${pads.size} distinct paddings`);
});

/* ------------------------------------------------------------------ */
/* createTimeline — layout                                             */
/* ------------------------------------------------------------------ */

const U = 0.12;
const F = 2.2;
const TAIL = 0.16;
const wrok = createTimeline(deriveSignal('/wrok').letters);

test('/wrok loop length: 36u of pulses+intra gaps, 3 letter gaps, 1 word gap', () => {
  // W .-- 9u · R .-. 7u · O --- 11u · K -.- 9u
  const expected = 36 * U + 3 * 3 * U * F + 7 * U * F;
  near(wrok.duration, expected, 'duration');
  assert.equal(wrok.unit, U);
  assert.equal(wrok.pulses.length, 12);
  assert.equal(wrok.letterSpans.length, 4);
});

test('pulse lengths: dot 1u, dash 3u, kinds follow the code', () => {
  const kinds = wrok.pulses.map((p) => p.kind[1]).join('');
  assert.equal(kinds, 'oaaoaoaaaaoa'); // d(o)t / d(a)sh for .-- .-. --- -.-
  for (const p of wrok.pulses) near(p.t1 - p.t0, p.kind === 'dash' ? 3 * U : U, `pulse ${p.index}`);
});

test('gaps: 1u inside a letter, 3u·F between letters, 7u·F before the loop', () => {
  const P = wrok.pulses;
  assert.equal(P[0].t0, 0);
  for (let i = 1; i < P.length; i++) {
    const gap = P[i].t0 - P[i - 1].t1;
    const same = P[i].letterIndex === P[i - 1].letterIndex;
    near(gap, same ? U : 3 * U * F, `gap before pulse ${i}`);
    assert.ok(P[i].t0 > P[i - 1].t1, 'pulses never overlap');
  }
  near(wrok.duration - P[P.length - 1].t1, 7 * U * F, 'word gap');
});

test('pulse metadata: indices, sources, frozen', () => {
  wrok.pulses.forEach((p, i) => {
    assert.equal(p.index, i);
    assert.equal(p.source, 'radio');
    assert.ok(Object.isFrozen(p));
  });
  assert.deepEqual(wrok.pulses.map((p) => p.letterIndex), [0, 0, 0, 1, 1, 1, 2, 2, 2, 3, 3, 3]);
  assert.deepEqual(wrok.pulses.map((p) => p.pulseIndex), [0, 1, 2, 0, 1, 2, 0, 1, 2, 0, 1, 2]);
});

test('letterSpans run from first onset to last release of each letter', () => {
  wrok.letterSpans.forEach((span, li) => {
    const own = wrok.pulses.filter((p) => p.letterIndex === li);
    assert.equal(span.t0, own[0].t0);
    assert.equal(span.t1, own[own.length - 1].t1);
  });
});

test('below letters keep their source on every pulse', () => {
  const tl = createTimeline(deriveSignal('/wo').letters);
  for (const p of tl.pulses) assert.equal(p.source, p.letterIndex < 2 ? 'radio' : 'below');
  const knock = tl.pulses.find((p) => p.source === 'below');
  assert.equal(tl.sample(knock.t0 + 0.01).source, 'below');
});

test('options scale the layout', () => {
  const tl = createTimeline('E', { unit: 0.1, farnsworth: 1, tail: 0.05 });
  near(tl.duration, 0.1 + 0.7, 'E with 7u word gap');
  assert.equal(tl.tail, 0.05);
  const bad = createTimeline('E', { unit: -1, farnsworth: NaN, tail: -3 });
  near(bad.duration, 0.12 + 7 * 0.12 * 2.2, 'invalid options fall back to defaults');
  assert.equal(bad.tail, 0);
});

test('accepts strings, characters and codes; drops unknowns', () => {
  const sos = createTimeline('SOS');
  assert.equal(sos.letters.map((l) => l.ch).join(''), 'SOS');
  assert.equal(sos.pulses.length, 9);
  assert.equal(createTimeline(['s', '---', { ch: 's' }]).pulses.length, 9);
  assert.equal(createTimeline(['?', 'A', '', null]).letters.length, 1);
});

/* ------------------------------------------------------------------ */
/* createTimeline — sample()                                           */
/* ------------------------------------------------------------------ */

test('inside every pulse: on, level 1, masked by that pulse', () => {
  for (const p of wrok.pulses) {
    for (const f of [0, 0.25, 0.5, 0.99]) {
      const s = wrok.sample(p.t0 + f * (p.t1 - p.t0));
      assert.equal(s.on, true);
      assert.equal(s.level, 1);
      assert.equal(s.masked, true);
      assert.equal(s.maskKind, p.kind);
      assert.equal(s.source, 'radio');
      assert.equal(s.letterIndex, p.letterIndex);
      assert.equal(s.pulseIndex, p.pulseIndex);
      assert.equal(s.gap, 'none');
      assert.equal(s.quietFor, 0);
    }
  }
});

test('release: level hits exactly 0.1 after `tail`, mask ends there', () => {
  const ends = wrok.pulses.filter((p, i) => i === wrok.pulses.length - 1 || wrok.pulses[i + 1].letterIndex !== p.letterIndex);
  for (const p of ends) {
    const at = wrok.sample(p.t1);
    assert.equal(at.on, false);
    near(at.level, 1, 'level is continuous at release');
    near(wrok.sample(p.t1 + TAIL / 2).level, Math.sqrt(0.1), 'half-way level');
    near(wrok.sample(p.t1 + TAIL).level, 0.1, 'level at tail', 1e-6);

    const before = wrok.sample(p.t1 + TAIL - 1e-6);
    assert.equal(before.masked, true, 'still masked just before tail');
    assert.equal(before.maskKind, p.kind);
    assert.equal(before.quietFor, 0);

    const after = wrok.sample(p.t1 + TAIL + 1e-6);
    assert.equal(after.masked, false, 'quiet just after tail');
    assert.equal(after.maskKind, null);
    assert.equal(after.source, null);
    near(after.quietFor, 1e-6, 'quietFor counts from the end of the mask', 1e-9);
    near(wrok.sample(p.t1 + TAIL + 0.3).quietFor, 0.3, 'quietFor', 1e-9);
  }
});

test('level decays monotonically through a quiet gap', () => {
  const p = wrok.pulses[2];
  let last = 2;
  for (let dt = 0; dt < 3 * U * F; dt += 0.01) {
    const s = wrok.sample(p.t1 + dt);
    assert.ok(s.level <= last + EPS && s.level >= 0, `level at +${dt}`);
    assert.equal(s.masked, s.level > 0.1);
    last = s.level;
  }
});

test('intra-letter gaps stay masked (1u < tail), by the previous pulse', () => {
  for (let i = 1; i < wrok.pulses.length; i++) {
    const a = wrok.pulses[i - 1];
    const b = wrok.pulses[i];
    if (a.letterIndex !== b.letterIndex) continue;
    for (const f of [0.01, 0.5, 0.99]) {
      const s = wrok.sample(a.t1 + f * (b.t0 - a.t1));
      assert.equal(s.on, false);
      assert.equal(s.masked, true);
      assert.equal(s.maskKind, a.kind);
      assert.equal(s.gap, 'intra');
      assert.equal(s.letterIndex, a.letterIndex);
      assert.equal(s.pulseIndex, -1);
    }
  }
});

test('gap kinds and the upcoming letter', () => {
  const P = wrok.pulses;
  const mid = (a, b) => (a + b) / 2;
  assert.equal(wrok.sample(mid(P[0].t1, P[1].t0)).gap, 'intra');
  const letterGap = wrok.sample(mid(P[2].t1, P[3].t0));
  assert.equal(letterGap.gap, 'letter');
  assert.equal(letterGap.letterIndex, 1, 'upcoming letter');
  assert.equal(letterGap.letterProgress, 0);
  const wordGap = wrok.sample(mid(P[11].t1, wrok.duration));
  assert.equal(wordGap.gap, 'word');
  assert.equal(wordGap.letterIndex, 0, 'next loop starts with letter 0');
  assert.equal(wordGap.letterProgress, 0);
});

test('letterProgress runs 0 → 1 across each letter', () => {
  wrok.letterSpans.forEach((span, li) => {
    near(wrok.sample(span.t0).letterProgress, 0, `start of ${li}`);
    near(wrok.sample(span.t0 + (span.t1 - span.t0) / 2).letterProgress, 0.5, `middle of ${li}`, 1e-9);
    assert.ok(wrok.sample(span.t1 - 1e-9).letterProgress > 0.999);
    let last = -1;
    for (let t = span.t0; t < span.t1; t += 0.01) {
      const s = wrok.sample(t);
      assert.equal(s.letterIndex, li);
      assert.ok(s.letterProgress >= last);
      last = s.letterProgress;
    }
  });
});

test('nextPulseIn counts to the next onset, wrapping into the next loop', () => {
  const P = wrok.pulses;
  near(wrok.sample(0).nextPulseIn, P[1].t0, 'while the first pulse sounds');
  near(wrok.sample(P[2].t1 + 0.1).nextPulseIn, P[3].t0 - P[2].t1 - 0.1, 'letter gap');
  near(wrok.sample(wrok.duration - 0.25).nextPulseIn, 0.25, 'word gap wraps to the next loop', 1e-9);
  for (let t = 0; t < wrok.duration; t += 0.007) {
    const n = wrok.sample(t).nextPulseIn;
    assert.ok(n > 0 && n <= 3 * U + 7 * U * F + EPS, `nextPulseIn ${n} at ${t}`);
  }
});

test('sample wraps every loop, any t ≥ 0, and is negative/NaN safe', () => {
  const keys = ['on', 'masked', 'maskKind', 'gap', 'letterIndex', 'pulseIndex', 'source'];
  for (let t = 0.013; t < wrok.duration; t += 0.137) {
    const base = wrok.sample(t);
    for (const k of [1, 2, 7, 1000, -1, -3]) {
      const s = wrok.sample(t + k * wrok.duration);
      near(s.t, base.t, `t wrapped (k=${k})`, 1e-6);
      for (const key of keys) assert.equal(s[key], base[key], `${key} at t=${t}, k=${k}`);
      near(s.level, base.level, 'level', 1e-5);
    }
  }
  for (const t of [-0.0001, -1e9, NaN, Infinity, -Infinity, 1e12]) {
    const s = wrok.sample(t);
    assert.ok(s.t >= 0 && s.t < wrok.duration, `t=${t} → ${s.t}`);
    assert.ok(s.level >= 0 && s.level <= 1);
  }
  near(wrok.sample(-0.25).t, wrok.duration - 0.25, 'negative wraps backwards', 1e-9);
});

test('masked share of the loop is what the layout promises', () => {
  // Masked = pulses + intra gaps + a `tail` after each letter.
  const expected = (36 * U + 4 * TAIL) / wrok.duration;
  let masked = 0;
  const N = 200000;
  for (let i = 0; i < N; i++) if (wrok.sample(((i + 0.5) / N) * wrok.duration).masked) masked++;
  near(masked / N, expected, 'masked share', 1e-3);
});

test('dash tails mask with kind "dash", dot tails with "dot"', () => {
  for (const p of wrok.pulses) {
    const s = wrok.sample(p.t1 + 0.05);
    assert.equal(s.maskKind, p.kind);
  }
});

test('long tails can reach across the loop boundary', () => {
  const tl = createTimeline('T', { unit: 0.1, farnsworth: 1, tail: 2 });
  const s = tl.sample(tl.duration - 0.01); // 0.69 s after the dash ended, tail 2 s
  assert.equal(s.masked, true);
  assert.equal(s.maskKind, 'dash');
  assert.equal(s.gap, 'word');
});

test('empty timeline is quiet and safe', () => {
  const tl = createTimeline([]);
  assert.equal(tl.pulses.length, 0);
  assert.ok(tl.duration > 0);
  const s = tl.sample(1.5);
  assert.equal(s.on, false);
  assert.equal(s.masked, false);
  assert.equal(s.nextPulseIn, Infinity);
  assert.deepEqual(tl.edges(0, 100), []);
});

test('sample is cheap (≥ 200k samples in well under a second)', () => {
  const start = performance.now();
  let acc = 0;
  for (let i = 0; i < 200000; i++) acc += wrok.sample(i * 0.0167).level;
  const ms = performance.now() - start;
  assert.ok(acc > 0);
  assert.ok(ms < 1000, `${ms.toFixed(0)} ms`);
});

/* ------------------------------------------------------------------ */
/* createTimeline — edges()                                            */
/* ------------------------------------------------------------------ */

test('edges over N loops: 2 per pulse per loop, in order, alternating', () => {
  for (const N of [1, 3, 10]) {
    const ev = wrok.edges(0, N * wrok.duration);
    assert.equal(ev.length, 2 * wrok.pulses.length * N, `N=${N}`);
    for (let i = 0; i < ev.length; i++) {
      assert.equal(ev[i].type, i % 2 ? 'off' : 'on');
      if (i) assert.ok(ev[i].t > ev[i - 1].t, 'strictly increasing');
      if (i % 2) assert.equal(ev[i].pulse, ev[i - 1].pulse, 'off closes the same pulse');
    }
    assert.equal(ev[0].t, 0, 'first onset at t = 0 is included');
  }
});

test('edges(0, dt) reports the very first onset', () => {
  const ev = wrok.edges(0, 1 / 60);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'on');
  assert.equal(ev[0].pulse.index, 0);
});

test('frame-by-frame edges partition one big call (no drops, no repeats)', () => {
  const end = 4.5 * wrok.duration;
  const whole = wrok.edges(0, end);
  for (const step of [1 / 60, 1 / 144, 0.05, 0.37, 2.9]) {
    const pieces = [];
    let prev = 0;
    for (let t = step; prev < end; t += step) {
      const now = Math.min(t, end);
      pieces.push(...wrok.edges(prev, now));
      prev = now;
    }
    assert.equal(pieces.length, whole.length, `step ${step}`);
    pieces.forEach((e, i) => {
      assert.equal(e.type, whole[i].type);
      assert.equal(e.pulse, whole[i].pulse);
    });
  }
});

test('edges agree with sample(): after an on edge the beacon is on', () => {
  let prev = 0;
  for (let t = 1 / 60; t < 3 * wrok.duration; t += 1 / 60) {
    const ev = wrok.edges(prev, t);
    if (ev.length) assert.equal(wrok.sample(t).on, ev[ev.length - 1].type === 'on', `at ${t}`);
    prev = t;
  }
});

test('edges handle a window across a loop boundary and late starts', () => {
  const d = wrok.duration;
  const ev = wrok.edges(d - 0.01, d + 0.01);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'on');
  near(ev[0].t, d, 'onset of the next loop');
  const late = wrok.edges(100 * d + 0.5, 103 * d + 0.5);
  assert.equal(late.length, 3 * 2 * wrok.pulses.length);
});

test('edges reject empty, reversed and non-finite windows', () => {
  assert.deepEqual(wrok.edges(1, 1), []);
  assert.deepEqual(wrok.edges(2, 1), []);
  assert.deepEqual(wrok.edges(NaN, 1), []);
  assert.deepEqual(wrok.edges(0, Infinity), []);
});

test('negative times work for edges (clock started early)', () => {
  const ev = wrok.edges(-0.001, 0.01);
  assert.equal(ev.length, 1);
  assert.equal(ev[0].type, 'on');
});

/* ------------------------------------------------------------------ */

for (const { name, err } of failures) {
  console.error(`✗ ${name}\n  ${err && err.message}`);
}
console.log(`${passed} passed, ${failures.length} failed — signal.js`);
process.exitCode = failures.length ? 1 : 0;
