"""YouTube thumbnail for the 404 trailer (1280x720), lettered in the game's own pixel font.

Usage: python -I tools/trailer/thumbnail.py <frame.png> <out.png>
"""
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont, ImageEnhance

ROOT = Path(__file__).resolve().parents[2]
FONT = ROOT / 'assets' / '404' / 'font' / 'signal404.ttf'

AMBER, BONE, RED, VOID, TEAL = (245, 165, 36), (241, 230, 214), (255, 92, 97), (6, 5, 10), (111, 224, 200)


def font(px):
    return ImageFont.truetype(str(FONT), px)  # 12px em: multiples of 12 stay crisp


def lettered(draw, xy, text, size, fill, shadow=8):
    f = font(size)
    x, y = xy
    for dx, dy in ((shadow, shadow), (shadow, 0), (0, shadow)):
        draw.text((x + dx, y + dy), text, font=f, fill=VOID)
    draw.text((x, y), text, font=f, fill=fill)
    return draw.textbbox((x, y), text, font=f)


def main(src, out):
    # The caught moment: visitor above, the listener reaching up, on the left half.
    frame = Image.open(src).convert('RGB').crop((170, 118, 890, 523)).resize((1280, 720), Image.NEAREST)
    frame = ImageEnhance.Brightness(frame).enhance(0.7)
    shade = Image.new('RGBA', (1280, 720), (6, 5, 10, 0))
    d = ImageDraw.Draw(shade)
    for x in range(560, 1280, 4):  # dark band on the right for the lettering
        k = min(1, (x - 560) / 360)
        d.rectangle([x, 0, x + 3, 720], fill=(6, 5, 10, int(225 * k ** 0.8)))
    frame = Image.alpha_composite(frame.convert('RGBA'), shade)

    d = ImageDraw.Draw(frame)
    lettered(d, (700, 56), '404', 192, AMBER, shadow=12)
    lettered(d, (704, 300), 'YOUR TYPO', 72, BONE, shadow=6)
    lettered(d, (704, 396), 'IS HAUNTED', 72, RED, shadow=6)
    lettered(d, (708, 520), 'walk while it crackles.', 36, TEAL, shadow=4)
    lettered(d, (708, 572), 'freeze when it goes quiet.', 36, TEAL, shadow=4)
    frame.convert('RGB').save(out, optimize=True)
    print('wrote', out)


if __name__ == '__main__':
    main(sys.argv[1], sys.argv[2])
