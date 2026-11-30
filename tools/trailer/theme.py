"""Render the trailer's groove as a seamless loop for the 404 page's menu music.

Usage: python -I tools/trailer/theme.py <out.wav>

The groove repeats every 8 bars (19.2 s at 100 BPM). The file holds one bar of
lead-in, the 8-bar loop body, and one bar of tail; the page loops the body with
AudioBufferSourceNode.loopStart/loopEnd, so encoder padding never causes a gap.
"""
import sys
import wave
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import soundtrack as st  # noqa: E402

LOOP_BARS = 8
FIRST = 7  # lead-in bar; bar 0 has a crash cymbal, so start well after it


def main(out):
    music = st.Music()
    n_total = (FIRST + LOOP_BARS + 2) * st.BAR_N
    y = music.render('groove', n_total)          # (n, 2) float, continuous render
    clip = y[FIRST * st.BAR_N:(FIRST + LOOP_BARS + 2) * st.BAR_N]
    peak = float(np.max(np.abs(clip))) or 1.0
    clip = clip / peak * 0.5                      # menu music sits well below the SFX
    pcm = (np.clip(clip, -1, 1) * 32767).astype('<i2')
    with wave.open(out, 'wb') as w:
        w.setnchannels(2)
        w.setsampwidth(2)
        w.setframerate(st.SR)
        w.writeframes(pcm.tobytes())
    print(f'wrote {out}: {len(clip) / st.SR:.2f} s; loop body {st.BAR_N / st.SR:.2f}..{(1 + LOOP_BARS) * st.BAR_N / st.SR:.2f} s')


if __name__ == '__main__':
    main(sys.argv[1])
