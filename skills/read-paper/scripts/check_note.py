# /// script
# requires-python = ">=3.10"
# ///
"""Check a paper note against the template and against every figure the extractor found.

Usage: check_note.py notes/papers/KEY.md .cache/read-paper/KEY/figures.json

Exit 0 when the note is complete. Exit 1 and list each gap otherwise.
"""

import json
import re
import sys
from pathlib import Path

FIELDS = ["Key:", "DOI:", "PDF:", "Read:", "Serves:"]
SECTIONS = [
    "Claim", "What they did", "Results", "Limits", "Figures and tables",
    "Figure design lessons", "Relevance to the thesis", "Quotes", "Follow-up",
]
FIGURE_LABELS = ["Shows:", "Design:", "Takeaway:", "Read from the figure:", "Only in the figure:", "For the thesis:"]
PAGE = re.compile(r"\bpp?\. ?\d+")
PLACEHOLDER = re.compile(r"\bp\. N\b|surname2024word|YYYY-MM-DD|10\.xxxx")


def sections(lines):
    found, current = {}, None
    for line in lines:
        if line.startswith("## "):
            current = line[3:].strip()
            found[current] = []
        elif current:
            found[current].append(line)
    return found


def figure_blocks(lines):
    blocks, current = {}, None
    for line in lines:
        if line.startswith("### "):
            current = line[4:].strip()
            blocks[current] = []
        elif line.startswith("## "):
            current = None
        elif current:
            blocks[current].append(line)
    return blocks


def block_for(label, blocks):
    for heading, body in blocks.items():
        if heading == label or (heading.startswith(label) and not heading[len(label)].isalnum()):
            return body
    return None


def check(note_path, figures_path):
    problems = []
    text = note_path.read_text()
    lines = text.splitlines()
    key = note_path.stem
    if not lines or not lines[0].startswith("# "):
        problems.append("first line must be '# <paper title>'")
    head = "\n".join(lines[:12])
    for field in FIELDS:
        if f"- {field}" not in head:
            problems.append(f"missing '- {field}' line under the title")
    if f"`{key}`" not in head:
        problems.append(f"the Key line must name `{key}`, the file name")
    found = sections(lines)
    for name in SECTIONS:
        body = [x for x in found.get(name, []) if x.strip() and not x.startswith("### ")]
        if name not in found:
            problems.append(f"missing section '## {name}'")
        elif name != "Figures and tables" and not body:
            problems.append(f"section '## {name}' is empty")
    for line in found.get("Results", []):
        if line.startswith("- ") and not PAGE.search(line):
            problems.append(f"result without a page cite: {line[:70]}")
    blocks = figure_blocks(lines)
    items = [(i["id"], f"the item on page {i['page']}") for i in json.loads(figures_path.read_text())]
    meta_path = figures_path.with_name("meta.json")
    if meta_path.exists():
        items += [(label, "a number missing from figures.json; find it in the page renders") for label in json.loads(meta_path.read_text()).get("missing_numbers", [])]
    for label, where in items:
        block = block_for(label, blocks)
        if block is None:
            problems.append(f"no '### {label}' section for {where}")
            continue
        for field in FIGURE_LABELS:
            hit = [x for x in block if x.startswith(f"- {field}")]
            if not hit or not hit[0][len(field) + 2:].strip():
                problems.append(f"{label}: missing or empty '- {field}'")
    if PLACEHOLDER.search(text):
        problems.append("template placeholders are still in the note")
    return problems


def main():
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    problems = check(Path(sys.argv[1]), Path(sys.argv[2]))
    if problems:
        print("\n".join(problems))
        sys.exit(1)
    print("note complete")


if __name__ == "__main__":
    main()
