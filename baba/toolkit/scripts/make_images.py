#!/usr/bin/env python3
"""make_images.py: makes pictures ready to publish, and checks them first.

Usage:
  python3 make_images.py check PICTURE... [--size NAME]
  python3 make_images.py resize PICTURE|FOLDER... --out FOLDER [--max 1600] [--webp|--jpeg]
  python3 make_images.py strip PICTURE...
  python3 make_images.py icons (--text "H" | --logo FILE) --bg COLOUR --fg COLOUR --set expo|pwa|favicon --out FOLDER [--font FILE.ttf]
  python3 make_images.py card --title "..." [--subtitle "..."] --bg COLOUR --fg COLOUR --size NAME --out FILE [--logo FILE] [--font FILE.ttf]

check   format, size in pixels and file size; GPS location stored in the photo (a PROBLEM: it shows
        where the photo was taken); a sideways-stored photo; with --size, the platform's file limit.
resize  turns photos upright, shrinks them to --max pixels on the longest side (never enlarges),
        and saves new copies with all metadata removed (GPS location, camera, date). JPEG stays
        JPEG, PNG stays PNG, HEIC becomes JPEG; --webp saves WebP, --jpeg saves JPEG (Instagram). The originals are not changed.
strip   removes metadata in place (and turns the photo upright), without shrinking it.
icons   app and site icons from a letter or a logo:
          expo     icon.png 1024 (no see-through layer), android-icon-foreground/background/monochrome.png 1024,
                   splash-icon.png 1024, favicon.png 48: the names Expo's templates use (SDK 54 and later)
          pwa      icon-192.png, icon-512.png, maskable-512.png, apple-touch-icon.png 180
          favicon  favicon.ico (16, 32 and 48 inside)
card    a social picture with the title (and subtitle) wrapped to fit, in your colours.

Sizes: instagram-square 1080×1080, instagram-portrait 1080×1350, story 1080×1920,
linkedin 1200×627, facebook 1200×630, x 1600×900, og 1200×630.
File limits checked: Instagram 8 MB (JPEG only), X 5 MB, LinkedIn 5 MB, link previews (og) 8 MB.

Example:
  python3 make_images.py resize uploads/ --out /mnt/session/outputs/site/images
  python3 make_images.py icons --text H --bg "#7A2E1F" --fg "#FFF8EE" --set expo --out assets
"""
import os
import sys
import tempfile
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402
import check_contrast as cc  # noqa: E402

PIL = c.ensure("PIL", "Pillow")
from PIL import Image, ImageDraw, ImageFont, ImageOps  # noqa: E402

SIZES = {
    "instagram-square": (1080, 1080), "instagram-portrait": (1080, 1350), "story": (1080, 1920),
    "linkedin": (1200, 627), "facebook": (1200, 630), "x": (1600, 900), "og": (1200, 630),
}
# Published upload limits, in bytes (Instagram and link previews: 8 MB; X and LinkedIn: 5 MB). Facebook
# publishes no limit for photos posted to a Page, so none is checked.
LIMITS = {"instagram-square": 8_000_000, "instagram-portrait": 8_000_000, "story": 8_000_000,
          "x": 5_000_000, "linkedin": 5_000_000, "og": 8_000_000, "facebook": None}
JPEG_ONLY = {"instagram-square", "instagram-portrait", "story"}
PICTURES = {".jpg", ".jpeg", ".png", ".webp", ".heic", ".heif", ".gif", ".tif", ".tiff", ".bmp"}
GPS, ORIENTATION = 0x8825, 0x0112
ICON_SETS = {  # name, size, kind (how much room the letter or logo gets)
    "expo": [("icon.png", 1024, "full"), ("android-icon-foreground.png", 1024, "adaptive"), ("android-icon-background.png", 1024, "fill"),
             ("android-icon-monochrome.png", 1024, "mono"), ("splash-icon.png", 1024, "splash"), ("favicon.png", 48, "full")],
    "pwa": [("icon-192.png", 192, "full"), ("icon-512.png", 512, "full"), ("maskable-512.png", 512, "maskable"), ("apple-touch-icon.png", 180, "full")],
    "favicon": [("favicon.ico", 48, "ico")],
}
GLYPH_BOX = {"full": 0.62, "ico": 0.8, "maskable": 0.5, "adaptive": 0.42, "mono": 0.42, "splash": 0.5, "fill": 0}
BOLD_FONTS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", "/usr/share/fonts/dejavu/DejaVuSans-Bold.ttf",
              "/Library/Fonts/Arial Bold.ttf", "C:/Windows/Fonts/arialbd.ttf"]
REGULAR_FONTS = ["/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", "/usr/share/fonts/dejavu/DejaVuSans.ttf",
                 "/Library/Fonts/Arial.ttf", "C:/Windows/Fonts/arial.ttf"]


def human(n):
    return f"{n / 1e6:.1f} MB" if n >= 1_000_000 else f"{max(1, round(n / 1000))} KB"


def dims(im):
    return f"{im.size[0]}×{im.size[1]}"


def open_image(f):
    c.need_file(f)
    if Path(f).suffix.lower() in (".heic", ".heif"):
        c.ensure("pillow_heif", "pillow-heif").register_heif_opener()
    try:
        im = Image.open(f)
        im.load()
    except Exception as e:
        c.usage_error(f"{f} isn't a picture this tool can read ({type(e).__name__}).")
    return im


def pictures_in(items):
    out = []
    for item in items:
        p = Path(c.need_file(item))
        out += sorted(f for f in p.iterdir() if f.suffix.lower() in PICTURES) if p.is_dir() else [p]
    if not out:
        c.usage_error(f"no pictures in {', '.join(items)}.")
    return out


def exif_of(im):
    try:
        return im.getexif()
    except Exception:
        return {}


def has_gps(im):
    ex = exif_of(im)
    try:
        return bool(ex and dict(ex.get_ifd(GPS)))
    except Exception:
        return GPS in ex


def sideways(im):
    return exif_of(im).get(ORIENTATION, 1) not in (1, None, 0)


def clean_copy(im):
    """Upright pixels with no metadata kept except the colour profile."""
    turned = sideways(im)
    out = ImageOps.exif_transpose(im) if turned else im.copy()
    out.info = {k: v for k, v in im.info.items() if k == "icc_profile"}
    return out, turned


def as_rgb(im):
    if im.mode == "RGB":
        return im
    if im.mode in ("RGBA", "LA", "PA") or (im.mode == "P" and "transparency" in im.info):
        rgba = im.convert("RGBA")
        flat = Image.new("RGB", im.size, (255, 255, 255))
        flat.paste(rgba, mask=rgba.split()[-1])
        return flat
    return im.convert("RGB")


def save(im, dest, fmt, icc=None, keep_jpeg=False):
    extra = {"icc_profile": icc} if icc else {}
    if fmt == "JPEG":
        if keep_jpeg:
            im.save(dest, "JPEG", quality="keep", subsampling="keep", qtables="keep", **extra)
        else:
            as_rgb(im).save(dest, "JPEG", quality=80, optimize=True, progressive=True, **extra)
    elif fmt == "WEBP":
        im.save(dest, "WEBP", quality=80, method=6, **extra)
    else:
        im.save(dest, "PNG", optimize=True, **extra)


def cmd_check(args):
    report = c.Report()
    limit = LIMITS.get(args.size) if args.size else None
    for f in pictures_in(args.pictures):
        im = open_image(f)
        size = f.stat().st_size
        report.info(f"{f.name}: {im.format} {dims(im)}, {human(size)}")
        if has_gps(im):
            report.problem(f"GPS location is stored in {f.name}, so anyone can see where it was taken. "
                           f"Run: make_images.py resize {f.name} --out FOLDER (or strip) before it goes anywhere public.")
        if sideways(im):
            report.check(f"{f.name} is stored sideways with a rotate tag; some sites ignore the tag and show it on its side. resize or strip turns it upright.")
        if args.size:
            if limit and size > limit:
                report.problem(f"{f.name} is {human(size)}; {args.size} takes up to {human(limit)}. Run resize to make it smaller.")
            if args.size in JPEG_ONLY and im.format != "JPEG":
                report.check(f"{f.name} is {im.format}; Instagram's publishing API takes JPEG only. resize --jpeg saves a JPEG copy.")
        elif size > 1_000_000 and im.format in ("JPEG", "PNG", "WEBP"):
            report.check(f"{f.name} is {human(size)}, heavy for a web page. resize brings a photo to a few hundred KB.")
    report.finish()


def cmd_resize(args):
    files = pictures_in(args.pictures)
    out_dir = Path(args.out)
    out_dir.mkdir(parents=True, exist_ok=True)
    plans, seen = [], set()
    for f in files:
        im = open_image(f)
        fmt = "WEBP" if args.webp else ("PNG" if im.format == "PNG" and not args.jpeg else "JPEG")
        dest = out_dir / (f.stem + {"WEBP": ".webp", "PNG": ".png", "JPEG": ".jpg"}[fmt])
        if dest.resolve() == f.resolve():
            c.usage_error(f"{dest} would overwrite the original. Give a different --out folder.")
        if dest in seen:
            c.usage_error(f"two pictures would both be saved as {dest}. Resize them into separate folders.")
        seen.add(dest)
        plans.append((f, im, fmt, dest))
    report = c.Report()
    for f, im, fmt, dest in plans:
        before, gps = f.stat().st_size, has_gps(im)
        out, turned = clean_copy(im)
        out.thumbnail((args.max, args.max), Image.Resampling.LANCZOS)
        save(out, dest, fmt, im.info.get("icc_profile"))
        after = dest.stat().st_size
        notes = (["turned upright"] if turned else []) + [f"metadata removed{' (including GPS location)' if gps else ''}"]
        report.ok(f"{f.name} {dims(im)}, {human(before)} → {dest} {dims(out)}, {human(after)}; {', '.join(notes)}")
    report.finish()


def cmd_strip(args):
    report = c.Report()
    for f in pictures_in(args.pictures):
        im = open_image(f)
        if im.format not in ("JPEG", "PNG", "WEBP"):
            report.check(f"{f.name} is {im.format}; strip only rewrites JPEG, PNG and WebP. Use resize, which saves a clean JPEG copy.")
            continue
        gps = has_gps(im)
        out, turned = clean_copy(im)
        icc = im.info.get("icc_profile")
        im.info = {}  # Pillow copies a JPEG comment from here when saving
        fd, tmp = tempfile.mkstemp(suffix=f.suffix, dir=f.parent)
        os.close(fd)
        try:
            save(out if turned else im, tmp, im.format, icc, keep_jpeg=im.format == "JPEG" and not turned)
            os.replace(tmp, f)
        finally:
            if os.path.exists(tmp):
                os.remove(tmp)
        notes = (["turned upright"] if turned else []) + [f"metadata removed{' (including GPS location)' if gps else ''}"]
        report.ok(f"{f.name}: {', '.join(notes)}")
    report.finish()


def load_font(size, user_font=None, bold=True):
    if user_font:
        try:
            return ImageFont.truetype(c.need_file(user_font), size)
        except OSError:
            c.usage_error(f"{user_font} isn't a font file this tool can read (use a .ttf or .otf).")
    for p in BOLD_FONTS if bold else REGULAR_FONTS:
        if os.path.exists(p):
            return ImageFont.truetype(p, size)
    font = ImageFont.load_default(size=size)
    if not isinstance(font, ImageFont.FreeTypeFont):
        c.usage_error("no scalable font found on this computer. Pass --font FILE.ttf.")
    return font


def colour(s):
    try:
        r, g, b, a = c.parse_colour(s)
    except ValueError:
        c.usage_error(f"{s!r} isn't a colour. Use #rgb, #rrggbb, rgb(...) or rgba(...).")
    return (round(r), round(g), round(b), round(a * 255))


def fit_glyph(draw, text, box, user_font):
    lo, hi, best = 4, int(box * 1.6), None
    while lo <= hi:
        mid = (lo + hi) // 2
        font = load_font(mid, user_font)
        l, t, r, b = draw.textbbox((0, 0), text, font=font)
        if r - l <= box and b - t <= box:
            best, lo = font, mid + 1
        else:
            hi = mid - 1
    return best or load_font(4, user_font)


def paste_logo(canvas, logo, box, report, name):
    scale = min(box / logo.size[0], box / logo.size[1])
    if scale > 1.05:
        report.check(f"the logo is only {dims(logo)}, so {name} enlarges it and it may look soft. Use a bigger logo file.")
    w, h = max(1, round(logo.size[0] * scale)), max(1, round(logo.size[1] * scale))
    small = logo.resize((w, h), Image.Resampling.LANCZOS)
    canvas.alpha_composite(small, ((canvas.size[0] - w) // 2, (canvas.size[1] - h) // 2))


def draw_icon(size, kind, args, bg, fg, logo, report, name):
    transparent = kind in ("adaptive", "splash", "mono")
    canvas = Image.new("RGBA", (size, size), (0, 0, 0, 0) if transparent else bg)
    if kind == "fill":
        return canvas  # Android's adaptive background layer: the brand colour only
    box = round(size * GLYPH_BOX[kind])
    if logo is not None:
        if kind == "mono":  # Android tints this one itself: only the logo's shape counts
            if logo.getchannel("A").getextrema()[0] == 255:
                report.check(f"the logo has no see-through background, so {name} is a plain square. Use a logo with a see-through background.")
            logo = Image.merge("RGBA", (*Image.new("L", logo.size, 255).split() * 3, logo.getchannel("A")))
        paste_logo(canvas, logo, box, report, name)
        return canvas
    draw = ImageDraw.Draw(canvas)
    font = fit_glyph(draw, args.text, box, args.font)
    l, t, r, b = draw.textbbox((0, 0), args.text, font=font)
    draw.text((size / 2 - (l + r) / 2, size / 2 - (t + b) / 2), args.text, font=font, fill=(255, 255, 255, 255) if kind == "mono" else fg)
    return canvas


def contrast_problem(report, fg_s, bg_s, what, target, problem=True):
    ratio = c.contrast_ratio(fg_s, bg_s)
    if ratio >= target:
        return
    part, better = cc.suggest(c.parse_colour(fg_s), c.parse_colour(bg_s), target)
    flag = "--fg" if part == "text" else "--bg"  # no shade of the text's colour passes: change the background
    msg = (f"contrast {cc.ratio_text(ratio)} between {fg_s} and {bg_s} is under {target:g}:1, so {what} will be hard to see. "
           f"Try {flag} \"{better}\" (or check_contrast.py --palette to pick another pair).")
    (report.problem if problem else report.check)(msg)


def read_logo(path):
    if not path:
        return None
    return open_image(path).convert("RGBA")


def cmd_icons(args):
    if not args.text and not args.logo:
        c.usage_error("give --text (a letter or two) or --logo FILE.")
    bg, fg = colour(args.bg), colour(args.fg)
    logo = read_logo(args.logo)
    out = Path(args.out)
    out.mkdir(parents=True, exist_ok=True)
    report = c.Report()
    if logo is None:
        contrast_problem(report, args.fg, args.bg, "the letter", 3.0)
    for name, size, kind in ICON_SETS[args.set]:
        im = draw_icon(size, kind, args, bg, fg, logo, report, name)
        dest = out / name
        if kind == "ico":
            im.save(dest, "ICO", sizes=[(16, 16), (32, 32), (48, 48)])
        else:
            (im.convert("RGB") if kind == "full" else im).save(dest, "PNG", optimize=True)  # stores refuse app icons with a see-through layer
        report.ok(f"wrote {dest} ({'16, 32 and 48' if kind == 'ico' else f'{size}×{size}'})")
    if args.set == "expo":
        bg_hex = cc.to_hex(bg)
        report.info(f'In app.json set "android": {{"adaptiveIcon": {{"foregroundImage": "./assets/android-icon-foreground.png", '
                    f'"backgroundImage": "./assets/android-icon-background.png", "monochromeImage": "./assets/android-icon-monochrome.png", '
                    f'"backgroundColor": "{bg_hex}"}}}} and the splash backgroundColor to "{bg_hex}": the foreground and splash pictures have a '
                    "see-through background. Keep the folder app.json already uses (assets/ or assets/images/).")
    if args.set == "pwa":
        report.info('In the web manifest, give maskable-512.png "purpose": "maskable"; link apple-touch-icon.png from the page head.')
    report.finish()


def wrap(draw, text, font, width):
    lines, line = [], ""
    for word in text.split():
        trial = f"{line} {word}".strip()
        if draw.textlength(trial, font=font) <= width or not line:
            line = trial
        else:
            lines.append(line)
            line = word
    return lines + ([line] if line else [])


def fit_block(draw, text, width, height, top, bottom, user_font, bold=True):
    """The biggest font size (top down to bottom) at which text wraps inside width×height."""
    for size in range(top, bottom - 1, -2):
        font = load_font(size, user_font, bold)
        lines = wrap(draw, text, font, width)
        line_h = round(size * 1.2)
        if len(lines) * line_h <= height and all(draw.textlength(l, font=font) <= width for l in lines):
            return font, lines, line_h, True
    font = load_font(bottom, user_font, bold)
    return font, wrap(draw, text, font, width), round(bottom * 1.2), False


def cmd_card(args):
    W, H = SIZES[args.size]
    bg, fg = colour(args.bg), colour(args.fg)
    logo = read_logo(args.logo)
    report = c.Report()
    contrast_problem(report, args.fg, args.bg, "the title", 3.0)
    if args.subtitle:
        contrast_problem(report, args.fg, args.bg, "the subtitle", 4.5, problem=False)
    canvas = Image.new("RGBA", (W, H), bg)
    draw = ImageDraw.Draw(canvas)
    margin = round(min(W, H) * 0.08)
    width = W - 2 * margin
    logo_h = 0
    if logo is not None:
        box = round(H * 0.12)
        scale = min(box / logo.size[1], width / 2 / logo.size[0])
        small = logo.resize((max(1, round(logo.size[0] * scale)), max(1, round(logo.size[1] * scale))), Image.Resampling.LANCZOS)
        canvas.alpha_composite(small, (margin, margin))
        logo_h = small.size[1] + margin // 2
    room = H - 2 * margin - logo_h
    short = min(W, H)
    title_font, title_lines, title_lh, fits = fit_block(draw, args.title, width, round(room * 0.7), round(short * 0.12), round(short * 0.035), args.font)
    if not fits:
        report.problem(f"the title is too long to fit at a readable size on {args.size}. Shorten it.")
    sub_lines, sub_lh, sub_font = [], 0, None
    if args.subtitle:
        sub_size = max(round(short * 0.03), round(title_font.size * 0.45))
        sub_font, sub_lines, sub_lh, sub_fits = fit_block(draw, args.subtitle, width, round(room * 0.25), sub_size, round(short * 0.025), args.font, bold=False)
        if not sub_fits:
            report.problem(f"the subtitle is too long to fit on {args.size}. Shorten it.")
    gap = round(title_lh * 0.5) if sub_lines else 0
    block = len(title_lines) * title_lh + gap + len(sub_lines) * sub_lh
    y = margin + logo_h + max(0, (room - block) // 2)
    for line in title_lines:
        draw.text((margin, y), line, font=title_font, fill=fg)
        y += title_lh
    y += gap
    for line in sub_lines:
        draw.text((margin, y), line, font=sub_font, fill=fg)
        y += sub_lh
    dest = Path(args.out)
    dest.parent.mkdir(parents=True, exist_ok=True)
    fmt = {".jpg": "JPEG", ".jpeg": "JPEG", ".webp": "WEBP"}.get(dest.suffix.lower(), "PNG")
    save(canvas if fmt != "JPEG" else canvas.convert("RGB"), dest, fmt)
    if args.size in JPEG_ONLY and fmt != "JPEG":
        report.check(f"Instagram's publishing API takes JPEG only: save it as {dest.stem}.jpg if it will be posted that way.")
    report.ok(f"wrote {dest} {W}×{H} ({args.size}), {human(dest.stat().st_size)}, title in {len(title_lines)} line{'' if len(title_lines) == 1 else 's'}")
    report.info("Look at it before you use it: open the picture and check the words read well.")
    report.finish()


def main():
    ap = c.Parser(prog="make_images.py", description=__doc__, formatter_class=__import__("argparse").RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True, metavar="check|resize|strip|icons|card")
    p = sub.add_parser("check")
    p.add_argument("pictures", nargs="+")
    p.add_argument("--size", choices=sorted(SIZES))
    p = sub.add_parser("resize")
    p.add_argument("pictures", nargs="+")
    p.add_argument("--out", required=True)
    p.add_argument("--max", type=int, default=1600)
    kind = p.add_mutually_exclusive_group()
    kind.add_argument("--webp", action="store_true")
    kind.add_argument("--jpeg", action="store_true", help="save JPEG copies, PNGs too (Instagram takes JPEG only)")
    p = sub.add_parser("strip")
    p.add_argument("pictures", nargs="+")
    p = sub.add_parser("icons")
    p.add_argument("--text")
    p.add_argument("--logo")
    p.add_argument("--bg", required=True)
    p.add_argument("--fg", required=True)
    p.add_argument("--set", required=True, choices=sorted(ICON_SETS))
    p.add_argument("--out", required=True)
    p.add_argument("--font")
    p = sub.add_parser("card")
    p.add_argument("--title", required=True)
    p.add_argument("--subtitle")
    p.add_argument("--bg", required=True)
    p.add_argument("--fg", required=True)
    p.add_argument("--size", required=True, choices=sorted(SIZES))
    p.add_argument("--out", required=True)
    p.add_argument("--logo")
    p.add_argument("--font")
    args = ap.parse_args()
    if getattr(args, "max", 1600) < 16:
        c.usage_error("--max is the longest side in pixels; use 16 or more.")
    {"check": cmd_check, "resize": cmd_resize, "strip": cmd_strip, "icons": cmd_icons, "card": cmd_card}[args.cmd](args)


if __name__ == "__main__":
    main()
