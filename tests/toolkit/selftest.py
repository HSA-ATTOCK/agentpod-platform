"""Self-test for baba/toolkit: builds faulty and clean sample files, runs each tool, checks its report.

    python3 tests/toolkit/selftest.py            # every case
    python3 tests/toolkit/selftest.py check_doc  # one tool's cases

Prints PASS/FAIL per case and exits 1 if any case fails.
"""
import os
import subprocess
import sys
import tempfile
import traceback

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
SCRIPTS = os.path.join(ROOT, "baba", "toolkit", "scripts")
TMP = tempfile.mkdtemp(prefix="toolkit-selftest-")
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
