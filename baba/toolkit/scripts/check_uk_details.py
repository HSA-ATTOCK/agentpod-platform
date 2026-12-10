#!/usr/bin/env python3
"""check_uk_details.py: checks how UK business details are written (format and check digits only).

Usage:
  python3 check_uk_details.py FILE|FOLDER [...] [--facts FILE ...]

It finds and checks:
  - company numbers (next to "Company No", "company number", "CRN"): 8 characters, either 8 digits
    or 2 letters and 6 digits (SC, NI, OC…)
  - VAT numbers: GB or XI and 9 digits with HMRC's check digits, the 12-digit branch form, GBGD and GBHA
  - UK phone numbers: length and type, and numbers from the ranges kept for TV and radio drama
  - postcodes: the official format, and a missing space (SW1A1AA)
  - ICO registration numbers (Z and 7 characters), charity numbers (England and Wales, and SC0 and
    5 digits in Scotland), FCA firm reference numbers (6 or 7 digits), sort codes (00-00-00)

  - A wrong format or a failed check next to its label is a PROBLEM.
  - The same detail written two ways (company number 12345678 on one page, 12345687 on another), in
    one file or across files, is a PROBLEM.
  - With --facts (the brief): a detail that is a near-miss of the brief's is a PROBLEM.

It checks the format only: without internet it can't confirm a number with Companies House or HMRC.

Example:
  python3 check_uk_details.py /mnt/session/outputs/site --facts /tmp/baba-work/briefs/website-bakery.md
"""
import argparse
import os
import re
import sys
from collections import namedtuple
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

SKIP_DIRS = {"node_modules", ".git", ".next", "_next", "cache", "__pycache__"}
TEXT_TYPES = {".html", ".htm", ".md", ".markdown", ".txt", ".csv", ".tsv", ".json", ".docx", ".pdf", ".pptx"}
SOURCE_TYPES = {".tsx", ".jsx", ".mdx", ".astro", ".vue", ".svelte"}
LEAD = r"\s*(?:is\s+)?[:.#(]?\s*"
COMPANY = re.compile(r"(?i:\b(?:company\s+(?:registration\s+|reg\.?\s+)?(?:no\b\.?|number)|registered\s+(?:company\s+)?(?:no\b\.?|number)|"
                     r"reg(?:istration)?\.?\s*no\b\.?|crn))" + LEAD + r"((?:[A-Z]{1,2}\s?)?\d{3,10})\b")
VAT = re.compile(r"(?i:\bVAT\b(?:\s+(?:reg(?:istration)?\.?|registered))?(?:\s+(?:no\b\.?|number))?)" + LEAD +
                 r"((?:GB|XI)?\s?(?:GD\s?\d{3}|HA\s?\d{3}|\d[\d ]{6,14}\d))")
VAT_BARE = re.compile(r"\b(?:GB|XI)\s?\d{3}\s?\d{4}\s?\d{2}(?:\s?\d{3})?\b")
ICO = re.compile(r"(?i:\b(?:ICO|data protection)\b(?:\s+(?:registration|reg\.?|registered))?(?:\s+(?:no\b\.?|number))?)" + LEAD + r"([A-Z]{1,2}\d{4,9})\b")
CHARITY = re.compile(r"(?i:\b(?:registered\s+charity(?:\s+(?:no\b\.?|number))?|charity\s+(?:reg(?:istration)?\.?\s*)?(?:no\b\.?|number)))" + LEAD +
                     r"((?:SC|NIC)?\s?\d{4,8}(?:-\d{1,2})?)\b")
FCA = re.compile(r"(?i:\b(?:FCA|financial conduct authority)\b(?:\s+(?:firm\s+)?(?:reference\s+)?(?:no\b\.?|number|FRN))?|\bFRN\b|\bfirm reference number)" + LEAD + r"(\d{4,9})\b")
SORT = re.compile(r"(?i:\bsort\s*code\b)" + LEAD + r"(\d[\d -]{2,10}\d)")
PHONE = re.compile(r"(?<![\d+])(?:\+44\s?(?:\(0\)\s?)?|0)\d(?:[\s-]?\d){7,10}(?![\d])")
PHONE_LABEL = re.compile(r"(?i:\b(?:tel|telephone|phone|call|mobile|mob|ring|whatsapp|text|fax)\b)[^\d+]{0,12}$")
POSTCODE = re.compile(r"(?<!#)\b([A-PR-UWYZ][0-9][0-9A-HJKPSTUW]?|[A-PR-UWYZ][A-HK-Y][0-9][0-9ABEHMNPRV-Y]?)( ?)([0-9][ABD-HJLNP-UW-Z]{2})\b")
# National numbers Ofcom keeps for TV and radio drama: not real lines.
DRAMA = ("1134960", "1144960", "1154960", "1164960", "1174960", "1184960", "1214960", "1314960", "1414960", "1514960", "1614960",
         "2079460", "1632960", "2896496", "2920180", "1914980", "7700900", "8081570", "9098790", "3069990")
NAMES = {"company": "company number", "vat": "VAT number", "phone": "phone number", "postcode": "postcode", "ico": "ICO registration number",
         "charity": "charity number", "fca": "FCA firm reference number", "sort": "sort code"}
STRICT_NEAR = {"phone", "postcode", "sort"}  # neighbouring numbers are common (branches, fax): only a swap counts

Detail = namedtuple("Detail", "kind value shown place")


def vat_check(d9):
    s = sum(int(d) * w for d, w in zip(d9[:7], range(8, 1, -1))) + int(d9[7:9])
    return s % 97 == 0 or (s + 55) % 97 == 0


def near(kind, a, b):
    if a == b or len(a) != len(b):
        return False
    diff = [i for i in range(len(a)) if a[i] != b[i]]
    swap = len(diff) == 2 and diff[1] == diff[0] + 1 and a[diff[0]] == b[diff[1]] and a[diff[1]] == b[diff[0]]
    return swap or (kind not in STRICT_NEAR and len(diff) == 1)


class Finder:
    def __init__(self, report, pn, facts=None):
        self.report, self.pn, self.facts = report, pn, facts
        self.details = []
        self.bad = 0

    def problem(self, msg):
        self.bad += 1
        if self.report:
            self.report.problem(msg)

    def check(self, msg):
        if self.report:
            self.report.check(msg)

    def add(self, kind, value, shown, place):
        self.details.append(Detail(kind, value, shown, place))

    def scan(self, text, place):
        taken = []

        def free(m, g=1):
            span = m.span(g)
            if any(s < span[1] and span[0] < e for s, e in taken):
                return False
            taken.append(span)
            return True

        for m in COMPANY.finditer(text):
            if re.search(r"(?i)\b(?:vat|ico|charity|protection|fca)\s*$", text[max(0, m.start() - 20):m.start()]):
                continue  # "VAT Registration No", "ICO Registration No", "Charity Registration No": read below
            if not free(m):
                continue
            raw = m.group(1).strip()
            v = re.sub(r"\s", "", raw).upper()
            if re.fullmatch(r"\d{8}|[A-Z]{2}\d{6}|R\d{7}", v):
                self.add("company", v, raw, place)
            elif v.isdigit() and len(v) < 8:
                self.problem(f"company number {raw} on {place} has {len(v)} digits; Companies House numbers have 8 (with leading zeros: {v.zfill(8)}?).")
            else:
                self.problem(f"company number {raw} on {place} isn't in Companies House format (8 digits, or 2 letters and 6 digits).")
        for rx in (VAT, VAT_BARE):
            for m in rx.finditer(text):
                if not free(m, 1 if rx is VAT else 0):
                    continue
                raw = (m.group(1) if rx is VAT else m.group(0)).strip()
                v = re.sub(r"\s", "", raw).upper()
                prefix = v[:2] if v[:2] in ("GB", "XI") else ""
                body = v[len(prefix):]
                if re.fullmatch(r"GD\d{3}", body):
                    (self.add("vat", v, raw, place) if int(body[2:]) < 500 else self.problem(f"VAT number {raw} on {place}: GD numbers run from GD000 to GD499."))
                elif re.fullmatch(r"HA\d{3}", body):
                    (self.add("vat", v, raw, place) if int(body[2:]) >= 500 else self.problem(f"VAT number {raw} on {place}: HA numbers run from HA500 to HA999."))
                elif body.isdigit() and len(body) in (9, 12):
                    if vat_check(body[:9]):
                        self.add("vat", (prefix or "GB") + body, raw, place)
                    else:
                        self.problem(f"VAT number {raw} on {place} fails its check (the last two digits don't fit the first seven). Copy it again from the VAT certificate.")
                else:
                    self.problem(f"VAT number {raw} on {place} has {len(re.sub(r'[^0-9]', '', body))} digits; UK VAT numbers have 9 (GB 123 4567 89), or 12 for a branch.")
        for m in ICO.finditer(text):
            if not free(m):
                continue
            v = m.group(1).upper()
            if re.fullmatch(r"Z\d{7}|Z[A-Z]\d{6}", v):
                self.add("ico", v, m.group(1), place)
            else:
                self.problem(f"ICO registration number {m.group(1)} on {place} isn't in the ICO's format (Z and 7 characters, like Z1234567 or ZA123456).")
        for m in CHARITY.finditer(text):
            if not free(m):
                continue
            raw = m.group(1).strip()
            v = re.sub(r"\s", "", raw).upper()
            if re.fullmatch(r"SC0\d{5}|NIC\d{6}|\d{6,7}(?:-\d{1,2})?", v):
                self.add("charity", v, raw, place)
            else:
                self.problem(f"charity number {raw} on {place} isn't in a UK format (6 or 7 digits in England and Wales, SC0 and 5 digits in Scotland).")
        for m in FCA.finditer(text):
            if not free(m):
                continue
            v = m.group(1)
            if len(v) in (6, 7):
                self.add("fca", v, v, place)
            else:
                self.problem(f"FCA firm reference number {v} on {place} has {len(v)} digits; FRNs have 6 or 7.")
        for m in SORT.finditer(text):
            if not free(m):
                continue
            raw = re.match(r"\d{2}-\d{2}-\d{2}(?!\d)|[\d -]*\d", m.group(1)).group(0).strip()
            digits = re.sub(r"\D", "", raw)
            if len(digits) != 6:
                self.problem(f"sort code {raw} on {place} has {len(digits)} digits; sort codes have 6 (20-00-00).")
            else:
                if not re.fullmatch(r"\d{2}-\d{2}-\d{2}", raw):
                    self.check(f"sort code {raw} on {place}: write it as {digits[:2]}-{digits[2:4]}-{digits[4:]}.")
                self.add("sort", digits, raw, place)
        for m in PHONE.finditer(text):
            if not free(m, 0):
                continue
            raw = m.group(0).strip()
            try:
                num = self.pn.parse(raw, "GB")
            except Exception:
                continue
            nsn = str(num.national_number)
            if nsn.startswith(DRAMA) and len(nsn) == 10:
                self.add("phone", nsn, raw, place)  # the phone library calls some drama ranges invalid; they're still phone numbers
            elif self.pn.is_valid_number(num):
                self.add("phone", nsn, raw, place)
            elif PHONE_LABEL.search(text[:m.start()]):
                self.problem(f"phone number {raw} on {place} isn't a valid UK number: check the number of digits ({len(nsn) + 1} with the leading 0; most have 11).")
        for m in POSTCODE.finditer(text):
            out, space, inward = m.groups()
            if not free(m, 0):
                continue
            value = f"{out} {inward}"
            if not space:
                if len(m.group(0)) < 6:
                    continue  # too short to tell from a code like B12AB
                self.check(f"postcode {m.group(0)} on {place} needs a space: {value}.")
            self.add("postcode", value, m.group(0), place)


def drama(d):
    return d.kind == "phone" and d.value.startswith(DRAMA)


def files_in(root):
    p = Path(root)
    if p.is_file():
        return [(p, p.name)], 0
    out, pictures = [], 0
    for f in sorted(p.rglob("*")):
        rel = f.relative_to(p)
        if not f.is_file() or any(part in SKIP_DIRS for part in rel.parts[:-1]):
            continue
        ext = f.suffix.lower()
        if ext in TEXT_TYPES | SOURCE_TYPES:
            out.append((f, str(rel)))
    return out, pictures


def chunks(f, name):
    ext = f.suffix.lower()
    if ext in SOURCE_TYPES:
        text = f.read_text(encoding="utf-8", errors="replace")
        return [(f"{name} line {i}", line) for i, line in enumerate(text.splitlines(), 1) if line.strip()]
    pairs = c.extract_text(f)
    if ext in (".html", ".htm"):
        return [(name, t) for _, t in pairs]
    merged = []  # a table row's cells become one line, so "Company number" | "14829301" reads as a label and its value
    for where, t in pairs:
        if merged and where.startswith("table ") and merged[-1][0] == where:
            merged[-1] = (where, merged[-1][1] + ": " + t)
        else:
            merged.append((where, t))
    return [(f"{name} {where}", t) for where, t in merged]


def main():
    ap = argparse.ArgumentParser(prog="check_uk_details.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("paths", nargs="+")
    ap.add_argument("--facts", nargs="+", default=[], help="the brief: details that are a near-miss of its details are a PROBLEM")
    args = ap.parse_args()
    targets = [c.need_file(p) for p in args.paths]
    for f in args.facts:
        c.need_file(f)
    pn = c.ensure("phonenumbers")
    known = Finder(None, pn)
    for f in args.facts:
        for where, text in c.text_or_exit(f):
            known.scan(text, where)
    facts = {}
    for d in known.details:
        facts.setdefault(d.kind, {})[d.value] = d.shown
    report = c.Report()
    finder = Finder(report, pn)
    for t in targets:
        files, _ = files_in(t)
        for f, name in files:
            try:
                parts = chunks(f, name)
            except Exception as e:
                report.check(f"couldn't read {name} ({type(e).__name__}); check its details by eye.")
                continue
            for place, text in parts:
                finder.scan(c.strip_placeholders(text), place)
    # drama numbers, the brief, and the same detail written two ways
    seen_drama = {}
    for d in finder.details:
        if drama(d):
            seen_drama.setdefault(d.value, d)
    for d in seen_drama.values():
        if d.value in facts.get("phone", {}):
            report.check(f"phone number {d.shown} on {d.place} is the one in the brief, but it's in a range Ofcom keeps for TV and radio drama, so it isn't a real line. Use it, and tell the owner to confirm the real number before this is published.")
        else:
            report.check(f"phone number {d.shown} on {d.place} is in a range Ofcom keeps for TV and radio drama, so it isn't a real line. Fine in a sample; wrong for a real business.")
    flagged = set()
    for d in finder.details:
        known_values = facts.get(d.kind)
        if not known_values or d.value in known_values or (d.kind, d.value) in flagged:
            continue
        match = next((v for v in known_values if near(d.kind, d.value, v)), None)
        flagged.add((d.kind, d.value))
        if match:
            finder.problem(f"{NAMES[d.kind]} {d.shown} on {d.place} doesn't match the brief ({known_values[match]}). Use the brief's.")
        elif d.kind in ("company", "vat", "ico", "charity", "fca"):
            report.check(f"{NAMES[d.kind]} {d.shown} on {d.place} isn't the one in the brief ({', '.join(known_values.values())}). Whose is it?")
    by_kind = {}
    for d in finder.details:
        if d.kind in facts:
            continue
        by_kind.setdefault(d.kind, {}).setdefault(d.value, d)
    for kind, values in by_kind.items():
        vals = list(values.values())
        for i, a in enumerate(vals):
            for b in vals[i + 1:]:
                if near(kind, a.value, b.value):
                    finder.problem(f"{NAMES[kind]} written two ways: {a.shown} ({a.place}) and {b.shown} ({b.place}). Use the right one everywhere.")
    counts = {}
    for d in finder.details:
        counts.setdefault(d.kind, set()).add(d.value)
    if counts:
        parts = [f"{len(v)} {NAMES[k]}{'' if len(v) == 1 else 's'}" for k, v in counts.items()]
        report.ok(("found " + ", ".join(parts[:-1]) + (" and " if len(parts) > 1 else "") + parts[-1]) + " written in a valid format.")
    else:
        report.info("No UK business details found (company, VAT, ICO, charity or FCA numbers, UK phone numbers, postcodes, sort codes).")
    report.info("Format only: this checks how each detail is written and its check digits. Without internet it can't confirm them with Companies House or HMRC.")
    report.finish()


if __name__ == "__main__":
    main()
