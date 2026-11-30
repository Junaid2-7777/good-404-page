"""Assemble the trailer: captured frames + event log → soundtrack → 1080p MP4.

  1. node tools/serve.mjs 4040            (site)
  2. node tools/trailer/sink.mjs <out>     (frame sink on :4041)
  3. open http://localhost:4040/tools/trailer/ and run  await render({ sink: 'http://localhost:4041' })
  4. python -I tools/trailer/build.py <out> media/404-trailer.mp4
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent


def main(out_dir, target):
    out = Path(out_dir)
    events = out / 'events.json'
    d = json.loads(events.read_text(encoding='utf-8'))

    # Continuous corridor sounds (crawl, heartbeat) stop at the last scene cut into the map.
    ev = d['events']
    cut = max(e['t'] for e in ev if e['type'] == 'static')
    ev = [e for e in ev if not (e['type'] in ('crawl', 'heartbeat') and e['t'] >= cut)]
    ev += [{'t': cut, 'type': 'crawl', 'level': 0}, {'t': cut, 'type': 'heartbeat', 'level': 0}]
    d['events'] = sorted(ev, key=lambda e: e['t'])
    events.write_text(json.dumps(d, indent=1), encoding='utf-8')

    wav = out / 'soundtrack.wav'
    subprocess.run([sys.executable, '-I', str(HERE / 'soundtrack.py'), str(events), str(wav)], check=True)

    video = out / 'video-only.mp4'
    subprocess.run([
        'ffmpeg', '-y', '-loglevel', 'error', '-framerate', str(d['fps']), '-i', str(out / 'frames' / '%05d.png'),
        '-vf', 'scale=1920:1080:flags=neighbor,format=yuv420p',
        '-c:v', 'libx264', '-preset', 'slow', '-crf', '16', '-tune', 'animation', str(video),
    ], check=True)

    Path(target).parent.mkdir(parents=True, exist_ok=True)
    subprocess.run([
        'ffmpeg', '-y', '-loglevel', 'error', '-i', str(video), '-i', str(wav),
        '-c:v', 'copy', '-af', 'loudnorm=I=-14:TP=-1.5:LRA=11', '-c:a', 'aac', '-b:a', '256k', '-ar', '48000',
        '-movflags', '+faststart', '-shortest', str(target),
    ], check=True)
    print('wrote', target)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
