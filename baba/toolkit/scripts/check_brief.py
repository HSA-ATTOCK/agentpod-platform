#!/usr/bin/env python3
"""check_brief.py: checks that everything the brief asked for is in what you made.

Usage:
  python3 check_brief.py --draft BRIEF.md [--out CHECKLIST.draft.md]
  python3 check_brief.py --checklist CHECKLIST.md OUTPUT [OUTPUT ...]

1. Before you start, save the brief as a file and run --draft. It writes CHECKLIST.draft.md next to
   the brief: one line per bullet and heading in the brief, and one per hard fact in it (phone,
   email, address, postcode, price, time, date, names in quotes), each with the words that would
   prove it. Remove what doesn't apply to this piece of work, fix the words, and save it as
   CHECKLIST.md.
2. Before you report, run --checklist on your output (files or a whole folder).

Each line is:  - what :: term | term
Any one term proves it. A second :: group means both groups must be found. Terms are matched
ignoring case, spaces and dashes, so "0161 496 0732" finds "0161-496-0732".

Each line is FOUND (with the file it's in) or MISSING (a PROBLEM: add it, or say in your report why
it's left out).

Example:
  python3 check_brief.py --draft /tmp/baba-work/briefs/website-bakery.md
  python3 check_brief.py --checklist /tmp/baba-work/briefs/CHECKLIST.md /mnt/session/outputs/site
"""
import os
import re
import sys
import unicodedata
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

SKIP_DIRS = {"node_modules", ".git", ".next", "_next", "cache", "__pycache__"}
READABLE = {".html", ".htm", ".md", ".markdown", ".txt", ".csv", ".tsv", ".json", ".docx", ".pdf", ".pptx", ".xlsx", ".xlsm"}
SOURCE = {".tsx", ".jsx", ".ts", ".js", ".mdx", ".astro", ".vue", ".svelte", ".xml", ".svg"}
STOP = set("""a an the and or of to in on at for with by from our your their its is are be this that these those as it we you they
all any each every some can will should must may please also just very more most into about over under up out not no do does
make made add use using have has want wants need needs show give get within currently yet""".split())
BULLET = re.compile(r"^\s*(?:[-*+•]|\d{1,2}[.)])\s+(?:\[[ xX]\]\s+)?(.*\S)")
HEADING = re.compile(r"^\s*(#{1,6})\s+(.*\S)")
TOKENS = re.compile(r"[^\W\d_][\w'’-]*|\d[\d.,:]*|[^\w\s]")
LABEL = re.compile(r"^\s*([A-Za-z][^:]{0,40}?):\s+(.+)$")
NEGATIVE = re.compile(r"^(?:no|none|not|don'?t|do not|never|avoid|without)\b", re.I)
TITLES = re.compile(r"^(?:(?:a|an|the|dr|mr|mrs|ms|miss|prof)\.?\s+)+", re.I)
PRICE = re.compile(r"[£$€]\s?\d(?:[\d,]*\d)?(?:\.\d{2})?(?:\s?(?:k|m)\b)?")
FACTS = [
    ("email", re.compile(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+")),
    ("phone", re.compile(r"(?<![\d+])(?:\+44\s?(?:\(0\)\s?)?|0)\d(?:[\s-]?\d){8,10}(?!\d)")),
    ("price", PRICE),
    ("time", re.compile(r"(?<![£$€\d])(?<!\d[.,:])(?:[01]?\d|2[0-3])[:.][0-5]\d(?!\d|[.,:]\d)\s*(?:am|pm)?\b|(?<![£$€\d.,:])\b(?:1[0-2]|0?[1-9])\s*(?:am|pm)\b", re.I)),
    ("date", re.compile(r"\b(?:(?:mon|tue|wed|thu|fri|sat|sun)[a-z]*,?\s+)?\d{1,2}(?:st|nd|rd|th)?\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*(?:\s+\d{4})?\b|\b\d{1,2}/\d{1,2}/\d{2,4}\b|\b\d{4}-\d{2}-\d{2}\b", re.I)),
    ("address", re.compile(r"\b\d{1,4}[A-Za-z]?\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St|Road|Rd|Lane|Ln|Avenue|Ave|Place|Square|Way|Close|Court|Drive|Terrace|Row|Hill|Parade|Walk|Gardens|Crescent|Grove|Park|Yard|Mews)\b")),
    ("postcode", re.compile(r"\b(?:[A-PR-UWYZ][0-9][0-9A-HJKPSTUW]?|[A-PR-UWYZ][A-HK-Y][0-9][0-9ABEHMNPRV-Y]?) [0-9][ABD-HJLNP-UW-Z]{2}\b")),
    ("name", re.compile(r"[“\"]([^”\"\n]{2,60})[”\"]")),
    ("file", re.compile(r"(?<![\w.-])([\w.-]+\.(?:zip|pdf|docx|xlsx|pptx|csv|ics))\b", re.I)),
]
MONTHS = "january february march april may june july august september october november december".split()


def norm(text):
    text = unicodedata.normalize("NFKC", text).lower().replace("&amp;", "&").replace("&", "and")
    text = text.replace("’", "'").replace("‘", "'").replace("“", '"').replace("”", '"')
    return re.sub(r"[\s\-‐‑‒–—−_]+", "", text)


def key_phrase(text):
    """The longest run of consecutive content words (up to 3), e.g. "order celebration cakes".
    Numbers and punctuation end a run."""
    best, run = [], []
    for tok in TOKENS.findall(text) + [""]:
        if tok[:1].isalpha() and tok.lower() not in STOP and len(tok) > 2:
            run.append(tok)
            continue
        if len(run[-3:]) > len(best):
            best = run[-3:]
        run = []
    return " ".join(best).lower()


def phrase_terms(phrase):
    """A 3-word phrase also tries its first 2 words: "AXA Health insurance" finds "AXA Health accepted"."""
    words = phrase.split()
    return f"{phrase} | {' '.join(words[:2])}" if len(words) == 3 else phrase


def tidy(text):
    return TITLES.sub("", re.sub(r"\s+", " ", text).strip(" .;,'\"‘’“”")).lower()


def list_parts(body):
    """The items of "a, b and c" or "a; b; c", or [] when body isn't a list of short items."""
    body = body.strip().rstrip(".").strip()
    if ";" in body:
        parts = [p.strip() for p in body.split(";")]
        if any(len(p.split()) > 12 for p in parts):
            return []
        out = []
        for p in parts:
            out += list_parts(p) or [p]
        return [p for p in out if p]
    if "," not in body:
        return []
    parts = [p.strip() for p in body.split(",")]
    last = re.split(r"\s+(?:and|or)\s+", parts[-1])
    if len(last) == 2 and all(len(x.split()) <= 4 for x in last):
        parts = parts[:-1] + last
    parts = [re.sub(r"^(?:and|or)\s+", "", p).strip() for p in parts if p.strip()]
    bare = [re.sub(r"\([^()]*\)|\[[^\]]*\]", "", p) for p in parts]
    if len(parts) < 2 or any(len(b.split()) > 6 or re.search(r"\d", b) for b in bare):
        return []
    return parts


def item(what, term):
    what = re.sub(r"\s+([,.;])", r"\1", re.sub(r"\s+", " ", what)).strip(" .;")
    prices = PRICE.findall(what)
    return f"- {what} :: {term}" + (f" :: {prices[0]}" if len(prices) == 1 else "")


def single(sentence, label=None, body=None):
    """One item for a whole sentence: its key phrase, or the label when the rest has no phrase of 2+ words."""
    phrase = key_phrase(body if body is not None else sentence)
    if label and len(phrase.split()) < 2:
        phrase = tidy(label)
    return item(sentence, phrase_terms(phrase)) if phrase else None


def sentence_items(sentence, from_bullet, asked, unwanted):
    sentence = sentence.strip()
    if not sentence:
        return
    if NEGATIVE.match(sentence):
        unwanted.append(sentence)
        return
    m = LABEL.match(sentence)
    if m and len(m.group(1).split()) <= 6:
        label, body = m.group(1).strip(), m.group(2)
        if NEGATIVE.match(body.strip()):
            unwanted.append(sentence)
            return
        parts = list_parts(body)
        for p in parts:
            short = len(re.sub(r"\([^()]*\)", "", p).split()) <= 3 and not re.search(r"\d", p)
            asked.append(item(f"{label}: {p}", tidy(PRICE.sub("", re.sub(r"\([^()]*\)", "", p))) if short else phrase_terms(key_phrase(p))))
        if not parts and from_bullet:
            asked.append(single(sentence, label, body))
    elif from_bullet:
        asked.append(single(sentence))


def line_items(text, from_bullet, asked, unwanted):
    """Items from one line of the brief. A bracketed list becomes items of its own."""
    def lift(m):
        inner = m.group(1)
        lm = LABEL.match(inner)
        parts = list_parts(lm.group(2) if lm else inner)
        if not parts:
            return m.group(0)
        if lm:
            sentence_items(inner, True, asked, unwanted)
        else:
            asked.extend(item(p, tidy(p)) for p in parts)
        return ""
    text = re.sub(r"\(([^()]*)\)", lift, text)
    for sentence in re.split(r"(?<=[.!?])\s+(?=[A-Z\d(\"“'])", text):
        sentence_items(sentence, from_bullet, asked, unwanted)


def variants(kind, value):
    v = value.strip()
    if kind == "phone":
        try:
            import phonenumbers
            n = phonenumbers.parse(v, "GB")
            fmt = phonenumbers.PhoneNumberFormat
            out = [v, phonenumbers.format_number(n, fmt.NATIONAL), phonenumbers.format_number(n, fmt.INTERNATIONAL)]
        except Exception:
            digits = re.sub(r"\D", "", v)
            out = [v, "0" + digits[2:]] if digits.startswith("44") else [v, "+44 " + digits[1:]]
        return list(dict.fromkeys(out))
    if kind == "time":
        m = re.match(r"(\d{1,2})(?:[:.](\d{2}))?\s*(am|pm)?", v, re.I)
        h, mi, ap = int(m.group(1)), m.group(2) or "00", (m.group(3) or "").lower()
        h24 = h + 12 if ap == "pm" and h < 12 else (0 if ap == "am" and h == 12 else h)
        out = [v, f"{h24}:{mi}", f"{h24:02d}:{mi}", f"{h24}.{mi}"]
        if ap:
            out.append(f"{h}{ap}" if mi == "00" else f"{h}.{mi}{ap}")
        return list(dict.fromkeys(out))
    if kind == "date":
        m = re.search(r"(\d{1,2})(?:st|nd|rd|th)?\s+([a-z]{3})", v, re.I)
        if m:
            month = next((x for x in MONTHS if x.startswith(m.group(2).lower())), m.group(2))
            return list(dict.fromkeys([v, f"{int(m.group(1))} {month}", f"{int(m.group(1))} {month[:3]}"]))
        return [v]
    if kind == "price":
        return [v, v.lstrip("£$€ ")] if "." in v else [v]
    return [v]


def draft(brief_path, out_path):
    text = Path(c.need_file(brief_path)).read_text(encoding="utf-8-sig", errors="replace")
    asked, unwanted, facts, seen = [], [], [], set()
    for line in text.splitlines():
        line = re.sub(r"\*\*|__|`", "", line)
        h = HEADING.match(line)
        if h:
            if len(h.group(1)) > 1:  # a level-1 heading is the brief's title
                asked.append(item(h.group(2), phrase_terms(key_phrase(h.group(2))) or tidy(h.group(2))))
            continue
        b = BULLET.match(line)
        line_items(b.group(1) if b else line, bool(b), asked, unwanted)
    asked = list(dict.fromkeys(a for a in asked if a))
    for kind, rx in FACTS:
        for m in rx.finditer(text):
            value = (m.group(1) if kind == "name" else m.group(0)).strip()
            key = (kind, norm(value))
            if key in seen or (kind == "name" and len(value.split()) > 8):
                continue
            seen.add(key)
            facts.append(f"- {kind} {value} :: " + " | ".join(variants(kind, value)))
    out = Path(out_path) if out_path else Path(brief_path).with_name("CHECKLIST.draft.md")
    lines = [
        f"# Checklist for {Path(brief_path).name}",
        "# Remove lines that don't apply to this piece of work, fix the words after ::, then save as CHECKLIST.md.",
        "# Format: - what :: term | term   (any one term proves it; a second :: group must also be found)",
        "",
        "## Asked for",
        *(asked or ["# (no bullets or headings in the brief: add a line for each thing it asks for)"]),
        "",
        "## Hard facts",
        *(facts or ["# (no phone numbers, emails, addresses, prices, times, dates, quoted names or file names found)"]),
        "",
        *(["## Not wanted (this tool only finds what's there: check these by eye)", *(f"# - {u}" for u in unwanted), ""] if unwanted else []),
    ]
    out.write_text("\n".join(lines), encoding="utf-8")
    report = c.Report()
    n = len(asked) + len(facts)
    report.ok(f"wrote {n} items to {out} ({len(asked)} asked for, {len(facts)} hard facts).")
    report.info("Edit it now: remove what doesn't apply, fix the words after ::, and save it as CHECKLIST.md. Run --checklist before you report.")
    report.finish()


def parse_checklist(path):
    items = []
    for n, line in enumerate(Path(c.need_file(path)).read_text(encoding="utf-8-sig", errors="replace").splitlines(), 1):
        m = re.match(r"^\s*[-*]\s+(.*\S)", line)
        if not m:
            continue
        parts = [p.strip() for p in m.group(1).split("::")]
        what, groups = parts[0], [[t.strip() for t in g.split("|") if t.strip()] for g in parts[1:]]
        groups = [g for g in groups if g] or [[what]]
        items.append((what, groups))
    if not items:
        c.usage_error(f"{path} has no checklist lines. Each line is: - what :: term | term")
    return items


def texts_in(target):
    p = Path(c.need_file(target))
    files = [f for f in ([p] if p.is_file() else sorted(p.rglob("*"))) if f.is_file()
             and not any(part in SKIP_DIRS for part in f.relative_to(p.parent if p.is_file() else p).parts[:-1])
             and f.suffix.lower() in READABLE | SOURCE]  # pictures and the like are matched by file name only
    out = []
    for f in files:
        name = f.name if p.is_file() else str(f.relative_to(p))
        try:
            if f.suffix.lower() in SOURCE:
                text = f.read_text(encoding="utf-8", errors="replace")
            else:
                text = "\n".join(t for _, t in c.extract_text(f))
        except Exception as e:
            out.append((name, "", f"{type(e).__name__}"))
            continue
        out.append((name, norm(text), None))
    every = [p] if p.is_file() else [f for f in p.rglob("*") if f.is_file() and not any(part in SKIP_DIRS for part in f.relative_to(p).parts)]
    out.append((f"the file names in {p.name}", norm(" ".join(f.name for f in every)), None))  # so "deliver site.zip" can be checked
    return out


def forms(term):
    """A term as matched: "days/times" also finds "days and times" and "days or times"."""
    out = [norm(term)] + ([norm(term.replace("/", " and ")), norm(term.replace("/", " or "))] if "/" in term else [])
    return [f for f in out if f]


def check(checklist, outputs):
    items = parse_checklist(checklist)
    texts = [t for o in outputs for t in texts_in(o)]
    report = c.Report()
    for name, _, err in texts:
        if err:
            report.check(f"couldn't read {name} ({err}); check it by eye.")
    found = 0
    for what, groups in items:
        where = []
        for g in groups:
            hit = next((name for name, text, _ in texts for t in g for f in forms(t) if f in text), None)
            where.append(hit)
        if all(where):
            found += 1
            report.ok(f"FOUND {what} in {where[0]}")
        else:
            missing = [g for g, w in zip(groups, where) if not w]
            looked = " and ".join("“" + "” or “".join(g) + "”" for g in missing)
            report.problem(f"MISSING {what} (looked for {looked}). Add it, or say in your report why it's left out.")
    n_files = sum(1 for name, _, _ in texts if not name.startswith("the file names in "))
    report.info(f"{found} of {len(items)} checklist items found in {n_files} file{'' if n_files == 1 else 's'}.")
    report.finish()


def main():
    ap = c.Parser(prog="check_brief.py", description=__doc__, formatter_class=__import__("argparse").RawDescriptionHelpFormatter)
    ap.add_argument("outputs", nargs="*")
    ap.add_argument("--draft", metavar="BRIEF", help="write CHECKLIST.draft.md from this brief")
    ap.add_argument("--out", help="where --draft writes (default: CHECKLIST.draft.md next to the brief)")
    ap.add_argument("--checklist", metavar="CHECKLIST", help="check the outputs against this checklist")
    args = ap.parse_args()
    if args.draft:
        draft(args.draft, args.out)
    if not args.checklist:
        c.usage_error("give --draft BRIEF.md to write a checklist, or --checklist CHECKLIST.md OUTPUT... to check your work.")
    if not args.outputs:
        c.usage_error("give the output files or folder to check after --checklist CHECKLIST.md.")
    check(args.checklist, args.outputs)


if __name__ == "__main__":
    main()
