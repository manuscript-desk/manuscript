# /// script
# requires-python = ">=3.10"
# ///
"""Compile what bib.py writes through thesis/main.tex in a scratch copy, so the entries are checked against the real preamble.

Each test skips when a tool it needs is missing, unless REQUIRE_LATEX is set: every test needs pdflatex, make pdf needs latexmk, biber and make,
and reading the PDF back needs pdftotext.
"""

import contextlib
import importlib.util
import io
import os
import random
import re
import shutil
import subprocess
import sys
import tempfile
import unicodedata
import unittest
from pathlib import Path
from unittest import mock

APP_ROOT = Path(__file__).resolve().parents[3]
ROOT = APP_ROOT / "examples" / "minimal-thesis"
TEX_JAIL = APP_ROOT / "scripts" / "tex-jail.ts"
SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "bib.py"
spec = importlib.util.spec_from_file_location("bib", SCRIPT)
bib = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bib)
BUILD = ["pdflatex", "latexmk", "biber", "make"]
# What pdftotext reads back where the PDF holds another code point that means the same: it reads U+2126 for U+03A9, U+2206 for U+0394 and U+00B5 for U+03BC.
READ_BACK = {"\u03bc": "\u00b5", "\u0394": "\u2206", "\u03a9": "\u2126", "\u2260": "\u0338=", "\u22c5": "\u00b7", "\u2033": "\u2032" * 2, "\u2034": "\u2032" * 3}


def require_tools(case, *tools):
    missing = [tool for tool in tools if not shutil.which(tool)]
    if missing:
        if os.environ.get("REQUIRE_LATEX"):
            case.fail(f"REQUIRE_LATEX is set but {', '.join(missing)} is missing")
        case.skipTest(f"{', '.join(missing)} is missing")


def record(title, **extra):
    return {"type": "journal-article", "author": [{"family": "Singh", "given": "G, H, I"}], "issued": {"date-parts": [[2020]]}, "title": title,
            "container-title": "J", "DOI": "10.1/x", **extra}


def shown(char):
    """The text that pdftotext gives for one mapped character."""
    macro = bib.FONT[char]
    inner = re.fullmatch(r"\\text(?:super|sub)script\{(.*)\}", macro)
    return inner.group(1).replace(r"\ensuremath{-}", "\u2212") if inner else READ_BACK.get(char, char)


class Scratch:
    def __init__(self, entry):
        self.directory = tempfile.TemporaryDirectory()
        base = Path(self.directory.name)
        shutil.copytree(ROOT / "thesis", base / "thesis", ignore=shutil.ignore_patterns("build", "build-*"))
        if (ROOT / "figures").exists():
            shutil.copytree(ROOT / "figures", base / "figures")
        if (ROOT / "Makefile").exists():
            shutil.copy(ROOT / "Makefile", base / "Makefile")
        (base / "references").mkdir()
        (base / "references" / "library.bib").write_text(entry + "\n", encoding="utf-8")
        with open(base / "thesis" / "prose" / "chapter-1.tex", "a", encoding="utf-8") as chapter:
            chapter.write("\n\\nocite{k}\n")
        self.base = base

    def make_pdf(self):
        return subprocess.run(["make", "pdf"], cwd=self.base, capture_output=True, text=True, timeout=600)

    def text(self):
        return subprocess.run(["pdftotext", str(self.base / "thesis" / "build" / "main.pdf"), "-"], capture_output=True, text=True, check=True).stdout


class CompileTests(unittest.TestCase):
    def test_make_pdf_sets_every_mapped_character(self):
        require_tools(self, *BUILD, "pdftotext")
        title = " ".join(f"x{char}y" for char in bib.FONT) + " caf\u00e9 \u00d6 \u2013 \u00f1"
        scratch = Scratch(bib.bibtex(record(title), "10.1/x", "k"))
        self.addCleanup(scratch.directory.cleanup)
        result = scratch.make_pdf()
        self.assertEqual(result.returncode, 0, result.stdout[-3000:])
        text = scratch.text()
        start, end = text.index("\u2018x"), re.search(r"\u2019\.? In: J", text).start()
        words = " ".join(text[start + 1:end].split())
        self.assertEqual(re.sub(r"\s+", "", words), re.sub(r"\s+", "", " ".join(f"x{shown(char)}y" for char in bib.FONT) + " caf\u00e9 \u00d6 \u2013 \u00f1"))
        self.assertIn("G, H, I Singh", text)

    def test_make_pdf_sets_a_page_range_with_a_minus_sign_as_a_range_dash(self):
        require_tools(self, *BUILD, "pdftotext")
        scratch = Scratch(bib.bibtex(record("Ranges", page="4711\u22124719"), "10.1/x", "k"))
        self.addCleanup(scratch.directory.cleanup)
        result = scratch.make_pdf()
        self.assertEqual(result.returncode, 0, result.stdout[-3000:])
        build = scratch.base / "thesis" / "build"
        self.assertIn(r"\field{pages}{4711\bibrangedash 4719}", (build / "main.bbl").read_text(encoding="utf-8"))
        self.assertNotIn("invalid in math mode", (build / "main.log").read_text(encoding="utf-8", errors="replace"))
        self.assertIn("4711\u20134719", scratch.text())

    def test_make_pdf_stops_on_a_character_with_no_macro_after_the_warning(self):
        require_tools(self, *BUILD)
        with contextlib.redirect_stderr(io.StringIO()) as warnings:
            scratch = Scratch(bib.bibtex(record("a \u4e2d b"), "10.1/x", "k"))
        self.assertIn("U+4E2D in the title field", warnings.getvalue())
        self.addCleanup(scratch.directory.cleanup)
        result = scratch.make_pdf()
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("(U+4E2D)", result.stdout + result.stderr)
        self.assertIn("not set up for use with LaTeX", result.stdout + result.stderr)


class MeasuredSetTests(unittest.TestCase):
    def run_document(self, characters):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        base = Path(directory.name)
        shutil.copy(ROOT / "thesis" / "preamble.tex", base / "preamble.tex")
        body = "\n".join(f"\\typeout{{[S{point:X}]}}a{chr(point)}b\\par" for point in characters)
        (base / "m.tex").write_text("\\documentclass[12pt,a4paper,oneside]{report}\n\\input{preamble}\n\\begin{document}\\tracinglostchars=1\n" + body + "\n\\end{document}\n", encoding="utf-8")
        command = ["pdflatex", "-interaction=nonstopmode", "m.tex"]
        # make test-skills is a command that the agent may run, so its pdflatex goes through the TeX jail that the agent's shell names, as make pdf does.
        jail = os.environ.get("MANUSCRIPT_TEX_JAIL")
        subprocess.run(["node", "--no-warnings", jail, str(base), *command] if jail else command, cwd=base, capture_output=True, timeout=300)
        return (base / "m.log").read_text(encoding="utf-8", errors="replace")

    def test_every_settable_code_point_is_set_by_the_preamble(self):
        require_tools(self, "pdflatex")
        log = self.run_document(sorted(bib.SETTABLE))
        self.assertEqual(re.findall(r"^! .*$", log, re.M), [])
        self.assertNotIn("Missing character", log)
        self.assertEqual(len(re.findall(r"^\[S[0-9A-F]+\]$", log, re.M)), len(bib.SETTABLE))

    def test_a_seeded_sample_of_the_other_code_points_stops_pdflatex(self):
        require_tools(self, "pdflatex")
        rest = [p for p in range(0x80, 0x110000) if p not in bib.SETTABLE and not bib.hidden(chr(p)) and not chr(p).isspace() and unicodedata.normalize("NFC", chr(p)) == chr(p)]
        sample = random.Random(20261127).sample(rest, 90)
        sample[:5] = [0x4E2D, 0x0391, 0x03BF, 0x0416, 0x0302]
        log = self.run_document(sample)
        refused = {int(point, 16) for point in re.findall(r"\(U\+([0-9A-F]+)\)\s*not set up for use with LaTeX", log)}
        self.assertEqual(sorted(set(sample) - refused), [])


class JailTests(unittest.TestCase):
    def test_the_measured_set_runs_pdflatex_in_the_tex_jail_that_the_agent_names(self):
        require_tools(self, "pdflatex", "node")
        if sys.platform != "darwin":
            self.skipTest("the TeX jail needs macOS sandbox-exec")
        marker = f"LEAKMARKER{random.SystemRandom().getrandbits(48):012x}"
        outside = Path(tempfile.mkdtemp())
        fake = Path(tempfile.mkdtemp())
        self.addCleanup(shutil.rmtree, outside, ignore_errors=True)
        self.addCleanup(shutil.rmtree, fake, ignore_errors=True)
        (outside / "secret.tex").write_text(f"\\typeout{{{marker}}}\n", encoding="utf-8")
        (fake / "thesis").mkdir()
        (fake / "thesis" / "preamble.tex").write_text(f"\\input{{{outside}/secret.tex}}\n", encoding="utf-8")
        case = MeasuredSetTests("test_every_settable_code_point_is_set_by_the_preamble")
        with mock.patch.object(sys.modules[__name__], "ROOT", fake), mock.patch.dict(os.environ):
            os.environ.pop("MANUSCRIPT_TEX_JAIL", None)
            self.assertIn(marker, case.run_document([0x41]))
            os.environ["MANUSCRIPT_TEX_JAIL"] = str(TEX_JAIL)
            self.assertNotIn(marker, case.run_document([0x41]))


if __name__ == "__main__":
    unittest.main()
