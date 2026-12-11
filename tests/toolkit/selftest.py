"""Self-test for baba/toolkit: builds faulty and clean sample files, runs each tool, checks its report.

    python3 tests/toolkit/selftest.py            # every case
    python3 tests/toolkit/selftest.py check_doc  # one tool's cases

Prints PASS/FAIL per case and exits 1 if any case fails.
"""
import atexit
import os
import shutil
import subprocess
import sys
import tempfile
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPTS = os.path.join(ROOT, "baba", "toolkit", "scripts")
TMP = tempfile.mkdtemp(prefix="toolkit-selftest-")
if not os.environ.get("KEEP_SELFTEST_FILES"):  # set it to look at the sample files after a run
    atexit.register(shutil.rmtree, TMP, True)
CHECKS = os.path.join(TMP, "checks")
CASES = {}


def case(tool):
    """Registers a test case under a tool name."""
    def add(fn):
        CASES.setdefault(tool, []).append(fn)
        return fn
    return add


def path(name):
    """A fresh file path in the temp folder."""
    return os.path.join(TMP, name)


def run(tool, *args):
    """Runs a toolkit script; returns (exit code, stdout + stderr)."""
    env = dict(os.environ, BABA_CHECKS_DIR=CHECKS)
    p = subprocess.run([sys.executable, os.path.join(SCRIPTS, f"{tool}.py"), *args], capture_output=True, text=True, env=env, timeout=300)
    return p.returncode, p.stdout + p.stderr


def expect(out, *needles):
    for n in needles:
        assert n.lower() in out.lower(), f"expected {n!r} in:\n{out}"


def expect_none(out, prefix="PROBLEM:"):
    bad = [l for l in out.splitlines() if l.startswith(prefix)]
    assert not bad, f"expected no {prefix} lines, got:\n" + "\n".join(bad)


def result_line(out):
    lines = [l for l in out.splitlines() if l.startswith("RESULT:")]
    assert len(lines) == 1, f"expected exactly one RESULT line in:\n{out}"
    return lines[0]


def counts_add_up(out):
    """RESULT counts every finding: the lines shown plus N for each "…and N more" line, which stands for N unlisted ones."""
    import re
    total = {"PROBLEM": 0, "CHECK": 0}
    for line in out.splitlines():
        kind = line.split(":", 1)[0]
        if kind in total:
            more = re.search(r"…and (\d+) more", line)
            total[kind] += int(more.group(1)) if more else 1
    m = re.match(r"RESULT: (\d+) problems?, (\d+) checks?", result_line(out))
    assert (int(m.group(1)), int(m.group(2))) == (total["PROBLEM"], total["CHECK"]), f"{total} vs {m.group(0)}:\n{out}"
    return total


def common():
    sys.path.insert(0, SCRIPTS)
    import _common
    return _common


@case("common")
def case_common_contrast():
    c = common()
    assert round(c.contrast_ratio("#767676", "#ffffff"), 2) == 4.54
    assert round(c.contrast_ratio("#000", "#fff"), 1) == 21.0
    # rgba is blended over the background: 40% black on white is a mid grey
    assert 2.0 < c.contrast_ratio("rgba(0,0,0,.4)", "#fff") < 3.0


@case("common")
def case_common_numbers():
    c = common()
    nums = c.find_numbers("Sales were £11.5k and margin 12% in 2026, call 01632 960 123 on 15/12/2026.")
    values = sorted(n.value for n in nums)
    assert values == [12, 11500], values
    pound = [n for n in nums if n.unit == "£"][0]
    assert pound.scale == "k" and pound.decimals == 1, pound


@case("common")
def case_common_extract_docx():
    c = common()
    import docx
    d = docx.Document()
    d.add_paragraph("First paragraph.")
    d.add_paragraph("Second paragraph.")
    f = path("two.docx")
    d.save(f)
    text = " ".join(t for _, t in c.extract_text(f))
    assert "First paragraph." in text and "Second paragraph." in text, text


@case("common")
def case_common_placeholders():
    c = common()
    s = c.strip_placeholders("Hi {first_name}, see https://__baba_site__/menu and /__baba_base__/x [Name] {{company}}")
    for token in ("{first_name}", "__baba_site__", "__baba_base__", "[Name]", "{{company}}"):
        assert token not in s, s


@case("common")
def case_common_report_format():
    c = common()
    code = subprocess.run(
        [sys.executable, "-c", "import sys; sys.path.insert(0, sys.argv[1]); import _common as c; r = c.Report(); r.problem('a'); r.check('b'); r.ok('c'); r.finish()", SCRIPTS],
        capture_output=True, text=True,
    )
    assert code.returncode == 0, code
    assert "PROBLEM: a" in code.stdout and "CHECK: b" in code.stdout and "OK: c" in code.stdout, code.stdout
    assert result_line(code.stdout) == "RESULT: 1 problem, 1 check", code.stdout


# ---------------------------------------------------------------------------------------------
# check_doc
# ---------------------------------------------------------------------------------------------
WORDS = ("The bakery opened its second shop in the spring and sales grew steadily through the "
         "summer months while costs stayed close to plan. ") * 12


def _field(paragraph, instr, result=""):
    """Adds a complex field (begin, instruction, separate, result, end) to a python-docx paragraph."""
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn

    def run_with(el):
        r = OxmlElement("w:r")
        r.append(el)
        paragraph._p.append(r)

    def fld(kind):
        f = OxmlElement("w:fldChar")
        f.set(qn("w:fldCharType"), kind)
        return f

    run_with(fld("begin"))
    t = OxmlElement("w:instrText")
    t.set(qn("xml:space"), "preserve")
    t.text = instr
    run_with(t)
    run_with(fld("separate"))
    if result:
        r = OxmlElement("w:r")
        tt = OxmlElement("w:t")
        tt.text = result
        r.append(tt)
        paragraph._p.append(r)
    run_with(fld("end"))


def _docx(name, *, a4=True, pages=1, page_field=False, toc=None, heading=True, extra=(), small=False, picture=False):
    import docx
    from docx.shared import Cm, Pt
    d = docx.Document()
    s = d.sections[0]
    if a4:
        s.page_width, s.page_height = Cm(21), Cm(29.7)
    if page_field:
        _field(s.footer.paragraphs[0], "PAGE", "1")
    if toc is not None:
        d.add_paragraph("Contents")
        _field(d.add_paragraph(), 'TOC \\o "1-3" \\h \\z \\u', toc)
    if heading:
        d.add_heading("Introduction", level=1)
    for _ in range(pages):
        d.add_paragraph(WORDS)
        d.add_paragraph(WORDS)
        d.add_paragraph(WORDS)
        d.add_page_break()
    for line in extra:
        d.add_paragraph(line)
    if small:
        d.add_paragraph().add_run("Tiny print nobody can read.").font.size = Pt(8)
    if picture:
        from PIL import Image
        png = path("dot.png")
        Image.new("RGB", (20, 20), "red").save(png)
        d.add_picture(png)
        for pr in d.element.body.iter("{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}docPr"):
            pr.set("descr", "")
            pr.set("title", "") if pr.get("title") is not None else None
    f = path(name)
    d.save(f)
    return f


@case("check_doc")
def case_doc_letter():
    code, out = run("check_doc", _docx("letter.docx", a4=False, page_field=True))
    assert code == 0, out
    expect(out, "PROBLEM: page size is US Letter")
    result_line(out)


@case("check_doc")
def case_doc_no_page_numbers():
    code, out = run("check_doc", _docx("long.docx", pages=3))
    expect(out, "PROBLEM: no page numbers")


@case("check_doc")
def case_doc_short_letter_needs_no_page_numbers():
    code, out = run("check_doc", _docx("short.docx", pages=0, extra=["Dear Sam,", "Thanks for your order."]))
    assert "page numbers" not in out, out


@case("check_doc")
def case_doc_empty_toc():
    code, out = run("check_doc", _docx("toc.docx", toc="", page_field=True))
    expect(out, "PROBLEM: contents page is empty")
    code, out = run("check_doc", _docx("toc2.docx", toc="Right-click to update field.", page_field=True))
    expect(out, "PROBLEM: contents page is empty")


@case("check_doc")
def case_doc_markdown_small_picture_placeholders():
    f = _docx("mess.docx", page_field=True, small=True, picture=True,
              extra=["This is **bold** text.", "## Next steps", "See [our site](https://example.org).",
                     "Opening date [TO CONFIRM].", "Rent per month [TO CONFIRM].", "Lorem ipsum dolor sit amet."])
    code, out = run("check_doc", f)
    expect(out, "PROBLEM: Markdown", "alt text", "too small", "CHECK: 2 [TO CONFIRM]", "Lorem")
    assert code == 0


@case("check_doc")
def case_doc_dense_table_at_8pt_is_a_check():
    import docx
    from docx.shared import Cm, Pt
    d = docx.Document()
    d.sections[0].page_width, d.sections[0].page_height = Cm(21), Cm(29.7)
    t = d.add_table(rows=2, cols=2)
    for cell in t._cells:
        cell.paragraphs[0].add_run("Score 1–5").font.size = Pt(8)
    d.add_paragraph("A link to [Acas](https://www.acas.org.uk) in the text.")
    f = path("dense.docx")
    d.save(f)
    code, out = run("check_doc", f)
    expect(out, "CHECK:", "8 pt")
    assert "under 9 pt" not in " ".join(l for l in out.splitlines() if l.startswith("PROBLEM:")), out
    assert "[Acas]" not in " ".join(l for l in out.splitlines() if "placeholder" in l), out
    t._cells[0].paragraphs[0].runs[0].font.size = Pt(7)
    d.save(f)
    code, out = run("check_doc", f)
    expect(out, "PROBLEM:", "7 pt")


@case("check_doc")
def case_doc_clean():
    f = _docx("clean.docx", pages=3, page_field=True, toc="Introduction\t1")
    code, out = run("check_doc", f)
    assert code == 0, out
    expect_none(out)
    expect(out, "RESULT: 0 problems")


@case("check_doc")
def case_doc_letter_paper_option():
    code, out = run("check_doc", "--paper", "letter", _docx("us.docx", a4=False, page_field=True))
    assert "US Letter" not in out or "PROBLEM: page size" not in out, out
    code, out = run("check_doc", "--paper", "letter", _docx("a4-for-us.docx", page_field=True))
    expect(out, "PROBLEM: page size is A4")


def _pdf(name, text, font="Helvetica", letter=False):
    from reportlab.lib.pagesizes import A4, LETTER
    from reportlab.pdfgen import canvas
    f = path(name)
    c = canvas.Canvas(f, pagesize=LETTER if letter else A4)
    c.setFont(font, 12)
    for i, line in enumerate(text.split("\n")):
        c.drawString(72, 760 - 16 * i, line)
    c.showPage()
    c.save()
    return f


@case("check_doc")
def case_doc_page_limit():
    """Re-run: the Finance Analyst's first draft of a "1–2 page summary" was 3 pages, and check_doc said only "OK: A4 pages"."""
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas
    f = path("three-pages.pdf")
    pdf = canvas.Canvas(f, pagesize=A4)
    for i in range(3):
        pdf.setFont("Helvetica", 12)
        pdf.drawString(72, 760, f"Management summary, page {i + 1}")
        pdf.showPage()
    pdf.save()
    code, out = run("check_doc", f, "--pages", "1-2")
    assert code == 0, out
    expect(out, "PROBLEM:", "3 pages", "1–2")
    code, out = run("check_doc", f, "--pages", "1–3")  # an en dash, as briefs write it
    assert "PROBLEM" not in out, out
    code, out = run("check_doc", f, "--pages", "2")
    expect(out, "PROBLEM:", "3 pages")
    code, out = run("check_doc", _docx("long-plan.docx", pages=3, page_field=True), "--pages", "1-2")
    expect(out, "CHECK:", "rough")  # Word's count is an estimate here: look, don't fail it
    assert "PROBLEM" not in out, out
    for bad in ("x", "3-1", "0"):
        code, out = run("check_doc", f, "--pages", bad)
        assert code == 2 and "ERROR:" in out, (bad, out)


@case("check_doc")
def case_pdf_boxes_and_pages():
    f = _pdf("rupee.pdf", "Price ₹500 in Łódź\n**Total** due")
    code, out = run("check_doc", f)
    assert code == 0, out
    expect(out, "may show as boxes", "PROBLEM: Markdown", "1 page")
    expect(out, "rupee-pages")
    assert os.path.isdir(os.path.join(CHECKS, "rupee-pages")), os.listdir(CHECKS)
    assert os.listdir(os.path.join(CHECKS, "rupee-pages")), "no page pictures"


@case("check_doc")
def case_pdf_clean_and_letter():
    code, out = run("check_doc", _pdf("ok.pdf", "Total due: 500 pounds."))
    expect_none(out)
    code, out = run("check_doc", _pdf("us.pdf", "Total due.", letter=True))
    expect(out, "PROBLEM: page size is US Letter")


@case("check_doc")
def case_pptx_empty_placeholder():
    import pptx
    prs = pptx.Presentation()
    s = prs.slides.add_slide(prs.slide_layouts[1])
    s.placeholders[1].text_frame.text = "Sales grew **fast**"
    f = path("deck.pptx")
    prs.save(f)
    code, out = run("check_doc", f)
    assert code == 0, out
    expect(out, "PROBLEM: empty placeholder", "PROBLEM: Markdown", "LibreOffice")


@case("check_doc")
def case_odd_inputs():
    f = path("notes.xyz")
    open(f, "w").write("hello")
    code, out = run("check_doc", f)
    assert code == 2 and "ERROR:" in out, (code, out)
    code, out = run("check_doc", path("missing.docx"))
    assert code == 2 and "ERROR:" in out, (code, out)
    code, out = run("check_doc", "--help")
    assert code == 0 and "check_doc" in out, out


# ---------------------------------------------------------------------------------------------
# check_xlsx
# ---------------------------------------------------------------------------------------------
def _book(name, rows, *, full_calc=True, sheet="Summary"):
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.title = sheet
    for r in rows:
        ws.append(r)
    wb.calculation.fullCalcOnLoad = full_calc  # openpyxl switches it on unless told otherwise
    f = path(name)
    wb.save(f)
    return f


GOOD_ROWS = [
    ["Item", "Jan", "Feb", "Total"],
    ["Sales", 100, 120, "=SUM(B2:C2)"],
    ["Costs", 60, 70, "=SUM(B3:C3)"],
    ["Net profit", "=B2-B3", "=C2-C3", "=SUM(B4:C4)"],
]


@case("check_xlsx")
def case_xlsx_errors_and_text_numbers():
    f = _book("bad.xlsx", [["Item", "Value"], ["Ratio", "=1/0"], ["Count", "12"], ["Name", "Bakery"]], full_calc=False)
    code, out = run("check_xlsx", f)
    assert code == 0, out
    expect(out, "#DIV/0!", "PROBLEM: 1 number stored as text", "CHECK: fullCalcOnLoad")
    result_line(out)


@case("check_xlsx")
def case_xlsx_long_error_list_counts_every_cell():
    rows = [["Item", "Value"]] + [[f"Ratio {i}", "=1/0"] for i in range(25)]
    code, out = run("check_xlsx", _book("many-errors.xlsx", rows))
    assert code == 0, out
    assert counts_add_up(out)["PROBLEM"] == 25, out


@case("check_xlsx")
def case_xlsx_text_criteria_that_look_like_dates():
    """The formulas library reads "M1" or "T1" as a date, so SUMIFS on such labels matched every row (a false PROBLEM)."""
    rows = [["Ref", "Shift", "Hours", "", "Ref", "Shift", "Label", "Total"],
            ["C1", "M1", 2, "", "C1", "M1", "Twocond", '=SUMIFS($C$2:$C$5,$A$2:$A$5,E2,$B$2:$B$5,F2)'],
            ["C1", "M2", 5, "", "", "", "Literal", '=SUMIFS($C$2:$C$5,$A$2:$A$5,"C2",$B$2:$B$5,"M2")'],
            ["C2", "M1", 7, "", "", "", "Counted", '=COUNTIFS($A$2:$A$5,"C1",$B$2:$B$5,"T1")'],
            ["C2", "M2", 11, "", "", "", "Over five", '=SUMIFS($C$2:$C$5,$C$2:$C$5,">5")']]
    code, out = run("check_xlsx", _book("shifts.xlsx", rows), "--expect", "Twocond=2", "--expect", "Literal=11",
                    "--expect", "Counted=0", "--expect", "Over five=18")
    assert code == 0, out
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out


@case("check_xlsx")
def case_xlsx_pattern_break():
    rows = [["Month", "Sales", "VAT"], ["Jan", 100, "=B2*0.2"], ["Feb", 200, 41], ["Mar", 300, "=B4*0.2"]]
    code, out = run("check_xlsx", _book("pattern.xlsx", rows))
    expect(out, "CHECK:", "breaks the pattern", "C3")


@case("check_xlsx")
def case_xlsx_find_and_expect():
    f = _book("good.xlsx", GOOD_ROWS)
    code, out = run("check_xlsx", f, "--find", "Net profit", "--expect", "Net profit=100", "--expect", "Sales@C=120")
    assert code == 0, out
    expect(out, "Net profit", "90", "PROBLEM: Net profit is 90, expected 100")
    expect(out, "OK: Sales is 120")  # Sales@C matches
    assert "PROBLEM: Sales" not in out, out


@case("check_xlsx")
def case_xlsx_clean():
    code, out = run("check_xlsx", _book("clean.xlsx", GOOD_ROWS), "--expect", "Net profit=90", "--expect", "Order number=1007")
    expect(out, "OK:", "recalculated")
    assert "PROBLEM: Net profit" not in out, out
    expect(out, "couldn't find a row named Order number")  # a typo'd label is reported, not ignored
    code, out = run("check_xlsx", _book("clean2.xlsx", GOOD_ROWS + [["Order number", "01007"]]))
    expect_none(out)


@case("check_xlsx")
def case_xlsx_no_formulas_and_odd():
    code, out = run("check_xlsx", _book("plain.xlsx", [["Item", "Value"], ["Sales", 10]], full_calc=False))
    assert code == 0, out
    expect(out, "no formulas")
    expect_none(out)
    f = path("notxlsx.xlsx")
    open(f, "w").write("not a workbook")
    code, out = run("check_xlsx", f)
    assert code == 2 and "ERROR:" in out, (code, out)


# ---------------------------------------------------------------------------------------------
# check_contrast
# ---------------------------------------------------------------------------------------------
def _suggestion(out):
    import re
    m = re.search(r"try (#[0-9a-fA-F]{6})", out)
    assert m, f"expected a 'try #…' suggestion in:\n{out}"
    return m.group(1)


@case("check_contrast")
def case_contrast_fail_suggests_a_passing_darker_shade():
    c = common()
    code, out = run("check_contrast", "#D2452B on #FFF8EE")
    assert code == 0, out
    expect(out, "PROBLEM:", "4.30:1")
    s = _suggestion(out)
    assert c.contrast_ratio(s, "#FFF8EE") >= 4.5, (s, out)
    assert c.luminance(c.parse_colour(s)) < c.luminance(c.parse_colour("#D2452B")), (s, "should be darker")
    result_line(out)


@case("check_contrast")
def case_contrast_dark_background_suggests_lighter():
    c = common()
    code, out = run("check_contrast", "#555555 on #222222")
    expect(out, "PROBLEM:")
    s = _suggestion(out)
    assert c.contrast_ratio(s, "#222222") >= 4.5 and c.luminance(c.parse_colour(s)) > c.luminance(c.parse_colour("#555555")), s


@case("check_contrast")
def case_contrast_light_text_on_mid_background_changes_the_background():
    """Light text on a mid background goes lighter (not near-black); if no shade of it can pass, darken the background."""
    c = common()
    code, out = run("check_contrast", "#F6EFE4 on #D2452B")
    expect(out, "PROBLEM:")
    s = _suggestion(out)
    assert c.contrast_ratio(s, "#D2452B") >= 4.5 and c.luminance(c.parse_colour(s)) > c.luminance(c.parse_colour("#F6EFE4")), (s, out)
    code, out = run("check_contrast", "#F6EFE4 on #E8704F")  # even white is only 3.06:1 here
    expect(out, "PROBLEM:", "darken the background")
    s = _suggestion(out)
    lum = c.luminance(c.parse_colour(s))
    assert c.contrast_ratio("#F6EFE4", s) >= 4.5, (s, out)
    assert 0.1 < lum < c.luminance(c.parse_colour("#E8704F")), (s, "a darker orange, not near-black", out)

@case("check_contrast")
def case_contrast_large_and_rgba():
    code, out = run("check_contrast", "#D2452B on #FFF8EE", "--large")
    expect(out, "OK:", "4.30:1", "large")
    expect_none(out)
    c = common()
    code, out = run("check_contrast", "rgba(0,0,0,.4) on #fff")
    ratio = f"{int(c.contrast_ratio('rgba(0,0,0,.4)', '#fff') * 100) / 100:.2f}:1"
    expect(out, "PROBLEM:", ratio)


@case("check_contrast")
def case_contrast_clean_and_several():
    code, out = run("check_contrast", "#1F2937 on #FFFFFF", "#767676 on #ffffff")
    assert code == 0, out
    expect(out, "OK:", "4.54:1")
    expect_none(out)
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out


@case("check_contrast")
def case_contrast_palette_grid():
    code, out = run("check_contrast", "--palette", "#1F2937,#FFFFFF,#D2452B,#FFF8EE")
    assert code == 0, out
    expect(out, "#1F2937 on #FFFFFF", "#FFFFFF on #1F2937")
    normal = [l for l in out.splitlines() if "pass for normal text" in l]
    assert len(normal) == 1 and "#1F2937 on #FFFFFF" in normal[0], out
    assert "#D2452B on #FFF8EE" not in normal[0], out  # 4.30:1 isn't listed as passing
    large = [l for l in out.splitlines() if "large text and UI parts only" in l]
    assert large and "#D2452B on #FFF8EE" in large[0], out
    expect_none(out)


@case("check_contrast")
def case_contrast_from_app_code():
    """December's Mobile app: tomato text on cream (3.97:1) was only visible by reading the code."""
    app = _site("contrast-app", {
        "constants/theme.ts": "export const colors = {\n  cream: '#F6EFE4',\n  tomato: '#D2452B',\n  crust: '#7A4A2A',\n  white: '#FFFFFF',\n};\n",
        "components/Screen.tsx": "const styles = StyleSheet.create({\n  screen: { flex: 1, backgroundColor: colors.cream },\n  page: { backgroundColor: colors.cream },\n"
                                 "  heading: { fontSize: 18, fontWeight: '700', color: colors.tomato },\n  hero: { fontSize: 32, fontWeight: '700', color: colors.tomato },\n"
                                 "  button: { backgroundColor: colors.crust },\n  label: { color: colors.white },\n"
                                 "  badge: { backgroundColor: '#D2452B', color: '#F6EFE4', fontSize: 12 },\n});\n",
        "node_modules/lib/x.css": ".x { color: #eee; background: #fff }",
    })
    code, out = run("check_contrast", "--code", app)
    assert code == 0, out
    expect(out, "PROBLEM:", "#F6EFE4 on #D2452B", "3.97:1", "Screen.tsx",  # same style block: a sure pair
           "CHECK:", "tomato", "#D2452B", "on the main background #F6EFE4")  # text with no background of its own
    assert "#FFFFFF" not in out.replace("#FFFFFF on", ""), out  # white labels sit on buttons, not on cream (1.14:1 can't be meant)
    assert "#EEEEEE" not in out.upper() and "node_modules" not in out, out
    assert result_line(out) == "RESULT: 1 problem, 1 check", out  # the 32px bold hero passes 3:1
    import re
    assert re.search(r"[Tt]ry #[0-9A-F]{6} for the text|use #[0-9A-F]{6}", out) and "('" not in out, out
    site = _site("contrast-css", {"styles.css": ":root { --ink: #777; --paper: #fff }\nbody { background: var(--paper); color: var(--ink) }\n"
                                                ".muted { color: #999 }\n.ok { color: #333 }\n"})
    code, out = run("check_contrast", "--code", site)
    expect(out, "PROBLEM:", "4.47:1", "CHECK:", "#999999")  # 4.478, never rounded up
    assert result_line(out) == "RESULT: 1 problem, 1 check", out
    code, out = run("check_contrast", "--code", path("no-such-app"))
    assert code == 2 and "ERROR:" in out, out


THEME_TS = """export const brand = { flourCream: '#F6EFE4', crustBrown: '#7A4A2A', ryeCharcoal: '#2E2A26', accentTomato: '#D2452B' } as const;
export type Palette = { background: string; surface: string; text: string; onPrimary: string; accentText: string };
export const colors: Record<ColorScheme, Palette> = {
  light: {
    background: brand.flourCream,
    surface: '#FFFFFF',
    text: brand.ryeCharcoal,
    textMuted: '#5C534B',
    border: '#E3D6C3',
    primary: brand.crustBrown,
    onPrimary: brand.flourCream,
    accent: brand.accentTomato,
    onAccent: '#FFFFFF',
    accentText: ACCENT_TEXT,
    tabInactive: '#6B6159',
    tabIconDefault: '#8A7F75',
  },
  dark: {
    background: '#1E1B18',
    surface: brand.ryeCharcoal,
    text: brand.flourCream,
    textMuted: '#CBBFB0',
    primary: '#E0B48C',
    onPrimary: brand.ryeCharcoal,
    accent: brand.accentTomato,
    onAccent: '#FFFFFF',
    accentText: '#FF8A73',
    tabInactive: '#CBBFB0',
  },
};
"""
SCREEN_TSX = "export default function Home() {\n  const c = useColors();\n  return <Text style={{ color: c.accentText }}>Open now</Text>;\n}\n"


@case("check_contrast")
def case_contrast_follows_an_apps_theme():
    """Re-run: the Mobile app kept its colours in a light/dark theme object, and --code paired none of them."""
    bad = _site("contrast-theme-bad", {"src/constants/theme.ts": THEME_TS.replace("ACCENT_TEXT", "'#D2452B'"),
                                         "src/app/index.tsx": SCREEN_TSX})
    code, out = run("check_contrast", "--code", bad)
    assert code == 0, out
    expect(out, "PROBLEM:", "#D2452B on #F6EFE4", "3.97:1", "accentText", "light", "main background #F6EFE4")
    problems = [l for l in out.splitlines() if l.startswith("PROBLEM:")]
    assert len(problems) == 1, out  # tomato is fine as a fill (accent): only the text token fails
    assert not any("#2E2A26 on #7A4A2A" in l or "on #D2452B" in l and "#FFFFFF" not in l for l in out.splitlines()), out  # text isn't paired with button fills
    good = _site("contrast-theme-good", {"src/constants/theme.ts": THEME_TS.replace("ACCENT_TEXT", "'#B33A23'"),
                                           "src/app/index.tsx": SCREEN_TSX})
    code, out = run("check_contrast", "--code", good)
    assert code == 0, out
    assert "PROBLEM:" not in out, out
    expect(out, "theme", "main background #F6EFE4")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out  # white on tomato 4.54:1, icons 3:1 on cream pass
    import re
    assert int(re.search(r"(\d+) theme pairs? checked", out).group(1)) >= 15, out


@case("check_contrast")
def case_contrast_says_when_it_could_pair_little():
    app = _site("contrast-little", {"app/index.tsx": "const s = StyleSheet.create({ t: { color: '#222222' } });\n<Text style={[s.t, { color: theme.ink }]} />\n"})
    code, out = run("check_contrast", "--code", app)
    assert code == 0, out
    expect(out, "CHECK:", "only 1 text colour", '"#text on #background"')

@case("check_contrast")
def case_contrast_odd_inputs():
    for args in (["#zzz on #fff"], ["#000000"], []):
        code, out = run("check_contrast", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


# ---------------------------------------------------------------------------------------------
# check_text
# ---------------------------------------------------------------------------------------------
def _words(n):
    """Plain text of exactly n characters."""
    base = "Fresh sourdough and pastries baked every morning in Hackney, with seasonal cakes to order. "
    return (base * (n // len(base) + 1))[:n].rstrip() + "x" * (n - len((base * (n // len(base) + 1))[:n].rstrip()))


@case("check_text")
def case_text_meta_description():
    code, out = run("check_text", "--text", _words(170), "--kind", "meta-description")
    assert code == 0, out
    expect(out, "PROBLEM: 170 characters (140–160)")
    result_line(out)
    code, out = run("check_text", "--text", _words(150), "--kind", "meta-description")
    expect(out, "OK:", "150 characters")
    expect_none(out)
    code, out = run("check_text", "--text", _words(120), "--kind", "meta-description")
    expect(out, "CHECK:", "120 characters")  # short is a CHECK, not a PROBLEM
    expect_none(out)


@case("check_text")
def case_text_worst_case_with_data():
    note = "Hi {first_name}, I saw {company} is opening a second bakery in Hackney. I run a small packaging firm nearby and would love to connect and swap notes on suppliers."
    data = path("leads.csv")
    with open(data, "w", encoding="utf-8") as f:
        f.write("first_name,company\nAl,Bo Ltd\nBartholomew-Alexander,The Very Long Name Artisan Sourdough Bakery Company Limited\n")
    code, out = run("check_text", "--text", note, "--kind", "linkedin-note", "--data", data)
    assert code == 0, out
    expect(out, "PROBLEM:", "worst case", "limit 200", "first_name")
    code, out = run("check_text", "--text", note, "--kind", "linkedin-note")
    expect_none(out)  # 15 characters per placeholder fits
    expect(out, "OK:", "worst case")


@case("check_text")
def case_text_short_kind_names():
    """Live run: a designer passed --kind instagram. A name that fits only one kind is read as that kind; an unclear one is still an error."""
    code, out = run("check_text", "--text", "Two new vegan pastries, from 5 January.", "--kind", "instagram")
    assert code == 0, out
    expect(out, "instagram-caption")
    result_line(out)
    code, out = run("check_text", "--text", "Hello", "--kind", "linkedin")
    assert code == 2, out
    expect(out, "ERROR:", "linkedin-note", "linkedin-message")


@case("check_text")
def case_text_linkedin_message():
    """Re-run: a free LinkedIn account sends a message after the connection is accepted, not a 200-character note."""
    msg = "Hi {first_name}, thanks for connecting. " + _words(60)
    code, out = run("check_text", "--text", msg, "--kind", "linkedin-message")
    assert code == 0 and "PROBLEM" not in out, out
    expect(out, "8,000")
    code, out = run("check_text", "--text", "x" * 8100, "--kind", "linkedin-message")
    expect(out, "PROBLEM:")


@case("check_text")
def case_text_hashtags():
    tags = " ".join(f"#tag{i}" for i in range(31))
    code, out = run("check_text", "--text", "New bakes this week. " + tags, "--kind", "instagram-caption")
    expect(out, "PROBLEM:", "31 hashtags")
    code, out = run("check_text", "--text", "New bakes. #a #b #c #d #e #f", "--kind", "instagram-caption")
    expect(out, "PROBLEM:", "6 hashtags")
    code, out = run("check_text", "--text", "New bakes. #a #b #c #d #e", "--kind", "instagram-caption")
    expect_none(out)


@case("check_text")
def case_text_uk_spelling_and_leftovers():
    code, out = run("check_text", "--text", "Pick a color and we'll organize the center piece.", "--kind", "facebook-post", "--uk")
    expect(out, "CHECK:", "color → colour", "organize → organise", "center → centre")
    expect_none(out)
    code, out = run("check_text", "--text", "Opening on [TO CONFIRM] at the new shop.", "--kind", "gbp-post", "--for", "import")
    expect(out, "PROBLEM:", "[TO CONFIRM]")
    code, out = run("check_text", "--text", "Opening on [TO CONFIRM] at the new shop.", "--kind", "gbp-post")
    expect(out, "CHECK:", "[TO CONFIRM]")
    expect_none(out)
    code, out = run("check_text", "--text", "Hi {first_name}, thanks for connecting.", "--kind", "linkedin-note", "--for", "import")
    expect_none(out)  # a merge field is expected in an import file
    code, out = run("check_text", "--text", "Welcome to {company}!", "--kind", "meta-title", "--for", "website")
    expect(out, "PROBLEM:", "{company}")


@case("check_text")
def case_text_csv_column_x_and_sms():
    f = path("posts.csv")
    with open(f, "w", encoding="utf-8") as fh:
        fh.write("date,text\n2027-01-05,Short post\n2027-01-06," + "a" * 279 + "😀\n")
    code, out = run("check_text", f, "--column", "text", "--kind", "x-post")
    expect(out, "PROBLEM:", "row 3", "281 characters")  # an emoji counts as 2 on X
    assert "row 2" not in "".join(l for l in out.splitlines() if l.startswith("PROBLEM")), out
    code, out = run("check_text", "--text", "a" * 170, "--kind", "sms")
    expect(out, "CHECK:", "2 texts")
    code, out = run("check_text", "--text", "It’s ready " + "a" * 70, "--kind", "sms")
    expect(out, "CHECK:", "70")


@case("check_text")
def case_text_odd_inputs():
    f = path("posts2.csv")
    open(f, "w").write("text\nhello\n")
    for args in (["--text", "hi", "--kind", "myspace-post"], ["--kind", "x-post"], [f, "--kind", "x-post"], [f, "--kind", "x-post", "--column", "nope"]):
        code, out = run("check_text", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


# ---------------------------------------------------------------------------------------------
# check_csv
# ---------------------------------------------------------------------------------------------
LEAD_COLS = "profile_url,first_name,last_name,company_name,position,email,location,website,source,fit_reason,icebreaker,status"


def _csv(name, text, encoding="utf-8"):
    f = path(name)
    with open(f, "w", encoding=encoding, newline="") as fh:
        fh.write(text)
    return f


@case("check_csv")
def case_csv_leads_routes():
    rows = [
        "https://www.linkedin.com/in/jane-baker-123,Jane,Baker,Hearth & Crumb,Owner,,London,hearthandcrumb.co.uk,Company site 2026-11-30,Independent bakery,,new",
        ",Sam,Patel,Mill Lane Cafe,Owner,hello@milllane.example,Leeds,,Mill Lane site 2026-11-30,Cafe,,email only",
        ",,,Rye & Co,,,York,https://ryeandco.example,Directory 2026-11-30,Deli,,website only",
        ",,,Corner Deli,,,York,,Directory 2026-11-30,Deli,,no route",
    ]
    code, out = run("check_csv", _csv("leads.csv", LEAD_COLS + "\n" + "\n".join(rows) + "\n"), "--for", "leads")
    assert code == 0, out
    expect(out, "CHECK:", "1 row has no contact route", "row 5")
    expect_none(out)  # a row with an email but no profile_url is fine
    none = [LEAD_COLS] + [f",,,Shop {i},,,York,,Directory 2026-11-30,Deli,,new" for i in range(3)]
    code, out = run("check_csv", _csv("leads-none.csv", "\n".join(none) + "\n"), "--for", "leads")
    expect(out, "PROBLEM: no row has a contact route")


@case("check_csv")
def case_csv_leads_duplicates_and_bad_values():
    rows = [
        ",,,Hearth & Crumb Ltd,,info@hearth.example,London,,Site 2026-11-30,Bakery,,new",
        ",,,hearth and crumb,,,London,hearth.example,Directory 2026-11-30,Bakery,,new",
        "https://www.linkedin.com/in/amy-1,Amy,Lee,Oven Co,Owner,,Hull,,Site 2026-11-30,Bakery,,new",
        "https://www.linkedin.com/in/bo-2,Bo,Chan,Oven Co,Baker,,Hull,,Site 2026-11-30,Bakery,,new",
        "https://www.linkedin.com/company/oven-co,Cy,Dee,Kiln,Owner,not-an-email,Hull,,Site 2026-11-30,Bakery,[TO CONFIRM],new",
    ]
    code, out = run("check_csv", _csv("leads-dup.csv", LEAD_COLS + "\n" + "\n".join(rows) + "\n"), "--for", "leads")
    expect(out, "PROBLEM: duplicate", "Hearth & Crumb", "rows 2 and 3")
    assert "Oven Co" not in " ".join(l for l in out.splitlines() if "duplicate" in l), out  # two people at one firm is fine
    expect(out, "linkedin.com/in/", "not-an-email", "[TO CONFIRM]")


@case("check_csv")
def case_csv_buffer():
    head = "Text,Image URL,Tags,Posting Time\n"
    code, out = run("check_csv", _csv("buffer-instagram-jan.csv", head +
                    "New loaf #bread,,,2099-01-05 09:00\n"
                    "Old post,https://cdn.example/a.jpg,,2020-01-01 09:00\n"
                    "Bad time,https://cdn.example/b.jpg,,05/01/2099 9am\n"), "--for", "buffer")
    assert code == 0, out
    expect(out, "PROBLEM:", "row 2", "image", "in the past", "YYYY-MM-DD HH:mm")
    good = head + "Fresh bread today #bakery,https://cdn.example/a.jpg,,2099-01-05 09:00\n"
    code, out = run("check_csv", _csv("buffer-instagram-ok.csv", good), "--for", "buffer")
    expect_none(out)
    code, out = run("check_csv", _csv("buffer-facebook.csv", head + "Text only is fine on Facebook,,,\n"), "--for", "buffer")
    expect_none(out)
    code, out = run("check_csv", _csv("buffer-x.csv", "text,image url\nhi,\n"), "--for", "buffer", "--channel", "x")
    expect(out, "PROBLEM:", "Text", "Image URL")  # Buffer's column names are case-sensitive
    long_post = head + ("Fresh bread " * 140) + ",,,2099-01-05 09:00\n"  # 1,680 characters: over Google's 1,500
    for name, extra in (("buffer-google.csv", []), ("buffer-posts.csv", ["--channel", "google"])):
        code, out = run("check_csv", _csv(name, long_post), "--for", "buffer", *extra)
        assert code == 0, (name, out)
        expect(out, "PROBLEM:", "1,500")


@case("check_csv")
def case_csv_gmail_drafts():
    head = "message_id,to,subject,body,priority,owner_needed,note_for_owner\n"
    bad = head + ('18c2,ann@example.com,Your order,"Hi Ann,\nNote: check the refund first.\nThanks",high,yes,\n'
                  '18c3,bo@example.com,Re: hours,"Hi Bo, we open at 8.",low,no,\n')
    code, out = run("check_csv", _csv("drafts.csv", bad), "--for", "gmail-drafts")
    assert code == 0, out
    expect(out, "PROBLEM:", "row 2", "Note:", "note_for_owner")
    hr = "message_id,to,subject,body,note_for_owner\n,,Your application,\"Hi Priya, thanks for applying.\",Add Priya's email: the CV came as a file\n"
    code, out = run("check_csv", _csv("hr-drafts.csv", hr), "--for", "gmail-drafts")
    expect_none(out)
    expect(out, "CHECK:", "Baba must fill")
    marked = "message_id,to,subject,body,note_for_owner\n,[TO CONFIRM: Priya's email],Your application,Hi Priya.,Find her email\n"
    code, out = run("check_csv", _csv("marked.csv", marked), "--for", "gmail-drafts")
    expect(out, "PROBLEM:", "[TO CONFIRM]")
    assert "aren't email addresses" not in out, out  # reported once, as a mark to fill in
    bom = "﻿message_id;to;subject;body;note_for_owner\n18c4;cy@example.com;Booking;Hi Cy, see you at 10.;Nothing to check\n"
    code, out = run("check_csv", _csv("semi.csv", bom), "--for", "gmail-drafts")
    expect_none(out)
    assert "missing" not in out.lower(), out


@case("check_csv")
def case_csv_gmail_drafts_marks_the_owner_will_see():
    """A [TO CONFIRM] in a draft the owner must check first is a CHECK (the prompt allows it); one in the owner's note isn't counted."""
    head = "message_id,to,subject,body,priority,owner_needed,note_for_owner\n"
    flagged = head + ('18d1,sam@example.com,Interview,"Hi Sam, could you come in on [TO CONFIRM: interview date]?",high,yes,'
                      '"Pick the [TO CONFIRM] date, then send"\n'
                      '18d2,jo@example.com,Re: hours,"Hi Jo, we open at 8.",low,no,\n')
    code, out = run("check_csv", _csv("flagged-drafts.csv", flagged), "--for", "gmail-drafts")
    assert code == 0, out
    expect(out, "CHECK:", "1 [TO CONFIRM] mark", "row 2")
    assert result_line(out) == "RESULT: 0 problems, 1 check", out
    unflagged = head + '18d3,al@example.com,Order,"Hi Al, it ships on [TO CONFIRM: date].",low,no,\n'
    code, out = run("check_csv", _csv("unflagged-drafts.csv", unflagged), "--for", "gmail-drafts")
    expect(out, "PROBLEM:", "[TO CONFIRM]")  # nobody is asked to look before it's sent

@case("check_csv")
def case_csv_generic_encoding_and_odd():
    f = _csv("win.csv", "name,city\nRenée,Zürich\n", encoding="cp1252")
    code, out = run("check_csv", f, "--for", "generic")
    expect(out, "PROBLEM:", "UTF-8")
    code, out = run("check_csv", _csv("ok.csv", "email,first_name,step1_subject\na@example.com,Al,Idea for {company_name}\n"), "--for", "generic")
    expect_none(out)  # merge fields are expected in an outreach-tool import
    for args in ([path("ok.csv")], [path("ok.csv"), "--for", "heyreach"], [_csv("empty.csv", ""), "--for", "generic"]):
        code, out = run("check_csv", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


# ---------------------------------------------------------------------------------------------
# check_dates
# ---------------------------------------------------------------------------------------------
def _txt(name, text):
    f = path(name)
    with open(f, "w", encoding="utf-8") as fh:
        fh.write(text)
    return f


@case("check_dates")
def case_dates_lists_and_christmas_weekends():
    """Every day in "Tuesday 15, Friday 17 and Thursday 24 December" is read; a weekend in the Christmas period is still in it."""
    f = _txt("rota.md", "Interviews on Tuesday 15, Friday 17, Tuesday 22 and Thursday 24 December 2026. Reopening Sat 2 Jan 2027.\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    assert code == 0, out
    expect(out, "PROBLEM: 17 December 2026 is a Thursday, not a Friday")
    season = next((l for l in out.splitlines() if "20 December and 2 January" in l), "")
    assert "2 January 2027" in season and "22 December 2026" in season, out
    assert result_line(out).startswith("RESULT: 1 problem,"), out
    f = _txt("steps.md", "Email step 1: day 0, Tuesday 12 January 2027. Step 2: day 3, Friday 15 January 2027. "
                         "Deliveries on 15, 17 and 22 December 2026.\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    assert "0 January" not in out and "3 January" not in out, out  # "day 0, Tuesday 12 January": a step number, not a date
    expect(out, "OK: 5 dates found")


@case("check_dates")
def case_dates_range_takes_its_year():
    """"1 Jan–30 Nov 2026" is one range: its start is 1 January 2026, not the coming 1 January 2027."""
    f = _txt("range.md", "Sales from 1 Jan–30 Nov 2026 rose 8%. Orders from 1 December to 31 January 2027 doubled. Report on 3 March.\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    assert code == 0, out
    expect(out, "1 January 2026", "1 December 2026", "Sunday 31 January 2027")
    import re
    assert not re.search(r"(?<!\d)1 January 2027", out), out  # (31 January 2027 is the range's real end)
    assert "3 March 2026" not in out, out  # a date on its own still means the coming one


@case("check_dates")
def case_dates_wrong_weekday():
    f = _txt("plan.md", "We reopen on Monday 15 December 2026.\nTastings: Fri, 18 Dec 2026 and Sat 19/12/2026.\n")
    code, out = run("check_dates", f, "--today", "2026-12-01")
    assert code == 0, out
    expect(out, "PROBLEM: 15 December 2026 is a Tuesday", "line 1")
    assert out.count("PROBLEM:") == 1, out  # Fri 18 Dec and Sat 19/12 are right
    result_line(out)


@case("check_dates")
def case_dates_holidays_past_and_season():
    f = _txt("notes.txt", "Deliveries on 25/12/2026. The offer ended on 3 March 2026. Pop-up on 22 December 2026.\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    expect(out, "CHECK:", "Christmas Day", "in the past", "3 March 2026", "22 December 2026")
    expect_none(out)


@case("check_dates")
def case_dates_weekend_holiday_has_a_substitute_day():
    """December's support triage called Sat 26 Dec 2026 the bank holiday; the day off is Mon 28 Dec."""
    f = _txt("triage.md", "Open on Sat 26 Dec 2026? (bank holiday)\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    expect(out, "Boxing Day falls on Saturday 26 December 2026", "substitute", "Monday 28 December 2026")
    assert "26 December 2026 is Boxing Day, a bank holiday" not in out, out
    code, out = run("check_dates", "--add-days", "16", "--from", "2026-12-10")
    expect(out, "Monday 28 December 2026")


@case("check_dates")
def case_dates_in_a_spreadsheet():
    """A content calendar is often an xlsx: date cells and dates written as text are both read."""
    import datetime
    from openpyxl import Workbook
    wb = Workbook()
    ws = wb.active
    ws.title = "Calendar"
    ws.append(["Post date", "Caption"])
    ws.append([datetime.datetime(2026, 12, 25), "Open as usual"])
    ws.append(["Friday 2 January 2027", "New year, new loaf"])
    f = path("calendar.xlsx")
    wb.save(f)
    code, out = run("check_dates", f, "--today", "2026-12-10")
    assert code == 0, out
    expect(out, "Christmas Day", "Calendar row 2", "PROBLEM:", "is a Saturday, not a Friday", "Calendar row 3")


@case("check_dates")
def case_dates_working_days():
    code, out = run("check_dates", "--working-days", "3", "--from", "2026-12-23", "--region", "england")
    assert code == 0, out
    expect(out, "2026-12-30", "Christmas Day", "Boxing Day (observed)", "weekend", "holidays 0.")
    code, out = run("check_dates", "--working-days", "1", "--from", "2026-12-31", "--region", "scotland")
    expect(out, "2027-01-05")
    code, out = run("check_dates", "--working-days", "1", "--from", "2026-12-31")
    expect(out, "2027-01-04")  # England: no 2 January holiday
    code, out = run("check_dates", "--add-days", "2", "--from", "2026-12-23")
    expect(out, "2026-12-25", "CHECK:", "Christmas Day")


@case("check_dates")
def case_dates_clean_yearless_csv_and_us():
    f = _txt("ok.md", "Open Tuesday 15 December 2026, and again Tuesday 5 January.\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    expect_none(out)  # 5 January with no year is the coming one, 2027, a Tuesday
    expect(out, "OK:")
    csv_f = _txt("cal.csv", "Date,Day,Post\n2027-01-05,Monday,New year bakes\n2027-01-06,Wednesday,Veganuary\n")
    code, out = run("check_dates", csv_f, "--today", "2026-12-10")
    expect(out, "PROBLEM: 5 January 2027 is a Tuesday", "row 2")
    assert out.count("PROBLEM:") == 1, out
    us = _txt("us.txt", "Launch: Tuesday 12/15/2026.\n")
    code, out = run("check_dates", us, "--us", "--today", "2026-12-01")
    expect_none(out)
    expect(out, "OK:")


@case("check_dates")
def case_dates_month_and_odd():
    code, out = run("check_dates", "--month", "2026-12")
    expect(out, "December 2026", "Christmas Day", "Boxing Day")
    for args in (["--working-days", "3"], ["--working-days", "3", "--from", "2026-13-01"], ["--month", "2026-12", "--region", "texas"], []):
        code, out = run("check_dates", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


# ---------------------------------------------------------------------------------------------
# check_claims
# ---------------------------------------------------------------------------------------------
BRIEF = "Hearth & Crumb is an independent bakery in Hackney, family-run since 2001. We bake sourdough, croissants (4.5 each) and seasonal cakes. Rated 4.8 on Google.\n"


@case("check_claims")
def case_claims_not_in_facts():
    facts = _txt("BRIEF.md", BRIEF)
    out_f = _txt("page.md", "Our sourdough is baked daily. Croissants are £4.50. Serving Hackney since 1998. An independent bakery.\n")
    code, out = run("check_claims", out_f, "--facts", facts)
    assert code == 0, out
    expect(out, "CHECK:", "baked daily", "since 1998", "remove", "[TO CONFIRM]")
    checks = [l.lower() for l in out.splitlines() if l.startswith("CHECK:")]
    assert not any("4.50" in l or "independent" in l for l in checks), out  # both are in the facts
    assert result_line(out) == "RESULT: 0 problems, 2 checks", out
    code, out = run("check_claims", out_f, "--facts", facts, "--allow", "baked daily")
    assert "daily" not in out, out
    assert result_line(out) == "RESULT: 0 problems, 1 check", out


@case("check_claims")
def case_claims_site_folder_and_placeholders():
    import os
    facts = _txt("BRIEF2.md", BRIEF)
    site = path("site")
    os.makedirs(site, exist_ok=True)
    with open(os.path.join(site, "index.html"), "w", encoding="utf-8") as f:
        f.write('<html><head><meta name="description" content="Award-winning bakery in Hackney."></head><body>'
                '<img src="a.jpg" alt="Our 5-star sourdough"><p>Call {phone} or see https://__baba_site__/menu. From [PRICE].</p>'
                '<p>Free delivery on every order [TO CONFIRM].</p></body></html>')
    code, out = run("check_claims", site, "--facts", facts)
    expect(out, "CHECK:", "“award-winning bakery”", "5-star", "index.html")
    assert "free delivery" not in out.lower(), out  # already marked [TO CONFIRM]
    assert "{phone}" not in out and "PRICE" not in out, out
    expect_none(out)


@case("check_claims")
def case_claims_clean_docx():
    import docx
    facts = _txt("BRIEF3.md", BRIEF)
    d = docx.Document()
    d.add_paragraph("A family-run independent bakery in Hackney since 2001, rated 4.8 on Google.")
    d.add_paragraph("Croissants £4.50. Our best croissant is the almond one, and your first coffee is on us.")
    f = path("about.docx")
    d.save(f)
    code, out = run("check_claims", f, "--facts", facts)
    assert code == 0, out
    expect(out, "OK:")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out  # "our best croissant" and "your first coffee" aren't claims
    code, out = run("check_claims", _txt("london.md", "The best bakery in London, and the only one with a wood oven.\n"), "--facts", facts)
    expect(out, "the best bakery", "the only one")
    code, out = run("check_claims", _txt("you.md", "Claim it back if you’re insured with Bupa, or if you are registered with a GP.\n"), "--facts", facts)
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out  # about the reader, not a claim by the business
    code, out = run("check_claims", _txt("alt.md", "Alt text: fresh loaves and fresh bread on the counter.\n"), "--facts", facts)
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out  # "fresh" describes a photo; it isn't a checkable claim
    for args in ([f], [f, "--facts", path("missing.md")], [path("nope.md"), "--facts", facts]):
        code, out = run("check_claims", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)



@case("check_claims")
def case_claims_folder_without_pages_is_an_error():
    """An app's source folder has no web pages: "0 claims found, all in the facts" was a silent pass."""
    app = _site("claims-app", {"app/index.tsx": "export default () => <Text>Award-winning sourdough since 1998</Text>;\n"})
    code, out = run("check_claims", app, "--facts", _txt("BRIEF6.md", BRIEF))
    assert code == 2 and "ERROR:" in out and "no web pages" in out, (code, out)
    assert "OK:" not in out, out
    code, out = run("check_plain", app, "--for", "public")
    assert code == 2 and "no web pages" in out, (code, out)

@case("check_claims")
def case_claims_ordinary_words_and_long_lists():
    """Ordinals, verbs and the required draft notice aren't claims; a long list counts every claim and shows words first."""
    facts = _txt("BRIEF5.md", BRIEF)
    plain = _txt("plain.md", "If the first parcel is lost, we send another in the first week. Leading a shift means opening up. "
                             "Please add the person's first name. DRAFT – for review by a qualified lawyer before use.\n")
    code, out = run("check_claims", plain, "--facts", facts)
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    code, out = run("check_claims", _txt("claims2.md", "The first bakery in Hackney to bake rye. Hackney's first sourdough school. "
                                                       "The leading bakery in Hackney.\n"), "--facts", facts)
    low = out.lower()
    assert "first bakery" in low and "hackney's first" in low and "leading bakery" in low, out
    many = _txt("many.md", "".join(f"Item {i} costs £{i}.50. " for i in range(101, 146)) + "Our award-winning loaf.\n")
    code, out = run("check_claims", many, "--facts", facts)
    assert "award-winning" in out, out  # a claim word isn't hidden behind 45 prices
    assert result_line(out) == "RESULT: 0 problems, 46 checks", out  # every claim counted, not just the lines shown
    counts_add_up(out)

@case("check_numbers")
def case_numbers_label_points_to_its_row():
    """Re-run (grader A): "Rye & Caraway Kit sold 81" passed because 81 was another product's figure."""
    book = _book("products.xlsx", [["Product", "Units", "Revenue"], ["Rye & Caraway Kit", 95, 1234.5], ["Country Kit", 81, 2000],
                                   ["Starter Jar", 120, 900], ["Repeat rate", 0.635, None]], sheet="Products")
    rep = _txt("products.md", "The Rye & Caraway Kit sold 81 units.\nThe Country Kit sold 81 units.\nStarter Jar revenue was £900.\n"
                              "The repeat rate is 64% of customers.\nWe sold 120 units of one product.\n")
    code, out = run("check_numbers", rep, "--data", book)
    assert code == 0, out
    flagged = [l for l in out.splitlines() if l.startswith("CHECK:")]
    assert len(flagged) == 1 and "81" in flagged[0] and "Rye & Caraway Kit" in flagged[0] and "95" in flagged[0], out
    assert result_line(out) == "RESULT: 0 problems, 1 check", out  # 64% is 63.5% rounded; 120 has no label to follow
    js = _txt("workings.json", '{"kits": {"rye_caraway_kit_units": 95, "country_kit_units": 81}}')
    code, out = run("check_numbers", rep, "--data", js, book)
    assert result_line(out) == "RESULT: 0 problems, 1 check", out


@case("check_numbers")
def case_numbers_against_data():
    # Net profit is a formula, so it only has a value once the workbook is recalculated.
    data = _book("pack.xlsx", [["Item", "Value"], ["Sales", 11492.30], ["Margin", 0.12], ["Costs", 3000], ["Net profit", "=B2-B4"]], sheet="P&L")
    report = _txt("summary.md", "# Summary, page 2\n\nSales were £11.5k in 2026, a margin of 12%. Costs £3,000 and net profit £8,492.30 on 15/12/2026.\n"
                  "We also gained 9,999 followers. Call 01632 960 123.\n1. Keep prices.\n12. Review in Table 14 on page 18.\nPage 12 of 14\n")
    code, out = run("check_numbers", report, "--data", data)
    assert code == 0, out
    expect(out, "CHECK: 9,999 isn't in the data", "summary.md line 4")
    assert result_line(out) == "RESULT: 0 problems, 1 check", out  # £11.5k = 11,492.30; 12% = 0.12; years, dates, phones, list and page numbers skipped
    code, out = run("check_numbers", report, "--data", data, "--tolerance", "0.5%")
    assert result_line(out) == "RESULT: 0 problems, 1 check", out



@case("check_numbers")
def case_numbers_long_list_counts_every_figure():
    data = _txt("small.csv", "month,sales\nJan,100\n")
    report = _txt("long.md", "".join(f"Line {i}: £{i},250 of sales. " for i in range(11, 56)) + "\n")
    code, out = run("check_numbers", report, "--data", data)
    assert code == 0, out
    expect(out, "more figures")
    assert result_line(out) == "RESULT: 0 problems, 45 checks", out  # 45 figures missing, though only 40 are listed
    counts_add_up(out)

@case("check_numbers")
def case_numbers_accounts_export_with_a_title_line():
    """Xero and QuickBooks exports start with a title line; each row's and column's total counts as in the data."""
    data = _csv("xero-pl.csv", "Hearth & Crumb Ltd - Profit and Loss, exported from Xero 02/12/2026\n"
                "Account,Jan-26,Feb-26,Mar-26\n"
                "Sales - Café,18240,17110,19870\n"
                "Sales - Online,3120,2840,3410\n")
    report = _txt("pl-summary.md", "Café sales were £18,240 in January and £19,870 in March, £55,220 for the quarter.\n"
                  "January sales were £21,360 in all. Online sales reached £9,370.\nWe also sold 7,777 loaves.\n")
    code, out = run("check_numbers", report, "--data", data)
    assert code == 0, out
    expect(out, "CHECK: 7,777 isn't in the data")
    assert result_line(out) == "RESULT: 0 problems, 1 check", out  # 55,220 and 9,370 are row totals; 21,360 is January's column total


@case("check_numbers")
def case_numbers_label_conflict():
    data = _book("pack2.xlsx", [["Item", "A", "B"], ["Net profit", 8510, 8150], ["Monthly", 709, 0], ["Costs", 3000, 3500]])
    a = _txt("report-a.md", "Net profit £8,510 for the year. Monthly net profit £709.\n")
    b = _txt("report-b.md", "Summary: net profit was £8,150, up on last year. Net profit £8.5k.\n"
             "Total costs were £3,000 in January and total costs were £3,500 in February.\n")
    code, out = run("check_numbers", a, b, "--data", data)
    assert code == 0, out
    expect(out, "PROBLEM:")
    line = [l for l in out.splitlines() if l.startswith("PROBLEM:")][0]
    assert "net profit" in line.lower() and line.index("8,510") < line.index("8,150"), line
    assert "report-a.md" in line and "report-b.md" in line, line
    # £8.5k agrees with £8,510; monthly and per-month figures are different things
    assert result_line(out) == "RESULT: 1 problem, 0 checks", out


@case("check_numbers")
def case_numbers_clean_docx_and_odd_inputs():
    import docx
    data = _book("clean.xlsx", GOOD_ROWS)
    d = docx.Document()
    d.add_paragraph("Sales were £220 over two months, with net profit of £90.")
    t = d.add_table(rows=2, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "Costs", "£130"
    t.cell(1, 0).text, t.cell(1, 1).text = "Net profit", "£90"
    f = path("numbers.docx")
    d.save(f)
    code, out = run("check_numbers", f, "--data", data)
    assert code == 0, out
    expect(out, "OK:")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    # CSV (BOM, semicolons) and JSON data
    csv_data = _csv("data.csv", "﻿Item;Value\r\nSales;£1,234.50\r\nGrowth;12%\r\n")
    json_data = _txt("data.json", '{"orders": 2000, "rate": "0.25"}')
    code, out = run("check_numbers", _txt("r.md", "Sales £1,234.50, growth 12%, 2,000 orders, a 25% rate.\n"), "--data", csv_data, json_data)
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    # A workbook with a broken formula still gives a report, not a traceback
    broken = _book("broken.xlsx", [["Item", "Value"], ["Sales", 500], ["Bad", "=B2+"]])
    code, out = run("check_numbers", _txt("r2.md", "Sales £500.\n"), "--data", broken)
    assert code == 0 and "Traceback" not in out, out
    expect(out, "couldn't recalculate")
    for args in ([f], [f, "--data", path("missing.xlsx")], [path("pic.png"), "--data", data], [f, "--data", data, "--tolerance", "lots"]):
        code, out = run("check_numbers", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


def _fake_key(prefix, n=32, seed=7):
    """A random key-shaped string, built at run time so no key-like text is committed."""
    import random
    rnd = random.Random(seed)
    return prefix + "".join(rnd.choice("ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789") for _ in range(n))


def _site(name, files):
    root = path(name)
    for rel, text in files.items():
        f = os.path.join(root, rel)
        os.makedirs(os.path.dirname(f), exist_ok=True)
        with open(f, "wb" if isinstance(text, bytes) else "w", **({} if isinstance(text, bytes) else {"encoding": "utf-8"})) as fh:
            fh.write(text)
    return root


PRIVACY_FACTS = "Hearth & Crumb, 12 Mare Street, London E8 4RP. hello@hearthandcrumb.co.uk, 020 7946 0321.\n"


@case("check_privacy")
def case_privacy_never_anywhere():
    stripe = _fake_key("sk_" + "live_", 28)
    site = _site("leaky", {
        "pay.md": "Card on file: 4111 1111 1111 1111, expires 09/28.\nPay to GB82 WEST 1234 5698 7654 32 by Friday.\nNI number AB 12 34 56 C.\n",
        "src/lib/stripe.ts": f'export const stripe = new Stripe("{stripe}");\nconst publishableKey = "pk_test_123";\n',
        "chart.png": b"\x89PNG\r\n\x1a\n",
    })
    code, out = run("check_privacy", site, "--for", "internal")
    assert code == 0, out
    expect(out, "PROBLEM: card number ending 1111", "PROBLEM: IBAN ending", "PROBLEM: National Insurance number", "PROBLEM: secret", "stripe.ts line 1", "1 picture")
    assert stripe not in out and stripe[:12] not in out, out  # never print a secret
    assert "4111 1111 1111 1111" not in out, out
    assert result_line(out) == "RESULT: 4 problems, 0 checks", out


@case("check_privacy")
def case_privacy_reads_spreadsheets():
    """A workbook is a zip: it was skipped as binary, so a card number in a chart's data sheet passed."""
    site = _site("chart-data", {"notes.md": "Monthly sales chart for the website.\n"})
    import openpyxl
    wb = openpyxl.Workbook()
    ws = wb.active
    ws.append(["Customer", "Email", "Card"])
    ws.append(["Jo Bloggs", "jo.bloggs@gmail.com", "4111 1111 1111 1111"])
    wb.save(os.path.join(site, "orders.xlsx"))
    code, out = run("check_privacy", site, "--for", "public", "--facts", _txt("PF.md", PRIVACY_FACTS))
    assert code == 0, out
    expect(out, "card number ending 1111", "j…@gmail.com", "orders.xlsx")
    clean = _site("chart-data-clean", {"notes.md": "Monthly sales chart.\n"})
    _book(os.path.join("chart-data-clean", "sales.xlsx"), [["Month", "Sales"], ["Jan", 100]])
    code, out = run("check_privacy", clean, "--for", "public", "--facts", _txt("PF3.md", PRIVACY_FACTS))
    expect(out, "in 2 files")  # the workbook is counted, not skipped
    assert "4111 1111 1111 1111" not in out, out  # never printed in full
    code, out = run("check_privacy", os.path.join(site, "orders.xlsx"), "--for", "public", "--facts", _txt("PF2.md", PRIVACY_FACTS))
    expect(out, "card number ending 1111", "j…@gmail.com")


@case("check_privacy")
def case_privacy_long_list_counts_every_detail():
    page = _txt("guestbook.md", "".join(f"Thanks to guest{i}@gmail.com for the kind words. " for i in range(35)) + "\n")
    code, out = run("check_privacy", page, "--for", "public")
    assert code == 0, out
    assert counts_add_up(out)["PROBLEM"] >= 35, out


@case("check_privacy")
def case_privacy_public_and_facts():
    facts = _txt("PRIVACY-BRIEF.md", PRIVACY_FACTS)
    site = _site("bakery-site", {
        "index.html": "<html><body><h1>Hearth &amp; Crumb</h1><p>Email <a href='mailto:hello@hearthandcrumb.co.uk'>hello@hearthandcrumb.co.uk</a>"
                      " or orders@hearthandcrumb.co.uk, call 020 7946 0321.</p><img src='logo@2x.png' alt=''>"
                      "<svg><path d='M020 7946 0322 L1 2'/></svg><script>var t = 1734567890123;</script></body></html>",
        "reviews.html": "<p>Lovely cake! Jane Doe, jane.doe@gmail.com, 07400 123456, DOB 03/04/1990</p>",
    })
    code, out = run("check_privacy", site, "--for", "public", "--facts", facts)
    assert code == 0, out
    expect(out, "PROBLEM: email address j", "reviews.html", "PROBLEM: phone number ending 456", "PROBLEM: date of birth")
    assert "jane.doe@gmail.com" not in out, out
    assert result_line(out) == "RESULT: 3 problems, 0 checks", out  # the business's own email, domain and phone are fine
    clean = _site("clean-site", {"index.html": "<p>hello@hearthandcrumb.co.uk · 020 7946 0321 · <a href='tel:+442079460321'>Call</a></p>"})
    code, out = run("check_privacy", clean, "--for", "public", "--facts", facts)
    expect(out, "OK:")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out


@case("check_privacy")
def case_privacy_drafts_and_odd_inputs():
    drafts = _csv("privacy-drafts.csv", "message_id,to,subject,body,note_for_owner\n"
                  "m1,sam@example.co.uk,Re: refund,\"Hi Sam, we've refunded you. Any questions, email bob.smith@outlook.com.\",\n"
                  "m2,ann@example.co.uk,Re: bank,\"Thanks Ann, we'll pay sort code 20-00-00, account 12345678 today.\",\n")
    code, out = run("check_privacy", drafts, "--for", "drafts")
    assert code == 0, out
    expect(out, "CHECK: email address b", "row 2, column body", "PROBLEM: sort code and account number", "row 3, column body")
    assert "column to" not in out, out  # the to column is expected
    assert result_line(out) == "RESULT: 1 problem, 1 check", out
    code, out = run("check_privacy", _txt("notes.md", "Call Priya on 07400 123457 or priya@gmail.com about the rota.\n"))
    expect(out, "CHECK: 1 email address and 1 phone number in notes.md")
    assert result_line(out) == "RESULT: 0 problems, 1 check", out
    for args in ([path("missing-folder")], [drafts, "--for", "everyone"]):
        code, out = run("check_privacy", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


@case("check_uk_details")
def case_uk_bad_details():
    site = _site("uk-site", {
        "index.html": "<footer>Hearth &amp; Crumb Ltd. Company No. 1234567. VAT GB 123 4567 89. Tel 0161 496 0732. 41 Tib Street, Manchester SW1A1AA.</footer>",
        "about.html": "<p>Registered in England and Wales, company number 12345678.</p>",
        "contact.html": "<p>Company number 12345687. ICO registration Z123456. Sort code 20-00-0.</p>",
        "logo.png": b"\x89PNG\r\n\x1a\n",
    })
    code, out = run("check_uk_details", site)
    assert code == 0, out
    expect(out, "PROBLEM: VAT number GB 123 4567 89 on index.html fails its check", "PROBLEM: company number 1234567", "written two ways",
           "CHECK: postcode SW1A1AA", "space", "format only", "PROBLEM: ICO", "PROBLEM: sort code", "drama")
    two = [l for l in out.splitlines() if "written two ways" in l][0]
    assert "12345678" in two and "12345687" in two and "about.html" in two and "contact.html" in two, two
    assert result_line(out) == "RESULT: 5 problems, 2 checks", out


@case("check_uk_details")
def case_uk_drama_numbers_and_colours():
    """Hex colours aren't postcodes; drama-range mobiles and 01632 numbers are found though the phone library calls them invalid."""
    f = _txt("brand.md", "Brand colours: #E3F0EE (mint) and #B33A23. Call 07700 900123 or 01632 960123. Shop: 41 Tib Street, Manchester M4 1LA.\n")
    code, out = run("check_uk_details", f)
    assert code == 0, out
    expect(out, "CHECK: phone number 07700 900123", "CHECK: phone number 01632 960123", "drama")
    low = out.lower()
    assert "e3f" not in low and "isn't a valid uk number" not in low, out
    assert result_line(out) == "RESULT: 0 problems, 2 checks", out


@case("check_uk_details")
def case_uk_facts_and_clean():
    facts = _txt("UK-BRIEF.md", "Hearth & Crumb Ltd, company number 14829301, VAT GB 999 9999 73. Phone 0161 496 0732. 41 Tib Street, Manchester M4 1LA.\n")
    clean = _txt("footer.md", "Hearth & Crumb Ltd · Company no. 14829301 · VAT reg. GB999999973 · 0161 496 0732 · 41 Tib Street, Manchester M4 1LA\n"
                 "Wholesale enquiries: 0121 234 5678. Scottish partner SC123456, charity no. SC012345, FCA FRN 123456.\n")
    code, out = run("check_uk_details", clean, "--facts", facts)
    assert code == 0, out
    expect(out, "OK:", "format only", "CHECK: phone number 0161 496 0732", "in the brief", "confirm the real number")
    assert result_line(out) == "RESULT: 0 problems, 1 check", out  # the brief's own number is still a drama number: said once
    wrong = _txt("footer2.md", "Company no. 14829310 · VAT GB999999973 · 41 Tib Street, Manchester M4 1AL\n")
    code, out = run("check_uk_details", wrong, "--facts", facts)
    expect(out, "PROBLEM: company number 14829310", "brief (14829301)", "PROBLEM: postcode M4 1AL", "brief (M4 1LA)")
    assert result_line(out) == "RESULT: 2 problems, 0 checks", out
    import docx
    d = docx.Document()
    t = d.add_table(rows=1, cols=2)
    t.cell(0, 0).text, t.cell(0, 1).text = "Company number", "14829310"  # label and value in separate cells
    f = path("uk-table.docx")
    d.save(f)
    code, out = run("check_uk_details", f, "--facts", facts)
    expect(out, "PROBLEM: company number 14829310", "table 1, row 1")
    code, out = run("check_uk_details", _txt("none.md", "Lovely bread, baked every morning.\n"))
    assert code == 0 and result_line(out) == "RESULT: 0 problems, 0 checks", out
    for args in ([path("missing-site")], [clean, "--facts", path("missing.md")]):
        code, out = run("check_uk_details", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


PLAIN_TEXT = ("We bake bread every morning. Our shop opens at eight. You can buy a loaf, a cake or a coffee. "
              "We use flour from a mill near us. Ask us if you want a cake for a party. We are happy to help. "
              "Our team will call you back the same day. Come and say hello.\n")
HARD_TEXT = ("Notwithstanding the aforementioned considerations, organisational stakeholders are hereinafter obligated to "
             "operationalise comprehensive interdepartmental accountability mechanisms, facilitating institutional "
             "transformation and administrative rationalisation pursuant to contemporaneous regulatory requirements. "
             "Consequentially, implementation responsibilities necessitate unprecedented collaborative organisational "
             "participation, notwithstanding considerable infrastructural complications.\n")


@case("check_plain")
def case_plain_hard_text():
    long_sentence = " ".join(["word"] * 44) + " end."
    f = _txt("hard.md", HARD_TEXT + long_sentence + "\nCLICK HERE TO READ OUR FULL TERMS AND CONDITIONS NOW.\n")
    code, out = run("check_plain", f, "--for", "public")
    assert code == 0, out
    expect(out, "PROBLEM: reading ease", "target 60", "CHECK: 45 words", "“hereinafter”", "plain alternative", "capitals", "click here")
    assert len([l for l in out.splitlines() if l.startswith("PROBLEM:")]) == 1, out  # everything else is judgement: CHECK


@case("check_plain")
def case_plain_long_sentence_list_counts_every_one():
    long = "We bake bread and cakes every morning for the shop and for the cafes and offices nearby who order from us each week of the year and more"
    f = _txt("long-sentences.md", " ".join(f"{long} number {i}." for i in range(14)) + "\n")
    code, out = run("check_plain", f, "--for", "public")
    assert code == 0, out
    expect(out, "more sentences over")
    assert counts_add_up(out)["CHECK"] >= 14, out


@case("check_plain")
def case_plain_job_ad_and_clean():
    f = _txt("job.md", "We want a young and energetic barista to join our team. You will make coffee and serve customers.\n")
    code, out = run("check_plain", f, "--for", "job-ad")
    expect(out, "CHECK: “young”", "CHECK: “energetic”", "Equality Act")
    code, out = run("check_plain", _txt("plain.md", PLAIN_TEXT), "--for", "public")
    assert code == 0, out
    expect(out, "OK: reading ease")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    notes = _txt("notes-plain.md", PLAIN_TEXT +
                 '<script type="application/ld+json"> { "@context": "https://schema.org", "@type": "Bakery", "name": "Hearth and Crumb", "address": { "@type": "PostalAddress", "streetAddress": "41 Tib Street", "addressLocality": "Manchester" }, "telephone": "0161 496 0732", "openingHours": "Tu-Fr 07:30-16:00" } </script>\n'
                 "Key dates: Fri 1 Jan New Year's Day; Veganuary runs all month; Sat 9 Jan our birthday offer; Mon 18 Jan Blue Monday post; Thu 21 Jan squirrel day; Mon 25 Jan Burns Night; Fri 29 Jan last orders for kits.\n"
                 "Drafts file: /tmp/baba-work/support/drafts.csv with the replies and notes for the owner to read today.\n")
    code, out = run("check_plain", notes, "--for", "public")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out  # code, a list split by semicolons and a path aren't long sentences
    code, out = run("check_plain", _txt("legal-plain.md", HARD_TEXT), "--for", "business")
    expect(out, "target 40")
    code, out = run("check_plain", _txt("empty.md", "\n"))
    assert code == 0 and "RESULT: 0 problems, 0 checks" in out, out
    for args in ([path("missing.md")], [f, "--for", "children"]):
        code, out = run("check_plain", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


BRIEF_MENU = ("Make a menu page for Hearth & Crumb. Call us on 0161 496 0732.\n\n"
              "- Opening hours for every day\n- A sourdough loaf at £4.80\n- A link to order celebration cakes\n")


@case("check_brief")
def case_brief_draft_and_check():
    folder = path("brief-work")
    os.makedirs(folder, exist_ok=True)
    brief = os.path.join(folder, "menu-brief.md")
    with open(brief, "w", encoding="utf-8") as fh:
        fh.write(BRIEF_MENU)
    code, out = run("check_brief", "--draft", brief)
    assert code == 0, out
    draft = os.path.join(folder, "CHECKLIST.draft.md")
    expect(out, "CHECKLIST.draft.md", "5 items")
    with open(draft, encoding="utf-8") as fh:
        items = [l for l in fh.read().splitlines() if l.startswith("- ")]
    assert len(items) == 5, items
    assert all("::" in l for l in items), items
    joined = "\n".join(items)
    assert "0161 496 0732" in joined and "£4.80" in joined and "Opening hours" in joined, joined
    site = _site("brief-site", {
        "index.html": "<h1>Menu</h1><p>Sourdough loaf £4.80. Call 0161-496-0732.</p><a href='/cakes'>Order celebration cakes</a>",
        "about.html": "<h2>Opening hours</h2><p>Tue to Sat, 8am to 4pm.</p>",
    })
    checklist = os.path.join(folder, "CHECKLIST.md")
    with open(checklist, "w", encoding="utf-8") as fh:
        fh.write("\n".join(items) + "\n- Gluten-free options :: gluten-free | gluten free\n- Delivery area and price :: delivery :: £\n")
    code, out = run("check_brief", "--checklist", checklist, site)
    assert code == 0, out
    expect(out, "OK: FOUND Opening hours", "in about.html", "PROBLEM: MISSING Gluten-free options", "PROBLEM: MISSING Delivery area")
    assert result_line(out) == "RESULT: 2 problems, 0 checks", out  # the phone matches with dashes; both groups needed for delivery
    with open(checklist, "w", encoding="utf-8") as fh:
        fh.write("\n".join(items) + "\n")
    code, out = run("check_brief", "--checklist", checklist, site)
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    for args in (["--checklist", path("none.md"), site], ["--draft"], [site]):
        code, out = run("check_brief", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)


@case("check_brief")
def case_brief_pictures_and_spreadsheets():
    """A picture is matched by its name only (no "couldn't read" warning); a spreadsheet's cells are read, alone or in a folder."""
    from PIL import Image
    from openpyxl import Workbook
    folder = path("brief-mixed")
    os.makedirs(folder, exist_ok=True)
    picture = os.path.join(folder, "cover.png")
    Image.new("RGB", (8, 8), "white").save(picture)
    wb = Workbook()
    wb.active.append(["Week 1", "Veganuary bake-along"])
    plan = os.path.join(folder, "plan.xlsx")
    wb.save(plan)
    checklist = path("brief-mixed-checklist.md")
    with open(checklist, "w", encoding="utf-8") as fh:
        fh.write("- Cover picture :: cover.png\n- January post :: Veganuary\n")
    code, out = run("check_brief", "--checklist", checklist, picture, plan)
    assert code == 0, out
    expect(out, "OK: FOUND Cover picture", "OK: FOUND January post in plan.xlsx")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    code, out = run("check_brief", "--checklist", checklist, folder)
    expect(out, "OK: FOUND January post in plan.xlsx")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out


BRIEF_PROSE = ("Build Brightline Physio's website. Pages: Home, Services & prices, About us, Book an appointment "
               "(booking form: name, email, phone, preferred days/times, message). No photos, no reviews: don't invent any. Deliver brightline-site.zip.\n"
               "Delivery is free over £45, as now. Platforms: Instagram, Facebook and Google Business Profile. 3 posts a week.\n"
               "January themes the owner mentioned: sourdough baking kits (Bake at Home), 'Veganuary', and the café being cosy.\n\n"
               "- Services: initial assessment 60 min £70; follow-up 45 min £55\n"
               "- Hours: Mon–Fri 7:00–20:00, Sat 8:00–13:00.\n"
               "- Team (Dr Sam Okafor, Ellie Marsh, Tomasz Nowak), all HCPC registered.\n"
               "- Accepts Bupa and AXA Health insurance.\n")


@case("check_brief")
def case_brief_prose_and_lists():
    folder = path("prose-brief")
    os.makedirs(folder, exist_ok=True)
    brief = os.path.join(folder, "brief.md")
    with open(brief, "w", encoding="utf-8") as fh:
        fh.write(BRIEF_PROSE)
    code, out = run("check_brief", "--draft", brief)
    assert code == 0, out
    with open(os.path.join(folder, "CHECKLIST.draft.md"), encoding="utf-8") as fh:
        text = fh.read()
    items = [l for l in text.splitlines() if l.startswith("- ")]
    for line in ("- Pages: Home :: home", "- Pages: Services & prices :: services & prices", "- booking form: email :: email",
                 "- Services: initial assessment 60 min £70 :: initial assessment :: £70", "- Hours: Mon–Fri 7:00–20:00, Sat 8:00–13:00 :: hours",
                 "- Dr Sam Okafor :: sam okafor", "- file brightline-site.zip :: brightline-site.zip", "- price £45 :: £45",
                 "- Platforms: Google Business Profile :: google business profile", "- January themes the owner mentioned: 'Veganuary' :: veganuary",
                 "- January themes the owner mentioned: sourdough baking kits (Bake at Home) :: sourdough baking kits",
                 "- January themes the owner mentioned: the café being cosy :: café being cosy | café being"):
        assert line in items, (line, items)
    assert any(l.startswith("- time 20:00 ::") for l in items) and any(l.startswith("- time 13:00 ::") for l in items), items
    assert "# - No photos, no reviews: don't invent any." in text, text  # not wanted: listed to check by eye, not searched for
    assert not any("Build Brightline" in l for l in items), items  # a plain sentence isn't an item
    outputs = _site("prose-out", {
        "brightline-site.zip": b"PK",
        "index.html": "<nav>Home · Services and prices · About us · Book an appointment</nav><p>Initial assessment (60 minutes) £70. Follow-up £55.</p>"
                      "<h2>Opening hours</h2><p>Mon to Fri 7:00 to 20:00, Sat 8:00 to 13:00</p><p>Sam Okafor, Ellie Marsh. All HCPC registered.</p>"
                      "<p>Bupa and AXA Health accepted.</p><form><label>Name</label><label>Email</label><label>Phone</label>"
                      "<label>Preferred days and times</label><label>Message</label></form>",
    })
    checklist = os.path.join(folder, "CHECKLIST.md")
    with open(checklist, "w", encoding="utf-8") as fh:  # the agent removes the lines that aren't for this piece of work
        fh.write("\n".join(l for l in items if not l.startswith(("- Platforms", "- January", "- price £45"))) + "\n")
    code, out = run("check_brief", "--checklist", checklist, outputs)
    expect(out, "OK: FOUND Pages: Services & prices", "OK: FOUND Services: initial assessment 60 min £70", "OK: FOUND file brightline-site.zip",
           "PROBLEM: MISSING Tomasz Nowak",
           "OK: FOUND booking form: preferred days/times", "OK: FOUND Accepts Bupa and AXA Health insurance")  # "/" also matches "and"; 3 words also try the first 2
    assert result_line(out) == "RESULT: 1 problem, 0 checks", out



BRIEF_BABA = (  # the way Baba briefs a specialist: "Label: sentences" lines, no bullets
    "Goal: the owner wants a November management pack: how the business is doing year to date, cash position and runway, "
    "who owes money (and a chase list), DSO for wholesale customers, and how many pounds of sales a month she needs to break even.\n"
    "Data (saved unchanged from Xero by me): work/finance/pl.csv. I saved the bank statement as uploads/bank.csv. Today is 6 December 2026.\n"
    "Questions: the owner asks: \"How did online sales do in 2026? Which kits sell best, what's my average order, are people coming back, "
    "and which months were strongest?\" She wants to decide which kits to push for Christmas and January.\n"
    "Output: the triage table and the drafts file so I can create Gmail drafts, plus the top contact reasons with fixes. "
    "Flag anything for the owner. Your report: the direct answers with figures. Done = figures reconcile.\n"
    "Deliver: outputs/sales.xlsx (summary sheet, monthly table) and 2–3 charts as PNG in outputs/.\n")


@case("check_brief")
def case_brief_in_babas_format():
    """Baba writes briefs as "Goal: / Output:" sentences: the lists, questions and deliverables in them become items."""
    folder = path("baba-brief")
    os.makedirs(folder, exist_ok=True)
    brief = os.path.join(folder, "brief.md")
    with open(brief, "w", encoding="utf-8") as fh:
        fh.write(BRIEF_BABA)
    code, out = run("check_brief", "--draft", brief)
    assert code == 0, out
    with open(os.path.join(folder, "CHECKLIST.draft.md"), encoding="utf-8") as fh:
        text = fh.read()
    whats = [l[2:].split(" :: ")[0] for l in text.splitlines() if l.startswith("- ")]
    for what in ("how the business is doing year to date", "cash position and runway", "who owes money (and a chase list)",
                 "DSO for wholesale customers", "how many pounds of sales a month she needs to break even",
                 "How did online sales do in 2026", "Which kits sell best", "what's my average order", "are people coming back",
                 "which months were strongest", "She wants to decide which kits to push for Christmas and January",
                 "the triage table", "the drafts file so I can create Gmail drafts", "the top contact reasons with fixes",
                 "Flag anything for the owner", "Your report: the direct answers with figures", "summary sheet", "monthly table",
                 "2–3 charts as PNG in outputs/"):
        assert what in whats, (what, whats)
    for noise in ("saved", "Today is", "Done", "Data", "outputs/sales.xlsx"):  # inputs and the done line aren't things to deliver
        assert not any(w.startswith(noise) for w in whats), (noise, whats)
    assert "no bullets or headings" not in text, text
    assert all(" :: " in l and l.split(" :: ")[1].strip() for l in text.splitlines() if l.startswith("- ")), text  # every item has a term


BRIEF_BABA_LISTS = (
    "Goal: design spec for Brightline's new website (4 pages: Home, Services & prices, About us, Book an appointment). "
    "Facts: uploads/cv-1.txt and work/briefs/notes.md.\n"
    "Also: the owner wants to choose between 2 text-logo ideas: make them as SVG files for the chooser.\n"
    "Need: job description + job ad (ad for Indeed and the café's Instagram), an interview kit with scoring guide, screening of the "
    "4 CVs against the must-haves, candidate email drafts (invite for the shortlisted, kind rejection for the others), and the role details file.\n"
    "Output: outputs/plan.docx (about 8–10 pages: contents page, page numbers, one simple chart of 2026 monthly sales, executive summary first) "
    "AND a PDF version outputs/plan.pdf. Deliverables: outputs/social.xlsx (+ CSV), the posts document, and 3 branded graphics as PNG "
    "(one tip card, one offer card for free delivery over £45, one 'open hours' card), outputs/ad.txt and outputs/logo-1.svg.\n")


@case("check_brief")
def case_brief_in_babas_format_lists():
    """Lists in brackets after a label, "Need:" lists without "a"/"the", "AND", and the files to deliver (not the inputs)."""
    folder = path("baba-brief-lists")
    os.makedirs(folder, exist_ok=True)
    brief = os.path.join(folder, "brief.md")
    with open(brief, "w", encoding="utf-8") as fh:
        fh.write(BRIEF_BABA_LISTS)
    code, out = run("check_brief", "--draft", brief)
    assert code == 0, out
    with open(os.path.join(folder, "CHECKLIST.draft.md"), encoding="utf-8") as fh:
        lines = [l[2:] for l in fh.read().splitlines() if l.startswith("- ")]
    whats = [l.split(" :: ")[0] for l in lines]
    for what in ("Home", "Services & prices", "About us", "Book an appointment", "make them as SVG files for the chooser",
                 "job description", "job ad (ad for Indeed and the café's Instagram)", "an interview kit with scoring guide",
                 "screening of the 4 CVs against the must-haves", "candidate email drafts", "invite for the shortlisted",
                 "kind rejection for the others", "the role details file", "contents page", "page numbers",
                 "one simple chart of 2026 monthly sales", "executive summary first", "a PDF version outputs/plan.pdf",
                 "the posts document", "3 branded graphics as PNG", "one tip card", "one offer card for free delivery over £45",
                 "one 'open hours' card", "file ad.txt", "file logo-1.svg", "file plan.docx"):
        assert what in whats, (what, whats)
    for noise in ("file cv-1.txt", "file notes.md"):  # files the brief gives as inputs aren't deliverables
        assert noise not in whats, (noise, whats)
    expect(out, "check_doc.py", "--pages 8-10")  # "about 8–10 pages" is a length to check, not a word to find
    with open(os.path.join(folder, "CHECKLIST.draft.md"), encoding="utf-8") as fh:
        assert "--pages 8-10" in fh.read()
    one = os.path.join(folder, "one.md")
    with open(one, "w", encoding="utf-8") as fh:
        fh.write("Output: outputs/pack.xlsx and a 1–2 page summary outputs/summary.pdf. Also a one-page flyer.\n")
    code, out = run("check_brief", "--draft", one)
    expect(out, "--pages 1-2", "--pages 1")

def _gps_photo(name, size=(3000, 2000)):
    from PIL import Image
    im = Image.new("RGB", size, "#c84")
    ex = Image.Exif()
    ex[0x8825] = {1: "N", 2: (51.0, 30.0, 12.5), 3: "W", 4: (0.0, 7.0, 39.0)}
    ex[0x0112] = 6  # stored sideways: should come out upright
    f = path(name)
    im.save(f, "JPEG", exif=ex, quality=95)
    return f


@case("make_images")
def case_images_resize_and_check():
    from PIL import Image
    photo = _gps_photo("shopfront.jpg")
    code, out = run("make_images", "check", photo)
    assert code == 0, out
    expect(out, "PROBLEM: GPS", "3000×2000")
    out_dir = path("resized")
    code, out = run("make_images", "resize", photo, "--out", out_dir)
    assert code == 0, out
    expect(out, "OK:", "metadata removed")
    r = Image.open(os.path.join(out_dir, "shopfront.jpg"))
    assert max(r.size) <= 1600 and r.size[1] > r.size[0], r.size  # upright: the sideways photo is now portrait
    assert not dict(r.getexif().get_ifd(0x8825)) and not r.getexif().get(0x0112), dict(r.getexif())
    code, out = run("make_images", "check", os.path.join(out_dir, "shopfront.jpg"), "--size", "instagram-portrait")
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    png = path("post.png")
    Image.new("RGBA", (1080, 1350), (210, 69, 43, 255)).save(png)
    code, out = run("make_images", "check", png, "--size", "instagram-portrait")
    expect(out, "CHECK:", "JPEG only", "resize --jpeg")
    code, out = run("make_images", "resize", png, "--out", path("as-jpeg"), "--jpeg")
    assert code == 0, out
    j = Image.open(os.path.join(path("as-jpeg"), "post.jpg"))
    assert j.format == "JPEG" and j.mode == "RGB", (j.format, j.mode)  # a PNG for Instagram becomes a JPEG copy
    copy = path("shopfront-copy.jpg")
    shutil.copy(photo, copy)
    code, out = run("make_images", "strip", copy)
    assert code == 0, out
    expect(out, "OK:", "metadata removed", "turned upright")
    s = Image.open(copy)
    assert s.size == (2000, 3000), s.size  # same pixels, turned upright, in place
    assert not dict(s.getexif().get_ifd(0x8825)) and not s.getexif().get(0x0112), dict(s.getexif())
    noted = path("noted.jpg")
    Image.new("RGB", (400, 300), "#345").save(noted, comment=b"taken at 41 Tib Street")
    code, out = run("make_images", "strip", noted)
    assert "comment" not in Image.open(noted).info, Image.open(noted).info  # a JPEG comment is metadata too


@case("make_images")
def case_images_icons_cards_and_odd_inputs():
    from PIL import Image
    out_dir = path("expo-icons")
    code, out = run("make_images", "icons", "--text", "H", "--bg", "#7A2E1F", "--fg", "#FFF8EE", "--set", "expo", "--out", out_dir)
    assert code == 0, out
    # Expo SDK 54+ templates name the Android pictures android-icon-*.png (re-run: the tool still wrote adaptive-icon.png)
    for name, size in (("icon.png", 1024), ("android-icon-foreground.png", 1024), ("android-icon-background.png", 1024),
                       ("android-icon-monochrome.png", 1024), ("splash-icon.png", 1024), ("favicon.png", 48)):
        assert Image.open(os.path.join(out_dir, name)).size == (size, size), name
    assert not os.path.exists(os.path.join(out_dir, "adaptive-icon.png")), os.listdir(out_dir)
    assert Image.open(os.path.join(out_dir, "icon.png")).mode == "RGB"  # the App Store refuses an icon with a see-through layer
    fore = Image.open(os.path.join(out_dir, "android-icon-foreground.png")).convert("RGBA")
    back = Image.open(os.path.join(out_dir, "android-icon-background.png")).convert("RGBA")
    mono = Image.open(os.path.join(out_dir, "android-icon-monochrome.png")).convert("RGBA")
    assert fore.getpixel((0, 0))[3] == 0 and back.getpixel((0, 0)) == (0x7A, 0x2E, 0x1F, 255), (fore.getpixel((0, 0)), back.getpixel((0, 0)))
    assert mono.getpixel((0, 0))[3] == 0 and mono.getchannel("A").getextrema()[1] == 255, "the monochrome icon is the letter's shape"
    expect(out, '"backgroundImage": "./assets/android-icon-background.png"', '"monochromeImage": "./assets/android-icon-monochrome.png"')
    assert result_line(out) == "RESULT: 0 problems, 0 checks", out
    code, out = run("make_images", "icons", "--text", "H", "--bg", "#888", "--fg", "#777", "--set", "favicon", "--out", path("grey-icons"))
    expect(out, "PROBLEM: contrast")
    import re
    assert re.search(r'Try --(?:fg|bg) "#[0-9A-F]{6}"', out), out
    assert Image.open(os.path.join(path("grey-icons"), "favicon.ico")).format == "ICO"
    card = path("card.png")
    code, out = run("make_images", "card", "--title", "Fresh sourdough every morning at Hearth & Crumb in Manchester", "--subtitle", "41 Tib Street",
                    "--bg", "#7A2E1F", "--fg", "#FFF8EE", "--size", "instagram-portrait", "--out", card)
    assert code == 0, out
    assert Image.open(card).size == (1080, 1350)
    for args in (["resize", path("nope.jpg"), "--out", out_dir], ["icons", "--text", "H", "--bg", "red", "--fg", "#fff", "--set", "android", "--out", out_dir],
                 ["check", _txt("not-a-picture.jpg", "hello")], ["fly"]):
        code, out = run("make_images", *args)
        assert code == 2 and "ERROR:" in out, (args, code, out)



# --- Final whole-branch review ---------------------------------------------------------------------

@case("common")
def case_prices_with_pence_are_read():
    """Review I1: the time mask ate "£6.50" and "12.75%", so made-up prices passed every check."""
    raws = [n.raw.strip() for n in common().find_numbers("A loaf is £6.50, a cake £12.99; 3.75% off and 12.75% back. Open 8.30 to 5.30pm, or 9:15.")]
    assert raws == ["£6.50", "£12.99", "3.75%", "12.75%"], raws  # times stay out
    facts = _txt("BRIEF_PENCE.md", "Croissants 4.5 each. Rated 4.8 on Google.\n")
    code, out = run("check_claims", _txt("prices.md", "Croissants are £4.50 and our sourdough loaf is £6.50.\n"), "--facts", facts)
    expect(out, "CHECK:", "6.50")
    assert not any(l.startswith(("CHECK: “£4.50”", "PROBLEM: “£4.50”")) for l in out.splitlines()), out  # £4.50 = 4.5 in the facts
    code, out = run("check_numbers", _txt("aov.md", "Average order value was £12.50.\n"), "--data", _csv("aov.csv", "Metric,Value\nAverage order value,13.10\n"))
    expect(out, "12.50")
    assert result_line(out) != "RESULT: 0 problems, 0 checks", out


@case("common")
def case_text_tools_on_locked_or_damaged_files():
    """Review I2: a password-protected or damaged PDF or Word file gave a traceback instead of an ERROR: line."""
    import pypdf
    w = pypdf.PdfWriter()
    w.append(_pdf("to-lock.pdf", "Opening on Tuesday 15 December 2026 at £6.50."))
    w.encrypt(user_password="secret", owner_password="owner-secret")
    locked = path("locked.pdf")
    with open(locked, "wb") as fh:
        w.write(fh)
    facts, ok = _txt("facts-ok.md", "A bakery.\n"), _txt("ok.md", "Average order value was £12.50.\n")
    for bad in (locked, _txt("damaged.pdf", "%PDF-1.4\nthis isn't really a PDF\n"), _txt("damaged.docx", "this isn't really a Word file\n")):
        for args in (("check_text", "--kind", "linkedin-post", bad), ("check_plain", bad), ("check_dates", bad), ("check_claims", bad, "--facts", facts),
                     ("check_claims", ok, "--facts", bad), ("check_numbers", ok, "--data", bad), ("check_numbers", bad, "--data", facts)):
            code, out = run(*args)
            assert code == 2 and "ERROR:" in out and "Traceback" not in out, (args, code, out)
            if bad == locked:
                expect(out, "password")


@case("check_uk_details")
def case_uk_other_registration_numbers_arent_company_numbers():
    """Review I3: "VAT Registration No", "ICO Registration No" and "Charity Registration No" were read as company numbers."""
    f = _txt("footer.md", "Hearth & Crumb Ltd, registered in England and Wales, company number 12345678. Registered office: 41 Tib Street, Manchester M4 1LX.\n"
                          "VAT Registration No: GB 123 4567 82. ICO Registration No: ZA123456. Charity Registration No. 1234567.\n")
    code, out = run("check_uk_details", f)
    assert code == 0, out
    expect_none(out)
    assert "company number GB" not in out and "company number 1234567" not in out and "company number ZA" not in out, out


@case("check_numbers")
def case_numbers_scope_before_the_comma_and_asides():
    """Review I4: "In January, ..." / "In February, ..." and figures in brackets were compared as if they were the same figure."""
    data = _csv("scope.csv", "Item,Value\nJan sales,25560\nFeb sales,24100\nManchester profit,3100\nLeeds profit,2400\nA,341\nB,183\nC,236\nD,215\n")
    rep = _txt("periods.md", "In January, total sales were £25,560. In February, total sales were £24,100.\n"
                             "## Message 1\nLength: 341 characters at most (fallback 183)\n## Message 2\nLength: 236 characters at most (fallback 215)\n")
    code, out = run("check_numbers", rep, "--data", data)
    assert code == 0, out
    expect_none(out)
    code, out = run("check_numbers", _txt("places.md", "For the Manchester shop, net profit was £3,100. For the Leeds shop, net profit was £2,400.\n"), "--data", data)
    expect_none(out)
    expect(out, "CHECK:", "net profit", "Leeds")  # may cover different things: asked, not flagged as wrong


@case("check_dates")
def case_dates_day_column_goes_with_the_date_column():
    """Review I5: the Day column was checked against every date column, so a "Draft due" date got a wrong-weekday PROBLEM."""
    f = _csv("cal-due.csv", "Date,Day,Post,Draft due\n15/12/2026,Tue,Winter loaf,11/12/2026\n17/12/2026,Thu,Mince pies,14/12/2026\n")
    code, out = run("check_dates", f, "--today", "2026-12-10")
    assert code == 0, out
    expect_none(out)
    code, out = run("check_dates", _csv("cal-due2.csv", "Draft due,Date,Day,Post\n11/12/2026,16/12/2026,Tue,Winter loaf\n"), "--today", "2026-12-10")
    expect(out, "PROBLEM: 16 December 2026 is a Wednesday, not a Tuesday")


def _saved_value(book, cell, value):
    """Writes the result Excel would have saved for one formula cell (openpyxl saves formulas without results)."""
    import re as _re
    import shutil
    import zipfile
    tmp = book + ".tmp"
    with zipfile.ZipFile(book) as zin, zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED) as zout:
        for item in zin.infolist():
            data = zin.read(item.filename)
            if item.filename == "xl/worksheets/sheet1.xml":
                xml = data.decode("utf-8")
                xml, n = _re.subn(r'(<c r="' + cell + r'"[^>]*>\s*<f>[^<]*</f>)\s*(?:<v\s*/>|<v>\s*</v>)?', r"\g<1><v>" + str(value) + "</v>", xml)
                assert n == 1, xml[:500]
                data = xml.encode("utf-8")
            zout.writestr(item, data)
    shutil.move(tmp, book)
    return book


@case("check_xlsx")
def case_xlsx_expect_when_formulas_arent_recalculated():
    """Review I6: over 5,000 formulas, --expect said the row "has no numbers in it" (a false PROBLEM)."""
    rows = [["Item", "Value"], ["Sales", 500], ["Costs", 400], ["Net profit", "=B2-B3"]] + [[f"Row {i}", f"=B2*{i}"] for i in range(5100)]
    big = _book("big-expect.xlsx", rows)
    code, out = run("check_xlsx", big, "--expect", "Net profit=100")
    assert code == 0, out
    expect(out, "too many to recalculate")
    expect_none(out)
    expect(out, "CHECK:", "Net profit")
    _saved_value(big, "B4", 100)
    code, out = run("check_xlsx", big, "--expect", "Net profit=100", "--find", "Net profit")
    expect(out, "OK:", "Net profit is 100", "saved")
    expect_none(out)
    code, out = run("check_xlsx", big, "--expect", "Net profit=90")
    expect(out, "PROBLEM:", "Net profit is 100, expected 90")


@case("check_csv")
def case_csv_planning_file_to_confirm_is_a_check():
    """Review I7: [TO CONFIRM] in a planning CSV the owner reads was a PROBLEM, which pushes an agent to delete honest marks.
    --for plan is that file; generic stays strict, because a generic CSV may be loaded somewhere (an email sequence)."""
    f = _csv("plan.csv", "Date,Post\n05/01/2027,Two vegan pastries this month: [TO CONFIRM: pastry names]\n12/01/2027,See [WEBSITE] for opening hours\n")
    code, out = run("check_csv", f, "--for", "plan")
    assert code == 0, out
    expect(out, "CHECK:", "1 [TO CONFIRM] mark")
    expect(out, "PROBLEM:", "[WEBSITE]")
    assert not any("[TO CONFIRM]" in l for l in out.splitlines() if l.startswith("PROBLEM:")), out
    code, out = run("check_csv", f, "--for", "generic")
    expect(out, "PROBLEM:", "1 [TO CONFIRM] mark")


@case("check_contrast")
def case_contrast_inverse_text_isnt_paired_with_light_fills():
    """Review M3 (re-graded): white "textInverse" belongs on dark fills; pairing it with the page told agents to make it grey."""
    theme = ("export const colors = {\n  light: {\n    background: '#F6EFE4',\n    surface: '#FFFFFF',\n    text: '#2E2A26',\n"
             "    textInverse: '#FFFFFF',\n    primary: '#7A4A2A',\n  },\n};\n")
    code, out = run("check_contrast", "--code", _site("contrast-inverse", {"src/theme.ts": theme}))
    assert code == 0, out
    expect_none(out)


def main():
    only = sys.argv[1:]
    failed = 0
    for tool, fns in CASES.items():
        if only and tool not in only:
            continue
        for fn in fns:
            try:
                fn()
                print(f"PASS {fn.__name__}")
            except Exception:
                failed += 1
                print(f"FAIL {fn.__name__}")
                traceback.print_exc()
    print(f"{failed} failed" if failed else "all passed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
