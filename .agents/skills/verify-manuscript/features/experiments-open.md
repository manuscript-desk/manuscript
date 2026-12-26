# Open an item on the Experiment Map

The author opens a chapter experiment or a card in a side sheet to read it, closes it again, and jumps from the sheet to the same item on the board.

## Sub-features

- `open-experiment` opens a chapter experiment's sheet with its question, what was done, what happened, what was learned, the people, data and model, and its figures.
- `open-card` opens a card's sheet with its status, editable fields while it is an idea or proposed, the spec, the approval, the runs and the log.
- `open-close` closes the sheet with Escape or the Close button.
- `open-show-on-board` switches to the Board and selects the item from the sheet's Show on board.
- `open-from-board` opens the sheet from the Open button on a board card.

## How to get to it (user POV)

- The author chooses a chip on the timeline.
- The author chooses `Open <title>` on a card on the board.
- The author chooses Show on board in the footer of an open sheet.
- The agent uses `verify board -- page act Canvas open exp:<id>` or `card:<id>`, `Canvas close`, and `Canvas showOnBoard <ref>`.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
- For `open-card`, a card exists: run `verify board -- add-card --id verify-open --title "Verify open card" --lane lorax --question "Does the sheet open?"`.

- **Open an experiment (`open-experiment`).** Choose a chip.
  Run `verify click --role button --has "Thermal-cycling baseline" --within Canvas` and `verify wait --role dialog --name "Thermal-cycling baseline"`.
  Run `verify snapshot --out open/1-experiment.aria` and `verify shot open/1-experiment`; the sheet shows the headings Question, What was done and What happened.
- **Close (`open-close`).** Press Escape.
  Run `verify press Escape` and `verify wait --role dialog --name "Thermal-cycling baseline" --gone`.
  Open it again and run `verify click --role button --name Close --within "Thermal-cycling baseline"`; the dialog goes too.
- **Open a card (`open-card`).** Choose the card's chip in the Next column.
  Run `verify click --role button --has "Verify open card" --within Canvas` and `verify wait --role dialog --name "Verify open card"`.
  The snapshot shows `textbox "Title"` with the title, `textbox "Question"`, and the text `canvas/cards/verify-open.json` in the footer.
  Run `verify shot open/2-card`.
- **Show on board (`open-show-on-board`).** Choose Show on board.
  Run `verify click --role button --name "Show on board"` and `verify wait --role button --name "Add note"`.
  The snapshot shows `tab "Board" [selected]`, and `verify shot open/3-on-board` shows the card selected near the centre.
- **Open from the board (`open-from-board`).** `Show on board` closes the sheet automatically; choose Open on the card.
  Run `verify wait --role dialog --name "Verify open card" --gone`, `verify click --role button --name "Open Verify open card"` and `verify wait --role dialog --name "Verify open card"`.
- **Proof.** Run `verify errors --out open/errors` and require `no console errors`.

## Gotchas

- Chip names hold more than the title, for example the status, the owner and the datasets, so use `--has` with the title.
- An era heading and its notes button also contain words from titles; add `--within Canvas` and check the match that `click` prints.
- The sheets do not lock the rest of the page, so a click outside a sheet closes it; do not click the page behind an open sheet unless you mean to close it.
- After a sheet closes, its chip takes the focus back a moment later; wait for the dialog to go before the next `fill`.
- Experiment ids come live from `thesis/plans/chapter-1.tex` via `GET /api/canvas/chapter` or MCP `experiments_get_board`; read them there for `Canvas open exp:<id>`.
