// 404 — the signal. Station 404 keys every lost address as a Morse call sign.
//
// The letters and digits of the missing pathname become a short call sign
// (/wrok → W R O K) that the beacon transmits in a loop. While a pulse sounds,
// and for a brief release tail after it, footsteps are masked. In the
// silences between letters, the thing under the floor can hear you.
//
// Addresses too short to make a call sign are padded with letters that answer
// from beneath the floorboards. The padding is seeded by the full pathname, so
// sharing a broken link reproduces the same encounter.
//
// Pure module: no DOM, timers or globals. Imports cleanly in Node for tests.

import { hash32, rng } from './pixel.js';

/* ------------------------------------------------------------------ */
/* Morse code                                                          */
/* ------------------------------------------------------------------ */

/** International Morse code for A–Z and 0–9. */
export const MORSE = Object.freeze({
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.',
  H: '....', I: '..', J: '.---', K: '-.-', L: '.-..', M: '--', N: '-.',
  O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-', U: '..-',
  V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-',
  5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
});

const FROM_MORSE = new Map(Object.entries(MORSE).map(([ch, code]) => [code, ch]));
const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

/**
 * Morse group → character, or null if it isn't a letter or digit.
 * Accepts typographic dots and dashes (· • – — − _) as well as . and -.
 */
export function decodeMorse(code) {
  if (typeof code !== 'string') return null;
  const clean = code.trim().replace(/[·•∙]/g, '.').replace(/[_–—−]/g, '-');
  return FROM_MORSE.get(clean) ?? null;
}

/** Morse group for a letter: a character ('W'), a group ('.--') or a letter object ({ ch, code }). */
function codeOf(letter) {
  if (letter && typeof letter === 'object') {
    if (typeof letter.code === 'string' && /^[.-]+$/.test(letter.code)) return letter.code;
    return MORSE[String(letter.ch ?? '').toUpperCase()] ?? '';
  }
  const s = String(letter ?? '');
  if (/^[.-]+$/.test(s)) return s;
  return MORSE[s.toUpperCase()] ?? '';
}

/** The pulses of one letter, e.g. pulseSummary('W') → ['dot', 'dash', 'dash']. */
export function pulseSummary(letter) {
  return [...codeOf(letter)].map((symbol) => (symbol === '-' ? 'dash' : 'dot'));
}

/* ------------------------------------------------------------------ */
/* address text helpers (shared with routes.js)                        */
/* ------------------------------------------------------------------ */

/** decodeURIComponent that never throws: malformed escapes are left as typed. */
export function safeDecode(str) {
  const s = String(str ?? '');
  try {
    return decodeURIComponent(s);
  } catch {
    // Decode each run of escapes on its own so one bad byte can't spoil the rest.
    return s.replace(/(?:%[0-9a-f]{2})+/gi, (run) => {
      try {
        return decodeURIComponent(run);
      } catch {
        return run.replace(/%([0-7][0-9a-f])/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));
      }
    });
  }
}

// Latin letters that Unicode decomposition does not split into base + accent.
const FOLD = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i', ħ: 'h' };

/** Lowercase and strip diacritics: 'Café' → 'cafe', 'ＷＯＲＫ' → 'work'. Other characters pass through. */
export function foldText(str) {
  return String(str ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[ßæœøłđðþıħ]/g, (c) => FOLD[c]);
}

/* ------------------------------------------------------------------ */
/* address → call sign                                                 */
/* ------------------------------------------------------------------ */

const MIN_LETTERS = 4;
const MAX_LETTERS = 6;

// Control and bidi-override characters must never reach the screen.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f‎‏‪-‮⁦-⁩]/g;

/**
 * Read the call sign hidden in a missing pathname.
 *
 *   deriveSignal('/wrok')     → W R O K            (all from the radio)
 *   deriveSignal('/basement') → B A S E M E        (first six; the rest still seeds the floor)
 *   deriveSignal('/wo')       → W O + 2 knocks     (padding answers from below)
 *
 * @returns {{ path: string, seed: number, letters: { ch: string, code: string, source: 'radio'|'below' }[] }}
 */
export function deriveSignal(pathname) {
  const decoded = safeDecode(String(pathname ?? '').split(/[?#]/)[0]);

  const path = displayPath(decoded);
  const seed = hash32(seedKey(decoded));

  const chars = foldText(decoded).replace(/[^a-z0-9]/g, '').toUpperCase().slice(0, MAX_LETTERS);
  const letters = [...chars].map((ch) => ({ ch, code: MORSE[ch], source: 'radio' }));

  // Too short to be a call sign: something under the floor knocks the rest.
  const rand = rng(seed);
  while (letters.length < MIN_LETTERS) {
    const ch = ALPHABET[Math.floor(rand() * ALPHABET.length)];
    letters.push({ ch, code: MORSE[ch], source: 'below' });
  }

  return { path, seed, letters };
}

/** The decoded path as shown to the visitor ('' → '/'). */
function displayPath(decoded) {
  const clean = decoded.replace(UNPRINTABLE, '');
  if (!clean) return '/';
  return clean.startsWith('/') ? clean : '/' + clean;
}

/**
 * The string that seeds the encounter: the whole decoded path, case-folded,
 * Unicode-composed, with repeated and trailing slashes removed. /WROK/ and
 * /wrok meet the same listener; /wrok and /w/rok do not.
 */
function seedKey(decoded) {
  const key = decoded.normalize('NFC').toLowerCase().replace(/\/{2,}/g, '/').replace(/\/+$/, '');
  if (!key) return '/';
  return key.startsWith('/') ? key : '/' + key;
}

/* ------------------------------------------------------------------ */
/* timeline                                                            */
/* ------------------------------------------------------------------ */

/** Envelope level at which footsteps stop being masked. */
const MASK_LEVEL = 0.1;

/**
 * Lay a call sign out in time and loop it forever.
 *
 * Durations in units `u`: dot 1u, dash 3u, gap inside a letter 1u, gap
 * between letters 3u × farnsworth, gap before the loop repeats 7u × farnsworth.
 * The first pulse starts at t = 0. Knocks from below share the same timing.
 *
 * The envelope is 1 while a pulse sounds, then releases as exp(-k·dt) with
 * k = ln(10) / tail, so it falls to exactly 0.1 — the mask threshold — `tail`
 * seconds after the pulse ends.
 *
 * @param letters  letter objects from deriveSignal, single characters, or a string ('SOS')
 */
export function createTimeline(letters, { unit = 0.12, farnsworth = 2.2, tail = 0.16 } = {}) {
  const u = finitePositive(unit, 0.12);
  const spread = finitePositive(farnsworth, 2.2);
  const release = Number.isFinite(tail) && tail > 0 ? tail : 0;

  const list = normaliseLetters(letters);
  const pulses = [];
  const letterSpans = [];
  const gapAfter = []; // per pulse: 'intra' | 'letter' | 'word'

  let t = 0;
  list.forEach((letter, letterIndex) => {
    const start = t;
    [...letter.code].forEach((symbol, pulseIndex) => {
      if (pulseIndex > 0) t += u;
      const kind = symbol === '-' ? 'dash' : 'dot';
      const length = kind === 'dash' ? 3 * u : u;
      pulses.push(Object.freeze({
        t0: t, t1: t + length, kind, letterIndex, pulseIndex, source: letter.source, index: pulses.length,
      }));
      gapAfter.push(pulseIndex < letter.code.length - 1 ? 'intra' : 'letter');
      t += length;
    });
    letterSpans.push(Object.freeze({ t0: start, t1: t }));
    t += (letterIndex < list.length - 1 ? 3 : 7) * u * spread;
  });

  const count = pulses.length;
  const duration = count ? t : 7 * u * spread;
  if (count) gapAfter[count - 1] = 'word';
  const onsets = Float64Array.from(pulses, (p) => p.t0);

  /** Wrap any time (negative, huge, NaN) into [0, duration). */
  function wrap(time) {
    if (!Number.isFinite(time)) return 0;
    const r = time % duration;
    const w = r < 0 ? r + duration : r;
    return w < duration ? w : 0;
  }

  /** Index of the last pulse whose onset is at or before `tw` (binary search). */
  function latestPulse(tw) {
    let lo = 0;
    let hi = count - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (onsets[mid] <= tw) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  }

  /** The beacon's state at time `time` (seconds; any value, wraps every loop). */
  function sample(time) {
    const tw = wrap(time);

    if (!count) {
      return {
        t: tw, on: false, level: 0, masked: false, maskKind: null, source: null,
        letterIndex: -1, pulseIndex: -1, letterProgress: 0, gap: 'word', quietFor: tw, nextPulseIn: Infinity,
      };
    }

    // The first onset is at t = 0, so a most recent pulse always exists in this loop.
    const i = latestPulse(tw);
    const p = pulses[i];
    const on = tw < p.t1;
    const since = on ? 0 : tw - p.t1;
    const level = on ? 1 : release > 0 ? Math.pow(10, -since / release) : 0; // = exp(-k·since)
    const masked = level > MASK_LEVEL;

    const gap = on ? 'none' : gapAfter[i];
    let letterIndex = p.letterIndex;
    if (gap === 'letter') letterIndex += 1;
    else if (gap === 'word') letterIndex = 0;

    let letterProgress = 0;
    if (gap === 'none' || gap === 'intra') {
      const span = letterSpans[letterIndex];
      letterProgress = Math.min(1, Math.max(0, (tw - span.t0) / (span.t1 - span.t0)));
    }

    const nextOnset = i + 1 < count ? onsets[i + 1] : duration;

    return {
      t: tw,
      on,
      level,
      masked,
      maskKind: masked ? p.kind : null,
      source: masked ? p.source : null,
      letterIndex,
      pulseIndex: on ? p.pulseIndex : -1,
      letterProgress,
      gap,
      quietFor: masked ? 0 : Math.max(0, since - release),
      nextPulseIn: nextOnset - tw,
    };
  }

  /**
   * Pulse edges crossed between two absolute (unwrapped) times, in order.
   * The window is half-open, [tPrev, tNow): calling it frame after frame with
   * the previous frame's time never repeats or drops an edge, and the very
   * first onset at t = 0 is reported by edges(0, dt).
   * Clamp dt in the caller after long pauses: every loop crossed is reported.
   */
  function edges(tPrev, tNow) {
    const out = [];
    if (!count || !Number.isFinite(tPrev) || !Number.isFinite(tNow) || !(tNow > tPrev)) return out;
    const firstLoop = Math.floor(tPrev / duration);
    const lastLoop = Math.floor(tNow / duration);
    for (let loop = firstLoop; loop <= lastLoop; loop++) {
      const base = loop * duration;
      for (const pulse of pulses) {
        const on = base + pulse.t0;
        const off = base + pulse.t1;
        if (on >= tPrev && on < tNow) out.push({ type: 'on', pulse, t: on });
        if (off >= tPrev && off < tNow) out.push({ type: 'off', pulse, t: off });
      }
    }
    return out;
  }

  return {
    duration,
    unit: u,
    tail: release,
    letters: list,
    pulses: Object.freeze(pulses),
    letterSpans: Object.freeze(letterSpans),
    sample,
    edges,
  };
}

/**
 * Accept deriveSignal letters, bare characters or a string; drop anything
 * without a Morse code. Indices in the timeline refer to this cleaned list.
 */
function normaliseLetters(letters) {
  const items = typeof letters === 'string' ? [...letters] : Array.isArray(letters) ? letters : [];
  const out = [];
  for (const item of items) {
    const code = codeOf(item);
    if (!code) continue;
    const isObject = item && typeof item === 'object';
    const ch = String((isObject ? item.ch : item) ?? '').toUpperCase();
    out.push(Object.freeze({
      ch: MORSE[ch] ? ch : decodeMorse(code) ?? '?',
      code,
      source: isObject && item.source === 'below' ? 'below' : 'radio',
    }));
  }
  return Object.freeze(out);
}

function finitePositive(value, fallback) {
  return Number.isFinite(value) && value > 0 ? value : fallback;
}
