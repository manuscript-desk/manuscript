# Scholarly API fixtures

These small fixtures were measured with keyless GET requests on 26 November 2026 using the generic user agent `Manuscript-Research/1.0`.
They retain two records and only the fields consumed by the parsers; OpenAlex authorships retain at most four author names.
No record or bibliography field was invented.

- OpenAlex: `https://api.openalex.org/works?search=photonic+low-+and+middle-income+countries+burden&per_page=2&select=id%2Cdoi%2Ctitle%2Cauthorships%2Cpublication_year%2Cprimary_location%2Copen_access%2Ccited_by_count`
- Crossref: `https://api.crossref.org/works?query.bibliographic=photonic+low-+and+middle-income+countries+burden&rows=2`
- Europe PMC: `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=photonic&format=json&pageSize=2`

Europe PMC timed out on several recording requests before returning a real response.
Backend failures are reported separately from empty search results.

## Crafted PDFs

`header-paged.pdf`, `header-p2-paged.pdf` and `right-js.pdf` are synthetic papers, not downloads, and each is built from the `.tex` file of the same name.
Build one from this folder with `pdflatex -interaction=nonstopmode NAME.tex` (pdfTeX 1.40.29 from TeX Live 2026), then delete the `.aux` and `.log` files.
pdfTeX writes PDF 1.5 with compressed object streams, so the raw bytes of a built file do not show the names inside those streams.

- `header-paged.pdf` prints the Mbuba and Newton title as a running header with a page number on both pages, over another paper's title and byline on page 1; it proves that a paged running header is not a title match, and the identity check refuses it.
- `header-p2-paged.pdf` has another paper's title and byline on page 1 and the paged running header only on page 2; it proves that the refusal holds when the header appears on one page only.
- `right-js.pdf` is the right Mbuba and Newton title and byline with a JavaScript open action in the catalogue, which pdfTeX stores in a compressed object stream; it proves that the jailed reader finds active content that the raw bytes hide, and that the PDF is saved only with the `active-content` flag.
