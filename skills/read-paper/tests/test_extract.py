# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Check extract.py against a synthetic PDF with a vector figure and a table.

Usage, from the app root: uv run skills/read-paper/tests/test_extract.py
"""

import json
import subprocess
import sys
import tempfile
from pathlib import Path

import fitz

EXTRACT = Path(__file__).resolve().parents[1] / "scripts" / "extract.py"


def build_synthetic_paper(target: Path) -> None:
    doc = fitz.open()
    page = doc.new_page(width=595, height=842)
    page.insert_text((72, 72), "Perovskite Stability Study", fontsize=14)
    # Vector graphic for Figure 1.
    shape = page.new_shape()
    shape.draw_rect(fitz.Rect(72, 110, 420, 260))
    shape.draw_line(fitz.Point(90, 240), fitz.Point(390, 140))
    shape.finish(color=(0.1, 0.2, 0.6), width=1.5)
    shape.commit()
    page.insert_text((72, 280), "Figure 1: Efficiency retention under damp-heat ageing across three compositions.", fontsize=10)

    # Table 1 on page 2.
    page2 = doc.new_page(width=595, height=842)
    page2.insert_text((72, 90), "Table 1: Summary of T80 lifetimes and initial efficiency by passivation layer.", fontsize=10)
    grid = page2.new_shape()
    for y in (110, 135, 160, 185):
        grid.draw_line(fitz.Point(72, y), fitz.Point(440, y))
    for x in (72, 210, 325, 440):
        grid.draw_line(fitz.Point(x, 110), fitz.Point(x, 185))
    grid.finish(color=(0, 0, 0), width=0.8)
    grid.commit()
    page2.insert_text((80, 128), "Layer", fontsize=9)
    page2.insert_text((220, 128), "PCE (%)", fontsize=9)
    page2.insert_text((335, 128), "T80 (h)", fontsize=9)
    page2.insert_text((80, 153), "Control", fontsize=9)
    page2.insert_text((220, 153), "19.8", fontsize=9)
    page2.insert_text((335, 153), "410", fontsize=9)
    page2.insert_text((80, 178), "Halide-passivated", fontsize=9)
    page2.insert_text((220, 178), "22.1", fontsize=9)
    page2.insert_text((335, 178), "860", fontsize=9)
    doc.save(target)
    doc.close()


def main() -> None:
    with tempfile.TemporaryDirectory() as tmp:
        pdf = Path(tmp) / "synthetic-paper.pdf"
        out = Path(tmp) / "out"
        build_synthetic_paper(pdf)
        subprocess.run([sys.executable, str(EXTRACT), str(pdf), str(out)], check=True, capture_output=True)
        items = json.loads((out / "figures.json").read_text())
        missing_files = [i["id"] for i in items if i["file"] and not (out / i["file"]).is_file()]
        found = {i["id"]: i for i in items}
        failures = []
        for label, expected_page in [("Figure 1", 1), ("Table 1", 2)]:
            item = found.get(label)
            if item is None:
                failures.append(f"{label} not found (extracted: {sorted(found)})")
            elif item["page"] != expected_page:
                failures.append(f"{label} on page {item['page']}, expected {expected_page}")
        failures += [f"{label} has no crop file" for label in missing_files]
        if failures:
            sys.exit("\n".join(failures))
        print(f"synthetic-paper.pdf: 2 expected, {len(items)} extracted")


if __name__ == "__main__":
    main()
