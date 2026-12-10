#!/usr/bin/env python3
"""check_doc.py: checks a Word (DOCX), PDF or PowerPoint (PPTX) file before you deliver it.

Usage:
  python3 check_doc.py FILE [--paper a4|letter] [--pages 1-2] [--png DIR]

Checks:
  DOCX  page size (A4 unless --paper letter), page numbers, an empty contents page, Markdown left in
        the text, headings typed as bold Normal text, pictures without alt text, text under 9 pt,
        too many fonts, filler (lorem ipsum, TBD, XXX) and [TO CONFIRM] placeholders.
  PDF   page size and count, characters the font can't draw (shown as black boxes), the same text
        checks, and every page saved as a PNG picture for you to look at with the read tool.
  PPTX  empty placeholders, Markdown, small text, pictures without alt text, placeholders.
  --pages 1-2 (or 8–10, or 1)  the length the brief asks for: a PDF or deck outside it is a PROBLEM;
        a Word file's page count is only a rough estimate here, so for Word it's a CHECK.

Example:
  python3 check_doc.py /mnt/session/outputs/business-plan.docx
"""
import argparse
import math
import os
import re
import sys
import zipfile

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import _common as c  # noqa: E402

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"
WP = "{http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing}"
SIZES = {"A4": (210.0, 297.0), "US Letter": (215.9, 279.4)}


def parse_pages(s):
    m = re.fullmatch(r"\s*(\d+)\s*(?:(?:-|–|—|to)\s*(\d+)\s*)?", s or "")
    lo, hi = (int(m.group(1)), int(m.group(2) or m.group(1))) if m else (0, 0)
    if not m or lo < 1 or hi < lo:
        c.usage_error(f'--pages must be a page count or range such as 2 or 1-2 (got "{s}").')
    return lo, hi


def check_length(report, n, limit, what="page", sure=True):
    if not limit:
        return
    lo, hi = limit
    want = f"{lo}" if lo == hi else f"{lo}–{hi}"
    got = f"{n} {what}{'s' if n != 1 else ''}"
    if lo <= n <= hi:
        report.ok(f"{got}, within the {want} asked for")
    elif not sure:
        report.check(f"about {got} by a rough count, and {want} {what}s were asked for: check the real count in a PDF copy "
                     "(check_doc.py on the PDF) or in Word.")
    else:
        fix = "shorten it (details can go in an appendix or the workbook)" if n > hi else "check nothing asked for is missing"
        report.problem(f"{got}, but {want} {what}{'' if want == '1' else 's'} {'was' if want == '1' else 'were'} asked for: {fix}.")


def paper_name(w_mm, h_mm):
    short_side, long_side = sorted((w_mm, h_mm))
    for name, (a, b) in SIZES.items():
        if abs(short_side - a) < 3 and abs(long_side - b) < 3:
            return name
    return f"{w_mm:.0f} × {h_mm:.0f} mm"


def check_paper(report, sizes, expected):
    """sizes: list of (where, name)."""
    wrong = [(w, n) for w, n in sizes if n != expected]
    if not wrong:
        report.ok(f"{expected} pages")
        return
    names = sorted({n for _, n in wrong})
    where = ", ".join(w for w, _ in wrong[:5])
    if any(n in SIZES for n in names):
        fix = "set section.page_width = Cm(21) and section.page_height = Cm(29.7) (python-docx starts in US Letter)" if expected == "A4" else "use US Letter (8.5 × 11 in)"
        report.problem(f"page size is {' and '.join(names)} ({where}), expected {expected}: {fix}.")
    else:
        report.check(f"page size is {' and '.join(names)} ({where}), not {expected}: fine only if that's intended.")


# ---------------------------------------------------------------------------------------------
# Word fields (PAGE, TOC): walk the XML in order and collect each field's instruction and shown text.
# ---------------------------------------------------------------------------------------------
def fields(root):
    out, stack = [], []
    for el in root.iter():
        tag = el.tag
        if tag == W + "fldSimple":
            out.append((el.get(W + "instr") or "", "".join(t.text or "" for t in el.iter(W + "t"))))
        elif tag == W + "fldChar":
            kind = el.get(W + "fldCharType")
            if kind == "begin":
                stack.append({"instr": "", "result": "", "phase": "instr"})
            elif kind == "separate" and stack:
                stack[-1]["phase"] = "result"
            elif kind == "end" and stack:
                f = stack.pop()
                out.append((f["instr"], f["result"]))
        elif tag == W + "instrText" and stack and stack[-1]["phase"] == "instr":
            stack[-1]["instr"] += el.text or ""
        elif tag == W + "t" and stack and stack[-1]["phase"] == "result":
            stack[-1]["result"] += el.text or ""
    return out


def toc_controls(root):
    """Word's own contents box (a content control marked Table of Contents): its shown text."""
    out = []
    for sdt in root.iter(W + "sdt"):
        gallery = [g.get(W + "val") for g in sdt.iter(W + "docPartGallery")]
        if any(g and "Table of Contents" in g for g in gallery):
            out.append("".join(t.text or "" for t in sdt.iter(W + "t")))
    return out


def run_size_pt(run, paragraph, default_pt):
    if run.font.size is not None:
        return run.font.size.pt
    style = paragraph.style
    while style is not None:
        if style.font is not None and style.font.size is not None:
            return style.font.size.pt
        style = style.base_style
    return default_pt


def default_size_pt(doc):
    sz = doc.styles.element.find(f"{W}docDefaults/{W}rPrDefault/{W}rPr/{W}sz")
    return int(sz.get(W + "val")) / 2 if sz is not None else 11.0


def is_bold(run, paragraph):
    if run.bold is not None:
        return run.bold
    style = paragraph.style
    while style is not None:
        if style.font is not None and style.font.bold is not None:
            return style.font.bold
        style = style.base_style
    return False


def check_docx(path, args, report):
    docx = c.ensure("docx", "python-docx")
    try:
        doc = docx.Document(path)
    except Exception as e:  # not a real DOCX
        c.usage_error(f"{path} couldn't be opened as a Word file ({e}).")
    body = doc.element.body

    # Paper
    sizes = [(f"section {i}", paper_name(s.page_width.mm, s.page_height.mm)) for i, s in enumerate(doc.sections, 1) if s.page_width and s.page_height]
    check_paper(report, sizes, args.paper)

    # How long is it? Words and page breaks, or Word's own saved count if that's higher
    # (python-docx keeps its template's stale "1 page", so a lower saved count means nothing).
    paragraphs = list(doc.paragraphs) + [p for t in doc.tables for row in t.rows for cell in row.cells for p in cell.paragraphs]
    words = sum(len(p.text.split()) for p in paragraphs)
    breaks = sum(1 for br in body.iter(W + "br") if br.get(W + "type") == "page") + len(doc.sections) - 1
    breaks += sum(1 for p in body.iter(W + "pageBreakBefore"))
    pages = max(breaks + 1, math.ceil(words / 500))
    try:
        with zipfile.ZipFile(path) as z:
            app = z.read("docProps/app.xml").decode("utf-8", "replace")
        m = re.search(r"<Pages>(\d+)</Pages>", app)
        if m:
            pages = max(pages, int(m.group(1)))
    except (KeyError, zipfile.BadZipFile):
        pass
    report.info(f"Word document: about {pages} page{'s' if pages != 1 else ''} (a rough count from words and page breaks: "
                f"tables and pictures aren't counted), {words} words.")
    check_length(report, pages, args.pages, sure=False)

    # Page numbers: a PAGE field in any header or footer
    has_page = False
    for s in doc.sections:
        for part in (s.footer, s.header, s.first_page_footer, s.first_page_header, s.even_page_footer, s.even_page_header):
            try:
                if part.is_linked_to_previous and part is not s.footer:
                    pass
                if any(re.search(r"\bPAGE\b", instr) for instr, _ in fields(part._element)):
                    has_page = True
            except Exception:
                continue
    if has_page:
        report.ok("page numbers in the footer")
    elif pages > 2:
        report.problem('no page numbers: add a PAGE field to the footer (w:fldSimple w:instr="PAGE").')

    # Contents page
    tocs = [result for instr, result in fields(body) if re.match(r"\s*TOC\b", instr)] + toc_controls(body)
    for result in tocs:
        shown = result.strip()
        if not shown or re.search(r"right-click|update field|no table of contents entries|error!", shown, re.I):
            report.problem("contents page is empty in any viewer that doesn't update fields (phones, Mac Preview, many email apps): pre-fill the contents field with the headings and their page numbers.")
            break
    else:
        if tocs:
            report.ok("contents page has entries")

    # Headings
    headed = [p for p in doc.paragraphs if p.style is not None and (p.style.name.startswith("Heading") or p.style.name == "Title")]
    fake = []
    for i, p in enumerate(doc.paragraphs, 1):
        text = p.text.strip()
        runs = [r for r in p.runs if r.text.strip()]
        if not text or not runs or p.style is None or p.style.name.startswith(("Heading", "Title", "List", "TOC", "Caption")):
            continue
        if len(text.split()) <= 10 and not re.search(r"[.:;,!?]$", text) and all(is_bold(r, p) for r in runs):
            fake.append((i, text))
    if fake:
        eg = "; ".join(f"paragraph {i}: {c.short(t, 40)}" for i, t in fake[:4])
        report.check(f"{len(fake)} line{'s look' if len(fake) != 1 else ' looks'} like a heading but use{'' if len(fake) != 1 else 's'} bold Normal text ({eg}): use Heading 1/2 styles so they reach the contents page and screen readers.")
    if not headed and pages >= 2:
        report.check("no paragraph uses a Heading style: a document over a page needs real headings (Heading 1/2).")

    # Pictures without alt text
    pics = list(body.iter(WP + "docPr"))
    no_alt = [p for p in pics if not (p.get("descr") or "").strip() and not (p.get("title") or "").strip()]
    if no_alt:
        report.problem(f"{len(no_alt)} of {len(pics)} picture{'s have' if len(no_alt) != 1 else ' has'} no alt text: describe each chart or picture (python-docx: inline.docPr.set('descr', '…')).")
    elif pics:
        report.ok(f"all {len(pics)} pictures have alt text")

    # Small text: body text under 9 pt and anything under 8 pt is too small; 8 pt in a dense
    # table can be a fair choice, so that is only a CHECK.
    default_pt = default_size_pt(doc)
    in_tables = {id(p._p) for t in doc.tables for row in t.rows for cell in row.cells for p in cell.paragraphs}
    small, dense = [], []
    for p in paragraphs:
        for r in p.runs:
            size = run_size_pt(r, p, default_pt)
            if not r.text.strip() or size >= 9:
                continue
            (dense if id(p._p) in in_tables and size >= 8 else small).append((size, r.text))
    if small:
        report.problem(f"{len(small)} piece{'s' if len(small) != 1 else ''} of text {'are' if len(small) != 1 else 'is'} too small, e.g. {small[0][0]:g} pt: {c.short(small[0][1], 40)}. Use at least 9 pt (8 pt only in dense tables).")
    if dense:
        report.check(f"{len(dense)} piece{'s' if len(dense) != 1 else ''} of table text at 8 pt: fine for a dense table, but use 9 pt or more if the reader will print or read it on a phone.")

    # Fonts
    fonts = {r.font.name for p in paragraphs for r in p.runs if r.font.name}
    fonts |= {p.style.font.name for p in paragraphs if p.style is not None and p.style.font is not None and p.style.font.name}
    if len(fonts) > 2:
        report.check(f"{len(fonts)} fonts used ({', '.join(sorted(fonts))}): a professional document normally uses one or two.")

    c.text_checks(report, c.extract_text(path))
    report.info("NOTE: Word pages can't be viewed as pictures here unless LibreOffice is installed (which soffice): check a PDF copy with this tool, or say in your report that the Word layout wasn't viewed.")


def check_pdf(path, args, report):
    pypdf = c.ensure("pypdf")
    try:
        reader = pypdf.PdfReader(path)
        if reader.is_encrypted and not reader.decrypt(""):
            report.check("the PDF is password-protected, so it couldn't be checked.")
            return
        pages = list(reader.pages)
    except Exception as e:
        c.usage_error(f"{path} couldn't be opened as a PDF ({e}).")

    sizes = []
    for i, pg in enumerate(pages, 1):
        box = pg.mediabox
        sizes.append((f"page {i}", paper_name(float(box.width) * 25.4 / 72, float(box.height) * 25.4 / 72)))
    report.info(f"PDF: {len(pages)} page{'s' if len(pages) != 1 else ''}.")
    check_paper(report, sizes, args.paper)
    check_length(report, len(pages), args.pages)

    pairs = c.extract_text(path)
    if not pairs:
        report.check("no text could be read from the PDF (a scan or pictures only?): look at the page pictures.")

    # Characters the font couldn't draw come out as ■ (or the replacement character) in a
    # built-in, non-embedded font such as Helvetica.
    boxed = []
    for i, pg in enumerate(pages, 1):
        text = ""
        try:
            text = pg.extract_text() or ""
        except Exception:
            pass
        n = text.count("■") + text.count("�")
        if n and not all_fonts_embedded(pg):
            boxed.append((i, n))
    if boxed:
        where = ", ".join(f"page {i}" for i, _ in boxed[:8])
        report.problem(f"{sum(n for _, n in boxed)} character(s) may show as boxes (■) on {where}: the built-in font can't draw them (for example ₹, Ł, ✓, emoji). Register a Unicode font such as DejaVu Sans (in matplotlib's mpl-data/fonts/ttf) and rebuild.")

    c.text_checks(report, pairs)
    render_pages(path, args, report)


def all_fonts_embedded(page):
    try:
        fonts = page["/Resources"]["/Font"]
    except Exception:
        return True
    for ref in fonts.values():
        font = ref.get_object()
        descs = [font.get("/FontDescriptor")]
        for d in font.get("/DescendantFonts") or []:
            descs.append(d.get_object().get("/FontDescriptor"))
        embedded = False
        for d in descs:
            if d is None:
                continue
            d = d.get_object()
            if any(k in d for k in ("/FontFile", "/FontFile2", "/FontFile3")):
                embedded = True
        if not embedded and str(font.get("/BaseFont", "")).lstrip("/") not in ("Symbol", "ZapfDingbats"):
            return False
    return True


def render_pages(path, args, report):
    pdfium = c.ensure("pypdfium2")
    stem = os.path.splitext(os.path.basename(path))[0]
    out = c.Path(args.png) if args.png else c.checks_dir(f"{stem}-pages")
    out.mkdir(parents=True, exist_ok=True)
    for old in out.glob("page-*.png"):
        old.unlink()
    pdf = pdfium.PdfDocument(path)
    n = len(pdf)
    for i in range(min(n, 40)):
        pdf[i].render(scale=80 / 72).to_pil().save(out / f"page-{i + 1:02d}.png")
    more = f" (first 40 of {n})" if n > 40 else ""
    report.info(f"Page pictures{more}: {out}/page-01.png … Look at each one with the read tool: headings stranded at the foot of a page, tables cut off, overlapping or tiny text, empty pages.")


def check_pptx(path, args, report):
    pptx = c.ensure("pptx", "python-pptx")
    from pptx.util import Emu
    try:
        prs = pptx.Presentation(path)
    except Exception as e:
        c.usage_error(f"{path} couldn't be opened as a PowerPoint file ({e}).")
    w, h = prs.slide_width or Emu(0), prs.slide_height or Emu(0)
    ratio = "16:9" if h and abs(w / h - 16 / 9) < 0.02 else "4:3" if h and abs(w / h - 4 / 3) < 0.02 else f"{w.inches:.1f} × {h.inches:.1f} in"
    report.info(f"Slides: {len(prs.slides)}, {ratio}.")
    check_length(report, len(prs.slides), args.pages, "slide")
    empty, small, no_alt, pics = [], [], [], 0
    for i, slide in enumerate(prs.slides, 1):
        for shape in slide.placeholders:
            if shape.has_text_frame and not shape.text_frame.text.strip():
                empty.append(f"slide {i} ({shape.placeholder_format.type and str(shape.placeholder_format.type).split('.')[-1].split(' ')[0].lower()})")
        for shape in slide.shapes:
            if shape.shape_type == 13 or shape._element.tag.endswith("}pic"):
                pics += 1
                cnv = shape._element.find(".//{http://schemas.openxmlformats.org/presentationml/2006/main}cNvPr")
                if cnv is None or not (cnv.get("descr") or "").strip():
                    no_alt.append(f"slide {i}")
            if shape.has_text_frame:
                for para in shape.text_frame.paragraphs:
                    for r in para.runs:
                        if r.text.strip() and r.font.size is not None and r.font.size.pt < 12:
                            small.append(f"slide {i}: {r.font.size.pt:g} pt")
    if empty:
        report.problem(f"empty placeholder on {', '.join(empty[:6])}: fill it or delete it (it shows 'Click to add …' when someone edits the deck).")
    if no_alt:
        report.problem(f"{len(no_alt)} of {pics} picture(s) have no alt text ({', '.join(no_alt[:5])}).")
    if small:
        report.check(f"{len(small)} bit(s) of text under 12 pt ({', '.join(small[:4])}): hard to read on a projector.")
    c.text_checks(report, c.extract_text(path))
    report.info("NOTE: slides can't be viewed as pictures here unless LibreOffice is installed (which soffice): if it is, convert to PDF and check that; otherwise say in your report that the slide layout wasn't viewed.")


def main():
    ap = argparse.ArgumentParser(prog="check_doc.py", description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("file")
    ap.add_argument("--paper", choices=["a4", "letter"], default="a4", help="expected paper size (default a4)")
    ap.add_argument("--png", help="folder for the PDF page pictures (default /tmp/baba-work/checks/<name>-pages)")
    ap.add_argument("--pages", help="the length asked for: a page (or slide) count or range, e.g. 1-2")
    args = ap.parse_args()
    args.pages = parse_pages(args.pages) if args.pages is not None else None
    args.paper = "A4" if args.paper == "a4" else "US Letter"
    path = c.need_file(args.file)
    ext = os.path.splitext(path)[1].lower()
    checks = {".docx": check_docx, ".pdf": check_pdf, ".pptx": check_pptx}
    if ext not in checks:
        c.usage_error(f"{path}: check_doc reads .docx, .pdf and .pptx files (for .doc or .ppt, save a .docx/.pptx copy first).")
    report = c.Report()
    checks[ext](path, args, report)
    report.finish()


if __name__ == "__main__":
    main()
