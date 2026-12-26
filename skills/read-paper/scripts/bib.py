# /// script
# requires-python = ">=3.10"
# ///
"""Make a citation key and a BibTeX entry from a DOI, using the DOI registry's own record.

Usage:
  bib.py key DOI                 print the citation key, change nothing
  bib.py add DOI [--bib PATH]    append the entry to PATH (default references/library.bib; made if absent)
  bib.py key-page URL            print a key from the page's own metadata
  bib.py add-page URL [--bib PATH] append an @online entry from the page's own metadata
  bib.py record DOI|URL          print the registry's record for a DOI, or a page's own metadata, as JSON

"add" changes nothing when PATH already holds the DOI, and prints the key it has.
"""

import datetime
import html
import html.entities
import importlib.util
import json
import re
import sys
import unicodedata
import urllib.parse
from pathlib import Path
from html.parser import HTMLParser

# The Manuscript agent may run skill scripts only when they write inside .cache/, so loading fetch.py must leave no byte-code beside it.
sys.dont_write_bytecode = True

ORDER = ["author", "editor", "title", "journal", "booktitle", "series", "edition", "publisher", "address", "school", "institution",
         "year", "month", "volume", "number", "pages", "doi", "eprinttype", "eprint", "isbn", "issn", "url", "note"]
KINDS = {"article-journal": "article", "journal-article": "article", "article-magazine": "article", "article-newspaper": "article",
         "paper-conference": "inproceedings", "proceedings-article": "inproceedings", "chapter": "incollection", "book-chapter": "incollection",
         "book-section": "incollection", "book-part": "incollection", "reference-entry": "incollection", "book": "book", "monograph": "book",
         "edited-book": "book", "reference-book": "book", "thesis": "phdthesis", "dissertation": "phdthesis", "report": "techreport",
         "proceedings": "proceedings"}
VERBATIM = {"doi", "url", "eprint"}
CSL = "application/vnd.citationstyles.csl+json"
ENTITY = re.compile(r"&(#[0-9]{1,10}|#[xX][0-9a-fA-F]{1,8}|[A-Za-z][A-Za-z0-9]{0,31});")
TAG = re.compile(r"<(?:(/?)([A-Za-z][\w:.-]*)(?:\s(?:[^<>\"']|\"[^\"]*\"|'[^']*')*)?/?|![^<>]*)>")
SKIPPED = {"<!--": "-->", "<![CDATA[": "]]>", "<?": "?>"}
MARKUP = {"i": "textit", "em": "textit", "italic": "textit", "b": "textbf", "strong": "textbf", "bold": "textbf",
          "sub": "textsubscript", "sup": "textsuperscript"}
DEPTH = 32
SPECIALS = {"\\": r"\textbackslash{}", "{": r"\textbraceleft{}", "}": r"\textbraceright{}", "^": r"\textasciicircum{}",
            "~": r"\textasciitilde{}", "$": r"\$", "_": r"\_", "#": r"\#", "%": r"\%", "&": r"\&"}
# Characters that pdflatex with the thesis preamble (T1, lmodern) cannot set but that have a standard macro.
# Math names follow unicode-math-table.tex (TeX Live 2026): U+03B5 is \varepsilon, U+03C6 is \varphi and U+03D5 is \phi.
GREEK = dict(zip("αβγδεζηθικλμνξπρςστυφχψωϑϕϖϱϵΓΔΘΛΞΠΣΥΦΨΩ", (
    "alpha beta gamma delta varepsilon zeta eta theta iota kappa lambda mu nu xi pi rho varsigma sigma tau upsilon varphi chi psi omega "
    "vartheta phi varpi varrho epsilon Gamma Delta Theta Lambda Xi Pi Sigma Upsilon Phi Psi Omega").split()))
MATH = dict(zip("≤≥≠≈≃∼≡≪≫∝∞∂∇∈↔⇒⇔∓⋅∗", (
    "leq geq neq approx simeq sim equiv ll gg propto infty partial nabla in leftrightarrow Rightarrow Leftrightarrow mp cdot ast").split()))
RAISED = dict(zip("⁰⁴⁵⁶⁷⁸⁹⁺⁻⁽⁾ⁿⁱ", "0456789+-()ni"))
LOWERED = dict(zip("₀₁₂₃₄₅₆₇₈₉₊₋₍₎", "0123456789+-()"))
FONT = {**{char: rf"\ensuremath{{\{name}}}" for char, name in {**GREEK, **MATH}.items()},
        "\u2212": r"\ensuremath{-}", "\u2032": r"\ensuremath{\prime}", "\u2033": r"\ensuremath{\prime\prime}", "\u2034": r"\ensuremath{\prime\prime\prime}",
        **{char: r"\textsuperscript{\ensuremath{-}}" if key == "-" else rf"\textsuperscript{{{key}}}" for char, key in RAISED.items()},
        **{char: r"\textsubscript{\ensuremath{-}}" if key == "-" else rf"\textsubscript{{{key}}}" for char, key in LOWERED.items()}}
ESCAPE = {**SPECIALS, **FONT}
# The code points above U+007F that pdflatex sets with thesis/preamble.tex (TeX Live 2026), measured one by one.
# Every other assigned, visible, NFC-stable code point stops it with "not set up for use with LaTeX".
SETTABLE = frozenset(point for start, end in (
    (0xA1, 0xAC), (0xAE, 0x125), (0x128, 0x137), (0x139, 0x13E), (0x141, 0x148), (0x14A, 0x165), (0x168, 0x17E), (0x192, 0x192), (0x1C4, 0x1D4),
    (0x1E2, 0x1E3), (0x1E6, 0x1EB), (0x1F0, 0x1F0), (0x1F4, 0x1F5), (0x218, 0x21B), (0x232, 0x233), (0x237, 0x237), (0x2C6, 0x2C7), (0x2D8, 0x2D9),
    (0x2DB, 0x2DD), (0xE3F, 0xE3F), (0x1E02, 0x1E03), (0x1E0D, 0x1E0D), (0x1E1E, 0x1E21), (0x1E25, 0x1E25), (0x1E30, 0x1E31), (0x1E37, 0x1E37),
    (0x1E43, 0x1E43), (0x1E45, 0x1E45), (0x1E47, 0x1E47), (0x1E5B, 0x1E5B), (0x1E63, 0x1E63), (0x1E6D, 0x1E6D), (0x1E8E, 0x1E91), (0x1E9E, 0x1E9E),
    (0x1EF2, 0x1EF3), (0x2010, 0x2016), (0x2018, 0x201A), (0x201C, 0x201E), (0x2020, 0x2022), (0x2026, 0x2026), (0x2030, 0x2031), (0x2039, 0x203B),
    (0x203D, 0x203D), (0x2044, 0x2044), (0x204E, 0x204E), (0x2052, 0x2052), (0x20A1, 0x20A1), (0x20A4, 0x20A4), (0x20A6, 0x20A6), (0x20A9, 0x20A9),
    (0x20AB, 0x20AC), (0x20B1, 0x20B1), (0x2103, 0x2103), (0x2116, 0x2117), (0x211E, 0x211E), (0x2120, 0x2120), (0x2122, 0x2122), (0x2127, 0x2127),
    (0x212E, 0x212E), (0x2190, 0x2193), (0x2422, 0x2423), (0x25E6, 0x25E6), (0x25EF, 0x25EF), (0x266A, 0x266A), (0x27E8, 0x27E9), (0x3008, 0x3009),
    (0xFB00, 0xFB06),
) for point in range(start, end + 1))
UNSAFE_VERBATIM = re.compile(r"[\s\\{}]")
XDATA = re.compile(r"xdata=", re.I)
# biber splits these fields into items at a top-level "and" in any case, and reads an item that starts with xdata= as a reference too.
# The space before "and" is only looked at, because btparse also splits at the second "and" of "a and and b".
LISTS = {"publisher", "address", "school", "institution"}
LIST_SEPARATOR = r"(?<= )(?i:and) "
# In pages every dash and minus sign, raised or lowered too, becomes --, because biber turns the - of \ensuremath{-} into a range dash in math mode.
RANGE = re.compile(r"\s*[-\u2013\u2014\u2212\u207b\u208b]+\s*")
# A record's first page ends at a dash or minus sign that add writes as -- or keeps as it is, the same set check_source splits an entry's pages at.
PAGE_END = re.compile(r"\s*[-\u2010-\u2015\u2212\u207b\u208b]+\s*")
# Default_Ignorable_Code_Point, copied from https://www.unicode.org/Public/17.0.0/ucd/DerivedCoreProperties.txt (Unicode 17.0.0):
# Python's unicodedata has no such property, and 267 of these code points are letters or marks, not category C.
IGNORABLE = frozenset(point for start, end in (
    (0x00AD, 0x00AD), (0x034F, 0x034F), (0x061C, 0x061C), (0x115F, 0x1160), (0x17B4, 0x17B5), (0x180B, 0x180D), (0x180E, 0x180E),
    (0x180F, 0x180F), (0x200B, 0x200F), (0x202A, 0x202E), (0x2060, 0x2064), (0x2065, 0x2065), (0x2066, 0x206F), (0x3164, 0x3164),
    (0xFE00, 0xFE0F), (0xFEFF, 0xFEFF), (0xFFA0, 0xFFA0), (0xFFF0, 0xFFF8), (0x1BCA0, 0x1BCA3), (0x1D173, 0x1D17A), (0xE0000, 0xE0000),
    (0xE0001, 0xE0001), (0xE0002, 0xE001F), (0xE0020, 0xE007F), (0xE0080, 0xE00FF), (0xE0100, 0xE01EF), (0xE01F0, 0xE0FFF),
) for point in range(start, end + 1))
UNASSIGNED = set()
# biber turns every line break into \n, so only space, tab and \n are white space here; NBSP, U+2003 and U+200B are name characters.
# Inside an entry, a control character, ' or \ is skipped together with the ASCII character after it.
NEWLINE = re.compile(r"\r\n?|[\x0b\x0c\x85\u2028\u2029]")
SKIPPED_CHARACTERS = frozenset("\x00\x01\x02\x03\x04\x05\x06\x07\x08\x0e\x0f\x10\x11\x12\x13\x14\x15\x16\x17\x18\x19\x1a\x1b\x1c\x1d\x1e\x1f'\\\x7f")
GAP = r"(?:[ \t\n]|%[^\n]*(?:\n|\Z)|[\x00-\x08\x0e-\x1f'\\\x7f](?:[\x00-\x7f]|(?![\x00-\x7f])))*"
SPACE = re.compile(GAP)
NAME = re.compile(r"[A-Za-z0-9!$&*+\-./:;<>?@\[\]^_`|~\x80-\U0010ffff]+")
# Each look-ahead makes a token end where the next kind of token begins, so the star has one parse and never backtracks.
OUTSIDE = re.compile(r"(?:[^ \t\n@%][^ \t\n@]*(?![^ \t\n@])|%[^\n]*(?![^\n])|[ \t\n]+(?![ \t\n]))*")
KEY = re.compile(rf"{GAP}({NAME.pattern}){GAP},")
FIELD = re.compile(rf"{GAP}((?![0-9]){NAME.pattern}){GAP}={GAP}")
MONTHS = {month: str(number) for number, month in enumerate(("jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"), 1)}
JOIN = re.compile(rf"{GAP}#{GAP}")
COMMA = re.compile(rf"{GAP},")
CLOSE = re.compile(rf"{GAP}[}})]")
DELIMITER = re.compile(r'[{}"]')
PARENTHESES = re.compile(r"[()]")
BIBTEX_TYPES = {
    "journal-article": ["article"], "article-journal": ["article"], "article-magazine": ["article"], "article-newspaper": ["article"],
    "proceedings-article": ["inproceedings"], "paper-conference": ["inproceedings"],
    "book-chapter": ["inbook", "incollection"], "chapter": ["inbook", "incollection"], "book-section": ["inbook", "incollection"],
    "book-part": ["inbook", "incollection"], "reference-entry": ["inbook", "incollection"],
    "book": ["book"], "monograph": ["book"], "edited-book": ["book", "proceedings"], "reference-book": ["book"], "proceedings": ["proceedings"],
    "report": ["techreport", "report"], "dissertation": ["phdthesis", "mastersthesis", "thesis"], "thesis": ["phdthesis", "mastersthesis", "thesis"],
    "posted-content": ["article", "misc", "unpublished"], "article": ["misc", "article"], "dataset": ["misc"], "software": ["misc"],
}
STOP = {"a", "an", "the", "on", "of", "for", "in", "and", "to", "with", "from", "towards", "toward", "using", "via", "is", "are", "at", "by"}


def get(url, accept):
    body, _, _ = page_fetch().get(url, accept)
    return body.decode("utf-8")


def ascii_word(text):
    folded = unicodedata.normalize("NFKD", text).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]", "", folded.lower())


def record(doi):
    try:
        work = json.loads(get(f"https://doi.org/{urllib.parse.quote(doi)}", CSL))
    except (ValueError, RecursionError):
        work = None
    if not isinstance(work, dict):
        sys.exit(f"doi.org gave no CSL-JSON record for {doi}")
    return work


def first(value):
    if isinstance(value, list):
        value = next((item for item in value if isinstance(item, (str, int, float)) and not isinstance(item, bool)), "")
    if isinstance(value, bool) or not isinstance(value, (str, int, float)):
        return ""
    return str(value)


def make_key(work):
    people = work.get("author") or work.get("editor") or []
    person = people[0] if isinstance(people, list) and people and isinstance(people[0], dict) else {}
    surname = ascii_word(plain(first(person.get("family") or person.get("literal") or person.get("name")))) or "anon"
    year = issued(work)[0] or "nd"
    words = [ascii_word(w) for w in re.split(r"[\s\-:/]+", plain(first(work.get("title"))))]
    word = next((w for w in words if w and w not in STOP), "")
    key = f"{surname}{year}{word}"
    if not re.fullmatch(r"[a-z0-9]+", key):
        sys.exit(f"refusing the citation key {key!r}")
    return key


class Malformed(Exception):
    pass


def group_end(text, start):
    """Count as biber does: a backslash escapes no brace, and an @comment(...) body counts only parentheses."""
    quoted, depth = text[start] == '"', 0
    for m in (PARENTHESES if text[start] == "(" else DELIMITER).finditer(text, start + 1):
        char = m.group()
        if char in "{(":
            depth += 1
        elif char in "})" and depth:
            depth -= 1
        elif char in "})":
            return m.end(), not quoted
        elif quoted and not depth:
            return m.end(), True
    return len(text), False


def token_end(text, at):
    at = SPACE.match(text, at).end()
    if text.startswith(("{", '"'), at):
        return group_end(text, at)[0]
    return name.end() if (name := NAME.match(text, at)) else at + 1


def read_name(text, match, group=0):
    """Before a non-ASCII character, biber skips a lone ' \\ or control character with the first byte of that character, and each byte left reads as U+FFFD."""
    start, run = match.start(group), match.start(group)
    while run and text[run - 1] in SKIPPED_CHARACTERS:
        run -= 1
    if (start - run) % 2 and not text[start].isascii():
        return "\ufffd" * (len(text[start].encode()) - 1) + text[start + 1:match.end(group)]
    return match.group(group)


def read_value(text, at, macros):
    parts = []
    while True:
        if text.startswith(("{", '"'), at):
            end, closed = group_end(text, at)
            if not closed:
                raise Malformed(at)
            parts.append(text[at + 1:end - 1])
        elif piece := NAME.match(text, at):
            end, word = piece.end(), read_name(text, piece)
            parts.append(word if re.fullmatch(r"[0-9]+", word) else macros.get(word.lower(), ""))
        else:
            raise Malformed(at)
        if not (joined := JOIN.match(text, end)):
            return "".join(parts), end
        at = joined.end()


def read_fields(text, at, macros):
    out = {}
    while not (close := CLOSE.match(text, at)):
        if not (field := FIELD.match(text, at)):
            raise Malformed(at)
        out[read_name(text, field, 1).lower()], at = read_value(text, field.end(), macros)
        if comma := COMMA.match(text, at):
            at = comma.end()
        elif not CLOSE.match(text, at):
            raise Malformed(at)
    return out, close.end()


def entries(bib_text, refused=None):
    """Yield the key and fields of each entry biber keeps, in NFC, reading the text as biber 2.22 reads it.

    Like biber, it first drops a leading BOM, applies NFD and makes every line break \\n.
    Between entries, % starts a comment only at the start of a word.
    For a repeated key biber keeps the first entry, and so does this reader.
    After a syntax error biber keeps no entry at all, while this reader skips the bad token and reads on, a best-effort read of a file biber refuses.
    A set passed as refused collects the keys of entries that fail after their key, so a caller can still treat those keys as taken.
    """
    text = NEWLINE.sub("\n", unicodedata.normalize("NFD", bib_text.removeprefix("\ufeff")))
    at, macros, seen = 0, dict(MONTHS), set()
    while (at := OUTSIDE.match(text, at).end()) < len(text):
        kind = NAME.match(text, gap := SPACE.match(text, at + 1).end())
        opened = SPACE.match(text, kind.end()).end() if kind else gap
        if not kind or not text.startswith(("{", "("), opened):
            at = max(opened, at + 1)
            continue
        kind, at, key = kind.group().lower(), opened + 1, None
        try:
            if kind == "comment":
                at = group_end(text, opened)[0]
                continue
            if kind == "preamble":
                at = read_value(text, SPACE.match(text, at).end(), macros)[1]
                if not (close := CLOSE.match(text, at)):
                    raise Malformed(at)
                at = close.end()
                continue
            key = None if kind == "string" else KEY.match(text, at)
            if kind != "string" and not key:
                raise Malformed(at)
            values, at = read_fields(text, key.end() if key else at, macros)
        except Malformed as error:
            if key and refused is not None:
                refused.add(unicodedata.normalize("NFC", read_name(text, key, 1)))
            at = SPACE.match(text, token_end(text, error.args[0])).end()
            continue
        if not key:
            macros.update(values)
        elif (label := read_name(text, key, 1)) not in seen:
            seen.add(label)
            yield unicodedata.normalize("NFC", label), {unicodedata.normalize("NFC", field): unicodedata.normalize("NFC", value) for field, value in values.items()}


def same_doi(value):
    return " ".join(unicodedata.normalize("NFC", value).lower().split())


def existing(bib_text, doi):
    """btparse rewrites space, tab and line break inside a value and keeps other white space, so DOIs are compared with all white space folded."""
    doi = same_doi(doi)
    return next((key for key, values in entries(bib_text) if doi and same_doi(values.get("doi", "")) == doi), None)


def balanced(value):
    return group_end("{" + value + "}", 0) == (len(value) + 2, True)


def decode(value):
    for _ in range(3):
        decoded = ENTITY.sub(lambda m: html.unescape(m.group(0)) if m.group(1)[0] == "#" or m.group(1) + ";" in html.entities.html5 else m.group(0), value)
        if decoded == value:
            break
        value = decoded
    return value


def hidden(char):
    return unicodedata.category(char)[0] == "C" or char in "\ufffd\u2800" or ord(char) in IGNORABLE


def visible(value):
    kept, unassigned = [], set()
    for char in value:
        if char.isspace():
            kept.append(" ")
        elif not hidden(char):
            kept.append(char)
        elif unicodedata.category(char) == "Cn" and char not in UNASSIGNED:
            unassigned.add(char)
    if unassigned:
        UNASSIGNED.update(unassigned)
        named = [f"U+{ord(char):04X}" for char in sorted(unassigned)]
        more = f" and {len(named) - 20} more" if len(named) > 20 else ""
        print(f"bib.py: removed {', '.join(named[:20])}{more}, unassigned in Unicode {unicodedata.unidata_version}", file=sys.stderr)
    return "".join(kept)


def tags(value):
    """Search for the closer of each kind of opener at most once, so a run of unclosed openers stays linear."""
    at, unclosed = 0, set()
    while (start := value.find("<", at)) >= 0:
        at = start + 1
        opener = next((opener for opener in SKIPPED if value.startswith(opener, start)), None)
        if opener and opener not in unclosed:
            end = value.find(SKIPPED[opener], start + len(opener))
            if end >= 0:
                at = end + len(SKIPPED[opener])
                yield start, at, "", ""
                continue
            unclosed.add(opener)
        if m := TAG.match(value, start):
            at = m.end()
            yield start, at, m.group(1) or "", m.group(2) or ""


def segments(value):
    value, out, stack, at = visible(decode(value)), [], [], 0
    for start, end, close, name in tags(value):
        out.append(value[at:start])
        at = end
        macro = MARKUP.get(name.lower().rsplit(":", 1)[-1])
        if not macro or value[end - 2:end] == "/>":
            continue
        if not close and len(stack) < DEPTH:
            stack.append(len(out))
            out.append(("{", macro))
        elif close and stack and out[stack[-1]][1] == macro:
            stack.pop()
            out.append(("}", macro))
    out.append(value[at:])
    for index in stack:
        out[index] = ""
    merged = []
    for part in out:
        if merged and isinstance(part, str) and isinstance(merged[-1], str):
            merged[-1] += part
        else:
            merged.append(part)
    marks("".join(part for part in merged if isinstance(part, str)))
    return merged


def marks(value):
    run = 0
    for char in value:
        run = run + 1 if unicodedata.combining(char) else 0
        if run > 30:
            sys.exit("refusing the record: it holds more than 30 combining marks in a row")
    return value


def printable(value):
    return unicodedata.normalize("NFC", marks(visible(value)))


def fold(value):
    return re.sub(r"\s+", " ", value).strip()


def escape(value):
    return "".join(ESCAPE.get(char, char) for char in value)


def plain(value):
    return fold("".join(unicodedata.normalize("NFC", part) for part in segments(value) if isinstance(part, str)))


def tex(value, markup=True, pages=False):
    parts = []
    for part in segments(value):
        if isinstance(part, str):
            part = unicodedata.normalize("NFC", part)
            parts.append(escape(RANGE.sub("--", part) if pages else part))
        elif markup:
            parts.append(f"\\{part[1]}{{" if part[0] == "{" else "}")
    return text_start("".join(parts), markup)


def text_start(value, markup=True):
    """biber reads a field that starts with xdata= as a reference to another entry and loses the text, so an empty group keeps it text."""
    value = fold(value)
    return "{}" + value if markup and XDATA.match(value) else value


def verbatim(field, value):
    value = visible(decode(value)).strip()
    if UNSAFE_VERBATIM.search(value):
        sys.exit(f"refusing the record: its {field} holds a backslash, a brace or a space")
    if XDATA.match(value):
        value = f"%{ord(value[0]):02X}" + value[1:] if field == "url" else sys.exit(f"refusing the record: its {field} starts with xdata=")
    return value


def safe_tex():
    return re.compile("|".join([re.escape(macro) for macro in ESCAPE.values()] + [rf"\\{name}(?=\{{)" for name in sorted(set(MARKUP.values()))]))


def separators(value, separator):
    depth = 0
    for match in re.finditer(r"[{}]|" + separator, value):
        if match.group() == "{":
            depth += 1
        elif match.group() == "}":
            depth = max(depth - 1, 0)
        elif not depth:
            yield match


def top_level(value, separator):
    start = 0
    for match in separators(value, separator):
        yield value[start:match.start()]
        start = match.end()
    yield value[start:]


def list_text(value):
    """Put an empty group in front of each item of a list field that starts with xdata=, so biber keeps the item as text."""
    for start in reversed([0] + [match.end() for match in separators(value, LIST_SEPARATOR)]):
        if XDATA.match(value, start):
            value = value[:start] + "{}" + value[start:]
    return value


def biber_loses(field, value):
    """The two shapes biber 2.22 drops: a text field or a list item that starts with xdata=, and a name with three or more commas that does not both start with { and end with }."""
    if field in ("author", "editor"):
        return any(name.count(",") >= 3 and not (name.startswith("{") and name.endswith("}")) for name in top_level(value, r" and "))
    return any(XDATA.match(item) for item in (top_level(value, LIST_SEPARATOR) if field in LISTS else [value]))


def check(field, value):
    if field in VERBATIM:
        bad = UNSAFE_VERBATIM.search(value)
    else:
        rest = safe_tex().sub("", value)
        bad = re.search(r"[\\^$_#%&~]", rest) or not balanced(rest)
    if bad or any(hidden(char) for char in value) or biber_loses(field, value):
        sys.exit(f"refusing the record: its {field} field fails the TeX check")


def warn_unsettable(fields):
    for field, value in fields.items():
        points = sorted({ord(char) for char in value if ord(char) > 0x7F and ord(char) not in SETTABLE})
        if points:
            named = ", ".join(f"U+{point:04X}" for point in points[:20]) + (f" and {len(points) - 20} more" if len(points) > 20 else "")
            print(f"bib.py: warning: the thesis fonts cannot set {named} in the {field} field, so make pdf will stop until the author changes the font setup or the entry", file=sys.stderr)


def issued(work):
    date = work.get("issued")
    parts = date.get("date-parts") if isinstance(date, dict) else None
    head = parts[0] if isinstance(parts, list) and parts and isinstance(parts[0], list) else []
    year = str(head[0]) if head and re.fullmatch(r"[0-9]{4}", str(head[0])) else None
    month = str(int(head[1])) if len(head) > 1 and re.fullmatch(r"[0-9]{1,2}", str(head[1])) and 1 <= int(head[1]) <= 12 else None
    return year, month


def whole(name):
    return "{" + name + ("{}" if name.casefold() == "others" else "") + "}"


def protect(part):
    return "{" + part + "}" if "," in part or re.search(r"(?i)(?:^|\s)and(?:\s|$)", part) else part


def full_name(family, given="", suffix=""):
    if not family:
        return whole(given) if given else ""
    if not given:
        return whole(" ".join(p for p in (family, suffix) if p))
    if suffix and "," not in family + given + suffix:
        return ", ".join(protect(p) for p in (family, suffix, given))
    given = protect(" ".join(p for p in (given, suffix) if p))
    lead = protect(family)
    if (lead + given).count(",") >= 2 and not (lead.startswith("{") and given.endswith("}")):
        lead, given = (lead if lead.startswith("{") else "{" + family + "}"), (given if given.endswith("}") else "{" + given + "}")
    return lead + ", " + given


def name_list(names):
    return " and ".join(name for name in names if name).replace("=", "{=}")


def person(entry):
    part = {key: tex(first(entry.get(key)), markup=False) for key in ("family", "given", "suffix", "non-dropping-particle", "dropping-particle", "literal", "name")}
    literal = part["literal"] or part["name"]
    family = " ".join(p for p in (part["dropping-particle"], part["non-dropping-particle"], part["family"]) if p)
    return whole(literal) if literal else full_name(family, part["given"], part["suffix"])


def entry_type(work):
    kind = KINDS.get(first(work.get("type")).lower())
    if not kind:
        kind = "article" if not work.get("type") and first(work.get("container-title")) else "misc"
    return kind


def bibtex(work, doi, key):
    kind = entry_type(work)
    f = {}
    for role in ("author", "editor"):
        people = work.get(role) if isinstance(work.get(role), list) else []
        f[role] = name_list(person(p) for p in people if isinstance(p, dict))
    f["title"] = tex(first(work.get("title")))
    container = {"article": "journal", "inproceedings": "booktitle", "incollection": "booktitle"}.get(kind)
    if container:
        f[container] = tex(first(work.get("container-title")))
    f["series"] = tex(first(work.get("collection-title")))
    f["edition"] = tex(first(work.get("edition")))
    if kind not in ("article", "misc"):
        f[{"phdthesis": "school", "techreport": "institution"}.get(kind, "publisher")] = list_text(tex(first(work.get("publisher"))))
    f["address"] = list_text(tex(first(work.get("publisher-place"))))
    f["year"], f["month"] = issued(work)
    f["volume"] = tex(first(work.get("volume")))
    f["number"] = tex(first(work.get("issue") or work.get("number")))
    f["pages"] = tex(first(work.get("page")), pages=True)
    f["doi"] = verbatim("doi", first(work.get("DOI")) or doi).lower()
    if f["doi"].startswith("10.48550/arxiv."):
        f["eprinttype"], f["eprint"] = "arxiv", verbatim("eprint", f["doi"].split("arxiv.", 1)[1])
    f["isbn"] = tex(first(work.get("ISBN")))
    f["issn"] = tex(first(work.get("ISSN")))
    url = verbatim("url", first(work.get("URL")))
    if "doi.org/" not in url.lower():
        f["url"] = url
    f = {field: f[field] for field in ORDER if f.get(field)}
    for field, value in f.items():
        check(field, value)
    warn_unsettable(f)
    return f"@{kind}{{{key},\n" + "\n".join(f"  {field} = {{{value}}}," for field, value in f.items()) + "\n}"


def unique_key(key, bib_text):
    """Return key, or key with a letter added, so that no entry of the library has it, counting the keys of entries that biber refuses too."""
    taken = set()
    taken.update(name for name, _ in entries(bib_text, taken))
    if key not in taken:
        return key
    for suffix in "bcdefghijklmnopqrstuvwxyz":
        if key + suffix not in taken:
            return key + suffix
    sys.exit(f"too many entries share the key {key}")


_fetch = None


def page_fetch():
    global _fetch
    if _fetch is None:
        spec = importlib.util.spec_from_file_location("read_paper_fetch", Path(__file__).with_name("fetch.py"))
        _fetch = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_fetch)
    return _fetch


class PageMetadata(HTMLParser):
    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.meta, self.title, self.ld, self.canonical = {}, None, [], None
        self.head_title, self.current_title, self.script = None, None, None
        self.in_head, self.in_body, self.svg_depth = False, False, 0

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "head":
            self.in_head = True
        elif tag == "body":
            self.in_body = True
        elif tag == "svg":
            self.svg_depth += 1
        if tag == "meta":
            name = (attrs.get("name") or attrs.get("property") or "").lower()
            content = (attrs.get("content") or "").strip()
            if name and content:
                self.meta.setdefault(name, []).append(content)
        elif tag == "link" and "canonical" in (attrs.get("rel") or "").lower().split():
            self.canonical = self.canonical or attrs.get("href")
        elif tag == "title" and not self.svg_depth and not self.in_body:
            self.current_title = []
        elif tag == "script" and (attrs.get("type") or "").lower() == "application/ld+json":
            self.script = []

    def handle_endtag(self, tag):
        if tag == "title":
            if self.current_title is not None:
                if self.title is None:
                    self.title = self.current_title
                if self.in_head and self.head_title is None:
                    self.head_title = self.current_title
                self.current_title = None
        elif tag == "head":
            self.in_head = False
        elif tag == "svg":
            self.svg_depth = max(0, self.svg_depth - 1)
        elif tag == "script" and self.script is not None:
            self.ld.append("".join(self.script))
            self.script = None

    def handle_data(self, data):
        if self.current_title is not None:
            self.current_title.append(data)
        if self.script is not None:
            self.script.append(data)


def json_ld_values(blocks):
    values = {"publisher": [], "dateModified": [], "datePublished": []}

    def visit(value):
        # A stack, not recursion, so nesting as deep as the JSON parser allows never overflows the Python stack.
        stack = [value]
        while stack:
            value = stack.pop()
            if isinstance(value, list):
                stack.extend(reversed(value))
            elif isinstance(value, dict):
                publisher = value.get("publisher")
                if isinstance(publisher, dict) and isinstance(publisher.get("name"), str):
                    values["publisher"].append(publisher["name"])
                for key in ("dateModified", "datePublished"):
                    if isinstance(value.get(key), str):
                        values[key].append(value[key])
                stack.extend(reversed([item for item in value.values() if isinstance(item, (dict, list))]))

    for block in blocks:
        try:
            visit(json.loads(block))
        except (ValueError, RecursionError):
            # WHO's JSON-LD is malformed, and Python refuses nesting deeper than its recursion limit and integers of more
            # than 4300 digits; only complete quoted metadata values are read.
            string = r'("(?:[^"\\]|\\.)*")'
            patterns = {"publisher": r'"publisher"\s*:\s*\{[^{}]*?"name"\s*:\s*' + string,
                        "dateModified": r'"dateModified"\s*:\s*' + string,
                        "datePublished": r'"datePublished"\s*:\s*' + string}
            for key, pattern in patterns.items():
                for match in re.finditer(pattern, block):
                    try:
                        values[key].append(json.loads(match.group(1)))
                    except json.JSONDecodeError:
                        continue
    return values


def page_date(raw):
    match = re.match(r"^(\d{4})(?:[-/](\d{1,2})(?:[-/](\d{1,2}))?)?(?:[T\s].*)?$", raw)
    if not match:
        return None
    year, month, day = match.groups()
    try:
        datetime.date(int(year), int(month or 1), int(day or 1))
    except ValueError:
        return None
    return "-".join([year] + ([month.zfill(2)] if month else []) + ([day.zfill(2)] if day else []))


def parse_page(html, url):
    parser = PageMetadata()
    parser.feed(html)
    meta, ld = parser.meta, json_ld_values(parser.ld)
    title = next((meta[name][0] for name in ("citation_title", "og:title", "dc.title") if meta.get(name)), "".join(parser.head_title if parser.head_title is not None else (parser.title or [])))
    title = re.sub(r"\s+", " ", title).strip()
    if not title:
        raise ValueError("the page gives no title metadata")
    if len(title) > 500:
        raise ValueError("the page title metadata is too long (limit 500 characters)")
    def names(values):
        return [value.strip() for value in values if value.split(",", 1)[0].strip()]

    people = names(meta.get("citation_author", []))
    meta_authors = names(meta.get("author", []))
    authors = people or meta_authors or names(ld["publisher"]) or names(meta.get("og:site_name", []))
    if len(authors) > 50:
        raise ValueError("the page gives too many authors (limit 50)")
    if any(len(author) > 200 for author in authors):
        raise ValueError("the page author metadata is too long (limit 200 characters per author)")
    organisations = [False] * len(people) if people else ["," not in author for author in meta_authors] if meta_authors else [True] * len(authors)
    organisation = organisations[0] if organisations else True
    dates = meta.get("citation_date", []) + meta.get("article:modified_time", []) + ld["dateModified"] + ld["datePublished"]
    date = next((date for raw in dates if (date := page_date(raw))), None)
    if not any(meta.get(name) for name in ("citation_title", "og:title", "dc.title")) and not authors and not date:
        raise ValueError("the page gives no citation metadata beyond its document title")
    canonical = urllib.parse.urljoin(url, parser.canonical) if parser.canonical else url
    canonical = page_url(urllib.parse.quote(canonical, safe=":/?&=#%+,-._~@!$'()*;[]"))
    page = {"title": title, "authors": authors, "organisation": organisation, "date": date, "url": canonical}
    if any(value != organisation for value in organisations):
        page["author_organisations"] = organisations
    return page


def page_url(url):
    parts = urllib.parse.urlsplit(url)
    if parts.query:
        raise ValueError("page links must have no query string")
    url = urllib.parse.urlunsplit(parts._replace(fragment=""))
    if len(url) > 300:
        raise ValueError("page links must be at most 300 characters")
    return url


def read_page(url):
    url = page_url(url)
    fetch = page_fetch()
    if not fetch.safe(url):
        raise ValueError("page link refused: only public http and https links on READ_PAPER_HOSTS are fetched")
    body, final, content_type = fetch.get(url, "text/html")
    if not fetch.safe(final):
        raise ValueError("final page link refused")
    if "html" not in content_type.lower():
        raise ValueError("the page did not return HTML")
    page = parse_page(body.decode("utf-8", "replace"), final)
    if not fetch.safe(page["url"]):
        raise ValueError("canonical page link refused")
    return page


def page_key(page):
    author = page["authors"][0] if page["authors"] else "anon"
    first = author.split()[0] if page["organisation"] else author.split(",")[0].split()[-1]
    year = page["date"][:4] if page["date"] else "nd"
    words = [ascii_word(word) for word in re.split(r"[\s\-:/]+", page["title"])]
    word = next((word for word in words if word and word not in STOP), "")
    return f"{ascii_word(first) or 'anon'}{year}{word}"


def page_people(page):
    """Yield each page author as (kind, family, given), one reading for add-page and record alike.

    An organisation or a name that holds "and" is "whole", one braced name; a name with a comma is "inverted", its family name
    before the comma; any other name is "plain", written as it stands, so a BibTeX reader takes its last word as the family name.
    """
    organisations = page.get("author_organisations", [page["organisation"]] * len(page["authors"]))
    for author, organisation in zip(page["authors"], organisations):
        if organisation or re.search(r"(?i)\band\b", author):
            yield "whole", author, ""
        elif "," in author:
            family, _, given = author.partition(",")
            yield "inverted", family, given
        else:
            yield "plain", author, ""


def page_entry(page, key):
    def text(raw):
        return escape(fold(printable(raw)))

    values = {}
    if page["authors"]:
        people = []
        for kind, family, given in page_people(page):
            name = text(family)
            people.append((whole(name) if name else "") if kind == "whole" else full_name(name, text(given)) if kind == "inverted" else name)
        if any(people):
            values["author"] = name_list(people)
    values["title"] = text_start(text(page["title"]))
    if page["date"]:
        values["date"] = page["date"]
    values["url"] = page["url"]
    values["urldate"] = datetime.date.today().isoformat()
    for field, value in values.items():
        check(field, value)
    warn_unsettable(values)
    return f"@online{{{key},\n" + "\n".join(f"  {field} = {{{value}}}," for field, value in values.items()) + "\n}"


def existing_page(bib_text, url):
    def normalised(value):
        parts = urllib.parse.urlsplit(value)
        return urllib.parse.urlunsplit(parts._replace(netloc=parts.netloc.lower()))

    target = normalised(url)
    return next((key for key, values in entries(bib_text) if values.get("url") and normalised(values["url"].strip()) == target), None)


def add_page(url, bib_path):
    url = page_url(url)
    bib_text = bib_path.read_text() if bib_path.exists() else ""
    if found := existing_page(bib_text, url):
        print(found)
        return
    page = read_page(url)
    if found := existing_page(bib_text, page["url"]):
        print(found)
        return
    key = unique_key(page_key(page), bib_text)
    sep = "" if not bib_text or bib_text.endswith("\n\n") else ("\n" if bib_text.endswith("\n") else "\n\n")
    bib_path.parent.mkdir(parents=True, exist_ok=True)
    bib_path.write_text(bib_text + sep + page_entry(page, key) + "\n")
    print(key)


def record_text(value):
    return plain(first(value)) or None


def doi_record(doi):
    work = record(doi)
    authors = []
    people = work.get("author") or work.get("editor") or []
    for person in people if isinstance(people, list) else []:
        family = isinstance(person, dict) and (record_text(person.get("family")) or record_text(person.get("literal")) or record_text(person.get("name")))
        if family:
            authors.append({"family": family})
    year = issued(work)[0]
    containers = work.get("container-title")
    containers = [record_text(item) for item in (containers if isinstance(containers, list) else [containers])]
    page = record_text(work.get("page")) or record_text(work.get("article-number"))
    kind = record_text(work.get("type")) or "unknown"
    written, types = entry_type(work), BIBTEX_TYPES.get(kind.lower(), [])
    return {
        "kind": "registry", "doi": (record_text(work.get("DOI")) or doi).lower(), "type": kind, "bibtex_types": types if written in types else [written, *types],
        "title": record_text(work.get("title")), "subtitle": record_text(work.get("subtitle")), "authors": authors, "year": int(year) if year else None,
        "containers": [item for item in containers if item], "volume": record_text(work.get("volume")), "issue": record_text(work.get("issue")),
        "first_page": PAGE_END.split(page, maxsplit=1)[0] if page else None,
    }


def clean(value):
    return fold(printable(value))


def page_record(url):
    page = read_page(url)
    authors = []
    for kind, family, _ in page_people(page):
        name = clean(family).strip()
        if name and kind == "plain":
            name = name.split()[-1]
        if name:
            authors.append({"family": name})
    return {
        "kind": "page", "url": clean(page["url"]), "type": "webpage", "bibtex_types": ["online"], "title": clean(page["title"]), "subtitle": None,
        "authors": authors, "year": int(page["date"][:4]) if page["date"] else None,
    }


def source_record(ref):
    if re.match(r"^https?://", ref, re.I) and not re.match(r"^https?://(?:dx\.)?doi\.org/", ref, re.I):
        return page_record(ref)
    doi = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", "", ref, flags=re.I)
    if not re.fullmatch(r"10\.\d{4,9}/\S+", doi):
        raise ValueError(f"cannot read {ref!r} as a DOI or page link")
    return doi_record(urllib.parse.unquote(doi) if ref.lower().startswith(("http://", "https://")) else doi)


def add(doi, bib_path):
    bib_text = bib_path.read_text() if bib_path.exists() else ""
    if found := existing(bib_text, doi):
        print(found)
        return
    work = record(doi)
    key = unique_key(make_key(work), bib_text)
    entry = bibtex(work, doi, key)
    sep = "" if not bib_text or bib_text.endswith("\n\n") else ("\n" if bib_text.endswith("\n") else "\n\n")
    bib_path.parent.mkdir(parents=True, exist_ok=True)
    bib_path.write_text(bib_text + sep + entry + "\n")
    print(key)


def main():
    args = sys.argv[1:]
    if len(args) < 2 or args[0] not in {"key", "add", "key-page", "add-page", "record"} or {"-h", "--help"} & set(args):
        sys.exit(__doc__)
    if args[0] == "record":
        try:
            print(json.dumps(source_record(args[1].strip()), ensure_ascii=False))
        except (ValueError, json.JSONDecodeError) as error:
            sys.exit(str(error))
        return
    if args[0] in {"key-page", "add-page"}:
        try:
            if args[0] == "key-page":
                print(page_key(read_page(args[1].strip())))
            else:
                bib = Path(args[args.index("--bib") + 1]) if "--bib" in args else Path("references/library.bib")
                add_page(args[1].strip(), bib)
        except ValueError as error:
            sys.exit(str(error))
        return
    doi = re.sub(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)", "", args[1].strip(), flags=re.I)
    if args[0] == "key":
        print(make_key(record(doi)))
        return
    bib = Path(args[args.index("--bib") + 1]) if "--bib" in args else Path("references/library.bib")
    add(doi, bib)


if __name__ == "__main__":
    main()
