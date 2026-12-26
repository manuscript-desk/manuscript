# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Render part of a PDF page at high resolution, to read small labels and values.

Usage: zoom.py PAPER.pdf PAGE OUT.png [x0 y0 x1 y1] [--dpi 400]

PAGE counts from 1. The box is in PDF points, as in the bbox field of figures.json.
With no box, the whole page is rendered.
"""

import sys

import pymupdf


def main():
    args = sys.argv[1:]
    dpi = 400
    if "--dpi" in args:
        i = args.index("--dpi")
        dpi = int(args[i + 1])
        del args[i:i + 2]
    if len(args) not in (3, 7):
        sys.exit(__doc__)
    page = pymupdf.open(args[0])[int(args[1]) - 1]
    clip = pymupdf.Rect(*map(float, args[3:7])) & page.rect if len(args) == 7 else page.rect
    page.get_pixmap(clip=clip, dpi=dpi).save(args[2])
    print(f"saved {args[2]}")


if __name__ == "__main__":
    main()
