# /// script
# requires-python = ">=3.10"
# ///
"""Check page metadata imports without network requests."""

import datetime
import html
import importlib.util
import io
import json
import os
import re
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import unicodedata
import unittest
import urllib.error
import urllib.request
import urllib.response
from email.message import Message
from pathlib import Path
from unittest.mock import MagicMock, patch

from reader_rows import READER_ROWS, VALUE_ROWS

SCRIPT = Path(__file__).resolve().parents[1] / "scripts" / "bib.py"
spec = importlib.util.spec_from_file_location("bib", SCRIPT)
bib = importlib.util.module_from_spec(spec)
spec.loader.exec_module(bib)
URL = "https://www.who.int/news-room/fact-sheets/detail/photonic"
HTML = '''<html><head><title>Fallback</title><meta property="og:title" content="Photonic">
<link rel="canonical" href="https://www.who.int/news-room/fact-sheets/detail/photonic">
<script type="application/ld+json">{"publisher":{"@type":"Organization","name":"World Health Organization: WHO"},
"dateModified":"2024-02-07T00:00:00Z","broken": }</script></head></html>'''


HOSTILE_LIBRARIES = [
    "@a{" * 60000, "@a{k" * 50000, "@misc(" * 30000, "@" * 200000, "@\\" * 100000, "@misc{k, a = {x}" + " %" * 100000,
    "@misc{k,\n" + ("%" * 80 + "\n") * 2500, "@misc{k, a = {x} {" * 20000, '@misc{k, a = "x' * 20000, "@string{a = {x}}" * 20000,
    "@misc{k, " + "a" * 200000 + " }", "@misc{k,\n  title = {T},\n  " + "https://example.org/a/very/long/path/" * 5000 + "\n  doi = {10.1/y},\n}\n",
    "@string{" + "a" * 200000, "@misc{k,\n  title = {T},\n  https://" + "a/" * 92500 + "\n  doi = {10.1/y},\n}\n", "@misc{k, " + "' " * 100000,
    "@a{" + "'" * 200001 + "\u00a0k, doi = {10.1/y}", "@" + "a@" * 100000, "@misc{k, a = " + "x # " * 50000 + "}", "@a{k, " + "\x7f\u00a0" * 100000,
    "@a{k" + "''%@a{k\n" * 10000, "@a{k,x" + "''%@a{k,x\n" * 10000,
]
GROWING_LIBRARIES = [lambda n: "@a{k" + "''%@a{k\n" * n, lambda n: "@a{k,x" + "''%@a{k,x\n" * n]


def cpu_time(library):
    started = time.process_time()
    list(bib.entries(library))
    return time.process_time() - started


class PageTests(unittest.TestCase):
    def test_record_requests_use_checked_fetch(self):
        fetch = bib.page_fetch()
        with patch.object(fetch, "get", return_value=(b'{"title":"Photonic"}', "https://api.crossref.org/work", "application/json")) as get:
            self.assertEqual(bib.get("https://doi.org/10.1000/x", "application/json"), '{"title":"Photonic"}')
            get.assert_called_once_with("https://doi.org/10.1000/x", "application/json")

    def test_fetch_refuses_unsafe_first_url_before_opening(self):
        fetch = bib.page_fetch()
        with patch.object(fetch.OPENER, "open") as open_request:
            with self.assertRaisesRegex(urllib.error.URLError, "refused"):
                fetch.get("https://127.0.0.1/x")
            open_request.assert_not_called()

    def test_fetch_caps_body_and_content_length(self):
        fetch = bib.page_fetch()
        for declared in [None, "2097153"]:
            with self.subTest(declared=declared):
                response = MagicMock()
                response.headers = {"Content-Type": "text/html", **({"Content-Length": declared} if declared else {})}
                response.read.return_value = b"x" * 2097153
                with patch.object(fetch, "safe", return_value=True), patch.object(fetch.OPENER, "open") as open_request:
                    open_request.return_value.__enter__.return_value = response
                    with self.assertRaisesRegex(ValueError, "too large"):
                        fetch.get(URL)
                if declared:
                    response.read.assert_not_called()
                else:
                    response.read.assert_called_once_with(2097153)

    def test_page_metadata_limits(self):
        for html in ['<meta property="og:title" content="' + 'x' * 501 + '">', '<meta property="og:title" content="Photonic">' + '<meta name="citation_author" content="Newton, Charles">' * 51]:
            with self.subTest(html=html[:60]), self.assertRaises(ValueError):
                bib.parse_page(html, URL)

    def test_author_containing_and_is_one_name(self):
        for author in ["Smith and Jones, A", "Smith\tand\tJones", "Smith&#10;AND&#10;Jones"]:
            with self.subTest(author=author):
                page = bib.parse_page('<meta property="og:title" content="Photonic"><meta name="citation_author" content="' + author + '">', URL)
                self.assertIn("author = {{" + " ".join(page["authors"][0].split()) + "}}", bib.page_entry(page, "smithndphotonic"))

    def test_per_author_length_limit(self):
        for count in [200, 201]:
            html = '<meta property="og:title" content="Photonic"><meta name="citation_author" content="' + 'x' * count + '">'
            if count == 200:
                self.assertEqual(len(bib.parse_page(html, URL)["authors"][0]), 200)
            else:
                with self.assertRaisesRegex(ValueError, "author.*200"):
                    bib.parse_page(html, URL)

    def test_single_space_and_is_one_name(self):
        page = bib.parse_page('<meta property="og:title" content="Photonic"><meta name="citation_author" content="Smith and Jones, A">', URL)
        self.assertIn("author = {{Smith and Jones, A}}", bib.page_entry(page, "smithndphotonic"))

    def test_bare_title_without_attribution_or_date_is_refused(self):
        with self.assertRaisesRegex(ValueError, "metadata"):
            bib.parse_page('<title>Just a moment...</title>', URL)

    def test_post_fetch_refusals(self):
        fetch = bib.page_fetch()
        public = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        for body, final, content_type, message in [
            (HTML, "https://evil.example/x", "text/html", "final page link refused"),
            (HTML, URL, "application/pdf", "did not return HTML"),
            ('<meta property="og:title" content="Photonic"><link rel="canonical" href="https://evil.example/x">', URL, "text/html", "canonical page link refused"),
        ]:
            with self.subTest(message=message), patch.dict(os.environ, {"READ_PAPER_HOSTS": "who.int"}), patch("socket.getaddrinfo", return_value=public), patch.object(fetch, "get", return_value=(body.encode(), final, content_type)):
                with self.assertRaisesRegex(ValueError, message):
                    bib.read_page(URL)

    def test_canonical_existing_page_is_not_appended(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "library.bib"
            original = f'@misc{{existing,\n url = {{{URL}}},\n}}\n'
            target.write_text(original)
            with patch.object(bib, "read_page", return_value=bib.parse_page(HTML, URL)), patch("builtins.print") as output:
                bib.add_page("https://www.who.int/alias", target)
            self.assertEqual(target.read_text(), original)
            output.assert_called_once_with("existing")

    def test_main_add_page_with_bib(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "custom.bib"
            with patch.object(sys, "argv", [str(SCRIPT), "add-page", URL, "--bib", str(target)]), patch.object(bib, "read_page", return_value=bib.parse_page(HTML, URL)), patch("builtins.print") as output:
                bib.main()
            self.assertIn("@online{world2024photonic,", target.read_text())
            output.assert_called_once_with("world2024photonic")

    def test_loading_fetch_writes_no_byte_code_beside_the_scripts(self):
        with tempfile.TemporaryDirectory() as directory:
            for name in ("bib.py", "fetch.py"):
                shutil.copy(SCRIPT.with_name(name), directory)
            run = subprocess.run([sys.executable, "-I", str(Path(directory) / "bib.py"), "key-page", "ftp://example.org/x"], capture_output=True, text=True)
            self.assertIn("page link refused", run.stderr)
            self.assertEqual(sorted(path.name for path in Path(directory).iterdir()), ["bib.py", "fetch.py"])

    def test_document_title_ignores_svg_body_and_later_titles(self):
        for html in [
            '<html><head><title>Photonic</title><title>Other</title></head><body><svg><title>Close</title></svg><title>Body</title></body></html>',
            '<svg><title>Close</title></svg><title>Photonic</title><svg><title>Icon</title></svg><title>Other</title>',
            '<title>Earlier</title><head><title>Photonic</title></head>',
        ]:
            with self.subTest(html=html):
                self.assertEqual(bib.parse_page(html + '<meta name="author" content="WHO">', URL)["title"], "Photonic")

    def test_json_ld_too_deep_or_with_a_huge_number_is_read_as_malformed(self):
        head = '<meta name="citation_title" content="Photonic"><meta name="citation_author" content="Smith, A">'
        for block in [
            "[" * 5000 + "]" * 5000,
            '{"a": ' * 1500 + '{"datePublished": "2021-03-04"}' + "}" * 1500,
            '{"n": ' + "9" * 5000 + ', "datePublished": "2021-03-04"}',
        ]:
            with self.subTest(block=block[:20]):
                page = bib.parse_page(head + '<script type="application/ld+json">' + block + "</script>", URL)
                self.assertEqual(page["authors"], ["Smith, A"])
                self.assertEqual(page["date"], None if block.startswith("[") else "2021-03-04")

    def test_empty_and_comma_first_names_are_skipped(self):
        for metadata in [
            '<meta name="citation_author" content=""><meta name="citation_author" content=", Charles">',
            '<meta name="author" content=" "><meta name="author" content=", Charles">',
            '<script type="application/ld+json">{"publisher":{"name":"   "}}</script>',
            '<script type="application/ld+json">{"publisher":{"name":", WHO"}}</script>',
        ]:
            with self.subTest(metadata=metadata):
                page = bib.parse_page('<meta property="og:title" content="Photonic">' + metadata, URL)
                self.assertEqual(page["authors"], [])
                self.assertEqual(bib.page_key(page), "anonndphotonic")
                self.assertNotIn("author =", bib.page_entry(page, bib.page_key(page)))

    def test_meta_author_is_corporate_without_a_comma(self):
        page = bib.parse_page('<title>Photonic</title><meta name="author" content="World Health Organization">', URL)
        self.assertTrue(page["organisation"])
        self.assertEqual(bib.page_key(page), "worldndphotonic")
        self.assertIn("author = {{World Health Organization}}", bib.page_entry(page, bib.page_key(page)))
        page = bib.parse_page('<title>Photonic</title><meta name="citation_author" content="Charles Newton">', URL)
        self.assertFalse(page["organisation"])
        self.assertEqual(bib.page_key(page), "newtonndphotonic")
        page = bib.parse_page('<title>Photonic</title><meta name="author" content="Newton, Charles">', URL)
        self.assertFalse(page["organisation"])

    def test_meta_authors_keep_individual_name_kinds(self):
        page = bib.parse_page('<title>Photonic</title><meta name="author" content="World Health Organization"><meta name="author" content="Newton, Charles">', URL)
        self.assertEqual(bib.page_key(page), "worldndphotonic")
        self.assertIn("author = {{World Health Organization} and Newton, Charles}", bib.page_entry(page, bib.page_key(page)))

    def test_invalid_dates_fall_through_every_source(self):
        sources = [
            '<meta name="citation_date" content="not a date">',
            '<meta property="article:modified_time" content="2024-99-99">',
            '<script type="application/ld+json">{"dateModified":"invalid"}</script>',
            '<script type="application/ld+json">{"datePublished":"2024-02-07"}</script>',
        ]
        for start in range(len(sources)):
            with self.subTest(start=start):
                page = bib.parse_page('<title>Photonic</title>' + ''.join(sources[start:]), URL)
                self.assertEqual(page["date"], "2024-02-07")

    def test_existing_url_matches_only_url_fields_and_normalises_the_host(self):
        for field in ["pdfurl", "otherurl", "title"]:
            with self.subTest(field=field):
                self.assertIsNone(bib.existing_page(f'@online{{wrong,\n {field} = {{{URL}}},\n}}', URL))
        self.assertIsNone(bib.existing_page(f'@online{{wrong,\n note = {{url = {{{URL}}}}},\n}}', URL))
        self.assertEqual(bib.existing_page(f'@online{{right,\n URL = {{{URL.replace("www.who.int", "WWW.WHO.INT")}}},\n}}', URL), "right")
        self.assertIsNone(bib.existing_page(f'@online{{wrong,\n url = {{{URL.upper()}}},\n}}', URL))
        self.assertEqual(bib.existing_page(f'@online{{right,\n url = "{URL}",\n}}', URL), "right")
        self.assertEqual(bib.existing_page(f'@online{{right,\n url = {{ {URL} }},\n}}', URL), "right")

    def test_bad_json_ld_escape_skips_only_that_value(self):
        html = r'''<title>Photonic</title><script type="application/ld+json">{"publisher":{"name":"Bad\q"},"dateModified":"Bad\q","dateModified":"2024-02-07","datePublished":"Bad\q","broken":}</script>'''
        page = bib.parse_page(html, URL)
        self.assertEqual(page["date"], "2024-02-07")
        self.assertEqual(page["authors"], [])

    def test_who_malformed_json_ld(self):
        page = bib.parse_page(HTML, URL)
        self.assertEqual(page, {"title": "Photonic", "authors": ["World Health Organization: WHO"],
                                "organisation": True, "date": "2024-02-07", "url": URL})
        self.assertEqual(bib.page_key(page), "world2024photonic")
        entry = bib.page_entry(page, "world2024photonic")
        self.assertIn("@online{world2024photonic,", entry)
        self.assertIn("author = {{World Health Organization: WHO}}", entry)
        self.assertIn(f"urldate = {{{datetime.date.today().isoformat()}}}", entry)

    def test_metadata_precedence(self):
        html = '''<title>Fourth</title><meta name="DC.title" content="Third">
<meta property="og:title" content="Second"><meta name="citation_title" content="First &amp; best">
<meta name="author" content="Other"><meta name="citation_author" content="Newton, Charles">
<meta name="citation_author" content="Garcia, Hector"><meta property="article:modified_time" content="2025-01-02">
<meta name="citation_date" content="2012/09/29"><link rel="canonical" href="/canonical">'''
        page = bib.parse_page(html, URL)
        self.assertEqual(page["title"], "First & best")
        self.assertEqual(page["authors"], ["Newton, Charles", "Garcia, Hector"])
        self.assertFalse(page["organisation"])
        self.assertEqual(page["date"], "2012-09-29")
        self.assertEqual(page["url"], "https://www.who.int/canonical")
        self.assertEqual(bib.page_key(page), "newton2012first")

    def test_missing_fields_and_bibtex_escaping(self):
        page = bib.parse_page('<meta property="og:title" content="Photonic &amp; 50% {care} \\input{bad}">', URL)
        entry = bib.page_entry(page, bib.page_key(page))
        self.assertNotIn("author =", entry)
        self.assertNotIn("date =", entry.replace("urldate =", ""))
        self.assertIn(r"\&", entry)
        self.assertIn(r"\%", entry)
        self.assertNotIn(r"\input", entry)
        with self.assertRaises(ValueError):
            bib.parse_page("<html>No title</html>", URL)

    def test_json_ld_graph_and_site_name(self):
        html = '<title>Photonic</title><script type="application/ld+json">{"@graph":[{"publisher":{"name":"World Health Organization"},"datePublished":"2024-02-07"}]}</script>'
        self.assertEqual(bib.parse_page(html, URL)["authors"], ["World Health Organization"])
        self.assertEqual(bib.parse_page('<title>Photonic</title><meta property="og:site_name" content="WHO">', URL)["authors"], ["WHO"])

    def test_idempotency_and_collision(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "library.bib"
            with patch.object(bib, "read_page", return_value=bib.parse_page(HTML, URL)) as read:
                with patch("builtins.print") as output:
                    bib.add_page(URL, target)
                    original = target.read_bytes()
                    bib.add_page(URL, target)
                    self.assertEqual(target.read_bytes(), original)
                    self.assertEqual(read.call_count, 1)
                    output.assert_called_with("world2024photonic")
            target.write_text("@online{world2024photonic,\n  url = {https://www.who.int/other},\n}\n")
            with patch.object(bib, "read_page", return_value=bib.parse_page(HTML, URL)), patch("builtins.print"):
                bib.add_page(URL, target)
            self.assertIn("@online{world2024photonicb,", target.read_text())

    def test_requests_and_redirects_refuse_hosts_and_private_addresses(self):
        public = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))]
        with patch.dict(os.environ, {"READ_PAPER_HOSTS": "who.int"}), patch("socket.getaddrinfo", return_value=public):
            with patch.object(bib.page_fetch().OPENER, "open") as open_request:
                for url in ["https://evil.example/x", "https://who.int.evil.example/x", "https://localhost/x", "https://127.0.0.1/x"]:
                    with self.assertRaises(ValueError):
                        bib.read_page(url)
                open_request.assert_not_called()
            request = urllib.request.Request(URL)
            with self.assertRaises(urllib.error.URLError):
                bib.page_fetch().SafeRedirects().redirect_request(request, None, 302, "Found", {}, "https://evil.example/x")
        private = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]
        with patch("socket.getaddrinfo", return_value=private):
            with self.assertRaises(ValueError):
                bib.read_page(URL)

    def test_query_refusal_fragment_stripping_and_length(self):
        self.assertEqual(bib.page_url(URL + "#claim"), URL)
        with patch.object(bib.page_fetch().OPENER, "open") as open_request:
            for url in [URL + "?claim=thesis", URL + "/" + "a" * 300]:
                with self.assertRaises(ValueError):
                    bib.read_page(url)
            open_request.assert_not_called()
        with self.assertRaises(ValueError):
            bib.parse_page('<title>Photonic</title><link rel="canonical" href="?claim=thesis">', URL)


DOI = "10.1016/j.yebeh.2020.106949"
CSL = "application/vnd.citationstyles.csl+json"
IGNORABLE_FILE = Path(__file__).with_name("DerivedCoreProperties-17.0.0-Default_Ignorable_Code_Point.txt")
SPECIALS = {"\\": r"\textbackslash{}", "{": r"\textbraceleft{}", "}": r"\textbraceright{}", "^": r"\textasciicircum{}",
            "~": r"\textasciitilde{}", "$": r"\$", "_": r"\_", "#": r"\#", "%": r"\%", "&": r"\&"}
FONT_MACROS = {
    "α": r"\ensuremath{\alpha}", "β": r"\ensuremath{\beta}", "γ": r"\ensuremath{\gamma}", "δ": r"\ensuremath{\delta}",
    "ε": r"\ensuremath{\varepsilon}", "ζ": r"\ensuremath{\zeta}", "η": r"\ensuremath{\eta}", "θ": r"\ensuremath{\theta}", "ι": r"\ensuremath{\iota}",
    "κ": r"\ensuremath{\kappa}", "λ": r"\ensuremath{\lambda}", "μ": r"\ensuremath{\mu}", "ν": r"\ensuremath{\nu}", "ξ": r"\ensuremath{\xi}",
    "π": r"\ensuremath{\pi}", "ρ": r"\ensuremath{\rho}", "ς": r"\ensuremath{\varsigma}", "σ": r"\ensuremath{\sigma}", "τ": r"\ensuremath{\tau}",
    "υ": r"\ensuremath{\upsilon}", "φ": r"\ensuremath{\varphi}", "χ": r"\ensuremath{\chi}", "ψ": r"\ensuremath{\psi}", "ω": r"\ensuremath{\omega}",
    "ϑ": r"\ensuremath{\vartheta}", "ϕ": r"\ensuremath{\phi}", "ϖ": r"\ensuremath{\varpi}", "ϱ": r"\ensuremath{\varrho}",
    "ϵ": r"\ensuremath{\epsilon}", "Γ": r"\ensuremath{\Gamma}", "Δ": r"\ensuremath{\Delta}", "Θ": r"\ensuremath{\Theta}",
    "Λ": r"\ensuremath{\Lambda}", "Ξ": r"\ensuremath{\Xi}", "Π": r"\ensuremath{\Pi}", "Σ": r"\ensuremath{\Sigma}", "Υ": r"\ensuremath{\Upsilon}",
    "Φ": r"\ensuremath{\Phi}", "Ψ": r"\ensuremath{\Psi}", "Ω": r"\ensuremath{\Omega}", "≤": r"\ensuremath{\leq}", "≥": r"\ensuremath{\geq}",
    "≠": r"\ensuremath{\neq}", "≈": r"\ensuremath{\approx}", "≃": r"\ensuremath{\simeq}", "∼": r"\ensuremath{\sim}", "≡": r"\ensuremath{\equiv}",
    "≪": r"\ensuremath{\ll}", "≫": r"\ensuremath{\gg}", "∝": r"\ensuremath{\propto}", "∞": r"\ensuremath{\infty}", "∂": r"\ensuremath{\partial}",
    "∇": r"\ensuremath{\nabla}", "∈": r"\ensuremath{\in}", "↔": r"\ensuremath{\leftrightarrow}", "⇒": r"\ensuremath{\Rightarrow}",
    "⇔": r"\ensuremath{\Leftrightarrow}", "∓": r"\ensuremath{\mp}", "⋅": r"\ensuremath{\cdot}", "∗": r"\ensuremath{\ast}", "−": r"\ensuremath{-}",
    "′": r"\ensuremath{\prime}", "″": r"\ensuremath{\prime\prime}", "‴": r"\ensuremath{\prime\prime\prime}", "⁰": r"\textsuperscript{0}",
    "⁴": r"\textsuperscript{4}", "⁵": r"\textsuperscript{5}", "⁶": r"\textsuperscript{6}", "⁷": r"\textsuperscript{7}", "⁸": r"\textsuperscript{8}",
    "⁹": r"\textsuperscript{9}", "⁺": r"\textsuperscript{+}", "⁻": r"\textsuperscript{\ensuremath{-}}", "⁽": r"\textsuperscript{(}",
    "⁾": r"\textsuperscript{)}", "ⁿ": r"\textsuperscript{n}", "ⁱ": r"\textsuperscript{i}", "₀": r"\textsubscript{0}", "₁": r"\textsubscript{1}",
    "₂": r"\textsubscript{2}", "₃": r"\textsubscript{3}", "₄": r"\textsubscript{4}", "₅": r"\textsubscript{5}", "₆": r"\textsubscript{6}",
    "₇": r"\textsubscript{7}", "₈": r"\textsubscript{8}", "₉": r"\textsubscript{9}", "₊": r"\textsubscript{+}", "₋": r"\textsubscript{\ensuremath{-}}",
    "₍": r"\textsubscript{(}", "₎": r"\textsubscript{)}",
}


def work(title="The global burden of photonic report", journal="Photonic &amp; Behavior", family="Singh", pages="106949", **extra):
    record = {"type": "journal-article", "author": [{"family": family, "given": "Gagandeep"}], "issued": {"date-parts": [[2020, 4]]},
              "title": title, "container-title": journal, "page": pages, "volume": "105", "DOI": DOI.upper(),
              "URL": f"http://dx.doi.org/{DOI}", "ISSN": ["1525-5050"]}
    record.update(extra)
    return record


def serve(record):
    return lambda url, accept: json.dumps(record)


def fields(entry):
    return next(bib.entries(entry))[1]


def default_ignorable():
    points = set()
    for line in IGNORABLE_FILE.read_text(encoding="utf-8").splitlines():
        m = re.match(r"([0-9A-F]{4,6})(?:\.\.([0-9A-F]{4,6}))?\s*;\s*Default_Ignorable_Code_Point\b", line)
        if m:
            points.update(range(int(m.group(1), 16), int(m.group(2) or m.group(1), 16) + 1))
    return points


TITLE_SHAPES = ['"Foo, bar"', '"Foo {x} bar"', r"{Foo \{bar}}", "{Foo} # {bar}", r"{x\}"]


class DoiTests(unittest.TestCase):
    def setUp(self):
        self.fetch = bib.page_fetch()
        self.hosts = patch.dict(os.environ, {"READ_PAPER_HOSTS": "doi.org,crossref.org,data.crosscite.org"})
        self.hosts.start()
        self.addCleanup(self.hosts.stop)
        dns = patch("socket.getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", 443))])
        dns.start()
        self.addCleanup(dns.stop)

    def redirect_response(self, target, seen):
        def respond(request, data=None, timeout=None):
            seen.append(request.full_url)
            headers = Message()
            if request.host == "doi.org":
                headers["Location"] = target
                response = urllib.response.addinfourl(io.BytesIO(b""), headers, request.full_url, 302)
                response.msg = "Found"
            else:
                csl = {"author": [{"family": "Example"}], "issued": {"date-parts": [[2024]]}, "title": "Test record"}
                response = urllib.response.addinfourl(io.BytesIO(json.dumps(csl).encode()), headers, request.full_url, 200)
                response.msg = "OK"
            return response
        return respond

    def test_key_and_add_follow_allowed_registry_redirects(self):
        for target in ["https://api.crossref.org/record", "https://data.crosscite.org/record"]:
            for command in ["key", "add"]:
                with self.subTest(target=target, command=command), tempfile.TemporaryDirectory() as directory:
                    seen = []
                    target_bib = Path(directory) / "library.bib"
                    argv = ["bib.py", command, "10.1000/test", "--bib", str(target_bib)]
                    with patch.object(bib.sys, "argv", argv), patch.object(self.fetch.OPENER, "_open", side_effect=self.redirect_response(target, seen)), patch("builtins.print") as output:
                        bib.main()
                    output.assert_called_with("example2024test")
                    self.assertEqual(seen, ["https://doi.org/10.1000/test", target])
                    self.assertEqual(target_bib.exists(), command == "add")

    def test_key_and_add_refuse_off_list_redirect_without_request_or_write(self):
        for command in ["key", "add"]:
            with self.subTest(command=command), tempfile.TemporaryDirectory() as directory:
                seen = []
                target = Path(directory) / "library.bib"
                target.write_text("% preserved\n")
                with patch.object(bib.sys, "argv", ["bib.py", command, "10.1000/test", "--bib", str(target)]), \
                        patch.object(self.fetch.OPENER, "_open", side_effect=self.redirect_response("https://off-list.example/record", seen)):
                    with self.assertRaisesRegex(urllib.error.URLError, "redirect to https://off-list.example/record refused"):
                        bib.main()
                self.assertEqual(seen, ["https://doi.org/10.1000/test"])
                self.assertEqual(target.read_text(), "% preserved\n")

    def test_add_builds_the_entry_from_the_csl_record_alone(self):
        accepts = []

        def get(url, accept):
            accepts.append(accept)
            return serve(work())(url, accept)

        target, output = self.add_record(get)
        output.assert_called_once_with("singh2020global")
        self.assertEqual(accepts, [CSL])
        self.assertEqual(target.read_text(), "@article{singh2020global,\n  author = {Singh, Gagandeep},\n  title = {The global burden of photonic report},\n"
                                             "  journal = {Photonic \\& Behavior},\n  year = {2020},\n  month = {4},\n  volume = {105},\n"
                                             "  pages = {106949},\n  doi = {10.1016/j.yebeh.2020.106949},\n  issn = {1525-5050},\n}\n")

    def test_add_maps_each_registry_record(self):
        cases = [
            ({"type": "journal-article", "author": [{"given": "Charles R", "family": "Newton"}, {"given": "Hector H", "family": "Garcia"}],
              "issued": {"date-parts": [[2012, 9]]}, "title": "Photonic in poor regions of the world", "container-title": "The Lancet",
              "volume": "380", "issue": "9848", "page": "1193-1201", "publisher": "Elsevier BV", "DOI": "10.1016/s0140-6736(12)61381-6",
              "URL": "http://dx.doi.org/10.1016/S0140-6736(12)61381-6", "ISSN": ["0140-6736"]},
             "@article{newton2012photonic,\n  author = {Newton, Charles R and Garcia, Hector H},\n  title = {Photonic in poor regions of the world},\n"
             "  journal = {The Lancet},\n  year = {2012},\n  month = {9},\n  volume = {380},\n  number = {9848},\n  pages = {1193--1201},\n"
             "  doi = {10.1016/s0140-6736(12)61381-6},\n  issn = {0140-6736},\n}"),
            ({"type": "article", "author": [{"family": "Vaswani", "given": "Ashish"}, {"family": "Gomez", "given": "Aidan N."}],
              "issued": {"date-parts": [[2017]]}, "DOI": "10.48550/ARXIV.1706.03762", "publisher": "arXiv", "title": "Attention Is All You Need",
              "URL": "https://arxiv.org/abs/1706.03762", "abstract": "a &#123; b"},
             "@misc{vaswani2017attention,\n  author = {Vaswani, Ashish and Gomez, Aidan N.},\n  title = {Attention Is All You Need},\n  year = {2017},\n"
             "  doi = {10.48550/arxiv.1706.03762},\n  eprinttype = {arxiv},\n  eprint = {1706.03762},\n  url = {https://arxiv.org/abs/1706.03762},\n}"),
            ({"type": "article-journal", "author": [{"family": "Zoppi", "given": "Mariella"}], "issued": {"date-parts": [[2010]]},
              "container-title": "Lettera internazionale : rivista trimestrale europea", "DOI": "10.1400/149469", "ISSN": "15922898", "issue": "105",
              "publisher": "CRIC - Coordinamento Riviste Italiane di Cultura", "publisher-place": "IT", "title": "Paesaggio : sostantivo femminile",
              "URL": "https://doi.org/10.1400/149469"},
             "@article{zoppi2010paesaggio,\n  author = {Zoppi, Mariella},\n  title = {Paesaggio : sostantivo femminile},\n"
             "  journal = {Lettera internazionale : rivista trimestrale europea},\n  address = {IT},\n  year = {2010},\n  number = {105},\n"
             "  doi = {10.1400/149469},\n  issn = {15922898},\n}"),
            ({"DOI": "10.11501/3140078", "URL": "https://doi.org/10.11501/3140078", "title": "領域・空間情報を表現するグラフ構造を用いた類似画像検索",
              "author": [{"given": "北本, 朝展"}], "publisher": "東京大学", "issued": {"date-parts": [[1997, 3, 28]]}},
             "@misc{anon1997,\n  author = {{北本, 朝展}},\n  title = {領域・空間情報を表現するグラフ構造を用いた類似画像検索},\n  year = {1997},\n  month = {3},\n"
             "  doi = {10.11501/3140078},\n}"),
            ({"DOI": "10.14989/108276", "URL": "https://doi.org/10.14989/108276", "language": "en", "title": "WIRSHATO: THE GOURD-SMASHING CEREMONY",
              "author": [{"given": "Abdulnassir", "family": "ABDULMUHEIMEN"}], "publisher": "The Research Committee for African Area Studies, Kyoto University",
              "issued": {"date-parts": [[2010, 3]]}, "volume": "41", "number": "2", "page": "149-151", "container-title": "African Study Monographs. Supplementary Issue."},
             "@article{abdulmuheimen2010wirshato,\n  author = {ABDULMUHEIMEN, Abdulnassir},\n  title = {WIRSHATO: THE GOURD-SMASHING CEREMONY},\n"
             "  journal = {African Study Monographs. Supplementary Issue.},\n  year = {2010},\n  month = {3},\n  volume = {41},\n  number = {2},\n"
             "  pages = {149--151},\n  doi = {10.14989/108276},\n}"),
            ({"type": "dataset", "author": [{"family": "TOTAL översättningsbyrå"}], "issued": {"date-parts": [[2026, 11]]}, "publisher": "Zenodo",
              "title": "Swedish Translation & Terminology – TOTAL Översättningsbyrå", "DOI": "10.5281/ZENODO.23759752",
              "URL": "https://zenodo.org/doi/10.5281/zenodo.23759752"},
             "@misc{totaloversattningsbyra2026swedish,\n  author = {{TOTAL översättningsbyrå}},\n  title = {Swedish Translation \\& Terminology – TOTAL Översättningsbyrå},\n"
             "  year = {2026},\n  month = {11},\n  doi = {10.5281/zenodo.23759752},\n  url = {https://zenodo.org/doi/10.5281/zenodo.23759752},\n}"),
            ({"type": "book-chapter", "author": [{"family": "Ngugi", "given": "Anthony K."}], "editor": [{"literal": "World Health Organization"}],
              "issued": {"date-parts": [["2019", "13"]]}, "title": "Photonic", "container-title": "Neurology &lt;i&gt;in&lt;/i&gt; Africa",
              "publisher": "Springer", "publisher-place": "Cham", "page": "10–20", "ISBN": ["978-3-030-00000-0", "x"], "DOI": "10.1007/X"},
             "@incollection{ngugi2019photonic,\n  author = {Ngugi, Anthony K.},\n  editor = {{World Health Organization}},\n  title = {Photonic},\n"
             "  booktitle = {Neurology \\textit{in} Africa},\n  publisher = {Springer},\n  address = {Cham},\n  year = {2019},\n  pages = {10--20},\n"
             "  doi = {10.1007/x},\n  isbn = {978-3-030-00000-0},\n}"),
        ]
        for record, expected in cases:
            with self.subTest(expected=expected.split(",")[0]):
                key = bib.make_key(record)
                self.assertEqual(bib.bibtex(record, record["DOI"], key), expected)

    def test_names_keep_their_structure(self):
        cases = [
            ({"family": "Beethoven", "non-dropping-particle": "van", "given": "Ludwig"}, "van Beethoven, Ludwig"),
            ({"family": "King", "given": "Martin Luther", "suffix": "Jr."}, "King, Jr., Martin Luther"),
            ({"family": "Smith and Jones", "given": "A"}, "{Smith and Jones}, A"),
            ({"family": "Smith, Jones", "given": "A, B"}, "{Smith, Jones}, {A, B}"),
            ({"family": "AND"}, "{AND}"),
            ({"family": "others"}, "{others{}}"),
            ({"literal": "Others"}, "{Others{}}"),
            ({"given": "OTHERS"}, "{OTHERS{}}"),
            ({"family": "others", "given": "Ann"}, "others, Ann"),
            ({"family": "Smith, X", "given": "J.", "suffix": "Jr"}, "{Smith, X}, J. Jr"),
            ({"family": "Smith", "given": "J.", "suffix": "Jr, III"}, "Smith, {J. Jr, III}"),
            ({"family": "Smith", "given": "J, K", "suffix": "Jr"}, "Smith, {J, K Jr}"),
            ({"family": "​", "given": "y"}, "{y}"),
            ({"family": "Gates", "suffix": "III"}, "{Gates III}"),
            ({"family": "World Health Organization"}, "{World Health Organization}"),
            ({"literal": "WHO } and { x"}, r"{WHO \textbraceright{} and \textbraceleft{} x}"),
            ({"family": "M&#252;ller", "given": "&lt;i&gt;Hans&lt;/i&gt;"}, "Müller, Hans"),
            ({"family": "", "given": ""}, ""),
        ]
        for entry, expected in cases:
            with self.subTest(entry=entry):
                self.assertEqual(bib.person(entry), expected)
                bib.check("author", expected or "x")

    def test_name_parts_never_read_as_biber_extended_names(self):
        extended = re.compile(r"(?:family|given|prefix|suffix)\s*=")
        record = {**work(), "author": [{"family": "Smith", "given": "given=John"}, {"family": "", "given": ""}, {"literal": "World family = x"}], "editor": [{"family": "a=b"}]}
        written = fields(bib.bibtex(record, DOI, "k"))
        self.assertEqual((written["author"], written["editor"]), ("Smith, given{=}John and {World family {=} x}", "{a{=}b}"))
        page = bib.parse_page('<title>Photonic</title><meta name="citation_author" content="Smith, given=John">'
                              '<meta name="citation_author" content="prefix=van Doe">', URL)
        written_page = fields(bib.page_entry(page, "k"))["author"]
        self.assertEqual(written_page, "Smith, given{=}John and prefix{=}van Doe")
        for value in [written["author"], written["editor"], written_page]:
            with self.subTest(value=value):
                self.assertIsNone(extended.search(value))
                bib.check("author", value)

    def add_record(self, get, bib_text=None):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        target = Path(directory.name) / "library.bib"
        if bib_text is not None:
            target.write_text(bib_text)
        with patch.object(bib, "get", side_effect=get), \
                patch.object(bib.sys, "argv", ["bib.py", "add", DOI, "--bib", str(target)]), patch("builtins.print") as output:
            bib.main()
        return target, output

    def assert_refused(self, get, message):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        target = Path(directory.name) / "library.bib"
        with patch.object(bib, "get", side_effect=get), \
                patch.object(bib.sys, "argv", ["bib.py", "add", DOI, "--bib", str(target)]), patch("builtins.print") as output:
            with self.assertRaisesRegex(SystemExit, message):
                bib.main()
        output.assert_not_called()
        self.assertFalse(target.exists())

    def test_add_writes_record_tex_as_plain_text(self):
        cases = [
            ("x^&#64;^5ctypeout{EXEC-CARET}y", r"x\textasciicircum{}@\textasciicircum{}5ctypeout\textbraceleft{}EXEC-CARET\textbraceright{}y"),
            (r"A \i&#110;put{marker} B", r"A \textbackslash{}input\textbraceleft{}marker\textbraceright{} B"),
            (r"x\<i>typeout{EXEC-BSTAG}y", r"x\textbackslash{}typeout\textbraceleft{}EXEC-BSTAG\textbraceright{}y"),
            (r"\c&#97;tcode", r"\textbackslash{}catcode"),
            (r"\i&#109;mediate\o&#112;enout1=v.txt", r"\textbackslash{}immediate\textbackslash{}openout1=v.txt"),
            ("x^&#x200B;^5c y^&#xFFFD;^5c z^<i>^5c w^&lt;b&gt;^5c", r"x\textasciicircum{}\textasciicircum{}5c y\textasciicircum{}\textasciicircum{}5c "
             r"z\textasciicircum{}\textasciicircum{}5c w\textasciicircum{}\textasciicircum{}5c"),
            (r"\<i>input \i&#110;put", r"\textbackslash{}input \textbackslash{}input"),
        ]
        for title, expected in cases:
            with self.subTest(title=title):
                target, output = self.add_record(serve(work(title, "Seizure")))
                output.assert_called_once()
                value = fields(target.read_text())["title"]
                self.assertEqual(value, expected)
                bib.check("title", value)

    def test_add_escapes_tex_specials_and_strips_hidden_characters(self):
        cases = [
            ("legacy entity with no semicolon", "x &copy y and AT&T", r"x \&copy y and AT\&T"),
            ("unknown entity", "&notit; and &copyright;", r"\&notit; and \&copyright;"),
            ("&#36;", "Cost &#36;5", r"Cost \$5"),
            ("&#95;", "a&#95;b", r"a\_b"),
            ("&#94;", "x&#94;2", r"x\textasciicircum{}2"),
            ("&#126;", "p&#126;q", r"p\textasciitilde{}q"),
            ("&#92;", "ends &#92;", r"ends \textbackslash{}"),
            ("&#35;", "No&#35;1", r"No\#1"),
            ("&#64;", "user&#64;host", "user@host"),
            ("raw specials", "50% of #1 & $2 a_b ~c ^d", r"50\% of \#1 \& \$2 a\_b \textasciitilde{}c \textasciicircum{}d"),
            ("&#x200B;", "zero&#x200B;width", "zerowidth"),
            ("&#x202E;", "right&#x202E;to left", "rightto left"),
            ("&#0;", "nul&#0;byte", "nulbyte"),
            ("&#x3164;", "a&#x3164;b&#x34F;c&#xFE0F;d&#xE0100;e&#x2800;f", "abcdef"),
            ("raw hidden", "a​b‮c�dㅤe⠀f", "abcdef"),
            ("out-of-range entities", "a&#1234567890;b&#x110000;c&#xD800;d", "abcd"),
            ("entity too long to decode", "a&#123456789012345;b&#" + "9" * 5000 + ";c", r"a\&\#123456789012345;b\&\#" + "9" * 5000 + ";c"),
            ("&amp;amp;", "A &amp;amp; B", r"A \& B"),
            ("three rounds at most", "a &amp;amp;lt; b &amp;amp;amp;lt; c", r"a < b \&lt; c"),
            ("literal \\&", r"R \& D", r"R \textbackslash{}\& D"),
            ("literal \\\\&", r"a \\& b", r"a \textbackslash{}\textbackslash{}\& b"),
            ("&#92;&#92;&amp;", "a &#92;&#92;&amp; b", r"a \textbackslash{}\textbackslash{}\& b"),
            ("literal \\\\%", r"a \\% b", r"a \textbackslash{}\textbackslash{}\% b"),
            ("literal \\\\\\\\#", r"a \\\\# b", r"a \textbackslash{}\textbackslash{}\textbackslash{}\textbackslash{}\# b"),
            ("record maths prints literally", "$x^2$ growth &amp; decay", r"\$x\textasciicircum{}2\$ growth \& decay"),
            ("braces", "a&#125;, note = &#123;INJECTED &lbrace;x&rcub; {DNA}", r"a\textbraceright{}, note = \textbraceleft{}INJECTED \textbraceleft{}x\textbraceright{} \textbraceleft{}DNA\textbraceright{}"),
            ("whitespace", "a\nb c\t d e", "a b c d e"),
            ("NFC", "Cafe\u0301 Mu\u0308ller", "Caf\u00e9 M\u00fcller"),
            ("NFC after hidden removal", "e&#x200B;&#x301; e&#x301;", "\u00e9 \u00e9"),
            ("NFC across dropped tags", "e<span>&#x301;x e<i>&#x301;y", "\u00e9x \u00e9y"),
            ("hidden characters inside a tag", "a<i&#x200B;>b</i&#xFE0F;> <&#x200B;scp>c", r"a\textit{b} c"),
            ("thirty combining marks", "a" + "&#x316;&#x301;" * 15, unicodedata.normalize("NFC", "a" + "\u0316\u0301" * 15)),
            ("markup", "&lt;i&gt;P&lt;/i&gt; H&lt;sub&gt;2&lt;/sub&gt;O m&lt;sup&gt;2&lt;/sup&gt; a &lt; b", r"\textit{P} H\textsubscript{2}O m\textsuperscript{2} a < b"),
            ("markup names", "<jats:italic>E</jats:italic> <I>P</I> <EM>Q</EM> <b>B</b> <mml:STRONG>S</mml:STRONG> <bold>T</bold> <scp>HIV</scp> <jats:sub>2</jats:sub>",
             r"\textit{E} \textit{P} \textit{Q} \textbf{B} \textbf{S} \textbf{T} HIV \textsubscript{2}"),
            ("other tags", "a<br/>b<i/>c</i> <span class=\"x\">d</span> <mml:math><mml:mi>x</mml:mi></mml:math> &lt;Europe&gt;", "abc d x"),
            ("unclosed tag", "<i>a</i", "a</i"),
            ("crossed tags", "<i>a<b>c</i></b>", r"a\textbf{c}"),
            ("stray close", "a</i>b<sup>c</sub>d", "abcd"),
            ("comment", "<i>Epi</i> <!-- c <i>x</i> --> y", r"\textit{Epi} y"),
            ("CDATA section", "a <![CDATA[ y <b> ]]> b", "a b"),
            ("declaration", "a <!DOCTYPE html> b", "a b"),
            ("processing instruction", "a <?pi x > y?> b", "a b"),
            ("double-quoted attribute", '<span title="a>...">x</span>', "x"),
            ("single-quoted attribute", "<i title='a>b'>y</i>", r"\textit{y}"),
            ("unclosed forms", "a <!-- b <?c <![CDATA[ d <!e", "a <!-- b <?c <![CDATA[ d <!e"),
        ]
        for name, title, expected in cases:
            with self.subTest(name=name):
                target, output = self.add_record(serve(work(title, "Seizure")))
                self.assertEqual(len([call for call in output.call_args_list if "file" not in call.kwargs]), 1)
                text = target.read_text()
                self.assertEqual(fields(text)["title"], expected)
                self.assertFalse([char for char in text if bib.unicodedata.category(char).startswith("C") and char != "\n"])

    def test_add_refuses_long_runs_of_combining_marks(self):
        self.assert_refused(serve(work("a" + "\u0316\u0301" * 15 + "\u0316")), "more than 30 combining marks")
        for title in ["e" + ("\u0301" * 20 + "<i></i>") * 5, "e" + "\u0301" * 20 + "<b>" + "\u0301" * 11 + "</b>", "e" + "\u0301" * 16 + "<!-- x -->" + "\u0301" * 15]:
            with self.subTest(title=title.encode("unicode_escape")[:40]):
                self.assert_refused(serve(work(title)), "more than 30 combining marks")
        self.assertEqual(bib.tex("e" + "\u0301" * 15 + "<i>" + "\u0301" * 15 + "</i>"), "\u00e9" + "\u0301" * 14 + "\\textit{" + "\u0301" * 15 + "}")
        started = time.perf_counter()
        with self.assertRaisesRegex(SystemExit, "more than 30 combining marks"):
            bib.tex("a" + "\u0316\u0301" * 100000)
        self.assertLess(time.perf_counter() - started, 1)
        self.assertEqual(bib.tex(("a" + "\u0301" * 30 + " ") * 1000), unicodedata.normalize("NFC", ("a" + "\u0301" * 30 + " ") * 1000).strip())

    def test_add_escapes_specials_in_every_text_field(self):
        hostile = "A&B 5% x_y"
        escaped = r"A\&B 5\% x\_y"
        common = {"author": [{"family": hostile, "given": hostile, "suffix": hostile}], "editor": [{"literal": hostile}], "title": hostile,
                  "container-title": hostile, "collection-title": hostile, "edition": hostile, "publisher": hostile, "publisher-place": hostile,
                  "volume": hostile, "issue": hostile, "page": hostile, "ISBN": [hostile], "ISSN": hostile, "issued": {"date-parts": [[2020, 2]]},
                  "DOI": "10.1/x", "URL": "https://DX.DOI.ORG/10.1/X"}
        cases = [("journal-article", "article", ["journal"]), ("article-journal", "article", ["journal"]), ("article-magazine", "article", ["journal"]),
                 ("article-newspaper", "article", ["journal"]), ("paper-conference", "inproceedings", ["booktitle", "publisher"]),
                 ("proceedings-article", "inproceedings", ["booktitle", "publisher"]), ("chapter", "incollection", ["booktitle", "publisher"]),
                 ("book-chapter", "incollection", ["booktitle", "publisher"]), ("book-section", "incollection", ["booktitle", "publisher"]),
                 ("book-part", "incollection", ["booktitle", "publisher"]), ("reference-entry", "incollection", ["booktitle", "publisher"]),
                 ("book", "book", ["publisher"]), ("monograph", "book", ["publisher"]), ("edited-book", "book", ["publisher"]),
                 ("reference-book", "book", ["publisher"]), ("thesis", "phdthesis", ["school"]), ("dissertation", "phdthesis", ["school"]),
                 ("report", "techreport", ["institution"]), ("proceedings", "proceedings", ["publisher"]), ("dataset", "misc", []),
                 ("posted-content", "misc", []), ("article", "misc", [])]
        for csl_type, kind, routed in cases:
            with self.subTest(csl_type=csl_type):
                entry = bib.bibtex({**common, "type": csl_type}, "10.1/x", "k")
                self.assertTrue(entry.startswith(f"@{kind}{{k,\n"))
                written = fields(entry)
                expected = {"author": f"{escaped}, {escaped}, {escaped}", "editor": "{" + escaped + "}", "year": "2020", "month": "2", "doi": "10.1/x",
                            **{field: escaped for field in ["title", "series", "edition", "address", "volume", "number", "pages", "isbn", "issn"] + routed}}
                self.assertEqual(written, expected)

    def test_backstop_names_each_field_it_refuses(self):
        cases = [("author", {"author": [{"family": "a}b"}]}), ("editor", {"editor": [{"family": "a}b"}]}), ("title", {"title": "a}b"}),
                 ("journal", {"container-title": "a}b"}), ("booktitle", {"type": "chapter", "container-title": "a}b"}),
                 ("series", {"collection-title": "a}b"}), ("edition", {"edition": "a}b"}), ("publisher", {"type": "book", "publisher": "a}b"}),
                 ("school", {"type": "thesis", "publisher": "a}b"}), ("institution", {"type": "report", "publisher": "a}b"}),
                 ("address", {"publisher-place": "a}b"}), ("volume", {"volume": "a}b"}), ("number", {"issue": "a}b"}), ("pages", {"page": "a}b"}),
                 ("isbn", {"ISBN": "a}b"}), ("issn", {"ISSN": "a}b"})]
        with patch.object(bib, "escape", side_effect=lambda value: value):
            for field, values in cases:
                with self.subTest(field=field):
                    self.assert_refused(serve({**work("Clean", "Journal"), **values}), f"its {field} field fails the TeX check")
        with patch.object(bib, "verbatim", side_effect=lambda field, value: bib.visible(bib.decode(value)).strip()):
            for field, values in [("doi", {"DOI": "10.1/a}b"}), ("url", {"URL": "https://e.org/a}b"})]:
                with self.subTest(field=field):
                    self.assert_refused(serve({**work("Clean", "Journal"), **values}), f"its {field} field fails the TeX check")
        for field in ["eprint", "url"]:
            with self.subTest(field=field), self.assertRaisesRegex(SystemExit, f"its {field} field fails the TeX check"):
                bib.check(field, "a b")
        with patch.object(bib, "ascii_word", return_value="a}b"), self.assertRaisesRegex(SystemExit, "refusing the citation key"):
            bib.make_key(work())

    def test_add_escapes_braces_in_every_field(self):
        target, output = self.add_record(serve(work("Clean title", "Seizure&#125;, note = &#123;X")))
        output.assert_called_once_with("singh2020clean")
        written = fields(target.read_text())
        self.assertEqual(written["journal"], r"Seizure\textbraceright{}, note = \textbraceleft{}X")
        self.assertEqual(set(written), {"author", "title", "journal", "year", "month", "volume", "pages", "doi", "issn"})

    def test_add_names_unassigned_code_points_it_removes(self):
        point = next(p for p in range(0x0370, 0x0400) if unicodedata.category(chr(p)) == "Cn")
        with tempfile.TemporaryDirectory() as directory, patch.object(bib, "get", side_effect=serve(work(f"a{chr(point)}b&#x{point:X};c", "Seizure"))), \
                patch.object(bib, "UNASSIGNED", set()), patch("sys.stdout", new_callable=io.StringIO), patch("sys.stderr", new_callable=io.StringIO) as errors:
            target = Path(directory) / "library.bib"
            bib.add(DOI, target)
            self.assertEqual(fields(target.read_text())["title"], "abc")
        self.assertEqual(errors.getvalue(), f"bib.py: removed U+{point:04X}, unassigned in Unicode {unicodedata.unidata_version}\n")
        points = [p for p in range(0x0378, 0x10000) if unicodedata.category(chr(p)) == "Cn" and p not in default_ignorable()][:25]
        with patch.object(bib, "UNASSIGNED", set()), patch("sys.stderr", new_callable=io.StringIO) as errors:
            self.assertEqual(bib.tex("x" + "".join(map(chr, points)) * 3000 + "y"), "xy")
            bib.tex("".join(map(chr, points)))
        self.assertEqual(errors.getvalue(), f"bib.py: removed {', '.join(f'U+{p:04X}' for p in points[:20])} and 5 more, unassigned in Unicode {unicodedata.unidata_version}\n")

    def test_unclosed_markup_is_linear(self):
        for title in ["<!--" * 50000, "<![CDATA[" * 30000, "<?" * 50000, "<!" * 25000, '<a b="' * 25000, "<a b='" * 25000,
                      '<a b="' + "<a " * 25000, "<a b='<a c=\"" * 12500, "<a " + "b" * 200000]:
            with self.subTest(title=title[:12]):
                started = time.perf_counter()
                self.assertEqual(list(bib.tags(title)), [])
                self.assertLess(time.perf_counter() - started, 1)

    def test_deep_markup_is_linear_and_capped(self):
        for title, expected in [
            ("<i>" * 10000 + "x" + "</i>" * 10000, "\\textit{" * bib.DEPTH + "x" + "}" * bib.DEPTH),
            ("<i><b>" * 5000 + "x" + "</b></i>" * 5000, "\\textit{\\textbf{" * (bib.DEPTH // 2) + "x" + "}}" * (bib.DEPTH // 2)),
            ("<i>" * 10000 + "x", "x"),
            ("</i>" * 10000 + "x" + "<sup/>" * 10000, "x"),
        ]:
            with self.subTest(title=title[:12]):
                started = time.perf_counter()
                value = bib.tex(title)
                self.assertLess(time.perf_counter() - started, 1)
                self.assertEqual(value, expected)
                bib.check("title", value)

    def test_verbatim_fields_decode_entities_and_strip_hidden_characters_only(self):
        record = work(DOI="10.1/X&sect=1&amp;y​%#~^$_", URL="http://example.org/p?id=3&region=2&sect=1&amp;x=1&lt;‮&#xFFFD;#f%20")
        target, output = self.add_record(serve(record))
        output.assert_called_once()
        written = fields(target.read_text())
        self.assertEqual(written["doi"], "10.1/x&sect=1&y%#~^$_")
        self.assertEqual(written["url"], "http://example.org/p?id=3&region=2&sect=1&x=1<#f%20")
        target, _ = self.add_record(serve(work(DOI="10.48550/arXiv.2001.1&region=2&amp;x﻿")))
        written = fields(target.read_text())
        self.assertEqual((written["doi"], written["eprinttype"], written["eprint"]), ("10.48550/arxiv.2001.1&region=2&x", "arxiv", "2001.1&region=2&x"))
        target, _ = self.add_record(serve(work(DOI=" \t10.1/Spaced&#32;\n", URL="  https://example.org/p ")))
        written = fields(target.read_text())
        self.assertEqual((written["doi"], written["url"]), ("10.1/spaced", "https://example.org/p"))

    def test_verbatim_fields_refuse_backslashes_braces_and_spaces(self):
        for field, value in [("DOI", "10.1/a\\b"), ("DOI", "10.1/a{b"), ("DOI", "10.1/a}b"), ("DOI", "10.1/a b"), ("DOI", "10.1/a&#92;b"),
                             ("DOI", "10.1/a&#123;b"), ("DOI", "10.1/a&amp;#125;b"), ("DOI", "10.1/a&#9;b"), ("URL", "https://e.org/a b"),
                             ("URL", "https://e.org/a&#x5C;b"), ("DOI", "10.48550/arXiv.1{2"), ("URL", "https://e.org/a b")]:
            with self.subTest(field=field, value=value):
                self.assert_refused(serve(work(**{field: value})), f"its {field.lower()} holds")
                with self.assertRaises(SystemExit):
                    bib.verbatim(field.lower(), value)

    def test_backstop_refuses_unsafe_output(self):
        for value in [r"\input{x}", "^^5c", "a}", r"\}", "{a", r"\textbf", r"\textit{a", r"\\", "$x$", r"x\textbackslashy", "a%b", "a#b", "a&b",
                      "a_b", "a~b", "a^b", r"\textbackslash{}}", "a‮b", "aㅤb", "a\nb", r"\begin{x}", r"\csname x\endcsname",
                      "x^^5ctypeout{EXEC-CARET}y", r"A \input{marker} B", r"x\typeout{EXEC-BSTAG}y", r"\catcode", r"\immediate\openout1=v.txt"]:
            with self.subTest(value=value), self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                bib.check("title", value)
        for value in ["10.1/a b", "10.1/a\\b", "10.1/{", "10.1/​"]:
            with self.subTest(value=value), self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                bib.check("doi", value)
        bib.check("title", r"\textit{a \textbf{b}} \& \$ \_ \# \% \textbackslash{}\textbraceleft{}\textbraceright{}\textasciicircum{}\textasciitilde{} \textsubscript{2}\textsuperscript{3}")
        bib.check("doi", "10.1/x&y%z#~^$_")

    def test_backstop_accepts_each_macro_the_escape_writes(self):
        for value in list(bib.ESCAPE.values()) + [f"\\{name}{{x}}" for name in bib.MARKUP.values()]:
            with self.subTest(value=value):
                bib.check("title", value)
        with self.assertRaisesRegex(SystemExit, "fails the TeX check"):
            bib.check("title", r"a\textbar{}b")
        with patch.dict(bib.ESCAPE, {"|": r"\textbar{}"}):
            value = bib.tex("a|b <i>c</i>")
            self.assertEqual(value, r"a\textbar{}b \textit{c}")
            bib.check("title", value)
        for char in [chr(p) for p in range(0x21, 0x7F)] + [" ", "\t", "\u00a0", "\u2003", "\u3000"]:
            value = f"10.1/a{char}b"
            with self.subTest(char=char):
                refused = []
                for read in [lambda: bib.verbatim("doi", value), lambda: bib.check("doi", value)]:
                    try:
                        read()
                        refused.append(False)
                    except SystemExit:
                        refused.append(True)
                self.assertEqual(refused[0], refused[1])
                self.assertEqual(refused[0], char in "\\{}" or char.isspace())

    def test_add_never_reads_fields_it_does_not_write(self):
        point = next(p for p in range(0x0370, 0x0400) if unicodedata.category(chr(p)) == "Cn")
        record = work(abstract="a" + "\u0301" * 100 + chr(point) + "&#x202E;\\input{x}")
        with patch.object(bib, "UNASSIGNED", set()), patch("sys.stderr", new_callable=io.StringIO) as errors:
            target, output = self.add_record(serve(record))
        output.assert_called_once_with("singh2020global")
        self.assertEqual(errors.getvalue(), "")
        self.assertNotIn("abstract", fields(target.read_text()))

    def test_backstop_guards_every_written_field(self):
        with patch.object(bib, "escape", side_effect=lambda value: value):
            self.assert_refused(serve(work("Clean title", "Seizure } x")), "its journal field fails the TeX check")
            self.assert_refused(serve(work("Clean title", "Seizure", family="O}Neil")), "its author field fails the TeX check")
            with tempfile.TemporaryDirectory() as directory:
                target = Path(directory) / "library.bib"
                page = bib.parse_page('<meta property="og:title" content="x}, note = {INJECTED">', URL)
                with patch.object(bib, "read_page", return_value=page), patch("builtins.print") as output:
                    with self.assertRaisesRegex(SystemExit, "its title field fails the TeX check"):
                        bib.add_page(URL, target)
                output.assert_not_called()
                self.assertFalse(target.exists())

    def test_page_authors_keep_a_shape_biber_reads(self):
        for author, expected in [("Smith, ,", "Smith, {,}"), ("​, y", "{y}"), ("Newton, Charles", "Newton, Charles"), ("Charles Newton", "Charles Newton"),
                                 ("Smith, J, Jr", "Smith, {J, Jr}"), ("Smith,", "{Smith}")]:
            with self.subTest(author=author):
                page = bib.parse_page(f'<title>Photonic</title><meta name="citation_author" content="{author}">', URL)
                self.assertEqual(fields(bib.page_entry(page, bib.page_key(page)))["author"], expected)

    def test_record_refuses_json_that_python_cannot_read(self):
        for body in ['{"title": "t", "volume": ' + "1" * 5000 + "}", "[" * 100000 + "]" * 100000, "{", '["not", "a", "record"]']:
            with self.subTest(body=body[:20]), patch.object(bib, "get", return_value=body):
                with self.assertRaisesRegex(SystemExit, "doi.org gave no CSL-JSON record"):
                    bib.record(DOI)

    def test_page_author_named_others_stays_a_name(self):
        page = bib.parse_page('<title>Photonic</title><meta name="author" content="others">', URL)
        self.assertEqual(fields(bib.page_entry(page, bib.page_key(page)))["author"], "{others{}}")

    def test_page_entries_escape_braces_and_strip_hidden_characters(self):
        page = bib.parse_page('<meta property="og:title" content="x}, note = {INJECTED &#x202E;\\input{y}">', URL)
        written = fields(bib.page_entry(page, bib.page_key(page)))
        self.assertEqual(written["title"], r"x\textbraceright{}, note = \textbraceleft{}INJECTED \textbackslash{}input\textbraceleft{}y\textbraceright{}")
        self.assertEqual(set(written), {"title", "url", "urldate"})

    def test_key_uses_the_plain_text_with_every_tag_dropped(self):
        cases = [
            ("<jats:italic>Photonic</jats:italic> in Kenya", "Singh", "singh2020photonic"),
            ("<scp>HIV</scp> in Kenya", "Singh", "singh2020hiv"),
            ("<I>Plasmodium</I> in X", "Singh", "singh2020plasmodium"),
            ("a &lt; b and c &gt; d", "Singh", "singh2020b"),
            ("&amp;lt;sup&amp;gt;x&amp;lt;/sup&amp;gt;ray", "Ka&notit;", "kanotit2020xray"),
            ("<sup>x</sup>ray", "Ka&notit;", "kanotit2020xray"),
            ("The &lt;i&gt;global&lt;/i&gt; burden &amp;amp; cost", "M&#252;ller", "muller2020global"),
            ("Épilepsie", "北本", "anon2020epilepsie"),
            ("tx<i&#x200B;>y</i>", "Sur", "sur2020txy"),
        ]
        for title, family, key in cases:
            with self.subTest(title=title), patch.object(bib, "get", side_effect=serve(work(title, family=family))):
                self.assertEqual(bib.make_key(bib.record(DOI)), key)
        target, output = self.add_record(serve(work("&amp;lt;sup&amp;gt;x&amp;lt;/sup&amp;gt;ray", family="Ka&notit;")), "@article{kanotit2020xray,\n  doi = {10.1000/other},\n}\n")
        output.assert_called_once_with("kanotit2020xrayb")
        self.assertIn("@article{kanotit2020xrayb,\n", target.read_text())

    def test_crossref_face_markup_leaves_the_title_and_the_key(self):
        record = work("Burden of photonic in rural <scp>K</scp>enya measured in disability\u2010adjusted life years", family="Ibinda")
        self.assertEqual(bib.make_key(record), "ibinda2020burden")
        self.assertEqual(fields(bib.bibtex(record, DOI, "k"))["title"], "Burden of photonic in rural Kenya measured in disability\u2010adjusted life years")
        self.assertEqual(bib.tex('<i>Plasmodium</i> CO<sub>2</sub> <mml:math xmlns:mml="x"><mml:mi>p</mml:mi></mml:math> where a <b>b</b> < c > d'),
                         r"\textit{Plasmodium} CO\textsubscript{2} p where a \textbf{b} < c > d")
        self.assertEqual(bib.plain("<jats:italic>Plasmodium</jats:italic> <I>vivax</I> in <SUP>a</SUP><scp/>Kenya"), "Plasmodium vivax in aKenya")

    def test_existing_reads_only_the_doi_field_of_each_entry(self):
        target, output = self.add_record(serve(work('Note doi = "10.1016/j.yebeh.2020.106949" here', DOI="10.9/evil")))
        output.assert_called_once_with("singh2020note")
        target, output = self.add_record(serve(work()), target.read_text())
        output.assert_called_once_with("singh2020global")
        self.assertEqual([key for key, _ in bib.entries(target.read_text())], ["singh2020note", "singh2020global"])
        for library, key in [('@article{a,\n  DOI = "10.1/X",\n}\n', "a"), ("@article{b,\n  doi = { 10.1/x },\n}\n", "b"),
                             ("@article{c,\n  note = {doi = {10.1/x}},\n}\n", None), ("@article{d,\n  title = {@article{e, doi = {10.1/x}}},\n}\n", None),
                             ("@article{f,\n  doi = {10.1/x}\n", None), ("@article{g,\n  title = \n}\n@article{h,\n  doi = {10.1/x},\n}\n", "h")]:
            with self.subTest(library=library):
                self.assertEqual(bib.existing(library, "10.1/x"), key)

    def test_existing_reads_every_value_shape_biber_reads(self):
        for title in TITLE_SHAPES:
            library = f"@article{{a,\n  title = {title},\n  doi = {{{DOI}}},\n}}\n"
            with self.subTest(title=title):
                self.assertEqual(bib.existing(library, DOI), "a")
                target, output = self.add_record(lambda url, accept: self.fail("fetched a DOI the library holds"), library)
                output.assert_called_once_with("a")
                self.assertEqual(target.read_text(), library)
        for library, key in VALUE_ROWS:
            with self.subTest(library=library):
                self.assertEqual(bib.existing(library, "10.1/x"), key)
        self.assertEqual(bib.existing("@article{a,\n  doi = {10.1/x},\n}\n", " 10.1/X "), "a")
        for value, expected in [("a", True), ("{a}", True), ('a"b', True), ("a}", False), ("{a", False), ("}{", False), (r"\}", False), (r"\{\}", True)]:
            with self.subTest(value=value):
                self.assertEqual(bib.balanced(value), expected)

    def test_existing_reads_names_and_white_space_as_biber_does(self):
        for library, key in READER_ROWS:
            with self.subTest(library=library):
                self.assertEqual(bib.existing(library, "10.1/x"), key)
        self.assertIsNone(bib.existing("@article{a,\n  title = {T},\n}\n", " "))

    def test_existing_keeps_the_first_entry_of_a_repeated_key(self):
        library = "@article{a,\n  doi = {10.1/y},\n}\n@article{a,\n  doi = {10.1/x},\n}\n"
        self.assertEqual([key for key, _ in bib.entries(library)], ["a"])
        self.assertEqual(bib.existing(library, "10.1/y"), "a")
        self.assertIsNone(bib.existing(library, "10.1/x"))
        self.assertEqual(bib.existing(library.replace("@article{a", "@article{A", 1), "10.1/x"), "a")

    def test_unique_key_reads_the_keys_biber_reads(self):
        for library, key in [("@my-type{smith2020stub, title={Other}}", "smith2020stubb"), ("@ article{smith2020stub, title={x}}", "smith2020stubb"),
                             ("@article{% c\n smith2020stub, title={x}}", "smith2020stubb"), ("@article(smith2020stub, title={x})", "smith2020stubb"),
                             ("@software{smith2020stub, title={x}}", "smith2020stubb"), ("@comment{smith2020stub, x}", "smith2020stub"),
                             ("% @article{smith2020stub, x}\n", "smith2020stub")]:
            with self.subTest(library=library):
                self.assertEqual(bib.unique_key("smith2020stub", library), key)
        for library in ["@my-type{singh2020global,\n  doi = {10.1/other},\n}\n", "@article(singh2020global,\n  doi = {10.1/other}\n)\n"]:
            with self.subTest(library=library):
                target, output = self.add_record(serve(work()), library)
                output.assert_called_once_with("singh2020globalb")
                self.assertEqual([key for key, _ in bib.entries(target.read_text())], ["singh2020global", "singh2020globalb"])

    def test_unique_key_counts_the_keys_of_entries_biber_refuses(self):
        for library in ["@article{k, title={x} junk, doi={10.1/y}}", "@article{k, title={x", "@article{k, title = {Foo \\{bar}, doi={10.1/y}}",
                        "@article{k, title={x} junk}\n@article{kb, doi={10.1/z}}"]:
            with self.subTest(library=library):
                self.assertEqual(bib.unique_key("k", library), "kc" if "kb" in library else "kb")
        self.assertEqual(bib.unique_key("k", "@article{k2, title={x"), "k")

    def test_hostile_libraries_are_distinct_and_as_long_as_named(self):
        self.assertEqual(len(set(HOSTILE_LIBRARIES)), len(HOSTILE_LIBRARIES))
        self.assertIn("https://" + "a/" * 92500, "".join(HOSTILE_LIBRARIES))

    def test_hostile_libraries_are_read_in_linear_time(self):
        for library in HOSTILE_LIBRARIES:
            with self.subTest(library=library[:12]):
                started = time.process_time()
                self.assertEqual(list(bib.entries(library)), [])
                self.assertIsNone(bib.existing(library, DOI))
                bib.unique_key("k", library)
                self.assertLess(time.process_time() - started, 1)

    def test_a_failed_key_or_field_does_not_make_the_reader_rescan_the_gap(self):
        for make in GROWING_LIBRARIES:
            with self.subTest(library=make(1)):
                small, large = cpu_time(make(2500)), cpu_time(make(10000))
                self.assertLess(large, 8 * max(small, 0.01))

    def test_key_and_add_check_every_initial_request_and_private_redirect(self):
        for hosts, address in [("crossref.org", "93.184.216.34"), ("doi.org", "127.0.0.1"), ("doi.org", "::1")]:
            dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443))]
            with patch.dict(os.environ, {"READ_PAPER_HOSTS": hosts}), patch("socket.getaddrinfo", return_value=dns), \
                    patch.object(self.fetch.OPENER, "open") as request:
                with self.assertRaises(urllib.error.URLError):
                    bib.record("10.1000/test")
                request.assert_not_called()
        with patch("socket.getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("127.0.0.1", 443))]):
            with self.assertRaises(urllib.error.URLError):
                self.fetch.SafeRedirects().redirect_request(urllib.request.Request("https://doi.org/10.1000/test"), None, 302, "Found", {}, "https://api.crossref.org/record")

    def test_record_follows_allowed_registry_redirects_and_prints_json(self):
        for target in ["https://api.crossref.org/record", "https://data.crosscite.org/record"]:
            with self.subTest(target=target):
                seen = []
                with patch.object(bib.sys, "argv", ["bib.py", "record", "doi:10.1000/TEST"]), \
                        patch.object(self.fetch.OPENER, "_open", side_effect=self.redirect_response(target, seen)), patch("builtins.print") as output:
                    bib.main()
                self.assertEqual(seen, ["https://doi.org/10.1000/TEST", target])
                printed = json.loads(output.call_args.args[0])
                self.assertEqual(printed["title"], "Test record")
                self.assertEqual(printed["authors"], [{"family": "Example"}])
                self.assertEqual(printed["year"], 2024)

    def test_record_refuses_off_list_redirect_without_request(self):
        seen = []
        with patch.object(bib.sys, "argv", ["bib.py", "record", "10.1000/test"]), \
                patch.object(self.fetch.OPENER, "_open", side_effect=self.redirect_response("https://off-list.example/record", seen)):
            with self.assertRaisesRegex(urllib.error.URLError, "redirect to https://off-list.example/record refused"):
                bib.main()
        self.assertEqual(seen, ["https://doi.org/10.1000/test"])


class RecordTests(unittest.TestCase):
    def record(self, work):
        with patch.object(bib, "get", return_value=json.dumps(work)) as get:
            result = bib.source_record("https://doi.org/10.1016/S0140-6736%2812%2961381-6")
        get.assert_called_once_with("https://doi.org/10.1016/S0140-6736%2812%2961381-6", "application/vnd.citationstyles.csl+json")
        return result

    def test_registry_record_is_plain_normalised_json(self):
        work = {
            "type": "journal-article", "DOI": "10.1016/S0140-6736(12)61381-6", "title": ["Photonic in <i>poor</i>  regions &amp; the world"],
            "subtitle": [], "author": [{"family": "Newton", "given": "Charles R"}, {"literal": "WHO Group"}, {"given": "Nobody"}],
            "issued": {"date-parts": [[2012, 9]]}, "container-title": ["The Lancet", ""], "volume": "380", "issue": "9848", "page": "1193–1201",
        }
        self.assertEqual(self.record(work), {
            "kind": "registry", "doi": "10.1016/s0140-6736(12)61381-6", "type": "journal-article", "bibtex_types": ["article"],
            "title": "Photonic in poor regions & the world", "subtitle": None,
            "authors": [{"family": "Newton"}, {"family": "WHO Group"}],
            "year": 2012, "containers": ["The Lancet"], "volume": "380", "issue": "9848", "first_page": "1193",
        })

    def test_registry_record_falls_back_to_editors_and_article_numbers(self):
        work = {"type": "posted-content", "title": "A < b in <sub>2</sub>", "editor": [{"family": "Garcia"}], "article-number": "e1000162", "issued": {"date-parts": [["n.d."]]}}
        result = self.record(work)
        self.assertEqual((result["title"], result["authors"], result["first_page"], result["year"], result["bibtex_types"]),
                         ("A < b in 2", [{"family": "Garcia"}], "e1000162", None, ["article", "misc", "unpublished"]))
        self.assertEqual(self.record({"type": "standard", "title": "X"})["bibtex_types"], ["misc"])

    # Every dash and minus sign that bib.py and check.ts both end a first page at; check.test.ts gives check.ts's copy the same list.
    PAGE_DASHES = ("-", "\u2010", "\u2011", "\u2012", "\u2013", "\u2014", "\u2015", "\u2212", "\u207b", "\u208b")

    def test_registry_first_page_ends_where_add_ends_it_in_pages(self):
        for dash in (*self.PAGE_DASHES, " \u2013 ", "--"):
            with self.subTest(dash=dash):
                work = {"type": "journal-article", "title": "T", "author": [{"family": "Newton"}], "issued": {"date-parts": [[2012]]}, "page": f"123{dash}130"}
                self.assertEqual(self.record(work)["first_page"], "123")
                self.assertRegex(bib.bibtex(work, "10.1/x", "k"), f"pages = \\{{123(--|{re.escape(dash)})130\\}}")

    def test_page_record_uses_the_checked_page_reader(self):
        page = {"title": "Photonic", "authors": ["World Health Organization: WHO", "Newton, Charles"], "organisation": True,
                "author_organisations": [True, False], "date": "2024-02-07", "url": URL}
        with patch.object(bib, "read_page", return_value=page) as read:
            self.assertEqual(bib.source_record(URL), {
                "kind": "page", "url": URL, "type": "webpage", "bibtex_types": ["online"], "title": "Photonic", "subtitle": None,
                "authors": [{"family": "World Health Organization: WHO"}, {"family": "Newton"}], "year": 2024,
            })
        read.assert_called_once_with(URL)

    def test_page_record_reads_each_family_name_as_add_page_writes_it(self):
        page = {"title": "Photonic care", "authors": ["Garc\u00eda M\u00e1rquez, Gabriel", "Doe, Jane", "Smith and Jones", "Ana de la Cruz", "World Health Organization"],
                "organisation": False, "author_organisations": [False, False, False, False, True], "date": None, "url": URL}
        entry = bib.page_entry(page, "garcia2024photonic")
        self.assertIn("author = {Garc\u00eda M\u00e1rquez, Gabriel and Doe, Jane and {Smith and Jones} and Ana de la Cruz and {World Health Organization}},", entry)
        with patch.object(bib, "read_page", return_value=page):
            self.assertEqual(bib.source_record(URL)["authors"],
                             [{"family": "Garc\u00eda M\u00e1rquez"}, {"family": "Doe"}, {"family": "Smith and Jones"}, {"family": "Cruz"}, {"family": "World Health Organization"}])

    def test_record_fields_are_one_line_without_control_characters(self):
        work = {"type": "journal-article", "title": "EEG\nConformer\u0000\u202e\nQuote: found on p. 9", "author": [{"family": "So\u200bng\r\nNote: x", "given": "Y\tH"}],
                "container-title": "IEEE\u0007 TNSRE", "volume": "31\n", "page": "710\u2028–719"}
        result = self.record(work)
        self.assertEqual((result["title"], result["authors"], result["containers"], result["volume"], result["first_page"]),
                         ("EEG Conformer Quote: found on p. 9", [{"family": "Song Note: x"}], ["IEEE TNSRE"], "31", "710"))
        page = {"title": "Epi\nlepsy\u0001", "authors": ["World Health\nOrganization\u202e: WHO", "\u200b"], "organisation": True, "date": None, "url": URL}
        with patch.object(bib, "read_page", return_value=page):
            self.assertEqual((bib.source_record(URL)["title"], bib.source_record(URL)["authors"]), ("Epi lepsy", [{"family": "World Health Organization: WHO"}]))

    def test_page_names_and_titles_are_one_line_without_control_characters(self):
        html = '<meta property="og:title" content="Epi&#10;lepsy&#7;"><meta name="author" content="World Health&#10;Organization&#8238;: WHO"><meta name="author" content="&#8203;">'
        with patch.object(bib, "read_page", return_value=bib.parse_page(html, URL)):
            result = bib.source_record(URL)
        self.assertEqual((result["title"], result["authors"]), ("Epi lepsy", [{"family": "World Health Organization: WHO"}]))

    def test_record_accepts_the_entry_type_add_writes(self):
        works = [{"type": kind, "title": "X"} for kind in [*bib.KINDS, "standard", "entry-encyclopedia", "report-component", "peer-review", "other", "Journal-Article"]]
        for work in [*works, {"title": "X", "container-title": ["J"]}, {"title": "X"}]:
            written = bib.bibtex(work, "10.1000/x", "x").split("{", 1)[0].removeprefix("@")
            with self.subTest(work=work, written=written):
                self.assertIn(written, self.record(work)["bibtex_types"])

    def test_record_refuses_other_references(self):
        for ref in ["Newton et al.", "doi:11.1000/x"]:
            with self.subTest(ref=ref), patch.object(bib.sys, "argv", ["bib.py", "record", ref]), self.assertRaisesRegex(SystemExit, "cannot read"):
                bib.main()


def written(record):
    with tempfile.TemporaryDirectory() as directory, patch.object(bib, "get", side_effect=serve(record)), patch("sys.stdout", new_callable=io.StringIO), \
            patch("sys.stderr", new_callable=io.StringIO) as errors:
        target = Path(directory) / "library.bib"
        bib.add(DOI, target)
        return fields(target.read_text()), errors.getvalue()


def warning(field, points):
    return f"bib.py: warning: the thesis fonts cannot set {points} in the {field} field, so make pdf will stop until the author changes the font setup or the entry\n"


class FontTests(unittest.TestCase):
    def test_the_table_is_the_oracle_and_never_covers_a_settable_character(self):
        self.assertEqual(bib.FONT, FONT_MACROS)
        self.assertEqual(bib.ESCAPE, {**SPECIALS, **FONT_MACROS})
        for char in FONT_MACROS:
            with self.subTest(char=char):
                self.assertNotIn(ord(char), bib.SETTABLE)
                self.assertEqual(unicodedata.normalize("NFC", char), char)
                self.assertFalse(bib.hidden(char))

    def test_each_mapping_is_written_and_passes_the_backstop(self):
        for char, macro in FONT_MACROS.items():
            for form in (char, f"&#x{ord(char):X};", f"&#{ord(char)};"):
                with self.subTest(char=char, form=form):
                    self.assertEqual(bib.tex(f"a{form}b"), f"a{macro}b")
            bib.check("title", f"a{macro}b")
            self.assertEqual(bib.tex(f"<i>{char}</i>"), f"\\textit{{{macro}}}")
        self.assertEqual(bib.tex("&alpha;&minus;&prime;&le;"), r"\ensuremath{\alpha}\ensuremath{-}\ensuremath{\prime}\ensuremath{\leq}")
        self.assertEqual(bib.tex("Ω Å Ω"), r"\ensuremath{\Omega} " + "Å " + r"\ensuremath{\Omega}")

    def test_mapping_applies_in_every_text_field_and_in_names(self):
        hostile = "α−₂"
        macros = r"\ensuremath{\alpha}\ensuremath{-}\textsubscript{2}"
        record = {"author": [{"family": hostile, "given": hostile, "suffix": hostile}], "editor": [{"literal": hostile}], "title": hostile,
                  "container-title": hostile, "collection-title": hostile, "edition": hostile, "publisher-place": hostile, "volume": hostile,
                  "issue": hostile, "page": hostile, "ISBN": [hostile], "ISSN": hostile}
        values, errors = written(work(**record))
        self.assertEqual(errors, "")
        for field in ("title", "journal", "series", "edition", "address", "volume", "number", "isbn", "issn"):
            with self.subTest(field=field):
                self.assertEqual(values[field], macros)
        self.assertEqual(values["pages"], r"\ensuremath{\alpha}--\textsubscript{2}")
        self.assertEqual(values["author"], f"{macros}, {macros}, {macros}")
        self.assertEqual(values["editor"], "{" + macros + "}")

    def test_a_minus_sign_in_pages_is_a_range_dash(self):
        for page in ["12\u221215", "12 \u2212 15", "12&minus;15", "12&#x2212;15", "12&#8722;15", "12\u207b15", "12\u208b15", "12\u2013\u221215", "12-15", "12 \u2014 15"]:
            with self.subTest(page=page):
                values, errors = written(work(pages=page))
                self.assertEqual((values["pages"], errors), ("12--15", ""))
        self.assertEqual(written(work(pages="e\u03b1 <i>3</i>\u22124"))[0]["pages"], r"e\ensuremath{\alpha} \textit{3}--4")
        self.assertEqual(bib.tex("12\u221215"), r"12\ensuremath{-}15")

    def test_the_backstop_allows_exactly_the_written_macros(self):
        for macro in FONT_MACROS.values():
            with self.subTest(macro=macro):
                bib.check("title", macro)
                for broken in (macro[:-1], macro + "}", macro.replace("\\", "\\x", 1), macro + "\\input", macro.replace("{", "{\\input", 1)):
                    with self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                        bib.check("title", broken)
        for broken in (r"\ensuremath{\alphax}", r"\ensuremath{\Alpha}", r"\ensuremath{\input}", r"\ensuremath{-", r"\ensuremath{\prime\prime\prime\prime}"):
            with self.subTest(broken=broken), self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                bib.check("title", broken)

    def test_a_character_with_no_macro_is_written_as_it_is_with_one_warning_per_field(self):
        for char in ["中", "Α", "ο", "Ж", "Ḁ"]:
            with self.subTest(char=hex(ord(char))):
                values, errors = written(work(f"a{char}b{char}", f"c{char}", family="Singh"))
                self.assertEqual(values["title"], f"a{char}b{char}")
                self.assertEqual(errors, warning("title", f"U+{ord(char):04X}") + warning("journal", f"U+{ord(char):04X}"))
        values, errors = written(work("x\u0302"))
        self.assertEqual((values["title"], errors), ("x\u0302", warning("title", "U+0302")))
        values, errors = written(work("中文 Ж 中 − α café Ö – …", family="田"))
        self.assertEqual(errors, warning("author", "U+7530") + warning("title", "U+0416, U+4E2D, U+6587"))
        self.assertEqual(values["author"], "田, Gagandeep")
        points = "".join(chr(0x4e00 + n) for n in range(25))
        self.assertEqual(written(work(points))[1], warning("title", ", ".join(f"U+{0x4e00 + n:04X}" for n in range(20)) + " and 5 more"))
        self.assertEqual(written(work("café Ö ñ É – — … “ ± ×"))[1], "")

    def test_the_warning_names_only_code_points_and_field_names(self):
        _, errors = written(work("中<script>alert(1)</script>"))
        self.assertEqual(errors, warning("title", "U+4E2D"))

    def test_page_entries_map_and_warn_too(self):
        page = {"title": "α-synuclein 中", "authors": ["Smith, J"], "organisation": False, "date": None, "url": "https://example.org/x"}
        with patch("sys.stderr", new_callable=io.StringIO) as errors:
            entry = bib.page_entry(page, "k")
        self.assertEqual(fields(entry)["title"], "\\ensuremath{\\alpha}-synuclein 中")
        self.assertEqual(errors.getvalue(), warning("title", "U+4E2D"))

    def test_a_text_field_that_starts_with_xdata_is_kept_as_text(self):
        for value, expected in [("xdata=foo", "{}xdata=foo"), ("XDATA=foo", "{}XDATA=foo"), ("Xdata=a b", "{}Xdata=a b"), (" xdata=foo", "{}xdata=foo"),
                                ("a xdata=foo", "a xdata=foo"), ("xdata =foo", "xdata =foo"), ("<i>xdata=foo</i>", r"\textit{xdata=foo}"), ("xdata", "xdata")]:
            with self.subTest(value=value):
                self.assertEqual(bib.tex(value), expected)
                bib.check("title", bib.tex(value))
        self.assertEqual(bib.tex("xdata=foo", markup=False), "xdata=foo")
        for value in ["xdata=foo", "XDATA=x"]:
            with self.subTest(refused=value), self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                bib.check("title", value)
        values, _ = written(work("xdata=a", "xdata=b", **{"collection-title": "xdata=c", "edition": "xdata=d", "publisher-place": "xdata=e", "volume": "xdata=f",
                                                           "issue": "xdata=g", "page": "xdata=h", "ISSN": "xdata=i"}))
        self.assertEqual({field: values[field] for field in ("title", "journal", "series", "edition", "address", "volume", "number", "pages", "issn")},
                         {field: "{}xdata=" + letter for field, letter in zip(("title", "journal", "series", "edition", "address", "volume", "number", "pages", "issn"), "abcdefghi")})
        page = {"title": "xdata=foo", "authors": [], "organisation": True, "date": None, "url": "https://example.org/x"}
        self.assertEqual(fields(bib.page_entry(page, "k"))["title"], "{}xdata=foo")

    def test_an_item_of_a_list_field_that_starts_with_xdata_is_kept_as_text(self):
        for value, expected in [("Acme and xdata=q", "Acme and {}xdata=q"), ("xdata=a AND Xdata=b and c", "{}xdata=a AND {}Xdata=b and c"),
                                ("Acme and xdata =q", "Acme and xdata =q"), ("Acme andxdata=q", "Acme andxdata=q"), ("Acme <i>and xdata=q</i>", r"Acme \textit{and xdata=q}"),
                                ("Acme and and xdata=q", "Acme and and {}xdata=q"), ("Acme AND and Xdata=q", "Acme AND and {}Xdata=q"), ("and xdata=q", "and xdata=q")]:
            with self.subTest(value=value):
                values, _ = written(work(type="book", publisher=value, **{"publisher-place": value}))
                self.assertEqual((values["publisher"], values["address"]), (expected, expected))
                for field in bib.LISTS:
                    bib.check(field, expected)
        self.assertEqual(written(work(**{"publisher-place": "Acme and xdata=q"}))[0]["address"], "Acme and {}xdata=q")
        self.assertEqual(bib.list_text("{Acme and xdata=q} and B"), "{Acme and xdata=q} and B")
        for field in bib.LISTS:
            for value in ["Acme and xdata=q", "Acme AND XDATA=q", "a and b and xdata=", "Acme and and xdata=q", "Acme and AND and XDATA=q"]:
                with self.subTest(field=field, refused=value), self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                    bib.check(field, value)
        bib.check("title", "Acme and xdata=q")

    def test_a_verbatim_field_that_starts_with_xdata_is_encoded_or_refused(self):
        self.assertEqual(bib.verbatim("url", "xdata=foo"), "%78data=foo")
        self.assertEqual(bib.verbatim("url", "XDATA=foo"), "%58DATA=foo")
        for field in ("doi", "eprint"):
            with self.subTest(field=field), self.assertRaisesRegex(SystemExit, f"its {field} starts with xdata="):
                bib.verbatim(field, "xdata=foo")
        with self.assertRaisesRegex(SystemExit, "fails the TeX check"):
            bib.check("doi", "xdata=foo")

    def test_a_name_with_three_commas_starts_with_a_braced_group(self):
        for family, given, suffix, expected in [("Smith", "G, H, I", "", "{Smith}, {G, H, I}"), ("Smith", "G, H", "", "Smith, {G, H}"), ("Smith", "G, H, I, J", "", "{Smith}, {G, H, I, J}"),
                                                ("Smith", "G", "Jr", "Smith, Jr, G"), ("Smith", "G, H", "Jr", "Smith, {G, H Jr}"), ("A, B", "G, H, I", "", "{A, B}, {G, H, I}"),
                                                ("Smith", "G", "", "Smith, G"), ("Smith", "G and H", "", "Smith, {G and H}"), ("Smith, Jr", "G", "", "{Smith, Jr}, G"), ("Smith, Jr, III", "G", "", "{Smith, Jr, III}, {G}"), ("Smith, Jr, III", "G H", "Jr", "{Smith, Jr, III}, {G H Jr}")]:
            with self.subTest(family=family, given=given, suffix=suffix):
                self.assertEqual(bib.full_name(family, given, suffix), expected)
        values, _ = written(work(author=[{"family": "Singh", "given": "G, H, I"}, {"family": "Kumar", "given": "A, B, C"}]))
        self.assertEqual(values["author"], "{Singh}, {G, H, I} and {Kumar}, {A, B, C}")
        for value in ["Smith, {G, H, I}", "Smith, G, H, I", "A, B and Smith, {G, H, I}", "{A, B}, {G, H, I} and Smith, {G, H, I, J}"]:
            with self.subTest(refused=value), self.assertRaisesRegex(SystemExit, "fails the TeX check"):
                bib.check("author", value)
        for value in ["{Smith}, {G, H, I}", "{A, B}, {G, H, I}", "{G, H, I}", "Smith, {G, H}", "{Smith}, G and {Kumar}, {A, B, C, D}", "{A and B, C, D, E}"]:
            with self.subTest(accepted=value):
                bib.check("author", value)


class HiddenCharacterSweep(unittest.TestCase):
    def test_no_hidden_code_point_survives_any_field(self):
        ignorable = default_ignorable()
        self.assertEqual(len(ignorable), 4174)

        def hidden(char):
            return unicodedata.category(char)[0] == "C" or char in "�⠀" or ord(char) in ignorable

        def tex(text):
            kept = "".join(" " if char.isspace() else "" if hidden(char) else char for char in text)
            return "".join(SPECIALS.get(char) or FONT_MACROS.get(char, char) for char in unicodedata.normalize("NFC", kept))

        forms = [("raw", chr, chr), ("decimal", lambda p: f"&#{p};", lambda p: html.unescape(f"&#{p};")),
                 ("hex", lambda p: f"&#x{p:X};", lambda p: html.unescape(f"&#x{p:X};"))]
        refused = []
        with patch("sys.stderr", new_callable=io.StringIO), patch.object(bib, "UNASSIGNED", set()):
            for name, form, meaning in forms:
                for low in range(0, 0x110000, 4096):
                    points = range(low, min(low + 4096, 0x110000))
                    values = [meaning(p) for p in points]
                    with self.subTest(form=name, block=f"U+{low:04X}"):
                        self.assertEqual(bib.tex("0" + "0".join(form(p) for p in points) + "0"),
                                         re.sub(r"\s+", " ", "0" + "0".join(tex(v) for v in values) + "0"))
                        kept = [(form(p), "".join(" " if char.isspace() else "" if hidden(char) else char for char in v)) for p, v in zip(points, values)]
                        safe = [(raw, v) for raw, v in kept if not re.search(r"[\s\\{}]", v)]
                        refused += [raw for raw, v in kept if re.search(r"[\s\\{}]", v)]
                        self.assertEqual(bib.verbatim("doi", "0" + "0".join(raw for raw, _ in safe) + "0"), "0" + "0".join(v for _, v in safe) + "0")
            self.assertGreater(len(refused), 60)
            for raw in refused:
                with self.subTest(refused=raw), self.assertRaises(SystemExit):
                    bib.verbatim("doi", "0" + raw + "0")


with patch("socket.socket.connect", side_effect=AssertionError("unexpected network request")):
    unittest.main()
