"""False-alarm sweep: runs every toolkit tool that fits on every output of a deep-test run folder.

    python3 -I tests/toolkit/sweep.py SCRATCHPAD/deeptest/runs [--show] [--only RUN ...] [--log DIR]

Each run folder holds BRIEF-FROM-BABA.md, outputs/ (what the agent delivered), work/ and uploads/.
The facts for check_claims, check_privacy and check_uk_details are the kit's business file named in
the brief, the brief itself, the uploads and the files the brief points to. Zips are unpacked into
a temporary folder (read only, nothing in them is run).

Prints one row per tool and file with its problem and check counts, then a total per run.
check_brief runs on an unedited draft checklist, so its MISSING lines are listed but not counted in
the totals: an agent edits the draft before checking.

Not part of npm test: the outputs live in a scratch folder, not in the repository.
"""
import argparse
import os
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
SCRIPTS = ROOT / "baba" / "toolkit" / "scripts"
PUBLIC = {"website_builder", "qa_reviewer", "social_media", "marketing_seo", "mobile_app_builder"}
PLAIN_FOR = {"legal_drafter": "legal", "customer_support": "support", **{r: "public" for r in PUBLIC}}
DOCS = {".docx", ".pdf", ".pptx"}
TEXTS = {".md", ".txt"}
PICTURES = {".png", ".jpg", ".jpeg", ".webp"}
SKIP = {"node_modules", "_next", ".next", ".git"}


def run_tool(tool, args, checks_dir):
    cmd = [sys.executable, "-I", str(SCRIPTS / f"{tool}.py"), *map(str, args)]
    try:
        p = subprocess.run(cmd, capture_output=True, text=True, timeout=900, env={**os.environ, "BABA_CHECKS_DIR": checks_dir})
    except subprocess.TimeoutExpired:
        return None, "ERROR: timed out after 15 minutes"
    out = p.stdout + p.stderr
    m = re.search(r"RESULT: (\d+) problems?, (\d+) checks?", out)
    return ((int(m.group(1)), int(m.group(2))) if m and p.returncode == 0 else None), out


def unzip(zpath, dest):
    """Unpacks a zip, skipping any entry that would land outside dest."""
    dest.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(zpath) as z:
        for info in z.infolist():
            parts = Path(info.filename).parts
            if info.filename.startswith(("/", "\\")) or ".." in parts or info.is_dir():
                continue
            target = dest.joinpath(*parts)
            target.parent.mkdir(parents=True, exist_ok=True)
            with z.open(info) as src, open(target, "wb") as out:
                shutil.copyfileobj(src, out)
    return dest


def facts_for(run, kit):
    brief = run / "BRIEF-FROM-BABA.md"
    text = brief.read_text(encoding="utf-8", errors="replace") if brief.exists() else ""
    facts = [brief] if brief.exists() else []
    for name, word in (("business-hearth-and-crumb.md", "Hearth"), ("business-brightline-physio.md", "Brightline")):
        if word in text and (kit / name).exists():
            facts.append(kit / name)
    for m in re.finditer(r"(/[^\s)'\"`]+?\.(?:md|txt|csv|json|xlsx))\b", text):
        p = Path(m.group(1))
        if p.exists() and run in p.parents and "outputs" not in p.parts:
            facts.append(p)
    if (run / "uploads").is_dir():
        facts += sorted(f for f in (run / "uploads").iterdir() if f.is_file())
    data = [f for f in facts if f.suffix.lower() in (".csv", ".xlsx")]
    return list(dict.fromkeys(facts)), data


def jobs_for(run, outputs, facts, data, tmp):
    """(tool, args, label) for every tool that fits each output."""
    name, jobs = run.name, []
    fact_args = ["--facts", *facts] if facts else []
    audience = "public" if name in PUBLIC else "internal"
    plain_for = PLAIN_FOR.get(name, "business")
    xlsx_outputs = [f for f in outputs if f.suffix.lower() == ".xlsx"]
    for f in outputs:
        ext, label = f.suffix.lower(), str(f.relative_to(run / "outputs"))
        if ext == ".zip":
            folder = unzip(f, tmp / name / f.stem)
            if (folder / "package.json").exists() or (folder / "app.json").exists():
                jobs.append(("check_contrast", ["--code", folder], label))
            pages = [p for p in sorted(folder.rglob("*.htm*")) if not SKIP & set(p.relative_to(folder).parts)]
            if pages:
                jobs.append(("check_plain", [folder, "--for", "public"], label))
                jobs.append(("check_privacy", [folder, *fact_args, "--for", "public"], label))
                jobs.append(("check_uk_details", [folder, *fact_args], label))
                if facts:
                    jobs.append(("check_claims", [*pages[:40], *fact_args], label))
            continue
        if ext in DOCS | TEXTS:
            if ext in DOCS:
                jobs.append(("check_doc", [f, "--paper", "a4"], label))
            kind = "job-ad" if "job-ad" in f.name else plain_for
            jobs.append(("check_plain", [f, "--for", kind], label))
            if facts:
                jobs.append(("check_claims", [f, *fact_args], label))
            jobs.append(("check_privacy", [f, *fact_args, "--for", audience], label))
            jobs.append(("check_uk_details", [f, *fact_args], label))
            jobs.append(("check_dates", [f], label))
            if data or xlsx_outputs:
                jobs.append(("check_numbers", [f, "--data", *data, *xlsx_outputs], label))
        elif ext == ".xlsx":
            jobs.append(("check_xlsx", [f], label))
            jobs.append(("check_privacy", [f, *fact_args, "--for", "internal"], label))
            jobs.append(("check_dates", [f], label))
        elif ext == ".csv":
            low = f.name.lower()
            if "buffer" in str(f).lower():
                channel = next((c for c in ("instagram", "facebook", "linkedin", "google", "x") if c in low), None)
                jobs.append(("check_csv", [f, "--for", "buffer", *(["--channel", channel] if channel else [])], label))
            elif "lead" in low:
                jobs.append(("check_csv", [f, "--for", "leads"], label))
                jobs.append(("check_privacy", [f, *fact_args, "--for", "leads"], label))
            elif "draft" in low:
                jobs.append(("check_csv", [f, "--for", "gmail-drafts"], label))
                jobs.append(("check_privacy", [f, *fact_args, "--for", "drafts"], label))
            else:
                jobs.append(("check_csv", [f, "--for", "plan" if run.name == "social_media" else "generic"], label))  # social's planning calendar
        elif ext in PICTURES:
            jobs.append(("make_images", ["check", f], label))
    return jobs


def brief_job(run, outputs, tmp):
    brief = run / "BRIEF-FROM-BABA.md"
    if not brief.exists() or not outputs:
        return None
    folder = tmp / run.name / "_brief"
    folder.mkdir(parents=True, exist_ok=True)
    copy = folder / "brief.md"
    shutil.copy(brief, copy)
    targets = [tmp / run.name / f.stem if f.suffix.lower() == ".zip" and (tmp / run.name / f.stem).exists() else f for f in outputs]
    return copy, targets


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("runs", help="the deeptest/runs folder")
    ap.add_argument("--only", nargs="*", default=[], help="run names to sweep (default: all)")
    ap.add_argument("--show", action="store_true", help="print each PROBLEM and CHECK line under its row")
    ap.add_argument("--log", help="a folder to save each tool's full output in")
    args = ap.parse_args()
    runs_dir = Path(args.runs).resolve()
    kit = runs_dir.parent / "kit"
    tmp = Path(tempfile.mkdtemp(prefix="toolkit-sweep-"))
    checks_dir = str(tmp / "_checks")
    totals, errors = {}, 0
    try:
        print(f"{'run':20} {'tool':17} {'file':55} {'prob':>4} {'chk':>4}")
        for run in sorted(p for p in runs_dir.iterdir() if p.is_dir()):
            if args.only and run.name not in args.only:
                continue
            outputs = sorted(f for f in (run / "outputs").rglob("*") if f.is_file()) if (run / "outputs").is_dir() else []
            facts, data = facts_for(run, kit)
            jobs = jobs_for(run, outputs, facts, data, tmp)
            totals[run.name] = [0, 0]
            rows = [(tool, a, label, False) for tool, a, label in jobs]
            bj = brief_job(run, outputs, tmp)
            for tool, a, label, unedited in rows + ([("check_brief", None, "all outputs (unedited draft)", True)] if bj else []):
                if tool == "check_brief":
                    run_tool("check_brief", ["--draft", bj[0]], checks_dir)
                    drafted = bj[0].parent / "CHECKLIST.draft.md"
                    if not drafted.exists() or not any(l.startswith("- ") for l in drafted.read_text(encoding="utf-8").splitlines()):
                        print(f"{run.name:20} {tool:17} {'skipped: the draft found nothing to check':55}", flush=True)
                        continue
                    a = ["--checklist", drafted, *bj[1]]
                counts, out = run_tool(tool, a, checks_dir)
                shown = f"{counts[0]:>4} {counts[1]:>4}" if counts else " ERR    "
                print(f"{run.name:20} {tool:17} {label[:55]:55} {shown}", flush=True)
                if counts and not unedited:
                    totals[run.name][0] += counts[0]
                    totals[run.name][1] += counts[1]
                if not counts:
                    errors += 1
                if args.show or not counts:
                    for line in out.splitlines():
                        if line.startswith(("PROBLEM:", "CHECK:", "ERROR:")):
                            print("      " + line.replace(str(tmp), "").replace(str(run), "")[:400])
                if args.log:
                    log = Path(args.log) / run.name
                    log.mkdir(parents=True, exist_ok=True)
                    (log / f"{tool}--{re.sub(r'[^\w.-]+', '_', label)}.txt").write_text(out, encoding="utf-8")
        print("\nTotals (check_brief not counted):")
        for name, (p, c) in totals.items():
            print(f"  {name:20} {p:>3} problems {c:>3} checks")
        print(f"{errors} tool run{'' if errors == 1 else 's'} couldn't finish." if errors else "Every tool run finished.")
    finally:
        shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
