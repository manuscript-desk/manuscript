# Steer the Experiment Map as the agent

The agent sees what the author looks at in the open page, the view, the filters and the open item, and steers it through the UI SDK page bridge, while every control that writes the board stays out of its reach.

## Sub-features

- `bridge-snapshot` lists the page's controls, their values and their actions, and no write control.
- `bridge-act` sets a control, for example the View, Search, a status or Density, and opens, closes or shows an item with the Canvas component.
- `bridge-query` finds controls by label, text or kind.
- `bridge-refuse` refuses steps on Approve and Revoke, refuses an unknown item, and never changes the canvas.
- `bridge-routing` sends each call to the tab that had the focus last, and exits 4 when no page is open.

## How to get to it (user POV)

- The agent runs `npm run board -- page snapshot`, `page query` and `page act` in `manuscript/` while the author has the Experiment Map open.
- The author sees each change in the page at once.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
- For the Canvas steps, a card exists: run `verify board -- add-card --id verify-bridge --title "Verify bridge card" --lane lorax`.

- **Snapshot (`bridge-snapshot`).** Read the page as the agent.
  Run `verify board -- page snapshot`.
  It exits 0 and lists 21 controls: View, Search, Dataset, Model, Who ran it, Compact, Detailed, Density, Show gaps, one button for each of the 10 statuses, Status and Canvas.
  No control is named Approve, Revoke, Title, Question, Spec, Log, Delete or Clear board.
- **View (`bridge-act`).** Switch to the Board.
  Run `verify board -- page act View setValue board`; it exits 0, and `verify wait --role button --name "Add note"` passes.
  Run `verify board -- page act View setValue timeline`.
- **Search (`bridge-act`).** Set the Search text.
  Run `verify board -- page act Search setValue conformer`; confirm the value with `verify eval 'document.querySelector("input[aria-label=Search]")?.value'` or `verify board -- page snapshot` (`verify snapshot -i` omits input values).
  Run `verify board -- page act Search clear`.
- **Canvas (`bridge-act`).** Open, close and show the card.
  Run `verify board -- page act Canvas open card:verify-bridge` and `verify wait --role dialog --name "Verify bridge card"`.
  Run `verify board -- page snapshot` again; the open sheet adds no control.
  Run `verify board -- page act Canvas close` and `verify wait --role dialog --name "Verify bridge card" --gone`.
  Run `verify board -- page act Canvas showOnBoard card:verify-bridge`; the Board opens with the card selected, as `verify shot bridge/1-show` shows.
- **Query (`bridge-query`).** Run `verify board -- page query --text Show`; it exits 0 and its JSON holds `Show gaps`.
- **Refuse (`bridge-refuse`).** Run `verify board -- page act Canvas open card:does-not-exist`; it exits 1.
  Run the four approve attempts from [Approve a run](./experiments-approval.md); each exits 1, and the card does not change.
  Run `verify canvas --card verify-bridge` before and after; the export is the same.
- **Routing, one tab (`bridge-routing`).** Move the instance's only tab away from the map.
  Run `verify open /` and `verify board -- page snapshot`; it exits 4 with a message that no board page is open.
  Run `verify open /experiments` and `verify board -- page snapshot`; it exits 0 again.
- **Routing, two tabs (`bridge-routing`).** The instance keeps one tab, so a second tab needs the stand-alone check.
  First run `verify open /`, so that the instance's tab holds no map.
  Then run `BOARD_URL=<url> MANUSCRIPT_ROOT=<clone> node manuscript/scripts/check-page-bridge.mjs` from the repo root, with `<url>` from `verify ls` and `<clone>` the instance's scratch clone.
  It opens its own temporary Chrome, checks that a call goes to the tab focused last, that `page snapshot` exits 4 after that Chrome closes, and that a request with an `Origin` header gets 403, then prints `all checks passed` and removes its Chrome and profile.
  It adds the cards `idea-one` and `proposed-two` to the clone's canvas, so run it last.
  It refuses ports 3000 and 5180.
- **Proof.** Keep `<evidence>/board.log`, which holds every page call and its JSON answer, and run `verify errors --out bridge/errors`.

## Gotchas

- The bridge snapshot gives labels and values, not card or experiment ids; get ids from `verify board -- get --json`, `GET /api/canvas/chapter` or MCP `experiments_get_board`.
- `page act` reads each short-form argument as JSON when it parses, else as text, so `page act Search setValue 3` sets the number 3.
- An exit 2 from `page act` is a usage error; check that every argument went in as its own word.
- Use the bridge only to show things.
  A card change goes through the board commands, never through the page.
- A page only answers while the map is mounted, so a tab on another page gives exit 4.
