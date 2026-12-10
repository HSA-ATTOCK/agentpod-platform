#!/usr/bin/env python3
"""check_contrast.py: checks text and background colours against WCAG contrast (4.5:1, or 3:1 for large text).

Usage:
  python3 check_contrast.py "#TEXT on #BACKGROUND" ["#TEXT on #BACKGROUND" ...] [--large]
  python3 check_contrast.py --palette "#hex,#hex,#hex,..."

Colours: #rgb, #rrggbb, rgb(...), rgba(...) (the alpha is blended over the background), white, black.

Checks:
  - each pair's contrast ratio, against 4.5:1 for normal text, or 3:1 with --large (text 24px and
    up, or 18.66px bold and up, and UI parts such as borders and icons)
  - on a fail it suggests the nearest shade of the same hue that passes: darker on a light
    background, lighter on a dark one
  --palette prints every text/background pair of your colours as a grid and lists the pairs that pass

Example:
  python3 check_contrast.py "#D2452B on #FFF8EE" "#FFFFFF on #1F2937"
"""
import argparse
import colorsys
import math
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

NORMAL, LARGE = 4.5, 3.0
WHITE, BLACK = (255.0, 255.0, 255.0, 1.0), (0.0, 0.0, 0.0, 1.0)


def ratio_text(r):
    """Two decimals, never rounded up: 4.499 shows as 4.49, so a fail never reads as 4.50."""
    return f"{math.floor(r * 100) / 100:.2f}:1"


def parse(s):
    try:
        return c.parse_colour(s)
    except ValueError:
        c.usage_error(f"{s!r} isn't a colour. Use #rgb, #rrggbb, rgb(...) or rgba(...).")


def opaque_background(bg):
    return c.blend(bg, WHITE) if bg[3] < 1 else bg


def to_hex(rgb):
    return "#" + "".join(f"{max(0, min(255, round(x))):02X}" for x in rgb[:3])


def suggest(fg, bg, target=NORMAL):
    """The nearest shade of fg's hue that reaches target on bg."""
    bg = opaque_background(bg)
    fg = c.blend(fg, bg)
    darker = c.contrast_ratio(BLACK, bg) >= c.contrast_ratio(WHITE, bg)
    h, l, s = colorsys.rgb_to_hls(*(x / 255 for x in fg[:3]))
    for i in range(1, 401):
        nl = l * (1 - i / 400) if darker else l + (1 - l) * i / 400
        hexv = to_hex(tuple(x * 255 for x in colorsys.hls_to_rgb(h, nl, s)))
        if c.contrast_ratio(hexv, bg) >= target:
            return hexv
    return "#000000" if darker else "#FFFFFF"


def split_pair(pair):
    parts = re.split(r"\s+on\s+", pair.strip(), flags=re.I)
    if len(parts) != 2 or not all(parts):
        c.usage_error(f'write each pair as "#text on #background" (got {pair!r}).')
    return parts


def check_pair(report, pair, large):
    fg_s, bg_s = split_pair(pair)
    fg, bg = parse(fg_s), parse(bg_s)
    r = c.contrast_ratio(fg, bg)
    need = LARGE if large else NORMAL
    shown = f"{fg_s} on {bg_s} is {ratio_text(r)}"
    if r >= need:
        what = "large text and UI parts (3:1)" if large else "normal text (4.5:1)"
        report.ok(f"{shown}: passes for {what}.")
        return
    fix = suggest(fg, bg, need)
    keeps = "" if fg[3] >= 1 else " as a solid colour"
    if large:
        report.problem(f"{shown}, under 3:1 even for large text and UI parts. To keep the hue{keeps}, try {fix} ({ratio_text(c.contrast_ratio(fix, bg))}).")
    else:
        also = " It passes for large text and UI parts only (3:1)." if r >= LARGE else ""
        report.problem(f"{shown}, under 4.5:1 for normal text.{also} To keep the hue{keeps}, try {fix} ({ratio_text(c.contrast_ratio(fix, bg))}), or use --large if this is only large text or a UI part.")


def palette(report, spec):
    names = [s.strip() for s in re.split(r",(?![^()]*\))", spec) if s.strip()]
    if len(names) < 2:
        c.usage_error('--palette needs at least two colours, e.g. --palette "#1F2937,#FFFFFF,#D2452B"')
    cols = {n: parse(n) for n in names}
    width = max(9, max(len(n) for n in names) + 1)
    report.info("Contrast grid: text colour down the side, background along the top. AA = passes 4.5:1 (any text); lg = passes 3:1 (good enough for large text and UI parts).")
    report.info(" " * width + "".join(n.rjust(width + 3) for n in names))
    normal, large = [], []
    for fg in names:
        row = fg.ljust(width)
        for bg in names:
            if fg == bg:
                row += "–".rjust(width + 3)
                continue
            r = c.contrast_ratio(cols[fg], cols[bg])
            mark = "AA" if r >= NORMAL else ("lg" if r >= LARGE else "  ")
            row += f"{math.floor(r * 100) / 100:.2f} {mark}".rjust(width + 3)
            (normal if r >= NORMAL else large if r >= LARGE else []).append(f"{fg} on {bg} ({ratio_text(r)})")
        report.info(row)
    report.info("These pairs pass for normal text: " + (", ".join(normal) or "none") + ".")
    report.info("These pass for large text and UI parts only: " + (", ".join(large) or "none") + ".")


def main():
    ap = argparse.ArgumentParser(prog="check_contrast.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pairs", nargs="*", help='"#text on #background"')
    ap.add_argument("--large", action="store_true", help="the text is large (24px+, or 18.66px+ bold) or a UI part: needs 3:1")
    ap.add_argument("--palette", help="comma-separated colours: print every pair as a grid")
    args = ap.parse_args()
    if not args.pairs and not args.palette:
        c.usage_error('give at least one pair, e.g. "#767676 on #ffffff", or --palette "#hex,#hex".')
    for pair in args.pairs:
        split_pair(pair)  # every pair is valid before anything is printed
    report = c.Report()
    for pair in args.pairs:
        check_pair(report, pair, args.large)
    if args.palette:
        palette(report, args.palette)
    report.finish()


if __name__ == "__main__":
    main()
