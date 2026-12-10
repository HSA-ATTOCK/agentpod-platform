# Baba Toolkit Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Give every specialist agent a "baba-toolkit" skill of 13 checking tools. `npm run baba:setup` uploads the skill, the agents run the tools before they report, and real-agent tests prove it on Claude Haiku 5.5 at low effort.

**Architecture:**
- The tools are standalone Python 3 scripts in `baba/toolkit/scripts/`. They share one helper, `_common.py`, for report lines, package install, text extraction, colours and numbers.
- `scripts/toolkit-skill.mjs` fingerprints and uploads the folder through the Skills API. `withToolkit()` in `baba/team.mjs` attaches the pinned version to every specialist.
- `tests/toolkit/selftest.py` builds faulty and clean sample files and checks each tool's output. A node:test file checks the structure and runs the selftest when Python is available.

**Tech Stack:**
- Python 3 with python-docx, python-pptx, openpyxl, formulas, pypdf, pypdfium2, holidays, phonenumbers, Pillow and pillow-heif.
- Node ESM with @anthropic-ai/sdk 1.12.0 (`client.skills.*`, `client.beta.agents/sessions/environments.*`).
- node:test through tsx.

**Spec:** `docs/superpowers/specs/2026-12-10-agent-toolkit-design.md`

## Global Constraints

- **Report format.** Every tool prints `PROBLEM: …`, `CHECK: …` or `OK: …` lines and ends with exactly one line, `RESULT: <n> problem(s), <m> check(s)`.
- **Exit codes.** A tool exits 0 when its check ran, whatever it found. It exits 2 only when it couldn't run (unreadable file, wrong option). Exit 1 is never used.
- **Help.** Every tool answers `--help` with its usage and one example.
- **Working files.** They go under `$BABA_CHECKS_DIR` (default `/tmp/baba-work/checks/`), never next to the checked file and never in `/mnt/session/outputs/`.
- **Missing packages.** They are installed by `_common.ensure()` with `pip install -q --disable-pip-version-check <pkg>`, which prints one line `Installing <pkg> (first use)…`.
- **Imports.** Each script starts with `sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))` before `import _common`.
- **Skill metadata.** The skill name is `baba-toolkit`, set in SKILL.md frontmatter and as the folder name in the upload. The description is 1024 characters or fewer. The upload names files `baba-toolkit/<relative path>`.
- **What's excluded.** `__pycache__`, `*.pyc` and `.DS_Store` are left out of the fingerprint, the upload and the team version.
- **Size.** The whole toolkit is under 2 MB.
- **Instructions.** Every specialist prompt stays at 90,000 characters or fewer. Baba gets no skills.
- **Live tests:**
  - `claude-haiku-5-5`, effort `low`, only;
  - test copies only: the skill is named `baba-toolkit-test`, agents are named `TEST toolkit – <name>`, and the environment is named `Baba toolkit test`;
  - each session has `budget.max_list_cost` $0.50;
  - stop if the summed `usage.list_cost` passes $5;
  - everything created is deleted or archived at the end, even after a failure;
  - never read `baba.lock.json`'s real agents for live tests, and never print the key.
- **Repo rules:**
  - after any change under `baba/`, run `node scripts/team-version.mjs`;
  - the CHANGELOG section is `## 2027-01-03`;
  - IMPLEMENTATION_STATUS shows the new test count;
  - commit and push after each task (fetch and rebase first);
  - don't run prettier;
  - no model names in commits or code comments, except the model id the live test pins.

## Review Focus

1. **A good document gets no PROBLEM lines.** Every deep-test output graded 9 or more (in the
   scratchpad's `deeptest/runs/*/outputs`) must produce 0 PROBLEM lines from each tool that
   applies. This is pinned in Task 15.
2. **Odd input files.** A CSV with a UTF-8 BOM, semicolons or Windows line endings; a DOCX with
   no footer at all; an encrypted or image-only PDF; an XLSX with no formulas. Each one gives a
   clear CHECK or "nothing to check" line, never a Python traceback. Pinned by the
   `case_odd_inputs` selftest in Task 1, which grows in each tool task.
3. **The upload can fail halfway.** The `versions.create` call succeeds, then the process dies
   before the lock is saved. The next run must not create a second skill. The lock gets its
   `id` straight after `skills.create`, and a re-run with the same id only adds a version. Pinned
   in Task 2's "id saved before agents" test.
4. **Placeholders in templates.** A value like `{first_name}` or `[Name]` is not a fact,
   and `__baba_site__` and `/__baba_base__` are not errors. check_claims, check_privacy and
   check_text ignore them. Pinned in the Task 5 and Task 10 selftests.
5. **UK formats.** "£1,234.50", "1.2k", "12%", "Tue 15 Dec" and "15/12/2026" (day first) are read
   the UK way in check_numbers and check_dates. Pinned in the Task 7 and Task 9 selftests.

---

### Task 1: Toolkit base (folder, shared helper, selftest runner, fingerprint)

**Files:**
- Create: `baba/toolkit/SKILL.md`, `baba/toolkit/scripts/_common.py`
- Create: `tests/toolkit/selftest.py`, `tests/unit/toolkit.test.ts`
- Modify: `baba/team-version.mjs` (also hash `toolkit/**`, without pycache), `.gitignore` (add `__pycache__/`)
- Regenerate: `src/generated/team-version.json`

**Interfaces (Produces), in `_common.py`:**
- `class Report`:
  - `problem(msg: str)`, `check(msg: str)` and `ok(msg: str)` print the line;
  - `finish() -> NoReturn` prints the RESULT line and calls `sys.exit(0)`.
- `usage_error(msg: str) -> NoReturn` prints `ERROR: <msg>` to stderr and exits 2.
- `ensure(module: str, pip_name: str | None = None) -> ModuleType`
- `checks_dir(*parts: str) -> pathlib.Path` creates `$BABA_CHECKS_DIR/<parts>`.
- `extract_text(path: str) -> list[tuple[str, str]]` returns `(where, text)` pairs:
  - `where` is `"page 3"`, `"paragraph 12"`, `"row 4, column body"` or `"about.html"`;
  - it handles .txt, .md, .html/.htm (visible text plus `alt` and the meta description), site
    folders (every .html), .docx (body, tables, headers and footers), .pdf, .pptx, .csv and
    .json (string values);
  - it raises `ValueError` for any other type.
- `parse_colour(s: str) -> tuple[float, float, float, float]` takes `#rgb`, `#rrggbb`,
  `rgb()` or `rgba()`.
- `contrast_ratio(fg: str, bg: str) -> float`: alpha is blended over bg, using the WCAG 2.x
  relative luminance.
- `find_numbers(text: str) -> list[Num]`, where
  `Num = (value: float, raw: str, unit: str in {"£","$","€","%",""}, start: int, decimals: int, scale: str in {"","k","m","bn"})`.
  It skips years 1900–2100 written without a unit, dates and phone numbers.
- `TEXT_LIMITS: dict[str, tuple[int | None, int | None, str]]` maps a kind to
  `(min, max, source note)`. It is filled in Task 6, and this task creates it empty.
- `strip_placeholders(text: str) -> str` removes `{x}`, `{{x}}`, `[Name]`-style tokens,
  `https://__baba_site__` and `/__baba_base__`.

In `tests/toolkit/selftest.py`:
- `run(tool: str, *args: str) -> tuple[int, str]` runs `python3 baba/toolkit/scripts/<tool>.py`
  with `BABA_CHECKS_DIR` set to a temp folder.
- `expect(out: str, *needles: str)` and `expect_none(out: str, prefix: str = "PROBLEM:")` are
  the assertions.
- `CASES: dict[str, list[Callable]]`: each tool task appends its cases. `python3
  tests/toolkit/selftest.py [tool]` runs all cases, or one tool's, prints `PASS`/`FAIL <name>`
  for each, and exits 1 on any failure.

- [ ] **Step 1: Write the failing tests** in `tests/unit/toolkit.test.ts`:
  - `"the toolkit skill is well formed"`:
    - the frontmatter `name` is `baba-toolkit` and the description is 1–1024 characters;
    - every `scripts/<x>.py` named in SKILL.md exists, and every script except `_common.py` is
      named in SKILL.md;
    - the total size is under 2 MB.
  - `"the team version covers the toolkit"`: write a temp copy of `baba/` with one changed
    toolkit byte, and `teamVersion(tempDir)` differs. Then add a `__pycache__/x.pyc`, and it
    stays the same.
  - `"the toolkit selftest passes"`:
    - skipped with a message unless `python3 -c "import docx, openpyxl, pypdf, pypdfium2, formulas, PIL"` exits 0;
    - otherwise `spawnSync("python3", ["tests/toolkit/selftest.py"])` exits 0.

  In `selftest.py`, add `case_common()`:
  - `contrast_ratio("#767676", "#ffffff")` rounds to 4.54;
  - `find_numbers("£11.5k and 12% in 2026")` gives the values 11500 and 12 and skips 2026;
  - `extract_text` on a 2-paragraph DOCX gives both paragraphs.

  Also add `case_odd_inputs()`: a `.xyz` file makes a tool exit 2 with `ERROR:` (run it against
  check_doc once Task 3 exists; until then it's a placeholder that is skipped).
- [ ] **Step 2: Run it and see it fail.** Run `npm test -- --test-name-pattern toolkit`. Expected:
  FAIL (no SKILL.md).
- [ ] **Step 3: Implement `_common.py`, the SKILL.md skeleton and the teamVersion change.**
  - SKILL.md has the table of tools, filled in as each task lands; the PROBLEM/CHECK/OK
    meanings; the fix-or-explain rule; "never delete a sourced fact to satisfy check_claims";
    and "run: `python3 <this skill's folder>/scripts/<tool>.py --help`".
  - `teamVersion` walks `toolkit/` recursively, skipping the excluded names.
- [ ] **Step 4: Run it and see it pass.** Run `npm test` and `python3 tests/toolkit/selftest.py
  common`. Expected: all pass, and team-version.test passes after `node
  scripts/team-version.mjs`.
- [ ] **Step 5: Commit** with "Toolkit base: shared helper, selftest runner, team version covers
  the toolkit".

### Task 2: Upload the toolkit in setup and attach it to every specialist

**Files:**
- Create: `scripts/toolkit-skill.mjs`, `tests/unit/toolkit-skill.test.ts`
- Modify: `scripts/setup-baba.mjs` (call before step 1), `baba/team.mjs` (export `withToolkit`)

**Interfaces:**
- Produces (`scripts/toolkit-skill.mjs`):
  - `toolkitFiles(dir = "baba/toolkit", skillName = "baba-toolkit") -> { name: string, data: Buffer }[]`
    returns names like `baba-toolkit/scripts/check_doc.py`, sorted. If `skillName` differs from
    `baba-toolkit`, SKILL.md's `name:` line is rewritten to that name.
  - `toolkitHash(files) -> string` is the first 16 hex characters of the sha256 over the names
    and contents.
  - `async syncToolkit(client, lock, { dir, skillName, displayName, save, log }) -> { id, version, hash }`
    works through `lock.toolkit`:
    - same hash: reuse;
    - an id with a different hash: `client.skills.versions.create(id, { files })`, and version
      is that result's `.id`;
    - no id: `client.skills.create({ display_name, files })`, then set `lock.toolkit.id` and call
      `save()` before anything else, and version is `latest_version_id`.

    Files are sent as `new File([data], name)`. On error it throws
    `Error("Couldn't upload the Baba toolkit: " + message)`.
- Produces (`baba/team.mjs`):
  - `withToolkit(config, toolkit) -> config` returns a copy whose `skills` is the config's own
    skills without any earlier `baba-toolkit` entry, plus
    `{ type: "custom", skill_id: toolkit.id, version: toolkit.version }`.

- [ ] **Step 1: Write the failing tests** with a fake client that records calls:
  - `"first run creates the skill and saves its id before anything else"`: the `save` calls show
    the id saved before `versions.create` or any agent call; there's one `skills.create`; and
    `version === "skillver_1"`.
  - `"same files reuse the pinned version"`: there are no calls.
  - `"changed files add a version to the same skill"`: there's one `versions.create(id)`, and the
    version updates.
  - `"an upload error stops with a clear message"`: it rejects with `/Couldn't upload the Baba
    toolkit/`.
  - `"files keep the skill folder in their names"`: every name starts with `baba-toolkit/`,
    there's no `__pycache__`, and `skillName: "baba-toolkit-test"` rewrites `name:` in SKILL.md.
  - `"withToolkit adds the skill once"`: applied twice there's still one entry, and other skills
    are kept.
- [ ] **Step 2: Run it and see it fail.** Run `npm test -- --test-name-pattern "toolkit|withToolkit"`.
  Expected: FAIL (module missing).
- [ ] **Step 3: Implement `toolkit-skill.mjs` and `withToolkit`, and wire up setup-baba.mjs.**
  - `main()` first runs `const toolkit = await syncToolkit(client, lock, { save: saveLock, log: console.log })`,
    and prints `Uploaded Baba toolkit: <id> (version <version>)` or `Baba toolkit unchanged: …`.
  - On error it calls `console.error(message)` and `process.exit(1)` before the environment step.
  - `withModel` becomes `withToolkit(withModel(key, config), toolkit)` for specialists only.
- [ ] **Step 4: Run it and see it pass.** Run `npm test`, then `npx eslint scripts/toolkit-skill.mjs
  scripts/setup-baba.mjs baba`. Expected: pass and no lint errors.
- [ ] **Step 5: Commit** with "Setup uploads the Baba toolkit skill and attaches it to every
  specialist".

### Tasks 3–14: one task per tool

Every tool task has the same shape. The spec section for the tool sets every rule and severity.
Each line below names the fault cases (`case_<tool>_*`, which must give the quoted line), the
clean case (no PROBLEM lines) and the packages the tool needs.

- **Step 1:** add the cases to `selftest.py`, build their sample files in code, and add one odd
  input case.
- **Step 2:** run `python3 tests/toolkit/selftest.py <tool>`. Expected: FAIL.
- **Step 3:** implement `baba/toolkit/scripts/<tool>.py` with `--help`, and add its row to the
  SKILL.md table.
- **Step 4:** the selftest passes. Then run the tool on the matching deep-test outputs (see
  Task 15). Any PROBLEM line on an output graded 9 or more is a false alarm: fix the rule and
  add that file's pattern as a clean case.
- **Step 5:** run `node scripts/team-version.mjs`, then commit with "Toolkit: <tool>".

| Task | Tool | Fault cases → expected line | Clean case | Packages |
|---|---|---|---|---|
| 3 | check_doc | Letter-size DOCX → `PROBLEM: page size is US Letter`; 3-page DOCX without a PAGE field → `PROBLEM: no page numbers`; TOC field with no result → `PROBLEM: contents page is empty`; `**bold**` → `PROBLEM: Markdown`; picture without alt → `PROBLEM: … alt text`; 8 pt run → `PROBLEM: … under 9 pt`; PDF with ₹ in Helvetica → `PROBLEM: … may show as boxes`; PPTX "Click to add title" → `PROBLEM: empty placeholder`; 2 × [TO CONFIRM] → `CHECK: 2 [TO CONFIRM]` | A4 DOCX with a PAGE footer, Heading styles and a pre-filled TOC; DejaVu PDF | python-docx, python-pptx, pypdf, pypdfium2 |
| 4 | check_xlsx | `=1/0` → `PROBLEM: … #DIV/0!`; "12" stored as text → `PROBLEM: number stored as text`; no fullCalcOnLoad → `CHECK: fullCalcOnLoad`; a typed number among formulas → `CHECK: … breaks the pattern`; `--expect "Net profit=100"` against 90 → `PROBLEM: Net profit is 90, expected 100`; `--find "Net profit"` prints its values | A workbook with correct SUMs, `--expect` matching | openpyxl, formulas |
| 5 | check_contrast | `"#D2452B on #FFF8EE"` → `PROBLEM: 3.97:1` plus `try #…`, and the suggestion itself passes 4.5; `--large` at 3.5 → OK; `rgba(0,0,0,.4) on #fff` blended; `--palette` grid | `#1F2937 on #FFFFFF` | none |
| 6 | check_text | 170-character meta-description → `PROBLEM: 170 characters (140–160)`; LinkedIn note with `{first_name}` and `--data` longest name over the limit → `PROBLEM: … worst case`; 31 hashtags → `PROBLEM`; `color` with `--uk` → `CHECK: colour`; [TO CONFIRM] in `--for import` → `PROBLEM` | 150-character meta description | none |
| 7 | check_csv | `--for leads` with no contact route on any row → `PROBLEM: no row has a contact route`; duplicate business name → `PROBLEM: duplicate`; a row without profile_url but with an email → no PROBLEM; `--for buffer` Instagram row without an image → `PROBLEM`; a past time → `PROBLEM`; `--for gmail-drafts` body with "Note:" → `PROBLEM`; HR layout (no owner_needed) → no PROBLEM; BOM and semicolon file read correctly | Valid files in each format | none |
| 8 | check_dates | "Monday 15 December 2026" → `PROBLEM: 15 December 2026 is a Tuesday`; 25/12/2026 → `CHECK: … Christmas Day`; `--working-days 3 --from 2026-12-23 --region england` → `2026-12-30` with skipped days listed; a past date with `--today` → `CHECK` | "Tuesday 15 December 2026" | holidays |
| 9 | check_claims | "baked daily" not in facts → `CHECK: … daily`; "since 1998" not in facts → `CHECK`; "£4.50" with "4.5" in facts → no line; `--allow "baked daily"` → no line; a site folder reads alt and meta text; placeholders ignored | Output whose claims all appear in the facts | python-docx, pypdf |
| 10 | check_numbers | Report "Net profit £8,510" with "Net profit £8,150" in a second report → `PROBLEM: Net profit … 8,510 … 8,150`; "£11.5k" matches 11,492.30; "12%" matches 0.12; 9,999 not in data → `CHECK`; page numbers and years ignored | Report whose figures all appear in the data XLSX | openpyxl, formulas, python-docx, pypdf |
| 11 | check_privacy | Card 4111 1111 1111 1111 → `PROBLEM: card number`; GB IBAN → `PROBLEM`; `sk_live_…` in a .ts file → `PROBLEM: secret`; customer email `--for public` → `PROBLEM`; the business's own email in `--facts` → no line; `--for drafts` email in `to` → OK, in `body` → `CHECK`; sort code plus account number in body → `PROBLEM` | Site folder with only the business's contact details | phonenumbers |
| 12 | check_uk_details | VAT GB123456789 with a bad check digit → `PROBLEM: VAT number fails its check`; company number 1234567 (7 digits) → `PROBLEM`; 12345678 on one page and 12345687 on another → `PROBLEM: … written two ways`; postcode "SW1A1AA" → `CHECK: … space`; differs from `--facts` → `PROBLEM`; prints "format only" | Valid VAT, company number, phone and postcode | phonenumbers |
| 13 | check_plain | A 45-word sentence → `CHECK: 45 words`; "hereinafter" → `CHECK: … plain alternative`; `--for job-ad` "young and energetic" → `CHECK: … Equality Act`; text scoring 20 for `--for public` → `PROBLEM` | A plain paragraph scoring 60 or more | none |
| 14 | check_brief, make_images | check_brief: `--draft` on a brief with a phone, a price and 3 bullets writes `CHECKLIST.draft.md` with those 5 items; a checklist item missing from the output → `PROBLEM: MISSING`; found → `OK: FOUND … in about.html`. make_images: `resize` on a JPEG with GPS EXIF gives an output without EXIF at ≤1600 px; `icons --set expo` writes icon.png 1024² and adaptive-icon.png 1024²; `#777 on #888` → `PROBLEM: contrast`; `check` on a GPS photo → `PROBLEM: GPS` | A checklist all found; a clean resize | Pillow, pillow-heif |

### Task 15: False-alarm sweep on the December deep-test outputs

**Files:**
- Create: `tests/toolkit/sweep.py`. It is not committed with data: it reads the scratchpad path
  given as an argument.
- Modify: tool rules as found.

- [ ] **Step 1:** `python3 -I tests/toolkit/sweep.py <scratchpad>/deeptest/runs` runs every tool
  that applies to every output file. For example: check_doc on .docx and .pdf, check_xlsx on
  .xlsx, check_csv on files whose names match leads, drafts or buffer, and check_claims with
  that run's brief from the kit as facts. It prints a table of tool, file and the counts of
  problems and checks.
- [ ] **Step 2:** Compare with `grading/GRADE-A.md` and `GRADE-B.md`.
  - Each miss the graders found that a tool could catch should show as a PROBLEM or CHECK.
    Examples: Sales' US Letter DOCX, the empty contact routes, the Mobile 3.97:1 pair (from the
    source), and "baked daily".
  - Outputs graded 9 or more should show 0 PROBLEM lines.
- [ ] **Step 3:** Fix each false alarm or miss in its tool, adding a selftest case for each one.
  Re-run until both conditions hold.
- [ ] **Step 4:** Commit with "Toolkit: tuned against the December deep-test outputs".

### Task 16: Agent instructions and the check_css exit code

**Files:**
- Modify: `baba/team.mjs` (EXCELLENCE_RULE, each specialist's delivery section), `baba/qa-tools/check_css.py`
- Test: `tests/unit/team-roster.test.ts`

- [ ] **Step 1: Write the failing tests:**
  - `"every specialist is told about the toolkit"`: every specialist system prompt includes
    `TOOLKIT: the baba-toolkit skill` and `RESULT line`, and Baba's prompt doesn't.
  - `"each specialist names the tools that fit its work"`: the table in spec § "What changes in
    the agents' instructions" as a key → tool-names map, asserted with `includes`.
  - `"briefs are saved per agent"`: the prompts that mention check_claims include
    `/tmp/baba-work/briefs/`.
  - `"the drafts.csv columns match check_csv"`: parse the `REQUIRED["gmail-drafts"]` list from
    check_csv.py with a regex. Every column appears in the Support and HR prompts.
  - `"check_css reports without failing"`: check_css.py contains no `sys.exit(1)`.
  - The existing size test still holds: 90,000 characters or fewer.
- [ ] **Step 2: Run it and see it fail.** Run `npm test -- --test-name-pattern "toolkit|tools that
  fit|briefs|drafts.csv|check_css"`.
- [ ] **Step 3: Implement.**
  - Add the TOOLKIT paragraph from spec § "What changes in the agents' instructions" to
    EXCELLENCE_RULE, word for word.
  - Add one line per specialist naming its tools, plus check_brief.
  - check_css.py prints `RESULT: n problem(s)` and exits 0.
  - Update the QA tool wording in team.mjs that relied on its exit code, if any.
- [ ] **Step 4: Run it and see it pass.** Run `npm test`, then `node scripts/team-version.mjs`. Print
  each prompt's size: no prompt may be over 90,000 characters, and none should grow by more than
  1,500.
- [ ] **Step 5: Commit** with "Agents use the toolkit before they report; check_css reports
  instead of failing".

### Task 17: `npm run baba:check-toolkit` (the owner's check)

**Files:**
- Create: `scripts/check-toolkit.mjs`, `scripts/lib/run-session.mjs`
- Modify: `package.json` (`"baba:check-toolkit": "node --env-file-if-exists=.env.local scripts/check-toolkit.mjs"`)
- Test: `tests/unit/toolkit-skill.test.ts`

**Interfaces (Produces, `scripts/lib/run-session.mjs`):**
- `async runSession(client, { agent, environmentId, message, budgetUsd, timeoutMs }) -> { text: string, commands: string[], reads: string[], costUsd: number | null, sessionId: string }`
  - It creates the session with `budget: { type: "limit", max_list_cost: { amount, currency: "USD" } }`
    and sends `user.message`.
  - It streams `client.beta.sessions.events.stream`. On an idle `requires_action` it sends
    `user.tool_confirmation` with `result: "allow"` for built-in tools (the event shape is in
    `src/app/api/baba/confirm/route.ts:87`).
  - It collects the bash commands, the read paths and the agent text until the session is
    idle at `end_turn` or `timeoutMs` passes.
  - Cost comes from `sessions.retrieve(id).usage.list_cost`.
  - It archives the session in `finally`.
- Task 18 reuses it.

- [ ] **Step 1: Write the failing test** `"check-toolkit passes only on the known ratio"`: the
  exported `judge(text)` returns true for text containing `4.54` and false otherwise.
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement.**
  - It reads the Writer id and environmentId from `baba.lock.json`.
  - The message: `Use the baba-toolkit skill: run check_contrast.py "#767676 on #ffffff" and reply with only its RESULT line and the ratio.`
    It runs with `budgetUsd: 0.2` and `timeoutMs: 180000`.
  - It prints `PASS: …` or `FAIL: …` with the next step ("run npm run baba:setup, then try
    again; if it still fails, send the output").
- [ ] **Step 4: Run it and see it pass.** Run `npm test`.
- [ ] **Step 5: Commit** with "npm run baba:check-toolkit: one cheap session proves the agents
  can use the toolkit".

### Task 18: Live tests with real agents (needs ANTHROPIC_API_KEY in the environment)

**Files:**
- Create: `tests/live/toolkit-live.mjs`
- Modify: `package.json` (`"test:toolkit-live": "node tests/live/toolkit-live.mjs"`)

This task waits until `ANTHROPIC_API_KEY` is set in the environment. Until then, skip to Task 19
and come back.

- [ ] **Step 1:** `toolkit-live.mjs` sets `process.env.BABA_PROFILE = "test"` before
  `await import("../../baba/team.mjs")`, so every model is `{ id: "claude-haiku-5-5", effort: "low" }`.
  It asserts that, and stops if not. Then it:
  - uploads with `syncToolkit(client, testLock, { skillName: "baba-toolkit-test", displayName: "Baba toolkit TEST" })`.
    `testLock` lives in `$BABA_CHECKS_DIR/live-lock.json`, never `baba.lock.json`.
  - creates the environment `Baba toolkit test` from `environment.config`;
  - creates the agents `TEST toolkit – <name>` with `withToolkit` for writer, finance_analyst,
    sales_outreach, social_media, customer_support and designer;
  - runs one scenario each with `runSession`, budget $0.50 and a timeout of 15 minutes. The
    message holds the facts inline (no web) and asks for a small real output:
    - a 2-page DOCX;
    - an XLSX with formulas;
    - a 10-row leads CSV;
    - 5 posts plus a Buffer CSV;
    - 3 support drafts with a bank number in one email;
    - a palette and one social card;
  - after each session, adds up `costUsd`, and stops starting new sessions above $5;
  - in `finally`: archives the agents, deletes the environment, deletes every skill version and
    then the skill, and deletes `live-lock.json`. Each cleanup failure is printed with the id to
    remove by hand.
- [ ] **Step 2:** Run `npm run test:toolkit-live`. For each scenario it writes
  `$BABA_CHECKS_DIR/live-report.md`, with:
  - whether SKILL.md was read;
  - which toolkit scripts ran;
  - their RESULT lines;
  - whether the final report names the checks;
  - the cost.

  Pass: every scenario ran at least one fitting toolkit script, and its report mentions the
  checks.
- [ ] **Step 3:** Fix what the live run shows: SKILL.md wording, tool behaviour on real agent
  files, or instruction lines. Re-run only the failing scenarios.
- [ ] **Step 4:** Confirm that the cleanup left nothing behind:
  `client.skills.list`, `client.beta.agents.list` and `client.beta.environments.list` show no
  `TEST toolkit`/`baba-toolkit-test` items.
- [ ] **Step 5: Commit** with "Live toolkit test on Haiku 5.5 (test copies, cleaned up)", and
  copy the report summary into the CHANGELOG notes.

### Task 19: Docs and full checks

**Files:** `CHANGELOG.md` (`## 2027-01-03`), `docs/IMPLEMENTATION_STATUS.md` (test count), `docs/ADMIN_GUIDE.md` (setup uploads the toolkit; `npm run baba:check-toolkit`), `docs/TROUBLESHOOTING.md` ("Couldn't upload the Baba toolkit"), `docs/ARCHITECTURE.md` (one paragraph on the toolkit skill).

- [ ] **Step 1:** Write the docs in plain English. Say plainly what was and wasn't tested live.
- [ ] **Step 2:** Run `npm test`, `npx tsc --noEmit`, `npx eslint baba scripts tests/unit`,
  `npm run build` and `python3 tests/toolkit/selftest.py`. Expected: all pass. Update the test
  count.
- [ ] **Step 3: Commit and push** with "Toolkit: docs, changelog, status".

### Task 20: Re-run the deep tests and compare

- [ ] **Step 1:** Re-run December's method (`deeptest/RUNNER.md`, the same kits and
  TRAPS.md), with about 10 subagents:
  - runners for the agents the tools affect most (writer, finance, data, sales, social,
    support, legal, HR, designer and mobile), each given the current prompt and the toolkit at
    a local path standing in for the skill folder;
  - then 2 independent graders.
- [ ] **Step 2:** Write `deeptest/COMPARE.md`: each agent's December scores against the new
  scores, which earlier misses the tools caught, and any new misses.
- [ ] **Step 3:** Fix new misses at their cause (tool rule or instruction), with a test for each.
  Commit and push with "Deep test re-run with the toolkit: fixes".

### Task 21: Move the website QA tools into the toolkit (gated)

The gate: Task 18 shows a specialist reading and running files from the skill, or the owner's
`npm run baba:check-toolkit` prints PASS. Until then, this task does not start.

**Files:**
- Move: `baba/qa-tools/*` → `baba/toolkit/qa/`
- Modify: `baba/team.mjs` (remove the `qaTool()` embedding and the QA-READY setup text),
  `baba/team-version.mjs`, `tests/unit/team-roster.test.ts`, SKILL.md (a QA section)

- [ ] **Step 1: Write the failing test** `"website QA tools come from the toolkit"`:
  - the Website Builder and QA Reviewer prompts don't contain `qaTool` file bodies (for
    example, no `def send_error` text);
  - they do contain `cp -r` of the toolkit's `qa` folder to `/tmp/baba-work/qa-tools/`;
  - each prompt is at least 20,000 characters shorter than before (record the before sizes in
    the test).
- [ ] **Step 2: Run it and see it fail.**
- [ ] **Step 3: Implement.**
  - Move the files and update every path test.
  - The QA-READY check stays, but the setup becomes: copy the skill's `qa` folder, then run the
    same `npm install`.
  - The Mobile App Builder's embedded serve_out.py moves the same way.
- [ ] **Step 4: Run it and see it pass.** Run `npm test`, `node scripts/team-version.mjs` and the
  build. If the key is available, re-run the Task 18 live test with a website scenario.
- [ ] **Step 5: Commit and push** with "Website QA tools load from the toolkit instead of the
  instructions".
