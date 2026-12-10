#!/usr/bin/env python3
"""check_plain.py: checks that text is plain English for the people who will read it.

Usage:
  python3 check_plain.py FILE|FOLDER [--for public|business|legal|support|job-ad]

FILE can be Word, PDF, PowerPoint, Markdown, text or HTML (a folder: every page). It prints:
  - the Flesch reading-ease score and its target: public and job ads 60 or more, legal and support
    50 or more, business 40 or more (higher is easier)
  - the average sentence length, and every sentence over 25 words, longest first
  - passive constructions (estimated) when there are many
  - legalese and jargon (hereinafter, pursuant to, utilise, leverage…), each with a plain alternative
  - blocks in capitals, and "click here" link text
  - for --for job-ad: words that can put people off or suggest age or sex discrimination under the
    Equality Act 2010 (young, energetic, recent graduate, salesman…), each with a neutral alternative

Everything is a CHECK, because it's judgement. The one PROBLEM is a score more than 15 points under
the target: the text is far too hard for its readers. Without --for, the text is checked for the public.

Example:
  python3 check_plain.py /mnt/session/outputs/privacy-policy.docx --for legal
"""
import argparse
import os
import re
import sys
from pathlib import Path

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

TARGETS = {"public": 60, "job-ad": 60, "support": 50, "legal": 50, "business": 40}
AUDIENCE = {"public": "the public", "job-ad": "a job ad", "support": "customer support", "legal": "a legal document", "business": "business readers"}
MIN_WORDS = 30
LONG = 25
MAX_LONG_LINES = 10
SENTENCE_END = re.compile(r"(?<=[.!?])[\"'”’)]*\s+")
WORD = re.compile(r"[A-Za-z][A-Za-z'’-]*|\d[\d,.]*")
URLS = re.compile(r"https?://\S+|www\.\S+|\S+@\S+\.\w+|(?:~|\.{1,2})?/[\w.@~-]+(?:/[\w.@~-]+)+/?")
CODE_CHARS = re.compile(r"[{}<>=\"\[\]]")
CLAUSE = re.compile(r";\s+")
MD = [(re.compile(r"\[([^\]]+)\]\([^)]*\)"), r"\1"), (re.compile(r"^\s*(?:#{1,6}|[-*+>]|\d+[.)])\s+"), ""), (re.compile(r"[*_`|]+"), " ")]
JARGON = {
    "hereinafter": "“from now on”, or name the term once in brackets", "aforementioned": "“this” or “the”", "aforesaid": "“this”",
    "pursuant to": "“under”", "notwithstanding": "“despite” or “even if”", "utilise": "“use”", "utilize": "“use”",
    "utilisation": "“use”", "commence": "“start”", "commencement": "“start”", "in order to": "“to”", "leverage": "“use”",
    "synergy": "“working together”", "synergies": "“working together”", "herein": "“in this document”", "hereby": "nothing: leave it out",
    "thereof": "“of it”", "therein": "“in it”", "whereby": "“where” or “by which”", "prior to": "“before”", "subsequent to": "“after”",
    "in the event that": "“if”", "in the event of": "“if there is”", "with regard to": "“about”", "with respect to": "“about”",
    "in relation to": "“about”", "in accordance with": "“under” or “in line with”", "facilitate": "“help” or “make easier”",
    "endeavour": "“try”", "forthwith": "“now” or “at once”", "henceforth": "“from now on”", "remuneration": "“pay”",
    "ascertain": "“find out”", "furnish": "“give”", "approximately": "“about”", "in excess of": "“more than”",
    "at this point in time": "“now”", "going forward": "“from now on” or “in future”", "moving forward": "“from now on”",
    "per annum": "“a year”", "inter alia": "“among other things”", "mutatis mutandis": "“with the necessary changes”",
    "shall": "“must” (a duty) or “will” (a fact)", "best-in-class": "say what makes it good", "world-class": "say what makes it good",
    "cutting-edge": "say what's new about it", "seamless": "say what it does", "holistic": "“whole” or “complete”",
    "paradigm": "“model” or “approach”", "touch base": "“talk”", "circle back": "“come back to”", "deep dive": "“close look”",
    "low-hanging fruit": "“quick wins”", "operationalise": "“put in place”", "operationalize": "“put in place”",
}
JOB_AD = {
    "young": "“motivated”, or leave it out", "youthful": "leave it out", "energetic": "“motivated” or “enthusiastic”",
    "recent graduate": "the skills you need, or “early in your career”", "recent graduates": "the skills you need",
    "fresh graduate": "the skills you need", "digital native": "“confident with digital tools”", "mature": "“experienced”, or leave it out",
    "rockstar": "the job title", "ninja": "the job title", "guru": "the job title", "manpower": "“staff” or “workforce”",
    "salesman": "“salesperson”", "salesmen": "“salespeople”", "chairman": "“chair”", "barman": "“bar staff”", "barmaid": "“bar staff”",
    "waitress": "“server” or “waiting staff”", "handyman": "“maintenance person”", "native english speaker": "“fluent in English”",
    "native english": "“fluent in English”", "able-bodied": "describe the physical tasks instead",
}
PASSIVE = re.compile(r"\b(?:am|is|are|was|were|be|been|being)\s+(?:\w+ly\s+)?(\w+ed|\w+en|made|done|paid|held|kept|told|sent|sold|built|bought|brought|found|chosen|written)\b", re.I)
NOT_PASSIVE = {"closed", "located", "based", "interested", "pleased", "delighted", "excited", "committed", "dedicated", "experienced",
               "qualified", "married", "tired", "worried", "concerned", "involved", "licensed", "registered", "insured", "skilled",
               "talented", "open", "often", "even", "seven", "eleven", "ten", "kitchen", "garden", "golden", "hidden", "frozen", "broken",
               "allowed", "supposed", "used", "needed", "listed", "limited", "united", "detailed", "advanced", "balanced", "focused",
               "prepared", "organised", "organized", "equipped", "self-employed", "employed", "unemployed", "worth", "required"}
CAPS = re.compile(r"\b(?:[A-Z][A-Z'’&-]+\b[\s,.:;!?]*){6,}")
VAGUE_LINK = re.compile(r"<a\b[^>]*>\s*(click here|here|read more|more|link|this link)\s*</a>", re.I)


def syllables(word):
    w = re.sub(r"[^a-z]", "", word.lower())
    if not w:
        return 1
    if len(w) <= 3:
        return 1
    w = re.sub(r"(?:[^laeiouy]es|ed|[^laeiouy]e)$", "", w)
    w = re.sub(r"^y", "", w)
    return max(1, len(re.findall(r"[aeiouy]{1,2}", w)))


def clean(text):
    text = URLS.sub(" ", text)
    for rx, rep in MD:
        text = rx.sub(rep, text)
    return text


def read(path):
    p = Path(path)
    pairs = c.text_or_exit(str(p))
    raw_html = ""
    if p.is_dir():
        raw_html = "\n".join(f.read_text(encoding="utf-8", errors="replace") for f in p.rglob("*.htm*") if "node_modules" not in f.parts)
    elif p.suffix.lower() in (".html", ".htm"):
        raw_html = p.read_text(encoding="utf-8", errors="replace")
    return pairs, raw_html


def term_counts(text, terms):
    low = text.lower().replace("’", "'")
    found = {}
    for term in sorted(terms, key=len, reverse=True):
        n = len(re.findall(r"(?<![\w-])" + re.escape(term) + r"(?![\w-])", low))
        if n:
            found[term] = n
            low = re.sub(r"(?<![\w-])" + re.escape(term) + r"(?![\w-])", " ", low)
    return found


def main():
    ap = argparse.ArgumentParser(prog="check_plain.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--for", dest="audience", default=None, help="public (the default), business, legal, support or job-ad")
    args = ap.parse_args()
    if args.audience is not None and args.audience not in TARGETS:
        c.usage_error(f"--for must be one of {', '.join(TARGETS)} (got \"{args.audience}\").")
    audience = args.audience or "public"
    pairs, raw_html = read(c.need_file(args.file))
    report = c.Report()
    target = TARGETS[audience]

    sentences, all_text = [], []
    for where, text in pairs:
        if "<script" in text or len(CODE_CHARS.findall(text)) > max(4, len(text) * 0.04):
            continue  # code pasted into a document isn't prose
        text = clean(c.strip_placeholders(text))
        all_text.append(text)
        for s in SENTENCE_END.split(text):
            words = WORD.findall(s)
            if len(words) >= 3:
                sentences.append((where, s.strip(), words))
    joined = "\n".join(all_text)
    n_words = sum(len(w) for _, _, w in sentences)
    if not n_words:
        report.info("No sentences to check.")
        report.finish()

    if n_words < MIN_WORDS:
        report.info(f"Only {n_words} words: too short for a reliable reading-ease score.")
    else:
        n_syll = sum(syllables(w) for _, _, ws in sentences for w in ws)
        score = 206.835 - 1.015 * (n_words / len(sentences)) - 84.6 * (n_syll / n_words)
        shown = f"reading ease {score:.0f} (target {target} or more for {AUDIENCE[audience]}; higher is easier)"
        if score < target - 15:
            report.problem(f"{shown}: far too hard for its readers. Use shorter sentences and everyday words.")
        elif score < target:
            report.check(f"{shown}: a little hard. Shorten the longest sentences and swap the jargon below.")
        else:
            report.ok(shown)
    report.info(f"Average sentence: {n_words / len(sentences):.0f} words ({len(sentences)} sentences).")

    parts = [(where, p.strip(), WORD.findall(p)) for where, s, _ in sentences for p in CLAUSE.split(s)]  # a list split by semicolons isn't one long sentence
    long_ones = sorted((p for p in parts if len(p[2]) > LONG), key=lambda p: -len(p[2]))
    for where, s, words in long_ones[:MAX_LONG_LINES]:
        report.check(f"{len(words)} words ({where}): “{c.short(s, 90)}” Split it into two or three sentences.")
    if len(long_ones) > MAX_LONG_LINES:
        report.more(len(long_ones) - MAX_LONG_LINES, f"…and {len(long_ones) - MAX_LONG_LINES} more sentences over {LONG} words.")

    passives = [m.group(0) for m in PASSIVE.finditer(joined) if m.group(1).lower() not in NOT_PASSIVE]
    if len(passives) >= max(3, len(sentences) // 10 + 1):
        examples = ", ".join(f"“{p}”" for p in list(dict.fromkeys(passives))[:3])
        report.check(f"{len(passives)} passive constructions (estimated), such as {examples}. Say who does what where you can (“we will send” not “will be sent”).")

    for term, n in term_counts(joined, JARGON).items():
        if term == "shall" and audience == "legal" and n == 1:
            continue
        report.check(f"“{term}” ({n} time{'' if n == 1 else 's'}): plain alternative {JARGON[term]}.")
    if audience == "job-ad":
        for term, n in term_counts(joined, JOB_AD).items():
            report.check(f"“{term}” can put people off or suggest age or sex discrimination under the Equality Act 2010: try {JOB_AD[term]}.")

    caps = [m.group(0).strip() for m in CAPS.finditer(joined)]
    if caps:
        report.check(f"{len(caps)} block{'' if len(caps) == 1 else 's'} in capitals, such as “{c.short(caps[0], 60)}”. Capitals are hard to read: use normal case, with bold or a heading.")
    vague = VAGUE_LINK.findall(raw_html)
    clicks = len(re.findall(r"\bclick here\b", joined, re.I))
    if vague or clicks:
        report.check(f"{max(len(vague), clicks)} link{'' if max(len(vague), clicks) == 1 else 's'} with text like “click here”: say where the link goes (“read our full menu”), for screen readers and search engines.")
    if not args.audience:
        report.info("Checked for the public. Use --for business, legal, support or job-ad for other readers.")
    report.finish()


if __name__ == "__main__":
    main()
