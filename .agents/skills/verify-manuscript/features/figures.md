# Figures

<!-- cspell:words dialog includegraphics endinput Zürich -->

The author browses figure files and their placements in the fourth panel tab, sees source problems and opens the matching LaTeX lines.
The tab adds PNG, JPEG or PDF files, places and moves labelled floats, edits captions and offers Undo while numbers follow the shown PDF.

## Sub-features

- `figures-list` groups placements as In the PDF, Waiting for the next build or Planned, and lists Not placed files and Wanted plan items.
  The filter finds a raised or lowered character by its plain form, so `h2o` finds a caption with H₂O.
- `figures-problems` shows missing files, case differences, duplicate labels and source problems with a jump to their lines.
- `figures-go` opens a placement, reference or wanted item's exact source file and line in LaTeX.
- `figures-add` uploads a checked image without overwriting, with a folder and portable filename.
- `figures-place` inserts a labelled figure or image table at the end of a chosen prose or plan heading.
- `figures-move` moves a planned float into prose and removes its plan copy under one lock.
- `figures-caption` edits the caption source while preserving the label and returns focus to More.
- `figures-undo` restores an unchanged text edit or removes an untouched upload that is not in use, from the toast or from the panel's `button "Undo the last change"`.
- `figures-build` reads numbers and string page values from the retained build and preserves the last PDF's facts after failure.
- `figures-held` disables write controls and holds commands while the writing agent works.

## How to get to it (user POV)

- Open any desk and choose the Figures tab after References.
- Expand a row with Details to see the preview, caption, origin note, placement and reference links.
- Open More to place an unplaced file, move a planned float, edit a caption, copy a reference or path, or open the file.
- Choose Add figure or drop a file on the panel to open the upload dialogue.

## Driving it with verify.mjs

Preconditions:

- Follow the scratch-instance and evidence rules in [README.md](./README.md).
- Use the instance's clone for every source edit and retain `git -C <clone> status --short figures thesis` beside the screenshots.
- Use `<clone>/figures/supplement/supp-fig-19.png` as a real upload fixture, or record another existing PNG if that file has moved.
- Start with `verify open /s/literature-background-modalities`, then `verify click --role tab --name Figures`.
- Take row, menu and Undo names from `verify snapshot -i` when a recipe uses more than one write.

Capture the groups with `verify shot figures-list` and `verify snapshot -i --out figures-list.txt`.
Run `verify fill --role textbox --name "Filter figures" --value supplement` and require only matching rows, then clear the field with `--value ''`.
Expand a row with `verify click --role button --name 'Details for <title>'` and require its origin note and Placed in and Referenced in lists.
Run `verify click --role button --name 'Go to <path> line <n>'` and require LaTeX to show that source and line, then return with `verify click --role tab --name Figures`.
Capture the result with `verify shot figures-go`.

Run `verify click --role button --name "Add figure"` and require `dialog "Add figure"`.
Run `verify upload --css 'input[type=file][aria-label="Figure file"]' --file '<clone>/figures/supplement/supp-fig-19.png'`.
Set the destination with `verify fill --role combobox --name Folder --value verify` and `verify fill --role textbox --name "File name" --value verify-figure.png`.
Run `verify click --role button --name Add`, then `verify wait --role listitem --name 'verify/verify-figure.png, not placed'`.
Capture `verify shot figures-add` and compare the new clone file's bytes with the upload fixture.
Return to Figures and try the same upload again, requiring Already in the library and no second file.
For an upload Undo, choose the matching toast's Undo with `verify click --role button --name Undo --nth <n>` and require the new unused file to disappear.
Repeat the upload before the placement recipes if Undo removed it.

Run `verify click --role button --name 'More for verify/verify-figure.png'`, then `verify click --role menuitem --name 'Place in a section…'`.
Require `dialog "Place figure"` with the open desk's Section selected and Prose selected by default.
Set `verify fill --role textbox --name Caption --value 'A diagram from the report.'` and `verify fill --role textbox --name Label --value fig:verify-figure`.
Run `verify click --role button --name Place` and require the placed label, a toast with Undo and one float block in the clone's prose diff.
Capture `verify shot figures-place` and `git -C <clone> status --short figures thesis`.
For an image table, choose `verify click --role radio --name Table` before Place and require a tab: label and a caption above the include in the diff.
Use the matching toast's Undo and require the exact previous prose text.

Repeat Place with `verify click --role radio --name Plan` and the same figure label.
Open its More menu with `verify click --role button --name 'More for fig:verify-figure'` and choose `verify click --role menuitem --name 'Move into prose…'`.
Require `dialog "Move into prose"`, then run `verify click --role button --name Move`.
Require one prose copy and no plan copy in `git -C <clone> diff -- thesis`, and capture `verify shot figures-move`.
Use the matching Undo and require the original plan block and no prose copy.
For caption editing, choose `verify click --role menuitem --name 'Edit caption…'` from the current labelled row's More menu.
Require `dialog "Edit caption"` with the caption source prefilled, change it with `verify fill --role textbox --name Caption --value 'A new diagram caption.'` and run `verify click --role button --name Save`.
Require the label to stay unchanged and focus to return to More, then Undo and compare the old caption lines.
Capture `verify shot figures-undo` after each restored state.

Place the fixture in prose again and wait with `verify wait --role list --name 'In the PDF'`.
Use `verify board -- workspace show --json` to get the clone's `cacheDir`.
Compare its displayed number (`Figure N` or `Table N`; the row does not display the page number) with that label's `floats` entry in the shown build record under `<cacheDir>/latex/builds/` and the actual PDF.
Capture `verify shot figures-build`.
Use the failure steps in [LaTeX tab](./latex-tab.md) and require the last good PDF's numbers and the plain failed-build status.

For problems, use the LaTeX source-edit recipe in the clone to plant `\includegraphics{verify/missing.png}` and a duplicate figure label.
Return to Figures and run `verify wait --role list --name 'Figure problems'`, then `verify snapshot -i --out figures-problems.txt`.
Click the missing-file button by its exact sentence from that snapshot and require its LaTeX source and line.
Capture `verify shot figures-problems` and restore the planted source edits.
For an agent hold, use the planted-lock or real-run preconditions in [LaTeX tab](./latex-tab.md), return to Figures and require the agent-working status and disabled Add, Place, Move and Edit caption controls.
Capture `verify shot figures-held`, release only that recipe's lock or finish its run, and require the write controls to return.
End with `verify errors` and retain the final clone diff or status beside the screen evidence.

## Gotchas

- HEAD has no figure problems, so problem proof needs a planted edit in the scratch clone.
- A typed `/figures/` URL can return 403 because it lacks the in-page request context, so use Open file from the row.
- PDF previews appear as first-page images on a white background once the row nears the viewport.
  Expand the row and check that Open file still opens the original PDF.
  If rendering fails, the row shows a grey PDF tile and keeps the link.
  The Experiment Sheet uses the same image and fallback, and the link retains the figure caption as its accessible name.
  On Linux or with the helper folder absent in the scratch checkout, expect the grey tile and zero helper spawns.
  The static `sandbox-exec` profile wraps the Swift CoreGraphics helper and denies writes, network, forks and other executable files.
  Check the 16 MiB input cap, 384 MiB helper footprint, 12-second wall and 13-second CPU limits, 512 MiB parent RSS backstop, 15-second parent wall kill, and 4 MiB and 1,536-pixel PNG caps with `make test-pdf-thumb` and the preview unit tests.
  Check that the cache stores the PNG or a fixed permanent failure by content and renderer version and that a transient jail error starts a 60-second cooldown without a marker.
  Native PDF and ImageIO failures can stop the helper watchdog, so the jail and parent backstops still matter.
  A hostile PDF can use one core at reduced priority once per cache key, a crash can leave a diagnostic report, and an empty render is white.
  The jail uses the deprecated `sandbox-exec`; there is no fallback outside the jail.
- The caption check promises that no command runs, no file is read or written and no hidden character is written; it does not promise that the build passes, so a caption that breaks the build shows the build error and Undo restores the old text.
- A command the check does not list, such as `\endinput` or `\verb`, is refused by name, `^` belongs inside maths only, `_` inside maths or a key, and `^^`, every mark, separator, control or format character and every private use, unassigned or surrogate code point except space, tab and line feed, such as U+0000, U+00A0 or U+200B, are refused anywhere.
- The check also refuses some common build breaks, such as `\emph x`, `\'{}`, `$\left( x$`, `$$x$$`, `\num{e}` or a character the PDF cannot print such as `≤`, but it leaves `$a^b^c$` and the order of SI units to the build.
- A float needs a label before Move or Edit caption is enabled, and a short or repeated caption, or one that holds the label, must be edited in LaTeX.
- Move into prose appears only for floats in a plan, and Place is offered only for files whose names use letters, digits and dashes.
- Place and Move require a matching heading in the chosen source, and lint or unknown caption words refuse the write; a chktex refusal quotes the warning and the text near it.
- A word of more than 400 characters outside maths, keys and `\url` is refused as a layout guard against an overfull line, not because it would stop the build, and a span counts as one character of the word around it.
- A word with an accent passes the caption check, but cspell can still refuse a name it does not know, such as Zürich, until it is in `project-words.txt`.
- Wanted items and unplaced files come from the scanned sources, so numbers and groups can change after a build or source edit.
- Upload Undo refuses when the bytes change, an include resolves to the file, Git contains it or an open run retained it.
- A row is named by its label until the build numbers it, then by `Figure N` or `Table N`, so take row and More names from a fresh snapshot after each write.
- Each write runs latexindent and chktex on the whole changed source and cspell on the new block or caption lines, and took one to two seconds in a scratch instance.
