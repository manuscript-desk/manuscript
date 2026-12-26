# /// script
# requires-python = ">=3.10"
# ///
"""Download the open-access PDF of a paper.

Usage: fetch.py DOI|arXiv-ID|URL|PATH OUT.pdf
       fetch.py --prefetch-meta DOI OUT.pdf
       fetch.py --open-copies DOI
       fetch.py --landing DOI

Exit 0: OUT.pdf holds a PDF (an existing PDF at OUT.pdf counts).
Exit 2: no open copy found. Get the PDF through the browser and the library login.
--prefetch-meta prints one JSON line with the DOI, open copies, landing URL and lookup status on exit 2.
--open-copies prints {"copies": [...]}, the open-copy links that OpenAlex and Europe PMC list, and downloads nothing.
--landing prints {"landing": URL or null}, the landing page the doi.org handle record names, and opens no other host.
"""

import http.client
import ipaddress
import json
import os
import re
import shutil
import socket
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import Future, TimeoutError as FutureTimeout
from pathlib import Path

UA = "Mozilla/5.0 (compatible; read-paper/1.0)"
ARXIV = re.compile(r"^(?:arxiv:)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?/\d{7})$", re.I)
DOI = re.compile(r"^(?:https?://(?:dx\.)?doi\.org/|doi:)?(10\.\d{4,9}/\S+)$", re.I)
MAX_HOPS = 2
MAX_COPIES = 20
MAX_RECORD_BYTES = 2 * 1024 * 1024
MAX_PDF_BYTES = 100 * 1024 * 1024
DEFAULT_TIMEOUT = 40
EUROPEPMC_PREFETCH_TIMEOUT = 5.0
EUROPEPMC_OPEN_GRACE = 2.0
PDF_META = re.compile(r'<meta[^>]+name=["\']citation_pdf_url["\'][^>]+content=["\']([^"\']+)', re.I)


def allowed_host(host):
    # A caller such as the Manuscript agent sets READ_PAPER_HOSTS to keep every hop, redirects included, on its list.
    # Unset allows any public host for a person at the command line; set but empty allows none.
    # An entry "!host" refuses that host and its subdomains even when another entry covers a parent domain.
    raw = os.environ.get("READ_PAPER_HOSTS")
    if raw is None:
        return True
    hosts = [h.strip().lower() for h in raw.split(",") if h.strip()]

    def covers(entry):
        return host == entry or host.endswith("." + entry)

    if any(covers(h[1:]) for h in hosts if h.startswith("!")):
        return False
    return any(covers(h) for h in hosts if not h.startswith("!"))


def safe(url):
    parts = urllib.parse.urlsplit(url)
    if parts.scheme not in ("http", "https") or not parts.hostname:
        return False
    host = parts.hostname.lower().rstrip(".")
    if host == "localhost" or host.endswith((".local", ".localhost", ".internal")):
        return False
    if not allowed_host(host):
        return False
    try:
        port = parts.port
    except ValueError:
        return False
    if port not in (None, 80, 443):
        return False
    try:
        infos = socket.getaddrinfo(host, port or (443 if parts.scheme == "https" else 80), proto=socket.IPPROTO_TCP)
    except (socket.gaierror, UnicodeError, ValueError):
        return False
    # isPublicAddress in manuscript/src/lib/research/http.ts pairs with is_global: it may refuse more, never less, and http.test.ts checks that.
    return bool(infos) and all(ipaddress.ip_address(info[4][0].split("%")[0]).is_global for info in infos)


class SafeRedirects(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not safe(newurl):
            raise urllib.error.URLError(f"redirect to {newurl} refused")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def check_peer(sock):
    address = sock.getpeername()[0].split("%")[0]
    if not ipaddress.ip_address(address).is_global:
        sock.close()
        raise urllib.error.URLError(f"connection to {address} refused")


class PinnedHTTP(http.client.HTTPConnection):
    def connect(self):
        super().connect()
        check_peer(self.sock)


class PinnedHTTPS(http.client.HTTPSConnection):
    def connect(self):
        super().connect()
        check_peer(self.sock)


class PinnedHTTPHandler(urllib.request.HTTPHandler):
    def http_open(self, req):
        return self.do_open(PinnedHTTP, req)


class PinnedHTTPSHandler(urllib.request.HTTPSHandler):
    def https_open(self, req):
        return self.do_open(PinnedHTTPS, req, context=self._context)


OPENER = urllib.request.build_opener(SafeRedirects, PinnedHTTPHandler, PinnedHTTPSHandler)


def get(url, accept="*/*", limit=MAX_RECORD_BYTES, timeout=DEFAULT_TIMEOUT):
    if not safe(url):
        raise urllib.error.URLError(f"request to {url} refused")
    req = urllib.request.Request(url, headers={"User-Agent": UA, "Accept": accept})
    with OPENER.open(req, timeout=timeout) as resp:
        content_type = resp.headers.get("Content-Type", "")
        if "html" in content_type.lower():
            limit = min(limit, MAX_RECORD_BYTES)
        length = resp.headers.get("Content-Length")
        if length and int(length) > limit:
            raise ValueError(f"response too large (limit {limit} bytes)")
        body = resp.read(limit + 1)
        if len(body) > limit:
            raise ValueError(f"response too large (limit {limit} bytes)")
        return body, resp.geturl(), content_type


def openalex_work(doi):
    url = f"https://api.openalex.org/works/doi:{urllib.parse.quote(doi)}?select=open_access,best_oa_location,locations,ids"
    body, _, _ = get(url, "application/json")
    work = json.loads(body)
    if not isinstance(work, dict):
        raise ValueError("OpenAlex did not return a work")
    return work


def openalex_locations(work, *, include_closed_pdfs=False):
    locations = work.get("locations")
    for loc in [work.get("best_oa_location"), *(locations if isinstance(locations, list) else [])]:
        if not isinstance(loc, dict):
            continue
        for key in ("pdf_url", "landing_page_url"):
            url = loc.get(key)
            if isinstance(url, str) and url and (loc.get("is_oa") or (include_closed_pdfs and key == "pdf_url")):
                yield url


def openalex_oa_url(work):
    access = work.get("open_access")
    url = access.get("oa_url") if isinstance(access, dict) else None
    return url if isinstance(url, str) else None


def candidates_for_doi(doi, work=None):
    if work is None:
        try:
            work = openalex_work(doi)
        except Exception as exc:
            print(f"openalex lookup failed: {exc}", file=sys.stderr)
            work = {}
    urls = list(openalex_locations(work, include_closed_pdfs=True))
    ids = work.get("ids")
    pmcid = ids.get("pmcid") if isinstance(ids, dict) else None
    if isinstance(pmcid, str) and pmcid:
        number = pmcid.rstrip("/").rsplit("/", 1)[-1].upper().removeprefix("PMC")
        urls.append(f"https://europepmc.org/articles/PMC{number}?pdf=render")
    if oa_url := openalex_oa_url(work):
        urls.append(oa_url)
    urls.append(f"https://doi.org/{doi}")
    return list(dict.fromkeys(urls))


def europepmc_copies(doi, timeout=DEFAULT_TIMEOUT):
    query = urllib.parse.urlencode({"query": f'DOI:"{doi}"', "format": "json", "resultType": "core", "pageSize": "1"})
    body, _, _ = get(f"https://www.ebi.ac.uk/europepmc/webservices/rest/search?{query}", "application/json", timeout=timeout)
    copies = []
    for result in (json.loads(body).get("resultList") or {}).get("result") or []:
        if str(result.get("doi", "")).lower() != doi.lower():
            continue
        links = ((result.get("fullTextUrlList") or {}).get("fullTextUrl")) or []
        open_links = [link for link in links if link.get("availabilityCode") in ("OA", "F") and isinstance(link.get("url"), str)]
        copies += [link["url"] for link in sorted(open_links, key=lambda link: link.get("documentStyle") != "pdf")]
    return copies


def start_lookup(lookup, doi, **kwargs):
    future = Future()

    def run():
        try:
            future.set_result(lookup(doi, **kwargs))
        except BaseException as exc:
            future.set_exception(exc)

    # ThreadPoolExecutor joins its workers at interpreter exit, even after shutdown(wait=False).
    threading.Thread(target=run, daemon=True).start()
    return future


def lookup_result(future, label, timeout=None):
    try:
        return True, future.result(timeout=timeout)
    except FutureTimeout:
        pass
    except Exception as exc:
        print(f"{label} lookup failed: {exc}", file=sys.stderr)
    return False, None


def valid_copies(copies):
    return [url for url in dict.fromkeys(copies) if len(url) <= 2048 and url.startswith(("http://", "https://"))][:MAX_COPIES]


def openalex_copies(work):
    copies = list(openalex_locations(work))
    if oa_url := openalex_oa_url(work):
        copies.append(oa_url)
    return valid_copies(copies)


def open_copies(doi):
    openalex = start_lookup(openalex_work, doi)
    europepmc = start_lookup(europepmc_copies, doi)
    _, work = lookup_result(openalex, "openalex")
    copies = openalex_copies(work or {})
    _, links = lookup_result(europepmc, "europe pmc", timeout=EUROPEPMC_OPEN_GRACE if copies else None)
    return valid_copies(copies + (links or []))


def landing(doi):
    body, _, _ = get(f"https://doi.org/api/handles/{urllib.parse.quote(doi, safe='/')}?type=URL", "application/json")
    for value in json.loads(body).get("values") or []:
        data = (value or {}).get("data") or {}
        url = data.get("value") if value.get("type") == "URL" else None
        if isinstance(url, str) and len(url) <= 2048 and url.startswith(("http://", "https://")):
            return url
    return None


def try_url(url, out, hops=0):
    if not safe(url):
        print(f"  {url}: skipped, only public http and https links are fetched", file=sys.stderr)
        return False
    try:
        body, final, ctype = get(url, "application/pdf,text/html;q=0.9,*/*;q=0.8", limit=MAX_PDF_BYTES)
    except Exception as exc:
        print(f"  {url}: {exc}", file=sys.stderr)
        return False
    if not safe(final):
        print(f"  {url}: redirected to {final}, which is not a public http or https link", file=sys.stderr)
        return False
    if body[:5] == b"%PDF-":
        tmp = out.with_suffix(".part")
        tmp.write_bytes(body)
        tmp.rename(out)
        print(f"saved {out} from {final}")
        return True
    if "html" in ctype:
        m = PDF_META.search(body.decode("utf-8", "replace"))
        if m:
            pdf_url = urllib.parse.urljoin(final, m.group(1).replace("&amp;", "&"))
            if pdf_url != url and hops < MAX_HOPS:
                return try_url(pdf_url, out, hops + 1)
    print(f"  {url}: not a PDF ({ctype or 'unknown type'})", file=sys.stderr)
    return False


def main():
    args = sys.argv[1:]
    prefetch = bool(args and args[0] == "--prefetch-meta")
    if prefetch:
        args = args[1:]
    if len(args) != 2:
        sys.exit(__doc__)
    if not prefetch and args[0] in ("--open-copies", "--landing"):
        mode, value = args
        m = DOI.match(value.strip())
        if not m:
            sys.exit(f"{mode} takes a DOI")
        print(json.dumps({"copies": open_copies(m.group(1))} if mode == "--open-copies" else {"landing": landing(m.group(1))}))
        return
    ref, out = args[0].strip(), Path(args[1])
    doi_match = DOI.match(ref)
    if prefetch and not doi_match:
        sys.exit("--prefetch-meta takes a DOI")
    if out.suffix.lower() != ".pdf":
        sys.exit("output path must end in .pdf")
    local = not prefetch and Path(ref).is_file()
    if local:
        with Path(ref).open("rb") as source:
            if source.read(5) != b"%PDF-":
                sys.exit("local input must start with %PDF-")
    if out.exists() and out.read_bytes()[:5] == b"%PDF-":
        print(f"already have {out}")
        return
    out.parent.mkdir(parents=True, exist_ok=True)
    if local:
        shutil.copyfile(ref, out)
        print(f"copied {ref} to {out}")
        return
    if m := ARXIV.match(ref):
        urls = [f"https://arxiv.org/pdf/{m.group(1)}"]
    elif doi_match:
        doi = doi_match.group(1)
        if prefetch:
            started = time.monotonic()
            openalex = start_lookup(openalex_work, doi)
            europepmc = start_lookup(europepmc_copies, doi, timeout=EUROPEPMC_PREFETCH_TIMEOUT)
            handle = start_lookup(landing, doi)
            openalex_ok, work = lookup_result(openalex, "openalex")
            work = work or {}
            urls = candidates_for_doi(doi, work)
        else:
            urls = candidates_for_doi(doi)
    elif ref.startswith(("http://", "https://")):
        urls = [ref]
    else:
        sys.exit(f"cannot read {ref!r} as a DOI, arXiv ID, URL or file")
    for idx, url in enumerate(urls):
        if try_url(url, out):
            return
        if idx + 1 < len(urls):
            time.sleep(1)
    if prefetch:
        copies = openalex_copies(work)
        remaining = 0 if copies else max(0.0, EUROPEPMC_PREFETCH_TIMEOUT - (time.monotonic() - started))
        europepmc_ok, links = lookup_result(europepmc, "europe pmc", timeout=remaining)
        copies = valid_copies(copies + (links or []))
        landing_ok, landing_url = lookup_result(handle, "doi.org handle", timeout=0 if copies else 0.5)
        print(json.dumps({"doi": doi, "copies": copies, "openalexOk": openalex_ok, "europepmcOk": europepmc_ok,
                          "landing": landing_url, "landingOk": landing_ok}, separators=(",", ":")))
    print("no open PDF found; get it through the browser and the library login", file=sys.stderr)
    sys.exit(2)


if __name__ == "__main__":
    main()
