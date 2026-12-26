# Map

The map is the home page: the thesis title, a one-line summary, and a table of chapters and sections (through `\subsection`, depth 2) in `thesis/main.tex` order with each item's state, open to-dos and words of prose.
The sidebar repeats the top-level links (`Map`, `Experiment Map`, `Figure Style`), the chapters and the footer `Local MCP` entry on every page, and the header holds the theme switch.

## Sub-features

- `map-list` shows each chapter as a heading link and each section as a link with a state (`Empty`, `Planned`, `In draft`, `Written`), a to-do count and a word count, where `–` means none.
- `map-summary` sums the thesis under the title, for example "7 chapters and 25 sections. 0 sections written and 1 in draft, 92 words of prose. 325 to-dos still open."
- `map-title` shows the title and subtitle, and Edit title opens a dialogue that saves them to `thesis/metadata.tex`.
- `map-open` opens the desk of a section from its row.
- `sidebar` lists `Map`, `Experiment Map`, `Figure Style`, the chapters (with expandable top-level sections) and the footer `Local MCP` entry, marking the current page.
- `theme` switches between light and dark from the header, and the choice survives a reload.
- `map-no-thesis` shows "No thesis found" with the root path when the repo has no `thesis/main.tex`.

## How to get to it (user POV)

- Open `/`.
- Choose `Map` in the sidebar or in the breadcrumb on any desk.
- Choose a chapter link in the sidebar to open that chapter's desk.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.

- **Map.** Open the map. Run `verify open /` and `verify snapshot -i --out map/map-list.aria`. The tree has a `heading` with the thesis title at level 1, one level-2 `heading` per chapter, and a `link` per section.
- **Summary.** Run `verify text --css 'main [data-map-summary]'`. It prints the counts line, which matches the table below it.
- **States and counts.** Read one row. Run `verify eval '[...document.querySelectorAll("main tr")].find((r) => r.innerText.includes("Planned"))?.innerText'`. It prints the title, `Planned`, to-do count and `–`, separated by tabs; after a kept draft it reads `In draft` and the word count.
- **Title.** Run `verify open /` and click `button "Edit title"`.
  Type `Perovskite stability - a 10-20 "pilot"` in the Title field and `Cost & scale: 100%` in the Subtitle field, and run `verify click --role button --name "Save"`.
  The dialogue closes and the heading reads `Perovskite stability – a 10–20 “pilot”` with the subtitle `Cost & scale: 100%` under it.
  `<clone>/thesis/metadata.tex` holds `\newcommand{\thesissubtitle}{Cost \& scale: 100\%}`, and the thesis lint/build checks pass in the clone.
  To clear the subtitle, save an empty Subtitle field; the file then holds `\newcommand{\thesissubtitle}{}`.
  A title with `α` is refused with `The title holds “α”, which the thesis PDF cannot print. Write it another way.`, and the file does not change.
- **Open a section.** Choose a row link on the map and verify the matching section heading renders and `location.pathname` begins with `"/s/"`.
- **Sidebar.** Expand a chapter with `verify click --role button --has "Show sections of"` and `verify snapshot -i`. The sidebar now lists that chapter's top-level sections as links.
- **Theme.** Flip the theme from whichever system theme the browser starts in.
  Read the starting state with `verify attr --role switch --name "Dark theme" --attr aria-checked` and `verify eval 'document.documentElement.classList.contains("dark")'`, which match each other (`"true"` with `true` in a dark-system browser, `"false"` with `false` in a light-system one).
  Run `verify click --role switch --name "Dark theme"`; both checks now print the opposite value, and `verify eval 'localStorage.getItem("theme")'` prints `"light"` if the page started dark or `"dark"` if it started light.
  Run `verify open /` again; `document.documentElement.classList.contains("dark")`, `aria-checked`, and `localStorage.getItem("theme")` keep the flipped state after reload.
  Click `switch "Dark theme"` once more so both themes have been exercised and the starting theme is restored.
- **No thesis.**
  Run `mv <clone>/thesis/main.tex <clone>/thesis/main.tex.off`, `verify open /` and `verify wait --text "No thesis found"`.
  The page names the thesis entry point and directs the author to Workspace in the sidebar.
  Run `mv <clone>/thesis/main.tex.off <clone>/thesis/main.tex` and `verify open /` to restore it.
- **Proof.** Run `verify shot map/map-list` before the theme change, and shoot the active theme after each flip (`map/theme-dark` when `dark` is `true`, `map/theme-light` when `dark` is `false`).

## Gotchas

- The map is rendered on the server, so it shows a file change in the clone only after `verify open /` reloads it.
- The theme is stored in the browser profile, which `up` makes fresh, so a new instance follows the system theme until flipped.
- The sidebar's chapter links open the chapter's own desk, not the map row.
- The `Map` crumb is the current page on `/`, so it reads as `link "Map" [disabled]` there.
