// 404 — the station's sound, fully synthesized with WebAudio (no audio files).
//
// Noise beds, a slow-random modulation curve and the crawlspace's room
// impulse response are rendered into AudioBuffers once; every effect is a
// small graph of oscillators, filters and gains with hand-shaped envelopes.
//
// Ground rules this module keeps:
//   • Silent until setEnabled(true) is called from a user gesture. No
//     AudioContext exists before that, so browsers never log autoplay warnings.
//   • Never loud: master gain 0.25 (≈ −12 dBFS) into a 20:1 limiter whose
//     automatic make-up gain is cancelled (see buildMaster).
//   • While disabled every method is a cheap no-op: no nodes, no timers. The
//     last requested ambience / crawl / transmit / key state is remembered (a
//     few plain fields) so re-enabling joins the scene already in progress.
//   • No console output and no unhandled promise rejections.
//
// LV values are linear peaks *before* the master gain (×0.25 at the output).

const MASTER = 0.25;

// Menu music: the trailer's groove, pre-rendered (tools/trailer/theme.py) as
// 1 bar of lead-in + an 8-bar loop body (2.4 s .. 21.6 s) + 1 bar of tail.
const MUSIC_URL = '/assets/404/audio/theme.mp3';
const MUSIC_LOOP = [2.4, 21.6];
const MUSIC_LV = 2.0; // the file sits at about -20 dBFS RMS; this lands it under the effects
const LIMIT = { threshold: -12, knee: 0, ratio: 20, attack: 0.003, release: 0.25 };

const LV = {
  tone: 0.2, // CW beacon tone
  crackle: 0.5, // band-passed crackle while keyed
  bed: 0.03, // static bed left under the corridor while the radio is quiet
  key: 0.18, // telegraph sidetone
  keyClick: 0.5, // brass contact of the key (narrow-band, so it reads small)
  hum: 0.05, // mains hum
  room: 0.07, // room tone
  drip: 0.14,
  tick: 0.4,
  crawl: 1.1, // continuous scrape at level 1
  knock: 0.8,
  drag: 0.9,
  step: 0.4,
  creak: 0.6,
  creakLoud: 0.9,
  crack: 0.95,
  thump: 0.35,
  door: 0.9,
  caught: 0.55,
  ui: 0.28,
  clink: 0.4, // small metal part on wood
  whoosh: 0.45, // quick throw/flick swish
  lockClick: 0.7, // brass tumbler
  lockWrong: 0.75, // handle rattle (meant to be the loudest prop)
  lockOpen: 0.62, // latch release + thunk
  heart: 0.21, // heartbeat bus gain at level 1
};
// Measured at the output (tools/preview/audio.html, Chrome), peak dBFS:
// knock −13, creak −15 (loud −11), step −20 (masked −28), door −18, caught −13,
// breaker −12, UI −24, clink −16, whoosh −26, lock click −20 / wrong −12 /
// open −14, heartbeat(1) −24. RMS: radio keyed −27, crawl(1) −34, ambience −42.
// 60 overlapping one-shots stay under −10 dBFS thanks to the limiter.

// Gain that brings narrow band-passed sources (|H| peaks at 0 dB, but only a
// sliver of the spectrum passes) back up to a usable level.
const NARROW = 6;

/** Linear make-up gain DynamicsCompressorNode applies (Web Audio spec, knee 0). */
function makeupGain({ threshold, ratio }) {
  const fullRangeDb = threshold + (0 - threshold) / ratio; // curve(0 dBFS)
  return Math.pow(Math.pow(10, -fullRangeDb / 20), 0.6);
}

export function createAudio() {
  const AC = typeof window !== 'undefined' ? window.AudioContext || window.webkitAudioContext : null;

  let ctx = null;
  let enabled = false;
  let disposed = false;
  let gen = 0; // bumps on every setEnabled/dispose to cancel stale async work
  let dead = false; // breaker tripped: hum gone, radio silent until ambience() again
  let applied = null; // ambience scene actually wired into the graph

  let master = null;
  let roomIn = null;
  let buf = null;
  let radio = null;
  let keyer = null;
  let crawler = null;
  let amb = null;
  let heart = null; // heartbeat bus (GainNode); beats are one-shots routed into it

  const want = { scene: 'off', crawl: 0, tx: false, key: false, heart: 0, music: false }; // requested state
  let musicBuf = null;      // decoded theme (kept across mute/unmute)
  let musicLoad = null;     // pending fetch+decode
  let musicSrc = null;      // playing loop
  let musicGain = null;     // its fader
  let musicStopTimer = 0;
  const timers = new Set(); // ambience drip/tick timeouts
  let heartTimer = 0; // heartbeat look-ahead scheduler
  let heartNext = 0; // context time of the next lub
  const active = new Set(); // one-shots still sounding

  /* ---------------------------------------------------------------- */
  /* small helpers                                                     */
  /* ---------------------------------------------------------------- */

  const rnd = (a, b) => a + Math.random() * (b - a);
  const jit = (v, amt) => v * (1 + (Math.random() * 2 - 1) * amt);

  function gainNode(v = 1) {
    const g = ctx.createGain();
    g.gain.value = v;
    return g;
  }

  function biquad(type, freq, q = 0.707) {
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    f.Q.value = q;
    return f;
  }

  function chain(...nodes) {
    for (let i = 0; i < nodes.length - 1; i++) nodes[i].connect(nodes[i + 1]);
    return nodes[nodes.length - 1];
  }

  /** Persistent looping buffer source, started at a random point. */
  function loopSource(buffer, rate = 1) {
    const s = ctx.createBufferSource();
    s.buffer = buffer;
    s.loop = true;
    s.playbackRate.value = rate;
    s.start(0, Math.random() * buffer.duration);
    return s;
  }

  /** Send `node` into the shared room reverb. */
  function send(node, amount) {
    const s = gainNode(amount);
    node.connect(s);
    s.connect(roomIn);
    return s;
  }

  /** Smoothly move a param toward `value` (exponential, never clicks). */
  function glide(param, value, tau, at = ctx.currentTime) {
    param.cancelScheduledValues(at);
    param.setTargetAtTime(value, at, tau);
  }

  /* ---------------------------------------------------------------- */
  /* buffers (generated once per context)                              */
  /* ---------------------------------------------------------------- */

  function makeBuffers() {
    const sr = ctx.sampleRate;

    // Fill `len + fade` samples, then crossfade the overhang into the head so
    // the buffer loops without a seam.
    const loopable = (sec, fill, fade = Math.floor(sr * 0.05)) => {
      const len = Math.floor(sec * sr);
      const tmp = new Float32Array(len + fade);
      fill(tmp);
      for (let i = 0; i < fade; i++) {
        const a = i / fade;
        tmp[i] = tmp[i] * a + tmp[len + i] * (1 - a);
      }
      const b = ctx.createBuffer(1, len, sr);
      b.getChannelData(0).set(tmp.subarray(0, len));
      return b;
    };

    const normalize = (d, peak) => {
      let m = 0;
      for (let i = 0; i < d.length; i++) m = Math.max(m, Math.abs(d[i]));
      if (m > 0) for (let i = 0; i < d.length; i++) d[i] *= peak / m;
    };

    // Periodic smooth random curve in [-1, 1] (cosine-interpolated points).
    const smoothRandom = (d, points) => {
      const pts = Array.from({ length: points }, () => Math.random() * 2 - 1);
      const seg = d.length / points;
      for (let i = 0; i < d.length; i++) {
        const x = i / seg;
        const k = Math.floor(x);
        const f = (1 - Math.cos((x - k) * Math.PI)) / 2;
        d[i] = pts[k % points] * (1 - f) + pts[(k + 1) % points] * f;
      }
    };

    // White noise (one-shots read it from a random offset).
    const white = ctx.createBuffer(1, Math.floor(sr * 1.5), sr);
    const w = white.getChannelData(0);
    for (let i = 0; i < w.length; i++) w[i] = Math.random() * 2 - 1;

    // Pink noise (Paul Kellet's economy filter): room tone, scrapes, scuffs.
    const pink = loopable(3, (d) => {
      let b0 = 0, b1 = 0, b2 = 0;
      for (let i = 0; i < d.length; i++) {
        const x = Math.random() * 2 - 1;
        b0 = 0.99765 * b0 + x * 0.099046;
        b1 = 0.963 * b1 + x * 0.2965164;
        b2 = 0.57 * b2 + x * 1.0526913;
        d[i] = b0 + b1 + b2 + x * 0.1848;
      }
      normalize(d, 0.9);
    });

    // Slow random modulator, bipolar, ~0.2 s between turning points at rate 1.
    const drift = ctx.createBuffer(1, Math.floor(sr * 6), sr);
    smoothRandom(drift.getChannelData(0), 30);

    // Rustle envelope 0..1: irregular bumps of cloth/skin dragging on grit.
    const rustle = ctx.createBuffer(1, Math.floor(sr * 3), sr);
    {
      const d = rustle.getChannelData(0);
      const n = d.length;
      for (let b = 0; b < 30; b++) {
        const c = Math.floor(Math.random() * n);
        const wd = Math.floor(rnd(0.02, 0.14) * sr);
        const a = Math.pow(rnd(0.3, 1), 2);
        for (let j = -wd; j <= wd; j++) d[(c + j + n) % n] += a * 0.5 * (1 + Math.cos((Math.PI * j) / wd));
      }
      for (let i = 0; i < n; i++) d[i] = Math.min(1, d[i]);
    }

    // Weak-AM-signal crackle: fading hiss plus sparse, clustered impulse pops.
    const crackle = ctx.createBuffer(1, Math.floor(sr * 4), sr);
    {
      const d = crackle.getChannelData(0);
      const n = d.length;
      const slow = new Float32Array(n);
      smoothRandom(slow, 16);
      for (let i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * 0.14 * (0.65 + 0.35 * slow[i]);
      const pop = (at, amp) => {
        const len = Math.floor(rnd(0.0002, 0.0025) * sr) + 2;
        for (let j = 0; j < len * 4; j++) d[(at + j) % n] += amp * (Math.random() * 2 - 1) * Math.exp(-j / len);
      };
      for (let p = 0; p < 4 * 34; p++) {
        const at = Math.floor(Math.random() * n);
        pop(at, 0.25 + 0.75 * Math.pow(Math.random(), 3));
        if (Math.random() < 0.2) {
          // a burst of 3–6 smaller pops within ~12 ms
          const k = 3 + Math.floor(Math.random() * 4);
          for (let q = 0; q < k; q++) pop(at + Math.floor(rnd(0.001, 0.012) * sr), rnd(0.1, 0.45));
        }
      }
      for (let i = 0; i < n; i++) d[i] = Math.max(-1, Math.min(1, d[i]));
    }

    // Room impulse response: a small wooden space, darkening as it decays.
    const room = ctx.createBuffer(2, Math.floor(sr * 0.9), sr);
    for (let c = 0; c < 2; c++) {
      const d = room.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < d.length; i++) {
        const t = i / sr;
        const k = 0.32 * Math.exp(-t * 5) + 0.04;
        lp += (Math.random() * 2 - 1 - lp) * k;
        d[i] = t < 0.005 ? 0 : lp * Math.exp((-t * 6.9) / 0.55);
      }
      // early reflections off joists and boards
      for (const [ms, a] of [[7, 0.5], [12, -0.35], [19, 0.3], [31, -0.2]]) {
        d[Math.floor(((ms + c * 1.7) * sr) / 1000)] += a;
      }
    }

    // "Grit" wave for creaks and hinges: sawtooth-like 1/n spectrum but with
    // random phases, so the harmonics don't line up into one sharp edge per
    // cycle. Same timbre through the resonances, far lower crest factor.
    const H = 28;
    const re = new Float32Array(H + 1);
    const im = new Float32Array(H + 1);
    for (let n = 1; n <= H; n++) {
      const ph = Math.random() * Math.PI * 2;
      re[n] = Math.cos(ph) / n;
      im[n] = Math.sin(ph) / n;
    }
    const grit = ctx.createPeriodicWave(re, im);

    return { white, pink, drift, rustle, crackle, room, grit };
  }

  /* ---------------------------------------------------------------- */
  /* persistent graph                                                  */
  /* ---------------------------------------------------------------- */

  function buildMaster() {
    master = gainNode(0);
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = LIMIT.threshold;
    comp.knee.value = LIMIT.knee;
    comp.ratio.value = LIMIT.ratio;
    comp.attack.value = LIMIT.attack;
    comp.release.value = LIMIT.release;
    // The compressor adds automatic make-up gain (+6.8 dB here); cancel it so
    // MASTER really is the output level and the node only limits overlaps.
    const trim = gainNode(1 / makeupGain(LIMIT));
    chain(master, comp, trim, ctx.destination);

    const conv = ctx.createConvolver();
    conv.buffer = buf.room;
    roomIn = gainNode(1);
    chain(roomIn, conv, master);
  }

  /** Radio: CW beacon tone + band-passed crackle behind one gate. */
  function buildRadio() {
    // the station's speaker: no lows, no highs
    const hp = biquad('highpass', 300, 0.7);
    const lp = biquad('lowpass', 3300, 0.7);
    const out = chain(hp, lp, gainNode(1));
    out.connect(master);
    send(out, 0.12);

    const gate = gainNode(0);
    gate.connect(hp);

    // Two sines a few cents apart (slow beating), drifting, with QSB fading.
    const a = ctx.createOscillator();
    const b = ctx.createOscillator();
    a.frequency.value = 620;
    b.frequency.value = 620;
    b.detune.value = 8;
    const toneSum = gainNode(LV.tone);
    a.connect(toneSum);
    chain(b, gainNode(0.35), toneSum);
    const qsb = gainNode(0.8); // 0.8 ± (wobble + fade)
    chain(toneSum, qsb, gate);
    const wob = ctx.createOscillator();
    wob.frequency.value = 5.3;
    chain(wob, gainNode(0.07), qsb.gain);
    chain(loopSource(buf.drift, 0.6), gainNode(0.15), qsb.gain);
    const drift = chain(loopSource(buf.drift, 0.2), gainNode(5)); // ±5 cents
    drift.connect(a.detune);
    drift.connect(b.detune);
    a.start();
    b.start();
    wob.start();

    const crBp = biquad('bandpass', 1500, 0.55);
    chain(loopSource(buf.crackle), crBp);
    const crLvl = gainNode(LV.crackle);
    chain(crBp, crLvl, gate);
    const bed = gainNode(0); // faint static that survives the gate (corridor)
    chain(crBp, bed, hp);

    return { gate, crLvl, bed };
  }

  /** Telegraph key sidetone. */
  function buildKey() {
    const o = ctx.createOscillator();
    o.frequency.value = 700;
    const gate = gainNode(0);
    chain(o, gate, gainNode(LV.key), master);
    o.start();
    return { gate };
  }

  /** Listener crawling: rustled, wandering band of pink noise, muffled by boards. */
  function buildCrawl() {
    const bp = biquad('bandpass', 800, 0.8);
    const am = gainNode(0.15); // 0.15 + rustle(0..0.85)
    const lvl = gainNode(0);
    const lp = biquad('lowpass', 1700, 0.7);
    chain(loopSource(buf.pink, 0.93), bp, am, lvl, lp, master);
    send(lp, 0.3);
    const rustle = loopSource(buf.rustle);
    chain(rustle, gainNode(0.85), am.gain);
    chain(loopSource(buf.drift, 0.7), gainNode(260), bp.frequency);
    return { lvl, rustle };
  }

  /** Mains hum + room tone. */
  function buildAmbience() {
    const bus = gainNode(0);
    bus.connect(master);

    // Transformer hum: 50 Hz with the 100 Hz magnetostriction line on top.
    const imag = new Float32Array([0, 0.45, 1, 0.3, 0.5, 0.14, 0.24, 0.08, 0.12]);
    const hum = ctx.createOscillator();
    hum.setPeriodicWave(ctx.createPeriodicWave(new Float32Array(imag.length), imag));
    hum.frequency.value = 50;
    const humLp = biquad('lowpass', 1100, 0.7);
    const humAm = gainNode(1);
    const humLvl = gainNode(LV.hum);
    chain(hum, humLp, humAm, humLvl, bus);
    chain(loopSource(buf.drift, 0.15), gainNode(0.2), humAm.gain);
    hum.start();

    const roomLp = biquad('lowpass', 700, 0.7);
    const roomLvl = gainNode(LV.room);
    chain(loopSource(buf.pink, 0.87), roomLp, roomLvl, bus);

    return { bus, hum, humLp, humLvl, roomLp, roomLvl };
  }

  /** Create the context and the whole persistent graph. False if unsupported. */
  function boot() {
    if (ctx) return true;
    if (!AC) return false;
    try {
      ctx = new AC({ latencyHint: 'interactive' });
    } catch (_) {
      try {
        ctx = new AC();
      } catch (__) {
        ctx = null;
        return false;
      }
    }
    try {
      buf = makeBuffers();
      buildMaster();
      radio = buildRadio();
      keyer = buildKey();
      crawler = buildCrawl();
      amb = buildAmbience();
      heart = gainNode(0);
      heart.connect(master);
      // iOS unlock: start a 1-sample silent buffer inside the gesture.
      const s = ctx.createBufferSource();
      s.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
      s.connect(ctx.destination);
      s.onended = () => s.disconnect();
      s.start(0);
    } catch (_) {
      teardown();
      return false;
    }
    return true;
  }

  function teardown() {
    const c = ctx;
    ctx = null;
    master = roomIn = buf = radio = keyer = crawler = amb = heart = null;
    musicSrc = musicGain = null;
    active.clear();
    applied = null;
    if (c) {
      try {
        c.close().catch(() => {});
      } catch (_) {
        /* closing an already-closed context */
      }
    }
  }

  /* ---------------------------------------------------------------- */
  /* one-shots                                                         */
  /* ---------------------------------------------------------------- */

  /**
   * A one-shot voice: every node it creates is disconnected when its last
   * source ends. `wet` = send into the room reverb; `at` = start time (default:
   * now); `dest` = where it plays (default: master).
   */
  function shot(wet = 0, at = 0, dest = master) {
    const t = Math.max(at, ctx.currentTime + 0.005); // a hair of lookahead keeps attacks whole
    const nodes = [];
    const srcs = [];
    let live = 0;
    const out = gainNode(1);
    out.connect(dest);
    nodes.push(out);
    if (wet > 0) nodes.push(send(out, wet));

    const finish = () => {
      if (--live > 0) return;
      for (const n of nodes) {
        try {
          n.disconnect();
        } catch (_) {
          /* already disconnected */
        }
      }
      nodes.length = 0;
      srcs.length = 0;
      active.delete(s);
    };

    const play = (src, t0, t1, offset) => {
      nodes.push(src);
      srcs.push(src);
      live++;
      src.onended = finish;
      if (offset === undefined) src.start(t0);
      else src.start(t0, offset);
      src.stop(t1);
      return src;
    };

    const s = {
      t,
      out,
      gain(v = 0) {
        const g = gainNode(v);
        nodes.push(g);
        return g;
      },
      filter(type, f, q) {
        const b = biquad(type, f, q);
        nodes.push(b);
        return b;
      },
      /** `type` is an oscillator type name or a PeriodicWave. */
      osc(type, f, t0, t1) {
        const o = ctx.createOscillator();
        if (typeof type === 'string') o.type = type;
        else o.setPeriodicWave(type);
        o.frequency.setValueAtTime(f, t0);
        return play(o, t0, t1);
      },
      noise(buffer, t0, t1, rate = 1) {
        const n = ctx.createBufferSource();
        n.buffer = buffer;
        n.loop = true;
        n.playbackRate.value = rate;
        return play(n, t0, t1, Math.random() * buffer.duration);
      },
      /** Gain with a percussive envelope: linear attack, exponential decay. */
      env(t0, peak, attack, tau) {
        const g = s.gain(0);
        g.gain.setValueAtTime(0, t0);
        g.gain.linearRampToValueAtTime(peak, t0 + attack);
        g.gain.setTargetAtTime(0, t0 + attack, tau);
        return g;
      },
      kill() {
        for (const src of srcs) {
          try {
            src.stop();
          } catch (_) {
            /* not started / already stopped */
          }
        }
      },
    };
    active.add(s);
    return s;
  }

  /** Decaying (optionally gliding) oscillator into `dest`. */
  function ping(s, dest, type, t, f0, f1, glideT, peak, attack, tau) {
    const o = s.osc(type, f0, t, t + attack + tau * 7);
    if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + glideT);
    chain(o, s.env(t, peak, attack, tau), dest);
    return o;
  }

  /** Filtered noise burst into `dest`. */
  function burst(s, dest, buffer, t, type, f, q, peak, attack, tau) {
    const flt = s.filter(type, f, q);
    chain(s.noise(buffer, t, t + attack + tau * 7), flt, s.env(t, peak, attack, tau), dest);
    return flt;
  }

  /** Stick-slip grain: a jittered square LFO gating the signal (rate Hz, depth 0..1). */
  function stickSlip(s, t0, t1, rate, depth, jitter = 0.35) {
    const am = s.gain(1 - depth / 2);
    const lfo = s.osc('square', rate, t0, t1);
    chain(lfo, s.gain(depth / 2), am.gain);
    chain(s.noise(buf.drift, t0, t1, 7), s.gain(rate * jitter), lfo.frequency);
    return am;
  }

  /** Short drag/scrape (the long half of a knocked dash). */
  function drag(s, dest, t, dur, peak) {
    const end = t + dur + 0.15;
    const bp = s.filter('bandpass', 620, 2.2);
    bp.frequency.setValueAtTime(620, t);
    bp.frequency.exponentialRampToValueAtTime(1050, t + dur);
    const slip = stickSlip(s, t, end, 34, 0.7);
    const g = s.gain(0);
    g.gain.setValueAtTime(0, t);
    g.gain.linearRampToValueAtTime(peak, t + 0.04);
    g.gain.linearRampToValueAtTime(peak * 0.6, t + dur * 0.8);
    g.gain.setTargetAtTime(0, t + dur * 0.8, 0.03);
    chain(s.noise(buf.pink, t, end), bp, slip, g, dest);
  }

  /**
   * Metallic strike: inharmonic partials [ratio, amp, tau] above `f`, each
   * slightly detuned per call, plus a contact click at `clickF`.
   */
  function metal(s, dest, t, f, partials, peak, clickF, clickAmp) {
    for (const [ratio, amp, tau] of partials) {
      ping(s, dest, 'sine', t, f * ratio * jit(1, 0.03), f * ratio, 0, peak * amp, 0.0005, tau);
    }
    burst(s, dest, buf.white, t, 'bandpass', clickF, 1.5, peak * clickAmp, 0.0003, 0.0018);
  }

  /** One low heart thump (lub or dub) at `t`, `a` = relative strength. */
  function thump(s, t, a) {
    ping(s, s.out, 'sine', t, 58, 41, 0.08, a, 0.008, 0.06);
    ping(s, s.out, 'sine', t, 116, 84, 0.06, a * 0.45, 0.006, 0.04); // audible on small speakers
    burst(s, s.out, buf.pink, t, 'lowpass', 260, 0.7, a * 0.8, 0.006, 0.03);
  }

  // Heartbeat: a look-ahead scheduler places lub-dub pairs on the context
  // clock ~0.25 s ahead; the bus gain carries the (smoothed) level.
  function heartTick() {
    heartTimer = 0;
    if (!enabled || want.heart <= 0) return;
    const now = ctx.currentTime;
    if (heartNext < now + 0.02) heartNext = now + 0.05;
    while (heartNext < now + 0.25) {
      const period = 60 / (60 + 50 * want.heart); // 60 → 110 bpm
      const s = shot(0, heartNext, heart);
      thump(s, s.t, 1); // lub
      thump(s, s.t + 0.12 + 0.18 * period, 0.7); // dub
      heartNext += period;
    }
    heartTimer = setTimeout(heartTick, 120);
  }

  function stopHeart() {
    if (heartTimer) clearTimeout(heartTimer);
    heartTimer = 0;
  }

  function setHeart(level) {
    glide(heart.gain, LV.heart * level, 0.35);
    if (level > 0) {
      if (!heartTimer) heartTick();
    } else {
      stopHeart(); // beats already queued fade out with the bus
    }
  }

  /* ---------------------------------------------------------------- */
  /* ambience                                                          */
  /* ---------------------------------------------------------------- */

  function stopTimers() {
    for (const id of timers) clearTimeout(id);
    timers.clear();
  }

  /** Re-arm `fn` at random intervals while enabled and in the corridor. */
  function every(fn, min, max) {
    const id = setTimeout(() => {
      timers.delete(id);
      if (!enabled || dead || applied !== 'corridor') return;
      fn();
      every(fn, min, max);
    }, rnd(min, max) * 1000);
    timers.add(id);
  }

  /** Distant water drop: a rising sine "plink", mostly reverb. */
  function drip() {
    const s = shot(0.7);
    const t = s.t;
    const v = LV.drip * jit(1, 0.3);
    const f = jit(900, 0.25);
    const lp = s.filter('lowpass', 2400, 0.7);
    lp.connect(s.out);
    ping(s, lp, 'sine', t, f, f * 1.9, 0.03, v, 0.002, 0.025);
    if (Math.random() < 0.3) ping(s, lp, 'sine', t + jit(0.12, 0.3), f * 1.1, f * 2, 0.03, v * 0.4, 0.002, 0.02);
  }

  /** Pipe/joist settling tick. */
  function tick() {
    const s = shot(0.6);
    const t = s.t;
    const v = LV.tick * jit(1, 0.3);
    burst(s, s.out, buf.white, t, 'bandpass', jit(3200, 0.25), 3, v, 0.0005, 0.003);
    if (Math.random() < 0.4) burst(s, s.out, buf.white, t + jit(0.09, 0.4), 'bandpass', jit(2600, 0.2), 3, v * 0.6, 0.0005, 0.003);
  }

  function applyScene(scene) {
    stopTimers();
    applied = scene;
    const t = ctx.currentTime;
    if (dead) {
      // power restored after a breaker trip: hum spins back up
      dead = false;
      glide(amb.hum.frequency, 50, 0.08, t);
    }
    if (scene === 'off') {
      glide(amb.bus.gain, 0, 0.25, t);
      glide(radio.bed.gain, 0, 0.2, t);
      return;
    }
    const corridor = scene === 'corridor';
    glide(amb.bus.gain, 1, 0.5, t);
    glide(amb.humLvl.gain, LV.hum * (corridor ? 1.1 : 1), 0.3, t);
    glide(amb.humLp.frequency, corridor ? 340 : 1100, 0.4, t);
    glide(amb.roomLp.frequency, corridor ? 380 : 700, 0.4, t);
    glide(amb.roomLvl.gain, LV.room * (corridor ? 1.2 : 1), 0.4, t);
    glide(radio.bed.gain, corridor ? LV.bed : 0, 0.5, t);
    if (corridor) {
      every(drip, 3.5, 9);
      every(tick, 5, 13);
    }
  }

  /* ---------------------------------------------------------------- */
  /* gates                                                             */
  /* ---------------------------------------------------------------- */

  // Open/close a persistent gate. Opening schedules a fail-safe release in case
  // the "off" call never comes (e.g. the driving loop stalls in a hidden tab).
  function gate(param, open, attack, release, failsafe) {
    const t = ctx.currentTime;
    param.cancelScheduledValues(t);
    if (open) {
      param.setTargetAtTime(1, t, attack);
      param.setTargetAtTime(0, t + failsafe, release);
    } else {
      param.setTargetAtTime(0, t, release);
    }
  }

  const TX_ATTACK = 0.002; // τ → ~6 ms to 95 %
  const TX_RELEASE = 0.013; // τ → ~40 ms to 95 %

  function setTx(on) {
    if (on) radio.crLvl.gain.setTargetAtTime(LV.crackle * rnd(0.75, 1.2), ctx.currentTime, 0.01); // each pulse a little different
    gate(radio.gate.gain, on, TX_ATTACK, TX_RELEASE, 2.5);
  }

  function setCrawl(level) {
    const t = ctx.currentTime;
    glide(crawler.lvl.gain, LV.crawl * Math.pow(level, 1.3), 0.15, t);
    glide(crawler.rustle.playbackRate, 0.7 + 0.8 * level, 0.3, t); // faster movement, busier rustle
  }

  /** Bring the persistent voices back in line with the requested state. */
  function restore() {
    glide(master.gain, MASTER, 0.05);
    applied = null;
    applyScene(want.scene);
    setCrawl(want.crawl);
    if (want.tx) setTx(true);
    if (want.key) gate(keyer.gate.gain, true, 0.0015, 0.004, 10);
    setHeart(want.heart);
    if (want.music) setMusic(true);
  }

  /** Fetch and decode the theme once; resolves to the AudioBuffer or null. */
  function loadMusic() {
    if (musicBuf) return Promise.resolve(musicBuf);
    if (!musicLoad) {
      musicLoad = fetch(MUSIC_URL)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error('theme'))))
        .then((data) => new Promise((res, rej) => ctx.decodeAudioData(data, res, rej)))
        .then((b) => { musicBuf = b; return b; })
        .catch(() => { musicLoad = null; return null; });
    }
    return musicLoad;
  }

  /** Fade the menu theme in (looping) or out. */
  function setMusic(on) {
    if (!ctx || !master) return;
    clearTimeout(musicStopTimer);
    if (!on) {
      if (musicGain) glide(musicGain.gain, 0, 0.35);
      musicStopTimer = setTimeout(() => {
        if (want.music || !musicSrc) return;
        try { musicSrc.stop(); } catch { /* already stopped */ }
        musicSrc.disconnect();
        musicSrc = null;
      }, 2000);
      return;
    }
    if (!musicGain) {
      musicGain = gainNode(0);
      musicGain.connect(master);
    }
    if (musicSrc) { glide(musicGain.gain, MUSIC_LV, 0.6); return; }
    loadMusic().then((b) => {
      if (!b || !ctx || !enabled || !want.music || musicSrc) return;
      const src = ctx.createBufferSource();
      src.buffer = b;
      src.loop = true;
      src.loopStart = MUSIC_LOOP[0];
      src.loopEnd = Math.min(MUSIC_LOOP[1], b.duration);
      src.connect(musicGain);
      src.start(ctx.currentTime + 0.05, MUSIC_LOOP[0]);
      musicSrc = src;
      glide(musicGain.gain, MUSIC_LV, 0.6);
    });
  }

  /** Called once the master has faded out: zero voices, stop one-shots. */
  function hush() {
    const t = ctx.currentTime;
    for (const p of [radio.gate.gain, keyer.gate.gain, crawler.lvl.gain, heart.gain]) {
      p.cancelScheduledValues(t);
      p.setValueAtTime(0, t);
    }
    for (const s of active) s.kill();
    if (musicSrc) {
      try { musicSrc.stop(); } catch { /* already stopped */ }
      musicSrc.disconnect();
      musicSrc = null;
    }
    if (musicGain) { musicGain.gain.cancelScheduledValues(t); musicGain.gain.setValueAtTime(0, t); }
  }

  /* ---------------------------------------------------------------- */
  /* public API                                                        */
  /* ---------------------------------------------------------------- */

  return {
    get enabled() {
      return enabled;
    },

    /** Menu music on/off. Remembered while sound is off; plays once it's on. */
    music(on) {
      want.music = !!on;
      if (enabled) setMusic(want.music);
    },

    /**
     * Turn sound on/off. Resolves to the resulting enabled state. The first
     * `true` must come from a user gesture (it creates/resumes the context).
     */
    setEnabled(on) {
      on = !!on;
      if (disposed) return Promise.resolve(false);
      const my = ++gen;

      if (!on) {
        if (!enabled) return Promise.resolve(false);
        enabled = false;
        applied = null;
        stopTimers();
        stopHeart();
        glide(master.gain, 0, 0.02);
        return new Promise((resolve) => {
          setTimeout(() => {
            if (my !== gen || enabled || !ctx) return resolve(enabled);
            hush();
            Promise.resolve(ctx.suspend()).then(
              () => resolve(false),
              () => resolve(false),
            );
          }, 130);
        });
      }

      // Without any user activation yet, creating a context only produces a
      // console warning and a suspended context, so refuse quietly.
      const ua = typeof navigator !== 'undefined' ? navigator.userActivation : null;
      if (!ctx && ua && !ua.hasBeenActive) return Promise.resolve(false);
      if (!boot()) return Promise.resolve(false);

      enabled = true;
      let resumed;
      try {
        resumed = Promise.resolve(ctx.state === 'running' ? undefined : ctx.resume());
      } catch (err) {
        resumed = Promise.reject(err);
      }
      restore();
      return resumed.then(
        () => enabled,
        () => {
          if (my === gen) {
            enabled = false;
            applied = null;
            stopTimers();
            stopHeart();
          }
          return false;
        },
      );
    },

    /** Gate the radio (CW tone + crackle). 'below' pulses are knocks, not radio. */
    transmit(on, source = 'radio') {
      on = !!on;
      if (on && source === 'below') return;
      if (on === want.tx) return;
      want.tx = on;
      if (!enabled || (on && dead)) return;
      setTx(on);
    },

    /** Knuckles on the boards from below: 'dot' = thud, 'dash' = thud + drag. */
    knock(kind = 'dot') {
      if (!enabled) return;
      const s = shot(0.3);
      const t = s.t;
      const v = LV.knock * jit(1, 0.12);
      const p = jit(1, 0.05);
      const lp = s.filter('lowpass', 2000, 0.5); // heard through the wood
      lp.connect(s.out);
      // low thud, felt more than heard: 90 → 55 Hz
      ping(s, lp, 'sine', t, 90 * p, 55 * p, 0.11, v * 0.8, 0.003, 0.07);
      // plank modes excited by the knuckle (inharmonic, short)
      for (const [ratio, amp, tau] of [[1, 0.5, 0.05], [1.93, 0.32, 0.032], [3.1, 0.18, 0.02], [4.6, 0.1, 0.012]]) {
        const f = 182 * p * ratio;
        ping(s, lp, 'sine', t, f * 1.02, f, 0.02, v * amp, 0.001, tau);
      }
      // knuckle contact click
      burst(s, lp, buf.white, t, 'bandpass', 1300, 1.2, v * 0.6, 0.0005, 0.004);
      if (kind === 'dash') drag(s, lp, t + 0.07, 0.26, LV.drag * jit(1, 0.1));
    },

    /** A soft boot on wood (heel, then toe). Masked = under the crackle. */
    footstep(masked = false) {
      if (!enabled) return;
      masked = !!masked;
      const s = shot(masked ? 0.05 : 0.12);
      const t = s.t;
      const v = LV.step * jit(1, 0.15) * (masked ? 0.4 : 1);
      const p = jit(1, 0.08);
      const lp = s.filter('lowpass', (masked ? 650 : 3000) * jit(1, 0.15), 0.6);
      lp.connect(s.out);
      ping(s, lp, 'sine', t, 118 * p, 72 * p, 0.06, v * 0.9, 0.004, 0.035);
      burst(s, lp, buf.pink, t, 'bandpass', jit(600, 0.2), 0.9, v * 1.6, 0.003, 0.03);
      const t2 = t + jit(0.06, 0.25);
      ping(s, lp, 'sine', t2, 140 * p, 90 * p, 0.04, v * 0.4, 0.003, 0.025);
      burst(s, lp, buf.pink, t2, 'bandpass', jit(900, 0.2), 1.1, v * 0.9, 0.002, 0.02);
      if (!masked) burst(s, lp, buf.white, t, 'highpass', 2600, 0.7, v * 0.12, 0.001, 0.006); // grit
    },

    /** Board creak: stick-slip sawtooth through gliding wood resonances. */
    creak(loud = false) {
      if (!enabled) return;
      loud = !!loud;
      const s = shot(loud ? 0.25 : 0.15);
      const t = s.t;
      const r = () => jit(1, 0.1);
      const dur = (loud ? 0.9 : 0.42) * r();
      const peak = (loud ? LV.creakLoud : LV.creak) * r();
      const f0 = (loud ? 88 : 150) * r();
      const fc = (loud ? 620 : 1050) * r();
      const end = t + dur + 0.05;

      const saw = s.osc(buf.grit, f0, t, end);
      saw.frequency.exponentialRampToValueAtTime(f0 * (loud ? 0.7 : 0.82), t + dur * 0.75);
      saw.frequency.exponentialRampToValueAtTime(f0 * (loud ? 0.78 : 0.86), t + dur);
      const slip = stickSlip(s, t, end, (loud ? 24 : 42) * r(), 0.8);
      saw.connect(slip);

      const env = s.gain(0); // swell – sag – release
      env.gain.setValueAtTime(0, t);
      env.gain.linearRampToValueAtTime(peak * 0.6, t + 0.035);
      env.gain.linearRampToValueAtTime(peak, t + dur * 0.4);
      env.gain.linearRampToValueAtTime(peak * 0.55, t + dur * 0.8);
      env.gain.linearRampToValueAtTime(0, t + dur);
      env.connect(s.out);

      const bands = [[1, 7, 1], [1.72, 9, 0.6], [2.65, 11, 0.35], [0.5, 4, loud ? 0.7 : 0.25]];
      for (const [mult, q, amp] of bands) {
        const f = fc * mult;
        const bp = s.filter('bandpass', f, q);
        bp.frequency.setValueAtTime(f, t);
        bp.frequency.exponentialRampToValueAtTime(f * (loud ? 0.8 : 0.9), t + dur);
        chain(slip, bp, s.gain(amp * NARROW), env);
      }
    },

    /** Continuous scrape of the listener moving, 0..1 (smoothed). */
    crawl(level) {
      level = Math.max(0, Math.min(1, Number(level) || 0));
      if (Math.abs(level - want.crawl) < 0.005) return;
      want.crawl = level;
      if (!enabled) return;
      setCrawl(level);
    },

    /** Breaker trip: one dry crack and a small thump, then the hum dies. */
    breaker() {
      if (!enabled) return;
      const s = shot(0.2);
      const t = s.t;
      burst(s, s.out, buf.white, t, 'highpass', 500, 0.6, LV.crack, 0.0006, 0.011);
      burst(s, s.out, buf.white, t + 0.028, 'bandpass', 3000, 0.8, LV.crack * 0.45, 0.0004, 0.006);
      burst(s, s.out, buf.white, t + 0.061, 'bandpass', 2200, 0.8, LV.crack * 0.25, 0.0004, 0.004);
      ping(s, s.out, 'sine', t, 50, 50, 0, LV.thump, 0.004, 0.06);
      ping(s, s.out, 'sine', t, 100, 96, 0.1, LV.thump * 0.5, 0.004, 0.04);

      // Power gone: hum winds down, radio and key fall silent, drips stop, the music cuts.
      dead = true;
      want.music = false;
      if (musicGain) glide(musicGain.gain, 0, 0.015);
      stopTimers();
      const at = t + 0.02;
      glide(amb.hum.frequency, 30, 0.45, at);
      glide(amb.humLvl.gain, 0, 0.16, at);
      glide(amb.roomLvl.gain, LV.room * 0.5, 0.5, at);
      glide(radio.gate.gain, 0, 0.01, at);
      glide(radio.bed.gain, 0, 0.05, at);
      glide(keyer.gate.gain, 0, 0.01, at);
    },

    /** Door: latch clicks, hinge squeal, a breath of air. */
    door() {
      if (!enabled) return;
      const s = shot(0.25);
      const t = s.t;
      const v = LV.door;
      burst(s, s.out, buf.white, t, 'bandpass', 3200, 2, v * 1.5, 0.0005, 0.005);
      ping(s, s.out, 'sine', t, 2150, 2150, 0, v * 0.22, 0.001, 0.03);
      const t2 = t + 0.075;
      burst(s, s.out, buf.white, t2, 'bandpass', 2400, 2, v * 1.1, 0.0005, 0.006);
      ping(s, s.out, 'sine', t2, 1720, 1720, 0, v * 0.18, 0.001, 0.04);

      const h0 = t + 0.16;
      const hd = 0.62;
      const saw = s.osc(buf.grit, 210, h0, h0 + hd + 0.05);
      saw.frequency.exponentialRampToValueAtTime(265, h0 + hd);
      const slip = stickSlip(s, h0, h0 + hd + 0.05, 30, 0.75);
      const bp = s.filter('bandpass', 1250, 9);
      bp.frequency.setValueAtTime(1250, h0);
      bp.frequency.exponentialRampToValueAtTime(1500, h0 + hd);
      const env = s.gain(0);
      env.gain.setValueAtTime(0, h0);
      env.gain.linearRampToValueAtTime(v * 0.5 * NARROW, h0 + 0.12);
      env.gain.linearRampToValueAtTime(v * 0.35 * NARROW, h0 + hd * 0.8);
      env.gain.linearRampToValueAtTime(0, h0 + hd);
      chain(saw, slip, bp, env, s.out);

      const air = s.noise(buf.pink, h0, h0 + 1.0);
      const airLp = s.filter('lowpass', 500, 0.7);
      const airG = s.gain(0);
      airG.gain.setValueAtTime(0, h0);
      airG.gain.linearRampToValueAtTime(v * 0.35, h0 + 0.4);
      airG.gain.linearRampToValueAtTime(0, h0 + 0.98);
      chain(air, airLp, airG, s.out);
    },

    /** Caught: a muffled static swell over a heartbeat-like thump. ≤ 1 s, no voice. */
    caught() {
      if (!enabled) return;
      const s = shot(0.3);
      const t = s.t;
      const v = LV.caught;
      const bp = s.filter('bandpass', 1100, 0.6);
      const lp = s.filter('lowpass', 450, 0.7);
      lp.frequency.setValueAtTime(450, t);
      lp.frequency.exponentialRampToValueAtTime(2600, t + 0.55);
      lp.frequency.exponentialRampToValueAtTime(600, t + 0.95);
      const g = s.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v, t + 0.55);
      g.gain.linearRampToValueAtTime(0, t + 0.95);
      chain(s.noise(buf.crackle, t, t + 0.97), bp, lp, g, s.out);

      for (const [dt, a] of [[0.06, 1], [0.29, 0.7]]) {
        const tb = t + dt; // lub … dub
        ping(s, s.out, 'sine', tb, 64, 44, 0.09, v * 1.1 * a, 0.006, 0.06);
        ping(s, s.out, 'sine', tb, 128, 90, 0.07, v * 0.5 * a, 0.005, 0.04);
        burst(s, s.out, buf.pink, tb, 'lowpass', 320, 0.7, v * 0.9 * a, 0.004, 0.03);
      }
    },

    /** Menu feedback: 'move' tick, 'select' rising pair, 'back' falling pair. */
    ui(kind = 'move') {
      if (!enabled) return;
      const s = shot(0.05);
      const t = s.t;
      const v = LV.ui;
      if (kind === 'select') {
        ping(s, s.out, 'triangle', t, 880, 880, 0, v, 0.002, 0.012);
        ping(s, s.out, 'triangle', t + 0.055, 1320, 1320, 0, v, 0.002, 0.018);
      } else if (kind === 'back') {
        ping(s, s.out, 'triangle', t, 990, 990, 0, v * 0.9, 0.002, 0.012);
        ping(s, s.out, 'triangle', t + 0.055, 660, 660, 0, v * 0.9, 0.002, 0.018);
      } else {
        ping(s, s.out, 'triangle', t, 1250, 1250, 0, v * 0.7, 0.001, 0.006);
        burst(s, s.out, buf.white, t, 'bandpass', 3000, 2, v * 1.2, 0.0005, 0.002);
      }
    },

    /** Telegraph key: ~700 Hz sidetone while held, plus the brass contact click. */
    key(down) {
      down = !!down;
      if (down === want.key) return;
      want.key = down;
      if (!enabled || dead) return;
      gate(keyer.gate.gain, down, 0.0015, 0.004, 10);
      const s = shot(0.05);
      burst(s, s.out, buf.white, s.t, 'bandpass', down ? 2600 : 3400, 1.5, LV.keyClick * (down ? 1 : 0.6), 0.0005, 0.003);
    },

    /** Small metal object (bolt, bottle cap) landing on wood and bouncing. */
    clink() {
      if (!enabled) return;
      const s = shot(0.2);
      const t = s.t;
      const v = LV.clink * jit(1, 0.12);
      const f = rnd(2000, 2500);
      // bright, very short inharmonic ring (~2–5 kHz)
      const partials = [[1, 0.5, 0.03], [1.36, 0.38, 0.022], [1.74, 0.3, 0.016], [2.09, 0.2, 0.011]];
      const wood = (tb, a) => {
        ping(s, s.out, 'sine', tb, 260 * jit(1, 0.1), 220, 0.02, v * 0.45 * a, 0.001, 0.014);
        ping(s, s.out, 'sine', tb, 540 * jit(1, 0.1), 500, 0.015, v * 0.25 * a, 0.001, 0.008);
      };
      metal(s, s.out, t, f, partials, v, 5200, 1.2);
      wood(t, 1);
      // one or two smaller bounces, quicker each time
      let tb = t + rnd(0.07, 0.11);
      metal(s, s.out, tb, f * jit(1, 0.02), partials, v * 0.45, 5200, 1);
      wood(tb, 0.5);
      if (Math.random() < 0.7) {
        tb += rnd(0.035, 0.055);
        metal(s, s.out, tb, f * jit(1, 0.02), partials, v * 0.2, 5200, 0.8);
      }
    },

    /** A quick soft flick/throw: ~120 ms band-passed noise swish. */
    whoosh() {
      if (!enabled) return;
      const s = shot(0.1);
      const t = s.t;
      const dur = jit(0.12, 0.15);
      const v = LV.whoosh * jit(1, 0.15);
      const bp = s.filter('bandpass', 450, 1.1);
      bp.frequency.setValueAtTime(jit(450, 0.2), t);
      bp.frequency.exponentialRampToValueAtTime(jit(2400, 0.2), t + dur * 0.6);
      bp.frequency.exponentialRampToValueAtTime(1500, t + dur);
      const g = s.gain(0);
      g.gain.setValueAtTime(0, t);
      g.gain.linearRampToValueAtTime(v, t + dur * 0.45);
      g.gain.linearRampToValueAtTime(0, t + dur);
      chain(s.noise(buf.white, t, t + dur + 0.02), bp, g, s.out);
    },

    /**
     * Lock sounds: 'click' brass tumbler, 'wrong' handle rattle (3–4 knocks
     * over ~350 ms), 'open' heavy latch release + low thunk.
     */
    lock(kind = 'click') {
      if (!enabled) return;
      const s = shot(0.2);
      const t = s.t;
      if (kind === 'wrong') {
        const v = LV.lockWrong * jit(1, 0.08);
        const f = rnd(780, 880);
        const partials = [[1, 0.5, 0.05], [1.58, 0.4, 0.035], [2.31, 0.3, 0.025], [3.17, 0.2, 0.018], [4.1, 0.12, 0.012]];
        const hits = [[0, 1], [rnd(0.08, 0.1), 0.75], [rnd(0.17, 0.2), 0.9], [rnd(0.27, 0.31), 0.55]];
        if (Math.random() < 0.3) hits.pop(); // sometimes only three
        for (const [dt, a] of hits) {
          const th = t + dt;
          metal(s, s.out, th, f * jit(1, 0.04), partials, v * a, 2500, 1.4);
          ping(s, s.out, 'sine', th, 140, 100, 0.04, v * 0.55 * a, 0.002, 0.04); // the door shakes
        }
      } else if (kind === 'open') {
        const v = LV.lockOpen * jit(1, 0.06);
        metal(s, s.out, t, rnd(620, 700), [[1, 0.45, 0.04], [1.7, 0.35, 0.03], [2.6, 0.25, 0.02], [3.9, 0.15, 0.012]], v, 1800, 1.5);
        const tt = t + 0.05; // bolt drops home
        ping(s, s.out, 'sine', tt, 110, 65, 0.08, v, 0.003, 0.07);
        ping(s, s.out, 'sine', tt, 230, 180, 0.04, v * 0.4, 0.002, 0.03);
        burst(s, s.out, buf.pink, tt, 'lowpass', 400, 0.7, v * 0.9, 0.002, 0.02);
      } else {
        const v = LV.lockClick * jit(1, 0.1);
        burst(s, s.out, buf.white, t, 'bandpass', jit(4200, 0.1), 2.5, v * 1.5, 0.0003, 0.0018);
        ping(s, s.out, 'sine', t, jit(3300, 0.05), 3300, 0, v * 0.3, 0.0005, 0.006);
        burst(s, s.out, buf.white, t + jit(0.012, 0.2), 'bandpass', jit(3600, 0.1), 2.5, v * 0.8, 0.0003, 0.0015); // pin settles
      }
    },

    /** Continuous low lub-dub; level 0..1 sets gain (smoothed) and 60→110 bpm. 0 stops it. */
    heartbeat(level) {
      level = Math.max(0, Math.min(1, Number(level) || 0));
      if (Math.abs(level - want.heart) < 0.005 && (level > 0 || want.heart === 0)) return;
      want.heart = level;
      if (!enabled) return;
      setHeart(level);
    },

    /** Background bed for a scene: 'map' | 'corridor' | 'off'. */
    ambience(scene) {
      scene = scene === 'map' || scene === 'corridor' ? scene : 'off';
      want.scene = scene;
      if (!enabled) return;
      if (scene === applied && !dead) return;
      applyScene(scene);
    },

    /** Release everything; the instance is inert afterwards. */
    dispose() {
      disposed = true;
      enabled = false;
      gen++;
      stopTimers();
      stopHeart();
      teardown();
    },
  };
}
