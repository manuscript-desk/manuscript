# /// script
# requires-python = ">=3.10"
# ///
"""Check that fetch.py keeps every hop on READ_PAPER_HOSTS when a caller sets it.

Usage, from the repo root: uv run .agents/skills/read-paper/tests/test_fetch.py
"""

import http.client
import importlib.util
import io
import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import MagicMock, patch

FETCH = Path(__file__).resolve().parents[1] / "scripts" / "fetch.py"
spec = importlib.util.spec_from_file_location("fetch", FETCH)
fetch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch)

# Resolve every name to a public address and refuse every real connection, so the checks below never touch the network.
socket.getaddrinfo = lambda host, port, **kwargs: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", port))]
patch("socket.socket.connect", side_effect=AssertionError("unexpected network request")).start()

LIST = "arxiv.org,doi.org,who.int"
GUARDED = "uni.example,idp-cloud.example,!proxy.library.uni.example,!idp.shibboleth.uni.example,!login.idp-cloud.example"
CASES = [
    (None, "https://evil.example/x", True),
    (None, "http://localhost/x", False),
    (None, "http://LOCALHOST./x", False),
    (None, "http://app.localhost/x", False),
    (None, "http://printer.local/x", False),
    (None, "http://db.internal/x", False),
    ("", "https://evil.example/x", False),
    (",", "https://evil.example/x", False),
    (" ", "https://arxiv.org/pdf/2101.00001", False),
    (LIST, "https://arxiv.org/pdf/2101.00001", True),
    (LIST, "https://export.arxiv.org/abs/1", True),
    (LIST, "https://ARXIV.ORG/pdf/2101.00001", True),
    (LIST, "https://arxiv.org./pdf/2101.00001", True),
    (LIST, "https://doi.org:443/x", True),
    (LIST, "http://doi.org:80/x", True),
    (LIST, "https://doi.org:22/x", False),
    (LIST, "http://doi.org:0/x", False),
    (LIST, "http://api.crossref.org:8080/x", False),
    (LIST, "https://doi.org:99999/x", False),
    (LIST, "https://evil.example/?d=thesis", False),
    (LIST, "https://arxiv.org.evil.example/x", False),
    (LIST, "https://evildoi.org/x", False),
    (LIST, "https://evil-who.int/x", False),
    (LIST, "https://xn--di-8ja.org/x", False),
    (LIST, "https://arxiv.org\\@evil.example/x", False),
    (LIST, "https://user@evil.example/x", False),
    (GUARDED, "https://repo.uni.example/objects/x", True),
    (GUARDED, "https://idp.shibboleth.uni.example/idp/profile/SAML2/POST/SSO", False),
    (GUARDED, "https://IDP.Shibboleth.uni.example./idp/sso", False),
    (GUARDED, "https://proxy.library.uni.example/login?url=https://doi.org/x", False),
    (GUARDED, "https://fixture-test.proxy.library.uni.example/article", False),
    (GUARDED, "https://library.uni.example/x", True),
    (GUARDED, "https://login.idp-cloud.example/common/saml2", False),
    (GUARDED, "https://LOGIN.Idp-Cloud.example./common/saml2", False),
    ("!doi.org", "https://doi.org/x", False),
    ("doi.org,!", "https://doi.org/x", True),
]

failed = 0
for hosts, url, expected in CASES:
    if hosts is None:
        os.environ.pop("READ_PAPER_HOSTS", None)
    else:
        os.environ["READ_PAPER_HOSTS"] = hosts
    got = fetch.safe(url)
    if got != expected:
        failed += 1
        print(f"FAIL safe({url!r}) with READ_PAPER_HOSTS={hosts!r}: got {got}, want {expected}")

print(f"{len(CASES) - failed} of {len(CASES)} host checks pass")

os.environ.pop("READ_PAPER_HOSTS", None)
for address in ["169.254.169.254", "127.0.0.1", "::1"]:
    with patch("socket.getaddrinfo", return_value=[(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443))]):
        if fetch.safe("https://arxiv.org/pdf/2101.00001"):
            failed += 1
            print(f"FAIL safe() allowed a name that resolves to {address}")


class FakeSocket:
    def __init__(self, address):
        self.address = address
        self.closed = False

    def getpeername(self):
        return (self.address, 443)

    def close(self):
        self.closed = True


def refused_peer(connect, address):
    sock = FakeSocket(address)
    try:
        connect(sock)
    except urllib.error.URLError as error:
        return sock.closed and "refused" in str(error)
    return False


for address in ["127.0.0.1", "169.254.169.254", "::1", "fe80::1", "fe80::1%en0", "::ffff:127.0.0.1"]:
    if not refused_peer(fetch.check_peer, address):
        failed += 1
        print(f"FAIL check_peer did not refuse and close a socket connected to {address}")
public = FakeSocket("93.184.216.34")
fetch.check_peer(public)
if public.closed:
    failed += 1
    print("FAIL check_peer closed a socket connected to a public address")

for base, scheme in [(http.client.HTTPConnection, "http"), (http.client.HTTPSConnection, "https")]:
    for address in ["127.0.0.1", "169.254.169.254"]:
        sock = FakeSocket(address)

        def connect(self, sock=sock):
            self.sock = sock

        os.environ["READ_PAPER_HOSTS"] = LIST
        with patch.object(base, "connect", connect):
            try:
                fetch.get(f"{scheme}://arxiv.org/pdf/2101.00001")
            except Exception as error:
                refused = isinstance(error, urllib.error.URLError) and f"connection to {address} refused" in str(error)
            else:
                refused = False
        if not refused or not sock.closed:
            failed += 1
            print(f"FAIL the {scheme} opener reached {address} after a public DNS answer")
os.environ.pop("READ_PAPER_HOSTS", None)

print(f"Connection checks: {'FAIL' if failed else 'PASS'}")

with tempfile.TemporaryDirectory() as directory:
    folder = Path(directory)
    source = folder / "source.bib"
    source.write_bytes(b"@online{untrusted, title={Not a PDF}}")
    for name, contents, target in [
        ("non-PDF output", b"%PDF-1.4 local", folder / "library.bib"),
        ("non-PDF input", b"not a PDF", folder / "new" / "out.pdf"),
        ("existing output", b"not a PDF", folder / "out.pdf"),
    ]:
        source.write_bytes(contents)
        if name == "existing output":
            target.write_bytes(b"keep existing bytes")
        before = {str(file.relative_to(folder)): file.read_bytes() if file.is_file() else None for file in folder.rglob("*")}
        with patch.object(sys, "argv", [str(FETCH), str(source), str(target)]):
            try:
                fetch.main()
            except SystemExit as error:
                reason = str(error)
            else:
                reason = ""
        after = {str(file.relative_to(folder)): file.read_bytes() if file.is_file() else None for file in folder.rglob("*")}
        expected = ".pdf" if name == "non-PDF output" else "%PDF-"
        if expected not in reason or after != before:
            failed += 1
            print(f"FAIL {name}: reason={reason!r}, files unchanged={after == before}")
    source.write_bytes(b"%PDF-1.4 local")
    target = folder / "valid" / "out.pdf"
    with patch.object(sys, "argv", [str(FETCH), str(source), str(target)]):
        fetch.main()
    if target.read_bytes() != source.read_bytes():
        failed += 1
        print("FAIL local PDF copy")

print(f"PDF copy checks: {'FAIL' if failed else 'PASS'}")

for content_type, declared, size, refused in [
    ("application/pdf", None, fetch.MAX_RECORD_BYTES + 1, False),
    ("text/html", None, fetch.MAX_RECORD_BYTES + 1, True),
    ("text/html", str(fetch.MAX_RECORD_BYTES + 1), 0, True),
    ("application/pdf", str(fetch.MAX_PDF_BYTES + 1), 0, True),
    ("application/pdf", None, fetch.MAX_PDF_BYTES + 1, True),
]:
    response = MagicMock()
    response.headers = {"Content-Type": content_type, **({"Content-Length": declared} if declared else {})}
    body = MagicMock()
    body.__len__.return_value = size
    response.read.return_value = body
    with patch.object(fetch, "safe", return_value=True), patch.object(fetch.OPENER, "open") as open_request:
        open_request.return_value.__enter__.return_value = response
        try:
            result = fetch.get("https://arxiv.org/paper", limit=fetch.MAX_PDF_BYTES)
            assert not refused, "oversized response accepted"
            assert result[0] is body
        except ValueError as error:
            assert refused and "too large" in str(error)
    if declared and refused:
        response.read.assert_not_called()
    else:
        response.read.assert_called_once_with((fetch.MAX_RECORD_BYTES if "html" in content_type else fetch.MAX_PDF_BYTES) + 1)

with tempfile.TemporaryDirectory() as directory, patch.object(fetch, "safe", return_value=True), patch.object(fetch, "get", return_value=(b"%PDF-1.4", "https://arxiv.org/paper", "application/pdf")) as get:
    assert fetch.try_url("https://arxiv.org/paper", Path(directory) / "paper.pdf")
    assert get.call_args.kwargs["limit"] == fetch.MAX_PDF_BYTES

print("PDF response size-cap checks: PASS")

for hosts, address in [("doi.org", "93.184.216.34"), ("openalex.org", "127.0.0.1"), ("openalex.org", "::1")]:
    dns = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", (address, 443))]
    with patch.dict(os.environ, {"READ_PAPER_HOSTS": hosts}), patch("socket.getaddrinfo", return_value=dns), \
            patch.object(fetch.OPENER, "open") as request:
        try:
            fetch.openalex_work("10.1000/test")
        except urllib.error.URLError:
            refused = True
        else:
            refused = False
    if not refused or request.called:
        failed += 1
        print(f"FAIL OpenAlex lookup with READ_PAPER_HOSTS={hosts!r} and DNS {address}: refused={refused}, opened={request.called}")

print(f"OpenAlex lookup checks: {'FAIL' if failed else 'PASS'}")
openalex = {"best_oa_location": {"is_oa": True, "pdf_url": "https://publisher.example/pdf/1", "landing_page_url": "https://doi.org/10.1000/test"},
            "locations": [{"is_oa": True, "pdf_url": "https://publisher.example/pdf/1", "landing_page_url": "https://doi.org/10.1000/test"},
                          {"is_oa": False, "pdf_url": "https://closed.example/pdf", "landing_page_url": "https://closed.example/"},
                          {"is_oa": True, "pdf_url": None, "landing_page_url": "https://repository.example/item/9"}],
            "open_access": {"oa_url": "https://publisher.example/pdf/1"}}
europepmc = {"resultList": {"result": [{"doi": "10.1000/TEST", "fullTextUrlList": {"fullTextUrl": [
    {"availabilityCode": "S", "documentStyle": "doi", "url": "https://doi.org/10.1000/test"},
    {"availabilityCode": "OA", "documentStyle": "html", "url": "https://europepmc.org/articles/PMC1"},
    {"availabilityCode": "OA", "documentStyle": "pdf", "url": "https://europepmc.org/articles/PMC1?pdf=render"},
    {"availabilityCode": "F", "documentStyle": "pdf", "url": "javascript:alert(1)"}]}}]}}
replies = {"api.openalex.org": json.dumps(openalex).encode(), "www.ebi.ac.uk": json.dumps(europepmc).encode()}
asked = []


def reply(url, accept="*/*", limit=fetch.MAX_RECORD_BYTES, timeout=fetch.DEFAULT_TIMEOUT):
    asked.append(url)
    return replies[urllib.parse.urlsplit(url).hostname], url, "application/json"


def refuse_openalex(url, *args, **kwargs):
    if "openalex" in url:
        raise urllib.error.URLError("refused")
    return reply(url)


with patch.object(fetch, "get", side_effect=reply), patch.object(fetch, "try_url") as download:
    got = fetch.open_copies("10.1000/test")
want = ["https://publisher.example/pdf/1", "https://doi.org/10.1000/test", "https://repository.example/item/9",
        "https://europepmc.org/articles/PMC1?pdf=render", "https://europepmc.org/articles/PMC1"]
if got != want or download.called or not any('query=DOI%3A%2210.1000%2Ftest%22' in url for url in asked):
    failed += 1
    print(f"FAIL open_copies listed {got}, downloaded={download.called}, asked {asked}")

responses = threading.Barrier(2, timeout=3)
timeouts = {}


def parallel_reply(request, timeout):
    timeouts[request.host] = timeout
    responses.wait()
    body, url, content_type = reply(request.full_url)
    response = MagicMock()
    response.__enter__.return_value = response
    response.headers = {"Content-Type": content_type}
    response.geturl.return_value = url
    response.read.return_value = body
    return response


with patch.object(fetch.OPENER, "open", side_effect=parallel_reply):
    assert fetch.open_copies("10.1000/test") == want
assert timeouts == {"api.openalex.org": fetch.DEFAULT_TIMEOUT, "www.ebi.ac.uk": fetch.DEFAULT_TIMEOUT}

doi = "10.1000/test"
landing_url = "https://publisher.example/article/1"
landing_data = json.dumps({"values": [{"type": "URL", "data": {"value": landing_url}}]}).encode()
candidate_urls = [want[0], want[1], "https://closed.example/pdf", want[2]]


def missed_download(folder, *flags):
    stdout = io.StringIO()
    with patch.object(sys, "argv", [str(FETCH), *flags, doi, str(folder / "download.pdf")]), redirect_stdout(stdout):
        try:
            fetch.main()
        except SystemExit as error:
            assert error.code == 2
        else:
            raise AssertionError("DOI mode did not exit 2")
    assert list(folder.iterdir()) == []
    return stdout.getvalue()


with patch.object(fetch, "get", side_effect=reply) as get:
    assert fetch.candidates_for_doi(doi) == candidate_urls
    get.assert_called_once()
    assert urllib.parse.urlsplit(get.call_args.args[0]).hostname == "api.openalex.org"
with patch.object(fetch, "get", side_effect=reply) as get:
    assert fetch.europepmc_copies(doi, timeout=3.25)[0] == want[3]
    assert get.call_args.kwargs == {"timeout": 3.25}

with tempfile.TemporaryDirectory() as directory, patch.object(fetch, "get", side_effect=reply) as get, \
        patch.object(fetch, "try_url", return_value=False) as download, patch.object(fetch.time, "sleep") as pause:
    assert missed_download(Path(directory)) == ""
    assert [call.args[0] for call in download.call_args_list] == candidate_urls
    assert [call.args for call in pause.call_args_list] == [(1,)] * (len(candidate_urls) - 1)
    get.assert_called_once()
    assert urllib.parse.urlsplit(get.call_args.args[0]).hostname == "api.openalex.org"

concurrent = threading.Barrier(3, timeout=3)
release_lookups = threading.Event()


def blocked_prefetch(url, accept="*/*", limit=fetch.MAX_RECORD_BYTES, timeout=fetch.DEFAULT_TIMEOUT):
    host = urllib.parse.urlsplit(url).hostname
    concurrent.wait()
    if host != "api.openalex.org":
        release_lookups.wait(3)
    if host == "doi.org":
        return landing_data, url, "application/json"
    return reply(url, accept, limit, timeout)


try:
    with tempfile.TemporaryDirectory() as directory, patch.object(fetch, "get", side_effect=blocked_prefetch) as get, \
            patch.object(fetch, "try_url", return_value=False), patch.object(fetch.time, "sleep"):
        stdout = missed_download(Path(directory), "--prefetch-meta")
        assert stdout == json.dumps({"doi": doi, "copies": want[:3], "openalexOk": True, "europepmcOk": False,
                                     "landing": None, "landingOk": False}, separators=(",", ":")) + "\n"
        assert get.call_count == 3
finally:
    release_lookups.set()


def delayed_europepmc(url, accept="*/*", limit=fetch.MAX_RECORD_BYTES, timeout=fetch.DEFAULT_TIMEOUT):
    host = urllib.parse.urlsplit(url).hostname
    if host == "api.openalex.org":
        return b"{}", url, "application/json"
    if host == "doi.org":
        return landing_data, url, "application/json"
    time.sleep(2.25)
    return reply(url, accept, limit, timeout)


with tempfile.TemporaryDirectory() as directory, patch.object(fetch, "get", side_effect=delayed_europepmc) as get, \
        patch.object(fetch, "try_url", return_value=False):
    stdout = missed_download(Path(directory), "--prefetch-meta")
    assert json.loads(stdout) == {"doi": doi, "copies": want[3:], "openalexOk": True, "europepmcOk": True,
                                  "landing": landing_url, "landingOk": True}
    europe_call = next(call for call in get.call_args_list if "www.ebi.ac.uk" in call.args[0])
    assert europe_call.kwargs == {"timeout": 5.0}

with patch.object(fetch, "get", side_effect=delayed_europepmc), patch.object(fetch, "EUROPEPMC_OPEN_GRACE", 0.01):
    assert fetch.open_copies(doi) == want[3:]

release_europepmc = threading.Event()


def blocked_europepmc(url, accept="*/*", limit=fetch.MAX_RECORD_BYTES, timeout=fetch.DEFAULT_TIMEOUT):
    if "www.ebi.ac.uk" in url:
        release_europepmc.wait(3)
    return reply(url, accept, limit, timeout)


try:
    with patch.object(fetch, "get", side_effect=blocked_europepmc), patch.object(fetch, "EUROPEPMC_OPEN_GRACE", 0.01):
        assert fetch.open_copies(doi) == want[:3]
finally:
    release_europepmc.set()

with tempfile.TemporaryDirectory() as directory, patch.object(fetch, "safe", return_value=True), \
        patch.object(fetch, "get", side_effect=[
            (b'<meta name="citation_pdf_url" content="/paper.pdf">', "https://arxiv.org/paper", "text/html"),
            (b"%PDF-1.4", "https://arxiv.org/paper.pdf", "application/pdf"),
        ]), patch.object(fetch.time, "sleep") as pause:
    assert fetch.try_url("https://arxiv.org/paper", Path(directory) / "paper.pdf")
    pause.assert_not_called()

DAEMON_PROBE = """
import importlib.util, json, pathlib, sys, threading
from urllib.parse import urlsplit

script, out, has_pdf = sys.argv[1:]
spec = importlib.util.spec_from_file_location("fetch", script)
fetch = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fetch)
fetch.EUROPEPMC_PREFETCH_TIMEOUT = 0.02
started = threading.Event()
never = threading.Event()

def reply(url, accept="*/*", limit=fetch.MAX_RECORD_BYTES, timeout=fetch.DEFAULT_TIMEOUT):
    host = urlsplit(url).hostname
    if host == "www.ebi.ac.uk":
        assert timeout == fetch.EUROPEPMC_PREFETCH_TIMEOUT
        started.set()
        never.wait()
    if host == "api.openalex.org":
        data = {}
    elif host == "doi.org":
        data = {"values": [{"type": "URL", "data": {"value": "https://publisher.example/article/1"}}]}
    else:
        raise AssertionError(host)
    return json.dumps(data).encode(), url, "application/json"

def try_url(url, out):
    assert started.wait(3)
    if has_pdf == "yes":
        out.write_bytes(b"%PDF-1.4")
        return True
    return False

fetch.get = reply
fetch.try_url = try_url
sys.argv = [script, "--prefetch-meta", "10.1000/test", out]
fetch.main()
"""
for has_pdf, code in [("yes", 0), ("no", 2)]:
    with tempfile.TemporaryDirectory() as directory:
        out = Path(directory) / "download.pdf"
        result = subprocess.run(
            [sys.executable, "-I", "-B", "-c", DAEMON_PROBE, str(FETCH), str(out), has_pdf],
            capture_output=True, text=True, timeout=8,
        )
        assert result.returncode == code, result.stderr
        if has_pdf == "yes":
            assert out.read_bytes() == b"%PDF-1.4" and list(out.parent.iterdir()) == [out]
        else:
            assert list(out.parent.iterdir()) == []
            assert json.loads(result.stdout) == {
                "doi": doi, "copies": [], "openalexOk": True, "europepmcOk": False, "landing": landing_url, "landingOk": True,
            }

with patch.object(fetch, "get", side_effect=refuse_openalex):
    got = fetch.open_copies("10.1000/test")
if got != ["https://europepmc.org/articles/PMC1?pdf=render", "https://europepmc.org/articles/PMC1"]:
    failed += 1
    print(f"FAIL open_copies without OpenAlex listed {got}")
europepmc["resultList"]["result"][0]["doi"] = "10.1000/other"
replies["www.ebi.ac.uk"] = json.dumps(europepmc).encode()
with patch.object(fetch, "get", side_effect=reply):
    got = fetch.open_copies("10.1000/test")
if "https://europepmc.org/articles/PMC1" in got:
    failed += 1
    print("FAIL open_copies kept a Europe PMC copy of another DOI")

with patch.object(fetch, "open_copies", return_value=["https://publisher.example/pdf/1"]) as lookup, \
        patch.object(sys, "argv", [str(FETCH), "--open-copies", "doi:10.1000/test"]), patch("builtins.print") as printed:
    fetch.main()
if lookup.call_count != 1 or lookup.call_args.args != ("10.1000/test",) or json.loads(printed.call_args.args[0]) != {"copies": ["https://publisher.example/pdf/1"]}:
    failed += 1
    print("FAIL --open-copies did not print the copies of the DOI as JSON")
with patch.object(sys, "argv", [str(FETCH), "--open-copies", "/tmp/out.pdf"]):
    try:
        fetch.main()
    except SystemExit as error:
        reason = str(error)
    else:
        reason = ""
if "takes a DOI" not in reason:
    failed += 1
    print(f"FAIL --open-copies took a path: {reason!r}")

print(f"Open-copy checks: {'FAIL' if failed else 'PASS'}")

record = {"responseCode": 1, "values": [{"type": "HS_ADMIN", "data": {"value": "admin"}}, {"type": "URL", "data": {"value": "https://linkinghub.elsevier.com/retrieve/pii/S1"}}]}
asked = []


def handle(url, accept="*/*", limit=fetch.MAX_RECORD_BYTES, timeout=fetch.DEFAULT_TIMEOUT):
    asked.append(url)
    return json.dumps(record).encode(), url, "application/json"


with patch.object(fetch, "get", side_effect=handle), patch.object(fetch, "try_url") as download:
    got = fetch.landing("10.1016/S0140-6736(12)61381-6")
if got != "https://linkinghub.elsevier.com/retrieve/pii/S1" or download.called or asked != ["https://doi.org/api/handles/10.1016/S0140-6736%2812%2961381-6?type=URL"]:
    failed += 1
    print(f"FAIL landing read {got!r}, downloaded={download.called}, asked {asked}")
for values in ([], [{"type": "URL", "data": {"value": "javascript:alert(1)"}}], [{"type": "URL", "data": {"value": "https://x.example/" + "a" * 2048}}], [{"type": "URL"}]):
    record["values"] = values
    with patch.object(fetch, "get", side_effect=handle):
        got = fetch.landing("10.1000/test")
    if got is not None:
        failed += 1
        print(f"FAIL landing kept {got!r} from {values}")

with patch.object(fetch, "landing", return_value="https://publisher.example/article/1") as lookup, \
        patch.object(sys, "argv", [str(FETCH), "--landing", "https://doi.org/10.1000/test"]), patch("builtins.print") as printed:
    fetch.main()
if lookup.call_count != 1 or lookup.call_args.args != ("10.1000/test",) or json.loads(printed.call_args.args[0]) != {"landing": "https://publisher.example/article/1"}:
    failed += 1
    print("FAIL --landing did not print the landing page of the DOI as JSON")
with patch.object(sys, "argv", [str(FETCH), "--landing", "arXiv:1706.03762"]):
    try:
        fetch.main()
    except SystemExit as error:
        reason = str(error)
    else:
        reason = ""
if "--landing takes a DOI" not in reason:
    failed += 1
    print(f"FAIL --landing took an arXiv id: {reason!r}")

with patch.dict(os.environ, {"READ_PAPER_HOSTS": "openalex.org"}), patch.object(fetch.OPENER, "open") as request:
    try:
        fetch.landing("10.1000/test")
    except urllib.error.URLError:
        refused = True
    else:
        refused = False
if not refused or request.called:
    failed += 1
    print(f"FAIL landing off the host list: refused={refused}, opened={request.called}")

print(f"Landing checks: {'FAIL' if failed else 'PASS'}")
if failed:
    sys.exit(1)
