---
name: read-paper
description: >-
  Read a research paper from a DOI, arXiv ID, URL or PDF. Gets the PDF, extracts the text, crops every figure and
  table, makes you look at each one, and writes a structured note that records what each figure shows and how it is
  designed, plus a BibTeX entry taken from the DOI record. Use when asked to read, review, summarise or take notes on
  a paper, or when a search-queue item needs a paper read.
compatibility: Needs Python 3.10 or newer, network access, and uv (or pip) to install PyMuPDF.
---

# Read a paper

Paths that start with `scripts/` or `assets/` are in this skill's folder.
Other paths are from the workspace root.
Run each script with `uv run <script>`.
Without uv, run `python3 -m pip install --user PyMuPDF` once, then `python3 -I <script>`.

## 1. Get the citation key and the PDF

1. Find the DOI.
   Look on the landing page, in the PDF, or search Crossref by title.
2. Run `uv run scripts/bib.py key <DOI>` and use what it prints as `KEY` for every path below.
   With no DOI, make the key by hand as first-author surname, year and first title word, all lower case, for example `smith2024perovskite`.
3. In the Manuscript desk, call `mcp__research__add_source` with the DOI, arXiv ID or public page URL, the expected title and optional first author, and use its returned key.
   It imports the real entry, downloads an open PDF with `scripts/fetch.py` into a quarantine folder outside the workspace, and checks it in a jail before saving `sources/papers/KEY.pdf`.
   For a DOI or arXiv ID that this plain client gets no PDF for, it then opens the open copies that OpenAlex and Europe PMC list in the research browser, in a window with no saved sign-in, and takes one downloaded PDF through the same quarantine and checks.
   A saved PDF's line names the route that got it, `(open copy over plain HTTP)` or `(open copy through the research browser)`, and when neither route got a PDF, the reply gives the reason of each.
   The checks cover the size, the `%PDF-` header, the `%%EOF` tail, and a title on the first two pages over a byline that names the record's first author first.
   When it reports `saved`, `present` or `doubtful`, `PDF` below is `sources/papers/KEY.pdf`, the checked copy.
   Report a `doubtful` identity and an `active-content` flag to the author, and mention an `embedded-file` note, which means the PDF carries an attached file.
   It refuses a different paper and revalidates an existing PDF before calling it present.
   For a public page URL it prints the page in the research browser instead and checks that the record's title phrase appears near the top of page one.
   It then reports `PDF: page snapshot saved at sources/papers/KEY.pdf.`, `PDF: page snapshot present at sources/papers/KEY.pdf.` or `PDF: page snapshot not saved. <reason>`, and a saved or present snapshot is `PDF` below.
   When the library already holds the URL in an entry that is not an `@online` entry with no DOI, such as a hand-written `@misc`, it saves no snapshot and says so, because `check_source` checks that entry's PDF by title and first author.
   When an institutional library proxy (`MANUSCRIPT_LIBRARY_PROXY`) is configured and no open copy exists, it opens the paper through that library proxy in the research browser with the author's saved sign-in; a library sign-in, or picking the PDF by hand, is handed to the author in the research window while the call waits.
   A PDF saved this way names the route `(through the institutional library)` in its line.
   Never ask the author for a password or a second-factor code, and never type one.
   Never write or edit a `.pdf` with an agent write tool, or use an output path inside `sources/papers/` or a folder above it for a skill script.
   You may read a saved PDF there as a script input.
   Outside the desk, where the research tool is not available, run `uv run scripts/fetch.py <DOI, arXiv ID, URL or local path> .cache/read-paper/KEY.pdf`.
   That copy is unchecked, so `PDF` below is `.cache/read-paper/KEY.pdf`; report its location and never save it into `sources/papers/` yourself.
   Skill scripts write only inside `.cache/`, as a plain output path that is not a link or a hard-linked file, and take no unquoted `*`, `?` or `[`.
   When `READ_PAPER_HOSTS` is set to a comma-separated host list, every request and redirect in `fetch.py` and `bib.py` must stay on those hosts, including OpenAlex lookups and DOI records.
   An entry `!host` refuses that host and its subdomains even when another entry covers a parent domain.
   Both scripts also refuse non-public addresses and ports other than 80 and 443, and a set but empty list allows no host.
4. When `add_source` reports no open or library copy, or `fetch.py` exits with code 2, no open copy exists, so obtain the paper through the author's institutional library.
   Report the DOI as needing the library and give the author the DOI link (or proxy link if `MANUSCRIPT_LIBRARY_PROXY` is set).
   When an institutional sign-in page appears in your browser, ask the author to sign in; never ask for, type or keep a password or a second-factor code.
   Download that one PDF into `.cache/read-paper/KEY.pdf`, which is then `PDF` below.
   That copy is unchecked: before you read it, check that its first page shows the record's title and first author, and give the note's `PDF:` field as `.cache/read-paper/KEY.pdf (unchecked library copy)`.
   To keep the paper, the author saves the PDF as `sources/papers/KEY.pdf`, and you call `mcp__research__add_source` again with the same reference.
   It revalidates the saved file and reports it present, doubtful or refused; read and commit `sources/papers/KEY.pdf` only when it is present or doubtful.
   Never pay for a paper and never use a shadow library.
   When the library has no access, stop and report the DOI as needing an inter-library request.

## 2. Extract

Run `uv run scripts/extract.py PDF .cache/read-paper/KEY`, with `PDF` from step 1.
It prints `meta.json` and writes:

- `text.md`, the full text with a `## Page N` heading per PDF page.
- `figures.json`, one item per figure, table or unlabelled graphic, with its page, caption, crop file and crop method.
- `figures/`, one PNG crop per item.
- `pages/`, a render of every page that holds an item.

The run deletes and rebuilds the output folder, so you can repeat it.

## 3. Read

1. Read `text.md`.
   For a paper of 30 pages or less, read all of it.
   For a longer work, read the abstract, introduction, methods, results and conclusion, and every section the thesis needs.
2. Open every crop listed in `figures.json` as an image and look at it.
   In Claude Code the Read tool shows a PNG.
   In other agents, use the image viewer or open the file in the browser.
   Do not describe a figure that you did not open.
3. When `meta.json` lists an item under `needs_page_check`, or a crop looks cut off or holds the wrong thing, open its `page_render` and read the figure from the full page.
4. `meta.json` lists under `missing_numbers` each figure or table number that the numbering skips, such as Figure 7 between 6 and 8.
   Find each one in the page renders.
   Also look for any other figure that a page render shows and `figures.json` does not list.
5. To read small labels or values, run `uv run scripts/zoom.py PDF <page> .cache/read-paper/zoom.png <x0 y0 x1 y1>` with a box from the item's `bbox`, and open `.cache/read-paper/zoom.png`.

Look at each figure for its content and for its design:

- What is plotted, from which data, in which units.
- The chart type, and whether it suits the data.
- Axes: linear or log scale, ranges, a truncated or broken axis, units.
- Encodings: which variable each position, colour, shape, size or line style carries, and whether the colours are safe for colour-blind readers.
- Panels: their order and what each comparison puts side by side.
- Uncertainty: error bars, shaded bands or box plots, and what they show (SD, SE, CI, range).
  The caption or the methods usually says which; write "not stated" when nothing does.
- Annotations, significance marks and sample sizes on the figure.
- Values that only the figure gives: read them off the axes and mark them "approx.".
- Whether the figure supports the claim the text makes of it.

## 4. Write the note

1. Copy `assets/note-template.md` to `notes/papers/KEY.md` and fill in every field.
   In `PDF:`, write `sources/papers/KEY.pdf`, where a kept paper goes, even while the PDF waits in `.cache/read-paper/KEY.pdf` for the author to copy it, because `.cache/` is not kept.
   Write `not kept` when the paper is not kept.
2. Write one sentence on each line.
3. Give each result its number, unit, spread and page, as `(p. 6)` or `(Table 2, p. 6)`.
   Use the PDF page numbers from `text.md`.
   When the printed page numbers differ, add a line under the title such as `- Printed pages: PDF page 1 is page 710.`
4. Give each figure section a level-3 heading that starts with the `id` from `figures.json`, for example `### Figure 3 (p. 6)` or `### Unlabelled p11-1 (p. 11)`.
   For an unlabelled item, say what it is in `Shows:`.
   For a figure from `missing_numbers` or one you found yourself, use its own label, for example `### Figure 7 (p. 10)`.
5. Keep what the authors claim apart from what you judge.
6. Put the thesis file and line, or the queue ID, in `Serves:`.
7. Under `## Quotes`, write each quote as `- "exact words" (p. N).` with the PDF page from `text.md`, copying the words, case and punctuation as printed, with no ellipsis.
   In the Manuscript desk, call `mcp__research__check_source` with the key, the quote, its page and the claim instead of writing the line.
   It writes the line itself, in the page's own words, only when the words are on a page of the saved PDF or run across one page break (cited as `pp. N–N+1`), names the page when it is another one, and changes nothing when the line is already there.
   It also compares the entry with `bib.py record` and checks that the PDF is the paper, and it names every number in the claim that the quote does not state.
   Whether the quote supports the claim stays your judgement.

## 5. Check the note

Run `uv run scripts/check_note.py notes/papers/KEY.md .cache/read-paper/KEY/figures.json`.
Fix every gap it lists and run it again until it prints `note complete`.

## 6. Add the BibTeX entry

Add the entry only when the paper is kept.
Run `uv run scripts/bib.py add <DOI>`.
It reads the DOI registry's CSL-JSON record, treats every value as plain text, escapes it for TeX, sets the key, and appends the entry to `references/library.bib`.
It removes hidden characters, names any unassigned code point on stderr, and refuses a record whose DOI, URL or arXiv field holds a backslash, a brace or a space, or whose text has more than 30 combining marks in a row.
Which code points count as unassigned follows the Unicode version of the running Python, so a newer Python keeps characters that an older one removes.
It writes Greek letters, the minus sign, sub- and superscript digits, primes and common maths symbols that the thesis fonts cannot set as fixed TeX macros.
In `pages` a minus sign, raised or lowered too, is a range separator like any dash and becomes `--`.
A character with no such macro, such as Chinese text, is written as it is, and stderr names its code point and field: `make pdf` then stops until the author changes the font setup or the entry.
Known limit: it decodes entities before it reads tags, so `n&lt;m and k&gt;p` loses `m and k` as if `<m and k>` were a tag.
It changes nothing when the DOI is already in the file.
For a public web page, run `uv run scripts/bib.py add-page <URL>` to append an `@online` entry from the page's own metadata, with today's access date.
It reuses an existing URL, refuses query strings, strips fragments, and checks every request and redirect against public addresses and `READ_PAPER_HOSTS` when set.
Run `uv run scripts/bib.py record <DOI or URL>` to print the registry's record of a DOI, or a page's own metadata, as JSON; it changes nothing, so you can compare it with an entry.
DOI records use the same redirect, host and public peer checks as pages.
Pages and DOI records have a 2 MiB response limit; PDF downloads have a 100 MiB limit.
Page metadata is limited to 50 authors of at most 200 characters each and a 500-character title, and a bare document title needs an author, publisher or date to count as a source.
In the Manuscript desk, use `mcp__research__add_source` with `{ ref, expect: { title, author? } }`, where the title gives two words of at least four letters, or one with an author; every such title word must occur in the record after normalisation, and the author has at most six words ending with the whole family name, every word of a compound or hyphenated one included, or an organisation's whole name or acronym, instead of running either addition command through the shell.
The tool refuses a record that does not match the expectation and reports its actual title, first author and year without changing the library.
For a work with no DOI, copy each field from the PDF title page and add `note = {No DOI; entry from the PDF title page}`.
Never write a field that the DOI record or the PDF does not give.

## Rules

- Do not copy a figure from a paper into the thesis.
  Cite it, and redraw it with attribution or get permission.
- Keep `.cache/` out of commits.
  Commit the validated PDF saved by the research tool, the note and the BibTeX entry.
- Run the workspace checks before each commit.
