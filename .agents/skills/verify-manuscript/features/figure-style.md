# Figure Style

The Figure Style page at `/figure-style` lets the author define one shared visual specification for every thesis and experiment figure, seeded from Nature Portfolio artwork guidelines.
Saving writes `figures/style.json` and regenerates `figures/style.mplstyle`, which experiment scripts and Manuscript MCP read as one source of truth.

## Sub-features

- `figure-style-sidebar` opens `/figure-style` from `link "Figure Style"` in the sidebar and marks it active.
- `figure-style-seed` opens with Nature Portfolio defaults (`89 mm` single, `120 mm` one-and-a-half, `183 mm` double, `170 mm` max height, Helvetica/Arial 5–7 pt text, 8 pt bold lowercase panel labels, Okabe-Ito and `viridis`, all six compliance checks passing).
- `figure-style-presets` switches between `Nature Portfolio`, `Nature NPG (Editorial Palette)` and `Academic Thesis (A4)`, updating dimensions, typography, strokes, palette, the live specimen and the Nature compliance checklist immediately.
- `figure-style-controls` edits numeric fields, selects, spine toggles, palette swatches, scientific convention switches and custom agent notes, marking the draft custom and enabling `Revert` and `Save style`.
- `figure-style-greyscale` toggles `switch "Greyscale proof"` to desaturate the live 3-panel SVG specimen and append `(greyscale proof)`; the separate column-width buttons beside it preview the preset's single, one-and-a-half and double column widths.
- `figure-style-save` persists changes via `PUT /api/figure-style`, writes `<clone>/figures/style.json` and `<clone>/figures/style.mplstyle`, and shows the confirmation toast `Saved figures/style.json and figures/style.mplstyle.`.
- `figure-style-exports` displays live generated `style.mplstyle`, `Python helper` and `style.json` tabs under `tablist "Export format"` with copy buttons.

## How to get to it (user POV)

- Choose `Figure Style` in the sidebar.
- Open `/figure-style` directly.
- Agents read or update the same specification via `manuscript://figures/style`, `manuscript://figures/style.mplstyle`, `figures_get_style` and `figures_update_style` over MCP (see [Manuscript MCP](./mcp.md)).

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.

- **Sidebar entry and Nature seed (`figure-style-sidebar`, `figure-style-seed`).** Run `verify open /`, `verify click --role link --name "Figure Style"` and `verify wait --role heading --name "Figure Style"`.
  Run `verify snapshot -i --out figure-style/1-nature.aria` and `verify shot figure-style/1-nature --full`.
  The page shows `img "Live figure specimen using Nature Portfolio"` and all six Nature Portfolio guidelines checks passing.
- **Controls, Revert and custom save (`figure-style-controls`).** Run `verify fill --role spinbutton --has "Single column" --value "85"` and `verify snapshot -i`.
  Confirm `button "Revert"` and `button "Save style"` are enabled, and confirm `verify attr --role spinbutton --has "Single column" --attr value` prints `85`.
  Run `verify click --role button --name "Revert"`, confirm `verify attr --role spinbutton --has "Single column" --attr value` prints `89`, and confirm `button "Revert"` is disabled in `verify snapshot -i`.
  Run `verify fill --role spinbutton --has "Single column" --value "85"`, `verify click --role button --name "Save style"` and `verify wait --text "Saved figures/style.json"`.
  Check `<clone>/figures/style.json` holds `"preset": "custom"` and `"singleColumnMm": 85`.
- **Presets and greyscale proof (`figure-style-presets`, `figure-style-greyscale`).** Run `verify click --role button --name "Academic Thesis (A4)"` and `verify click --role switch --name "Greyscale proof"`.
  The compliance strip updates to flag the A4 thesis label sizes and dimensions, and the specimen shows `(greyscale proof)`.
  Run `verify click --role button --name "72 mm"` and `verify wait --text "Specimen at 72 mm print width"`, then run `verify click --role button --name "150 mm"` and `verify wait --text "Specimen at 150 mm print width"`.
- **Save and disk side effects (`figure-style-save`).** Run `verify click --role button --name "Save style"` and `verify wait --text "Saved figures/style.json"`.
  Run `verify shot figure-style/2-saved --full`.
  Check `<clone>/figures/style.json` and `<clone>/figures/style.mplstyle`; both exist and hold `"Academic Thesis (A4)"`.
  Reload with `verify open /figure-style` and confirm `Academic Thesis (A4)` remains active.
- **Exports (`figure-style-exports`).** Run `verify click --role tab --name "Python helper"` and `verify wait --text "apply_thesis_style"`, then `verify click --role tab --name "style.json"` and `verify wait --text '"academic-thesis"'`.
- **Restore and errors.** Switch back to `Nature Portfolio`, click `Save style`, wait for `Saved figures/style.json`, and run `verify errors --out figure-style/errors` requiring `no console errors`.

## Gotchas

- When a clone has no `figures/style.json` yet, the initial save button reads `Save Nature seed` until a control changes, after which it reads `Save style`.
- `NumberField` wraps the label text and the `mm` unit span inside one `<label>`, so the spinbutton's accessible name includes the unit (for example `Single column mm`); target it with `--has "Single column"`.
- `Cmd+K` (`Go to section`) is not mounted on `/figure-style`; use the sidebar to navigate back to Map or a desk.
- `figures/style.json` and `figures/style.mplstyle` are intentionally excluded from the Figures library image list (`LISTED` matches only image/PDF extensions).
