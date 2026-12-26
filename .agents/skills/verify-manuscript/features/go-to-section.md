# Go to section

Go to section is a search dialogue that finds a chapter or section by part of its title and opens its desk.
Each section result shows its state dot and open to-dos; chapter results show their state dot and title.

## Sub-features

- `search-open-button` opens the dialogue from the `Go to section` button in the header.
- `search-open-keyboard` opens and closes the dialogue with Cmd+K (Ctrl+K on Linux and Windows).
- `search-filter` narrows the options to titles that match the typed text, grouped by chapter.
  The filter finds a raised or lowered character by its plain form, so `co2` finds a title with CO₂.
- `search-empty` shows "No section has that title." when nothing matches.
- `search-pick` opens the desk of the chosen option and closes the dialogue.
- `search-close` closes the dialogue with Escape and leaves the page as it was.

## How to get to it (user POV)

- Choose `Go to section` in the header of the map or of any desk.
- Press Cmd+K on the map (`/`) or any desk (`/s/<id>`); it is not mounted on `/experiments`, `/figure-style` or the "No thesis found" view.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- The thesis has a planned section (for example `Thermal Degradation Mechanisms`).

- **Button entry.** Run `verify open /` and `verify click --role button --name "Go to section"`. `verify wait --role dialog --name "Go to section"` passes and `verify snapshot -i` shows `combobox "Section title" [focused, expanded]`.
- **Keyboard entry.** Close it, then press the shortcut. Run `verify press Escape`, `verify wait --role dialog --name "Go to section" --gone` and `verify press k --meta`. The dialogue is back.
- **Filter.** Type part of a title. Run `verify type thermal` and `verify snapshot -i`. `listbox "Suggestions"` holds the matching `option` selected under its chapter `group`.
- **Empty.** Run `verify fill --role combobox --name "Section title" --value qqzz` and `verify wait --text "No section has that title."`.
- **Pick.** Run `verify fill --role combobox --name "Section title" --value thermal` and `verify press Enter`. `verify wait --role heading --has "Thermal"` passes, `verify eval 'location.pathname'` starts with `"/s/"`, and `verify wait --role dialog --name "Go to section" --gone` passes.
- **Close.** Open it again with `verify press k --meta`, then `verify press Escape`. The dialogue is gone and the path is unchanged.
- **Proof.** Run `verify shot search/search-filter` while the filtered list shows and `verify shot search/search-pick` on the desk.

## Gotchas

- Under 640 px wide the header button shows only its icon, but its name stays `Go to section`.
- Cmd+K toggles: pressing it while the dialogue is open closes it.
- The filter matches letters in order, not whole words, so `volcano` still matches "Overall objective and specific aims"; use a string such as `qqzz` for the empty state.
