# References

Use the `dataDir` reported by `verify.mjs board -- workspace show --json` for this instance.

The author manages real sources in a third panel tab, cites a sentence by drag or keyboard and opens the paper, DOI or notes from a row or citation chip.
Numbers belong to the shown PDF, while citations in uncompiled plans show an author and year.

## Sub-features

- `references-list` filters labelled rows and groups them as In the PDF, Waiting for the next build, Planned or Not cited.
  The filter and the sentence picker find a raised or lowered character by its plain form, so `co2` finds a title with CO₂.
- `references-drag` previews placement and writes a citation at one sentence or plan item's exact line.
- `references-keyboard` chooses the same target through the sentence picker and returns focus to More.
- `references-chip` shows the PDF number and removes one key from a command, with Undo.
- `references-go` focuses a visible Section target or reveals the source file and line in LaTeX.
- `references-source` opens a paper, DOI or notes from a row or chip.
- `references-add` imports registry metadata from a DOI, doi.org link or arXiv link, and reuses an existing DOI without a write.
  When `bib.py` warns that the thesis fonts cannot set a character of the new entry, each warning stays as a toast until the author closes it.
- `references-remove` removes an unused entry with Undo and refuses cited entries, including a wildcard `nocite`.
- `references-build` retains the shown numbers during a rebuild or failure and reports missing keys at the top.
- `references-held` hides targets and holds every write while an agent works.
- `references-evidence` shows each row's record, PDF and quote states, derived from the library entry, `sources/papers/<key>.pdf` and the quote lines in `notes/papers/<key>.md`, and refreshes a changed quote line without a reload.

## How to get to it (user POV)

- Open a desk and choose the References panel tab.
- Open a citation chip and choose Show in references.
- Open a row's More menu and choose Cite in a sentence… for keyboard citation or on a phone.
- Drop a browser link on References to open the Add source dialogue with that link filled in.

## Driving it with verify.mjs

Preconditions:

- Follow the instance and evidence rules in [README.md](./README.md).
- Use the real Song and Rashid entries in the scratch clone's library.
- Take row and target names from `verify snapshot -i` before dragging.
- Start with `verify open /s/literature-background-modalities`, then `verify click --role tab --name References`.

Capture the list with `verify shot references-list` and `verify snapshot -i --out references-list.txt`.
Run `verify fill --role textbox --name "Filter references" --value Song` and require only matching rows, then clear it with the same command and `--value ''`.

Run `verify drag --role listitem --has "Song et al." --to-role group --to-has "Cite here:" --to-nth 1`.
Require a citation chip and a toast with Undo, and inspect `git -C <clone> diff` for one citation before the target line's final punctuation.
Capture the result with `verify shot references-drag`.
On a compiled target, wait with `verify wait --role button --has "Citation [" --nth 1`, then compare the chip with that key's number in the retained build record and the actual PDF text.
On an uncompiled plan, require the author-year chip and the Planned group instead.

For keyboard citation, run `verify focus --role button --name "More for Rashid et al. 2018"` and `verify press Enter` twice, because the open menu already focuses Cite in a sentence….
Require `dialog "Cite in a sentence"`, fill its combobox with `verify fill --role combobox --name Sentence --value '<target words>'` and run `verify press Enter`.
Require the same citation edit and focus returned to More.
Repeat that target selection and require no duplicate key or second file change.

Open a chip with `verify click --role button --has "Citation [" --nth 1` and run `verify click --role menuitem --name "Remove from this sentence" --nth 1`.
Inspect the clone's diff for removal of only that key, then run `verify click --role button --name Undo` on the toast and require the exact previous line.
Capture both states with `verify shot references-chip-removed` and `verify shot references-chip-restored`.

Expand a source with `verify click --role button --has "Chen et al. 2024 Perovskite"`, because `More for Chen et al. 2024` also has the label, and choose a use with `verify click --role button --name Go --nth 1`.
Require Section to show and ring that target in the primary colour, or LaTeX to select the site's own file and line when the target is elsewhere or hidden by the plan filter.
Open More and choose `verify click --role menuitem --name "Open paper"`, then inspect the new tab for the local PDF.
Repeat with Open DOI (external DOI resolver); Open notes opens a `vscode://file` URL rather than a browser tab, so prove its target from the app or menu without expecting a headless Chrome tab.
Use the corresponding chip menu actions for the same paper and DOI paths.

Run `verify click --role button --name "Add source"`, then `verify fill --role textbox --name "DOI or doi.org link" --value 'https://doi.org/10.3390/s18113721'` and `verify click --role button --name Add`.
For an existing entry, require Already in the library and no diff.
To verify a new import, remove the uncited Rashid entry through its More menu in this scratch clone, repeat the DOI import and require registry metadata, an Added mark and Undo.
Undo that import and compare the library bytes with the file before the import.
Try an invalid DOI and require an error in the dialogue with no invented entry.
For a browser-link drop, drop a real doi.org or arXiv link onto References and require the same dialogue with its input filled in.

Try Remove from library while a source has uses and require it to stay disabled with the cited-place explanation in the expanded row.
For a wildcard check, put `\nocite{*}` in a scratch source through LaTeX, require the uses to include that file and line and require removal to remain unavailable.
For numbering failure, use the LaTeX recipe to break a scratch build and require the last PDF's numbers, the failure status and Open main.tex.
For a missing key, insert a missing literal key through LaTeX and require one problem row and a chip with a red warning icon on a 10% red fill.
Capture each result with `verify shot` and retain its matching source diff or build record.

## Evidence

Handles:

- `list "Evidence for <label>"` under a row's title, with one unnamed `listitem` per part, so read it with `verify text --role list --name "Evidence for <label>"`: `Record: matches`, `Record: differs in <fields>` or `Record: not checked`; `PDF: same paper`, `PDF: doubtful`, `PDF: different paper`, `PDF: entry has no author`, `PDF: none`, `PDF: no text layer`, `PDF: unreadable` or `PDF: not checked`; and `Quotes: N found, M not found`, `Quotes: N not checked`, `Quotes: not checked` (a note that is not read), `Quotes: no note` (no note at `notes/papers/<key>.md`) or `Quotes: none` (a note with no quote lines).
- An amber dot, `img "needs attention"`, inside the item of each part that needs the author: a record that differs, a PDF that is doubtful, another paper, unmatched, without text or unreadable, quotes not found, and a note that is not read.
- In the expanded row, `list "Quotes not found for <label>"` with one item per quote line not found, its stated page and why.
- An entry with no PDF, no note and no record check has no evidence list.

Recipe (no agent run, so no cost):

1. Start with `verify open /s/literature-background-modalities` and `verify click --role tab --name References`.
   The first check of each PDF runs in the background, so both rows first read `PDF: not checked` and `Quotes: 2 not checked`; run `verify wait --text "Quotes: 2 found, 0 not found" --timeout 90`.
   Run `verify text --role list --name "Evidence for Song et al. 2023"` and the same for `Rashid et al. 2018`, and require `PDF: same paper` and `Quotes: 2 found, 0 not found` for both: their notes state pp. 9, 9, 1 and 12.
   Require `Record: not checked` for both, because only the agent's `check_source` fetches a record.
   Capture `verify shot references-evidence` and `verify snapshot -i --out references-evidence.txt`.
2. Edit one quote word in the clone, for example `sed -i '' 's/is a lightweight solution/is a heavyweight solution/' <clone>/notes/papers/chen2024perovskite.md`.
   Without a reload, run `verify wait --text "Quotes: 1 found, 1 not found"` and require the second row to keep `Quotes: 2 found, 0 not found`.
   Expand the row with `verify click --role button --has "Chen et al. 2024 Perovskite"` and require `verify text --role list --name "Quotes not found for Chen et al. 2024"` to give the changed line and `not found on p. 9 or any other page`.
   Capture `verify shot references-evidence-not-found`, then switch `switch "Dark theme"` and capture the dark state too.
3. Restore the word with `git -C <clone> checkout -- notes/papers/chen2024perovskite.md`, run `verify wait --text "Quotes: 1 found, 1 not found" --gone` and require `Quotes: 2 found, 0 not found` again; the result comes from the cache, so the folder in step 5 gains no file.
4. For a record state, run the `check_source` journey in [Research](./research.md) and require `Record: matches` on the row it checked.
5. Require `ls <dataDir>/research/evidence/` to hold the results as JSON files named by 64 hexadecimal characters, and `git -C <clone> status --short` to show no change, because the isolated data folder is ignored.

## Gotchas

- Only the private row payload activates Section targets, while its plain text lets CodeMirror and outside editors insert at their native drop position.
- Numbers can change after a build, so take the chip's current accessible name from a fresh snapshot.
- The picker lists this desk's targets, including plan items, and has no mid-sentence placement.
- A source must be uncited before removal, and neither removal nor its Undo deletes papers or notes.
- Agent runs and DOI lookups are real in the scratch instance, so retain their failures as failures and follow the existing run rules.
- Paper and DOI actions open another tab, which the instance's Chrome cleanup removes.
- The evidence line has no controls, so the References panel stays author-only and the drive policy is unchanged.
- These journeys are a verification recipe, not a record of completed browser proof.
