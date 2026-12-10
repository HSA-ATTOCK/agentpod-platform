#!/usr/bin/env python3
"""check_numbers.py: checks the figures in a report against the data behind them.

Usage:
  python3 check_numbers.py REPORT [REPORT ...] --data FILE [FILE ...] [--tolerance 0.5%]

REPORT: Word, PDF, PowerPoint, Markdown, text, HTML or a site folder. DATA: Excel (every number,
with formulas recalculated the way Excel would), CSV (every number, plus each row's and column's
total) or JSON; text, Word and PDF files work too.

It reads every figure in the report (amounts, percentages, and other numbers of 10 or more; not
years, dates, times, phone numbers, page, table or list numbers) and looks for each one in the
data at the precision it's written: £11.5k matches 11,492.30, 12% matches 0.12, £8,510 matches
8,509.60.

  - A figure that isn't in the data is a CHECK: correct it, or add the working to the data, so
    every figure in the report can be traced back.
  - The same label with two different figures ("Net profit £8,510" in one place, "Net profit
    £8,150" in another), in one report or across several, is a PROBLEM. A label is the words
    just before the figure; figures for different periods ("in January", "monthly") are kept apart.
  --tolerance 0.5%   also accept a figure within 0.5% of a data value (for loosely rounded reports)

Figures in a sentence marked [TO CONFIRM], and placeholders like [PRICE], are skipped.

Example:
  python3 check_numbers.py /mnt/session/outputs/summary.docx /mnt/session/outputs/summary.pdf --data /mnt/session/outputs/cash-flow.xlsx
"""
import argparse
import bisect
import json
import numbers
import os
import re
import sys
from collections import namedtuple
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402
import check_xlsx as cx  # noqa: E402

MAX_LINES = 40
SCALE = {"": 1.0, "k": 1e3, "m": 1e6, "bn": 1e9}
SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")  # "£4.50" isn't the end of a sentence
# Numbers that aren't figures: list numbers, page, table and section references.
LIST_NUMBER = re.compile(r"^\s*\d{1,3}[.)](?=\s)", re.M)  # "12. Review…": blanked before the text is split into sentences
SKIP = [
    re.compile(r"\b(?:pages?|pp?\.)\s*\d+(?:\s*(?:-|–|to|of)\s*\d+)?", re.I),
    re.compile(r"\b(?:tables?|figures?|fig\.|sections?|chapters?|appendix|steps?|slides?|items?|rows?|columns?|lines?|questions?|notes?|no\.|version|v)\s*#?\d+(?:\.\d+)*\b", re.I),
    re.compile(r"#\d+"),
]
PLAIN = re.compile(r"\(?\s*[-+−]?\s*[£$€]?\s*(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?\s*%?\s*\)?")
CUT = re.compile(r"[,;!?|\n]|\.\s|\s[-–—]\s|\b(?:and|but|while|whereas|versus|vs|compared)\b", re.I)
WORD = re.compile(r"[A-Za-z][A-Za-z0-9'’&-]*")
FILLER = set("""a an the of to at in on for by from with and or was were is are be been being has have had made makes
earned generated achieved delivered recorded reported posted saw came stood totalled totaled reached amounted equalled
equaled equals about around approximately roughly nearly almost over under just only some our your their its this that
these those we you they it which up down rose fell grew increased decreased dropped climbed went than as total's
gave gives give brought brings bring now currently still also so then there here""".split())
MONTHS = {m[:3]: m for m in "january february march april may june july august september october november december".split()}
MONTHS["sept"] = "september"
PERIOD_WORDS = {"monthly": "month", "month": "month", "months": "month", "weekly": "week", "week": "week", "weeks": "week",
                "daily": "day", "day": "day", "days": "day", "quarterly": "quarter", "quarter": "quarter",
                "ytd": "ytd", "q1": "q1", "q2": "q2", "q3": "q3", "q4": "q4", "h1": "h1", "h2": "h2"}
YEARISH = re.compile(r"^(?:fy)?\d{2,4}$|^(?:19|20)\d\d$")

Fig = namedtuple("Fig", "num place sentence label shown period")


def half_step(num, tol=0.0):
    """How far a value can be from the figure and still match it, from the precision it's written at."""
    step = 10 ** -num.decimals * SCALE.get(num.scale, 1.0)
    return max(step / 2 * (1 + 1e-9) + 1e-9, abs(num.value) * tol)


def words_of(text):
    return [w.replace("’", "'") for w in WORD.findall(text)]


def period_of(words, raw):
    out = set(re.findall(r"\b(?:19|20)\d\d\b", raw))
    low = [w.lower() for w in words]
    for i, w in enumerate(low):
        if w[:3] in MONTHS and (w in MONTHS or w in MONTHS.values() or w == "sept"):
            out.add(MONTHS[w[:3]])
        elif w in PERIOD_WORDS:
            out.add(PERIOD_WORDS[w])
        elif w.startswith("fy") and YEARISH.match(w):
            out.add(w)
        elif w in ("last", "previous", "prior") and i + 1 < len(low) and low[i + 1].rstrip("'s") in ("year", "month", "week", "quarter"):
            out.add("last-" + low[i + 1].rstrip("'s"))
    return out


def is_period(w):
    w = w.lower()
    return (w[:3] in MONTHS and (w in MONTHS or w in MONTHS.values() or w == "sept")) or w in PERIOD_WORDS or bool(YEARISH.match(w)) \
        or w in ("last", "previous", "prior")


def label_and_period(sentence, start, end, prev_end, next_start):
    """The 2-4 words before a figure (its label) and any period named around it ("in January", "monthly")."""
    before = CUT.split(sentence[prev_end:start])[-1]
    if ":" in before:
        head, tail = before.rsplit(":", 1)
        before = tail if words_of(tail) else head
    after = CUT.split(sentence[end:next_start])[0]
    words = words_of(before)
    period = period_of(words, before) | period_of(words_of(after), after)
    kept = [w for w in words if w.lower() not in FILLER and not is_period(w)][-4:]
    if len(kept) < 2:
        return None, None, period
    return " ".join(w.lower() for w in kept), " ".join(kept), period


def figures_in(where, text):
    out = []
    text = LIST_NUMBER.sub(lambda m: " " * len(m.group(0)), text)
    for sent in SENTENCE_END.split(text):
        if not sent.strip() or c.TO_CONFIRM.search(sent):
            continue
        sent = c.strip_placeholders(sent)
        masked = sent
        for rx in SKIP:
            masked = rx.sub(lambda m: " " * len(m.group(0)), masked)
        nums = [n for n in c.find_numbers(masked) if n.unit or n.scale or n.value >= 10]

        def end_of(n):  # the match can start with a space before the number
            return n.start + len(masked[n.start:]) - len(masked[n.start:].lstrip()) + len(n.raw)

        for i, n in enumerate(nums):
            prev_end = end_of(nums[i - 1]) if i else 0
            next_start = nums[i + 1].start if i + 1 < len(nums) else len(sent)
            label, shown, period = label_and_period(sent, n.start, end_of(n), prev_end, next_start)
            out.append(Fig(n, where, sent.strip(), label, shown, frozenset(period)))
    return out


def cell_numbers(v):
    if isinstance(v, bool):
        return []
    if isinstance(v, numbers.Number):
        return [float(v)]
    if isinstance(v, str) and v.strip():
        s = v.strip()
        if PLAIN.fullmatch(s) and re.search(r"\d", s):
            return [float(re.sub(r"[^\d.]", "", s))]
        return [n.value for n in c.find_numbers(s)]
    return []


def cached_values(path):
    """The values Excel saved for formula cells (none if the file was written by openpyxl)."""
    try:
        import openpyxl
        wb = openpyxl.load_workbook(path, data_only=True, read_only=True)
        vals = [cell for ws in wb.worksheets for row in ws.iter_rows(values_only=True) for cell in row if isinstance(cell, numbers.Number)]
        wb.close()
        return vals
    except Exception:
        return []


def load_xlsx(path, report):
    book = cx.Book(path)
    vals = [x for v in book.cells.values() for x in cell_numbers(v)]
    n = len(book.formulas)
    if not n:
        return vals, ""
    why = ""
    if n > cx.MAX_FORMULAS:
        why = f"{n:,} formulas is too many to recalculate here"
    else:
        try:
            book.recalc()
        except Exception as e:
            why = f"{type(e).__name__}: {c.short(str(e))}"
    if not why:
        vals += [float(v) for k in book.formulas if isinstance(v := book.values.get(k), numbers.Number) and not isinstance(v, bool)]
        return vals, f"{n:,} formulas recalculated"
    cached = cached_values(path)
    if cached:
        report.info(f"Couldn't recalculate {Path(path).name} ({why}), so I used the values Excel last saved for its formulas.")
        return vals + [float(v) for v in cached], "formula values as last saved"
    report.check(f"couldn't recalculate {Path(path).name} ({why}), so figures that come from its formulas can't be checked here. Fix the workbook (check_xlsx.py says what's wrong), then run this again.")
    return vals, "formulas not recalculated"


def csv_numbers(p):
    """Every number in a CSV, whatever its header (accounts exports start with a title line), plus
    each row's and each column's total: the figures a report most often quotes."""
    import csv
    import io
    raw = p.read_bytes()
    try:
        text = raw.decode("utf-8-sig")
    except UnicodeDecodeError:
        text = raw.decode("cp1252")
    try:
        dialect = csv.Sniffer().sniff(text[:4096], delimiters=",;\t")
    except csv.Error:
        dialect = csv.excel
    grid = list(csv.reader(io.StringIO(text, newline=""), dialect=dialect))
    vals = [x for row in grid for cell in row for x in cell_numbers(cell)]

    def amount(cell):
        s = cell.strip()
        return float(re.sub(r"[^\d.-]", "", s)) if PLAIN.fullmatch(s) and re.search(r"\d", s) else None

    amounts = [[amount(cell) for cell in row] for row in grid]
    totals = [sum(x for x in row if x is not None) for row in amounts if sum(x is not None for x in row) >= 2]
    width = max((len(row) for row in amounts), default=0)
    for col in range(width):
        column = [row[col] for row in amounts if col < len(row) and row[col] is not None]
        if len(column) >= 2:
            totals.append(sum(column))
    return vals + totals, "with row and column totals" if totals else ""


def load_data(path, report):
    p = Path(c.need_file(path))
    ext = p.suffix.lower()
    try:
        if ext in (".xlsx", ".xlsm"):
            return load_xlsx(str(p), report)
        if ext in (".csv", ".tsv"):
            return csv_numbers(p)
        if ext == ".json":
            vals = []

            def walk(node):
                if isinstance(node, dict):
                    for v in node.values():
                        walk(v)
                elif isinstance(node, list):
                    for v in node:
                        walk(v)
                else:
                    vals.extend(cell_numbers(node))

            walk(json.loads(p.read_text(encoding="utf-8-sig")))
            return vals, ""
        return [n.value for _, t in c.extract_text(p) for n in c.find_numbers(t)], ""
    except ValueError as e:
        c.usage_error(f"{path}: {e}")
    except (json.JSONDecodeError, UnicodeDecodeError) as e:
        c.usage_error(f"couldn't read {path} ({type(e).__name__}).")


def in_data(num, index, tol):
    v, h = abs(num.value), half_step(num, tol)
    ranges = [(v - h, v + h)] + ([((v - h) / 100, (v + h) / 100)] if num.unit == "%" else [])
    for lo, hi in ranges:
        i = bisect.bisect_left(index, lo)
        if i < len(index) and index[i] <= hi:
            return True
    return False


def agree(a, b):
    return abs(abs(a.value) - abs(b.value)) <= max(half_step(a), half_step(b))


def parse_tolerance(s):
    m = re.fullmatch(r"\s*(\d+(?:\.\d+)?)\s*%\s*", s or "")
    if not m:
        c.usage_error(f'--tolerance must be a percentage such as 0.5% (got "{s}").')
    return float(m.group(1)) / 100


def read_reports(paths):
    figs = []
    for path in paths:
        p = Path(c.need_file(path))
        pairs = c.text_or_exit(str(p))
        name = p.name
        for where, text in pairs:
            place = f"{name}/{where}" if p.is_dir() else f"{name} {where}"
            figs += figures_in(place, text)
    return figs


def check_found(figs, index, tol, report):
    missing = {}
    for f in figs:
        if not in_data(f.num, index, tol):
            missing.setdefault(f.num.raw, []).append(f)
    for raw, fs in list(missing.items())[:MAX_LINES]:
        more = f" and {len(fs) - 1} more place{'' if len(fs) == 2 else 's'}" if len(fs) > 1 else ""
        report.check(f"{raw} isn't in the data ({fs[0].place}{more}: {c.short(fs[0].sentence, 110)})")
    if len(missing) > MAX_LINES:
        report.more(len(missing) - MAX_LINES, f"…and {len(missing) - MAX_LINES} more figures that aren't in the data.")
    return missing


def check_labels(figs, report):
    groups = {}
    for f in figs:
        if f.label:
            groups.setdefault((f.label, f.num.unit == "%", f.period), []).append(f)
    clashes = 0
    for (_, _, _), fs in groups.items():
        first = fs[0]
        other = [f for f in fs[1:] if not agree(first.num, f.num)]
        seen, listed = set(), []
        for f in other:
            if f.num.raw not in seen:
                seen.add(f.num.raw)
                listed.append(f"{f.num.raw} ({f.place})")
        if listed:
            clashes += 1
            shown = first.shown[0].upper() + first.shown[1:]
            report.problem(f"“{shown}” is {first.num.raw} ({first.place}) but {' and '.join(listed)}. Use one figure everywhere, or say what each one covers.")
    return clashes, sum(len(fs) for fs in groups.values() if len(fs) > 1)


def main():
    ap = argparse.ArgumentParser(prog="check_numbers.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("reports", nargs="+")
    ap.add_argument("--data", nargs="+", help="the workbook, CSV or JSON the figures come from")
    ap.add_argument("--tolerance", help="also accept a figure within this percentage of a data value, e.g. 0.5%%")
    args = ap.parse_args()
    if not args.data:
        c.usage_error("give the data the figures come from with --data FILE (the workbook, CSV or JSON).")
    tol = parse_tolerance(args.tolerance) if args.tolerance is not None else 0.0
    figs = read_reports(args.reports)
    report = c.Report()
    values, notes = [], []
    for d in args.data:
        vals, note = load_data(d, report)
        values += vals
        notes.append(f"{len(vals):,} from {Path(d).name}" + (f" ({note})" if note else ""))
    index = sorted(abs(v) for v in values)
    report.info(f"Data: {len(index):,} numbers: " + "; ".join(notes) + ".")
    if not figs:
        report.info("No figures found in the report (years, dates, phone, page and list numbers are skipped).")
        report.finish()
    clashes, labelled = check_labels(figs, report)
    missing = check_found(figs, index, tol, report)
    if missing:
        n = sum(len(v) for v in missing.values())
        report.info(f"{n} of {len(figs)} figures aren't in the data. Correct each one, or add the working to the data so it can be traced. "
                    "Figures are matched at the precision written (£11.5k = 11,450 to 11,550; 12% = 0.12)" + (f", or within {args.tolerance}" if tol else "") + ".")
    else:
        report.ok(f"{len(figs)} figure{'' if len(figs) == 1 else 's'} checked; all are in the data.")
    if labelled and not clashes:
        report.ok(f"{labelled} figures share a label with another, and they agree.")
    report.finish()


if __name__ == "__main__":
    main()
