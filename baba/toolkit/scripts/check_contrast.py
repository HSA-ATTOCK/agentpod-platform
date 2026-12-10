#!/usr/bin/env python3
"""check_contrast.py: checks text and background colours against WCAG contrast (4.5:1, or 3:1 for large text).

Usage:
  python3 check_contrast.py "#TEXT on #BACKGROUND" ["#TEXT on #BACKGROUND" ...] [--large]
  python3 check_contrast.py --palette "#hex,#hex,#hex,..."
  python3 check_contrast.py --code FOLDER

Colours: #rgb, #rrggbb, rgb(...), rgba(...) (the alpha is blended over the background), white, black.

Checks:
  - each pair's contrast ratio, against 4.5:1 for normal text, or 3:1 with --large (text 24px and
    up, or 18.66px bold and up, and UI parts such as borders and icons)
  - on a fail it suggests the nearest shade of the same hue that passes: darker on a light
    background, lighter on a dark one
  --palette prints every text/background pair of your colours as a grid and lists the pairs that pass
  --code reads the colours in a website's or app's source (CSS, CSS variables, a JS/TS theme
    object, inline styles): a text colour and background set together that fail are PROBLEMs; a
    text colour set alone is checked against the main page background and is a CHECK when it
    falls short (it may sit on another colour, or be large)

Example:
  python3 check_contrast.py "#D2452B on #FFF8EE" "#FFFFFF on #1F2937"
"""
import argparse
import colorsys
import math
import os
import re
import sys
from pathlib import Path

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


# ---------------------------------------------------------------------------------------------
# --code: text colours read from app or site source (CSS, and style objects in JS/TS).
# ---------------------------------------------------------------------------------------------
CODE_FILES = {".css", ".scss", ".sass", ".less", ".ts", ".tsx", ".js", ".jsx", ".mjs", ".html", ".htm", ".vue", ".svelte", ".astro"}
MARKUP = {".html", ".htm", ".vue", ".svelte", ".astro"}
SKIP_DIRS = {"node_modules", ".git", ".next", "_next", "out", "dist", "build", ".expo", "coverage", "android", "ios", "Pods", "vendor"}
COLOUR = r"#[0-9a-fA-F]{8}\b|#[0-9a-fA-F]{6}\b|#[0-9a-fA-F]{3,4}\b|rgba?\([^()]*\)"
DECL = re.compile(r"""(?:^|[\s,;(])['"]?(--[\w-]+|[A-Za-z][\w-]*)['"]?\s*:\s*((?:[^,;\n()]|\([^()]*\))+)""")
PAGE_HINT = re.compile(r"\b(?:body|html|:root|main|screen|container|scene\w*|page|safe\w*|wrapper|layout|app|root)\b", re.I)
MAIN_BG_FLOOR = 2.0  # text this faint on the main background can't be meant for it: it sits on something else


def _strip_comments(text):
    keep_lines = lambda m: "\n" * m.group(0).count("\n")
    text = re.sub(r"/\*.*?\*/", keep_lines, text, flags=re.S)
    return re.sub(r"(?<![:\"'\w])//[^\n]*", "", text)


class _Block:
    def __init__(self, path, line, header):
        self.path, self.line, self.header, self.own = path, line, header, []


def _blocks(path, text):
    """Brace blocks with their own declarations only (nested blocks taken out), and where they start."""
    top = _Block(path, 1, "")
    stack, out, line = [top], [top], 1
    for ch in text:
        if ch == "{":
            header = re.split(r"[;{}]", "".join(stack[-1].own))[-1].strip()[-80:]
            stack.append(_Block(path, line, header))
        elif ch == "}" and len(stack) > 1:
            out.append(stack.pop())
            stack[-1].own.append(";")
        else:
            if ch == "\n":
                line += 1
                for b in stack:
                    b.own.append("\n")
            else:
                stack[-1].own.append(ch)
    out.extend(stack[1:])
    return out


def _decls(block):
    own = "".join(block.own)
    for m in DECL.finditer(own):
        yield m.group(1), m.group(2).strip().strip("'\"").strip(), block.line + own.count("\n", 0, m.start(2))


def _code_files(target):
    p = Path(c.need_file(target))
    if p.is_file():
        return [p]
    return [f for f in sorted(p.rglob("*")) if f.is_file() and f.suffix.lower() in CODE_FILES
            and not any(part in SKIP_DIRS for part in f.relative_to(p).parts[:-1]) and f.stat().st_size < 1_000_000]


def _is_text_key(k):
    k = k.lower()
    return k == "color" or k.endswith("tintcolor") or k == "placeholdertextcolor"


def _is_bg_key(k):
    return k.lower() in ("backgroundcolor", "background-color", "background")


def code_scan(report, target):
    root = Path(target)
    files = _code_files(target)
    blocks, names, numbers = [], {}, {}
    for f in files:
        try:
            text = _strip_comments(f.read_text(encoding="utf-8", errors="replace"))
        except OSError:
            continue
        if f.suffix.lower() in MARKUP:
            text = re.sub(r"""\bstyle="([^"{}]*)\"""", r"style={\1}", text)
        rel = f.name if root.is_file() else str(f.relative_to(root))
        for b in _blocks(rel, text):
            blocks.append(b)
            for k, v, _ in _decls(b):
                key = k.lower()
                if k.startswith("--") or not (_is_text_key(k) or _is_bg_key(k) or key.endswith("color") or key in ("fill", "stroke", "border", "outline")):
                    if re.fullmatch(COLOUR, v):
                        names[k] = v if names.get(k, v) == v else None  # the same name with two values: don't guess
                    elif re.fullmatch(r"\d+(?:\.\d+)?", v):
                        numbers[k] = float(v) if numbers.get(k, float(v)) == float(v) else None

    def resolve(v):
        v = v.strip()
        if re.fullmatch(COLOUR, v):
            col = c.parse_colour(v)
            return col if col[3] >= 1 else None  # see-through colours depend on what's behind
        if v.lower() in ("white", "black"):
            return c.parse_colour(v.lower())
        m = re.fullmatch(r"var\(\s*(--[\w-]+)\s*(?:,[^()]*)?\)", v)
        ref = m.group(1) if m else (v.split(".")[-1] if re.fullmatch(r"[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)+|[A-Za-z_$][\w$]*", v) else None)
        return resolve(names[ref]) if ref and names.get(ref) else None

    def size_of(v):
        v = v.strip().lower()
        m = re.fullmatch(r"(\d+(?:\.\d+)?)(px|rem|em)?", v)
        if m:
            return float(m.group(1)) * (16 if m.group(2) in ("rem", "em") else 1)
        ref = v.split(".")[-1]
        return numbers.get(ref) if re.fullmatch(r"[\w$.]+", v) else None

    weights = {}
    for b in blocks:
        for k, v, _ in _decls(b):
            if _is_bg_key(k) and (col := resolve(v)):
                hexv = to_hex(col)
                weights[hexv] = weights.get(hexv, 0) + (3 if PAGE_HINT.search(b.header) else 1)
    main_bg = max(weights, key=weights.get) if weights else "#FFFFFF"
    sure, unsure, checked = {}, {}, 0
    for b in blocks:
        decls = list(_decls(b))
        size = next((s for k, v, _ in decls if k.lower() in ("fontsize", "font-size") for s in [size_of(v)] if s), None)
        bold = any(k.lower() in ("fontweight", "font-weight") and re.fullmatch(r"(?:bold|bolder|[7-9]00)", v.strip().lower()) for k, v, _ in decls)
        large = bool(size and (size >= 24 or (size >= 18.66 and bold)))
        need = LARGE if large else NORMAL
        bgs = [col for k, v, _ in decls if _is_bg_key(k) for col in [resolve(v)] if col]
        for k, v, line in decls:
            if not _is_text_key(k) or not (fg := resolve(v)):
                continue
            checked += 1
            where = f"{b.path} line {line}"
            if bgs:
                r = c.contrast_ratio(fg, bgs[0])
                if r < need:
                    sure.setdefault((to_hex(fg), to_hex(bgs[0]), need), []).append((v, where, r))
            else:
                r = c.contrast_ratio(fg, main_bg)
                if MAIN_BG_FLOOR <= r < need:
                    unsure.setdefault((to_hex(fg), main_bg, need), []).append((v, where, r))
    report.info(f"Read {len(files)} code file{'' if len(files) == 1 else 's'}: {checked} text colour{'' if checked == 1 else 's'} checked; "
                f"main background {main_bg}{' (most used)' if weights else ' (none set, so the default white)'}.")
    for (fg, bg, need), hits in sure.items():
        places = ", ".join(w for _, w, _ in hits[:3]) + (f" and {len(hits) - 3} more" if len(hits) > 3 else "")
        fix = suggest(c.parse_colour(fg), c.parse_colour(bg), need)
        report.problem(f"text {fg} on {bg} is {ratio_text(hits[0][2])}, under {need:g}:1 ({places}). Try {fix} for the text.")
    for (fg, bg, need), hits in unsure.items():
        places = ", ".join(w for _, w, _ in hits[:3]) + (f" and {len(hits) - 3} more" if len(hits) > 3 else "")
        fix = suggest(c.parse_colour(fg), c.parse_colour(bg), need)
        report.check(f"{hits[0][0]} ({fg}) text is {ratio_text(hits[0][2])} on the main background {bg} ({places}). Fine only if it sits on "
                     f"another colour there or is large (24px+, or 18.66px+ bold); otherwise use {fix}.")


def main():
    ap = c.Parser(prog="check_contrast.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("pairs", nargs="*", help='"#text on #background"')
    ap.add_argument("--large", action="store_true", help="the text is large (24px+, or 18.66px+ bold) or a UI part: needs 3:1")
    ap.add_argument("--palette", help="comma-separated colours: print every pair as a grid")
    ap.add_argument("--code", metavar="FOLDER", help="read the text colours in an app's or site's source (CSS and style objects)")
    args = ap.parse_args()
    if not args.pairs and not args.palette and not args.code:
        c.usage_error('give at least one pair, e.g. "#767676 on #ffffff", --palette "#hex,#hex", or --code FOLDER.')
    for pair in args.pairs:
        split_pair(pair)  # every pair is valid before anything is printed
    if args.code:
        c.need_file(args.code)
    report = c.Report()
    for pair in args.pairs:
        check_pair(report, pair, args.large)
    if args.palette:
        palette(report, args.palette)
    if args.code:
        code_scan(report, args.code)
    report.finish()


if __name__ == "__main__":
    main()
