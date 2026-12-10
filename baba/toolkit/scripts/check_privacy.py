#!/usr/bin/env python3
"""check_privacy.py: finds personal data and secrets where they shouldn't be.

Usage:
  python3 check_privacy.py FILE|FOLDER [...] [--facts FILE ...] [--for public|internal|leads|drafts]

It finds email addresses, UK and international phone numbers, card numbers (Luhn-checked), IBANs
(checksum-checked), sort code and account number pairs, National Insurance numbers, dates of birth
(next to "DOB" or "born"), and secret keys and tokens (sk-…, sk_live_…, AKIA…, ghp_…, xoxb-…,
private keys, and long random values assigned to names like key, secret or token).

  - Card numbers, bank details, NI numbers and secrets are a PROBLEM anywhere. Secrets and card
    numbers are never printed in full.
  - --for public (a website folder, a post, a chart's data): every email address, phone number and
    date of birth that isn't the business's own is a PROBLEM. Pass the brief with --facts so the
    business's own email (and its domain) and phone number are allowed.
  - --for internal (the default): personal details are one CHECK per file: make sure it needs them.
  - --for leads / --for drafts (a CSV): emails and phones are expected in their own columns (email,
    phone, profile_url; to, cc) and are a CHECK in any other column, such as a reply's body.

In code files (.js, .ts, .css…) only secrets, card and bank details are looked for. Pictures aren't
read: the tool says how many a folder has, so you can check charts and screenshots by eye.

Example:
  python3 check_privacy.py /mnt/session/outputs/site --for public --facts /tmp/baba-work/briefs/website-bakery.md
"""
import argparse
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

MODES = ("public", "internal", "leads", "drafts")
MAX_LINES = 30
MAX_BYTES = 5_000_000
SKIP_DIRS = {"node_modules", ".git", "cache", "__pycache__"}
PICTURES = {".png", ".jpg", ".jpeg", ".gif", ".webp", ".avif", ".heic", ".bmp", ".tif", ".tiff", ".ico"}
CODE = {".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".css", ".scss", ".py", ".sh", ".rb", ".php", ".go", ".java", ".kt", ".swift", ".vue", ".svelte"}
CONTENT = {".html", ".htm", ".md", ".markdown", ".txt", ".csv", ".tsv", ".json", ".xml", ".yaml", ".yml", ".toml", ".ini", ".env", ".svg"}
BINARY_DOCS = {".docx", ".pdf", ".pptx", ".xlsx", ".xlsm"}  # read through extract_text: as raw bytes they're zips, skipped as binary

EMAIL = re.compile(r"(?<![\w.+-])([A-Za-z0-9._%+-]{1,64})@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.([A-Za-z]{2,24}))(?![\w-])")
NOT_TLDS = {"png", "jpg", "jpeg", "gif", "svg", "webp", "avif", "css", "js", "ico", "woff", "woff2"}
PLACEHOLDER_DOMAINS = re.compile(r"(?:^|\.)(?:example\.(?:com|org|net)|[\w-]+\.(?:test|invalid|example|localhost))$", re.I)
FREE_MAIL = {"gmail.com", "googlemail.com", "hotmail.com", "hotmail.co.uk", "outlook.com", "live.com", "live.co.uk", "yahoo.com",
             "yahoo.co.uk", "icloud.com", "me.com", "aol.com", "btinternet.com", "sky.com", "virginmedia.com", "protonmail.com", "proton.me", "msn.com"}
CARD = re.compile(r"(?<![\d-])(?:\d{4}[ -]){3}\d{4}(?![\d-])|(?<![\d-])\d{4}[ -]\d{6}[ -]\d{5}(?![\d-])|(?<![\d-])\d{13,19}(?![\d-])")
CARD_WORDS = re.compile(r"\b(?:card|visa|mastercard|amex|maestro|debit|credit|cc|pan)\b", re.I)
IBAN = re.compile(r"\b([A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,32})")
IBAN_LENGTHS = {"GB": 22, "IE": 22, "DE": 22, "FR": 27, "NL": 18, "ES": 24, "IT": 27, "BE": 16, "PT": 25, "CH": 21, "AT": 20, "LU": 20,
                "DK": 18, "SE": 24, "NO": 15, "FI": 18, "PL": 28, "CZ": 24, "GR": 27, "MT": 31, "CY": 28, "LT": 20, "LV": 21, "EE": 20,
                "SK": 24, "SI": 19, "HR": 21, "HU": 28, "RO": 24, "BG": 22, "IS": 26, "LI": 21, "MC": 27, "GI": 23, "AE": 23, "SA": 24,
                "TR": 26, "IL": 23}
SORT_CODE = re.compile(r"\bsort[\s-]*code\b\D{0,20}?(\d{2}[- ]?\d{2}[- ]?\d{2})\b", re.I)
ACCOUNT = re.compile(r"\b(?:account(?:\s+(?:no\.?|number))?|acc(?:ount)?\.?\s*no\.?|a/c)\b\D{0,20}?(\d{8})\b", re.I)
NI = re.compile(r"\b(?!BG|GB|NK|KN|TN|NT|ZZ)[A-CEGHJ-PR-TW-Z][A-CEGHJ-NPR-TW-Z] ?\d{2} ?\d{2} ?\d{2} ?[A-D]\b")
DOB = re.compile(r"\b(?:DOB|D\.O\.B\.?|date of birth|born(?: on)?)\b[:\s]*(\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9},?\s+\d{4}|\d{4}-\d{2}-\d{2})", re.I)
SECRETS = [
    ("API key", re.compile(r"\bsk-(?:ant-)?[A-Za-z0-9_-]{20,}")),
    ("Stripe secret key", re.compile(r"\b[sr]k_live_[A-Za-z0-9]{16,}")),
    ("AWS access key", re.compile(r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b")),
    ("GitHub token", re.compile(r"\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|\bgithub_pat_[A-Za-z0-9_]{30,}")),
    ("Slack token", re.compile(r"\bxox[abprs]-[A-Za-z0-9-]{10,}")),
    ("private key", re.compile(r"-----BEGIN (?:[A-Z]+ )?PRIVATE KEY-----")),
]
ASSIGNED = re.compile(r"""(?i)\b([\w.-]*(?:secret|token|api[_-]?key|apikey|access[_-]?key|private[_-]?key|password|passwd|auth[_-]?key)[\w.-]*)["']?\s*[:=]\s*["'`]([^"'`\s]{20,})["'`]""")
ENV_LINE = re.compile(r"^\s*(?:export\s+)?([A-Z0-9_]*(?:SECRET|TOKEN|KEY|PASSWORD)[A-Z0-9_]*)\s*=\s*[\"']?([^\s\"'#]{20,})", re.M)
PUBLIC_NAMES = re.compile(r"public|publishable|anon|placeholder|example|sample|dummy|fake|test", re.I)
OWN_COLUMNS = {
    "leads": {"email", "emails", "phone", "mobile", "telephone", "tel", "profile_url", "linkedin", "linkedin_url", "website", "company_website"},
    "drafts": {"to", "cc", "bcc", "from", "reply_to", "email", "message_id", "thread_id"},
}
SCRIPT_STYLE = re.compile(r"<(script|style)\b.*?</\1\s*>", re.I | re.S)
TAG = re.compile(r"<[^>]*>")
TEL = re.compile(r"""href\s*=\s*["']tel:([^"']+)["']""", re.I)


def luhn(digits):
    total = 0
    for i, ch in enumerate(reversed(digits)):
        d = int(ch)
        if i % 2:
            d = d * 2 - 9 if d > 4 else d * 2
        total += d
    return total % 10 == 0


def card_like(digits):
    return 13 <= len(digits) <= 19 and re.match(r"4|5[1-5]|2[2-7]|3[47]|6", digits) and len(set(digits)) > 1 and luhn(digits)


def iban_ok(s):
    s = s.replace(" ", "")
    n = IBAN_LENGTHS.get(s[:2])
    if not n or len(s) < n:
        return None
    s = s[:n]
    moved = s[4:] + s[:4]
    return s if int("".join(str(int(ch, 36)) for ch in moved)) % 97 == 1 else None


def random_enough(v):
    return len(set(v)) >= 10 and re.search(r"[A-Za-z]", v) and re.search(r"\d", v) and "://" not in v and "process.env" not in v


def mask_email(local, domain):
    return f"{local[0]}…@{domain}"


class Facts:
    def __init__(self, paths, pn):
        self.emails, self.domains, self.phones, self.numbers = set(), set(), set(), set()
        for path in paths or []:
            for _, text in c.text_or_exit(path):
                for m in EMAIL.finditer(text):
                    self.emails.add(m.group(0).lower())
                    if m.group(2).lower() not in FREE_MAIL:
                        self.domains.add(m.group(2).lower())
                self.phones |= {e for e, _ in phones_in(text, pn)}
                self.numbers |= set(re.sub(r"[\s-]", "", x) for x in re.findall(r"[A-Z]{2}\d{2}(?: ?[A-Z0-9]){10,32}|\d{2}[- ]?\d{2}[- ]?\d{2}|\d{8}", text))

    def own_email(self, local, domain):
        return f"{local}@{domain}".lower() in self.emails or domain.lower() in self.domains


def phones_in(text, pn):
    out = []
    try:
        for m in pn.PhoneNumberMatcher(text, "GB", leniency=pn.Leniency.VALID):
            out.append((pn.format_number(m.number, pn.PhoneNumberFormat.E164), m.raw_string))
    except Exception:
        pass
    return out


class Finder:
    def __init__(self, report, mode, facts, pn):
        self.report, self.mode, self.facts, self.pn = report, mode, facts, pn
        self.serious = 0
        self.personal = {}  # value -> (kind, shown, [places]) for public PROBLEMs and leads/drafts CHECKs
        self.per_file = {}  # file -> {"email": n, "phone": n, "date of birth": n, "first": place}
        self.allowed = 0

    # --- never anywhere -------------------------------------------------------------------
    def serious_in(self, text, place):
        found = []
        for kind, rx in SECRETS:
            for m in rx.finditer(text):
                body = m.group(0)
                if kind != "private key" and len(set(body)) < 8:
                    continue
                found.append(("secret", f"secret key ({kind}, {body[:3]}…, {len(body)} characters)", m.start()))
        for rx in (ASSIGNED, ENV_LINE):
            for m in rx.finditer(text):
                name, value = m.group(1), m.group(2)
                if PUBLIC_NAMES.search(name) or not random_enough(value) or any(f[2] <= m.start(2) < f[2] + 200 for f in found):
                    continue
                if any(rx2.search(value) for _, rx2 in SECRETS):
                    continue
                found.append(("secret", f"secret value assigned to {name} ({len(value)} characters)", m.start()))
        for m in CARD.finditer(text):
            digits = re.sub(r"\D", "", m.group(0))
            grouped = not m.group(0).isdigit()
            near = CARD_WORDS.search(text[max(0, m.start() - 40):m.start()])
            if card_like(digits) and (grouped or near) and digits not in self.facts.numbers:
                found.append(("card", f"card number ending {digits[-4:]}", m.start()))
        for m in IBAN.finditer(text):
            iban = iban_ok(m.group(1))
            if iban and iban not in self.facts.numbers:
                found.append(("bank", f"IBAN ending {iban[-4:]}", m.start()))
        sc, acc = SORT_CODE.search(text), ACCOUNT.search(text)
        if sc and acc:
            code, number = re.sub(r"\D", "", sc.group(1)), acc.group(1)
            if not (code in {re.sub(r"\D", "", n) for n in self.facts.numbers} and number in self.facts.numbers):
                found.append(("bank", f"sort code and account number (account ending {number[-4:]})", min(sc.start(), acc.start())))
        for m in NI.finditer(text):
            found.append(("ni", "National Insurance number", m.start()))
        advice = {
            "secret": "Move it to an environment variable or the secrets store, and rotate it: treat it as already exposed.",
            "card": "Never put card numbers in a deliverable: remove it.",
            "bank": "Don't repeat bank details: remove them, or say \"the details you sent\" in a reply.",
            "ni": "Remove it: an NI number doesn't belong in this file.",
        }
        for kind, what, _ in found:
            self.serious += 1
            self.report.problem(f"{what} in {place}. {advice[kind]}")

    # --- personal details -----------------------------------------------------------------
    def personal_in(self, text, place, file, column=None, emails=True, phones=True):
        hits = []
        if emails:
            for m in EMAIL.finditer(text):
                local, domain, tld = m.group(1), m.group(2), m.group(3).lower()
                if tld in NOT_TLDS or PLACEHOLDER_DOMAINS.search(domain):
                    continue
                if self.facts.own_email(local, domain):
                    self.allowed += 1
                    continue
                hits.append(("email address", m.group(0).lower(), mask_email(local, domain)))
        if phones:
            for e164, raw in phones_in(text, self.pn):
                if e164 in self.facts.phones:
                    self.allowed += 1
                    continue
                hits.append(("phone number", e164, f"ending {re.sub(r'[^0-9]', '', raw)[-3:]}"))
            for m in DOB.finditer(text):
                hits.append(("date of birth", m.group(1), "next to a DOB label"))
        if not hits:
            return
        if self.mode in ("leads", "drafts") and column is not None:
            if column.strip().lower() in OWN_COLUMNS[self.mode] or re.search(r"e-?mail|phone|mobile", column, re.I):
                return
            for kind, key, shown in hits:
                self.personal.setdefault(key, [kind, shown, []])[2].append(place)
            return
        if self.mode == "public":
            for kind, key, shown in hits:
                self.personal.setdefault(key, [kind, shown, []])[2].append(place)
            return
        counts = self.per_file.setdefault(file, {"first": place})
        for kind, _, _ in hits:
            counts[kind] = counts.get(kind, 0) + 1

    def finish(self):
        items = list(self.personal.values())
        for kind, shown, places in items[:MAX_LINES]:
            more = f" and {len(places) - 1} more place{'' if len(places) == 2 else 's'}" if len(places) > 1 else ""
            label = f"{kind} {shown}" if kind != "date of birth" else f"{kind} ({shown})"
            if self.mode == "public":
                self.report.problem(f"{label} on {places[0]}{more} isn't the business's own. Personal details don't belong on a public page or post: remove it. If it is the business's, pass the brief with --facts.")
            else:
                self.report.check(f"{label} in {places[0]}{more}, outside the columns made for it. Is it meant to be there? (A customer's details shouldn't be repeated in a reply.)")
        if len(items) > MAX_LINES:
            self.report.more(len(items) - MAX_LINES, f"…and {len(items) - MAX_LINES} more personal details.", problem=self.mode == "public")
        for file, counts in self.per_file.items():
            parts = [f"{n} {k}{'' if n == 1 else 'es' if k.endswith('s') else 's'}" for k, n in counts.items() if k != "first"]
            listed = ", ".join(parts[:-1]) + (" and " if len(parts) > 1 else "") + parts[-1]
            self.report.check(f"{listed} in {file} (first: {counts['first']}). An internal document can hold them; make sure this one needs them, and don't send it outside the business.")


def files_in(root):
    p = Path(root)
    if p.is_file():
        return [p], p.parent, 0
    out, pictures = [], 0
    for f in sorted(p.rglob("*")):
        if not f.is_file() or any(part in SKIP_DIRS for part in f.relative_to(p).parts[:-1]):
            continue
        ext = f.suffix.lower()
        if ext in PICTURES:
            pictures += 1
        elif ext in CODE | CONTENT | BINARY_DOCS or f.name.startswith(".env"):
            out.append(f)
    return out, p, pictures


def scan_file(f, base, finder, report):
    name = str(f.relative_to(base)) if base and f.is_relative_to(base) else f.name
    ext = f.suffix.lower()
    if f.stat().st_size > MAX_BYTES:
        report.info(f"Skipped {name}: over 5 MB.")
        return
    if ext in BINARY_DOCS:
        try:
            pairs = c.extract_text(f)
        except Exception as e:
            report.check(f"couldn't read {name} ({type(e).__name__}); check it by eye.")
            return
        for where, text in pairs:
            finder.serious_in(text, f"{name} {where}")
            finder.personal_in(text, f"{name} {where}", name)
        return
    raw = f.read_bytes()
    if b"\x00" in raw[:4096]:
        return
    text = raw.decode("utf-8", errors="replace")
    personal = ext not in CODE and ext != ".map"
    if ext in (".csv", ".tsv"):
        headers, rows = c.read_csv_rows(f)
        for i, row in enumerate(rows, 2):
            for col, v in row.items():
                if isinstance(v, str) and v.strip():
                    place = f"{name} row {i}, column {col}"
                    finder.serious_in(v, place)
                    finder.personal_in(v, place, name, column=col)
        return
    visible = None
    if ext in (".html", ".htm", ".svg", ".xml"):
        blanked = SCRIPT_STYLE.sub(lambda m: "\n" * m.group(0).count("\n"), text)
        visible = [TAG.sub(" ", line) for line in blanked.splitlines()]
    for n, line in enumerate(text.splitlines(), 1):
        place = f"{name} line {n}"
        finder.serious_in(line, place)
        if not personal:
            continue
        if visible is not None:
            finder.personal_in(line, place, name, phones=False)  # emails, including mailto: links
            vis = visible[n - 1] if n - 1 < len(visible) else ""
            tel = " ".join(TEL.findall(line))
            finder.personal_in(vis + " " + tel, place, name, emails=False)
        else:
            finder.personal_in(line, place, name)


def main():
    ap = argparse.ArgumentParser(prog="check_privacy.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--facts", nargs="+", default=[], help="the brief: the business's own email and phone are allowed")
    ap.add_argument("--for", dest="mode", default=None, help="public, internal (the default), leads or drafts")
    args = ap.parse_args()
    if args.mode is not None and args.mode not in MODES:
        c.usage_error(f"--for must be one of {', '.join(MODES)} (got \"{args.mode}\").")
    mode = args.mode or "internal"
    targets = [c.need_file(p) for p in args.paths]
    pn = c.ensure("phonenumbers")
    facts = Facts(args.facts, pn)
    report = c.Report()
    finder = Finder(report, mode, facts, pn)
    total, pictures = 0, 0
    for t in targets:
        files, base, pics = files_in(t)
        pictures += pics
        for f in files:
            total += 1
            scan_file(f, base if Path(t).is_dir() else None, finder, report)
    finder.finish()
    if not args.mode:
        report.info("Checked as an internal document. For a website, post or chart use --for public; for a CSV import use --for leads or --for drafts.")
    if pictures:
        verb = "picture wasn't" if pictures == 1 else "pictures weren't"
        report.info(f"{pictures} {verb} read: check charts and screenshots by eye for names, emails and numbers.")
    if not finder.serious:
        report.ok(f"no card numbers, bank details, NI numbers or secrets in {total} file{'' if total == 1 else 's'}.")
    if not finder.personal and not finder.per_file:
        report.ok("no personal details" + (f" except the business's own ({finder.allowed} found)." if finder.allowed else "."))
    report.finish()


if __name__ == "__main__":
    main()
