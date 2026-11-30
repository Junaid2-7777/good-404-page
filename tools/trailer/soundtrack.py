#!/usr/bin/env python3
"""Procedural soundtrack + SFX for the "404" trailer (haunted radio-beacon station).

Usage:
    python -I tools/trailer/soundtrack.py <events.json> <out.wav>

Writes a 48 kHz, stereo, 16-bit PCM WAV exactly `duration` seconds long.
Pure Python 3 + numpy: every sound is synthesised here, nothing is sampled.

Input JSON (times in seconds from video start):
    {"fps": 30, "duration": 46.0,
     "music":  [{"t": 0, "cue": "intro"}, {"t": 3.1, "cue": "groove"}, ...],
     "events": [{"t": 1.2, "type": "key"},
                {"t": 4.0, "type": "tone", "on": true}, ...]}

Music (C minor, 100 BPM, 16th = 0.15 s). Each cue lasts until the next one.
    intro / groove / tense / chase / outro  musical cues. They start on the next
        beat of the grid of the section that is playing (anchored at that
        section's start), or immediately when nothing is playing.
    stop     instant silence (6 ms fade), SFX keep ringing.
    breaker  the playing music stutters, pitch-drops and crushes to nothing (~1 s).
    end      the playing music fades out over 1.2 s.
    stop / breaker / end act immediately (no beat snapping).
The effective start of every section is printed so captions can be lined up.

Events: key, enter, tone{on}, telegraph{on}, knock{kind: dot|dash},
footstep{masked}, creak{loud}, crawl{level 0..1}, heartbeat{level 0..1},
caught, clink, whoosh, lock{kind: click|wrong|open}, door, breaker, static,
ui{kind: move|select}, pop, sting{kind: fail|success|reveal|record}.
tone / telegraph are gated between an on:true and the next on:false event.
crawl / heartbeat hold the most recent level (smoothed); level 0 switches off.
Unknown types are ignored. Randomisation is seeded, so renders are repeatable.
"""

import json
import math
import sys
import time
import wave

import numpy as np

SR = 48000
TAU = 2.0 * math.pi
SEED = 404

BPM = 100.0
BEAT = 60.0 / BPM                  # 0.6 s
STEP = BEAT / 4.0                  # 16th note, 0.15 s
STEP_N = int(round(STEP * SR))     # 7200 samples
BAR_N = 16 * STEP_N

MUSIC_CUES = ('intro', 'groove', 'tense', 'chase', 'outro')
CONTROL_CUES = ('stop', 'breaker', 'end')
# Calibrated loudness of each musical cue (stereo RMS, dBFS) before the master.
MUSIC_RMS_DB = {'intro': -21.0, 'groove': -18.0, 'tense': -20.0,
                'chase': -17.5, 'outro': -17.5}
END_FADE = 1.2
GLITCH_LEN = 1.0
XFADE = 0.04
STOP_FADE = 0.006

# Relative voice gains inside the music bus (each cue is then calibrated to
# MUSIC_RMS_DB, so only the balance matters here).
MIX = {
    'bass': 0.34, 'lead': 0.36, 'lead_echo': 0.36, 'lead2': 0.22, 'arp': 0.22,
    'kick': 0.52, 'snare': 0.55, 'hat': 0.6, 'ohat': 0.4, 'crash': 0.3,
    'drone': 0.37, 'pulse': 0.7, 'whine': 0.08, 'lub': 1.15, 'dub': 0.8,
    'pad': 0.3, 'morse': 0.42,
}

DUCK_DB = 6.0
TARGET_LUFS = -14.0
LIMIT_CEIL_DB = -1.5
TRUE_PEAK_DB = -1.0


# ----------------------------------------------------------------------------
# small helpers
# ----------------------------------------------------------------------------

def ns(sec):
    return int(round(sec * SR))


def tv(n):
    return np.arange(n) / SR


def mtof(m):
    return 440.0 * 2.0 ** ((np.asarray(m, dtype=float) - 69.0) / 12.0)


def undb(d):
    return 10.0 ** (np.asarray(d, dtype=float) / 20.0)


def todb(x):
    return 20.0 * math.log10(max(float(x), 1e-12))


def rms(x):
    return float(np.sqrt(np.mean(np.square(x)))) if len(x) else 0.0


def norm(x, peak=1.0):
    m = float(np.max(np.abs(x))) if len(x) else 0.0
    return x * (peak / m) if m > 0 else x


def J(rng, x, amt=0.05):
    """Jitter a value by +-amt (relative)."""
    return x * (1.0 + rng.uniform(-amt, amt))


def ramp_up(n):
    if n <= 0:
        return np.ones(0)
    return 0.5 - 0.5 * np.cos(np.pi * (np.arange(n) + 0.5) / n)


def ramp_down(n):
    return ramp_up(n)[::-1]


def fade(x, fin=0.0005, fout=0.005):
    x = np.array(x, dtype=float, copy=True)
    n = len(x)
    a = min(ns(fin), n // 2)
    b = min(ns(fout), n // 2)
    if a > 0:
        r = ramp_up(a)
        x[:a] *= r if x.ndim == 1 else r[:, None]
    if b > 0:
        r = ramp_down(b)
        x[n - b:] *= r if x.ndim == 1 else r[:, None]
    return x


def pan_gains(p):
    ang = (float(np.clip(p, -1, 1)) + 1.0) * math.pi / 4.0
    return math.cos(ang) * math.sqrt(2.0), math.sin(ang) * math.sqrt(2.0)


def add1(buf, x, s):
    """Add mono x into mono buf at sample s (clipped)."""
    if s >= len(buf) or s + len(x) <= 0:
        return
    a = max(0, -s)
    e = min(len(buf), s + len(x))
    buf[s + a:e] += x[a:e - s]


def add2(buf, x, s, gain=1.0, pan=0.0):
    """Add mono (panned) or stereo x into stereo buf at sample s (clipped)."""
    n = len(x)
    if s >= len(buf) or s + n <= 0:
        return
    a = max(0, -s)
    b = min(n, len(buf) - s)
    if x.ndim == 1:
        gl, gr = pan_gains(pan)
        buf[s + a:s + b, 0] += x[a:b] * (gain * gl)
        buf[s + a:s + b, 1] += x[a:b] * (gain * gr)
    else:
        buf[s + a:s + b] += x[a:b] * gain


def delayed(x, d):
    y = np.zeros_like(x)
    if d < len(x):
        y[d:] = x[:len(x) - d]
    return y


_FAST = {}


def next_fast(n):
    """Smallest 2^a 3^b 5^c >= n (fast FFT size)."""
    if n in _FAST:
        return _FAST[n]
    best = 1 << max(1, int(n - 1).bit_length())
    p5 = 1
    while p5 < best:
        p35 = p5
        while p35 < best:
            p = p35
            while p < n:
                p *= 2
            best = min(best, p)
            p35 *= 3
        p5 *= 5
    _FAST[n] = best
    return best


# ----------------------------------------------------------------------------
# filters (causal analog Butterworth responses applied through the FFT)
# ----------------------------------------------------------------------------

def _bw_poles(order):
    k = np.arange(1, order + 1)
    return np.exp(1j * np.pi * (2 * k + order - 1) / (2 * order))


def r_lp(fc, order=2):
    poles = _bw_poles(order)

    def h(f):
        x = 1j * f / fc
        out = np.ones(f.shape, dtype=complex)
        for p in poles:
            out *= -p / (x - p)
        return out
    return h


def r_hp(fc, order=2):
    poles = _bw_poles(order)

    def h(f):
        x = fc / (1j * np.maximum(f, 1e-3))
        out = np.ones(f.shape, dtype=complex)
        for p in poles:
            out *= -p / (x - p)
        return out
    return h


def r_mul(*rs):
    def h(f):
        out = np.ones(f.shape, dtype=complex)
        for r in rs:
            out *= r(f)
        return out
    return h


def r_bp(lo, hi, order=2):
    return r_mul(r_hp(lo, order), r_lp(hi, order))


def ffilt(x, resp, pad=None):
    x = np.asarray(x, dtype=float)
    n = x.shape[0]
    if n == 0:
        return x.copy()
    if pad is None:
        pad = ns(0.3)
    nfft = next_fast(n + pad)
    X = np.fft.rfft(x, nfft, axis=0)
    H = resp(np.fft.rfftfreq(nfft, 1.0 / SR))
    if x.ndim == 2:
        H = H[:, None]
    return np.fft.irfft(X * H, nfft, axis=0)[:n]


def stft_noise(rng, n, gain_fn, frame=1024):
    """Noise with a time-varying spectrum; gain_fn(times[nfr], freqs[nb]) -> (nfr, nb)."""
    hop = frame // 4
    nfr = n // hop + 5
    times = np.arange(nfr) * hop / SR
    freqs = np.fft.rfftfreq(frame, 1.0 / SR)
    G = gain_fn(times, freqs)
    spec = G * np.exp(1j * rng.uniform(0.0, TAU, G.shape))
    fr = np.fft.irfft(spec, frame, axis=1) * np.hanning(frame)[None, :]
    blocks = np.zeros((nfr + 3, hop))
    for j in range(4):
        blocks[j:j + nfr] += fr[:, j * hop:(j + 1) * hop]
    return blocks.ravel()[frame // 2:frame // 2 + n] * math.sqrt(frame / 1.5)


# ----------------------------------------------------------------------------
# oscillators and envelopes
# ----------------------------------------------------------------------------

def phase_acc(freq, n, ph0=0.0):
    inc = np.broadcast_to(np.asarray(freq, dtype=float) / SR, (n,))
    ph = np.cumsum(inc)
    ph += ph0 - inc[0]
    return ph, inc


def _blep(ph, dt):
    y = np.zeros_like(ph)
    m = ph < dt
    x = ph[m] / dt[m]
    y[m] = x + x - x * x - 1.0
    m = ph > 1.0 - dt
    x = (ph[m] - 1.0) / dt[m]
    y[m] = x * x + x + x + 1.0
    return y


def osc_pulse(freq, n, duty=0.5, ph0=0.0):
    """Band-limited (polyBLEP) pulse wave, DC removed."""
    ph, inc = phase_acc(freq, n, ph0)
    ph = ph % 1.0
    d = np.broadcast_to(np.asarray(duty, dtype=float), (n,))
    y = np.where(ph < d, 1.0, -1.0)
    y += _blep(ph, inc)
    y -= _blep((ph - d) % 1.0, inc)
    return y - (2.0 * d - 1.0)


TRI = [(8.0 / math.pi ** 2) * ((-1) ** ((k - 1) // 2)) / (k * k) if k % 2 else 0.0
       for k in range(1, 12)]
SAW6 = [(2.0 / math.pi) / k for k in range(1, 7)]


def osc_add(freq, n, amps, ph0=0.0):
    """Additive oscillator (harmonic amplitudes `amps`), alias-free."""
    ph, inc = phase_acc(freq, n, ph0)
    th = TAU * ph
    fmax = float(np.max(inc)) * SR
    y = np.zeros(n)
    for k, a in enumerate(amps, 1):
        if k * fmax > 0.45 * SR:
            break
        if a:
            y += a * np.sin(k * th)
    return y


def adsr(n_gate, att, dec, sus, rel):
    n_gate = max(1, int(n_gate))
    nr = max(1, ns(rel))
    n = n_gate + nr
    t = tv(n)
    e = sus + (1.0 - sus) * np.exp(-np.maximum(t - att, 0.0) / max(dec, 1e-4))
    na = max(1, ns(att))
    k = min(na, n)
    e[:k] *= ramp_up(na)[:k]
    e[n_gate:] *= ramp_down(nr)
    return e


def modal(t, freqs, taus, amps):
    y = np.zeros(len(t))
    for f, tau, a in zip(freqs, taus, amps):
        y += a * np.exp(-t / tau) * np.sin(TAU * f * t)
    return y


# ----------------------------------------------------------------------------
# music
# ----------------------------------------------------------------------------

def bass_note(m, gate, duty=0.5):
    e = adsr(gate, 0.003, 0.12, 0.72, 0.025)
    return osc_pulse(mtof(m), len(e), duty) * e


def lead_note(m, gate, duty=0.25, vib=14.0):
    e = adsr(gate, 0.004, 0.18, 0.62, 0.06)
    n = len(e)
    t = tv(n)
    cents = vib * np.clip((t - 0.13) / 0.12, 0.0, 1.0) * np.sin(TAU * 5.6 * t)
    return osc_pulse(mtof(m) * 2.0 ** (cents / 1200.0), n, duty) * e


def arp_note(m, gate):
    e = adsr(gate, 0.002, 0.045, 0.35, 0.03)
    return osc_pulse(mtof(m), len(e), 0.5) * e


def tri_note(m, gate, att=0.005, dec=0.2, sus=0.7, rel=0.05):
    e = adsr(gate, att, dec, sus, rel)
    return osc_add(mtof(m), len(e), TRI) * e


def beep_note(m, gate):
    e = adsr(gate, 0.003, 0.35, 0.75, 0.06)
    ph = TAU * mtof(m) * tv(len(e))
    return (np.sin(ph) + 0.22 * np.sin(2 * ph) + 0.08 * np.sin(3 * ph)) * e


def blip(m, dur, duty=0.25):
    e = adsr(ns(dur), 0.0015, 0.03, 0.6, 0.012)
    return ffilt(osc_pulse(mtof(m), len(e), duty) * e, r_lp(5000, 2), pad=ns(0.02))


def thump(dur, f_end, f_drop, t_drop, t_dec, h2=0.35):
    n = ns(dur)
    t = tv(n)
    ph = TAU * np.cumsum(f_end + f_drop * np.exp(-t / t_drop)) / SR
    y = (np.sin(ph) + h2 * np.sin(2 * ph)) * np.exp(-t / t_dec)
    k = ns(0.004)
    y[:k] *= ramp_up(k)
    return fade(norm(y), 0.0, 0.03)


def make_kit():
    rng = np.random.default_rng([SEED, 7])
    kit = {}
    n = ns(0.3)
    t = tv(n)
    ph = TAU * np.cumsum(46.0 + 120.0 * np.exp(-t / 0.026)) / SR
    k = np.sin(ph) * np.exp(-t / 0.09) + 0.3 * np.sin(2 * ph) * np.exp(-t / 0.025)
    k += 0.15 * norm(ffilt(rng.standard_normal(n), r_bp(1000, 5000))) * np.exp(-t / 0.002)
    kit['kick'] = fade(norm(np.tanh(1.8 * norm(k))), 0.0005, 0.03)

    n = ns(0.26)
    t = tv(n)
    nz = norm(ffilt(rng.standard_normal(n), r_bp(900, 7000))) * np.exp(-t / 0.07)
    body = np.sin(TAU * np.cumsum(175.0 + 70.0 * np.exp(-t / 0.015)) / SR) * np.exp(-t / 0.05)
    kit['snare'] = fade(norm(np.tanh(2.2 * norm(0.85 * nz + 0.6 * body))), 0.0008, 0.03)

    kit['hat'] = []
    for _ in range(4):
        n = ns(0.07)
        t = tv(n)
        h = norm(ffilt(rng.standard_normal(n), r_bp(5000, 11000))) * np.exp(-t / 0.02)
        kit['hat'].append(fade(norm(h), 0.0003, 0.02))
    n = ns(0.36)
    t = tv(n)
    kit['ohat'] = fade(norm(norm(ffilt(rng.standard_normal(n), r_bp(6000, 11000)))
                            * np.exp(-t / 0.09)), 0.0005, 0.05)
    n = ns(1.8)
    t = tv(n)
    kit['crash'] = fade(norm(norm(ffilt(rng.standard_normal(n), r_bp(3000, 10000)))
                             * np.exp(-t / 0.5)), 0.001, 0.2)
    kit['lub'] = thump(0.26, 36.0, 34.0, 0.05, 0.09)
    kit['dub'] = thump(0.22, 44.0, 30.0, 0.04, 0.07)
    # SFX heartbeat: a touch more mid so it survives small speakers
    for name, fe, fd, dec in (('hb_lub', 44.0, 40.0, 0.085), ('hb_dub', 52.0, 34.0, 0.07)):
        n = ns(0.28)
        t = tv(n)
        y = thump(0.28, fe, fd, 0.045, dec, h2=0.55)
        y += 0.25 * norm(ffilt(rng.standard_normal(n), r_lp(260, 2))) * np.exp(-t / 0.018)
        kit[name] = fade(norm(y), 0.001, 0.03)
    return kit


# chord progressions: (bass root, arp chord tones)
GROOVE_PROG = [(36, (60, 63, 67, 72)),   # Cm
               (32, (56, 60, 63, 68)),   # Ab
               (29, (53, 56, 60, 65)),   # Fm
               (31, (55, 59, 62, 65))]   # G7
OUTRO_PROG = [(32, (56, 60, 63, 68)),    # Ab
              (34, (58, 62, 65, 70)),    # Bb
              (36, (60, 64, 67, 72)),    # C
              (36, (60, 64, 67, 72))]    # C

# (step, interval, length in steps)
BASS_GROOVE = [(0, 0, 2), (3, 0, 2), (6, 12, 1), (8, 0, 2), (10, 12, 1), (11, 0, 2), (14, 7, 2)]
BASS_CHASE = [(s, iv, 2) for s, iv in zip(range(0, 16, 2), (0, 12, 0, 12, 0, 12, 7, 12))]

# The hook: "4 0 4" in Morse (di-di-di-di-DAH / DAH x5 / di-di-di-di-DAH).
_B0 = [(0, 72, 1), (1, 72, 1), (2, 72, 1), (3, 72, 1), (4, 79, 3), (10, 77, 2), (12, 75, 2), (14, 74, 2)]
_B1 = [(0, 75, 2), (3, 75, 2), (6, 72, 2), (9, 75, 2), (12, 80, 4)]
_B2 = [(0, 72, 1), (1, 72, 1), (2, 72, 1), (3, 72, 1), (4, 80, 3), (10, 79, 2), (12, 77, 2), (14, 75, 2)]
_B3 = [(0, 74, 3), (3, 71, 3), (6, 67, 2), (8, 71, 2), (10, 74, 2), (12, 77, 4)]
_B7 = [(0, 79, 2), (2, 77, 2), (4, 74, 2), (6, 71, 2), (8, 74, 2), (10, 77, 2), (12, 71, 4)]
HOOK = [_B0, _B1, _B2, _B3, _B0, _B1, _B2, _B7]
OUTRO_HOOK = [
    [(0, 72, 1), (1, 72, 1), (2, 72, 1), (3, 72, 1), (4, 75, 3), (10, 72, 2), (12, 75, 2), (14, 77, 2)],
    [(0, 74, 1), (1, 74, 1), (2, 74, 1), (3, 74, 1), (4, 77, 3), (10, 74, 2), (12, 77, 2), (14, 79, 2)],
    [(0, 76, 1), (1, 76, 1), (2, 76, 1), (3, 76, 1), (4, 79, 4), (8, 84, 8)],
    [(0, 79, 2), (2, 76, 2), (4, 79, 2), (6, 84, 10)],
]


def _morse_404():
    els, u = [], 0
    for li, code in enumerate(('....-', '-----', '....-')):
        if li:
            u += 3
        for ci, sym in enumerate(code):
            if ci:
                u += 1
            ln = 1 if sym == '.' else 3
            els.append((u, ln))
            u += ln
    return els


MORSE_404 = _morse_404()
MORSE_PITCH = [72, 75, 79, 82, 84, 79, 75, 72, 75, 79, 72, 75, 79, 82, 86]


def _hum(k):
    """Deterministic humanisation factor."""
    return 1.0 + 0.05 * math.sin(k * 12.9898 + 78.233)


class Music:
    def __init__(self):
        self.kit = make_kit()
        self._gain = {}

    def gain(self, cue):
        if cue not in self._gain:
            ref = self._raw(cue, 4 * BAR_N)
            self._gain[cue] = float(undb(MUSIC_RMS_DB[cue])) / max(rms(ref), 1e-9)
        return self._gain[cue]

    def render(self, cue, n, notes_until=None):
        """n samples of `cue`; no new notes start at or after `notes_until`."""
        lim = n if notes_until is None else max(0, min(n, notes_until))
        return self._raw(cue, n, lim) * self.gain(cue)

    def _raw(self, cue, n, lim=None):
        lim = n if lim is None else lim
        if cue == 'intro':
            return self._intro(n, lim)
        if cue == 'tense':
            return self._tense(n, lim)
        return self._groove(n, cue, lim)

    def _hit(self, buf, x, s, gain, pan):
        add2(buf, x, s, gain, pan)

    @staticmethod
    def _bus(out):
        # No high-pass here: it tilts the low square waves and inflates peaks.
        return ffilt(out, r_lp(10000, 2))

    def _groove(self, n, mode, lim):
        L = n + ns(0.8)
        bass, lead, lead2, arp_l, arp_r = (np.zeros(L) for _ in range(5))
        dr = np.zeros((L, 2))
        outro, chase = mode == 'outro', mode == 'chase'
        prog = OUTRO_PROG if outro else GROOVE_PROG
        hook = OUTRO_HOOK if outro else HOOK
        bpat = BASS_CHASE if chase else BASS_GROOVE
        kit = self.kit
        for b in range(lim // BAR_N + 1):
            b0 = b * BAR_N
            root, chord = prog[b % 4]
            for s, iv, ln in bpat:
                p = b0 + s * STEP_N
                if p < lim:
                    add1(bass, bass_note(root + iv, ns(ln * STEP - 0.035)) * _hum(p), p)
            for s, m, ln in hook[b % len(hook)]:
                p = b0 + s * STEP_N
                if p >= lim:
                    continue
                gate = ns(ln * STEP - (0.07 if ln == 1 else 0.035))
                add1(lead, lead_note(m, gate), p)
                if outro:
                    add1(lead2, tri_note(m - 12, gate), p)
            for s in range(16):
                p = b0 + s * STEP_N
                if p < lim:
                    m = chord[s % 4] + (12 if outro else 0)
                    add1(arp_r if s % 2 else arp_l,
                         arp_note(m, ns(0.085)) * (1.0 if s % 4 == 0 else 0.8), p)
            # drums
            if chase:
                kicks = [0, 4, 8, 12]
            elif outro or b % 2 == 1:
                kicks = [0, 8, 10]
            else:
                kicks = [0, 8]
            for s in kicks:
                if b0 + s * STEP_N < lim:
                    self._hit(dr, kit['kick'], b0 + s * STEP_N, MIX['kick'], 0.0)
            snares = [(4, 1.0), (12, 1.0)]
            if chase and b % 4 == 3:
                snares += [(13, 0.45), (14, 0.6), (15, 0.8)]
            elif not chase and b % 8 == 7:
                snares += [(14, 0.5), (15, 0.75)]
            for s, v in snares:
                if b0 + s * STEP_N < lim:
                    self._hit(dr, kit['snare'], b0 + s * STEP_N, MIX['snare'] * v * _hum(b0 + s), 0.05)
            hat_steps = range(16) if chase else range(0, 16, 2)
            for s in hat_steps:
                p = b0 + s * STEP_N
                if p >= lim:
                    break
                if s % 4 == 2:
                    v = 1.0
                elif s % 4 == 0:
                    v = 0.7
                else:
                    v = 0.5
                if not chase and s == 14 and b % 2 == 1:
                    self._hit(dr, kit['ohat'], p, MIX['ohat'], 0.28)
                else:
                    self._hit(dr, kit['hat'][(b * 16 + s) % 4], p, MIX['hat'] * v * _hum(p), 0.28)
            if (b == 0 or (outro and b % 4 == 2)) and b0 < lim:
                self._hit(dr, kit['crash'], b0, MIX['crash'], -0.25)

        out = np.zeros((L, 2))
        add2(out, ffilt(bass, r_lp(1700, 2)), 0, MIX['bass'], 0.0)
        add2(out, ffilt(lead, r_lp(5000, 2)), 0, MIX['lead'], -0.1)
        echo = ffilt(lead, r_lp(2400, 2))
        for k, (g, p) in enumerate(((0.3, 0.6), (0.16, -0.6), (0.08, 0.6)), 1):
            add2(out, delayed(echo, k * 3 * STEP_N), 0, MIX['lead_echo'] * g, p)
        if outro:
            add2(out, ffilt(lead2, r_lp(3000, 2)), 0, MIX['lead2'], 0.12)
        add2(out, ffilt(arp_l, r_lp(4200, 2)), 0, MIX['arp'], -0.35)   # ping-pong arp
        add2(out, ffilt(arp_r, r_lp(4200, 2)), 0, MIX['arp'], 0.45)
        out += dr
        return self._bus(out)[:n]

    def _tense(self, n, lim):
        L = n + ns(1.0)
        drone, pulse = np.zeros(L), np.zeros(L)
        dr = np.zeros((L, 2))
        blk = 2 * BAR_N
        for c in range(lim // blk + 1):
            st = c * blk
            if st >= lim:
                break
            r = (36, 43) if c % 2 == 0 else (37, 44)     # C -> Db (phrygian dread)
            for m, a in zip(r, (1.0, 0.55)):
                e = adsr(min(blk, lim - st), 0.35, 1.0, 1.0, 0.35)
                add1(drone, a * osc_add(mtof(m), len(e), TRI) * e, st)
            for s in range(0, 32, 2):
                p = st + s * STEP_N
                if p >= lim:
                    break
                add1(pulse, bass_note(r[0], ns(0.075)) * (1.0 if s % 4 == 0 else 0.55), p)
        for b in range(lim // BAR_N + 1):
            for s in (0, 8):
                p = b * BAR_N + s * STEP_N
                if p >= lim:
                    break
                self._hit(dr, self.kit['lub'], p, MIX['lub'], 0.0)
                self._hit(dr, self.kit['dub'], p + ns(0.2), MIX['dub'], 0.0)
        t = tv(L)
        fw = 1244.5 * 2.0 ** (18.0 * np.sin(TAU * 0.23 * t) / 1200.0)
        whine = np.sin(TAU * np.cumsum(fw) / SR) * (0.5 - 0.5 * np.cos(TAU * 0.11 * t))
        out = np.zeros((L, 2))
        add2(out, ffilt(drone, r_lp(900, 2)), 0, MIX['drone'], 0.0)
        add2(out, ffilt(pulse, r_lp(650, 2)), 0, MIX['pulse'], 0.0)
        add2(out, whine, 0, MIX['whine'], 0.35)
        out += dr
        return self._bus(out)[:n]

    def _intro(self, n, lim):
        L = n + ns(1.2)
        pad = np.zeros((L, 2))
        chords = [(48, 55, 63, 74), (44, 51, 60, 67)]   # Cm(add9), Abmaj7
        blk = 2 * BAR_N
        for c in range(lim // blk + 1):
            st = c * blk
            if st >= lim:
                break
            for m in chords[c % 2]:
                e = adsr(min(blk, lim - st), 0.9, 1.0, 1.0, 0.9)
                for ch, det in ((0, -6.0), (1, 6.0)):
                    x = osc_add(mtof(m) * 2.0 ** (det / 1200.0), len(e), SAW6) * e
                    seg = pad[st:st + len(x), ch]
                    seg += x[:len(seg)]
        t = tv(L)
        pad = ffilt(pad, r_lp(1400, 2)) * (0.8 + 0.2 * np.sin(TAU * 0.22 * t - math.pi / 2))[:, None]
        morse = np.zeros(L)
        unit = STEP_N // 2
        for c in range(lim // blk + 1):
            st = c * blk + 2 * STEP_N
            for (u, ln), m in zip(MORSE_404, MORSE_PITCH):
                p = st + u * unit
                if p < lim:
                    add1(morse, beep_note(m, ln * unit - ns(0.012)), p)
        out = np.zeros((L, 2))
        out += MIX['pad'] * pad
        add2(out, morse, 0, MIX['morse'], -0.15)
        for k, (g, p) in enumerate(((0.4, 0.55), (0.22, -0.55), (0.12, 0.55)), 1):
            add2(out, delayed(morse, k * 2 * STEP_N), 0, MIX['morse'] * g, p)
        return self._bus(out)[:n]


def glitch(src):
    """Stutter, pitch-drop and crush `src` (stereo) to nothing over len(src)."""
    n_out = len(src)
    out = np.zeros((n_out, 2))
    idx = np.arange(len(src), dtype=float)
    pos = 0
    pieces = [(0.075, 1.0), (0.075, 0.94), (0.0375, 0.88), (0.0375, 0.82),
              (0.0375, 0.76), (0.0375, 0.7)]
    for i, (dur, rate) in enumerate(pieces):
        m = min(ns(dur), n_out - pos)
        if m <= 4:
            break
        rp = np.arange(m) * rate
        seg = np.stack([np.interp(rp, idx, src[:, c]) for c in range(2)], 1)
        w = np.ones(m)
        k = min(ns(0.002), m // 2)
        w[:k] = ramp_up(k)
        w[m - k:] = ramp_down(k)
        out[pos:pos + m] = seg * (w * 0.97 ** i)[:, None]
        pos += m
    m = n_out - pos
    if m > 4:
        u = np.arange(m) / m
        rp = ns(0.075) + np.cumsum(0.7 * (1.0 - u) ** 1.5)
        seg = np.stack([np.interp(rp, idx, src[:, c]) for c in range(2)], 1)
        i = np.arange(m)
        k = 1 + (14.0 * u ** 2).astype(int)
        seg = seg[i - (i % k)]
        q = (0.002 * 2.0 ** (5.0 * u))[:, None]
        seg = np.round(seg / q) * q
        env = 0.85 * (1.0 - u) ** 1.3
        kk = min(ns(0.002), m)
        env[:kk] *= ramp_up(kk)
        out[pos:] = seg * env[:, None]
    return fade(out, 0.0, 0.02)


def plan_sections(cues, N):
    items = []
    for i, c in enumerate(cues or []):
        try:
            name = str(c.get('cue', '')).lower()
            t = float(c.get('t', 0.0))
        except (AttributeError, TypeError, ValueError):
            continue
        if name in MUSIC_CUES + CONTROL_CUES and math.isfinite(t):
            items.append((max(0.0, t), i, name))
    items.sort()
    secs = []
    anchor = None
    cur = None
    for t, _, name in items:
        if name in CONTROL_CUES or cur not in MUSIC_CUES:
            start = t
        else:
            k = math.ceil((t - anchor) / BEAT - 1e-3)
            start = anchor + max(0, k) * BEAT
        if secs:
            start = max(start, secs[-1]['start_t'])
        secs.append({'cue': name, 't': t, 'start_t': start, 'start': ns(start)})
        if name in MUSIC_CUES:
            anchor = start
        cur = name
    for i, s in enumerate(secs):
        s['end'] = secs[i + 1]['start'] if i + 1 < len(secs) else N
    return secs


def render_music(cues, N):
    secs = plan_sections(cues, N)
    music = np.zeros((N, 2))
    eng = Music()
    for i, sec in enumerate(secs):
        cue = sec['cue']
        s = sec['start']
        seg = min(sec['end'], N) - s
        if cue not in MUSIC_CUES or seg <= 0 or s >= N:
            continue
        nxt = secs[i + 1]['cue'] if i + 1 < len(secs) else None
        if nxt is None:
            mode, tail = 'none', 0
        elif nxt == 'stop':
            mode, tail = 'cut', 0
        elif nxt == 'end':
            mode, tail = 'fade', ns(END_FADE)
        elif nxt == 'breaker':
            mode, tail = 'glitch', ns(GLITCH_LEN)
        else:
            mode, tail = 'xfade', ns(XFADE)
        tail = min(tail, max(0, N - s - seg))
        x = eng.render(cue, seg + tail, seg if mode in ('xfade', 'cut') else None)
        if mode == 'cut':
            k = min(ns(STOP_FADE), seg)
            x = x[:seg]
            x[seg - k:] *= ramp_down(k)[:, None]
        elif mode in ('xfade', 'fade') and tail > 0:
            x[seg:] *= ramp_down(ns(END_FADE if mode == 'fade' else XFADE))[:tail, None]
        elif mode == 'glitch' and tail > 0:
            x = np.concatenate([x[:seg], glitch(x[seg:])])
        add2(music, x, s)
    return music, secs


# ----------------------------------------------------------------------------
# SFX
# ----------------------------------------------------------------------------

def mix_at(y, x, s):
    add1(y, x, s)


def sfx_key(rng):
    n = ns(0.1)
    t = tv(n)
    click = norm(ffilt(rng.standard_normal(n), r_bp(2500, 8000))) * np.exp(-t / J(rng, 0.0012, 0.2))
    d = ns(rng.uniform(0.006, 0.011))
    tb = tv(n - d)
    body = modal(tb, [J(rng, 390), J(rng, 740), J(rng, 1900), J(rng, 3200)],
                 [0.012, 0.008, 0.004, 0.0025], [1.0, 0.55, 0.45, 0.3])
    body += 0.35 * norm(ffilt(rng.standard_normal(n - d), r_bp(1500, 6000))) * np.exp(-tb / 0.0018)
    y = 0.6 * click
    y[d:] += norm(body)
    return fade(norm(y), 0.0003, 0.015)


def sfx_enter(rng):
    n = ns(0.26)
    t = tv(n)
    click = norm(ffilt(rng.standard_normal(n), r_bp(1800, 7000))) * np.exp(-t / 0.0018)
    d = ns(rng.uniform(0.008, 0.012))
    tb = tv(n - d)
    body = modal(tb, [J(rng, 220), J(rng, 480), J(rng, 1050), J(rng, 2400)],
                 [0.03, 0.018, 0.009, 0.004], [1.0, 0.6, 0.4, 0.25])
    body += 0.4 * norm(ffilt(rng.standard_normal(n - d), r_bp(300, 3000))) * np.exp(-tb / 0.004)
    y = 0.5 * click
    y[d:] += norm(body)
    r = d + ns(0.016)
    y[r:] += 0.22 * modal(tv(n - r), [J(rng, 1650), J(rng, 2750)], [0.006, 0.004], [1.0, 0.6])
    y = norm(y)
    b0 = ns(0.075)
    mix_at(y, 0.22 * blip(79, 0.035), b0)
    mix_at(y, 0.22 * blip(84, 0.055), b0 + ns(0.04))
    return fade(y, 0.0003, 0.02)


def sfx_knock(rng, dash):
    n = ns(0.5 if dash else 0.3)
    t = tv(n)
    thud = norm(modal(t, [J(rng, 92), J(rng, 168), J(rng, 262), J(rng, 395)],
                      [0.075, 0.05, 0.032, 0.02], [1.0, 0.6, 0.35, 0.2]))
    thud += 0.45 * norm(ffilt(rng.standard_normal(n), r_lp(650, 2))) * np.exp(-t / 0.009)
    y = norm(ffilt(thud, r_lp(1100, 2)))
    if dash:
        s0 = ns(0.045)
        m = n - s0
        td = tv(m)
        u = np.clip(td / 0.24, 0.0, 1.0)
        env = np.sin(np.pi * u) ** 0.8
        grit = (0.45 + 0.55 * np.abs(np.sin(TAU * J(rng, 21.0, 0.15) * td + rng.uniform(0, TAU)))) ** 2
        drag = norm(ffilt(rng.standard_normal(m), r_bp(160, 1000))) * env * grit
        y[s0:] += 0.42 * drag
    return fade(norm(y), 0.0005, 0.03)


def sfx_footstep(rng, masked):
    n = ns(0.3)
    t = tv(n)
    heel = norm(modal(t, [J(rng, 82), J(rng, 135), J(rng, 300)], [0.045, 0.03, 0.018], [1.0, 0.5, 0.3]))
    heel += 0.7 * norm(ffilt(rng.standard_normal(n), r_bp(120, 1600))) * np.exp(-t / 0.014)
    y = norm(heel)
    d = ns(rng.uniform(0.05, 0.085))
    td = tv(n - d)
    toe = norm(ffilt(rng.standard_normal(n - d), r_bp(200, 2200))) * np.exp(-td / 0.018)
    toe += 0.4 * modal(td, [J(rng, 210)], [0.02], [1.0])
    y[d:] += 0.5 * norm(toe)
    y = ffilt(y, r_lp(650 if masked else 2400, 2))
    return fade(norm(y), 0.0005, 0.03)


def stick_slip(rng, dur, rates, modes, taus, amps, glide=0.0, jitter=0.15, ampvar=0.35):
    """Stick-slip friction: an impulse train (rate follows `rates`) exciting
    resonant modes whose frequencies glide by `glide` over the event."""
    ru = np.array([r[0] for r in rates], dtype=float)
    rv = np.array([r[1] for r in rates], dtype=float)
    times = []
    t = 0.0
    while t < dur:
        times.append(t)
        rate = float(np.interp(t / dur, ru, rv))
        t += max(0.3, 1.0 + jitter * rng.standard_normal()) / rate
    times = np.array(times)
    u = times / dur
    cp = rng.uniform(0.4, 1.0, size=12)
    a = (np.sin(np.pi * u) ** 0.6 * np.interp(u, np.linspace(0, 1, 12), cp)
         * (1.0 - ampvar + ampvar * rng.random(len(u))))
    lg = ns(5 * max(taus))
    tg = tv(lg)
    decs = [am * np.exp(-tg / tau) for tau, am in zip(taus, amps)]
    out = np.zeros(ns(dur) + lg)
    for ti, ui, ai in zip(times, u, a):
        g = 1.0 + glide * (ui - 0.5)
        grain = np.zeros(lg)
        for f, dec in zip(modes, decs):
            grain += dec * np.sin(TAU * f * g * tg)
        add1(out, ai * grain, ns(ti))
    return out


def sfx_creak(rng, loud):
    if loud:
        dur = J(rng, 1.05, 0.08)
        modes = [J(rng, 150)] + [J(rng, f) * 0.8 for f in (430, 780, 1300, 2150)]
        y = stick_slip(rng, dur, [(0, 30), (0.35, 75), (0.7, 55), (1, 36)], modes,
                       [0.03, 0.016, 0.011, 0.007, 0.0045], [0.6, 1.0, 0.75, 0.45, 0.25], glide=0.3)
        y = ffilt(y, r_bp(110, 4000))
    else:
        dur = J(rng, 0.5, 0.12)
        modes = [J(rng, f) for f in (430, 780, 1300, 2150)]
        y = stick_slip(rng, dur, [(0, 60), (0.5, 130), (1, 85)], modes,
                       [0.016, 0.011, 0.007, 0.0045], [1.0, 0.75, 0.45, 0.25], glide=0.18)
        y = ffilt(y, r_bp(220, 4500))
    return fade(norm(y), 0.002, 0.03)


def sfx_caught(rng):
    n = ns(0.85)
    t = tv(n)
    env = np.where(t < 0.5, 0.12 + 0.88 * (t / 0.5) ** 2,
                   0.5 + 0.5 * np.cos(np.pi * np.clip((t - 0.5) / 0.35, 0.0, 1.0)))
    cpt = np.arange(0, 0.9, 1 / 45.0)
    flick = np.interp(t, cpt, rng.uniform(0.6, 1.0, len(cpt)))
    st = np.zeros((n, 2))
    for c in range(2):
        st[:, c] = norm(ffilt(rng.standard_normal(n), r_bp(150, 1700, 2))) * env * flick
    ph = TAU * np.cumsum(40.0 + 70.0 * np.exp(-t / 0.05)) / SR
    th = np.sin(ph) * np.exp(-t / 0.16)
    th += 0.5 * norm(ffilt(rng.standard_normal(n), r_lp(220, 2))) * np.exp(-t / 0.035)
    k = ns(0.003)
    th[:k] *= ramp_up(k)
    y = 0.45 * st + norm(th)[:, None]
    return fade(norm(y), 0.001, 0.02)


def sfx_clink(rng):
    n = ns(0.6)
    y = np.zeros(n)
    base = np.array([2350.0, 3810.0, 5230.0, 6640.0]) * rng.uniform(0.95, 1.05)
    taus = np.array([0.14, 0.09, 0.06, 0.04])
    hits = [(0.0, 1.0)]
    tb, a = 0.0, 1.0
    for g in (0.11, 0.08, 0.055, 0.035):
        tb += J(rng, g, 0.15)
        a *= 0.5
        hits.append((tb, a))
    for th, a in hits:
        s = ns(th)
        m = n - s
        tt = tv(m)
        z = modal(tt, base * rng.uniform(0.985, 1.015), taus * (0.45 + 0.55 * a), [1.0, 0.55, 0.35, 0.2])
        z += 0.4 * norm(ffilt(rng.standard_normal(m), r_lp(2500, 2))) * np.exp(-tt / 0.0015)
        y[s:] += a * z
    y = ffilt(y, r_lp(8500, 2))
    return fade(norm(y), 0.0003, 0.04)


def sfx_whoosh(rng):
    dur = J(rng, 0.34, 0.1)
    n = ns(dur + 0.03)
    fc0, fc1 = J(rng, 380.0), J(rng, 2300.0)

    def gain(tc, f):
        u = np.clip(tc / dur, 0.0, 1.0)[:, None]
        fc = fc0 + (fc1 - fc0) * np.sin(np.pi * u) ** 1.5
        return np.exp(-0.5 * (np.log2(np.maximum(f[None, :], 20.0) / fc) / 0.85) ** 2)
    x = stft_noise(rng, n, gain)
    u = np.clip(tv(n) / dur, 0.0, 1.0)
    pk = 0.55
    env = np.where(u < pk, (u / pk) ** 2, 0.5 + 0.5 * np.cos(np.pi * (u - pk) / (1 - pk)))
    x = norm(x * env)
    direction = 1.0 if rng.random() < 0.5 else -1.0
    ang = (direction * (-0.45 + 0.9 * u) + 1.0) * math.pi / 4.0
    y = np.stack([x * np.cos(ang), x * np.sin(ang)], 1) * math.sqrt(2.0)
    return fade(y, 0.001, 0.01)


def _clack(rng, n, freqs, taus, amps, noise_hp=1500.0, noise_tau=0.0015):
    t = tv(n)
    z = modal(t, [J(rng, f) for f in freqs], taus, amps)
    z += 0.5 * norm(ffilt(rng.standard_normal(n), r_hp(noise_hp, 2))) * np.exp(-t / noise_tau)
    return z


def sfx_lock(rng, kind):
    if kind == 'wrong':
        n = ns(0.55)
        y = np.zeros(n)
        tt0 = 0.0
        for i in range(3 + int(rng.random() < 0.5)):
            s = ns(tt0)
            z = _clack(rng, n - s, [520, 1260, 2380, 3650, 190], [0.05, 0.035, 0.02, 0.012, 0.04],
                       [1.0, 0.7, 0.45, 0.25, 0.6], noise_hp=800.0, noise_tau=0.003)
            y[s:] += (1.0, 0.72, 0.9, 0.62)[i] * z
            tt0 += J(rng, 0.078, 0.15)
        y = ffilt(y, r_lp(7000, 2))
    elif kind == 'open':
        n = ns(0.6)
        y = 0.6 * norm(_clack(rng, n, [1750, 2900, 640], [0.02, 0.012, 0.03], [1.0, 0.6, 0.7]))
        s = ns(0.02)
        m = ns(0.035)
        spring = norm(ffilt(rng.standard_normal(m), r_bp(2000, 6000))) * np.sin(np.pi * np.arange(m) / m)
        mix_at(y, 0.18 * spring, s)
        s2 = ns(J(rng, 0.09, 0.1))
        tt = tv(n - s2)
        thunk = modal(tt, [J(rng, 80), J(rng, 152), J(rng, 265)], [0.12, 0.07, 0.04], [1.0, 0.55, 0.3])
        thunk = norm(thunk) + 0.5 * norm(ffilt(rng.standard_normal(n - s2), r_lp(450, 2))) * np.exp(-tt / 0.015)
        y[s2:] += norm(thunk)
        y = ffilt(y, r_lp(7500, 2))
    else:  # click
        n = ns(0.14)
        y = np.zeros(n)
        for dt, a in ((0.0, 1.0), (J(rng, 0.028, 0.15), 0.7)):
            s = ns(dt)
            y[s:] += a * _clack(rng, n - s, [2900, 4400, 1250], [0.008, 0.005, 0.014],
                                [1.0, 0.55, 0.5], noise_hp=2000.0, noise_tau=0.0009)
        y = ffilt(y, r_lp(8000, 2))
    return fade(norm(y), 0.0003, 0.03)


def sfx_door(rng):
    n = ns(1.1)
    y = 0.55 * norm(_clack(rng, n, [1600, 2700, 600], [0.018, 0.01, 0.025], [1.0, 0.5, 0.7]))
    cr = stick_slip(rng, 0.85, [(0, 150), (0.4, 380), (1, 250)],
                    [J(rng, 980), J(rng, 1750), J(rng, 2650)], [0.03, 0.02, 0.012],
                    [1.0, 0.6, 0.35], glide=0.2, jitter=0.06)
    mix_at(y, 0.8 * norm(ffilt(cr, r_bp(500, 5500))), ns(0.07))
    m = ns(0.75)
    air = norm(ffilt(rng.standard_normal(m), r_bp(80, 600))) * np.sin(np.pi * np.arange(m) / m)
    mix_at(y, 0.12 * air, ns(0.2))
    return fade(norm(y), 0.0005, 0.04)


def sfx_breaker(rng):
    n = ns(2.0)
    t = tv(n)
    c = norm(ffilt(rng.standard_normal(n), r_bp(350, 7000))) * np.exp(-t / 0.006)
    for _ in range(4):
        s = ns(rng.uniform(0.008, 0.06))
        tt = tv(n - s)
        c[s:] += rng.uniform(0.2, 0.45) * norm(ffilt(rng.standard_normal(n - s), r_bp(800, 6000))) \
            * np.exp(-tt / 0.0015)
    crack = norm(c)
    ph = TAU * 50.0 * t
    th = (np.sin(ph) + 0.5 * np.sin(2 * ph) + 0.25 * np.sin(3 * ph)) * np.exp(-t / 0.14)
    k = ns(0.002)
    th[:k] *= ramp_up(k)
    tc = np.minimum(t, 1.9)
    fh = 50.0 * (1.0 - 0.16 * (tc / 1.9) ** 1.3)
    phh = TAU * np.cumsum(fh) / SR
    hum = sum(a * np.sin(k_ * phh) for k_, a in ((1, 0.6), (2, 1.0), (3, 0.5), (4, 0.35), (5, 0.2), (6, 0.12)))
    henv = np.exp(-t / 0.55) * (1.0 + 0.12 * np.sin(TAU * 7.3 * t))
    henv[:ns(0.015)] *= ramp_up(ns(0.015))
    henv *= np.where(t < 1.5, 1.0, 0.5 + 0.5 * np.cos(np.pi * np.clip((t - 1.5) / 0.4, 0.0, 1.0)))
    y = 0.8 * crack + norm(th) + 0.4 * norm(hum) * henv
    return fade(norm(y), 0.0002, 0.05)


def sfx_static(rng):
    n = ns(0.42)
    t = tv(n)
    cpt = np.arange(0, 0.45, 1 / 60.0)
    flick = np.interp(t, cpt, rng.uniform(0.65, 1.0, len(cpt)))
    y = np.zeros((n, 2))
    for c in range(2):
        x = norm(ffilt(rng.standard_normal(n), r_bp(180, 5000, 1)))
        x += 0.6 * norm(ffilt(rng.standard_normal(n), r_bp(120, 900, 1)))
        y[:, c] = norm(x) * flick
    pops = np.zeros(n)
    for _ in range(6):
        s = int(rng.integers(0, n - ns(0.01)))
        pops[s] += rng.uniform(-1, 1)
    pops = ffilt(pops, r_bp(900, 5000))
    y += 0.5 * norm(pops)[:, None]
    env = np.ones(n)
    a, b = ns(0.008), ns(0.09)
    env[:a] = ramp_up(a)
    env[n - b:] = ramp_down(b)
    return fade(norm(y * env[:, None]), 0.0, 0.005)


def sfx_ui(rng, kind):
    if kind == 'select':
        y = np.zeros(ns(0.14))
        mix_at(y, blip(79, 0.04), 0)
        mix_at(y, blip(84, 0.06), ns(0.045))
    else:
        y = blip(84 + (2 if rng.random() < 0.3 else 0), 0.03)
    return fade(norm(y), 0.0005, 0.005)


POP_NOTES = (75, 77, 79, 82)   # Eb5 F5 G5 Bb5 (C minor pentatonic)


def sfx_pop(rng, m):
    n = ns(0.08)
    t = tv(n)
    f = mtof(m) * 2.0 ** (rng.uniform(-8, 8) / 1200.0) * (0.7 + 0.3 * (1.0 - np.exp(-t / 0.010)))
    ph = TAU * np.cumsum(f) / SR
    e = np.exp(-t / 0.02)
    k = ns(0.0008)
    e[:k] *= ramp_up(k)
    y = (np.sin(ph) + 0.2 * np.sin(2 * ph) * np.exp(-t / 0.008)) * e
    y += 0.12 * norm(ffilt(rng.standard_normal(n), r_hp(2500, 2))) * np.exp(-t / 0.0006)
    return fade(norm(y), 0.0003, 0.01)


def sting_fail(rng):
    notes = [(0.0, 67, 0.27), (0.29, 66, 0.27), (0.58, 65, 0.27), (0.87, 64, 0.70)]
    y = np.zeros(ns(1.66))
    for i, (t0, m, d) in enumerate(notes):
        last = i == len(notes) - 1
        e = adsr(ns(d), 0.012, 0.25, 0.85, 0.05)
        k = len(e)
        t = tv(k)
        u = t / d
        cents = -30.0 * np.exp(-t / 0.025)
        if last:
            cents += -70.0 * np.clip(u, 0, 1) + 45.0 * np.clip((t - 0.12) / 0.15, 0, 1) * np.sin(TAU * 5.2 * t)
            w = np.clip(u / 0.15, 0, 1) * (0.6 + 0.3 * np.sin(TAU * 2.6 * t)) * (1.0 - 0.6 * np.clip(u, 0, 1))
        else:
            cents += -25.0 * np.clip((u - 0.7) / 0.3, 0, 1)
            w = np.clip(u / 0.35, 0, 1) ** 1.5 * (1.0 - 0.5 * np.clip((u - 0.35) / 0.65, 0, 1))
        f = mtof(m) * 2.0 ** (cents / 1200.0)
        x = osc_pulse(f, k, 0.3) + 0.5 * osc_add(f / 2.0, k, TRI)
        dark = ffilt(x, r_lp(450, 2), pad=ns(0.05))
        bright = ffilt(x, r_lp(3000, 2), pad=ns(0.05))
        mix_at(y, (dark * (1.0 - w) + bright * w) * e, ns(t0))
    return fade(norm(y), 0.001, 0.03)


def sting_success(rng):
    y = np.zeros(ns(0.85))
    for i, m in enumerate((72, 76, 79, 84)):
        e = adsr(ns(0.06), 0.002, 0.05, 0.5, 0.03)
        mix_at(y, 0.8 * osc_pulse(mtof(m), len(e), 0.25) * e, ns(i * 0.065))
    s = ns(0.26)
    for m, a in ((79, 0.6), (84, 0.8), (88, 0.6)):
        e = adsr(ns(0.3), 0.004, 0.15, 0.6, 0.25)
        tt = tv(len(e))
        f = mtof(m) * 2.0 ** (10.0 * np.clip((tt - 0.08) / 0.1, 0, 1) * np.sin(TAU * 6.0 * tt) / 1200.0)
        mix_at(y, a * osc_pulse(f, len(e), 0.25) * e, s)
    mix_at(y, 0.9 * tri_note(48, ns(0.3), rel=0.25), s)
    y = ffilt(y, r_lp(6500, 2))
    y = y + 0.3 * delayed(y, ns(0.09))
    return fade(norm(y), 0.0005, 0.04)


def sting_reveal(rng):
    n = ns(1.6)
    t = tv(n)
    ph = TAU * np.cumsum(30.0 + 45.0 * np.exp(-t / 0.18)) / SR
    boom = (np.sin(ph) + 0.3 * np.sin(2 * ph) * np.exp(-t / 0.25)) * np.exp(-t / 0.5)
    k = ns(0.006)
    boom[:k] *= ramp_up(k)
    boom += 0.45 * norm(ffilt(rng.standard_normal(n), r_lp(220, 2))) * np.exp(-t / 0.12)
    boom = norm(boom)
    sh = np.zeros((n, 2))
    env = np.clip(t / 0.3, 0, 1) ** 2 * np.clip((1.6 - t) / 1.1, 0, 1) ** 1.5
    for i, (f, a) in enumerate(((1046.5, 1.0), (1568.0, 0.8), (2093.0, 0.6), (2349.3, 0.5), (3136.0, 0.35))):
        trem = 0.6 + 0.4 * np.sin(TAU * rng.uniform(6, 11) * t + rng.uniform(0, TAU))
        x = a * np.sin(TAU * f * (1 + rng.uniform(-0.002, 0.002)) * t + rng.uniform(0, TAU)) * trem
        gl, gr = pan_gains(0.6 if i % 2 else -0.6)
        sh[:, 0] += gl * x
        sh[:, 1] += gr * x
    sh = norm(sh * env[:, None])
    y = boom[:, None] + 0.16 * sh
    return fade(norm(y), 0.0005, 0.05)


def sting_record(rng):
    n = ns(0.42)
    t = tv(n)
    v = np.interp(t, [0, 0.025, 0.07, 0.1, 0.15, 0.19, 0.235, 0.33, 0.35],
                  [0, 1.7, 0.3, -1.4, -0.2, 0.05, 0.9, 0.0, 0.0])
    v = ffilt(v, r_lp(60, 2), pad=ns(0.1))
    av = np.abs(v)
    ph = TAU * np.cumsum(30.0 + 230.0 * av) / SR
    buzz = ffilt(sum(np.sin(k * ph) / k for k in range(1, 11)), r_lp(2600, 2), pad=ns(0.05))

    def gain(tc, f):
        a = np.interp(tc, t, av)[:, None]
        fc = 400.0 + 1800.0 * a
        return np.exp(-0.5 * (np.log2(np.maximum(f[None, :], 20.0) / fc) / 0.9) ** 2)
    needle = stft_noise(rng, n, gain)
    y = (0.75 * norm(buzz) + 0.55 * norm(needle)) * av ** 0.75
    for _ in range(3):
        s = ns(rng.uniform(0.34, 0.4))
        tt = tv(n - s)
        y[s:] += 0.06 * rng.choice([-1, 1]) * np.exp(-tt / 0.0007) * np.sin(TAU * 2200 * tt)
    return fade(norm(y), 0.001, 0.02)


STINGS = {'fail': sting_fail, 'success': sting_success, 'reveal': sting_reveal, 'record': sting_record}

# Peak level of each one-shot (pre-master; music bus sits at ~-18 dBFS RMS).
LEVEL = {
    'key': 0.40, 'enter': 0.50, 'knock': 0.50, 'footstep': 0.45, 'footstep_m': 0.22,
    'creak': 0.38, 'creak_loud': 0.50, 'caught': 0.60, 'clink': 0.30, 'whoosh': 0.36,
    'lock_click': 0.42, 'lock_wrong': 0.45, 'lock_open': 0.55, 'door': 0.45,
    'breaker': 0.65, 'static': 0.25, 'ui_move': 0.13, 'ui_select': 0.15, 'pop': 0.10,
    'sting_fail': 0.36, 'sting_success': 0.34, 'sting_reveal': 0.66, 'sting_record': 0.40,
    'tone': 0.20, 'tone_crackle': 0.05, 'telegraph': 0.22, 'telegraph_tick': 0.07,
    'crawl_rms': 0.065, 'heartbeat': 0.50,
}


def pair_up(evs, t_end):
    pulses, on = [], None
    for t, state in evs:
        if state and on is None:
            on = t
        elif not state and on is not None:
            pulses.append((on, max(t, on + 0.005)))
            on = None
    if on is not None and t_end > on:
        pulses.append((on, t_end))
    return pulses


def build_gate(pulses, s0, n, att, rel):
    g = np.zeros(n)
    na, nr = max(1, ns(att)), max(1, ns(rel))
    up, dn = ramp_up(na), ramp_down(nr)
    for a, b in pulses:
        sa = ns(a) - s0
        sb = max(ns(b) - s0, sa + 1)
        L = sb - sa + nr
        e = np.ones(L)
        k = min(na, L)
        e[:k] = up[:k]
        e[sb - sa:] *= dn
        lo, hi = max(sa, 0), min(sa + L, n)
        if hi > lo:
            g[lo:hi] = np.maximum(g[lo:hi], e[lo - sa:hi - sa])
    return g


def render_cw(pulses, N, rng, freq, amp, wob, crackle):
    if not pulses:
        return None, 0
    s0 = max(0, ns(pulses[0][0]) - ns(0.01))
    s1 = min(N, ns(pulses[-1][1]) + ns(0.15))
    n = s1 - s0
    if n <= 0:
        return None, 0
    t = (np.arange(n) + s0) / SR
    gate = build_gate(pulses, s0, n, 0.006, 0.040)
    f = freq * (1.0 + wob * (0.6 * np.sin(TAU * 0.37 * t) + 0.4 * np.sin(TAU * 5.3 * t + 1.0)))
    tone = np.sin(TAU * np.cumsum(f) / SR) * (1.0 + 0.05 * np.sin(TAU * 2.3 * t))
    y = amp * tone * gate
    if crackle:
        g2 = build_gate(pulses, s0, n, 0.004, 0.09)
        hiss = ffilt(rng.standard_normal(n), r_bp(900, 3600))
        hiss /= max(rms(hiss), 1e-12)
        imp = np.zeros(n)
        k = max(1, int(n / SR * 70))
        imp[rng.integers(0, n, k)] = rng.laplace(0.0, 1.0, k)
        cr = norm(ffilt(imp, r_bp(1200, 5000)))
        cpt = np.arange(0, n / SR + 0.1, 1 / 25.0)
        flick = np.interp(tv(n), cpt, rng.uniform(0.4, 1.0, len(cpt)))
        y += crackle * (0.35 * hiss * flick + cr) * g2
    return y, s0


def smooth_level(evs, N, tau, tau_down=None):
    """Step targets at event times, followed exponentially (tau up / tau_down)."""
    out = np.zeros(N)
    v = 0.0
    idx = [min(N, max(0, ns(t))) for t, _ in evs] + [N]
    for k, (_, L) in enumerate(evs):
        a, b = idx[k], idx[k + 1]
        if b > a:
            tk = tau_down if (tau_down is not None and L < v) else tau
            x = np.arange(b - a) / SR
            out[a:b] = L + (v - L) * np.exp(-x / tk)
            v = L + (v - L) * math.exp(-(b - a) / SR / tk)
    return out


def render_crawl(evs, N, rng):
    lev = smooth_level(evs, N, 0.2)
    act = np.nonzero(lev > 1e-3)[0]
    if len(act) == 0:
        return None, 0
    s0, s1 = int(act[0]), min(N, int(act[-1]) + 1)
    lev = lev[s0:s1]
    n = s1 - s0
    t = tv(n)

    def band(lo, hi):
        x = ffilt(rng.standard_normal(n), r_bp(lo, hi))
        return x / max(rms(x), 1e-12)
    cpt = np.arange(0, n / SR + 0.1, 0.03)
    grain = np.interp(t, cpt, rng.uniform(0, 1, len(cpt)) ** 2)
    grain = ffilt(grain, r_lp(30, 2), pad=ns(0.1))
    spt = np.arange(0, n / SR + 0.5, 0.4)
    sr = 2.2 * (1.0 + 0.25 * np.interp(t, spt, rng.uniform(-1, 1, len(spt))))
    stroke = np.sin(TAU * np.cumsum(sr) / SR) ** 2
    mod = (0.25 + 0.75 * stroke) * (0.3 + 0.7 * np.clip(grain, 0, None))
    imp = np.zeros(n)
    k = max(1, int(n / SR * 35))
    imp[rng.integers(0, n, k)] = rng.uniform(-1, 1, k)
    clicks = ffilt(imp, r_bp(1200, 5000))
    clicks /= max(np.max(np.abs(clicks)), 1e-12)
    common = 0.6 * band(500, 3200) + 0.5 * band(150, 900)
    y = np.zeros((n, 2))
    for c in range(2):
        y[:, c] = (0.6 * band(500, 3200) + common) * mod + 1.2 * clicks * mod
    y /= max(rms(y), 1e-12)
    y *= LEVEL['crawl_rms'] * lev[:, None]
    return fade(y, 0.0, 0.02), s0


def render_heartbeat(evs, N, kit):
    lev = smooth_level(evs, N, 0.3, tau_down=0.12)
    s0 = min(N, max(0, ns(evs[0][0])))
    seg = np.clip(lev[s0:], 0.0, 1.0)
    if len(seg) == 0:
        return np.zeros(N)
    rate = 60.0 + 50.0 * seg
    ph = 0.9 + np.cumsum(rate / 60.0 / SR)
    cross = np.nonzero(np.diff(np.floor(ph)) > 0)[0] + 1
    out = np.zeros(N)
    for c in cross:
        L = seg[c]
        if L < 0.02:
            continue
        a = min(1.0, 1.1 * L ** 0.6)
        i = s0 + int(c)
        add1(out, a * kit['hb_lub'], i)
        add1(out, 0.7 * a * kit['hb_dub'], i + ns(0.33 * 60.0 / rate[c]))
    return out


def add_duck(duck, t, hold=0.25, att=0.012, rel=0.2):
    na, nh, nr = ns(att), ns(hold), ns(rel)
    shape = np.concatenate([ramp_up(na), np.ones(nh), ramp_down(nr)])
    s = ns(t) - na
    a = max(0, -s)
    e = min(len(duck), s + len(shape))
    if e > s + a:
        duck[s + a:e] = np.maximum(duck[s + a:e], shape[a:e - s])


def render_sfx(events, N, kit):
    out = np.zeros((N, 2))
    duck = np.zeros(N)
    evs = []
    for i, e in enumerate(events or []):
        try:
            t = float(e.get('t'))
            typ = str(e.get('type', '')).lower()
        except (AttributeError, TypeError, ValueError):
            continue
        if math.isfinite(t) and 0.0 <= t < N / SR:
            evs.append((t, i, typ, e))
    evs.sort(key=lambda x: (x[0], x[1]))
    cont = {'tone': [], 'telegraph': [], 'crawl': [], 'heartbeat': []}
    nfoot = 0
    last_pop = None
    counts = {}
    for t, i, typ, e in evs:
        rng = np.random.default_rng([SEED, i])
        x, lvl, pan, loud = None, 0.0, 0.0, False
        kind = str(e.get('kind', '')).lower()
        if typ in ('tone', 'telegraph'):
            cont[typ].append((t, bool(e.get('on'))))
        elif typ in ('crawl', 'heartbeat'):
            try:
                lv = float(e.get('level', 0.0))
            except (TypeError, ValueError):
                lv = 0.0
            cont[typ].append((t, float(np.clip(lv if math.isfinite(lv) else 0.0, 0.0, 1.0))))
        elif typ == 'key':
            x, lvl, pan = sfx_key(rng), J(rng, LEVEL['key'], 0.15), 0.12 + rng.uniform(-0.06, 0.06)
        elif typ == 'enter':
            x, lvl, pan = sfx_enter(rng), LEVEL['enter'], 0.12
        elif typ == 'knock':
            x, lvl, pan = sfx_knock(rng, kind == 'dash'), J(rng, LEVEL['knock'], 0.08), rng.uniform(-0.08, 0.08)
        elif typ == 'footstep':
            masked = bool(e.get('masked'))
            x = sfx_footstep(rng, masked)
            lvl = J(rng, LEVEL['footstep_m' if masked else 'footstep'], 0.12)
            pan = (-0.1 if nfoot % 2 == 0 else 0.1)
            nfoot += 1
        elif typ == 'creak':
            loud = bool(e.get('loud'))
            x, lvl, pan = sfx_creak(rng, loud), LEVEL['creak_loud' if loud else 'creak'], rng.uniform(-0.15, 0.15)
        elif typ == 'caught':
            x, lvl, loud = sfx_caught(rng), LEVEL['caught'], True
        elif typ == 'clink':
            x, lvl, pan = sfx_clink(rng), LEVEL['clink'], 0.25
        elif typ == 'whoosh':
            x, lvl = sfx_whoosh(rng), LEVEL['whoosh']
        elif typ == 'lock':
            kind = kind if kind in ('click', 'wrong', 'open') else 'click'
            x, lvl, pan, loud = sfx_lock(rng, kind), LEVEL['lock_' + kind], 0.2, kind == 'wrong'
        elif typ == 'door':
            x, lvl, pan, loud = sfx_door(rng), LEVEL['door'], 0.25, True
        elif typ == 'breaker':
            x, lvl, pan, loud = sfx_breaker(rng), LEVEL['breaker'], -0.2, True
        elif typ == 'static':
            x, lvl = sfx_static(rng), LEVEL['static']
        elif typ == 'ui':
            kind = 'select' if kind == 'select' else 'move'
            x, lvl = sfx_ui(rng, kind), LEVEL['ui_' + kind]
        elif typ == 'pop':
            choices = [m for m in POP_NOTES if m != last_pop]
            last_pop = int(rng.choice(choices))
            x, lvl, pan = sfx_pop(rng, last_pop), J(rng, LEVEL['pop'], 0.1), rng.uniform(-0.2, 0.2)
        elif typ == 'sting' and kind in STINGS:
            x, lvl, loud = STINGS[kind](rng), LEVEL['sting_' + kind], True
        else:
            continue
        counts[typ] = counts.get(typ, 0) + 1
        if x is not None:
            add2(out, x, ns(t), lvl, pan)
        if loud:
            add_duck(duck, t, hold=0.5 if typ == 'sting' and kind in ('fail', 'reveal') else 0.25)

    rng = np.random.default_rng([SEED, 9001])
    y, s0 = render_cw(pair_up(cont['tone'], N / SR), N, rng, 620.0, LEVEL['tone'], 0.0025,
                      LEVEL['tone_crackle'])
    if y is not None:
        add2(out, y, s0, 1.0, -0.12)
    pulses = pair_up(cont['telegraph'], N / SR)
    y, s0 = render_cw(pulses, N, rng, 700.0, LEVEL['telegraph'], 0.0004, 0.0)
    if y is not None:
        add2(out, y, s0, 1.0, 0.1)
        for a, b in pulses:
            for tt, g in ((a, 1.0), (b, 0.6)):
                tk = _clack(rng, ns(0.03), [2400, 900, 4100], [0.003, 0.006, 0.002], [1.0, 0.6, 0.3],
                            noise_hp=2500.0, noise_tau=0.0006)
                add2(out, fade(norm(tk), 0.0002, 0.005), ns(tt), LEVEL['telegraph_tick'] * g, 0.1)
    if cont['crawl']:
        y, s0 = render_crawl(cont['crawl'], N, rng)
        if y is not None:
            add2(out, y, s0)
    if cont['heartbeat']:
        add2(out, render_heartbeat(cont['heartbeat'], N, kit), 0, LEVEL['heartbeat'], 0.0)
    for k in cont:
        if cont[k]:
            counts[k] = len(cont[k])
    return out, duck, counts


# ----------------------------------------------------------------------------
# master
# ----------------------------------------------------------------------------

def lufs(x):
    """ITU-R BS.1770 integrated loudness (K-weighting, 400 ms blocks, gating)."""
    n = len(x)
    B, hop = ns(0.4), ns(0.1)
    if n < B:
        return -70.0
    nfft = next_fast(n + ns(0.2))
    X = np.fft.rfft(x, nfft, axis=0)
    w = TAU * np.fft.rfftfreq(nfft, 1.0 / SR) / SR
    z1 = np.exp(-1j * w)
    z2 = z1 * z1
    H = ((1.53512485958697 - 2.69169618940638 * z1 + 1.19839281085285 * z2)
         / (1.0 - 1.69065929318241 * z1 + 0.73248077421585 * z2)
         * (1.0 - 2.0 * z1 + z2) / (1.0 - 1.99004745483398 * z1 + 0.99007225036621 * z2))
    y = np.fft.irfft(X * H[:, None], nfft, axis=0)[:n]
    c = np.concatenate([[0.0], np.cumsum(np.sum(y * y, axis=1))])
    st = np.arange(0, n - B + 1, hop)
    z = (c[st + B] - c[st]) / B
    lk = -0.691 + 10.0 * np.log10(z + 1e-20)
    m = lk > -70.0
    if not np.any(m):
        return -70.0
    rel = -0.691 + 10.0 * math.log10(float(np.mean(z[m]))) - 10.0
    m &= lk > rel
    return -0.691 + 10.0 * math.log10(float(np.mean(z[m])))


def sliding_min(x, w):
    h = w // 2
    xp = np.pad(x, (h, h), constant_values=1.0)
    L = len(xp)
    nb = -(-L // w)
    xq = np.pad(xp, (0, nb * w - L), constant_values=1.0).reshape(nb, w)
    pre = np.minimum.accumulate(xq, axis=1).ravel()
    suf = np.minimum.accumulate(xq[:, ::-1], axis=1)[:, ::-1].ravel()
    i = np.arange(len(x))
    return np.minimum(suf[i], pre[i + w - 1])


def limiter(x, ceil_lin, hw=0.010):
    """Zero-latency-offline peak limiter: windowed-min gain, box-smoothed
    (guarantees |y| <= ceil with ~20 ms gain ramps)."""
    h = max(1, ns(hw))
    w = 2 * h + 1
    pk = np.max(np.abs(x), axis=1)
    g = np.minimum(1.0, ceil_lin / np.maximum(pk, 1e-12))
    m = sliding_min(g, w)
    c = np.concatenate([[0.0], np.cumsum(np.pad(m, (h, h), mode='edge'))])
    gs = np.minimum((c[w:] - c[:-w]) / w, 1.0)
    return x * gs[:, None], float(np.min(gs))


def true_peak_db(x):
    n = len(x)
    nfft = next_fast(n + 4096)
    X = np.fft.rfft(x, nfft, axis=0)
    f = np.fft.rfftfreq(nfft)
    pk = float(np.max(np.abs(x)))
    for p in (1, 2, 3):
        H = np.exp(1j * TAU * f * p / 4.0)[:, None]
        pk = max(pk, float(np.max(np.abs(np.fft.irfft(X * H, nfft, axis=0)[:n]))))
    return todb(pk)


def master(mix):
    mix = ffilt(mix, r_hp(10, 1), pad=ns(1.0))   # DC / subsonic guard
    mix -= mix.mean(axis=0)
    l0 = lufs(mix)
    g = float(np.clip(TARGET_LUFS - l0, -20.0, 15.0)) if l0 > -69.0 else 0.0
    ceil = float(undb(LIMIT_CEIL_DB))
    for _ in range(3):
        y, gmin = limiter(mix * undb(g), ceil)
        l1 = lufs(y)
        if l1 <= -69.0 or abs(l1 - TARGET_LUFS) < 0.25:
            break
        g = float(np.clip(g + (TARGET_LUFS - l1), -20.0, 18.0))
    tp = true_peak_db(y)
    if tp > TRUE_PEAK_DB - 0.05:
        y *= undb(TRUE_PEAK_DB - 0.1 - tp)
    y = fade(y, 0.003, 0.025)
    return y, {'in_lufs': l0, 'gain_db': g, 'max_gr_db': -todb(gmin)}


def write_wav(path, y):
    rng = np.random.default_rng([SEED, 16])
    tpdf = (rng.random(y.shape) - rng.random(y.shape)) * (np.abs(y) > 0.5 / 32767.0)
    pcm = np.clip(np.round(y * 32767.0 + tpdf), -32767, 32767).astype('<i2')   # digital silence stays 0
    with wave.open(path, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(np.ascontiguousarray(pcm).tobytes())


def main(argv):
    if len(argv) != 3:
        sys.stderr.write('usage: python -I soundtrack.py <events.json> <out.wav>\n')
        return 2
    t0 = time.perf_counter()
    with open(argv[1], 'r', encoding='utf-8') as f:
        spec = json.load(f)
    dur = float(spec.get('duration', 46.0))
    N = max(1, int(round(dur * SR)))

    music, secs = render_music(spec.get('music', []), N)
    kit = make_kit()
    sfx, duck, counts = render_sfx(spec.get('events', []), N, kit)
    mus_active = np.max(np.abs(music), axis=1) > 1e-4
    mus_rms = todb(rms(music[mus_active])) if np.any(mus_active) else -120.0
    mix = music * undb(-DUCK_DB * duck)[:, None] + sfx
    y, info = master(mix)
    write_wav(argv[2], y)

    log = sys.stderr.write
    log('soundtrack: %s  (%.2f s, %d frames)\n' % (argv[2], N / SR, N))
    for s in secs:
        log('  music %-8s requested %6.3f s -> starts %6.3f s\n' % (s['cue'], s['t'], s['start'] / SR))
    log('  events: %s\n' % ', '.join('%s=%d' % kv for kv in sorted(counts.items())))
    log('  music bus %.1f dBFS RMS (while playing); master %+.1f dB, max limiting %.1f dB\n'
        % (mus_rms, info['gain_db'], max(0.0, info['max_gr_db'])))
    log('  output %.1f LUFS, true peak %.2f dBTP; rendered in %.1f s\n'
        % (lufs(y), true_peak_db(y), time.perf_counter() - t0))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
