# Add research sources

The research subsystem imports real bibliography records, validates open and library PDFs inside the macOS PDF jail, checks quotes against saved PDFs and browses allowed academic hosts in an isolated research browser.

## Sub-features

- `research-find` searches OpenAlex, Crossref and Europe PMC for candidate records without a model or browser.
- `research-add` imports real records from OpenAlex, Crossref, Europe PMC or doi.org without inventing metadata.
- `research-open-pdf` saves an open PDF only after jailed text extraction and title-and-author validation.
- `research-page-snapshot` keeps a validated printed copy of a cited web page.
- `research-browser-wall` confines headless and headed research traffic to allowed HTTPS hosts.
- `research-pdf-guard` serves saved PDFs with a sandbox policy and keeps PDF writes confined to `sources/papers/`.
- `research-browse` opens, reads, follows, clicks and searches on allowed hosts in the research browser, signed out in a browse tab of its own that holds none of the profile's saved sign-ins, with no view of a sign-in page.
- `research-open-copy` gets the open copy that OpenAlex or Europe PMC lists through the research browser in a cookie-less context when the plain client gets no PDF, and validates it like any other PDF.
- `research-library` gets a DOI's PDF through an opt-in institutional library proxy (`MANUSCRIPT_LIBRARY_PROXY` / `MANUSCRIPT_LIBRARY_IDP`) in the research browser's signed-in default context when configured and no open copy exists, and validates it like any other PDF.
- `research-handover` hands the research window to the author when a configured library proxy asks for a sign-in or the page has no PDF link, and waits inside the one call until completed or skipped.
- `research-check-source` checks an entry against its record and its PDF against the entry, finds a quote on its stated PDF page, and writes a found quote under `## Quotes` in the paper's note.

## How to get to it (user POV)

- Open the References tab on any section desk to inspect evidence badges, import DOIs and open saved PDFs.
- Run the research subsystem proofs below directly against `manuscript/`.

## Driving it with verify.mjs

Preconditions:

- Node 22 or newer, `npm ci` in `manuscript/`, and for macOS PDF jail proofs: `sandbox-exec`, Python 3 and `uv`.
- Run `npm test -- src/lib/research/research.test.ts` to verify trusted bibliography imports and write guards.

- **Host policy (`research-browser-wall`).** Run `npm test -- src/lib/net/host-policy.test.ts` and `make test-skills`.
  The tests compare derived hosts with refusal help and the source-page parser, including configured extra hosts and opt-in institutional proxy settings (`MANUSCRIPT_LIBRARY_PROXY`, `MANUSCRIPT_LIBRARY_IDP`), and confirm `fetch.py` refuses sign-in hosts even under a parent domain rule.
- **Find scholarly sources (`research-find`).** Run `npm test -- src/lib/research/search.test.ts src/lib/research/http.test.ts src/lib/research/search-safety.test.ts`.
  For live network verification, run `RESEARCH_LIVE=1 npm test -- src/lib/research/live.test.ts --silent=false`.
- **Open PDFs and PDF jail (`research-open-pdf`, `research-pdf-guard`).** Run `make pdf-reader` once first, then run `npm test -- src/lib/research/check.test.ts src/lib/research/pdf-download.test.ts src/lib/research/pdf-acquisition.test.ts src/lib/research/pdf-reader.test.ts src/app/api/bibliography/paper/route.test.ts`.
  Require the macOS PDF jail tests (socket denial, outside read/write denial, CPU/memory/wall limits, active-content flag and identity checks) and PDF route sandbox headers (`Content-Security-Policy: sandbox`, `X-Content-Type-Options: nosniff`) to pass.
- **Research browser wall and lifecycle (`research-browser-wall`, `research-page-snapshot`).** Run `node scripts/check-research-wall.mjs`, `node scripts/check-research-wall.mjs --each-flag` and `node scripts/check-research-lifecycle.mjs`.
  Run `npm test -- src/lib/browser src/lib/research`.
- **Browse and open copies (`research-browse`, `research-open-copy`).** Run `npm test -- src/lib/browser/browse.test.ts src/lib/research/open-copy.test.ts`.
  Require credential/sign-in refusals, cookie-less open-copy isolation and redaction of account paths.
- **Opt-in institutional library proxy (`research-library`, `research-handover`).** Run `npm test -- src/lib/research/library-route.test.ts src/lib/browser/session.test.ts src/lib/browser/cdp.test.ts src/app/api/research`.
  Confirm that when `MANUSCRIPT_LIBRARY_PROXY` is unset the library rung is inactive and no institutional sidebar entry is shown, and when configured against the local fixture proxy the sign-in handover and PDF acquisition work end to end.
- **Source and quote checks (`research-check-source`).** Run `npm test -- src/lib/research/check-source.test.ts src/lib/research/quote-notes.test.ts src/lib/research/evidence-store.test.ts`.

## Gotchas

- `RESEARCH_LIVE=1` tests require live network access and are skipped by default in offline runs.
- macOS PDF jail tests require `sandbox-exec`, Python 3 and `uv` warmed via `make pdf-reader`.
- Never hardcode institutional proxy hostnames in tests or defaults; configure them explicitly via `MANUSCRIPT_LIBRARY_PROXY` and `MANUSCRIPT_LIBRARY_IDP`.
