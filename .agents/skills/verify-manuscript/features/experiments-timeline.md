# Experiment timeline and filters

The timeline shows every chapter experiment, and every card on the canvas, as a chip in its line of work on a month axis.
The author narrows it with Search, the status buttons, the Dataset, Model and Who ran it lists, Density and Show gaps.

## Sub-features

- `timeline-render` shows the chips by line of work, with era headings on the axis and a Next column for planned cards.
- `timeline-search` dims every chip that does not match the Search text.
- `timeline-status` keeps only the chips whose status buttons are on; each button's name ends with its count.
- `timeline-lists` keeps only the chips that match the chosen datasets, models or people.
- `timeline-density` switches the chips between Compact and Detailed.
- `timeline-gaps` outlines missing owners, datasets and models, shows the Missing filter, and opens the Gaps sheet from To-do list.
- `timeline-empty` shows `No experiments match these filters` when nothing matches.
- `timeline-clear` resets every filter with Clear filters, and the `Showing N of M` count returns to all.
- `timeline-theme` keeps the status chips readable in light and dark themes.

## How to get to it (user POV)

- The author chooses `Experiment Map` in the sidebar; the Timeline tab is selected by default.
- The author uses the header controls: Search, Dataset, Model, Who ran it, Density and Show gaps.
- The author uses the status buttons in the row under the header, and Clear filters at its end.
- The agent sets the same controls through the bridge, for example `verify board -- page act Search setValue conformer` (see [Steer the page as the agent](./experiments-bridge.md)).

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
- No filter is set: `verify snapshot -i` shows `tab "Timeline" [selected]`, an empty `searchbox "Search"` and no pressed status button.
- The canvas starts as the repo's committed one, which is empty at `HEAD`: `verify canvas --board` shows no lanes, and `verify board -- get --json` lists no card.

- **Render (`timeline-render`).** Look at the start view.
  Run `verify shot timeline/1-start` and `verify snapshot --out timeline/1-start.aria`.
  The snapshot lists `region "Canvas"` with era buttons such as `button "LORAX September to November 2026"` and many experiment chip buttons.
- **Search (`timeline-search`).** Type a word from one title.
  Run `verify fill --role searchbox --name Search --value conformer`.
  Run `verify wait --role button --name "Clear filters"` and `verify shot timeline/2-search`; the Conformer chips stay bright and the others are dimmed.
  Run `verify fill --role searchbox --name Search --value ""`.
- **Status (`timeline-status`).** Turn on one status.
  Run `verify click --role button --has "Killed" --within Status` and `verify snapshot -i` to see it `[pressed]`.
  Run `verify shot timeline/3-status-killed`; only Killed chips stay bright, and the count reads `Showing 9 of <all>` when the canvas has no killed cards.
  Click the same status button again.
- **Lists (`timeline-lists`).** Choose a dataset.
  Run `verify click --role combobox --name Dataset`, `verify snapshot -i` to read the `option` names, then `verify click --role option --name TUH`, `verify press Escape` and a click on `heading "Experiment Map"` to close the list.
  `verify shot timeline/4-dataset` shows only TUH chips bright.
- **Density (`timeline-density`).** Choose Detailed.
  Run `verify click --role button --name Detailed`; the snapshot shows `button "Detailed" [pressed]`, and the chips grow to add the status badge, date and two-line result or question (Compact chips already show models and datasets).
  Run `verify shot timeline/5-detailed`, then `verify click --role button --name Compact`.
- **Gaps (`timeline-gaps`).** Choose Show gaps, then To-do list.
  Run `verify click --role button --name "Show gaps"`; a `group "Missing"` and a `To-do list` button appear in the filter row.
  Run `verify click --role button --name "To-do list"` and `verify wait --role dialog --name Gaps`.
  Run `verify shot timeline/6-gaps`; the sheet lists Missing fields and To-do items.
  Close it with `verify press Escape`, then turn off Show gaps.
- **Empty (`timeline-empty`).** Search for nothing that exists.
  Run `verify fill --role searchbox --name Search --value "zzzz no match"` and `verify wait --text "No experiments match these filters"`.
  Run `verify shot timeline/7-empty`.
- **Clear (`timeline-clear`).** Choose Clear filters.
  Run `verify click --role button --name "Clear filters" --nth 1`; the searchbox is empty, no status button is pressed, and the count shows all items.
- **Theme (`timeline-theme`).** Compare both themes.
  Check `verify eval 'document.documentElement.classList.contains("dark")'` first so each shot matches its theme: shoot the current theme as `timeline/8-dark` if `true` or `timeline/8-light` if `false`, then run `verify click --role switch --name "Dark theme"`, confirm the `dark` class flipped, and shoot the other theme (`timeline/8-light` or `timeline/8-dark`).
  Click `switch "Dark theme"` again if you want to restore the starting theme.
  The status chips keep readable text and borders in both shots; report a chip that is hard to read.
- **Proof.** Run `verify errors --out timeline/errors` and require `no console errors`.

## Gotchas

- Search dims chips; it does not remove them.
  Prove a search by the bright and dimmed chips in a screenshot, or by the `Showing N of M` count, not by the chip list in a snapshot.
- The map answers to the width of its own area, not to the window: with the sidebar open the area is the window minus 256 px.
- Below 1400 px of window width, the Dataset, Model and Who ran it buttons show only an icon (their accessible names stay the same), and below 768 px of map width their chevron also hides.
- The Missing filter shows while Show gaps is on or any Missing option stays selected, and Density shows only at 768 px of map width and more.
- The page must never scroll sideways: `verify eval document.documentElement.scrollWidth` equals the window width at 1280, 1440 and 1760 px.
- A status button's name holds its count, so use `--has` with the status word and `--within Status`; chips also start with their status word.
- Escape may leave a Dataset, Model or Who ran it list open; click `heading "Experiment Map"` and check with `verify snapshot -i` that no `option` is left, because an open list covers the sheets and buttons below it.
- With the empty state on screen, `Clear filters` appears twice, so pick one with `--nth 1`.
- The header holds `switch "Dark theme"`; the map has no theme control of its own.
- The list options come from the chapter data plus the values on cards, so a card with a new dataset adds an option.
