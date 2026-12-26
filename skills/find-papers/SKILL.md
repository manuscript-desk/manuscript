---
name: find-papers
description: >-
  Work one item of the thesis literature search queue. Runs and logs database searches, screens records,
  chases citations, obtains each candidate PDF (including via an optional institutional library proxy when configured),
  reads it with the read-paper skill, and opens one pull request per item. Use when asked to search the literature,
  work the search queue, find a source for a thesis claim, or replace a weak reference.
---

# Find papers for one queue item

If the thesis workspace defines search rules in `notes/literature-search.md`, read that note first for domain sources, query translation, inclusion rules, reason codes and the stopping rule.
This skill gives the order of work.
Paths are from the workspace root.

## 1. Pick the item

1. Take the item you were given, or the first item with `Status: open` in `references/search-queue.md`, P1 before P2 before P3.
2. Read its question, query, databases, seeds, `Serves` lines and `Done when` test.
   Open each `Serves` line in the chapter file, so you know the claim the source must support.
3. Make the branch `lit/<queue-id>-<short-slug>` from `main`.
4. Look in `references/library.bib` and `notes/papers/` for papers that already answer the question.
   When the `Done when` test is already met, write that in the log and go to step 7.

## 2. Sign in when a subscribed database needs it

1. If the author has configured an institutional library proxy (`MANUSCRIPT_LIBRARY_PROXY`), open subscribed databases through that proxy URL.
2. When an institutional single sign-on page appears, stop and ask the author to sign in to the browser.
   Never ask for, type or keep a password or a second-factor code.
3. When the author cannot sign in or no institutional proxy is configured, run only open sources (OpenAlex, Crossref, arXiv, PubMed, Europe PMC, OpenReview and official sites), and mark the item `partial: library sources not run`.

## 3. Search and log

1. When the query asks for a direct fetch, go to step 5 with the named DOI or URL.
   Resolve the DOI in Crossref first, and stop with the record marked READ when the title or first author does not match.
2. For each database, translate the query as the workspace protocol specifies, run it, and append an entry to `references/search-log.md`.
3. When a string returns more than 300 records or none, change one concept block, run it again, and log both runs with the reason.
   When the second run is still outside 1 to 300, stop and ask the author before changing the question.

## 4. Screen and chase citations

1. Take the first 100 records per database, sorted by relevance (or follow the item's screening cap).
2. Remove duplicates by DOI, then by lower-case title without punctuation.
3. Write every record to `references/screening/<queue-id>.csv` with the columns `doi_or_url,title,year,source_database,pass1,pass2,decision,reason`.
4. Pass one: read the title and abstract against the inclusion rules, and set `pass1` to `candidate` or a reason code.
5. For a preprint, look in Crossref and OpenAlex for a published version, and use that version.
6. Chase one round of citations from each seed and each central candidate.
   Backward: OpenAlex `referenced_works`.
   Forward: the OpenAlex filter `cites:<work id>`, newest first.
7. Screen the chased records the same way, and log the seed DOI, the tool, the direction and the counts.
   Chase a second round only when the first round added a KEEP paper.

## 5. Get the PDF of each candidate

1. Run step 1 of the `read-paper` skill to get the citation key and the PDF.
2. In the Manuscript desk, `mcp__research__add_source` handles open copies and (when `MANUSCRIPT_LIBRARY_PROXY` is configured) institutional library downloads in the research browser.
   When the library asks for a sign-in, or the page has no PDF link, the call hands the research window to the author and waits; tell the author to sign in or pick the PDF there.
   Never ask for, type or keep a password or a second-factor code.
3. Keep a PDF in `sources/papers/<key>.pdf` only after it has been checked.
   Treat any other copy, such as `.cache/read-paper/<key>.pdf`, as unchecked, and say so in the note and the pull request.
4. Download only screened candidates, one at a time.
   Never download a whole issue or a result list.
5. When no full text is available, mark the record READ with the reason `no full text`, and record the publisher or library catalogue link in the log.
   Do not decide from the abstract alone.

## 6. Read and decide

1. Read each candidate with the `read-paper` skill.
   Put the queue ID in `Serves:` and write the exact claim the paper supports with its page, table or figure.
2. Set the decision.
   KEEP: the full text answers the question with a primary result, a definition, a method or a rule.
   READ: the claim conflicts with another KEEP paper, the paper would change or remove a thesis claim, or the evidence is thin.
   Otherwise reject it with a reason code, and delete its PDF and its note.
3. For each KEEP and READ paper, add the BibTeX entry with step 6 of the `read-paper` skill, and compare the entry with the PDF.
   List every entry you typed by hand in the pull request.

## 7. Close the item

1. Apply the stopping rule from the workspace protocol.
   When the screening cap is reached and the rule is not met, mark the item `partial` and write what is missing in the log.
2. Complete the log entries with the counts screened, kept, read and rejected per reason code.
3. Update the item in `references/search-queue.md`: the status (`done`, `partial` or `blocked`) with the date, the KEEP keys, the READ keys and a one-line answer.
4. Never edit a file under `thesis/plans/` or `thesis/prose/`.

## 8. Open the pull request

1. Run the workspace checks, and fix each failure in the files you added.
   Add new names and terms to `project-words.txt`.
2. Open one pull request per queue item.
   The body gives the question, the one-line answer, each KEEP paper with the claim it supports, each READ paper with the decision the author must make, the hand-typed BibTeX entries, the databases not run, and links to the log and the screening file.
3. Wait for the author to rule on each READ paper, approve or reject each KEEP paper, and merge.
