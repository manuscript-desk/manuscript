# LaTeX tab

The LaTeX tab is the second tab of the desk's centre pane, next to `Section`.
It opens the section's prose file at its matching heading in a source editor on the left and the compiled thesis PDF on the right, scrolled to the same place.
The author's text saves itself 1 second after they stop typing, the server rebuilds the PDF when any source changes on disk, and while an agent run works the author's saves wait and merge in when it ends.

## Sub-features

- `latex-section` shows only the labelled prose section, keeps edits inside it and shows the matching PDF pages.
- `latex-whole` switches between the section and whole thesis with the file picker enabled only in the whole view.
- `latex-history` saves a named copy and restores earlier files after saving a safety copy.
- `latex-open` opens the section's prose file at its heading and scrolls the PDF to that line's page; the agent panel narrows to 30%.
- `latex-autosave` saves typed text after 1 second (`Not saved yet`, then `Saved`) and `Meta+s` saves at once.
- `latex-rebuild` rebuilds the PDF after a change on disk and keeps the scroll position.
- `latex-problems` shows the count (`1 error, 4 warnings`), a red underline and gutter dot on an error line, and a list whose rows open the file at the line.
- `latex-forward` moves the PDF to the cursor's line with `Show in PDF` (or `Meta+j`) and rings that line's box for 1.5 seconds.
- `latex-inverse` opens the source line under a double-click in the PDF.
- `latex-files` lists the editable sources in `thesis/main.tex` order in `combobox "Source file"` and keeps each file's own text.
- `latex-external` reloads a clean editor when another editor changes the file.
- `latex-held` keeps text typed during an agent run in the page (`Waits for the agent`), writes none of it into the run, and merges it in after the run.
- `latex-fresh` rebuilds from scratch with `Recompile options`, then `Recompile from scratch`.
- `latex-phone` shows `Section`, `LaTeX` and `Agent` tabs under 768 px, with `Code` and `PDF` tabs inside `LaTeX`.

## How to get to it (user POV)

- Choose `tab "LaTeX"` on any desk.
- Choose `button "Edit here"` in a section's header.
- Choose a row in the problems list, or double-click in the PDF.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`, and `latexmk` and `synctex` are on PATH.
- The recipes use `/s/introduction-drugs` ("Drug availability", `thesis/prose/introduction.tex` from line 7; its plan stays in `thesis/plans/introduction.tex` from line 45).
- `<clone>` is `/tmp/verify-manuscript/<id>/repo`.

- **Open.** Run `verify open /s/introduction-drugs`, `verify click --role tab --name LaTeX` and `verify wait --role region --has "Page"`. `verify snapshot -i` shows the workspace handles; `verify eval "document.querySelector('.cm-activeLine')?.textContent"` is the `\subsection{Drug availability}` line.
- **Section.** Open `/s/introduction-drugs`, choose LaTeX and run `verify snapshot -i`.
  It shows `button "Show the whole thesis"` and a disabled `combobox "Source file"`.
  The editor shows the Drug availability heading without neighbouring headings, and the PDF keeps its original page numbers.
  At the first and last visible lines, use `verify press ArrowUp --alt` and `verify press ArrowDown --alt`.
  The clone's diff must contain no hidden lines copied into the section.
  Type a new `\subsection{A heading}` and check that the cursor's line stays visible while it is typed.
  Recompile and check that the previous PDF stays visible until the replacement is ready.
  When SyncTeX finds no section position, the whole PDF appears with a one-line notice.
  Capture both light and dark themes, including selected source text.
- **Whole thesis.** Run `verify click --role button --name "Show the whole thesis"` and `verify snapshot -i`.
  The file picker is enabled, the whole source and PDF appear, and `button "Show this section"` returns to the labelled prose section.
- **Version history.** On a clean editor, choose **History**, enter a name in **Copy name**, and choose **Save copy**.
  Check that the named version appears and `git -C <clone> log -1` is unchanged.
  Close the dialogue, type a test sentence below the prose heading, and wait for `Saved`.
  Reopen **History**, choose **Saved copies**, and select the named version.
  Expand **Show differences** and check the new sentence appears in the comparison.
  Choose the file's **Replace file** button and confirm that the dialogue describes the safety copy before you confirm replacement.
  Check that the test sentence is gone from the file and that **All** versions now shows a **Before restore** entry.
  Restore that safety copy and check that the sentence returns.
- **Autosave and problems.** Run `verify focus --role textbox --name "LaTeX source editor"`, press `End` and `Enter`, then `verify type "A test sentence."`.
  The `status` reads `Not saved yet` and then `Saved`, `git -C <clone> diff -- thesis/prose/introduction.tex` shows the line, and once the rebuild lands the PDF holds the sentence.
  Type `\undefinedcommand` on a new line to produce an error, then use `verify press z --meta` to undo it and wait for the error count to clear.
- **Forward.** Move the cursor to a prose line and run `verify click --role button --name "Show in PDF"`. `verify wait --css '[data-synctex-ring]'` finds the ring on the page that holds that line.
- **Inverse.** Take a page name from `verify snapshot -i`, then run `verify click --role region --name "Page N" --double` with that name.
  The editor's active line becomes the source line under the middle of that page.
- **Files.** Click Show the whole thesis with `verify click --role button --name "Show the whole thesis"`.
  Run `verify click --role combobox --name "Source file"`.
  The options follow `thesis/main.tex` order, then list the other editable sources.
  Choose `option "thesis/prose/chapter-1.tex"`.
- **External change.** Click Show the whole thesis with `verify click --role button --name "Show the whole thesis"` from a fresh section view.
  Choose `thesis/prose/chapter-1.tex` in the file picker as in Files above.
  With a clean editor, add `A sentence edited outside.` below the open heading in `<clone>/thesis/prose/chapter-1.tex`.
  `verify wait --text "edited outside"` passes within about 1 second.
- **Held during a run, for free.** Plant a live lock with the Next.js pid from `state.json`: `printf '{"runId":"verify-fake-run","sectionId":"x","pid":<pid>,"startedAt":"<now ISO>"}' > <clone>/.manuscript/lock.json`. Type in the editor; the `status` reads `Waits for the agent` and `grep -c` of the typed text in the file is 0. Change another line with `sed`, then `rm <clone>/.manuscript/lock.json`; the `status` reads `Saved` and `git -C <clone> diff` holds both edits.
- **Held during a real run.** Ask the agent for a one-line edit, then type in the editor while `<clone>/.manuscript/lock.json` exists. After the run, `git --git-dir=<dataDir>/history.git diff <base> <after>` from the newest `runs/*.json` holds only the agent's line, and the working file holds both.
- **Problems.** Run `verify click --role button --has "warnings"` and read a source row's accessible name from `verify snapshot -i`.
  Choose that row and check that the editor opens the named file at the named line.
- **Fresh build.** Run `verify click --role button --name "Recompile options"` and `verify click --role menuitem --name "Recompile from scratch"`; `button "Recompiling…"` shows for about 11 seconds.
- **Phone.** Run `verify viewport 390 844`, `verify click --role tab --name LaTeX`, then `verify click --role tab --name PDF`; the PDF pages render. Run `verify viewport 1440 900` to restore it.
- **Proof.** Shoot each state with `verify shot latex/<sub-feature>`.

## Gotchas

- A clean editor reloads from disk within one status poll (1 second), so wait for text, never sleep.
- `verify press End` moves to the end of the visual line; with line wrapping a long source line spans several visual lines.
- A real agent run that edits one line is over in seconds; type within that window, so script the submit and the typing in one shell command.
- Crossing 768 px remounts the desk, so the editor goes back to the section's first line.
- `next dev` runs React StrictMode, which mounts every component twice; check a first-open behaviour in the real app, because a DOM test without `StrictMode` misses it.
