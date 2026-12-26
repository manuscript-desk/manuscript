# Plan a card on the Experiment Map

The author or the agent adds a planned experiment as an idea card, which shows at once on the timeline and the board.
The author edits a card's title, line of work, question, dataset and model in the browser sheet while it is an idea or proposed, and the agent can edit the same fields via `edit-card`; privacy checks refuse unsafe text from both sides.

## Sub-features

- `plan-browser` adds an idea card from Add planned experiment on the Board.
- `plan-cli` adds an idea card with `add-card`, and the open page shows it with no reload.
- `plan-after` links a new card to the experiments it builds on with `--after`, which draws a line on the board.
- `plan-edit-browser` saves an edit to the Title or Question field in the card sheet.
- `plan-edit-cli` saves an edit with `edit-card`, and the open sheet shows it with no reload.
- `plan-privacy` refuses a count below 5 or an identifier in any text, writes nothing, and tells the author the change was not saved.

## How to get to it (user POV)

- The author chooses Add planned experiment in the Board toolbar.
- The author edits the fields of an idea or proposed card in its sheet.
- The agent runs `add-card`, `edit-card` and `add-note`.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
- No card titled `Verify browser card` and no card `verify-plan` exist.

- **Add from the browser (`plan-browser`).** Open the Board and the form.
  Run `verify click --role tab --name Board`, `verify click --role button --name "Add planned experiment"` and `verify wait --role dialog --name "Add a planned experiment"`.
  Run `verify fill --role textbox --name Title --within "Add a planned experiment" --value "Verify browser card"` and `verify fill --role textbox --name Question --within "Add a planned experiment" --value "Does the form add a card?"`.
  Run `verify shot plan/1-form`, then `verify click --role button --name "Add planned experiment" --within "Add a planned experiment"`.
  The popover closes, `verify wait --role button --name "Idea 1"` passes, and `verify board -- get --json` lists a card titled `Verify browser card` with `"status": "idea"`.
  `verify canvas` lists its new export path under `cards/`.
- **Add from the command line (`plan-cli`, `plan-after`).** Add a card that builds on an experiment.
  Run `verify board -- add-card --id verify-plan --title "Verify CLI card" --lane other --question "Does the page update live?" --after <existing-exp-id>`.
  It exits 0, `verify wait --role button --name "Open Verify CLI card"` passes with no reload, and `verify canvas --board` shows an edge from `<existing-exp-id>` to `card:verify-plan`.
  Run `verify shot plan/2-cli-card`.
- **Edit in the browser (`plan-edit-browser`).** Open the card and change its title.
  Run `verify click --role tab --name Timeline`, `verify click --role button --has "Verify CLI card" --within Canvas`, `verify wait --role dialog --name "Verify CLI card"` and `verify fill --role textbox --name Title --within "Verify CLI card" --value "Verify CLI card, edited"`.
  Run `verify press Tab`, then `verify wait --role dialog --name "Verify CLI card, edited"`.
  `verify canvas --card verify-plan` shows `"title": "Verify CLI card, edited"`.
- **Edit from the command line (`plan-edit-cli`).** Change the question while the sheet is open.
  Run `verify board -- edit-card verify-plan --question "Edited by the agent"`, wait a second, and read the field with `verify eval '[...document.querySelectorAll("[aria-label=Question]")].map((e) => e.value)'`; it prints `Edited by the agent` with no reload.
- **Privacy (`plan-privacy`).** Try a small-cell count below 5, from both sides.
  Run `verify board -- add-note "3 participants in group A" --card verify-plan`; it exits 1, and `verify canvas --card verify-plan` has no such text.
  Run `verify fill --role textbox --name Question --within "Verify CLI card, edited" --value "Only 3 subjects"` and `verify press Tab`.
  `verify wait --text "The change was not saved"` passes, the field still holds `Only 3 subjects`, and the file still holds `Edited by the agent`.
  Run `verify shot plan/3-refused`.
- **Proof.** Run `verify errors --out plan/errors`; a refused write may log a failed request, so read each line before you call it a fault.

## Gotchas

- The form's trigger and its submit button share the name `Add planned experiment`; scope the submit with `--within "Add a planned experiment"`.
- A card made in the browser gets an id from its title; read it from `verify board -- get --json` before you use it.
- A card that sits off screen on the Board cannot be clicked there; open it from its timeline chip.
- A field with an unsaved edit keeps the text you typed, so do the live-edit check before the privacy check.
- Fields save about 400 milliseconds after the last key, or on blur; wait for the new state, do not read the file at once.
- In the browser card sheet, fields can change only while the card is an idea or proposed (CLI `edit-card` does not enforce that status lock).
- The privacy check is a safety net, not a full guarantee; a count in an unusual phrase can still pass.
