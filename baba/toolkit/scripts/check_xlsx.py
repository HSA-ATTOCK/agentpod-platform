#!/usr/bin/env python3
"""check_xlsx.py: recalculates every formula in an Excel workbook and checks the results before you deliver it.

Usage:
  python3 check_xlsx.py FILE [--find LABEL] [--expect "LABEL=VALUE"] [--expect "LABEL@COL=VALUE"]

Checks:
  - recalculates every formula the way Excel would and lists any that give an error
    (#DIV/0!, #REF!, #VALUE!, #NAME?, #N/A, #NUM!), with the cell and the formula
  - formulas that aren't valid
  - numbers typed as text ("12"), which SUM and other formulas skip
  - a typed number in the middle of a run of formulas (usually a figure typed over a formula)
  - fullCalcOnLoad switched off, so phone and email previews may show formula cells blank
  --find LABEL       prints the calculated values in the row whose label is LABEL
  --expect L=VALUE   checks that row's figure (the last number in the row, or column COL with L@COL)
                     against the figure you worked out another way; tolerance 0.01. Repeat for more.

Example:
  python3 check_xlsx.py /mnt/session/outputs/cash-flow.xlsx --expect "Net profit=12,400" --find "Closing balance"
"""
import argparse
import contextlib
import io
import logging
import numbers
import os
import re
import sys
import warnings
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

ERRORS = {
    "#DIV/0!": "divides by zero or by an empty cell",
    "#REF!": "points at a cell or sheet that doesn't exist",
    "#VALUE!": "does maths on text",
    "#NAME?": "uses a name or function Excel doesn't know (a typo?)",
    "#N/A": "is a lookup that found nothing",
    "#NUM!": "is a calculation that can't be done",
    "#NULL!": "has a space where a comma or colon was meant",
}
REF = re.compile(r"(?<![A-Za-z0-9_.\"'])(\$?)([A-Z]{1,3})(\$?)([0-9]{1,7})(?![0-9A-Za-z_(])")
FUNC = re.compile(r"([A-Z][A-Z0-9._]*)\s*\(")
ID_WORDS = re.compile(r"\b(ids?|codes?|phone|tel|mobile|postcode|post code|zip|sku|ref|reference|account|sort code|no\.)\b|\bnumber\b(?!\s+of)", re.I)
TEXT_NUMBER = re.compile(r"^[-+]?[£$€]?\s?(\d{1,3}(,\d{3})+|\d+)(\.\d+)?%?$")
MAX_FORMULAS = 5000
MAX_LINES = 20


def col_index(letters):
    n = 0
    for ch in letters:
        n = n * 26 + ord(ch) - 64
    return n


def col_letters(n):
    s = ""
    while n:
        n, r = divmod(n - 1, 26)
        s = chr(65 + r) + s
    return s


def fmt(v):
    if isinstance(v, bool) or not isinstance(v, numbers.Number):
        return str(v)
    v = float(v)
    if v.is_integer():
        return f"{int(v):,}"
    return f"{v:,.4f}".rstrip("0").rstrip(".")


def shape(formula, row, col):
    """The formula with relative references written as offsets, so a copied-down formula has one shape."""
    def rel(m):
        cabs, cl, rabs, rw = m.groups()
        cpart = f"C{col_index(cl)}" if cabs else f"C[{col_index(cl) - col}]"
        rpart = f"R{rw}" if rabs else f"R[{int(rw) - row}]"
        return rpart + cpart
    return REF.sub(rel, formula.upper())


def shift(formula, drow, dcol):
    def move(m):
        cabs, cl, rabs, rw = m.groups()
        cl = cl if cabs else col_letters(col_index(cl) + dcol)
        rw = rw if rabs else str(int(rw) + drow)
        return f"{cabs}{cl}{rabs}{rw}"
    return REF.sub(move, formula)


def label_of(text):
    return re.sub(r"[\s:]+$", "", str(text).strip()).casefold()


MONTH_WORD = re.compile(r"\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\b", re.I)


def text_criterion(cond):
    """True for a criterion that can only mean "this text": "Bar", "M1", "T1". Numbers, dates, operators and wildcards stay with the library."""
    s = cond.strip()
    if not s or s[0] in "<>=#~" or "~" in s or re.search(r"[?*]", s) or s.upper() in ("TRUE", "FALSE") or MONTH_WORD.search(s):
        return False
    try:
        float(s.replace(",", ""))
        return False
    except ValueError:
        pass
    return not re.fullmatch(r"\d{1,4}[/.-]\d{1,2}[/.-]\d{1,4}|\d{1,2}:\d{2}(?::\d{2})?(?:\s*[ap]m)?", s, re.I)


def fix_text_criteria(formulas):
    """The formulas library turns some labels into dates ("M1", "M2" and "T1" all become 1 January 2026), so
    SUMIFS(…, "M1") matched every row. Text criteria are matched as text, case-insensitively, as Excel does."""
    import numpy as np
    from formulas import functions as F
    orig = F.__dict__.get("__xfilter")
    if orig is None or getattr(orig, "baba_text", False):
        return

    def xfilter(test_range, condition):
        if isinstance(condition, str) and text_criterion(condition):
            want = condition.strip().casefold()
            return np.vectorize(lambda v: isinstance(v, str) and v.strip().casefold() == want, otypes=[bool])(test_range["raw"])
        return orig(test_range, condition)

    xfilter.baba_text = True
    F.__dict__["__xfilter"] = xfilter


class Book:
    def __init__(self, path):
        openpyxl = c.ensure("openpyxl")
        try:
            self.wb = openpyxl.load_workbook(path)
        except Exception as e:  # not a zip, not a workbook, encrypted
            c.usage_error(f"couldn't open {path} as an Excel workbook ({type(e).__name__}: {c.short(str(e))}).")
        self.path = path
        self.sheets = [ws for ws in self.wb.worksheets]
        self.formulas = {}  # (sheet, row, col) -> formula text
        self.cells = {}  # (sheet, row, col) -> value as typed
        for ws in self.sheets:
            for row in ws.iter_rows():
                for cell in row:
                    v = cell.value
                    if v is None:
                        continue
                    key = (ws.title, cell.row, cell.column)
                    if isinstance(v, str) and v.startswith("="):
                        self.formulas[key] = v
                    elif hasattr(v, "text") and isinstance(getattr(v, "text", None), str):  # array formulas
                        self.formulas[key] = v.text if v.text.startswith("=") else "=" + v.text
                    else:
                        self.cells[key] = v
        self.values = {}  # (sheet, row, col) -> recalculated value
        self.recalculated = False
        self._saved = None  # the results Excel saved with the file, read only when the formulas weren't recalculated here

    def full_calc_on_load(self):
        try:
            with zipfile.ZipFile(self.path) as z:
                xml = z.read("xl/workbook.xml").decode("utf-8", "replace")
        except Exception:
            return False
        m = re.search(r"<(?:\w+:)?calcPr\b[^>]*>", xml)
        return bool(m and re.search(r'fullCalcOnLoad="(1|true)"', m.group(0)))

    def recalc(self):
        formulas = c.ensure("formulas")
        fix_text_criteria(formulas)
        logging.disable(logging.CRITICAL)
        by_upper = {ws.title.upper().replace("'", "''"): ws.title for ws in self.sheets}
        with warnings.catch_warnings(), contextlib.redirect_stderr(io.StringIO()), contextlib.redirect_stdout(io.StringIO()):
            warnings.simplefilter("ignore")
            solution = formulas.ExcelModel().loads(self.path).finish().calculate()
        key_re = re.compile(r"^'\[[^\]]+\](.+)'!\$?([A-Z]{1,3})\$?([0-9]+)$")
        for key, v in solution.items():
            m = key_re.match(str(key))
            if not m or m.group(1) not in by_upper:
                continue
            val = v.value[0][0] if hasattr(v, "value") else v
            self.values[(by_upper[m.group(1)], int(m.group(3)), col_index(m.group(2)))] = val
        self.recalculated = True
        return formulas.get_functions()

    def value(self, key):
        if key in self.formulas:
            return self.values.get(key) if self.recalculated else self.saved(key)
        return self.cells.get(key)

    def saved(self, key):
        if self._saved is None:
            try:
                self._saved = c.ensure("openpyxl").load_workbook(self.path, data_only=True)
            except Exception:
                self._saved = False
        if not self._saved:
            return None
        sheet, row, col = key
        v = self._saved[sheet].cell(row=row, column=col).value
        return None if isinstance(v, str) and not v.strip() else v

    def unchecked(self, keys):
        """Formula cells with no result to read: not recalculated here and none saved in the file."""
        return [k for k in keys if k in self.formulas and not self.recalculated and self.value(k) is None]


def where(key):
    sheet, row, col = key
    return f"{sheet}!{col_letters(col)}{row}"


def check_valid(book, report):
    formulas = c.ensure("formulas")
    parser = formulas.Parser()
    bad = []
    for key, f in book.formulas.items():
        try:
            parser.ast(f)
        except Exception:
            bad.append(key)
    for key in bad[:MAX_LINES]:
        report.problem(f"{where(key)} isn't a valid formula: {c.short(book.formulas[key])}")
    if len(bad) > MAX_LINES:
        report.more(len(bad) - MAX_LINES, f"…and {len(bad) - MAX_LINES} more formulas that aren't valid.", problem=True)
    return bad


def check_errors(book, report, known):
    known = set(known)
    errors, unknown = [], []
    for key, f in book.formulas.items():
        v = book.values.get(key)
        if str(v) not in ERRORS:
            continue
        names = {n.replace("_XLFN.", "").replace("_XLWS.", "") for n in FUNC.findall(f.upper())}
        missing = sorted(n for n in names if n not in known and f"_XLFN.{n}" not in known)
        (unknown if missing else errors).append((key, str(v), missing))
    for key, err, _ in errors[:MAX_LINES]:
        report.problem(f"{where(key)} gives {err}: it {ERRORS[err]} ({c.short(book.formulas[key])}).")
    if len(errors) > MAX_LINES:
        report.more(len(errors) - MAX_LINES, f"…and {len(errors) - MAX_LINES} more formulas that give an error.", problem=True)
    for key, err, missing in unknown[:MAX_LINES]:
        report.check(f"{where(key)} uses {', '.join(missing)}, which this checker can't calculate. If it's a real Excel function, check that cell's figure another way (pandas or by hand); if it's a typo, Excel will show {err}.")
    return errors


def check_text_numbers(book, report):
    found = []
    for key, v in book.cells.items():
        if not isinstance(v, str):
            continue
        s = v.strip()
        if not TEXT_NUMBER.match(s):
            continue
        digits = re.sub(r"\D", "", s)
        if s.startswith(("0", "+")) and len(digits) > 1 and not s.startswith(("0.", "0,")):
            continue  # an ID or phone number with a leading zero or +
        if len(digits) >= 9 and not re.search(r"[.,£$€%]", s):
            continue  # a long code, not an amount
        if re.fullmatch(r"(19|20)\d\d", s):
            continue  # a year used as a label
        sheet, row, col = key
        ws = book.wb[sheet]
        if ws.cell(row=row, column=col).number_format == "@":
            continue  # deliberately formatted as text
        if row == ws.min_row:
            continue  # a header
        header = book.cells.get((sheet, ws.min_row, col))
        row_label = next((book.cells[(sheet, row, x)] for x in range(1, col) if isinstance(book.cells.get((sheet, row, x)), str)), "")
        if ID_WORDS.search(str(header or "")) or ID_WORDS.search(str(row_label)):
            continue
        found.append((key, s))
    if found:
        sample = ", ".join(f'{where(k)} "{s}"' for k, s in found[:5]) + (", …" if len(found) > 5 else "")
        n = len(found)
        report.problem(f"{n} number{'' if n == 1 else 's'} stored as text ({sample}): SUM and other formulas skip text, so totals come out wrong. Write them as numbers.")


def check_pattern(book, report):
    hits = []
    for key, v in book.cells.items():
        if isinstance(v, bool) or not isinstance(v, numbers.Number):
            continue
        sheet, row, col = key
        for (a, b, step) in (((sheet, row - 1, col), (sheet, row + 1, col), (1, 0)), ((sheet, row, col - 1), (sheet, row, col + 1), (0, 1))):
            fa, fb = book.formulas.get(a), book.formulas.get(b)
            if fa and fb and shape(fa, a[1], a[2]) == shape(fb, b[1], b[2]):
                hits.append((key, v, fa, fb, shift(fa, *step), "above" if step == (1, 0) else "to the left", "below" if step == (1, 0) else "to the right"))
                break
    for key, v, fa, fb, guess, side_a, side_b in hits[:10]:
        report.check(f"{where(key)} is a typed number ({fmt(v)}) between formulas ({c.short(fa, 30)} {side_a}, {c.short(fb, 30)} {side_b}): it breaks the pattern. Should it be {c.short(guess, 40)}?")
    if len(hits) > 10:
        report.more(len(hits) - 10, f"…and {len(hits) - 10} more typed numbers that break a run of formulas.")


def find_row(book, label):
    want = label_of(label)
    exact, partial = [], []
    for ws in book.sheets:
        for (sheet, row, col), v in sorted(book.cells.items(), key=lambda kv: (kv[0][1], kv[0][2])):
            if sheet != ws.title or not isinstance(v, str):
                continue
            have = label_of(v)
            if have == want:
                exact.append((sheet, row, col))
            elif want in have:
                partial.append((sheet, row, col))
    if exact:
        return exact[0]
    return partial[0] if len(partial) == 1 else None


def row_values(book, at):
    sheet, row, col = at
    ws = book.wb[sheet]
    out = []
    for x in range(col + 1, ws.max_column + 1):
        key = (sheet, row, x)
        if key in book.formulas or key in book.cells:
            out.append((key, book.value(key)))
    return out


def heading(book, key):
    """The nearest text above a cell in its column: the column heading, even below a title block."""
    sheet, row, col = key
    for r in range(row - 1, max(book.wb[sheet].min_row, row - 40) - 1, -1):
        h = book.cells.get((sheet, r, col))
        if isinstance(h, str) and h.strip():
            return f" ({c.short(h, 20)})"
    return ""


def do_find(book, report, label):
    at = find_row(book, label)
    if not at:
        report.info(f"FOUND: no row named {label}.")
        return
    vals = row_values(book, at)
    shown = " · ".join(f"{where(k).split('!')[1]}{heading(book, k)} {fmt(v) if v is not None else '(blank)'}" for k, v in vals) or "(nothing to the right of the label)"
    note = " (formula results as saved in the file: not recalculated here)" if not book.recalculated and any(k in book.formulas for k, _ in vals) else ""
    report.info(f"FOUND: {at[0]} row {at[1]}, {book.cells[at]}: {shown}{note}")


def parse_number(s):
    t = s.strip().replace(",", "").replace("£", "").replace("$", "").replace("€", "").strip()
    pct = t.endswith("%")
    try:
        n = float(t.rstrip("%"))
    except ValueError:
        return None
    return n / 100 if pct else n


def do_expect(book, report, spec):
    label, sep, want_s = spec.rpartition("=")
    want = parse_number(want_s)
    if not sep or not label.strip() or want is None:
        c.usage_error(f'--expect needs LABEL=NUMBER or LABEL@COLUMN=NUMBER, e.g. --expect "Net profit=12,400" (got {spec!r}).')
    column = None
    m = re.match(r"^(.*?)@([A-Za-z]{1,3})$", label.strip())
    if m:
        label, column = m.group(1), col_index(m.group(2).upper())
    label = label.strip()
    at = find_row(book, label)
    if not at:
        report.problem(f"couldn't find a row named {label} (looked for that label on every sheet), so its figure wasn't checked.")
        return
    unread = (f"the {label} row ({at[0]} row {at[1]}) has formulas that weren't recalculated here, and the file has no saved results, "
              f"so {label} wasn't checked. Check it another way (open it in LibreOffice or Excel and read the row).")
    if column:
        key = (at[0], at[1], column)
        got = book.value(key)
        if book.unchecked([key]):
            report.check(unread)
            return
    else:
        vals = row_values(book, at)
        nums = [(k, v) for k, v in vals if isinstance(v, numbers.Number) and not isinstance(v, bool)]
        if not nums:
            (report.check(unread) if book.unchecked([k for k, _ in vals]) else report.problem(f"the {label} row ({at[0]} row {at[1]}) has no numbers in it."))
            return
        key, got = nums[-1]
    note = " (the result saved in the file: not recalculated here)" if key in book.formulas and not book.recalculated else ""
    if not isinstance(got, numbers.Number) or isinstance(got, bool):
        report.problem(f"{label} is {fmt(got) if got is not None else 'blank'} ({where(key)}){note}, expected {fmt(want)}.")
    elif abs(float(got) - want) <= 0.01:
        report.ok(f"{label} is {fmt(got)} ({where(key)}){note}, as expected.")
    else:
        report.problem(f"{label} is {fmt(got)}, expected {fmt(want)} ({where(key)}){note}. Find which figure is off before you deliver.")


def main():
    ap = argparse.ArgumentParser(prog="check_xlsx.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--find", action="append", default=[], help="print the calculated values in the row with this label")
    ap.add_argument("--expect", action="append", default=[], help='"LABEL=VALUE" or "LABEL@COL=VALUE": check a figure (tolerance 0.01)')
    args = ap.parse_args()
    path = c.need_file(args.file)
    ext = os.path.splitext(path)[1].lower()
    if ext == ".xls":
        c.usage_error(f"{path} is an old .xls file. Save it as .xlsx first (soffice --headless --convert-to xlsx FILE).")
    if ext in (".csv", ".tsv"):
        c.usage_error("this is a CSV file: use check_csv.py for it.")
    book = Book(path)
    report = c.Report()

    n = len(book.formulas)
    if not n:
        report.info("This workbook has no formulas, so there's nothing to recalculate.")
    else:
        if not book.full_calc_on_load():
            report.check("fullCalcOnLoad is off, so phone and email previews may show formula cells blank or out of date. Before saving: wb.calculation.fullCalcOnLoad = True")
        bad = check_valid(book, report)
        if n > MAX_FORMULAS:
            report.check(f"{n:,} formulas is too many to recalculate here. Spot-check the key rows with --find and --expect.")
        elif bad:
            report.info("The formulas weren't recalculated because some aren't valid. Fix those first, then run this again.")
        else:
            try:
                known = book.recalc()
            except Exception as e:
                report.check(f"couldn't recalculate this workbook ({type(e).__name__}: {c.short(str(e))}). The other checks still ran; check the key figures another way.")
            else:
                if not check_errors(book, report, known):
                    report.ok(f"recalculated {n:,} formula{'' if n == 1 else 's'}: none gives an error.")
        check_pattern(book, report)
    check_text_numbers(book, report)
    for label in args.find:
        do_find(book, report, label)
    for spec in args.expect:
        do_expect(book, report, spec)
    report.finish()


if __name__ == "__main__":
    main()
