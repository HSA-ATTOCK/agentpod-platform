# Baba toolkit: checking tools for the specialist agents

Date: 2026-12-10
Status: draft, waiting for the owner's approval

## Why

The owner wants the agents' work to be "more perfect and best". The deep tests in December
found that most of the mistakes left in the agents' work are mechanical. A small program could
catch every one of them; the agents miss them because they check by eye:

- Word files in US Letter size with no page numbers (Sales, Marketing, Social).
- A Word contents page that shows "Right-click to update field" on phones.
- Text colours too faint to read (Mobile: 3.97:1 on cream).
- Facts that weren't in the brief ("baked daily", "slow-fermented"), found again and again
  across agents.
- Import files that can't be used: a leads list with no contact route on any row, and
  [TO CONFIRM] posts inside a scheduler file.
- Formula results nobody checked, and a break-even figure about ten times too small.
- Dates and deadlines: Christmas clashes and working-day deadlines.

The instructions already tell the agents to check these things. The graders show that a rule in
the instructions catches most cases but not all. A tool that prints "PROBLEM: page size is US
Letter, expected A4" catches all of them, and it costs the agent one command instead of a page of
reasoning.

## Goals

1. Give every specialist a set of ready-made checking tools they can run in their workspace with
   one command each.
2. Each tool reports in plain lines: `PROBLEM:` (must fix before delivering), `CHECK:` (look at
   it and decide) and `OK:` (passed). It ends with one summary line, for example
   `RESULT: 2 problems, 3 checks`.
   - The tool exits 0 whenever the check ran, whatever it found. The findings are in the output,
     which is what the agent reads.
   - Only a tool that couldn't run exits 2 (an unreadable file, a wrong option).
   - Why: the app records every command that exits with an error as a failed step. The user sees
     "— failed" in the run steps, it goes to Admin → Errors, and it is emailed to the admin
     (src/lib/baba/translate.ts, src/lib/baba/run-problems.ts). A tool that "fails" whenever it
     finds something would fill those with false errors.
   - The existing `baba/qa-tools/check_css.py` does exactly that today (it exits 1 when it finds
     CSS outside @layer), so it changes to the same rule in this work.
3. Agents run the checks that fit their files before they report. They fix every PROBLEM or say
   in their report why it doesn't apply.
4. Each agent's instructions grow by only a line or two. The tools' own instructions load only
   when an agent needs them.

## Non-goals

- New outside-service connections (Mailchimp, Canva and others). That is the owner's "option 2",
  for later.
- Moving the website QA tools before the toolkit is proven. The owner asked for the move
  (check_site, check_flows, check_speed, check_css and serve_out go into the toolkit, and the
  Website Builder and QA Reviewer instructions shrink by about 25,000–30,000 characters). It is
  the last phase, and it starts only after the owner's machine shows the toolkit loading (the
  smoke check below). If it moved first and the skill didn't load, website checking would break,
  and today it scores 9 out of 10.
- Removing the existing hand-check recipes from the instructions (for example the `formulas`
  recipe). They stay as the fallback.
- Giving the toolkit to custom agents that users make, or to Baba itself.
- Anthropic's ready-made docx/xlsx/pdf/pptx skills. They assume LibreOffice and other programs the
  workspace doesn't have, and they would contradict instructions that have been tuned and graded.

## Anti-goals (it fails even if it "works")

- The tools flag so many false alarms that agents learn to ignore them, or waste turns arguing
  with them. A `PROBLEM:` must be a real problem; anything that needs judgement is a `CHECK:`.
- An agent rewrites good work to please a tool, for example cutting a correct, sourced fact
  because the claim checker couldn't find it in the brief. The instructions must say what to do
  instead: give the source, or mark it [TO CONFIRM].
- Setup breaks for the owner. If the toolkit upload fails, `npm run baba:setup` must stop with a
  clear message before it changes any agent. It must not half-update the team.
- A tool silently installs something huge or slow. Each tool runs in under about 30 seconds on a
  normal file, apart from the one-off package install.

## Constraints

- Managed Agents skills (from the claude-api docs and SDK 1.12.0):
  - The Skills API is stable: `client.skills.create({ files, display_name })` and
    `client.skills.versions.create(skillId, { files })`.
  - All files must share one top-level folder, with `SKILL.md` at its root. The SDK keeps a
    `File` object's name as given, so the upload uses names like `baba-toolkit/SKILL.md`.
  - An agent's `skills` array takes `{ type: "custom", skill_id, version }`. Skills load on demand
    and need the `read` tool, which every specialist has through `agent_toolset_20260401`.
  - The skill's `name` (kebab-case) can never change once created.
- Updating an agent without `skills` keeps its skills. The admin page's model change and roster
  change don't send `skills` (src/lib/platform/admin.ts), so they won't drop the toolkit.
- The specialists' network reaches only npm and PyPI. Every tool works offline once its Python
  packages are installed.
- The agents' workspace has Python 3 and pip but not LibreOffice. The tools can't open DOCX or
  PPTX pages as pictures, so they say so rather than pretending to.
- It can't be tested end to end here: uploading the skill and seeing it in a session needs the
  owner's Claude key. Everything else (each tool on real files, the setup code with a fake
  client, the instruction wording) can be tested here.
- The repo's own rules:
  - Any change under `baba/` updates the team fingerprint (`node scripts/team-version.mjs`), and
    the fingerprint must now include the toolkit files.
  - The CHANGELOG gets a section with the next future date.
  - IMPLEMENTATION_STATUS shows the test count.
  - The roster test keeps each system prompt at 90,000 characters or less.

## Approaches considered

1. **One custom skill, "baba-toolkit", uploaded by `npm run baba:setup` and attached to every
   specialist. (Chosen.)** Agents see one line about it until they need it, then read its
   instructions and run the scripts where they sit. There is no per-conversation setup and no
   retyping of code. Versions are pinned, so the agents and the toolkit change together. The
   risk: the upload and loading can only be proven on the owner's machine.
2. **Paste the tools into the instructions, as the website QA tools are today.** This is proven,
   but it makes every turn longer and dearer: the Website Builder is already at 49,256
   characters. Agents would also have to rewrite thousands of characters of code into files in
   every conversation before using them.
3. **Upload the tools as files and mount them on every session.** This works, but it changes how
   the app starts conversations (session resources) and adds a lock-file entry and a
   failure point on the app side. It gains nothing over approach 1.

The owner described what they want, not how to build it, so the approach is my call:
approach 1.

## The design

### Where the files live

```
baba/toolkit/                  ← uploaded as the skill (folder name = skill name)
  SKILL.md                     ← name: baba-toolkit, short description, when to use each tool
  scripts/
    _common.py                 ← shared helpers: package install, text extraction, report lines
    check_doc.py
    check_xlsx.py
    check_contrast.py
    check_text.py
    check_csv.py
    check_dates.py
    check_claims.py
    check_numbers.py
    check_privacy.py
    check_uk_details.py
    check_plain.py
    check_brief.py
    make_images.py
tests/toolkit/                 ← not uploaded
  selftest.py                  ← builds sample files with known faults, runs every tool, checks the lines
```

Each script starts with
`sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))` so `_common.py` imports even
under `python3 -I`.

When a package is missing, `_common.py` installs it with
`pip install -q --disable-pip-version-check <pkg>` and prints one line saying so. The packages
are python-docx, openpyxl, pypdf, pypdfium2, formulas, python-pptx and holidays.

### SKILL.md

It has frontmatter `name: baba-toolkit` and a description of no more than 1024 characters that
says when to use it ("before delivering a document, spreadsheet, colour palette, marketing text,
import file, schedule or any copy that states facts about a business").

The body has:

- one table: tool, what it checks, the command line;
- the meaning of PROBLEM / CHECK / OK;
- the rule: fix every PROBLEM or say in the report why it doesn't apply; never delete a sourced
  fact to satisfy the claim checker (give the source or mark it [TO CONFIRM]);
- "the scripts are in this skill's folder; run them with python3 <that folder>/scripts/<tool>.py".

It stays under about 150 lines.

### The tools

Every tool takes `--help`, which gives the usage and an example. Each prints its report and ends
with the `RESULT:` line. Exit codes follow Goal 2: 0 when the check ran, 2 when it couldn't.

Working files the tools write (page pictures, recalculated copies) go under
`/tmp/baba-work/checks/`, never next to the checked file. Files next to the checked file could end
up in the user's downloads (`/mnt/session/outputs/`).

**check_doc.py FILE [--paper a4|letter] [--png DIR]**: Word, PDF and PowerPoint.

- DOCX:
  - page size of every section (A4 expected unless `--paper letter`; Letter is a PROBLEM for
    A4);
  - a PAGE field in the footer (missing is a PROBLEM for documents over 2 pages);
  - a contents field whose shown text is empty or "Right-click…/Update field" (PROBLEM);
  - Markdown left in the text (`**`, `__`, a line starting with `#`, `[text](url)`, backticks)
    (PROBLEM);
  - text that looks like a heading but uses Normal style (a short bold line on its own)
    (CHECK);
  - images without alt text (PROBLEM);
  - text under 9 pt (PROBLEM);
  - more than 2 fonts (CHECK);
  - "Lorem ipsum", "TBD", "XXX" (PROBLEM);
  - [TO CONFIRM] and other square-bracket placeholders: counted, with the first 10 shown
    (CHECK, because they can be intentional).
- PDF:
  - page size and page count;
  - the same Markdown, placeholder and lorem checks on the extracted text;
  - characters outside the font's range in a built-in (non-embedded) font, such as ₹, Ł or ✓
    in Helvetica, which show as boxes (PROBLEM);
  - every page saved as PNG at 80 dpi into `--png` (default
    `/tmp/baba-work/checks/<file>-pages/`), with the instruction to look at them with the read
    tool.
- PPTX:
  - slide size;
  - empty placeholders ("Click to add title") (PROBLEM);
  - Markdown, placeholder and lorem checks;
  - text under 12 pt (CHECK);
  - pictures without alt text (PROBLEM);
  - a note that the slides can't be viewed as pictures without LibreOffice.

**check_xlsx.py FILE [--find LABEL]... [--expect "LABEL=VALUE"]...**: Excel.

- It recalculates with the `formulas` package into a temporary folder and reads the copy with
  openpyxl `data_only=True`.
- PROBLEM for every formula cell that shows an error (#DIV/0!, #REF!, #VALUE!, #NAME?, #N/A) or
  has no result. It names the sheet, cell and formula, up to 20, then a count.
- CHECK when the file doesn't set `fullCalcOnLoad`.
- CHECK for a row whose formulas break the pattern of the rows around it (a typed number among
  formulas).
- PROBLEM for numbers stored as text.
- `--find LABEL` prints the calculated values of every row whose first text cell matches LABEL.
  This makes "find the row by its name" one command.
- `--expect "Net profit=8150"` is a PROBLEM if the matched row's last number differs by more
  than 0.01 (a different column can be chosen with `LABEL@COLUMN`).
- A function that `formulas` can't calculate is a CHECK, naming the function and suggesting a
  pandas cross-check.

**check_contrast.py PAIR... [--palette "#hex,#hex,…"]**: colours.

- A PAIR is `"#text on #background"`. It accepts 3- or 6-digit hex, `rgb()` and `rgba()` (alpha
  is blended over the background).
- For each pair it prints the ratio, then pass or fail against 4.5:1 for normal text and 3:1 for
  large text and UI parts.
- On a fail it suggests the nearest shade of the same hue that passes 4.5:1: darker on a light
  background, lighter on a dark one.
- `--palette` prints every pair that passes, as a grid.
- PROBLEM = a pair under 4.5:1 that isn't marked `--large`.

**check_text.py [FILE | --text "…"] --kind KIND [--column NAME] [--data CSV] [--uk]**: lengths
and leftovers.

- KIND sets the limit. The kinds are:
  - meta-title, meta-description (140–160 by our rule);
  - google-headline, google-description;
  - linkedin-note, linkedin-post, linkedin-inmail-subject, linkedin-inmail-body;
  - x-post, instagram-caption, facebook-post, tiktok-caption, gbp-post;
  - email-subject, sms.

  Each limit is checked against the platform's current documentation when the tool is built,
  with the source and date in a comment next to it. Limits the platforms don't publish (for
  example the email subject) are a CHECK, never a PROBLEM.
- `--column` checks one column of a CSV, row by row.
- Placeholders (`{first_name}`, `{{company}}`, `[Name]`) are filled with the longest value of the
  same-named column in `--data`, or else 15 characters, so the length shown is the worst case.
- It also checks:
  - Instagram hashtag count (over 30 is a PROBLEM; more than 5 is a CHECK);
  - unfilled placeholders, [TO CONFIRM] and Markdown leftovers (PROBLEM in anything headed for
    an import file or a website, otherwise CHECK);
  - with `--uk`, common US spellings (color, organize, center…), as a CHECK with the UK form.

**check_csv.py FILE --for leads|buffer|gmail-drafts|generic**: import files.

There's no separate HeyReach format. No instruction asks for a HeyReach file: Sales writes one
leads CSV, and Baba maps it into HeyReach.

- The required columns for each format come from the instructions that ask for the file:
  gmail-drafts from the Support and HR instructions, leads from the Sales instructions, buffer
  from Buffer's current bulk-upload template. A roster test keeps the column names in the
  instructions and in the tool the same.
- Checks:
  - UTF-8;
  - required columns present (PROBLEM);
  - required cells empty (PROBLEM, with row numbers);
  - duplicates by email, profile_url or normalised business name (PROBLEM);
  - email and URL syntax (PROBLEM);
  - linkedin.com/in/ form for a profile_url that is filled in (PROBLEM);
  - [TO CONFIRM], unfilled placeholders or Markdown in any cell of an import file (PROBLEM);
  - per-format length limits, using the same limits table as check_text (PROBLEM).
- Per format:
  - **leads:**
    - It counts the rows by contact route: LinkedIn (profile_url), email, and website only. A row
      without a profile_url is fine; the Sales instructions keep those rows for email or a Sales
      Navigator search.
    - Every row lacking all three is a PROBLEM. Some rows lacking all three is a CHECK, with the
      count.
  - **buffer:** a post to Instagram without an image link (PROBLEM), and posting times in the
    past or in the wrong format (PROBLEM).
  - **gmail-drafts:**
    - The required columns are message_id, to, subject, body and note_for_owner. priority and
      owner_needed are optional: Support uses them and HR doesn't, and both layouts are valid.
    - A body that contains notes meant for the owner, such as "Note:" or "[owner", is a PROBLEM.
    - An empty note_for_owner where owner_needed is yes is a PROBLEM.
    - An empty `to` without a message_id is a CHECK (Baba must fill it in, which the HR
      instructions allow).

**check_dates.py FILE | --working-days N --from DATE | --add-days N --from DATE | --month YYYY-MM
[--region england|scotland|wales|northern-ireland] [--today DATE]**: dates.

- Scanning a file (text, Markdown, CSV, DOCX):
  - every date that comes with a weekday whose weekday is wrong (PROBLEM);
  - dates on a weekend or a UK bank holiday for the region (CHECK);
  - dates in the past (CHECK);
  - dates between 20 December and 2 January (CHECK: busy season and holidays).
- Dates are read as day-month (UK). `--us` switches to month-day.
- `--working-days` gives the date N working days on, skipping weekends and the region's bank
  holidays and listing the ones it skipped. `--add-days` is plain calendar days. `--month`
  prints the month with its holidays marked.
- Bank holidays come from the `holidays` package (subdivisions ENG, SCT, WLS, NIR). The tool
  prints the package version, because these lists change.

**check_claims.py OUTPUT... --facts FILE...**: facts that aren't in the brief.

- OUTPUT can be HTML, a site folder (every .html, including alt and meta text), Markdown, text,
  DOCX, PDF, CSV or JSON. FACTS are the brief, BRIEF.md, NOTES.md, Memory facts the brief pasted,
  the imported site's text and the user's uploads.
- It pulls claim-like phrases from the output:
  - numbers with a unit, currency or percent;
  - years ("since 1998");
  - ratings ("5-star");
  - counts of customers or years;
  - a fixed list of claim words: best, award-winning, only, first, largest, leading, guaranteed,
    certified, accredited, organic, handmade, hand-made, local, locally sourced, fresh, daily,
    family-run, independent, sustainable, eco-friendly, vegan, gluten-free, free delivery,
    next-day, same-day, 24/7, licensed, insured, qualified, registered.
- Each claim is looked up in the facts: numbers by value (£4.50 = 4.5), and words by the claim
  word plus a nearby noun.
- Every claim not found is a CHECK, with its sentence. The summary line says what to do: remove
  it, give its source, or mark it [TO CONFIRM].
- It never reports PROBLEM, because a sourced fact from research is legitimate.
- Its RESULT line counts the claims not found, and the instructions say every one must be
  removed, sourced or marked before delivering.
- `--allow "phrase"` marks phrases the agent has sourced.

**check_numbers.py REPORT... --data FILE... [--tolerance 0.5%]**: figures in a report against the
data behind them.

- REPORT can be DOCX, PDF, Markdown, text or HTML. DATA can be XLSX (recalculated as in
  check_xlsx, every numeric cell), CSV or JSON.
- It pulls every figure from the report: currency, percentages, and plain numbers of 10 or
  more. It skips years, dates, page and list numbers, and phone numbers.
- It matches each figure to the data:
  - at the precision the report states, so £11.5k matches 11,492.30;
  - 12% matches 0.12;
  - k, m and bn are understood.
- Figures not found in the data are a CHECK, with their sentence. The rule in the instructions
  is that every key figure in a summary is also in the workbook, so the tool enforces that the
  numbers can be traced back.
- The same label with different figures, in one report or across several, is a PROBLEM: for
  example "Net profit £8,150" in the DOCX and "Net profit £8,510" in the PDF. A label is the
  2–4 words before the figure, normalised.

**check_privacy.py FILE|FOLDER... [--facts FILE...] [--for leads|drafts|public|internal]**:
personal data and secrets where they shouldn't be.

- It finds:
  - email addresses and UK and international phone numbers (via the `phonenumbers` package);
  - card numbers (Luhn-checked);
  - IBANs (checksum-checked);
  - sort code and account number pairs;
  - National Insurance numbers;
  - dates of birth next to "DOB" or "born";
  - secret keys and tokens: the `sk-…`, `sk_live_…`, `AKIA…`, `ghp_…` and `xoxb-…` patterns, and
    long random strings assigned to names like key, secret or token.
- The business's own contact details are allowed when they appear in `--facts`.
- Severity:
  - card numbers, bank details, NI numbers and secrets are a PROBLEM anywhere;
  - emails and phone numbers are a PROBLEM in `--for public` (a site folder, a post, a chart's
    data) and a CHECK in `--for internal`;
  - in `--for leads` and `--for drafts` they are expected in their own columns (email, to,
    profile_url) and checked only in the other columns. A bank number repeated in a reply's body
    is a PROBLEM.
- Images aren't read; the tool says so when a folder has charts or pictures.

**check_uk_details.py FILE|FOLDER... [--facts FILE...]**: UK business details, format only.

- Company registration numbers: 8 characters, either 8 digits or a prefix (SC, NI, OC, SO, NC,
  LP, SL, NL, R, …) and digits.
- VAT numbers: GB plus 9 digits with the modulus-97 check (both the old and the 9755 variant),
  the 12-digit branch form, GBGD/GBHA, and XI for Northern Ireland.
- UK phone numbers: length and type via `phonenumbers`.
- Postcodes: the official format, including the missing-space case.
- ICO registration numbers: Z plus 7 characters.
- Charity numbers: England and Wales, and Scotland (SC0 plus 5 digits).
- FCA firm reference numbers.
- Sort codes: 00-00-00.
- A wrong format or failed check digit next to its label ("Company No", "VAT", "ICO") is a
  PROBLEM.
- The same kind of detail written two different ways is a PROBLEM, in one file or across files:
  for example company number 12345678 on one page and 12345687 on another.
- With `--facts`, any detail that differs from the brief is a PROBLEM.
- It prints that it checks format only: without internet it can't confirm with Companies House
  or HMRC.

**check_plain.py FILE [--for public|business|legal|support|job-ad]**: plain English.

- It prints:
  - the Flesch reading-ease score and its target for the audience (public 60 or more, legal
    and support 50 or more, business 40 or more);
  - the average sentence length;
  - every sentence over 25 words, with the longest first;
  - passive constructions (estimated);
  - legalese and jargon from a fixed list, each with a plain alternative (hereinafter,
    aforementioned, pursuant to, notwithstanding, utilise, commence, in order to, leverage,
    synergy…);
  - blocks in capitals;
  - "click here" link text.
- For job ads it adds words that can put people off or suggest age or sex discrimination under
  the Equality Act 2010: young, energetic, recent graduate, digital native, rockstar, ninja,
  manpower, salesman. Each is shown with a neutral alternative.
- Everything is a CHECK, because it's judgement. The one exception is a score more than 15
  points under the target, which is a PROBLEM: the text is far too hard for its readers.

**check_brief.py --checklist CHECKLIST.md OUTPUT... | --draft BRIEF.md**: is everything the brief
asked for there?

- `--draft BRIEF.md` writes `CHECKLIST.draft.md`:
  - one line per bullet and heading in the brief;
  - one line per hard fact in it (phone, email, address, prices, times, dates, names in
    quotes), each with the words that would prove it.

  The agent edits this (removing what doesn't apply to this piece of work) and saves it as
  CHECKLIST.md.
- The line format is `- <what> :: <term> | <term>`. Any one term proves it; a second `::` group
  means both groups must match. Hard facts are matched after normalising spaces, dashes and
  case.
- Each item is FOUND (with the file it was found in) or MISSING (PROBLEM).
- The instructions say: write the checklist before starting the work, and run the tool before
  reporting.

**make_images.py COMMAND …**: pictures (Pillow, plus pillow-heif for iPhone photos).

- `resize IN... --out DIR [--max 1600] [--webp]`: turns each picture the right way up, removes
  all metadata (including the GPS location), converts HEIC, and saves at quality about 80. It
  prints the size before and after.
- `strip IN...`: removes metadata only.
- `icons --text "B" --bg "#hex" --fg "#hex" --set expo|pwa|favicon --out DIR`:
  - expo: icon.png 1024, adaptive-icon.png 1024 with a safe-zone foreground, splash-icon.png
    and favicon.png 48;
  - pwa: 192, 512, maskable 512 and apple-touch 180;
  - favicon: favicon.ico with 16, 32 and 48.

  It checks the colour pair with the same code as check_contrast (under 3:1 is a PROBLEM).
  `--logo FILE` uses a logo instead of the text.
- `card --title "…" [--subtitle "…"] --bg --fg --size
  instagram-square|instagram-portrait|story|linkedin|facebook|x|og [--logo FILE] [--font TTF]
  --out FILE`: a social card. Text is wrapped inside safe margins, and the colours are checked
  as above.
- `check IN...`: dimensions, file size, format and whether there's GPS data. GPS in a public
  picture is a PROBLEM, and so is a file over the platform's size limit for `--size`.
- Font: `--font` if given, otherwise DejaVu Sans. The builder decides whether to ship that font
  in the toolkit (its licence allows it, at about 750 KB) or install it on first use.

### What changes in the agents' instructions (baba/team.mjs)

There is one shared line in the "Your standard" block (EXCELLENCE_RULE), which every specialist
has:

> TOOLKIT: the baba-toolkit skill has checkers for documents, spreadsheets, figures, colours,
> text lengths, plain English, import files, dates, claims, personal data, UK business details
> and the brief, plus an image helper. Before you report, run the ones that fit what you made.
> Fix every PROBLEM line and look at every CHECK line, and say in your report which checks you
> ran. A tool's findings are in its RESULT line, not its exit code. If the skill isn't there,
> do the same checks by hand as these instructions describe.

Then one short line in each agent's delivery section, naming the tools that fit:

| Agent | Tools |
|---|---|
check_brief is in every row: the agent drafts the checklist first and runs it before reporting.

| Agent | Tools (besides check_brief) |
|---|---|
| Writer | check_doc, check_claims, check_numbers, check_plain, check_uk_details |
| Legal | check_doc, check_dates, check_claims, check_plain (legal), check_uk_details, check_privacy |
| HR | check_doc, check_text (job ad), check_plain (job-ad), check_csv gmail-drafts, check_dates, check_privacy |
| Finance | check_xlsx, check_numbers, check_doc (PDF), check_dates, check_privacy |
| Data | check_xlsx, check_numbers, check_doc (PDF), check_privacy |
| Sales | check_csv leads, check_text linkedin-note, check_dates, check_doc, check_claims |
| Marketing | check_text, check_doc, check_claims, check_plain |
| Social | check_text, check_csv buffer, check_dates, check_contrast, make_images (cards), check_claims |
| Support | check_csv gmail-drafts, check_dates, check_claims, check_plain (support), check_privacy |
| Designer | check_contrast, make_images (logo checks, cards), check_claims (brand copy) |
| Website | check_contrast, check_text meta-title/meta-description, check_claims, check_uk_details, check_privacy (site folder), make_images resize |
| Mobile | check_contrast, make_images icons/resize, check_claims, check_privacy (secrets in code) |
| QA Reviewer | check_contrast, check_claims, check_uk_details, check_privacy as part of its review; check_doc and check_numbers for documents |
| Research | check_doc, check_claims (with its sources as facts), check_numbers |

Specialists run in parallel in one workspace. So an agent that gets a brief only as a message
saves it to its own file, `/tmp/baba-work/briefs/<agent>-<short task name>.md`, or uses the
project's BRIEF.md, before running check_claims or check_brief.

### What changes in setup (scripts/setup-baba.mjs)

1. Before the environment and the agents, it works out the toolkit fingerprint (a sha256 of every
   file in `baba/toolkit/`).
   - `__pycache__` and other generated files are left out of both the fingerprint and the
     upload.
   - If `baba.lock.json` has `toolkit.id` and the same `toolkit.hash`, it reuses
     `toolkit.version`.
   - If the hash differs, it calls `client.skills.versions.create(id, { files })`, and the new
     version's `id` becomes `toolkit.version`.
   - If there's no id, it calls `client.skills.create({ display_name: "Baba toolkit", files })`,
     and the skill's `latest_version_id` becomes `toolkit.version`. Versions are pinned by that
     id; there's no numeric version field.
   - It saves `{ id, version, hash }` to the lock straight away.
2. The files are sent as `File` objects named `baba-toolkit/<relative path>`, so the folder
   structure survives (the SDK sends a `File`'s name as given).
3. If the upload fails, it prints "Couldn't upload the Baba toolkit: <message>" and exits before
   any agent is updated.
4. Every specialist's config gets
   `skills: [{ type: "custom", skill_id: toolkit.id, version: toolkit.version }]` through one
   exported helper (`withToolkit(config, toolkit)` in baba/team.mjs). It is unit-tested, and it
   keeps any other skills an agent may get later. Baba's own config gets no skills.
5. `teamVersion()` also hashes `baba/toolkit/**`. Changing a tool then marks the agents out of
   date in Admin → System health, as instruction changes do today.

### Tests and checks (all runnable here)

- **tests/toolkit/selftest.py:**
  - builds files with every fault (a US Letter DOCX with no PAGE field and `**bold**`, an empty
    TOC, a PDF with ₹ in Helvetica, a workbook with #DIV/0! and a number stored as text, a leads
    CSV with no contact route and a duplicate, a Buffer CSV with an Instagram row and no image, a
    drafts CSV with an owner note in the body, a text with "Monday 15 December 2026" (a
    Tuesday), a page that says "baked daily" with a brief that doesn't);
  - also builds a clean version of each file;
  - asserts every expected PROBLEM/CHECK line appears for the faulty files and none for the
    clean ones.
- **A unit test (tests/unit/toolkit.test.ts), node:test through tsx like the rest of the repo's
  tests:**
  - SKILL.md frontmatter: the name is `baba-toolkit` and the description is no more than 1024
    characters;
  - every script SKILL.md names exists;
  - `withToolkit` adds the skill to every specialist and none to Baba;
  - the CSV column names in check_csv match the instructions;
  - the toolkit is under 2 MB (more if a font is shipped).

  It also runs selftest.py when `python3` with the packages is available, and is skipped with a
  message otherwise.
- **The roster test:** the TOOLKIT line is in every specialist, and every prompt stays at 90,000
  characters or less.
- **The setup upload logic** is tested with a fake client: first run creates, an unchanged hash
  reuses the version, a changed hash makes a new version, and an upload error stops before any
  agent update. To make this testable, it is split into a small exported function.
- **Before reporting it done:** `npm test`, `npx tsc --noEmit`, eslint on the changed files,
  `npm run build`.
- **Docs:** a CHANGELOG section (`## 2027-01-03`), the test count in IMPLEMENTATION_STATUS, a line
  in ADMIN_GUIDE (setup now uploads the toolkit) and TROUBLESHOOTING (what to do if the toolkit
  upload fails).

### The toolkit check (`npm run baba:check-toolkit`)

A new script, scripts/check-toolkit.mjs.

- It reads the Writer's agent id and the environment id from baba.lock.json, then starts one
  session with the Writer.
- It asks the Writer to run check_contrast from the baba-toolkit skill on `#767676 on #ffffff`
  and reply with the RESULT line and the ratio.
- It waits for the reply. It passes if the reply contains 4.54 (the known ratio), then archives
  the session.
- It prints PASS or FAIL in plain words, with what to do on a FAIL.
- It costs a few cents and needs only ANTHROPIC_API_KEY, which setup already uses.
- It is also the gate for moving the website QA tools (phase 5).

### How the owner checks it on their machine

1. Run `npm run baba:setup`. It prints "Uploaded Baba toolkit: skill_… (version …)", then the
   agents as before.
2. Run `npm run baba:check-toolkit`. It should print PASS.
3. Optionally, ask Baba for something long enough to go to a specialist, such as a two-page
   business plan as a Word file. Baba writes short documents itself, and Baba doesn't have the
   toolkit. The report should say which checks ran.
4. If the check prints FAIL, send me what it and setup printed. The instructions' by-hand
   fallback keeps the work as good as it is today in the meantime.

## Phases

1. **Toolkit base:** the folder, SKILL.md, `_common.py`, the setup upload, `withToolkit`, the team
   fingerprint, and the unit test with the fake client.
2. **The first seven tools:** check_doc, check_xlsx, check_contrast, check_text, check_csv,
   check_dates and check_claims. Each is tested with the selftest and run on the deep-test
   outputs to find false alarms.
3. **The next six:** check_numbers, check_privacy, check_uk_details, check_plain, check_brief
   and make_images. They are tested the same way.
4. **Instructions and checks:**
   - the TOOLKIT line and each agent's tool line;
   - the check_css exit-code fix;
   - `npm run baba:check-toolkit`;
   - the roster tests, docs, CHANGELOG and team version;
   - the full check run (tests, types, lint, build), then commit and push.
5. **Re-run the deep tests** (the owner asked for this), the same way as in December:
   - Runners do the same trap tasks with the new instructions, with the toolkit at a local path
     standing in for the skill's folder.
   - Independent graders score them against TRAPS.md.
   - The scores are compared with December's.
   - Anything new is fixed at its cause.
   - About 10 subagents.
6. **Move the website QA tools into the toolkit.** The owner asked for this. It waits until the
   owner's `npm run baba:check-toolkit` prints PASS. Then:
   - the five QA files move to `baba/toolkit/qa/`;
   - the Website Builder and QA Reviewer instructions replace the embedded code with "copy the
     toolkit's qa folder to /tmp/baba-work/qa-tools and npm install";
   - the roster test checks that the prompts shrank;
   - the team version is updated.

## Left to the builder

- The exact regular expressions and claim-word lists, tuned against the deep-test outputs in the
  scratchpad (`deeptest/runs/*`) so they catch the real misses without false alarms. Every
  deep-test output that graded 9 or more should give no PROBLEM lines.
- The current platform text limits, verified on the platforms' own pages when built.
- Buffer's current bulk-upload columns, verified when built.
- The exact wording of each agent's one-line tool mention, within the table above.

## Calls I made (the owner can overrule any of them)

- **Exit codes:** a tool exits 0 when its check ran, so findings never show as failed steps or
  admin errors. check_css.py moves to the same rule.
- **No HeyReach CSV format:** the leads check covers it. A row without a LinkedIn profile is
  allowed, as the Sales instructions say.
- **The Gmail drafts check accepts both layouts:** Support's, with priority and owner_needed, and
  HR's, without them.
- **Briefs are saved one file per agent and task**, because specialists work side by side in one
  workspace.
- **Page pictures and other working files go under /tmp/baba-work/checks/**, never into the
  user's downloads.
- **The website QA tools move last**, after `npm run baba:check-toolkit` passes on the owner's
  machine.
- **The deep-test re-run** uses about 10 subagents, like December's.
