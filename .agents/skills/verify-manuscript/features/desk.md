# Desk

The desk is the page for one chapter or section, at `/s/<id>`.
On a wide screen the document (`Section` and `LaTeX`) sits on the left and the companion pane (`MCP`, `References`, `Figures`) sits on the right; under 1024 px they take turns filling the viewport without remounting.
The LaTeX tab has its own recipe in [LaTeX tab](./latex-tab.md).

## Sub-features

- `desk-header` shows the title, a line such as "No prose yet. The plan holds 5 points, 2 to-dos.", the plan and prose file ranges as links that open the author's editor, and `Edit here` (disabled with "No matching prose heading." when prose is absent).
  A single-line range is one number, and a prose-only heading shows "No plan yet" instead of a plan link.
- `desk-prose` shows the section's prose as paragraphs above the plan.
- `desk-plan` lists the plan items with their labels (`To do` items carry an amber dot) and a line-number link for each.
- `desk-filter` switches the plan between `All` and `To do N`; `To do` is disabled when there are none.
- `desk-chapter` shows a chapter's own items and the plans of its sections, each with a link to its desk.
- `desk-phone` hides the document when the companion pane is open under 1024 px, letting `MCP` and `Close pane` switch cleanly between the document (`Section`, `LaTeX`) and the pane (`MCP`, `References`, `Figures`).

## How to get to it (user POV)

- Choose a section row on the map.
- Choose a section in the sidebar or in the `Go to section` dialogue.
- Choose a sub-section heading inside a chapter's plan.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- A planned section (for example `chapter-1-background`) has Have and To do items and no prose, as at `HEAD`.

- **Header.** Run `verify open /s/<section-id>` and `verify snapshot -i`.
  It shows the section `heading` at level 1, `link "Plan thesis/plans/<chapter>.tex:<range>"` and `link "Prose thesis/prose/<chapter>.tex:<range>"`.
  `verify attr --role link --has "Plan thesis/plans/" --attr href` and `verify attr --role link --has "Prose thesis/prose/" --attr href` start with `vscode://file` and the clone's path.
- **Percentage and MCP tab.** Open a section whose plan contains a percentage figure and run `verify text --css article`.
  Verify escaped `\%` renders as `%` in the plan view.
  Opening the `MCP` tab shows the local MCP companion panel with copyable prompt starters and client configs.
- **Plan.** Run `verify open /s/<section-id>` and `verify text --css article`.
  It holds the plan heading `Plan`, the items, and `To do` before each open to-do.
- **Filter.** Run `verify click --role button --has "To do"`. `verify snapshot -i` shows `button "To do N" [focused, pressed]`, and `verify text --css 'article ul'` holds only the `To do` items.
- **Chapter.** Run `verify open /s/<chapter-id>` and `verify snapshot -i`. It shows the chapter `heading` at level 1, the plan link `Plan thesis/plans/<chapter>.tex:1–…`, the prose link `Prose thesis/prose/<chapter>.tex:1–…`, and the plans of the chapter's sections, each under a level-3 heading with a link to its desk.
- **Narrow layout.** Run `verify viewport 390 844` and `verify snapshot -i`.
  When the pane is open it fills the viewport; `Close pane` reveals `tablist "Document"` with `tab "Section"` and `tab "LaTeX"`, and `MCP` returns to the pane without remounting.
  Run `verify viewport 1440 900` to restore it.
- **Prose.** After editing prose (via the LaTeX tab or MCP `thesis_edit_source`), run `verify open /s/<section-id>` and `verify text --css article`. The header line counts the words of prose, and the paragraphs above `Plan` match the blank-line breaks of the prose file; a line that holds only a `%` comment does not start a paragraph.
- **Proof.** Run `verify shot desk/desk-filter` with the filter on and `verify shot desk/desk-phone` in the narrow layout.

## Gotchas

- Crossing 1024 px switches between side-by-side and single-pane layouts by CSS alone, so the plan filter and open pane tab stay intact.
- The editor link uses the `vscode://` scheme, which headless Chrome cannot open; prove it by its `href`.
- The desk reads the files on each load: after the agent or `git` changes the clone, reload with `verify open`.
