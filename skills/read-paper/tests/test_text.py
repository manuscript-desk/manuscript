# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Check that text.py flags active content and attached files however a PDF stores them, and keeps its exit codes and limits.

Usage, from the repo root: uv run .agents/skills/read-paper/tests/test_text.py
"""

import json
import re
import resource
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import pymupdf

APP_ROOT = Path(__file__).resolve().parents[3]
TEXT = Path(__file__).resolve().parents[1] / "scripts" / "text.py"
TITLE = "Global burden of photonic\nCharles R Newton"


def document():
    doc = pymupdf.open()
    page = doc.new_page()
    page.insert_text((72, 72), TITLE, fontsize=14)
    page.insert_text((72, 200), "\n".join(f"Line {i} of the body text." for i in range(40)), fontsize=8)
    return doc


def open_action(source):
    def make(doc):
        action = doc.get_new_xref()
        doc.update_object(action, source)
        doc.xref_set_key(doc.pdf_catalog(), "OpenAction", f"{action} 0 R")
        return doc
    return make


javascript = open_action("<</S/JavaScript/JS(app.alert(1))>>")


def rich_media(doc):
    annot = doc.get_new_xref()
    doc.update_object(annot, "<</Type/Annot/Subtype/RichMedia/Rect[72 300 200 320]>>")
    doc.xref_set_key(doc[0].xref, "Annots", f"[{annot} 0 R]")
    return doc


def xfa(doc):
    form = doc.get_new_xref()
    doc.update_object(form, "<</Fields[]/XFA(<xdp:xdp/>)>>")
    doc.xref_set_key(doc.pdf_catalog(), "AcroForm", f"{form} 0 R")
    return doc


def launch(doc):
    doc[0].insert_link({"kind": pymupdf.LINK_LAUNCH, "from": pymupdf.Rect(72, 300, 200, 320), "file": "run.command"})
    return doc


def embedded(doc):
    doc.embfile_add("notes.txt", b"attached")
    return doc


def attachment(doc):
    doc[0].add_file_annot(pymupdf.Point(500, 50), b"echo attached\n", "run.sh")
    return doc


def external_attachment(doc):
    annot = doc.get_new_xref()
    doc.update_object(annot, "<</Type/Annot/Subtype/FileAttachment/Rect[500 50 520 70]/FS(run.sh)>>")
    doc.xref_set_key(doc[0].xref, "Annots", f"[{annot} 0 R]")
    return doc


def packed(change):
    return lambda: change(document()).tobytes(use_objstms=1, deflate=True)


RAW_NAMES = re.compile(rb"/(?:JavaScript|Launch|SubmitForm|ImportData|GoToR|GoToE|RichMedia|XFA|EmbeddedFiles?|FileAttachment)\b")
# Each case: name, PDF bytes, activeContent, embeddedFile, and whether the raw bytes must hide the name.
CASES = [
    ("a plain PDF", lambda: document().tobytes(), False, False, False),
    ("JavaScript in a compressed object stream", packed(javascript), True, False, True),
    ("a hex-escaped JavaScript name", lambda: javascript(document()).tobytes().replace(b"/JavaScript", b"/J#61vaScript"), True, False, True),
    ("a Launch link annotation in an object stream", packed(launch), True, False, True),
    ("a SubmitForm open action", packed(open_action("<</S/SubmitForm/F(https://example.org/submit)>>")), True, False, True),
    ("an ImportData open action", packed(open_action("<</S/ImportData/F(data.fdf)>>")), True, False, True),
    ("a GoToR open action", packed(open_action("<</S/GoToR/F(other.pdf)/D[0/Fit]>>")), True, False, True),
    ("a GoToE open action", packed(open_action("<</S/GoToE/T<</R/C/N(attached.pdf)>>/D[0/Fit]>>")), True, False, True),
    ("a RichMedia annotation", packed(rich_media), True, False, True),
    ("an XFA form", packed(xfa), True, False, True),
    # A URI action only opens a web page, as any link does, and nearly every paper has one, so it stays unflagged on purpose.
    ("a URI open action", packed(open_action("<</S/URI/URI(https://example.org/paper)>>")), False, False, False),
    ("an embedded file in the names tree", packed(embedded), False, True, False),
    ("a file-attachment annotation", packed(attachment), False, True, True),
    ("a file-attachment annotation that names an outside file", packed(external_attachment), False, True, True),
    ("the pdfTeX fixture with a compressed JavaScript catalog", lambda: (APP_ROOT / "src/lib/research/fixtures/right-js.pdf").read_bytes(), True, False, True),
    ("a plain pdfTeX fixture paper", lambda: (APP_ROOT / "src/lib/research/fixtures/header-paged.pdf").read_bytes(), False, False, False),
]
# The jail's CPU-time and file-size limits, so the bomb runs under the limits it meets in the app.
JAIL_CPU_SECONDS = 20
JAIL_OUTPUT_BYTES = 2 * 1024 * 1024


def bomb(megabytes):
    doc = document()
    xref = doc[0].get_contents()[0]
    doc.update_stream(xref, doc.xref_stream(xref) + b" " * (megabytes << 20))
    return doc.tobytes(use_objstms=1, deflate=True)


def run(pdf, out, limit=None, cpu=None):
    def preexec():
        if limit is not None:
            resource.setrlimit(resource.RLIMIT_FSIZE, (limit, limit))
        if cpu is not None:
            resource.setrlimit(resource.RLIMIT_CPU, (cpu, cpu))
    return subprocess.run([sys.executable, "-I", str(TEXT), str(pdf), str(out)], capture_output=True, preexec_fn=preexec, check=False, timeout=60)


def main():
    failures = []
    with tempfile.TemporaryDirectory() as tmp:
        folder = Path(tmp)
        for name, make, active, attached, hidden in CASES:
            pdf = folder / "case.pdf"
            data = make()
            pdf.write_bytes(data)
            if hidden and RAW_NAMES.search(data):
                failures.append(f"{name}: the raw bytes show the active-content name, so the case proves nothing")
            result = run(pdf, folder)
            if result.returncode != 0:
                failures.append(f"{name}: exit {result.returncode}")
                continue
            output = json.loads((folder / "text.json").read_text())
            if output["activeContent"] is not active:
                failures.append(f"{name}: activeContent is {output['activeContent']}, expected {active}")
            if output["embeddedFile"] is not attached:
                failures.append(f"{name}: embeddedFile is {output['embeddedFile']}, expected {attached}")
            if set(output) != {"pages", "activeContent", "embeddedFile"} or len(output["pages"]) > 2:
                failures.append(f"{name}: unexpected output keys {sorted(output)}")
            (folder / "text.json").unlink()
        encrypted = folder / "encrypted.pdf"
        encrypted.write_bytes(document().tobytes(encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw="user", owner_pw="owner"))
        result = run(encrypted, folder)
        if result.returncode != 3 or (folder / "text.json").exists():
            failures.append(f"an encrypted PDF: exit {result.returncode}, expected 3 and no output")
        plain = folder / "plain.pdf"
        plain.write_bytes(document().tobytes())
        result = run(plain, folder, limit=64)
        if result.returncode != 4:
            failures.append(f"output past the file-size limit: exit {result.returncode}, expected 4")
        inflating = folder / "bomb.pdf"
        inflating.write_bytes(bomb(128))
        start = time.monotonic()
        result = run(inflating, folder, limit=JAIL_OUTPUT_BYTES, cpu=JAIL_CPU_SECONDS)
        seconds = time.monotonic() - start
        output = folder / "text.json"
        if inflating.stat().st_size > 1024 * 1024 or result.returncode != 0 or seconds > 30 or output.stat().st_size > JAIL_OUTPUT_BYTES:
            failures.append(f"a 128 MiB decompression bomb: exit {result.returncode} after {seconds:.1f} s, expected exit 0 within the jail's limits")
    if failures:
        sys.exit("\n".join(failures))
    print(f"text.py: {len(CASES)} active-content and attached-file cases, encrypted exit 3, oversized output exit 4 and a 128 MiB bomb in {seconds:.1f} s pass")


if __name__ == "__main__":
    main()
