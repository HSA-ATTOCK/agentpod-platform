#!/usr/bin/env python3
"""check_csv.py: checks a CSV file before Baba or a tool imports it.

Usage:
  python3 check_csv.py FILE --for leads|buffer|gmail-drafts|generic|plan [--channel NAME]

Formats:
  leads         a lead list for HeyReach or a CRM: the Sales columns, a contact route on each row
                (profile_url, email or website), no duplicates, linkedin.com/in/ profile addresses
  buffer        a Buffer bulk-upload file (one per channel): the exact column names, an image link
                on every Instagram row, Posting Time as YYYY-MM-DD HH:mm and not in the past, the
                channel's length limit. The channel comes from the file name or --channel.
  gmail-drafts  drafts.csv for Baba to turn into Gmail drafts: message_id, to, subject, body,
                note_for_owner (priority and owner_needed are optional); no owner notes in a body
  generic       any other import file: encoding, blank rows, identical rows, emails and links
  plan          a calendar or table the owner reads (loaded nowhere): the same checks, but a [TO CONFIRM] mark is a CHECK

Every format also checks UTF-8, blank rows, emails and links, and [TO CONFIRM], placeholders
and Markdown left in a cell (an import file sends them as written).

Example:
  python3 check_csv.py /tmp/baba-work/outreach/bakeries-leads.csv --for leads
"""
import argparse
import csv
import io
import os
import re
import sys
from datetime import datetime

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402
import check_text as ct  # noqa: E402

# The columns each instruction asks for (a roster test keeps these and the instructions the same).
REQUIRED = {
    "leads": ["profile_url", "first_name", "last_name", "company_name", "position", "email", "location", "website", "source", "fit_reason", "icebreaker", "status"],
    "buffer": ["Text", "Image URL"],
    "gmail-drafts": ["message_id", "to", "subject", "body", "note_for_owner"],
    "generic": [],
    "plan": [],
}
MUST_FILL = {"leads": ["company_name", "source"], "gmail-drafts": ["subject", "body"]}
CHANNELS = {
    "instagram": "instagram-caption", "facebook": "facebook-post", "linkedin": "linkedin-post", "x": "x-post",
    "twitter": "x-post", "tiktok": "tiktok-caption", "gbp": "gbp-post", "google-business": "gbp-post",
    "googlebusiness": "gbp-post", "google": "gbp-post", "pinterest": None, "threads": None, "bluesky": None, "mastodon": None, "youtube": None,
}
EMAIL = re.compile(r"^(?:[^<>@]*<)?[^@\s<>,;]+@[^@\s<>,;]+\.[A-Za-z]{2,}>?$")
URL = re.compile(r"^https?://[\w-]+(\.[\w-]+)+(:\d+)?([/?#]\S*)?$", re.I)
DOMAIN = re.compile(r"^(https?://)?[\w-]+(\.[\w-]+)+(/\S*)?$", re.I)
PROFILE = re.compile(r"^https?://([a-z]{2,3}\.)?linkedin\.com/in/[^/?#\s]+/?([?#]\S*)?$", re.I)
OWNER_NOTE = re.compile(r"(?im)^\s*(note|n\.?b\.?|internal|owner|to do|todo)\s*:|\[\s*(owner|note|internal)|note (for|to) (the )?owner|\(note to self")
BUSINESS_WORDS = re.compile(r"\b(the|ltd|limited|llp|plc|inc|llc)\b")


def rows_text(nums):
    nums = list(nums)
    if len(nums) == 1:
        return f"row {nums[0]}"
    shown = nums[:8]
    more = f" and {len(nums) - 8} more" if len(nums) > 8 else ""
    if more:
        return "rows " + ", ".join(map(str, shown)) + more
    return "rows " + ", ".join(map(str, shown[:-1])) + f" and {shown[-1]}"


def key(name):
    return re.sub(r"[\s-]+", "_", name.strip().lower())


def read(path):
    raw = open(path, "rb").read()
    if not raw.strip():
        c.usage_error(f"{path} is empty.")
    if b"\x00" in raw[:4096]:
        c.usage_error(f"{path} isn't a text CSV file (an Excel file? save it as CSV UTF-8 first).")
    try:
        text, utf8 = raw.decode("utf-8-sig"), True
    except UnicodeDecodeError:
        text, utf8 = raw.decode("cp1252", errors="replace"), False
    first = text.split("\n", 1)[0]
    delim = max([",", ";", "\t"], key=first.count) if any(d in first for d in ",;\t") else ","
    records = list(csv.reader(io.StringIO(text, newline=""), delimiter=delim))
    return utf8, delim, records, text


class Table:
    def __init__(self, fmt, header, records):
        self.fmt = fmt
        self.header = [h.strip() for h in header]
        self.rows = []  # (row number, {column: value})
        self.blank, self.wide = [], []
        for i, rec in enumerate(records, start=2):
            if not any((v or "").strip() for v in rec):
                self.blank.append(i)
                continue
            if len(rec) > len(self.header):
                self.wide.append(i)
            vals = list(rec) + [""] * (len(self.header) - len(rec))
            self.rows.append((i, {h: v for h, v in zip(self.header, vals)}))

    def col(self, name):
        """The header that means this column (exact for Buffer, which is case-sensitive)."""
        if self.fmt == "buffer":
            return name if name in self.header else None
        return next((h for h in self.header if key(h) == key(name)), None)

    def get(self, row, name):
        h = self.col(name)
        return (row.get(h) or "") if h else ""


def check_columns(t, report):
    missing = [n for n in REQUIRED[t.fmt] if not t.col(n)]
    for n in missing:
        near = next((h for h in t.header if key(h) == key(n)), None)
        if near:
            report.problem(f"the column {near!r} must be written exactly {n!r}: Buffer's column names are case-sensitive.")
            missing.remove(n)
    if missing:
        report.problem(f"missing column{'s' if len(missing) > 1 else ''}: {', '.join(missing)}. The {t.fmt} format needs: {', '.join(REQUIRED[t.fmt])}.")
    for name in MUST_FILL.get(t.fmt, []):
        if t.col(name):
            empty = [i for i, r in t.rows if not t.get(r, name).strip()]
            if empty:
                report.problem(f"{name} is empty in {rows_text(empty)}.")


def check_values(t, report):
    bad_email, bad_url, spaced = [], [], []
    for i, r in t.rows:
        for h, v in r.items():
            k = key(h)
            s = (v or "").strip()
            if not s:
                continue
            if v != v.strip() and "\n" not in v and len(v) < 100:
                spaced.append((i, h))
            if c.TO_CONFIRM.search(s) or c.PLACEHOLDER.search(s):
                continue  # reported once, with the other marks to fill in
            if "email" in k or k == "to":
                for part in re.split(r"[,;]\s*", s):
                    if part and not EMAIL.match(part.strip()):
                        bad_email.append((i, h, part))
            elif k == "website":
                if not DOMAIN.match(s):
                    bad_url.append((i, h, s))
            elif ("url" in k or "link" in k) and k != "profile_url":
                if not URL.match(s):
                    bad_url.append((i, h, s))
    if bad_email:
        eg = "; ".join(f"row {i}, {h}: {c.short(v, 40)}" for i, h, v in bad_email[:5])
        report.problem(f"{len(bad_email)} value{'s' if len(bad_email) > 1 else ''} that aren't email addresses: {eg}")
    if bad_url:
        eg = "; ".join(f"row {i}, {h}: {c.short(v, 50)}" for i, h, v in bad_url[:5])
        report.problem(f"{len(bad_url)} link{'s' if len(bad_url) > 1 else ''} that aren't full web addresses (https://…): {eg}")
    if spaced:
        eg = ", ".join(f"row {i} {h}" for i, h in spaced[:5])
        report.check(f"{len(spaced)} cell{'s' if len(spaced) > 1 else ''} start or end with a space ({eg}): trim them, or matching and merging can miss.")


def check_leftovers(t, report):
    if t.fmt == "gmail-drafts":
        # A draft flagged owner_needed is read by the owner before it's sent, so its marks are a CHECK;
        # the owner's own note isn't sent, so marks there don't count.
        sent, checked = [], []
        for i, r in t.rows:
            owner = t.get(r, "owner_needed").strip().lower() in ("yes", "y", "true")
            for h, v in r.items():
                if v and v.strip() and key(h) != "note_for_owner":
                    (checked if owner else sent).append((f"row {i}, {h}", v))
        c.text_checks(report, sent, placeholders_are_problems=True)
        c.text_checks(report, checked)
        return
    pairs = []
    for i, r in t.rows:
        for h, v in r.items():
            if v and v.strip():
                pairs.append((f"row {i}, {h}", ct.MERGE.sub(" ", v) if t.fmt in ("generic", "plan") else v))
    c.text_checks(report, pairs, placeholders_are_problems=True, to_confirm_is_check=t.fmt == "plan")  # a file the owner reads: honest marks stay


def norm_profile(u):
    u = u.strip().lower().split("?")[0].split("#")[0].rstrip("/")
    return re.sub(r"^https?://([a-z]{2,3}\.)?", "", u)


def norm_business(name):
    s = name.lower().replace("&", " and ")
    s = BUSINESS_WORDS.sub(" ", re.sub(r"[^\w\s]", " ", s))
    return " ".join(s.split())


def check_leads(t, report):
    routes = {"LinkedIn": [], "email": [], "website only": [], "none": []}
    bad_profiles = []
    for i, r in t.rows:
        p, e, w = (t.get(r, n).strip() for n in ("profile_url", "email", "website"))
        if p:
            routes["LinkedIn"].append(i)
            if not PROFILE.match(p):
                bad_profiles.append((i, p))
        elif e:
            routes["email"].append(i)
        elif w:
            routes["website only"].append(i)
        else:
            routes["none"].append(i)
    report.info("Contact routes: " + ", ".join(f"{len(v)} {k}" for k, v in routes.items()) + f". HeyReach can take the {len(routes['LinkedIn'])} with a profile_url.")
    none = routes["none"]
    if t.rows and len(none) == len(t.rows):
        report.problem("no row has a contact route (a LinkedIn profile_url, an email or a website): nobody on this list can be contacted.")
    elif none:
        report.check(f"{len(none)} row{' has' if len(none) == 1 else 's have'} no contact route ({rows_text(none)}): say so in your report, or find one.")
    if bad_profiles:
        eg = "; ".join(f"row {i}: {c.short(p, 60)}" for i, p in bad_profiles[:5])
        report.problem(f"{len(bad_profiles)} profile_url{'s' if len(bad_profiles) > 1 else ''} not in the linkedin.com/in/ form HeyReach needs (a person's profile, not a company page or a search): {eg}")

    reported = set()

    def dupes(label, keyfn, show):
        groups = {}
        for i, r in t.rows:
            k = keyfn(r)
            if k:
                groups.setdefault(k, []).append(i)
        for k, nums in groups.items():
            if len(nums) > 1 and frozenset(nums) not in reported:
                reported.add(frozenset(nums))
                first = next(r for i, r in t.rows if i == nums[0])
                report.problem(f"duplicate {label}: {show(first)} is in {rows_text(nums)}. Keep one.")

    dupes("profile_url", lambda r: norm_profile(t.get(r, "profile_url")), lambda r: t.get(r, "profile_url"))
    dupes("email", lambda r: t.get(r, "email").strip().lower(), lambda r: t.get(r, "email"))

    def business_key(r):
        b = norm_business(t.get(r, "company_name"))
        person = (t.get(r, "first_name").strip().lower(), t.get(r, "last_name").strip().lower())
        return (b, person) if b else None  # two different people at one business is fine
    dupes("business", business_key, lambda r: " ".join(x for x in (t.get(r, "company_name").strip(), t.get(r, "first_name").strip(), t.get(r, "last_name").strip()) if x))


def channel_of(path, given):
    if given:
        return given.lower()
    name = os.path.basename(path).lower()
    if re.search(r"google[-_ ]?business|\bgbp\b", name):
        return "gbp"
    tokens = re.split(r"[^a-z0-9]+", name)
    return next((t for t in tokens if t in CHANNELS), None)


def check_buffer(t, report, path, channel_arg, delim):
    if delim != ",":
        report.problem("the columns are separated by semicolons or tabs: Buffer needs commas (save as CSV UTF-8, comma-delimited).")
    channel = channel_of(path, channel_arg)
    if channel and channel not in CHANNELS:
        c.usage_error(f"--channel must be one of: {', '.join(CHANNELS)}.")
    if not channel:
        report.info("Couldn't tell the channel from the file name: pass --channel (instagram, facebook, …) to check its length limit and image rule.")
    elif channel == "pinterest" and not t.col("Board Name"):
        report.problem("missing column Board Name: Buffer needs an existing board name for every Pinterest post.")
    kind = CHANNELS.get(channel or "")
    no_image, no_content, bad_time, past, too_long, tags, share = [], [], [], [], [], [], []
    now = datetime.now()
    for i, r in t.rows:
        text, image, when = t.get(r, "Text").strip(), t.get(r, "Image URL").strip(), t.get(r, "Posting Time").strip()
        if not text and not image:
            no_content.append(i)
        if channel == "instagram" and not image:
            no_image.append(i)
        if image and re.search(r"drive\.google\.com|dropbox\.com/s|1drv\.ms|onedrive\.live", image, re.I):
            share.append(i)
        if when:
            try:
                dt = datetime.strptime(when, "%Y-%m-%d %H:%M")
                if not re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2}", when):
                    raise ValueError
                if dt < now:
                    past.append((i, when))
            except ValueError:
                bad_time.append((i, when))
        if kind and text:
            n = ct.length(text, kind)
            if n > c.TEXT_LIMITS[kind][1]:
                too_long.append((i, n))
            if channel == "instagram" and len(ct.HASHTAG.findall(text)) > 5:
                tags.append(i)
    if no_image:
        report.problem(f"{rows_text(no_image)} {'has' if len(no_image) == 1 else 'have'} no image link: Buffer creates an Instagram post only from a row with an Image URL (a public link to the picture). Put the pictures online first, or say this file can't be imported yet.")
    if no_content:
        report.problem(f"{rows_text(no_content)} {'has' if len(no_content) == 1 else 'have'} neither text nor an image.")
    if share:
        report.problem(f"{rows_text(share)}: the Image URL is a Google Drive, Dropbox or OneDrive share page. Buffer needs a direct link that opens the picture by itself.")
    if bad_time:
        eg = "; ".join(f"row {i}: {v!r}" for i, v in bad_time[:5])
        report.problem(f"Posting Time must be written YYYY-MM-DD HH:mm in 24-hour time, e.g. 2027-01-05 09:00 ({eg}).")
    if past:
        eg = ", ".join(f"row {i} ({v})" for i, v in past[:8])
        report.problem(f"{len(past)} Posting Time{'s are' if len(past) > 1 else ' is'} in the past: {eg}.")
    if too_long:
        lim = c.TEXT_LIMITS[kind][1]
        eg = ", ".join(f"row {i} ({n:,})" for i, n in too_long[:8])
        report.problem(f"Text over {channel}'s {lim:,}-character limit: {eg}.")
    if tags:
        report.problem(f"more than 5 hashtags in {rows_text(tags)}: Instagram allows at most 5 per post since December 2025.")


def check_drafts(t, report):
    notes, missing_note, fill_to, odd_flag, long_subject = [], [], [], [], []
    for i, r in t.rows:
        body = t.get(r, "body")
        m = OWNER_NOTE.search(body)
        if m:
            line = next((ln for ln in body.splitlines() if m.group(0).strip() in ln), m.group(0))
            notes.append((i, line.strip()))
        flag = t.get(r, "owner_needed").strip().lower()
        if flag and flag not in ("yes", "no", "y", "n", "true", "false"):
            odd_flag.append(i)
        if flag in ("yes", "y", "true") and not t.get(r, "note_for_owner").strip():
            missing_note.append(i)
        if not t.get(r, "to").strip() and not t.get(r, "message_id").strip():
            fill_to.append(i)
        subject = t.get(r, "subject").strip()
        if len(subject) > c.TEXT_LIMITS["email-subject"][1]:
            long_subject.append((i, len(subject)))
    for i, line in notes[:10]:
        report.problem(f"row {i}: the body has a note meant for the owner ({c.short(line, 60)!r}). Move it to note_for_owner: the body goes into the draft as written.")
    if missing_note:
        report.problem(f"owner_needed is yes but note_for_owner is empty in {rows_text(missing_note)}: say what the owner must decide or check.")
    if odd_flag:
        report.check(f"owner_needed should be yes or no ({rows_text(odd_flag)}).")
    if fill_to:
        report.check(f"{rows_text(fill_to)} {'has' if len(fill_to) == 1 else 'have'} no 'to' address and no message_id, so Baba must fill in the address before making the draft. Say so in your report.")
    if long_subject:
        eg = ", ".join(f"row {i} ({n})" for i, n in long_subject[:5])
        report.check(f"subject lines over about 60 characters get cut off in most inboxes: {eg}.")


def main():
    ap = argparse.ArgumentParser(prog="check_csv.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--for", dest="fmt", help="leads, buffer, gmail-drafts, generic (any other import file) or plan (a file the owner reads)")
    ap.add_argument("--channel", help="for --for buffer: instagram, facebook, linkedin, x, tiktok, gbp, pinterest, …")
    args = ap.parse_args()
    if args.fmt not in REQUIRED:
        c.usage_error(f"say what the file is for: --for {' | '.join(REQUIRED)} (got {args.fmt!r}).")
    path = c.need_file(args.file)
    utf8, delim, records, text = read(path)
    if not records:
        c.usage_error(f"{path} has no rows.")
    t = Table(args.fmt, records[0], records[1:])
    report = c.Report()
    sep = {",": "comma", ";": "semicolon", "\t": "tab"}[delim]
    report.info(f"{args.fmt} file: {len(t.rows)} row{'s' if len(t.rows) != 1 else ''}, {len(t.header)} columns, {sep}-separated.")
    if not utf8:
        odd = sorted({ch for ch in text if ord(ch) > 127})[:6]
        report.problem(f"the file isn't UTF-8 (it looks like Windows-1252{', with ' + ' '.join(odd) if odd else ''}): save it as CSV UTF-8, or accented letters and £ signs come out garbled.")
    if delim != "," and args.fmt != "buffer":
        report.check(f"the columns are separated by {sep}s; most import tools expect commas.")
    if t.blank:
        (report.problem if args.fmt == "buffer" else report.check)(f"blank {rows_text(t.blank)}: delete {'it' if len(t.blank) == 1 else 'them'} (an import can stop at a blank row).")
    if t.wide:
        report.problem(f"{rows_text(t.wide)} {'has' if len(t.wide) == 1 else 'have'} more cells than there are columns: a value with a comma that isn't in quotes?")
    check_columns(t, report)
    check_values(t, report)
    if args.fmt == "leads":
        check_leads(t, report)
    elif args.fmt == "buffer":
        check_buffer(t, report, path, args.channel, delim)
    elif args.fmt == "gmail-drafts":
        check_drafts(t, report)
    else:
        seen = {}
        for i, r in t.rows:
            seen.setdefault(tuple(v.strip() for v in r.values()), []).append(i)
        for nums in seen.values():
            if len(nums) > 1:
                report.problem(f"identical rows: {rows_text(nums)}. Keep one.")
    check_leftovers(t, report)
    report.finish()


if __name__ == "__main__":
    main()
