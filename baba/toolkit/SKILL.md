---
name: baba-toolkit
description: Checking tools for finished work. Use before you deliver a document (DOCX, PDF, PPTX), a spreadsheet, figures in a report, a colour palette or graphic, marketing or website text, an import file (leads, Gmail drafts, Buffer), a schedule or deadline, or any copy that states facts about a business. Each tool prints PROBLEM lines (fix before delivering), CHECK lines (look and decide) and one RESULT line.
---

# Baba toolkit

Small command-line checkers for the mistakes that slip through by eye. Run the ones that fit what you made, before you report.

Run a tool with `python3 <this skill's folder>/scripts/<tool>.py`. Every tool explains itself with `--help`. Missing Python packages install themselves on first use (one line says so).

## Reading the results

- `PROBLEM:` must be fixed before you deliver. If one doesn't apply (the tool can't know the context), say why in your report.
- `CHECK:` look at it and decide. Fix it if it's wrong; leave it if it's right.
- `OK:` passed.
- The last line is always `RESULT: <n> problems, <m> checks`. The findings are in that line, not in the exit code: a tool that ran always exits 0. Exit code 2 means the tool couldn't run (wrong option, unreadable file); the `ERROR:` line says why.
- Never delete a correct, sourced fact just to quiet a CHECK: give its source in your report or mark it [TO CONFIRM].
- In your report, say which checks you ran and what you fixed.

Working files the tools make (page pictures, recalculated copies) go in `/tmp/baba-work/checks/`, never next to your deliverable.

## The tools

| Tool | Use it for | Example |
|---|---|---|
| `scripts/check_doc.py FILE [--paper a4\|letter]` | A Word, PDF or PowerPoint file: page size (A4 for UK/EU), page numbers, an empty contents page, Markdown left in, fake headings, pictures without alt text, small text, filler and [TO CONFIRM] marks. For a PDF it also finds characters that show as black boxes and saves every page as a picture to look at. | `python3 scripts/check_doc.py /mnt/session/outputs/plan.docx` |
| `scripts/check_xlsx.py FILE [--find LABEL] [--expect "LABEL=VALUE"]` | An Excel workbook: recalculates every formula the way Excel would (openpyxl can't) and lists errors such as #DIV/0! and #REF!, numbers typed as text, typed numbers that break a run of formulas, and fullCalcOnLoad. `--find` prints a row's calculated values; `--expect` checks a key figure against the one you worked out another way. | `python3 scripts/check_xlsx.py /mnt/session/outputs/cash-flow.xlsx --expect "Net profit=12,400"` |
| `scripts/check_contrast.py "#TEXT on #BG" ... [--large]` or `--palette "#a,#b,#c"` | Colours: the WCAG contrast ratio of each text/background pair against 4.5:1 (3:1 with `--large` for big text and UI parts). On a fail it suggests the nearest shade of the same hue that passes. `--palette` shows every pair of a brand palette as a grid and lists the pairs you can use. | `python3 scripts/check_contrast.py "#D2452B on #FFF8EE"` |
| `scripts/check_text.py --text "…" --kind KIND [--data CSV] [--uk] [--for import\|website]` or `FILE.csv --column NAME --kind KIND` | Text for a platform: length against the current limit (meta title/description, Google Ads, LinkedIn note/post/InMail, X, Instagram, Facebook, TikTok, Google Business Profile, email subject, SMS), in the worst case, with each placeholder filled by the longest value in `--data`. Also Instagram's 5-hashtag cap, Markdown and [TO CONFIRM] left in, and US spellings with `--uk`. | `python3 scripts/check_text.py --text "Hi {first_name}, …" --kind linkedin-note --data /mnt/session/outputs/leads.csv` |
| `scripts/check_csv.py FILE --for leads\|buffer\|gmail-drafts\|generic [--channel NAME]` | A CSV before it's imported: UTF-8, the columns that format needs, empty required cells, blank rows, emails and links, [TO CONFIRM] and Markdown left in. Leads: a contact route per row, duplicates, linkedin.com/in/ addresses. Buffer: exact column names, an image link on Instagram rows, Posting Time format and past times, length limits. Gmail drafts: owner notes inside a body, note_for_owner filled. | `python3 scripts/check_csv.py /tmp/baba-work/support/drafts.csv --for gmail-drafts` |
| `scripts/check_dates.py FILE [--today DATE] [--us]`, `--working-days N --from DATE`, `--add-days N --from DATE` or `--month YYYY-MM`, each with `[--region england\|scotland\|wales\|northern-ireland]` | Dates: a weekday that doesn't match its date (including a CSV's Day column), dates that don't exist, bank holidays, weekends, past dates and the Christmas period. Or work out a date N working days on, skipping weekends and the region's bank holidays and saying which it skipped. Day-month (UK) unless `--us`. | `python3 scripts/check_dates.py --working-days 5 --from 2026-12-18 --region scotland` |
| `scripts/check_claims.py OUTPUT ... --facts FILE ... [--allow "phrase"]` | Facts about the business: prices and percentages, years ("since 1998"), ratings, counts ("500 customers") and claim words (award-winning, free delivery, the best…) in your output that aren't in the facts you were given. Save your brief as a file first and pass it with BRIEF.md, NOTES.md and the user's uploads. Works on a site folder (every page, alt text, meta descriptions), Word, PDF, CSV and text. Claims you marked [TO CONFIRM] are skipped. | `python3 scripts/check_claims.py /mnt/session/outputs/site --facts /tmp/baba-work/briefs/website-bakery.md BRIEF.md` |
| `scripts/check_numbers.py REPORT ... --data FILE ... [--tolerance 0.5%]` | Figures in a report (Word, PDF, Markdown, HTML) against the workbook, CSV or JSON behind them: every amount, percentage and number of 10 or more must be in the data at the precision written (£11.5k = 11,492.30, 12% = 0.12; formulas are recalculated). The same label with two different figures, in one report or across several (the DOCX and the PDF), is a PROBLEM. | `python3 scripts/check_numbers.py /mnt/session/outputs/summary.docx /mnt/session/outputs/summary.pdf --data /mnt/session/outputs/pack.xlsx` |
| `scripts/check_privacy.py FILE\|FOLDER ... [--for public\|internal\|leads\|drafts] [--facts FILE ...]` | Personal data and secrets where they shouldn't be: card numbers, IBANs, sort code and account pairs, NI numbers and secret keys are a PROBLEM anywhere (never printed in full). With `--for public` (a site, post or chart data) every email, phone and date of birth that isn't the business's own is a PROBLEM: pass the brief with `--facts`. `--for leads` / `--for drafts` allow emails in their own columns and check the rest (a reply's body). | `python3 scripts/check_privacy.py /mnt/session/outputs/site --for public --facts /tmp/baba-work/briefs/website-bakery.md` |
