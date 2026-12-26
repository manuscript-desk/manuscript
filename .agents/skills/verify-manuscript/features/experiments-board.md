# Arrange the Experiment Map board

On the Board tab the author arranges experiment cards, agent cards and sticky notes on a free canvas, draws and labels lines between them, hides and adds experiments, tidies by lane, exports the board as JSON, and clears it.
Every change lands in the clone's SQLite store and appears in `verify canvas --board`.

## Sub-features

- `board-note` adds a sticky note, saves its text, changes its colour and deletes it.
- `board-drag` moves a card and keeps the new place after a reload.
- `board-connect` draws a line from one card's dot to another card, and `board-label` names a line after a double-click.
- `board-hide` removes a selected experiment from the board with Delete, and Add experiments puts it back.
- `board-tidy` puts every card back in its lane with Tidy by lane.
- `board-export` downloads the board as `experiment-board.json`.
- `board-clear` removes every note and line, shows all experiments and resets every place, but keeps the cards.
- `board-theme` keeps the board, its minimap and the card sheet readable in light and dark themes.

## How to get to it (user POV)

- The author chooses the Board tab, then the toolbar at the top left: Add note, Add planned experiment, Add experiments, Tidy by lane, Export and Clear board.
  On narrow screens, secondary board actions (`Export` and `Clear board`) move into `More board actions`, and the minimap starts hidden behind `Show minimap`.
- The author drags cards and dots, double-clicks lines, and presses Delete on a selection.
- The agent can add lines through `add-card --after` and sticky notes through `add-note <text>` (without `--card`), and has no command for moving nodes or editing and deleting stickies.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- The canvas is empty, so `verify canvas --board` shows empty `layout`, `stickies`, `edges` and `hidden`.
- Open the Board: run `verify open /experiments`, `verify click --role tab --name Board` and `verify wait --role button --name "Add note"`.

- **Note (`board-note`).** Add a note and write in it.
  Run `verify click --role button --name "Add note"` and `verify wait --role textbox --name "Note text"`.
  Run `verify fill --role textbox --name "Note text" --value "Verify note"` and `verify press Tab`.
  `verify canvas --board` shows one sticky with `"text": "Verify note"` and `"tint": "yellow"`.
  Run `verify click --role button --name "Colour blue"`; the sticky's tint becomes `blue`.
  Run `verify shot board/1-note`, then `verify click --role button --name "Delete note"`; `stickies` is empty again.
- **Drag (`board-drag`).** Move a card that is on screen.
  Run `verify board -- add-card --id verify-drag --title "Verify drag card" --lane lorax`, open it from its timeline chip, and choose Show on board, as in [Open an item](./experiments-open.md).
  Run `verify press Escape`, then `verify drag --role button --name "Open Verify drag card" --up group --by 300,120`.
  `verify canvas --board` shows `"layout": {"card:verify-drag": {...}}`.
  Run `verify open /experiments`, `verify click --role tab --name Board` if the Timeline shows, and `verify shot board/2-dragged`; the card is still in its new place.
- **Hide and add (`board-hide`).** Remove an experiment, then add it back.
  Bring an experiment on screen first: open its chip on the timeline, choose Show on board and press Escape, as for the drag card.
  Select it with `verify click --role button --name "Open <title>" --up group`, then run `verify press Delete`; its id appears in `hidden` in `verify canvas --board`.
  Run `verify click --role button --name "Add experiments"`, `verify wait --role dialog --name "Add experiments"` and `verify click --role button --has "Add all shown"`; `hidden` is empty again.
- **Tidy (`board-tidy`).** Choose Tidy by lane.
  Run `verify click --role button --name "Tidy by lane"`; the card's entry in `layout` in `verify canvas --board` changes to its lane's place, and the screenshot shows it back in its lane.
- **Export (`board-export`).** Choose Export.
  Run `verify click --role button --name Export`.
  `<evidence>/downloads/experiment-board.json` appears in the instance's evidence folder, with the same cards as `verify board -- get --json`.
- **Clear (`board-clear`).** Add a note, then clear the board.
  Run `verify click --role button --name "Clear board"`, `verify wait --role dialog --name "Clear the board?"` and `verify click --role button --name "Clear board" --within "Clear the board?"`.
  `verify canvas --board` shows empty `stickies`, `edges`, `hidden` and `layout`, and `verify board -- get --json` still lists every card.
- **Theme (`board-theme`).** Compare both themes on the Board.
  Check `verify eval 'document.documentElement.classList.contains("dark")'` first so each shot matches its theme, and ensure no card sheet is open because a sheet covers the header switch.
  If the page starts light (`false`), run `verify shot board/3-light`, click `switch "Dark theme"` to switch to dark, run `verify shot board/3-dark`, open a card sheet and run `verify shot board/3-dark-sheet`, then close the sheet with `verify press Escape` before clicking `switch "Dark theme"` again if you want to restore light.
  If the page starts dark (`true`), run `verify shot board/3-dark`, open a card sheet and run `verify shot board/3-dark-sheet`, close the sheet with `verify press Escape`, then click `switch "Dark theme"` to switch to light and run `verify shot board/3-light`.
  The status colours, the minimap and the sheet stay readable in both themes; report what is not.
- **Proof.** Run `verify errors --out board/errors` and require `no console errors`.

## Gotchas

- `board-connect` and `board-label` have no stable handle: the connection dots have no accessible name.
  Report them as not reached with `verify.mjs`, and do not prove them with coordinates.
- A card outside the viewport cannot be dragged or selected; the board starts at one corner of a large canvas, so bring each item into view with Show on board first.
- Board experiment cards have an `Open <title>` button too; the card body around it is where a drag or a selection starts.
- The board keeps its zoom and scroll in the browser's local storage, not in the canvas, so a new instance starts from the default view.
- The toolbar trigger and the confirm button of Clear board share the name `Clear board`; scope the confirm with `--within "Clear the board?"`.
- On narrow screens, `Export` and `Clear board` sit inside `More board actions` and the minimap stays hidden until `Show minimap` is chosen.
- Export downloads into `<evidence>/downloads/`, which `up` sets in the instance's browser profile.
