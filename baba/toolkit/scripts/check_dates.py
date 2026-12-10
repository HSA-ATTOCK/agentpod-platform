#!/usr/bin/env python3
"""check_dates.py: checks the dates in a file, or works out a date, using UK bank holidays.

Usage:
  python3 check_dates.py FILE [--today YYYY-MM-DD] [--us] [--region R]
  python3 check_dates.py --working-days N --from YYYY-MM-DD [--region R]
  python3 check_dates.py --add-days N --from YYYY-MM-DD [--region R]
  python3 check_dates.py --month YYYY-MM [--region R]

Regions: england (default), scotland, wales, northern-ireland.

Checks in a file (text, Markdown, CSV, Word, PDF, HTML):
  - a weekday that doesn't match its date ("Monday 15 December 2026" is a Tuesday), including a
    CSV's Day column against its Date column
  - dates that don't exist (31 April)
  - dates on a bank holiday or a weekend, in the past, or between 20 December and 2 January
Dates are read day-month (UK); --us reads 12/15/2026 as month-day. A date without a year is
taken as the coming one.
--working-days gives the date N working days on (negative for before), skipping weekends and bank
holidays and listing what it skipped. --add-days counts calendar days. --month prints a calendar.

Example:
  python3 check_dates.py /mnt/session/outputs/content-calendar.csv
  python3 check_dates.py --working-days 5 --from 2026-12-18 --region scotland
"""
import argparse
import calendar
import os
import re
import sys
from datetime import date, datetime, timedelta

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

REGIONS = {"england": "ENG", "scotland": "SCT", "wales": "WLS", "northern-ireland": "NIR"}
DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
MONTHS = {m.lower()[:3]: i for i, m in enumerate(calendar.month_name) if m}
WD = r"(?:(?P<wd>mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\.?,?\s+(?:the\s+)?)?"
MON = r"(?P<mon>jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
PATTERNS = [
    ("iso", re.compile(rf"\b{WD}(?P<y>\d{{4}})-(?P<m>\d{{1,2}})-(?P<d>\d{{1,2}})\b", re.I)),
    ("dm", re.compile(rf"\b{WD}(?P<d>\d{{1,2}})(?:st|nd|rd|th)?(?:\s+of)?\s+{MON}\.?(?:,?\s+(?P<y>\d{{4}}))?\b", re.I)),
    ("md", re.compile(rf"\b{WD}{MON}\.?\s+(?P<d>\d{{1,2}})(?:st|nd|rd|th)?(?:,?\s+(?P<y>\d{{4}}))?\b", re.I)),
    ("num", re.compile(rf"\b{WD}(?P<a>\d{{1,2}})[/.-](?P<b>\d{{1,2}})[/.-](?P<y>\d{{4}}|\d{{2}})\b", re.I)),
]


def long(d, year=True):
    return f"{DAYS[d.weekday()]} {d.day} {calendar.month_name[d.month]}" + (f" {d.year}" if year else "")


def plain(d):
    return f"{d.day} {calendar.month_name[d.month]} {d.year}"


def parse_day(s, flag):
    for f in ("%Y-%m-%d", "%d/%m/%Y"):
        try:
            return datetime.strptime(s.strip(), f).date()
        except ValueError:
            pass
    c.usage_error(f"{flag} must be a date like 2026-12-23 (got {s!r}).")


def bank_holidays(region):
    if region not in REGIONS:
        c.usage_error(f"--region must be one of: {', '.join(REGIONS)} (got {region!r}).")
    hol = c.ensure("holidays")
    return hol.country_holidays("GB", subdiv=REGIONS[region]), f"bank holidays from holidays {hol.__version__}, {region.replace('-', ' ').title()}"
# "1 Jan–30 Nov 2026", "1 December to 31 January 2027": the end's year belongs to the start too.
_WD_ANY = WD.replace("(?P<wd>", "(?:")
RANGE_END = re.compile(rf"\s*(?:–|—|-|to|until|till|through)\s*{_WD_ANY}(?:\d{{1,2}}(?:st|nd|rd|th)?(?:\s+of)?\s+{MON.replace('(?P<mon>', '(?P<m1>')}\.?"
                       rf"|{MON.replace('(?P<mon>', '(?P<m2>')}\.?\s+\d{{1,2}}(?:st|nd|rd|th)?),?\s+(?P<ry>\d{{4}})\b", re.I)

# "Tuesday 15, Thursday 17 and Thursday 24 December": the days before the last one share its month and year.
LIST_BEFORE = re.compile(rf"(?:{_WD_ANY}\d{{1,2}}(?:st|nd|rd|th)?(?:\s*,\s*(?:and\s+)?|\s+and\s+|\s*&\s*))+$", re.I)
LIST_ITEM = re.compile(rf"{WD}(?P<d>\d{{1,2}})(?:st|nd|rd|th)?", re.I)
COUNTING = re.compile(r"\b(?:days?|steps?|weeks?|months?|no\.?|numbers?|items?|pages?|tables?|rows?|lines?|versions?|chapters?|"
                      r"sections?|clauses?|parts?|phases?|stages?|rounds?|points?|levels?)\s*$", re.I)


def list_before(text, start, anchor_wd):
    """(match of each day, its offset) in a list of days that ends at a dated day starting at `start`.
    The days must look like the dated one (all with a weekday or all without) and not follow a counting
    word: in "day 0, Tuesday 12 January" the 0 is a step number."""
    lo = max(0, start - 200)
    m = LIST_BEFORE.search(text[lo:start])
    if not m or COUNTING.search(text[lo:lo + m.start()]):
        return []
    items = [(it, lo + m.start() + it.start()) for it in LIST_ITEM.finditer(m.group(0))]
    if any(bool(it.group("wd")) != bool(anchor_wd) for it, _ in items):
        return []
    return items


def range_year(text, end, mo):
    """The year of a yearless date that starts a range ending in a dated day, or None."""
    m = RANGE_END.match(text, end)
    if not m:
        return None
    end_mo = MONTHS[(m.group("m1") or m.group("m2")).lower()[:3]]
    return int(m.group("ry")) - (1 if mo > end_mo else 0)


def weekday_name(wd):
    return DAYS[[x[:3] for x in DAYS].index(wd[:3].title())] if wd else None


def find_dates(text, today, us):
    """(date or None, weekday given or None, raw text, start) for each date in the text."""
    found, taken = [], []
    for kind, rx in PATTERNS:
        for m in rx.finditer(text):
            if any(m.start() < e and s < m.end() for s, e in taken):
                continue
            g = m.groupdict()
            if kind in ("dm", "md") and g["mon"] == "may" and not g.get("y"):
                continue  # "may" the verb
            try:
                if kind == "iso":
                    y, mo, d = int(g["y"]), int(g["m"]), int(g["d"])
                elif kind == "num":
                    a, b = int(g["a"]), int(g["b"])
                    d, mo = (b, a) if us else (a, b)
                    y = int(g["y"]) + (2000 if len(g["y"]) == 2 else 0)
                    if not (1 <= mo <= 12 and 1 <= d <= 31):
                        continue
                else:
                    mo, d = MONTHS[g["mon"].lower()[:3]], int(g["d"])
                    y = int(g["y"]) if g.get("y") else None
                    if not 1 <= d <= 31:
                        continue
                if y is None and kind in ("dm", "md"):
                    y = range_year(text, m.end(), mo)
                if y is None:
                    y = today.year
                    try:
                        if date(y, mo, d) < today - timedelta(days=60):
                            y += 1
                    except ValueError:
                        pass
                when = date(y, mo, d)
            except ValueError:
                if kind == "num":
                    continue
                found.append((None, None, m.group(0).strip(), m.start()))
                taken.append(m.span())
                continue
            wd = g.get("wd")
            found.append((when, weekday_name(wd), m.group(0).strip(), m.start()))
            taken.append(m.span())
            if kind == "dm":
                for it, at in list_before(text, m.start(), wd):
                    if any(at < e and s < at + len(it.group(0)) for s, e in taken):
                        continue
                    try:
                        found.append((date(when.year, when.month, int(it.group("d"))), weekday_name(it.group("wd")),
                                      f"{it.group(0).strip()} {calendar.month_name[when.month]}", at))
                    except ValueError:
                        found.append((None, None, f"{it.group(0).strip()} {calendar.month_name[when.month]}", at))
                    taken.append((at, at + len(it.group(0))))
    return found


def date_column(headers, rows, day_col, today, us):
    """The column a Day column describes: one called Date (or Post date, Publish date...), else the first that holds dates."""
    names = [h for h in headers if h != day_col]
    named = [h for h in names if re.fullmatch(r"(?:(?:post|posting|publish|send|event|start)\s+)?date", h.strip().lower())]
    if named:
        return named[0]
    return next((h for h in names if any(len(find_dates((r.get(h) or "").strip(), today, us)) == 1 for r in rows[:20])), None)


def scan(path, today, us):
    """(where, date, weekday given, raw) for every date in the file."""
    out = []
    if path.lower().endswith((".csv", ".tsv")):
        headers, rows = c.read_csv_rows(path)
        day_col = next((h for h in headers if h.strip().lower() in ("day", "weekday", "day of week")), None)
        date_col = day_col and date_column(headers, rows, day_col, today, us)  # the Day column goes with one date column, not "Draft due"
        for i, r in enumerate(rows, start=2):
            for h in headers:
                v = (r.get(h) or "").strip()
                if not v or h == day_col:
                    continue
                day = (r.get(day_col) or "").strip() if h == date_col else ""
                dates = find_dates(v, today, us)
                if day and len(dates) == 1 and dates[0][1] is None and re.fullmatch(r"[A-Za-z]{3,9}\.?", day):
                    dates = find_dates(f"{day} {v}", today, us)
                for when, wd, raw, _ in dates:
                    out.append((f"row {i}, {h}", when, wd, raw))
        return out
    try:
        pairs = c.extract_text(path)
    except ValueError as e:
        c.usage_error(str(e))
    for where, text in pairs:
        for when, wd, raw, _ in find_dates(text, today, us):
            out.append((where, when, wd, raw))
    return out


def check_file(report, path, today, us, region):
    hol, source = bank_holidays(region)
    found = scan(c.need_file(path), today, us)
    if not found:
        report.info("No dates found.")
        return
    wrong = 0
    weekend, past, season, holiday = {}, {}, {}, {}
    for where, when, wd, raw in found:
        if when is None:
            report.problem(f"{raw!r} isn't a real date ({where}).")
            wrong += 1
            continue
        if wd and wd != DAYS[when.weekday()]:
            report.problem(f"{plain(when)} is a {DAYS[when.weekday()]}, not a {wd} ({where}: {raw}).")
            wrong += 1
        if when in hol:
            holiday.setdefault(when, where)
        else:
            if when.weekday() >= 5:
                weekend.setdefault(when, where)
            if (when.month == 12 and when.day >= 20) or (when.month == 1 and when.day <= 2):
                season.setdefault(when, where)  # a Saturday in the Christmas period is still in it
        if when < today:
            past.setdefault(when, where)
    for when, where in sorted(holiday.items()):
        report.check(f"{holiday_note(hol, when, region)} ({where}). A bank holiday is fine for a post, not for a delivery, deadline or opening time unless the business says so.")
    if weekend:
        report.check(f"{len(weekend)} date{'s fall' if len(weekend) > 1 else ' falls'} on a weekend: " + ", ".join(f"{long(d)} ({w})" for d, w in sorted(weekend.items())[:8]) + ". Fine for posts; check it for deliveries, deadlines and openings.")
    if season:
        report.check("dates between 20 December and 2 January, when many businesses close or run short-staffed: " + ", ".join(f"{plain(d)} ({w})" for d, w in sorted(season.items())[:8]) + ". Check opening and delivery times.")
    if past:
        report.check(f"{len(past)} date{'s are' if len(past) > 1 else ' is'} in the past (today is {plain(today)}): " + ", ".join(f"{plain(d)} ({w})" for d, w in sorted(past.items())[:8]) + ". Fine for history; wrong for anything still to happen.")
    n = len({f[1] for f in found if f[1]})
    given = sum(1 for f in found if f[2])
    if not wrong:
        match = "the 1 weekday given matches." if given == 1 else f"all {given} weekdays given match."
        report.ok(f"{n} date{'s' if n != 1 else ''} found; " + (match if given else "none comes with a weekday to check."))
    report.info(f"Read as day-month{' (US month-day)' if us else ''}; {source}.")


def holiday_note(hol, d, region):
    """What to say about a bank holiday. One on a weekend names its weekday substitute: that is the day off."""
    name, area = hol.get(d), region.replace("-", " ").title()
    if d.weekday() >= 5:
        for i in range(1, 4):
            s = d + timedelta(days=i)
            if s in hol and "observed" in hol.get(s).lower() and name.split(";")[0].strip() in hol.get(s):
                return (f"{name} falls on {long(d)}, so the bank holiday (the day off) in {area} is the substitute day, {long(s)}. "
                        f"If the text treats {long(d, year=False)} as the bank holiday, correct it")
    return f"{long(d)} is {name}, a bank holiday in {area}"


def working_days(report, start, n, region):
    hol, source = bank_holidays(region)
    d, count, skipped, sign = start, 0, [], 1 if n >= 0 else -1
    while count < abs(n):
        d += timedelta(days=sign)
        if d.weekday() >= 5 or d in hol:
            why = ", ".join(x for x in ("weekend" if d.weekday() >= 5 else "", hol.get(d) or "") if x)
            skipped.append(f"{long(d, year=False)} ({why})")
        else:
            count += 1
    rel = "after" if n >= 0 else "before"
    report.info(f"{abs(n)} working day{'s' if abs(n) != 1 else ''} {rel} {long(start)} is {long(d)} ({d.isoformat()}).")
    report.info("Skipped: " + ("; ".join(skipped) if skipped else "nothing") + ".")
    report.info(f"({source}.)")


def add_days(report, start, n, region):
    hol, source = bank_holidays(region)
    d = start + timedelta(days=n)
    report.info(f"{n} calendar day{'s' if abs(n) != 1 else ''} {'after' if n >= 0 else 'before'} {long(start)} is {long(d)} ({d.isoformat()}).")
    if d in hol:
        report.check(f"{holiday_note(hol, d, region)}.")
    elif d.weekday() >= 5:
        report.check(f"{long(d)} is a {DAYS[d.weekday()]}.")
    report.info(f"({source}.)")


def month(report, spec, region):
    m = re.fullmatch(r"(\d{4})-(\d{1,2})", spec or "")
    if not m or not 1 <= int(m.group(2)) <= 12:
        c.usage_error(f"--month must look like 2026-12 (got {spec!r}).")
    y, mo = int(m.group(1)), int(m.group(2))
    hol, source = bank_holidays(region)
    for line in calendar.TextCalendar(firstweekday=0).formatmonth(y, mo).rstrip().splitlines():
        report.info(line)
    days = [date(y, mo, d) for d in range(1, calendar.monthrange(y, mo)[1] + 1)]
    marked = [f"{long(d, year=False)}: {hol.get(d)}" for d in days if d in hol]
    report.info("Bank holidays: " + ("; ".join(marked) if marked else "none") + f" ({source}).")


def main():
    ap = argparse.ArgumentParser(prog="check_dates.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file", nargs="?")
    ap.add_argument("--working-days", type=int)
    ap.add_argument("--add-days", type=int)
    ap.add_argument("--from", dest="start")
    ap.add_argument("--month")
    ap.add_argument("--region", default="england")
    ap.add_argument("--today")
    ap.add_argument("--us", action="store_true", help="read 12/15/2026 as month-day")
    args = ap.parse_args()
    region = args.region.strip().lower().replace(" ", "-")
    if region not in REGIONS:
        c.usage_error(f"--region must be one of: {', '.join(REGIONS)} (got {args.region!r}).")
    if args.working_days is None and args.add_days is None and not args.month and not args.file:
        c.usage_error("give a FILE to check, or --working-days N --from DATE, --add-days N --from DATE, or --month YYYY-MM.")
    if (args.working_days is not None or args.add_days is not None) and not args.start:
        c.usage_error("--working-days and --add-days need --from DATE, e.g. --from 2026-12-23.")
    start = parse_day(args.start, "--from") if args.start else None
    today = parse_day(args.today, "--today") if args.today else date.today()
    report = c.Report()
    if args.working_days is not None:
        working_days(report, start, args.working_days, region)
    if args.add_days is not None:
        add_days(report, start, args.add_days, region)
    if args.month:
        month(report, args.month, region)
    if args.file:
        check_file(report, args.file, today, args.us, region)
    report.finish()


if __name__ == "__main__":
    main()
