"""Shared helpers for the Baba toolkit scripts: report lines, packages, text extraction, colours, numbers.

Each tool imports this after putting its own folder first on sys.path, so it works under python3 -I too.
"""
import argparse
import csv
import html.parser
import importlib
import io
import json
import os
import re
import subprocess
import sys
from collections import namedtuple
from pathlib import Path


# ---------------------------------------------------------------------------------------------
# Report lines. A tool exits 0 whenever its check ran (the findings are in the output); only a
# tool that couldn't run exits 2. The app shows any failing command as a failed step, so a
# finding must never look like a crash.
# ---------------------------------------------------------------------------------------------
class Report:
    def __init__(self):
        self.problems = 0
        self.checks = 0

    def problem(self, msg):
        self.problems += 1
        print(f"PROBLEM: {msg}", flush=True)

    def check(self, msg):
        self.checks += 1
        print(f"CHECK: {msg}", flush=True)

    def more(self, n, msg, problem=False):
        """One line standing for n findings that aren't listed, so RESULT still counts every one of them."""
        if problem:
            self.problems += n
        else:
            self.checks += n
        print(f"{'PROBLEM' if problem else 'CHECK'}: {msg}", flush=True)

    def ok(self, msg):
        print(f"OK: {msg}", flush=True)

    def info(self, msg):
        print(msg, flush=True)

    def finish(self):
        p = f"{self.problems} problem{'' if self.problems == 1 else 's'}"
        c = f"{self.checks} check{'' if self.checks == 1 else 's'}"
        print(f"RESULT: {p}, {c}", flush=True)
        sys.exit(0)


def usage_error(msg):
    print(f"ERROR: {msg}", file=sys.stderr, flush=True)
    sys.exit(2)


class Parser(argparse.ArgumentParser):
    """argparse that reports a wrong option as an ERROR: line (exit 2), like every other failure."""

    def error(self, message):
        usage_error(f"{message}. Run with --help to see how to use it.")


def ensure(module, pip_name=None):
    """Imports a module, installing its pip package first if it's missing."""
    try:
        return importlib.import_module(module)
    except ImportError:
        pass
    pkg = pip_name or module
    print(f"Installing {pkg} (first use)…", flush=True)
    base = [sys.executable, "-m", "pip", "install", "-q", "--disable-pip-version-check", pkg]
    for extra in ([], ["--user"], ["--break-system-packages"]):
        if subprocess.run(base + extra, capture_output=True).returncode == 0:
            break
    importlib.invalidate_caches()
    try:
        return importlib.import_module(module)
    except ImportError:
        usage_error(f"couldn't install {pkg}. Run: pip install {pkg}  and try again.")


def checks_dir(*parts):
    """A folder for working files (page pictures, recalculated copies), never next to the checked file."""
    p = Path(os.environ.get("BABA_CHECKS_DIR", "/tmp/baba-work/checks"), *parts)
    p.mkdir(parents=True, exist_ok=True)
    return p


def need_file(path):
    if not os.path.exists(path):
        usage_error(f"{path} doesn't exist.")
    return path


# ---------------------------------------------------------------------------------------------
# Text extraction: (where, text) pairs, so a tool can say where it found something.
# ---------------------------------------------------------------------------------------------
_BLOCK_TAGS = {"p", "div", "section", "article", "header", "footer", "main", "nav", "aside", "li", "ul", "ol", "h1", "h2", "h3", "h4", "h5", "h6", "td", "th", "tr", "table", "br", "blockquote", "figcaption", "label", "button", "dt", "dd", "title", "option"}
_SKIP_TAGS = {"script", "style", "noscript", "template", "svg"}


class _HTMLText(html.parser.HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.chunks, self.buf, self.skip = [], [], 0

    def flush(self):
        text = re.sub(r"\s+", " ", "".join(self.buf)).strip()
        if text:
            self.chunks.append(text)
        self.buf = []

    def handle_starttag(self, tag, attrs):
        a = dict(attrs)
        if tag in _SKIP_TAGS:
            self.skip += 1
        if tag in _BLOCK_TAGS:
            self.flush()
        if tag == "img" and a.get("alt"):
            self.chunks.append(a["alt"].strip())
        if tag == "meta" and (a.get("name") or a.get("property") or "").lower() in ("description", "og:description", "og:title", "twitter:description"):
            if a.get("content"):
                self.chunks.append(a["content"].strip())

    def handle_endtag(self, tag):
        if tag in _SKIP_TAGS and self.skip:
            self.skip -= 1
        if tag in _BLOCK_TAGS:
            self.flush()

    def handle_data(self, data):
        if not self.skip:
            self.buf.append(data)


def html_text(source):
    p = _HTMLText()
    p.feed(source)
    p.flush()
    return p.chunks


def read_csv_rows(path):
    """Rows as dicts, reading UTF-8 with or without a BOM, commas or semicolons, any line endings."""
    raw = Path(path).read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    sample = text[:4096]
    try:
        dialect = csv.Sniffer().sniff(sample, delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    reader = csv.DictReader(io.StringIO(text, newline=""), dialect=dialect)
    rows = [{(k or "").strip(): (v or "").strip() if isinstance(v, str) else v for k, v in r.items()} for r in reader]
    return [(h or "").strip() for h in (reader.fieldnames or [])], rows


def extract_text(path):
    """(where, text) pairs from a file or a site folder. Raises ValueError for types it can't read, and for
    password-protected or damaged files."""
    try:
        return _extract_text(path)
    except ValueError:
        raise
    except Exception as e:  # pypdf, python-docx and python-pptx raise their own errors for these
        locked = "decrypt" in f"{type(e).__name__} {e}".lower() or "password" in str(e).lower()
        why = "it's password-protected: ask the owner for an unlocked copy" if locked else "it may be damaged, or not really this kind of file"
        raise ValueError(f"couldn't read {Path(path).name}: {why} ({type(e).__name__}: {short(str(e))}).") from None


def _extract_text(path):
    p = Path(path)
    if p.is_dir():
        out = []
        for f in sorted(p.rglob("*.htm*")):
            if "_next" in f.parts or "node_modules" in f.parts:
                continue
            out += [(str(f.relative_to(p)), t) for t in html_text(f.read_text(encoding="utf-8", errors="replace"))]
        if not any(p.rglob("*.htm*")):
            raise ValueError(f"no web pages (.html) in the folder {p.name}, and a folder is read as a site. Give the files themselves "
                             "(.md, .txt, .docx, .pdf), or for an app, save the text it shows to a .md file and check that.")
        return out
    ext = p.suffix.lower()
    if ext in (".txt", ".md", ".markdown"):
        lines = p.read_text(encoding="utf-8-sig", errors="replace").splitlines()
        return [(f"line {i}", l) for i, l in enumerate(lines, 1) if l.strip()]
    if ext in (".html", ".htm"):
        return [(p.name, t) for t in html_text(p.read_text(encoding="utf-8", errors="replace"))]
    if ext == ".docx":
        docx = ensure("docx", "python-docx")
        d = docx.Document(str(p))
        out = [(f"paragraph {i}", para.text) for i, para in enumerate(d.paragraphs, 1) if para.text.strip()]
        for t, table in enumerate(d.tables, 1):
            for r, row in enumerate(table.rows, 1):
                seen = set()
                for cell in row.cells:
                    if id(cell._tc) in seen or not cell.text.strip():
                        continue
                    seen.add(id(cell._tc))
                    out.append((f"table {t}, row {r}", cell.text))
        for s, section in enumerate(d.sections, 1):
            for kind, part in (("header", section.header), ("footer", section.footer)):
                for para in part.paragraphs:
                    if para.text.strip():
                        out.append((f"{kind} (section {s})", para.text))
        return out
    if ext == ".pdf":
        pypdf = ensure("pypdf")
        reader = pypdf.PdfReader(str(p))
        out = []
        for i, page in enumerate(reader.pages, 1):
            try:
                text = page.extract_text() or ""
            except Exception:
                text = ""
            out += [(f"page {i}", l) for l in text.splitlines() if l.strip()]
        return out
    if ext == ".pptx":
        pptx = ensure("pptx", "python-pptx")
        prs = pptx.Presentation(str(p))
        out = []
        for i, slide in enumerate(prs.slides, 1):
            for shape in slide.shapes:
                if shape.has_text_frame and shape.text_frame.text.strip():
                    out.append((f"slide {i}", shape.text_frame.text))
        return out
    if ext in (".csv", ".tsv"):
        headers, rows = read_csv_rows(p)
        return [(f"row {i}, column {k}", v) for i, r in enumerate(rows, 2) for k, v in r.items() if isinstance(v, str) and v.strip()]
    if ext == ".json":
        out = []

        def walk(node, where):
            if isinstance(node, str):
                if node.strip():
                    out.append((where or "value", node))
            elif isinstance(node, dict):
                for k, v in node.items():
                    walk(v, f"{where}.{k}" if where else str(k))
            elif isinstance(node, list):
                for i, v in enumerate(node):
                    walk(v, f"{where}[{i}]")

        walk(json.loads(p.read_text(encoding="utf-8-sig")), "")
        return out
    if ext in (".xlsx", ".xlsm"):
        openpyxl = ensure("openpyxl")
        import datetime as _dt
        wb = openpyxl.load_workbook(str(p), data_only=True, read_only=True)
        out = []

        def show(v):
            if isinstance(v, _dt.datetime):
                day = f"{v.day} {v:%B %Y}"
                return day if (v.hour, v.minute) == (0, 0) else f"{day} {v:%H:%M}"
            if isinstance(v, _dt.date):
                return f"{v.day} {v:%B %Y}"
            if isinstance(v, float) and v.is_integer():
                return str(int(v))
            return str(v).strip()

        try:
            for ws in wb.worksheets:
                for r, row in enumerate(ws.iter_rows(values_only=True), 1):
                    cells = [show(v) for v in row if v is not None and str(v).strip()]
                    if cells:
                        out.append((f"{ws.title} row {r}", " | ".join(cells)))
        finally:
            wb.close()
        return out
    raise ValueError(f"can't read {p.suffix or 'this kind of'} files")


def text_or_exit(path):
    try:
        return extract_text(need_file(path))
    except ValueError as e:
        usage_error(f"{path}: {e}")


# ---------------------------------------------------------------------------------------------
# Colours (WCAG 2.x contrast)
# ---------------------------------------------------------------------------------------------
_NAMED = {"white": "#ffffff", "black": "#000000"}


def parse_colour(s):
    """(r, g, b, alpha) from #rgb, #rrggbb, #rrggbbaa, rgb() or rgba(); r, g, b in 0–255, alpha 0–1."""
    t = _NAMED.get(s.strip().lower(), s.strip())
    m = re.fullmatch(r"#([0-9a-fA-F]{3,8})", t)
    if m:
        h = m.group(1)
        if len(h) in (3, 4):
            h = "".join(c * 2 for c in h)
        if len(h) not in (6, 8):
            raise ValueError(f"not a colour: {s}")
        r, g, b = (int(h[i:i + 2], 16) for i in (0, 2, 4))
        a = int(h[6:8], 16) / 255 if len(h) == 8 else 1.0
        return float(r), float(g), float(b), a
    m = re.fullmatch(r"rgba?\(\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*[, ]\s*([\d.]+)\s*(?:[,/]\s*([\d.]+%?)\s*)?\)", t)
    if m:
        a = m.group(4)
        alpha = 1.0 if a is None else (float(a[:-1]) / 100 if a.endswith("%") else float(a))
        return float(m.group(1)), float(m.group(2)), float(m.group(3)), alpha
    raise ValueError(f"not a colour: {s}")


def blend(fg, bg):
    r, g, b, a = fg
    br, bgg, bb, _ = bg
    return (r * a + br * (1 - a), g * a + bgg * (1 - a), b * a + bb * (1 - a), 1.0)


def luminance(rgb):
    def ch(c):
        c = c / 255
        return c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    r, g, b = rgb[:3]
    return 0.2126 * ch(r) + 0.7152 * ch(g) + 0.0722 * ch(b)


def contrast_ratio(fg, bg):
    """WCAG contrast of text colour fg on background bg (strings or parsed tuples); fg's alpha is blended over bg."""
    b = parse_colour(bg) if isinstance(bg, str) else bg
    if b[3] < 1:
        b = blend(b, (255.0, 255.0, 255.0, 1.0))
    f = parse_colour(fg) if isinstance(fg, str) else fg
    f = blend(f, b)
    l1, l2 = sorted((luminance(f), luminance(b)), reverse=True)
    return (l1 + 0.05) / (l2 + 0.05)


# ---------------------------------------------------------------------------------------------
# Numbers in prose (UK style): £11.5k, 12%, 1,234.50. Years, dates, times and phone numbers are skipped.
# ---------------------------------------------------------------------------------------------
Num = namedtuple("Num", "value raw unit start decimals scale")

_MONTHS = r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
_MASKS = [
    re.compile(r"\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?\b"),  # ISO dates
    re.compile(r"\b\d{1,2}[/.]\d{1,2}[/.]\d{2,4}\b"),  # 15/12/2026
    re.compile(r"\b\d{1,2}(?:st|nd|rd|th)?\s+" + _MONTHS + r"\b(?:\s+\d{4})?", re.I),  # 15 December 2026
    re.compile(_MONTHS + r"\s+\d{1,2}(?:st|nd|rd|th)?\b(?:,?\s+\d{4})?", re.I),  # December 15, 2026
    re.compile(r"(?<![£$€\d])(?<![£$€]\s)\b\d{1,2}[:.]\d{2}\s*(?:am|pm)?\b(?!\s?%|\s?(?:k|m|bn)\b)|\b\d{1,2}\s*(?:am|pm)\b", re.I),  # times, not £6.50 or 12.75%
    re.compile(r"(?:\+44\s?\(?0?\)?\s?|\b0)\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b"),  # UK phone numbers
    re.compile(r"\+\d{1,3}[\s-]?\d{2,4}[\s-]?\d{3,4}[\s-]?\d{3,4}\b"),  # other phone numbers
]
_NUM = re.compile(
    r"(?<![\w.,/#-])(?P<cur>[£$€])?\s?(?P<num>\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)"
    r"(?:\s?(?P<scale>k|m|bn|thousand|million|billion)\b)?(?P<pct>\s?%)?(?![\w%])",
    re.I,
)
_SCALES = {"k": 1e3, "thousand": 1e3, "m": 1e6, "million": 1e6, "bn": 1e9, "billion": 1e9}


def find_numbers(text):
    masked = text
    for rx in _MASKS:
        masked = rx.sub(lambda m: " " * len(m.group(0)), masked)
    out = []
    for m in _NUM.finditer(masked):
        raw_num = m.group("num")
        cur, pct, scale = m.group("cur") or "", m.group("pct"), (m.group("scale") or "").lower()
        n = float(raw_num.replace(",", ""))
        unit = "%" if pct else cur
        if not unit and not scale and "," not in raw_num and "." not in raw_num and 1900 <= n <= 2100:
            continue  # a year
        decimals = len(raw_num.split(".")[1]) if "." in raw_num else 0
        short = {"thousand": "k", "million": "m", "billion": "bn"}.get(scale, scale)
        out.append(Num(n * _SCALES.get(scale, 1), m.group(0).strip(), unit, m.start(), decimals, short))
    return out


# ---------------------------------------------------------------------------------------------
# Placeholders: template tokens and Baba's publish-time placeholders are not facts or errors.
# ---------------------------------------------------------------------------------------------
PLACEHOLDER = re.compile(r"\{\{\s*[\w .-]+\s*\}\}|\{[\w .-]{1,40}\}|\[[A-Z][A-Za-z0-9 _/'-]{0,40}\]")
BABA_PLACEHOLDERS = re.compile(r"https://__baba_site__|/__baba_base__|__baba_site__|__baba_base__")


def strip_placeholders(text):
    return BABA_PLACEHOLDERS.sub(" ", PLACEHOLDER.sub(" ", text))


# ---------------------------------------------------------------------------------------------
# Leftovers in finished text: Markdown syntax, filler, placeholders.
# ---------------------------------------------------------------------------------------------
_MARKDOWN = [
    re.compile(r"\*\*[^*\n]{1,80}\*\*"),  # **bold**
    re.compile(r"(?<![\w_])__[^_\n]{1,80}__(?![\w_])"),  # __bold__
    re.compile(r"^\s{0,3}#{1,6}\s+\S"),  # ## heading
    re.compile(r"\[[^\]\n]{1,80}\]\((?:https?://|mailto:|/|#)[^)\s]{0,200}\)"),  # [text](url)
    re.compile(r"`[^`\n]{1,60}`"),  # `code`
]
FILLER = re.compile(r"\blorem ipsum\b|\bTBD\b|\bXXX+\b", re.I)
TO_CONFIRM = re.compile(r"\[\s*TO CONFIRM[^\]]*\]", re.I)


def markdown_in(text):
    return [m.group(0) for rx in _MARKDOWN for m in rx.finditer(text)]


def filler_in(text):
    return [m.group(0) for m in FILLER.finditer(text) if m.group(0).lower() != "xxx" or m.group(0).isupper()]


def other_placeholders_in(text):
    """Square-bracket and template placeholders other than [TO CONFIRM]."""
    plain = _MARKDOWN[3].sub(" ", TO_CONFIRM.sub(" ", text))  # a Markdown link's [text] isn't a placeholder
    return [m.group(0) for m in PLACEHOLDER.finditer(plain)]


def short(text, n=70):
    t = re.sub(r"\s+", " ", text).strip()
    return t if len(t) <= n else t[: n - 1] + "…"


def text_checks(report, pairs, *, placeholders_are_problems=False, to_confirm_is_check=False):
    """Markdown leftovers and filler (PROBLEM) and placeholders (CHECK, or PROBLEM for import files).
    to_confirm_is_check: [TO CONFIRM] marks stay a CHECK even when other placeholders are PROBLEMs (a file the owner reads)."""
    md = [(w, s) for w, t in pairs for s in markdown_in(t)]
    if md:
        eg = "; ".join(f"{w}: {s}" for w, s in md[:5])
        report.problem(f"Markdown left in the text ({len(md)} place{'s' if len(md) != 1 else ''}), e.g. {eg}. Use real bold, headings and links instead.")
    fill = [(w, s) for w, t in pairs for s in filler_in(t)]
    if fill:
        eg = "; ".join(f"{w}: {s}" for w, s in fill[:5])
        report.problem(f"filler text left in ({len(fill)}): {eg}")
    confirm = [(w, t) for w, t in pairs if TO_CONFIRM.search(t)]
    n_confirm = sum(len(TO_CONFIRM.findall(t)) for _, t in pairs)
    others = [(w, s) for w, t in pairs for s in other_placeholders_in(t)]
    if placeholders_are_problems and to_confirm_is_check and n_confirm:
        _placeholders(report, n_confirm, confirm, [], False)
        if others:
            _placeholders(report, 0, [], others, True)
    elif n_confirm or others:
        _placeholders(report, n_confirm, confirm, others, placeholders_are_problems)


def _placeholders(report, n_confirm, confirm, others, problem):
    parts = []
    if n_confirm:
        parts.append(f"{n_confirm} [TO CONFIRM] mark{'s' if n_confirm != 1 else ''}")
    if others:
        kinds = sorted({s for _, s in others})
        parts.append(f"{len(others)} other placeholder{'s' if len(others) != 1 else ''} ({', '.join(kinds[:6])})")
    where = "; ".join(f"{w}: {short(t, 60)}" for w, t in (confirm + others)[:10])
    msg = f"{' and '.join(parts)}. The owner must fill these in before using it; list them in your report. {where}"
    (report.problem if problem else report.check)(msg)


# Platform text limits: kind -> (min, max, source). Checked against each platform's help pages and
# current reports on 2026-12-10; re-check when a platform changes its rules.
TEXT_LIMITS = {
    "meta-title": (None, 60, "Baba's rule: Google shows about 50–60 characters (it cuts by width and publishes no number)"),
    "meta-description": (140, 160, "Baba's rule: Google shows about 155–160 characters and publishes no number"),
    "google-headline": (None, 30, "Google Ads help, 'About responsive search ads': headlines 30 (CJK characters count 2)"),
    "google-description": (None, 90, "Google Ads help, 'About responsive search ads': descriptions 90 (CJK characters count 2)"),
    "linkedin-note": (None, 200, "LinkedIn: invitation notes 200 for free accounts; some Premium accounts allow 300, 200 fits everyone"),
    "linkedin-message": (None, 8000, "LinkedIn: messages to a connection 8,000; a first message reads best far shorter"),
    "linkedin-post": (None, 3000, "LinkedIn post composer: 3,000"),
    "linkedin-inmail-subject": (None, 200, "LinkedIn Sales Solutions: InMail subject 200"),
    "linkedin-inmail-body": (None, 1900, "LinkedIn Sales Solutions: InMail body 1,900 (one LinkedIn page says 2,000)"),
    "x-post": (None, 280, "X: 280 without Premium; emoji and CJK count 2, a link counts 23"),
    "instagram-caption": (None, 2200, "Instagram: captions 2,200; at most 5 hashtags per post or Reel since December 2025"),
    "facebook-post": (None, 63206, "Facebook: posts 63,206"),
    "tiktok-caption": (None, 2200, "TikTok: 2,200 through the API and schedulers such as Buffer (the app itself allows 4,000)"),
    "gbp-post": (None, 1500, "Google Business Profile: posts 1,500"),
    "email-subject": (None, 60, "Baba's rule: most inboxes show about 40–60 characters; there is no hard limit"),
    "sms": (None, 160, "SMS: 160 basic characters per text (153 when split), 70 with any other character (67 when split)"),
}
SOFT_LIMITS = {"meta-title", "email-subject", "sms"}  # no hard platform limit: going over is a CHECK
