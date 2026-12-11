#!/usr/bin/env python3
"""check_text.py: checks the length of text for a platform (in the worst case) and what was left in it.

Usage:
  python3 check_text.py --text "..." --kind KIND [--data LEADS.csv] [--uk] [--for import|website]
  python3 check_text.py FILE --kind KIND                 (a .txt or .md file is one text)
  python3 check_text.py FILE.csv --column NAME --kind KIND   (every row of that column)

Kinds: meta-title, meta-description, google-headline, google-description, linkedin-note,
       linkedin-message, linkedin-post, linkedin-inmail-subject, linkedin-inmail-body, x-post, instagram-caption,
       facebook-post, tiktok-caption, gbp-post, email-subject, sms

Checks:
  - the length against the platform's limit. Placeholders ({first_name}, {{company}}, [Name]) are
    filled with the longest value of the same column in --data, or else 15 characters, so the
    length shown is the worst case. X counts emoji as 2 and links as 23; SMS shows how many texts.
  - Instagram hashtags (at most 5 since December 2025)
  - Markdown, filler and [TO CONFIRM] marks left in: a PROBLEM with --for import or --for website,
    otherwise a CHECK. {first_name}-style merge fields are fine in an import file, not on a website.
  - with --uk, US spellings (color, organize, center…) with the UK form, as a CHECK

Example:
  python3 check_text.py --text "Hi {first_name}, …" --kind linkedin-note --data /mnt/session/outputs/leads.csv
"""
import argparse
import math
import os
import re
import sys
import unicodedata

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

DEFAULT_FILL = 15
MERGE = re.compile(r"\{\{\s*([\w .-]+?)\s*\}\}|\{([\w .-]{1,40})\}")
SQUARE = re.compile(r"\[([A-Z][A-Za-z0-9 _/'-]{0,40})\](?!\()")
HASHTAG = re.compile(r"(?<![\w&#])#(\w+)")
URL = re.compile(r"https?://\S+")
GSM = set("@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà")
GSM_EXT = set("^{}\\[~]|€\f")
US_UK = {
    "color": "colour", "colors": "colours", "colored": "coloured", "colorful": "colourful", "favorite": "favourite",
    "favorites": "favourites", "flavor": "flavour", "flavors": "flavours", "honor": "honour", "humor": "humour",
    "labor": "labour", "neighbor": "neighbour", "neighbors": "neighbours", "neighborhood": "neighbourhood",
    "behavior": "behaviour", "harbor": "harbour", "savory": "savoury", "center": "centre", "centers": "centres",
    "centered": "centred", "theater": "theatre", "liter": "litre", "liters": "litres", "fiber": "fibre",
    "catalog": "catalogue", "dialog": "dialogue", "traveling": "travelling", "traveled": "travelled",
    "traveler": "traveller", "canceled": "cancelled", "canceling": "cancelling", "labeled": "labelled",
    "modeling": "modelling", "jewelry": "jewellery", "gray": "grey", "mom": "mum", "defense": "defence",
    "offense": "offence", "fulfill": "fulfil", "enroll": "enrol", "aluminum": "aluminium", "pajamas": "pyjamas",
    "cozy": "cosy", "math": "maths", "airplane": "aeroplane", "analyze": "analyse", "analyzed": "analysed",
    "analyzing": "analysing", "paralyze": "paralyse", "zip code": "postcode", "practicing": "practising",
}
IZE = re.compile(r"\b([A-Za-z]{3,})iz(e|es|ed|ing|ation|ations|er|ers)\b")
IZE_OK = {"capsize", "capsized", "resize", "resized", "resizing", "downsize", "downsized", "downsizing", "oversize", "oversized", "supersize", "supersized"}


def norm(name):
    return re.sub(r"[^a-z0-9]", "", name.lower())


def is_wide(ch):
    return unicodedata.east_asian_width(ch) in ("W", "F")


def x_length(text):
    """X's weighted count: most Latin text 1, emoji and CJK 2, every link 23."""
    n = 0
    for part in re.split(r"(https?://\S+)", text):
        if URL.fullmatch(part or ""):
            n += 23
            continue
        for ch in part:
            o = ord(ch)
            n += 1 if (o <= 4351 or 8192 <= o <= 8205 or 8208 <= o <= 8223 or 8242 <= o <= 8247) else 2
    return n


def length(text, kind):
    if kind == "x-post":
        return x_length(text)
    if kind.startswith("google-"):
        return sum(2 if is_wide(ch) else 1 for ch in text)
    return len(text)


def longest_values(data):
    if not data:
        return {}
    headers, rows = c.read_csv_rows(c.need_file(data))
    out = {}
    for h in headers:
        vals = [r.get(h) or "" for r in rows]
        out[norm(h)] = max((len(v) for v in vals), default=0)
    return out


def fill(text, longest):
    """The text with every placeholder replaced by its worst-case length; notes on what was used."""
    used = {}

    def sub(m):
        name = next(g for g in m.groups() if g is not None)
        if name.strip().upper().startswith("TO CONFIRM"):
            return m.group(0)
        n = longest.get(norm(name))
        used[m.group(0)] = (n if n else DEFAULT_FILL, bool(n))
        return "x" * used[m.group(0)][0]

    filled = SQUARE.sub(sub, MERGE.sub(sub, text))
    return filled, used


def range_text(lo, hi):
    return f"{lo:,}–{hi:,}" if lo else f"limit {hi:,}"


def sms_report(report, prefix, text):
    if all(ch in GSM or ch in GSM_EXT for ch in text):
        units = len(text) + sum(ch in GSM_EXT for ch in text)
        single, split, odd = 160, 153, ""
    else:
        units = len(text.encode("utf-16-le")) // 2
        single, split = 70, 67
        bad = sorted({ch for ch in text if ch not in GSM and ch not in GSM_EXT})
        odd = f" It contains {' '.join(bad[:6])}, which isn't in the basic text alphabet, so each text holds only 70 characters (67 when split); swap it (’ for ') to get 160."
    texts = 1 if units <= single else math.ceil(units / split)
    if texts == 1:
        report.ok(f"{prefix}{units} characters: sends as 1 text.{odd}")
    else:
        report.check(f"{prefix}{units} characters: sends as {texts} texts, and each one is charged.{odd}")


def check_one(report, prefix, text, kind, longest, data_name):
    lo, hi, source = c.TEXT_LIMITS[kind]
    filled, used = fill(text, longest)
    if kind == "sms":
        sms_report(report, prefix, filled)
        return
    n = length(filled, kind)
    rng = range_text(lo, hi)
    if used:
        parts = [f"{ph} as {k} characters" + (f" (the longest in {data_name})" if from_data else "") for ph, (k, from_data) in used.items()]
        what = f"{n:,} characters in the worst case ({rng}), with " + ", ".join(parts)
    else:
        what = f"{n:,} characters ({rng})"
    hard = kind not in c.SOFT_LIMITS
    if hi and n > hi:
        fix = " Shorten it so every version fits." if used else " Shorten it."
        (report.problem if hard else report.check)(f"{prefix}{what}: over the limit. {source}.{fix}")
    elif lo and n < lo:
        report.check(f"{prefix}{what}: a little short. Add a detail or a reason to click.")
    else:
        report.ok(f"{prefix}{what}.")
    if kind == "instagram-caption":
        tags = HASHTAG.findall(text)
        if len(tags) > 5:
            report.problem(f"{prefix}{len(tags)} hashtags: Instagram allows at most 5 per post or Reel since December 2025. Keep the 3–5 most relevant.")


def uk_spellings(pairs):
    found = []
    for _, t in pairs:
        low = t.lower()
        for us, uk in US_UK.items():
            for m in re.finditer(rf"\b{re.escape(us)}\b", low):
                word = t[m.start():m.end()]
                found.append((word, uk.capitalize() if word[0].isupper() else uk))
        for m in IZE.finditer(t):
            word = m.group(0)
            if word.lower() in IZE_OK or word.lower() in US_UK:
                continue
            found.append((word, word[: m.start(2) - m.start() - 2] + "is" + m.group(2)))
    seen, out = set(), []
    for us, uk in found:
        if us.lower() not in seen:
            seen.add(us.lower())
            out.append(f"{us} → {uk}")
    return out


class RowReport(c.Report):
    """For a column of many rows: only the rows that need attention are printed."""

    def ok(self, msg):
        pass


def main():
    ap = argparse.ArgumentParser(prog="check_text.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?")
    ap.add_argument("--text")
    ap.add_argument("--kind")
    ap.add_argument("--column", help="the CSV column to check, row by row")
    ap.add_argument("--data", help="a CSV of the people or rows the placeholders are filled from")
    ap.add_argument("--uk", action="store_true", help="flag US spellings")
    ap.add_argument("--for", dest="for_", choices=["import", "website"], help="where the text is going")
    args = ap.parse_args()

    kind = (args.kind or "").strip().lower()
    read_as = ""
    if kind not in c.TEXT_LIMITS:
        # a short name that fits one kind only (instagram -> instagram-caption) is read as that kind
        close = [k for k in c.TEXT_LIMITS if kind and k.startswith(kind + "-")]
        if len(close) != 1:
            c.usage_error(f"--kind must be one of: {', '.join(c.TEXT_LIMITS)} (got {args.kind!r}).")
        read_as, kind = kind, close[0]
    items = []  # (prefix, where, text)
    if args.text is not None:
        items.append(("", "the text", args.text.strip()))
    elif args.file:
        path = c.need_file(args.file)
        if path.lower().endswith((".csv", ".tsv")):
            headers, rows = c.read_csv_rows(path)
            if not args.column:
                c.usage_error(f"this is a CSV file: say which column with --column (columns: {', '.join(headers)}).")
            col = next((h for h in headers if norm(h) == norm(args.column)), None)
            if col is None:
                c.usage_error(f"no column named {args.column!r} (columns: {', '.join(headers)}).")
            for i, r in enumerate(rows, start=2):
                t = (r.get(col) or "").strip()
                if t:
                    items.append((f"row {i}: ", f"row {i}", t))
        elif path.lower().endswith((".txt", ".md")):
            items.append(("", os.path.basename(path), open(path, encoding="utf-8", errors="replace").read().strip()))
        else:
            try:
                pairs = c.extract_text(path)
            except ValueError as e:
                c.usage_error(str(e))
            items.append(("", os.path.basename(path), "\n".join(t for _, t in pairs).strip()))
    if not any(t for _, _, t in items):
        c.usage_error("nothing to check: give --text \"...\" or a file.")

    longest = longest_values(args.data)
    data_name = os.path.basename(args.data) if args.data else ""
    report = c.Report()
    if read_as:
        report.ok(f"--kind {read_as} read as {kind}.")
    if len(items) == 1:
        check_one(report, *items[0][::2], kind, longest, data_name)
    else:
        # many rows: a line for each row that needs attention, then a count of the rest
        quiet = RowReport()
        fits = 0
        for prefix, _, text in items:
            before = quiet.problems + quiet.checks
            check_one(quiet, prefix, text, kind, longest, data_name)
            fits += quiet.problems + quiet.checks == before
        report.problems, report.checks = quiet.problems, quiet.checks
        report.ok(f"{fits} of {len(items)} rows fit ({range_text(*c.TEXT_LIMITS[kind][:2])}).")

    pairs = [(where, t if args.for_ == "website" else MERGE.sub(" ", t)) for _, where, t in items]
    c.text_checks(report, pairs, placeholders_are_problems=args.for_ in ("import", "website"))
    if args.uk:
        found = uk_spellings([(w, t) for _, w, t in items])
        if found:
            report.check(f"US spellings for a UK audience: {', '.join(found[:12])}.")
    report.finish()


if __name__ == "__main__":
    main()
