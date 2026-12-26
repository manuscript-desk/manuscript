# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Extract page text in the PDF's own reading order, for the Manuscript server's jailed PDF checks.

Usage:
  text.py PAPER.pdf OUT_DIR           write OUT_DIR/text.json with the first two pages and the activeContent and embeddedFile flags, for identity validation
  text.py --pages PAPER.pdf OUT_DIR   write OUT_DIR/text.json with every page and the page count, for quote checks

Both keep the order of the PDF's content stream (PyMuPDF sort=False), which follows the columns of a two-column paper.
Sorting by position (sort=True, as extract.py does for text.md) interleaves the columns.
"""

import errno
import json
import re
import sys
from pathlib import Path

import pymupdf

ENCRYPTED = 3
TOO_LARGE = 4
# MuPDF prints each object with object streams expanded and #xx escapes in names decoded, so a key is found however the file stores it.
# A URI link stays unflagged on purpose: nearly every paper has one, and it only opens a web page, as any link does.
ACTIVE = re.compile(r"/(?:JavaScript|JS|Launch|SubmitForm|ImportData|GoToR|GoToE|RichMedia|XFA)(?![^\s/<>\[\]()%{}])")
# Publishers attach files to ordinary papers, and an attachment runs nothing by itself, so it gets its own quieter flag.
EMBEDDED = re.compile(r"/(?:EmbeddedFiles?|FileAttachment|EF)(?![^\s/<>\[\]()%{}])")


def scan(document):
    found = {"activeContent": False, "embeddedFile": False}
    for xref in range(1, document.xref_length()):
        try:
            source = document.xref_object(xref, compressed=True)
        except Exception:
            continue
        found["activeContent"] = found["activeContent"] or ACTIVE.search(source) is not None
        found["embeddedFile"] = found["embeddedFile"] or EMBEDDED.search(source) is not None
    return found


def main():
    args = sys.argv[1:]
    if args == ["--warm"]:
        print(sys.executable)
        return
    every = args[:1] == ["--pages"]
    if every:
        args = args[1:]
    if len(args) != 2:
        sys.exit("usage: text.py [--pages] PAPER.pdf OUT_DIR")
    with pymupdf.open(args[0]) as document:
        if document.needs_pass:
            sys.exit(ENCRYPTED)
        count = document.page_count if every else min(2, document.page_count)
        pages = [document[index].get_text("text", sort=False) for index in range(count)]
        result = {"pages": pages, "pageCount": document.page_count} if every else {"pages": pages, **scan(document)}
    try:
        (Path(args[1]) / "text.json").write_text(json.dumps(result), encoding="utf-8")
    except OSError as error:
        if error.errno == errno.EFBIG:
            sys.exit(TOO_LARGE)
        raise


if __name__ == "__main__":
    main()
