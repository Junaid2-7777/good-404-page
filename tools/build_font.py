#!/usr/bin/env python3
"""Build the Signal404 pixel font from its single source of truth.

    python tools/build_font.py

Reads   assets/404/font/glyphs.json   (metrics + every glyph as rows of '#'/'.')
Writes  assets/404/font/glyphs.js     (ES module imported by assets/404/font.js)
        assets/404/font/signal404.ttf
        assets/404/font/signal404.woff        (Regular, WOFF 1.0 / zlib)
        assets/404/font/signal404-bold.woff   (Bold = 1px horizontal smear)

Outlines: every lit pixel becomes part of an axis-aligned rectangle (horizontal
runs, merged with identical runs on the rows below), TrueType contours,
clockwise. One art pixel = PX font units and the em is exactly
ASCENT + DESCENT pixels, so the font is pixel-perfect when

    font-size = N x (ASCENT + DESCENT) px    (with the shipped data: 12, 24, 36, 48 px ...)

and line-height is 1 (or `normal`: hhea and OS/2 typo/win metrics all equal
ascent = ASCENT px, descent = DESCENT px, lineGap = 0, USE_TYPO_METRICS set).
For multi-line paragraphs keep the leading an even number of pixels so the
half-leading stays whole, e.g. line-height: calc(14 / 12).
(The canvas default pitch metrics.lineH = EM + 1 has no half-leading issue.)
Requires fontTools (pip install fonttools). WOFF uses zlib, no brotli needed.
"""

import calendar
import json
import sys
from pathlib import Path

from fontTools.fontBuilder import FontBuilder
from fontTools.misc.timeTools import timestampSinceEpoch
from fontTools.pens.ttGlyphPen import TTGlyphPen
from fontTools.ttLib import TTFont
from fontTools.ttLib.tables.O_S_2f_2 import Panose

ROOT = Path(__file__).resolve().parent.parent
FONT_DIR = ROOT / "assets" / "404" / "font"
SRC = FONT_DIR / "glyphs.json"

PX = 100  # font units per art pixel -> unitsPerEm = PX * (ASCENT + DESCENT)
# Fixed timestamps keep the binaries reproducible (no diff when nothing changed).
BUILD_TIME = timestampSinceEpoch(calendar.timegm((2026, 11, 30, 0, 0, 0)))
FAMILY = "Signal404"


# --------------------------------------------------------------------------
# glyph data
# --------------------------------------------------------------------------

def load():
    data = json.loads(SRC.read_text(encoding="utf-8"))
    m = data["metrics"]
    cell_w, em_h = m["cellW"], m["ascent"] + m["descent"]
    assert m["lineH"] >= em_h, "lineH must cover ascent + descent"
    masks = {}
    for ch, rows in data["glyphs"].items():
        if len(ch) != 1:
            sys.exit(f"glyph key {ch!r} must be a single character")
        if len(rows) != em_h:
            sys.exit(f"glyph {ch!r}: {len(rows)} rows, expected {em_h}")
        mask = []
        for y, row in enumerate(rows):
            if len(row) != cell_w or set(row) - {"#", "."}:
                sys.exit(f"glyph {ch!r} row {y}: {row!r} (need {cell_w} chars of '#'/'.')")
            mask.append(sum(1 << x for x, c in enumerate(row) if c == "#"))
        masks[ch] = mask
    fb = data["fallback"]
    if fb not in masks:
        sys.exit(f"fallback glyph {fb!r} missing")
    for src, dst in data.get("aliases", {}).items():
        if dst not in masks:
            sys.exit(f"alias {src!r} -> {dst!r}: target glyph missing")
    return data, masks


def smear(mask):
    """Pixel-font bold: every row OR'ed with itself shifted 1px right, except that
    a pixel is never added where it would close a 1px counter (m w M W … ü «),
    i.e. x+1 is only lit when x+2 is unlit. Must match buildAtlas() in font.js."""
    return [r | ((r << 1) & ~(r >> 1)) for r in mask]


def rectangles(mask):
    """Lit pixels -> list of (x, y, w, h) rectangles (row runs merged downwards)."""
    runs_by_row = []
    for row in mask:
        runs, x = [], 0
        while row >> x:
            if row >> x & 1:
                start = x
                while row >> x & 1:
                    x += 1
                runs.append((start, x - start))
            else:
                x += 1
        runs_by_row.append(runs)
    rects, open_ = [], {}  # (x, w) -> [x, y, w, h]
    for y, runs in enumerate(runs_by_row):
        nxt = {}
        for run in runs:
            if run in open_:
                r = open_.pop(run)
                r[3] += 1
            else:
                r = [run[0], y, run[1], 1]
            nxt[run] = r
        rects.extend(open_.values())
        open_ = nxt
    rects.extend(open_.values())
    return [tuple(r) for r in rects]


def ttglyph(mask, ascent):
    pen = TTGlyphPen(None)
    for x, y, w, h in rectangles(mask):
        x0, x1 = x * PX, (x + w) * PX
        top, bottom = (ascent - y) * PX, (ascent - y - h) * PX
        # clockwise (y-up): bottom-left -> top-left -> top-right -> bottom-right
        pen.moveTo((x0, bottom))
        pen.lineTo((x0, top))
        pen.lineTo((x1, top))
        pen.lineTo((x1, bottom))
        pen.closePath()
    return pen.glyph()


# --------------------------------------------------------------------------
# outputs
# --------------------------------------------------------------------------

def write_js(data, masks):
    m = data["metrics"]
    order = sorted(masks, key=ord)
    lines = [
        "// GENERATED by tools/build_font.py from ./glyphs.json. Do not edit by hand:",
        "// change glyphs.json and re-run `python tools/build_font.py`.",
        "// Each glyph = ascent + descent row bitmasks, top row first; bit x (1 << x) = column x.",
        f"export const METRICS = {json.dumps(m)};",
        f"export const FALLBACK = {json.dumps(data['fallback'])};",
        f"export const ALIASES = {json.dumps(data.get('aliases', {}))};",
        "export const GLYPHS = {",
    ]
    for ch in order:
        lines.append(f"  {json.dumps(ch)}: [{','.join(str(r) for r in masks[ch])}],")
    lines.append("};")
    out = FONT_DIR / "glyphs.js"
    out.write_text("\n".join(lines) + "\n", encoding="ascii", newline="\n")
    return out


def glyph_name(ch):
    cp = ord(ch)
    if cp == 0x20:
        return "space"
    return f"uni{cp:04X}" if cp <= 0xFFFF else f"u{cp:05X}"


def build(data, masks, bold):
    m = data["metrics"]
    ascent, descent, cell_w = m["ascent"], m["descent"], m["cellW"]
    upm = PX * (ascent + descent)
    advance = (cell_w + (m.get("boldExtra", 1) if bold else 0)) * PX
    style = "Bold" if bold else "Regular"

    chars = sorted(masks, key=ord)
    order = [".notdef"] + [glyph_name(c) for c in chars]
    shapes = {glyph_name(c): (smear(masks[c]) if bold else masks[c]) for c in chars}
    shapes[".notdef"] = smear(masks[data["fallback"]]) if bold else masks[data["fallback"]]

    cmap = {ord(c): glyph_name(c) for c in chars}
    for src, dst in data.get("aliases", {}).items():
        if ord(src) >= 0x20 and ord(src) not in cmap:
            cmap[ord(src)] = glyph_name(dst)

    fb = FontBuilder(upm, isTTF=True)
    fb.setupHead(
        unitsPerEm=upm, fontRevision=float(data.get("version", "1.0")),
        created=BUILD_TIME, modified=BUILD_TIME,
        macStyle=1 if bold else 0, lowestRecPPEM=ascent + descent,
    )
    fb.setupGlyphOrder(order)
    fb.setupCharacterMap(cmap)
    fb.setupGlyf({name: ttglyph(shapes[name], ascent) for name in order})
    glyf = fb.font["glyf"]
    fb.setupHorizontalMetrics({
        name: (advance, glyf[name].xMin if glyf[name].numberOfContours else 0)
        for name in order
    })
    fb.setupHorizontalHeader(ascent=ascent * PX, descent=-descent * PX, lineGap=0)
    fb.setupNameTable({
        "familyName": FAMILY,
        "styleName": style,
        "uniqueFontIdentifier": f"{FAMILY}-{style};{data.get('version', '1.000')}",
        "fullName": f"{FAMILY} {style}",
        "psName": f"{FAMILY}-{style}",
        "version": f"Version {data.get('version', '1.000')}",
        "description": "Monospace pixel font made for the Station 404 error page.",
        "licenseDescription": "MIT License (see the repository LICENSE).",
    }, mac=False)
    panose = Panose()
    panose.bFamilyType = 2       # Latin text
    panose.bWeight = 8 if bold else 5
    panose.bProportion = 9       # monospaced
    fb.setupOS2(
        version=4,
        achVendID="S404",
        usWeightClass=700 if bold else 400,
        usWidthClass=5,
        fsType=0,
        # bit 5 BOLD / bit 6 REGULAR, bit 7 USE_TYPO_METRICS
        fsSelection=(0x20 if bold else 0x40) | 0x80,
        sTypoAscender=ascent * PX, sTypoDescender=-descent * PX, sTypoLineGap=0,
        usWinAscent=ascent * PX, usWinDescent=descent * PX,
        sxHeight=m["xHeight"] * PX, sCapHeight=m["capHeight"] * PX,
        yStrikeoutSize=PX, yStrikeoutPosition=(ascent - 6) * PX,  # the hyphen row
        usDefaultChar=0, usBreakChar=0x20, usMaxContext=1,
        panose=panose,
    )
    os2 = fb.font["OS/2"]
    os2.recalcCodePageRanges(fb.font)
    os2.updateFirstAndLastCharIndex(fb.font)
    fb.setupPost(
        keepGlyphNames=False, isFixedPitch=1,
        underlinePosition=-PX, underlineThickness=PX,  # last descender row
    )
    return fb.font


def verify(path, data, masks, bold):
    f = TTFont(str(path))
    m = data["metrics"]
    upm = f["head"].unitsPerEm
    assert upm == PX * (m["ascent"] + m["descent"]), "unitsPerEm"
    assert f["maxp"].numGlyphs == len(masks) + 1, "glyph count"
    cmap = f.getBestCmap()
    missing = [c for c in masks if ord(c) not in cmap]
    assert not missing, f"unmapped: {missing}"
    adv = {w for w, _ in f["hmtx"].metrics.values()}
    want = (m["cellW"] + (m.get("boldExtra", 1) if bold else 0)) * PX
    assert adv == {want}, f"advances {adv}"
    hh, os2 = f["hhea"], f["OS/2"]
    assert hh.ascent - hh.descent + hh.lineGap == upm
    assert os2.sTypoAscender - os2.sTypoDescender + os2.sTypoLineGap == upm
    assert os2.usWinAscent >= f["head"].yMax and os2.usWinDescent >= -f["head"].yMin
    assert os2.fsSelection & 0x80, "USE_TYPO_METRICS"
    return f["maxp"].numGlyphs, path.stat().st_size


def main():
    data, masks = load()
    m = data["metrics"]
    js = write_js(data, masks)
    print(f"{js.relative_to(ROOT)}: {len(masks)} glyphs")

    outputs = []
    regular = build(data, masks, bold=False)
    ttf = FONT_DIR / "signal404.ttf"
    regular.save(str(ttf))
    outputs.append((ttf, False))
    regular.flavor = "woff"
    woff = FONT_DIR / "signal404.woff"
    regular.save(str(woff))
    outputs.append((woff, False))

    bold = build(data, masks, bold=True)
    bold.flavor = "woff"
    bwoff = FONT_DIR / "signal404-bold.woff"
    bold.save(str(bwoff))
    outputs.append((bwoff, True))

    for path, is_bold in outputs:
        n, size = verify(path, data, masks, is_bold)
        print(f"{path.relative_to(ROOT)}: {n} glyphs, {size} bytes")
    em = m["ascent"] + m["descent"]
    print(f"crisp at font-size = N x {em}px ({em}, {em * 2}, {em * 3}, ...), line-height: 1")


if __name__ == "__main__":
    main()
