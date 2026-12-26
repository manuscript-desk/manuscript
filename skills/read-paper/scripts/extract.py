# /// script
# requires-python = ">=3.10"
# dependencies = ["pymupdf>=1.24"]
# ///
"""Split a paper PDF into page text, page renders and one crop per figure or table.

Usage: extract.py PAPER.pdf OUT_DIR

OUT_DIR gets text.md, meta.json, figures.json, figures/*.png and pages/*.png.
Every run rebuilds OUT_DIR from the PDF, so a rerun gives the same result.
"""

import hashlib
import json
import re
import shutil
import sys
from collections import Counter
from pathlib import Path

import pymupdf as fitz

CAPTION = re.compile(
    r"^\s*(?P<kind>Supplementary\s+Figure|Supplementary\s+Table|Extended\s+Data\s+Fig(?:ure)?\.?|Figure|Fig\.?|FIGURE|FIG\.?|Table|TABLE)"
    r"\s*(?P<num>[A-Z]?\d+[A-Za-z]?|[IVXLC]+)(?=[\s.:|—–-]|$)"
)
DOI = re.compile(r"\b10\.\d{4,9}/[^\s\"<>,;]+[^\s\"<>,;.)\]]")
ROMAN = {"I": 1, "V": 5, "X": 10, "L": 50, "C": 100}
CROP_DPI = 200
PAGE_DPI = 100
MAX_CROP_PX = 2400
MIN_GRAPHIC_AREA = 1500
MERGE_GAP = 25
CAPTION_OVERLAP = 40
OPPOSITE_MAX_GAP = 30
UNLABELLED_MIN_FRACTION = 0.03
SIDE_PENALTY = 60
OPPOSITE_PENALTY = 80
MAX_PATH = 200
HEADER, FOOTER = 0.085, 0.93


def line_text(line):
    return " ".join(span["text"] for span in line["spans"]).strip()


def caption_of(text):
    m = CAPTION.match(text)
    if not m:
        return None
    after = text[m.end("num"):].lstrip()
    if after[:1] and after[0].islower():
        return None
    word = m.group("kind").lower()
    kind = "table" if word.endswith("table") else "figure"
    prefix = "Supplementary " if word.startswith("supplementary") else "Extended Data " if word.startswith("extended") else ""
    return kind, f"{prefix}{'Table' if kind == 'table' else 'Figure'} {m.group('num')}"


def h_overlap(a, b):
    return max(0.0, min(a.x1, b.x1) - max(a.x0, b.x0))


def v_overlap(a, b):
    return max(0.0, min(a.y1, b.y1) - max(a.y0, b.y0))


def rect_of(lines):
    r = fitz.Rect(lines[0]["bbox"])
    for line in lines[1:]:
        r |= fitz.Rect(line["bbox"])
    return r


def size_of(lines):
    sizes = Counter()
    for line in lines:
        for span in line["spans"]:
            sizes[round(span["size"], 1)] += len(span["text"].strip())
    return sizes.most_common(1)[0][0] if sizes else 0


def text_pieces(page):
    """Return (captions, pieces). A caption may start below short panel labels in the same block."""
    caps, pieces = [], []
    for block in page.get_text("dict")["blocks"]:
        if block["type"] != 0:
            continue
        lines = [ln for ln in block["lines"] if line_text(ln)]
        start = None
        for i, line in enumerate(lines):
            if caption_of(line_text(line)) and all(len(line_text(x).split()) <= 4 for x in lines[:i]):
                start = i
                break
        body = lines if start is None else lines[:start]
        if body:
            pieces.append({"rect": rect_of(body), "text": " ".join(line_text(x) for x in body), "size": size_of(body)})
        if start is not None:
            text = " ".join(line_text(x) for x in lines[start:])
            kind, label = caption_of(text)
            caps.append({"kind": kind, "label": label, "rect": rect_of(lines[start:]), "text": re.sub(r"\s+", " ", text)})
    return caps, pieces


def drawings(page):
    big, small = [], []
    for block in page.get_text("dict")["blocks"]:
        if block["type"] == 1:
            r = fitz.Rect(block["bbox"]) & page.rect
            (big if r.width * r.height >= MIN_GRAPHIC_AREA else small).append(r)
    for r in page.cluster_drawings():
        r = r & page.rect
        if r.width < 0.5 and r.height < 0.5:
            continue
        if r.width * r.height >= MIN_GRAPHIC_AREA and r.width > 3 and r.height > 3 and r.width < page.rect.width * 0.98:
            big.append(r)
        elif r.width < page.rect.width * 0.98:
            small.append(r)
    return merge(big, lambda a, b: a.intersects(b)), small


def rules(page):
    found = []
    for drawing in page.get_drawings():
        for item in drawing["items"]:
            if item[0] == "l":
                a, b = item[1], item[2]
                if abs(a.y - b.y) < 1 and abs(a.x - b.x) > 40:
                    found.append(fitz.Rect(min(a.x, b.x), a.y - 0.5, max(a.x, b.x), a.y + 0.5))
            elif item[0] == "re":
                r = fitz.Rect(item[1])
                if r.height <= 3 and r.width > 40:
                    found.append(r)
    return found


def rule_region(cap, lines, caps):
    r = cap["rect"]
    lines = [x for x in lines if h_overlap(x, r) > 0.3 * min(x.width, r.width)]
    for direction in (1, -1) if cap["kind"] == "table" else (-1, 1):
        side = sorted((x for x in lines if (x.y0 >= r.y1 - 2 if direction == 1 else x.y1 <= r.y0 + 2)), key=lambda x: direction * x.y0)
        chain, edge = [], r.y1 if direction == 1 else r.y0
        for x in side:
            gap = (x.y0 - edge) if direction == 1 else (edge - x.y1)
            if gap > (60 if not chain else 220):
                break
            if any(o is not cap and h_overlap(o["rect"], r) > 0 and min(edge, x.y0) < o["rect"].y0 < max(edge, x.y1) for o in caps):
                break
            chain.append(x)
            edge = x.y1 if direction == 1 else x.y0
        if len(chain) >= 2:
            region = fitz.Rect(r)
            for x in chain:
                region |= x
            if direction == 1:
                region.y0 = r.y1 + 1
            else:
                region.y1 = r.y0 - 1
            return region + (-4, 0, 4, 3)
    return None


def close(a, b):
    stacked = h_overlap(a, b) > 0 and (max(a.y0, b.y0) - min(a.y1, b.y1)) < MERGE_GAP
    side_by_side = v_overlap(a, b) > 0 and (max(a.x0, b.x0) - min(a.x1, b.x1)) < MERGE_GAP
    return stacked or side_by_side or a.intersects(b)


def merge(rects, joinable):
    rects = [fitz.Rect(r) for r in rects]
    changed = True
    while changed:
        changed = False
        for i in range(len(rects)):
            for j in range(i + 1, len(rects)):
                if joinable(rects[i], rects[j]):
                    rects[i] = rects[i] | rects[j]
                    del rects[j]
                    changed = True
                    break
            if changed:
                break
    return rects


def caption_between(a, b, caps, skip=None):
    lo, hi = min(a.y1, b.y1), max(a.y0, b.y0)
    return any(
        c is not skip and h_overlap(c["rect"], a) > 0 and h_overlap(c["rect"], b) > 0 and lo < c["rect"].y0 < hi
        for c in caps
    )


def caption_cost(region, cap, caps):
    r = cap["rect"]
    if h_overlap(region, r) >= 0.3 * min(region.width, r.width):
        below = r.y0 - region.y1
        above = region.y0 - r.y1
        expected, opposite = (below, above) if cap["kind"] == "figure" else (above, below)
        if caption_between(region, r, caps, skip=cap):
            return None
        if expected >= -CAPTION_OVERLAP:
            return max(expected, 0)
        if -CAPTION_OVERLAP <= opposite <= OPPOSITE_MAX_GAP:
            return max(opposite, 0) + OPPOSITE_PENALTY
        return None
    if v_overlap(region, r) > 0.3 * r.height:
        gap = max(r.x0 - region.x1, region.x0 - r.x1)
        if -CAPTION_OVERLAP <= gap < 3 * MERGE_GAP:
            return max(gap, 0) + SIDE_PENALTY
    return None


def neighbour_cost(a, b, caps):
    if caption_between(a, b, caps):
        return None
    if h_overlap(a, b) > 0:
        gap = max(a.y0, b.y0) - min(a.y1, b.y1)
        return max(gap, 0) if gap < MERGE_GAP else None
    if v_overlap(a, b) > 0:
        gap = max(a.x0, b.x0) - min(a.x1, b.x1)
        return max(gap, 0) + SIDE_PENALTY if gap < MERGE_GAP else None
    return None


def assign(regions, caps):
    best = []
    for region in regions:
        options = [(cost, k) for k, cap in enumerate(caps) if (cost := caption_cost(region, cap, caps)) is not None]
        best.append(min(options) if options else (float("inf"), None))
    edges = {
        (i, j): cost
        for i in range(len(regions)) for j in range(len(regions))
        if i != j and (cost := neighbour_cost(regions[i], regions[j], caps)) is not None
    }
    changed = True
    while changed:
        changed = False
        for (i, j), cost in edges.items():
            if best[j][1] is not None and best[j][0] + cost < best[i][0]:
                best[i] = (best[j][0] + cost, best[j][1])
                changed = True
    owned = {id(c): [] for c in caps}
    spare = []
    for region, (cost, k) in zip(regions, best):
        if k is None or cost > MAX_PATH:
            spare.append(region)
        else:
            owned[id(caps[k])].append(region)
    return owned, merge(spare, close)


def clip_caption(rect, cap):
    if h_overlap(rect, cap) < 0.3 * min(rect.width, cap.width):
        return rect
    if (cap.y0 + cap.y1) / 2 > (rect.y0 + rect.y1) / 2:
        rect.y1 = min(rect.y1, cap.y0 - 1)
    else:
        rect.y0 = max(rect.y0, cap.y1 + 1)
    return rect


def grow(rect, page, kind, pieces, small, caps, body_size):
    """Add axis labels, legends and small marks next to the graphic, but not body text, headers or captions."""
    top, bottom = page.rect.height * HEADER, page.rect.height * FOOTER
    gap = 8 if kind == "table" else 12
    cap_zone = [c["rect"] + (-2, -4, 2, 4) for c in caps]
    grown = fitz.Rect(rect)
    for _ in range(6):
        before = fitz.Rect(grown)
        near = grown + (-18, -gap, 18, gap)
        for p in pieces:
            r = p["rect"]
            if not r.intersects(near) or r.y1 < top or r.y0 > bottom or any(r.intersects(z) for z in cap_zone):
                continue
            inside = (r & grown).get_area() > 0.5 * r.get_area()
            label = p["size"] < body_size - 0.4 and len(p["text"].split()) <= 15
            table_cell = kind == "table" and h_overlap(r, grown) > 0.9 * r.width
            if inside or label or table_cell:
                grown |= r
        for r in small:
            if r.intersects(near) and top < r.y0 and r.y1 < bottom and not any(r.intersects(z) for z in cap_zone) and h_overlap(r, grown) > 0.5 * r.width:
                grown |= r
        if grown == before:
            break
    return (grown + (-4, -4, 4, 4)) & page.rect


def fallback_region(cap, page, pieces, caps, body_size):
    r = cap["rect"]
    stops = [p["rect"] for p in pieces if p["size"] >= body_size - 0.4 and len(p["text"].split()) > 25] + [c["rect"] for c in caps if c is not cap]
    if cap["kind"] == "figure":
        top = page.rect.height * HEADER
        for b in stops:
            if b.y1 <= r.y0 - 4 and h_overlap(b, r) > 0:
                top = max(top, b.y1)
        return fitz.Rect(r.x0, top, r.x1, r.y0 - 1)
    bottom = page.rect.height * FOOTER
    for b in stops:
        if b.y0 >= r.y1 + 4 and h_overlap(b, r) > 0:
            bottom = min(bottom, b.y0)
    return fitz.Rect(r.x0, r.y1 + 1, r.x1, bottom)


def save_crop(page, rect, path):
    longest = max(rect.width, rect.height) / 72
    dpi = min(CROP_DPI, int(MAX_CROP_PX / longest)) if longest else CROP_DPI
    page.get_pixmap(clip=rect, dpi=max(dpi, 72)).save(path)


def slug(label):
    return re.sub(r"[^a-z0-9]+", "-", label.lower()).strip("-")


def number(label):
    tail = label.rsplit(" ", 1)[-1]
    if tail.isdigit():
        return int(tail)
    if tail and set(tail) <= set(ROMAN):
        total = 0
        for a, b in zip(tail, tail[1:] + " "):
            total += -ROMAN[a] if b != " " and ROMAN[b] > ROMAN[a] else ROMAN[a]
        return total
    return None


def numbering_gaps(items):
    gaps = []
    for kind, word in (("figure", "Figure"), ("table", "Table")):
        labels = [i["id"] for i in items if i["kind"] == kind and i["id"].startswith(word)]
        nums = {number(x) for x in labels} - {None}
        roman = any(not x.rsplit(" ", 1)[-1].isdigit() for x in labels)
        for n in range(1, max(nums, default=0)):
            if n not in nums:
                gaps.append(f"{word} {to_roman(n) if roman else n}")
    return gaps


def to_roman(n):
    out = ""
    for value, digits in ((100, "C"), (90, "XC"), (50, "L"), (40, "XL"), (10, "X"), (9, "IX"), (5, "V"), (4, "IV"), (1, "I")):
        while n >= value:
            out, n = out + digits, n - value
    return out


def body_font_size(doc):
    sizes = Counter()
    for page in doc:
        for block in page.get_text("dict")["blocks"]:
            for line in block.get("lines", []):
                for span in line["spans"]:
                    sizes[round(span["size"], 1)] += len(span["text"].strip())
    return sizes.most_common(1)[0][0] if sizes else 10.0


def title_guess(doc):
    meta_title = (doc.metadata or {}).get("title", "").strip()
    if len(meta_title) > 15 and not meta_title.lower().endswith((".doc", ".docx", ".pdf")):
        return meta_title
    spans = [
        (span["size"], block)
        for block in doc[0].get_text("dict")["blocks"] if block["type"] == 0
        for line in block["lines"] if abs(line["dir"][1]) < 0.01
        for span in line["spans"] if len(span["text"].strip()) > 3 and not span["text"].lstrip().lower().startswith("arxiv:")
    ]
    if not spans:
        return ""
    block = max(spans, key=lambda x: x[0])[1]
    return re.sub(r"\s+", " ", " ".join(line_text(x) for x in block["lines"]))


def needs_check(c, chosen, page_area):
    if c["method"] in ("text-bounds", "caption-only") or c["kind"] == "unlabelled":
        return True
    if c["rect"].get_area() > 0.7 * page_area:
        return True
    return any(o is not c and o["page"] == c["page"] and (o["cap_rect"] and c["rect"].intersects(o["cap_rect"])) for o in chosen)


def extract(pdf_path, out_dir):
    doc = fitz.open(pdf_path)
    tmp = out_dir.with_name(out_dir.name + ".partial")
    shutil.rmtree(tmp, ignore_errors=True)
    (tmp / "figures").mkdir(parents=True)
    (tmp / "pages").mkdir()
    body_size = body_font_size(doc)

    text_parts, candidates = [], []
    for page in doc:
        pno = page.number + 1
        text_parts.append(f"## Page {pno}\n\n{page.get_text('text', sort=True).strip()}\n")
        caps, pieces = text_pieces(page)
        big, small = drawings(page)
        owned, spare = assign(big, caps)
        page_rules = rules(page)
        for cap in caps:
            parts = owned[id(cap)]
            ruled = rule_region(cap, page_rules, caps) if cap["kind"] == "table" or not parts else None
            if parts:
                rect = parts[0]
                for part in parts[1:]:
                    rect |= part
                if ruled is not None:
                    rect |= ruled
                method = "graphics"
            elif ruled is not None:
                rect, method = ruled, "rules"
            else:
                rect, method = fallback_region(cap, page, pieces, caps, body_size), "text-bounds"
            if method != "text-bounds":
                rect = clip_caption(grow(rect, page, cap["kind"], pieces, small, caps, body_size), cap["rect"])
            if rect.height < 20 or rect.width < 20:
                method = "caption-only"
            candidates.append({"id": cap["label"], "kind": cap["kind"], "page": pno, "caption": cap["text"], "rect": rect & page.rect, "method": method, "cap_rect": cap["rect"]})
        page_area = page.rect.width * page.rect.height
        big_spare = [r for r in spare if r.width * r.height >= UNLABELLED_MIN_FRACTION * page_area]
        for k, region in enumerate(big_spare):
            rect = grow(region, page, "figure", pieces, small, caps, body_size)
            candidates.append({"id": f"Unlabelled p{pno}-{k + 1}", "kind": "unlabelled", "page": pno, "caption": "", "rect": rect, "method": "graphics", "cap_rect": None})

    rank = {"graphics": 3, "rules": 2, "text-bounds": 1, "caption-only": 0}
    best = {}
    for c in candidates:
        score = (rank[c["method"]], c["rect"].width * c["rect"].height)
        if c["id"] not in best or score > best[c["id"]][0]:
            best[c["id"]] = (score, c)
    chosen = sorted((c for _, c in best.values()), key=lambda c: (c["page"], c["rect"].y0, c["rect"].x0))

    items = []
    for c in chosen:
        name = f"{slug(c['id'])}-p{c['page']}.png" if c["kind"] != "unlabelled" else f"{slug(c['id'])}.png"
        page = doc[c["page"] - 1]
        if c["method"] != "caption-only":
            save_crop(page, c["rect"], tmp / "figures" / name)
        items.append({
            "id": c["id"], "kind": c["kind"], "page": c["page"], "caption": c["caption"],
            "file": f"figures/{name}" if c["method"] != "caption-only" else None,
            "page_render": f"pages/page-{c['page']:03d}.png",
            "bbox": [round(v, 1) for v in c["rect"]], "method": c["method"],
            "check_page": needs_check(c, chosen, page.rect.width * page.rect.height),
        })
    for pno in sorted({i["page"] for i in items}):
        doc[pno - 1].get_pixmap(dpi=PAGE_DPI).save(tmp / "pages" / f"page-{pno:03d}.png")

    first_text = " ".join(doc[i].get_text() for i in range(min(2, len(doc))))
    doi = DOI.search(first_text)
    meta = {
        "pdf": str(pdf_path),
        "sha256": hashlib.sha256(Path(pdf_path).read_bytes()).hexdigest(),
        "pages": len(doc),
        "title_guess": title_guess(doc),
        "doi_in_text": doi.group(0) if doi else None,
        "figures": sum(1 for i in items if i["kind"] == "figure"),
        "tables": sum(1 for i in items if i["kind"] == "table"),
        "unlabelled": sum(1 for i in items if i["kind"] == "unlabelled"),
        "needs_page_check": [i["id"] for i in items if i["check_page"]],
        "missing_numbers": numbering_gaps(items),
    }
    (tmp / "text.md").write_text("\n".join(text_parts))
    (tmp / "figures.json").write_text(json.dumps(items, indent=1))
    (tmp / "meta.json").write_text(json.dumps(meta, indent=1))
    shutil.rmtree(out_dir, ignore_errors=True)
    tmp.rename(out_dir)
    return meta


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    pdf_path, out_dir = Path(sys.argv[1]), Path(sys.argv[2])
    with open(pdf_path, "rb") as f:
        if f.read(5) != b"%PDF-":
            sys.exit(f"{pdf_path} is not a PDF")
    meta = extract(pdf_path, out_dir)
    print(json.dumps(meta, indent=1))


if __name__ == "__main__":
    main()
