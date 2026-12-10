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
