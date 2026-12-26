# /// script
# requires-python = ">=3.10"
# ///
"""Check that the library reader in bib.py finds the same entries and DOIs as biber --tool does.

The test skips when biber is missing, unless REQUIRE_BIBER is set.
"""

import concurrent.futures
import importlib.util
import os
import random
import shutil
import subprocess
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ElementTree
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from reader_rows import READER_ROWS, VALUE_ROWS

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "bib.py"
spec = importlib.util.spec_from_file_location("bib", SCRIPT)
bib = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bib)
SEED = 20261127
GENERATED = 300
REFUSED_FIXED_ROWS = {
    "@article{o'brien2020, doi={10.1/x}}", "@article{k, doi \u3000= {10.1/x}}", "\ufeff% @article{b, doi = {10.1/x}}\n", "@article{k, 0doi = {10.1/x}}",
    "@preamble{@article{b, doi = {10.1/x}}}\n", '@article{a,\n  title = "x}y",\n  doi = {10.1/x},\n}\n', '@article{a,\n  title = "a \\" b",\n  doi = {10.1/x},\n}\n',
    "@article{a,\n  title = {Foo \\{bar},\n  doi = {10.1/x},\n}\n", "@article{a,\n  title = {x} junk,\n  doi = {10.1/y},\n}\n@article{b,\n  doi = {10.1/x},\n}\n",
    "@article{a,\n  title = {see @article{b, doi = {10.1/x}}} junk,\n}\n", '@article{a,\n  title = "x },\n  doi = {10.1/x},\n}\n',
    "@article{a,\n  title = {x} {@article{b, doi = {10.1/x}}},\n}\n",
}
BLTX = "{http://biblatex-biber.sourceforge.net/biblatexml}"
PLAIN = ["", " ", "\n", "\t", " ", "\r\n"]
ODD = ["\xa0", "\u2003", "\u3000", "\u200b", "\u180e", "\x7f", "\u2028", "\x85"]
TYPES = ["article", "my-type", " article", "artéicle", "ARTICLE", "book", "misc", "% c\narticle"]
KEYS = ["a", "k2", "o'brien", "a'b", "kéy", "K", "x_y:z", "% c\n key", " k", "k​", "k᠎"]
FIELDS = ["doi", "DOI", "tét", "pdf-url", "title", "author", "0doi", "@doi"]
VALUES = ["{10.1/x}", '"10.1/x"', "{10.1/\nx}", "{10.1/x }", '"10.1/" # {x}', "d", "jan", "10", "{T, {x}}", '"a, b"', "{a\\{b}"]


def space(rng, noise):
    return "".join(rng.choice(ODD if rng.random() < noise else PLAIN) for _ in range(rng.choice((0, 0, 1, 1, 2))))


def entry(rng, noise):
    kind = rng.random()
    if kind < 0.1:
        return rng.choice(["@string{d = {10.1/x}}", '@string{d = "10.1/" # {x}}', "@comment{@article{c, doi = {10.1/x}}}", "@preamble{{x}}", "% @article{c, doi={10.1/x}}"])
    opening, closing = rng.choice([("{", "}"), ("{", "}"), ("(", ")")])
    fields = [f"{space(rng, noise)}{rng.choice(FIELDS)}{space(rng, noise)}={space(rng, noise)}{rng.choice(VALUES)}" for _ in range(rng.randint(0, 4))]
    body = ",".join([rng.choice(KEYS)] + fields) + rng.choice(["", ","]) + space(rng, noise)
    return f"@{space(rng, noise)}{rng.choice(TYPES)}{space(rng, noise)}{opening}{space(rng, noise)}{body}{closing}"


def generated():
    rng = random.Random(SEED)
    libraries = []
    for _ in range(GENERATED):
        noise = rng.choice((0, 0, 0.02, 0.1))
        libraries.append("\n".join(entry(rng, noise) for _ in range(rng.randint(1, 3))) + rng.choice(["", "\n", " % x"]))
    return libraries


def biber_entries(library, directory, name):
    source = Path(directory) / f"{name}.bib"
    source.write_text(library, encoding="utf-8")
    result = subprocess.run(["biber", "--tool", "--output-format=biblatexml", f"--output-file={name}.xml", source.name], cwd=directory,
                            capture_output=True, text=True, timeout=120)
    output = Path(directory) / f"{name}.xml"
    if result.returncode or "ERROR" in result.stdout + result.stderr or not output.exists():
        return None
    return [(item.get("id"), (item.find(f"{BLTX}doi").text if item.find(f"{BLTX}doi") is not None else None))
            for item in ElementTree.parse(output).getroot()]


def reader_entries(library):
    return [(key, values.get("doi")) for key, values in bib.entries(library)]


def folded(pairs):
    return [(key, (bib.same_doi(doi) if doi else None)) for key, doi in pairs]


class BiberDifferential(unittest.TestCase):
    def test_reader_matches_biber_on_a_seeded_corpus(self):
        if not shutil.which("biber"):
            if os.environ.get("REQUIRE_BIBER"):
                self.fail("REQUIRE_BIBER is set but biber is missing")
            self.skipTest("biber is missing")
        fixed = [library for library, _ in READER_ROWS + VALUE_ROWS]
        libraries = fixed + generated()
        with tempfile.TemporaryDirectory() as directory, concurrent.futures.ThreadPoolExecutor(max_workers=os.cpu_count() or 2) as pool:
            theirs = list(pool.map(lambda item: biber_entries(item[1], directory, f"lib{item[0]}"), enumerate(libraries)))
        compared = [(library, expected) for library, expected in zip(libraries, theirs) if expected is not None]
        print(f"\nbiber differential: seed {SEED}, {len(libraries)} libraries, {len(compared)} compared, {len(libraries) - len(compared)} refused by biber", file=sys.stderr)
        refused_fixed = {library for library, expected in zip(fixed, theirs) if expected is None}
        self.assertEqual(refused_fixed, REFUSED_FIXED_ROWS, "the fixed rows biber refuses changed: they are checked by the unit rows in test_bib.py only")
        self.assertGreater(len(compared), len(libraries) // 4)
        for library, expected in compared:
            with self.subTest(library=library):
                self.assertEqual(folded(reader_entries(library)), folded(expected))
                for key, doi in expected:
                    if doi:
                        self.assertEqual(bib.existing(library, doi), next(k for k, d in expected if bib.same_doi(d or "") == bib.same_doi(doi)))


def biber_read(library, directory, name):
    source = Path(directory) / f"{name}.bib"
    source.write_text(library, encoding="utf-8")
    result = subprocess.run(["biber", "--tool", "--output-format=biblatexml", f"--output-file={name}.xml", source.name], cwd=directory,
                            capture_output=True, text=True, timeout=120)
    output = Path(directory) / f"{name}.xml"
    return result.stdout + result.stderr, ElementTree.parse(output).getroot() if output.exists() else None


def words(element):
    return " ".join("".join(element.itertext()).split())


def unbraced(text):
    return " ".join(text.replace("{", "").replace("}", "").split())


def record(**extra):
    return {"type": "journal-article", "author": [{"family": "Singh", "given": "Gagandeep"}], "issued": {"date-parts": [[2020, 4]]}, "title": "T",
            "container-title": "J", "DOI": "10.1/x", **extra}


def require_biber(case):
    if not shutil.which("biber"):
        if os.environ.get("REQUIRE_BIBER"):
            case.fail("REQUIRE_BIBER is set but biber is missing")
        case.skipTest("biber is missing")


class BiberFontFaults(unittest.TestCase):
    def test_text_that_starts_with_xdata_survives_biber_as_text(self):
        require_biber(self)
        texts = ["xdata=foo", "XDATA=foo", "Xdata=a b", "xdata=", " xdata=foo"]
        fields = {"title": "title", "container-title": "journaltitle", "collection-title": "series", "edition": "edition", "publisher-place": "location",
                  "volume": "volume", "issue": "number", "page": "pages", "ISSN": "issn"}
        entries = []
        for number, text in enumerate(texts):
            entries.append(bib.bibtex(record(**{field: text for field in fields}), "10.1/x", f"k{number}"))
        page = {"title": "xdata=foo", "authors": [], "organisation": True, "date": "2020", "url": "https://example.org/x"}
        entries.append(bib.page_entry(page, "kpage"))
        entries.append(bib.bibtex(record(URL="xdata=foo", title="t"), "10.1/x", "kurl"))
        lists = {"publisher": "publisher", "publisher-place": "location"}
        listed_items = {"Acme and xdata=foo AND Xdata=bar": ["Acme", "{}xdata=foo", "{}Xdata=bar"], "Acme and and xdata=foo": ["Acme", "", "{}xdata=foo"],
                        "Acme AND and Xdata=foo": ["Acme", "", "{}Xdata=foo"], "and xdata=foo": ["and xdata=foo"]}
        for number, text in enumerate(listed_items):
            entries.append(bib.bibtex(record(type="book", **{field: text for field in lists}), "10.1/x", f"klist{number}"))
        with tempfile.TemporaryDirectory() as directory:
            log, root = biber_read("\n".join(entries), directory, "xdata")
        self.assertNotIn("XDATA", log)
        self.assertNotIn("ERROR", log)
        for number, text in enumerate(texts):
            item = next(item for item in root if item.get("id") == f"k{number}")
            self.assertEqual(item.findall(f"{BLTX}*[@xdata]"), [])
            for field, tag in fields.items():
                element = item.find(f"{BLTX}{tag}")
                with self.subTest(text=text, field=field):
                    self.assertIsNotNone(element)
                    self.assertEqual(words(element).removeprefix("{}"), text.strip())
        self.assertEqual(next(item for item in root if item.get("id") == "kpage").find(f"{BLTX}title").text, "{}xdata=foo")
        self.assertEqual(next(item for item in root if item.get("id") == "kurl").find(f"{BLTX}url").text, "%78data=foo")
        for number, (text, items) in enumerate(listed_items.items()):
            listed = next(item for item in root if item.get("id") == f"klist{number}")
            for tag in lists.values():
                with self.subTest(text=text, tag=tag):
                    self.assertEqual([words(part) for part in listed.find(f"{BLTX}{tag}").iter(f"{BLTX}item")], items)

    def test_list_items_split_where_biber_splits_them(self):
        require_biber(self)
        rng = random.Random(SEED)
        tokens = ["Acme", "and", "AND", "aNd", "x", "{a and b}", "sand", "andy", "{and}", "Ltd"]
        values = sorted({" ".join(rng.choice(tokens) for _ in range(rng.randint(1, 6))) for _ in range(400)})
        entries = [f"@book{{v{number},\n  publisher = {{{value}}},\n  title = {{t}},\n}}" for number, value in enumerate(values)]
        with tempfile.TemporaryDirectory() as directory:
            log, root = biber_read("\n".join(entries), directory, "lists")
        self.assertNotIn("ERROR", log)
        read = {item.get("id"): item.find(f"{BLTX}publisher") for item in root}
        for number, value in enumerate(values):
            with self.subTest(value=value):
                self.assertEqual([unbraced(words(part)) for part in read[f"v{number}"].iter(f"{BLTX}item")],
                                 [unbraced(item) for item in bib.top_level(value, bib.LIST_SEPARATOR)])

    def test_names_with_three_or_more_commas_are_read_by_biber(self):
        require_biber(self)
        families = ["Smith", "A, B", "Berg", "O'Neil", "Smith, Jr, III"]
        givens = ["J", "G, H", "G, H, I", "G, H, I, J", "A and B", "A, and B, C"]
        suffixes = ["", "Jr", "Jr, III"]
        cases = [(family, given, suffix) for family in families for given in givens for suffix in suffixes]
        entries = [f"@article{{n{number},\n  author = {{{bib.name_list([bib.full_name(*case)])}}},\n  title = {{t}},\n  year = {{2020}},\n}}" for number, case in enumerate(cases)]
        entries.append("@article{many,\n  author = {" + bib.name_list([bib.full_name("Singh", "G, H, I"), bib.full_name("Kumar", "A, B, C"), bib.whole("G, H, I, J")]) + "},\n  title = {t},\n  year = {2020},\n}")
        with tempfile.TemporaryDirectory() as directory:
            log, root = biber_read("\n".join(entries), directory, "names")
        self.assertNotIn("ERROR", log)
        for number, (family, given, suffix) in enumerate(cases):
            with self.subTest(family=family, given=given, suffix=suffix):
                item = next(item for item in root if item.get("id") == f"n{number}")
                parts = {part.get("type"): words(part) for part in item.find(f"{BLTX}names").find(f"{BLTX}name")}
                self.assertEqual(parts["family"], family)
                separate = bool(suffix) and "," not in family + given + suffix
                self.assertEqual(parts["given"], given if separate else " ".join(part for part in (given, suffix) if part))
                if separate:
                    self.assertEqual(parts["suffix"], suffix)
        many = next(item for item in root if item.get("id") == "many").find(f"{BLTX}names")
        self.assertEqual([[words(part) for part in name] for name in many], [["Singh", "G, H, I"], ["Kumar", "A, B, C"], ["G, H, I, J"]])

    def test_the_backstop_refuses_the_shapes_biber_drops(self):
        require_biber(self)
        shapes = ["Smith, {G, H, I}", "Smith, {G, H, I, J}", "Smith, G{,} H{,} I", "Smith, {G, H}, I"]
        entries = [f"@article{{s{number},\n  author = {{{shape}}},\n  title = {{t}},\n  year = {{2020}},\n}}" for number, shape in enumerate(shapes)]
        with tempfile.TemporaryDirectory() as directory:
            log, _ = biber_read("\n".join(entries), directory, "shapes")
        for number, shape in enumerate(shapes):
            with self.subTest(shape=shape):
                self.assertIn(f"skipping entry 's{number}'", log)
                with self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                    bib.check("author", shape)


if __name__ == "__main__":
    unittest.main()
