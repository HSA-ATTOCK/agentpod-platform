#!/usr/bin/env python3
"""check_claims.py: lists claims in your output that aren't in the facts you were given.

Usage:
  python3 check_claims.py OUTPUT [OUTPUT ...] --facts FILE [FILE ...] [--allow "phrase" ...]

OUTPUT: HTML, a site folder (every page, with image alt text and meta descriptions), Markdown,
text, Word, PDF, CSV or JSON. FACTS: your brief (save it as a file first), BRIEF.md, NOTES.md,
the imported site's text, the user's uploads.

It finds claim-like phrases: prices and percentages, years ("since 1998"), ratings ("5-star"),
counts ("500 customers") and claim words (award-winning, baked daily, locally sourced, free
delivery, the best…), and looks each one up in the facts: numbers by value (£4.50 = 4.5), words
with the word next to them.

Every claim not found is a CHECK. For each one: remove it, give its source, or mark it
[TO CONFIRM]. A claim you sourced from research is fine: pass --allow "phrase" for it.
Claims already marked [TO CONFIRM] and placeholders ({phone}, [PRICE]) are skipped.

Example:
  python3 check_claims.py /mnt/session/outputs/site --facts /tmp/baba-work/briefs/website-bakery.md
"""
import argparse
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

CLAIM_WORDS = [
    "award-winning", "award winning", "locally sourced", "locally-sourced", "family-run", "family run", "family-owned",
    "eco-friendly", "gluten-free", "gluten free", "free delivery", "next-day", "next day delivery", "same-day", "24/7",
    "hand-made", "handmade", "guaranteed", "guarantee", "certified", "accredited", "organic", "largest", "leading",
    "local", "daily", "independent", "sustainable", "vegan", "licensed", "insured", "qualified", "registered",
]
# Common words that are claims only in claim form: "the best bakery", "London's best", "the only one", "the first to".
CLAIM_FORMS = re.compile(r"\b(?:the|[A-Z][\w-]*'s|[A-Z][\w-]*’s)\s+(best|only|first|oldest|biggest|finest|favourite|favorite)\b(?:\s+[\w-]+){0,2}", re.I)
FIRST_TAIL = re.compile(r"^(?:\s+[\w-]+){0,3}?\s+(?:in|to|ever)\b", re.I)  # "the first bakery in Hackney", "the first to", "the first ever"
CLAIMS_BY = re.compile(r"\b(?:[Tt]he|[Aa]n?|[Oo]ur|[Ii]ts|[Tt]heir|[A-Z][\w-]*['’]s)\s+$")  # "the leading bakery", "Hackney's leading"; not "Leading a shift"
NOT_CLAIMS = re.compile(r"^qualified\s+(?:lawyer|solicitor|legal)", re.I)  # the draft notice: "for review by a qualified lawyer"
KIND_ORDER = {"word": 0, "form": 1, "year": 2, "rating": 3, "count": 4, "number": 5}  # words first, so 45 prices don't hide "award-winning"
WORDS_RX = re.compile(r"(?<![\w-])(" + "|".join(re.escape(w) for w in sorted(CLAIM_WORDS, key=len, reverse=True)) + r")(?![\w-])", re.I)
YEAR_RX = re.compile(r"\b(?:since|established(?:\s+in)?|est\.?|founded(?:\s+in)?|trading since|opened in|in business since)\s+((?:18|19|20)\d\d)\b", re.I)
RATING_RX = re.compile(r"\b(\d(?:\.\d)?)\s*-?\s*stars?\b|\b(\d(?:\.\d)?)\s*(?:/|out of)\s*5\b|\brated\s+(\d(?:\.\d)?)\b", re.I)
COUNT_RX = re.compile(r"\b(\d[\d,]*)\+?\s+(?:happy\s+|satisfied\s+|loyal\s+|regular\s+)?(customers|clients|years|reviews|orders|members|guests|families|businesses|projects|staff|employees|locations|shops|stores|branches|awards)\b", re.I)
READER = re.compile(r"\b(?:you|you['’]re|you are|are you|you['’]ve been|you have been|you['’]ll be)\s+(?:\w+\s+)?$", re.I)
STOP = set("a an the and or of to in on at for with by from our your their its is are was were be been it this that we you they as all every each very so".split())
SENTENCE_END = re.compile(r"(?<=[.!?])\s+|\n+")  # "£4.50" isn't the end of a sentence


def sentences(text):
    return [s.strip() for s in SENTENCE_END.split(text) if s and s.strip()]


def words(text):
    return re.findall(r"[a-z0-9][\w'-]*", text.lower())


class Facts:
    def __init__(self, paths):
        parts = []
        for p in paths:
            c.need_file(p)
            try:
                parts.extend(t for _, t in c.extract_text(p))
            except ValueError as e:
                c.usage_error(f"can't read the facts file: {e}")
        self.text = "\n".join(parts)
        self.low = self.text.lower()
        self.words = words(self.text)
        self.values = {round(n.value, 6) for n in c.find_numbers(self.text)}
        self.values |= {round(float(x.replace(",", "")), 6) for x in re.findall(r"\b\d[\d,]*(?:\.\d+)?\b", self.text) if x.replace(",", "").replace(".", "", 1).isdigit()}

    def has_value(self, v):
        return round(v, 6) in self.values

    def has_phrase(self, claim, neighbours):
        """The claim word is in the facts, with one of its neighbouring words (by stem) close by."""
        cw = claim.lower().replace("-", " ")
        low = self.low.replace("-", " ")
        spots = [m.start() for m in re.finditer(rf"(?<![\w]){re.escape(cw)}(?![\w])", low)]
        if not spots:
            return False
        if not neighbours:
            return True
        stems = [n[:5] for n in neighbours]
        return any(any(s in low[max(0, p - 80): p + 80] for s in stems) for p in spots)


def neighbours(sentence, start, end):
    """The nearest content word before and after a phrase in its sentence."""
    before = [w for w in words(sentence[:start]) if w not in STOP][-1:]
    after = [w for w in words(sentence[end:]) if w not in STOP][:1]
    return before + after


def phrase_around(text, m):
    """The claim word with the word right next to it, so the line reads "baked daily", "award-winning bakery"."""
    before = re.search(r"([A-Za-z][\w'’-]*)\s+$", text[:m.start()])
    if before and before.group(1).lower() not in STOP:
        return f"{before.group(1)} {m.group(0)}"
    after = re.match(r"\s+([A-Za-z][\w'’-]*)", text[m.end():])
    if after and after.group(1).lower() not in STOP:
        return f"{m.group(0)} {after.group(1)}"
    return m.group(0)


def form_is_claim(m, text):
    """"the first week" and "the person's first name" are ordinary words; "the first bakery in Hackney" and "Hackney's first" are claims."""
    owner = m.group(0).split()[0]
    possessive = owner.lower() != "the"
    if possessive and not owner[0].isupper():
        return False  # "the person's first name": the regex ignores case, owners must be names
    word = m.group(1)
    if word[0].isupper() and (possessive or owner == "the"):
        return False  # "Manchester's Finest", "the Best Western": part of a name
    if word.lower() == "first" and not possessive:
        return FIRST_TAIL.match(text[m.end(1):]) is not None
    return True


def claims_in(text):
    """(kind, phrase, value, neighbours, sentence) for every claim-like phrase."""
    out = []
    for sent in sentences(text):
        if c.TO_CONFIRM.search(sent):
            continue  # already marked for the owner to confirm
        plain = c.strip_placeholders(sent)
        for n in c.find_numbers(plain):
            if n.unit:
                out.append(("number", n.raw.strip(), n.value, [], sent))
        for m in YEAR_RX.finditer(plain):
            out.append(("year", m.group(0), m.group(1), [], sent))
        for m in RATING_RX.finditer(plain):
            out.append(("rating", m.group(0), next(g for g in m.groups() if g), [], sent))
        for m in COUNT_RX.finditer(plain):
            out.append(("count", m.group(0), float(m.group(1).replace(",", "")), [], sent))
        for m in WORDS_RX.finditer(plain):
            if READER.search(plain[:m.start()]):
                continue  # "if you're insured": about the reader, not a claim by the business
            if m.group(0).lower() == "leading" and not CLAIMS_BY.search(plain[:m.start()]):
                continue  # "Leading a shift": a verb, not "the leading bakery"
            if NOT_CLAIMS.match(plain[m.start():]):
                continue
            out.append(("word", phrase_around(plain, m), m.group(0), neighbours(plain, m.start(), m.end()), sent))
        for m in CLAIM_FORMS.finditer(plain):
            if not form_is_claim(m, plain):
                continue
            out.append(("form", m.group(0), m.group(1), [w for w in words(m.group(0))[2:] if w not in STOP], sent))
    return out


def found(facts, kind, value, nb, phrase):
    if kind in ("number", "count"):
        return facts.has_value(value)
    if kind == "year":
        return re.search(rf"\b{value}\b", facts.text) is not None
    if kind == "rating":
        v = re.escape(value)
        return re.search(rf"{v}\s*-?\s*stars?|{v}\s*(?:/|out of)\s*5|rated\s+{v}|{v}\s+(?:on|rating)", facts.low) is not None
    if kind == "form":
        return phrase.lower() in facts.low or facts.has_phrase(value, nb)
    return facts.has_phrase(value, nb)


def main():
    ap = argparse.ArgumentParser(prog="check_claims.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("outputs", nargs="+")
    ap.add_argument("--facts", nargs="+", default=[], help="the brief and other files the facts come from")
    ap.add_argument("--allow", action="append", default=[], help="a phrase you have a source for")
    args = ap.parse_args()
    if not args.facts:
        c.usage_error("give the facts to check against: --facts BRIEF.md [more files]. Save a brief you got as a message to /tmp/baba-work/briefs/<agent>-<task>.md first.")
    facts = Facts(args.facts)
    allow = [a.lower() for a in args.allow]
    report = c.Report()
    total, missing = 0, {}
    for o in args.outputs:
        c.need_file(o)
        try:
            pairs = c.extract_text(o)
        except ValueError as e:
            c.usage_error(str(e))
        label = os.path.basename(o.rstrip("/"))
        for where, text in pairs:
            where = where if os.path.isdir(o) or len(args.outputs) == 1 else f"{label} {where}"
            for kind, phrase, value, nb, sent in claims_in(text):
                total += 1
                if any(a in sent.lower() for a in allow) or found(facts, kind, value, nb, phrase):
                    continue
                k = (kind, phrase.lower())
                missing.setdefault(k, {"phrase": phrase, "sent": sent, "where": where, "n": 0})["n"] += 1
    missing = dict(sorted(missing.items(), key=lambda kv: KIND_ORDER.get(kv[0][0], 9)))
    for k, m in list(missing.items())[:40]:
        more = f" and {m['n'] - 1} more place{'s' if m['n'] > 2 else ''}" if m["n"] > 1 else ""
        report.check(f"“{m['phrase']}” isn't in the facts ({m['where']}{more}: {c.short(m['sent'], 90)})")
    if len(missing) > 40:
        report.more(len(missing) - 40, f"…and {len(missing) - 40} more claims that aren't in the facts.")
    if missing:
        report.info(f"{len(missing)} claim{'s' if len(missing) != 1 else ''} not found in the facts. For each one: remove it, give its source, or mark it [TO CONFIRM]. If you found it in research with a source, run again with --allow \"phrase\".")
    else:
        report.ok(f"{total} claim{'s' if total != 1 else ''} found; all are in the facts.")
    report.finish()


if __name__ == "__main__":
    main()
