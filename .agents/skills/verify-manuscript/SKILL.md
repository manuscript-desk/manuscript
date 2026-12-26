---
name: verify-manuscript
description: >-
  Start, drive and prove the Manuscript web app (manuscript/, the Next.js desk where the author writes the thesis
  with a local MCP server for external coding agents) in a throwaway instance: a scratch clone of this repo, its own port and its own headless Chrome,
  driven by accessible names, on the dev server or on the production build. Use when a change to the Manuscript app
  must be seen working in the real app (the map, section search, the desk, local MCP status and companion panel, version history, and the Experiment Map at /experiments
  with its board command line), when asked to run, screenshot or end-to-end test Manuscript, or before saying an app change works.
  Not for writing the thesis.
compatibility: >-
  Needs Node 22 or newer, `npm ci` in the repo root and in manuscript/, and Chrome (T3's chrome-headless-shell, Google Chrome, or VERIFY_CHROME).
---

# Verify Manuscript

Manuscript is a local Next.js app in `manuscript/` that reads and edits the thesis in the repo it sits in.
This skill never drives the author's own instance or the author's repo.
`scripts/verify.mjs` makes a scratch instance and drives it through the Chrome DevTools Protocol, with no npm packages.

The feature map in [features/README.md](features/README.md) is the maintained list of what to verify.
Read it, then open the file of the feature you are proving.

Other surfaces of this repo are proved elsewhere:

- The example thesis PDF: `make check` (lint, typecheck, tests and example build).
- The `read-paper` scripts and the `verify-manuscript` helper tests (`test-mac-cleanup.mjs`, `test-origin-guard.mjs`, `test-board-workspace.mjs`): `make test-skills`.
- The native Mac app shell: `make test-mac` (Swift tests) and [features/mac-app.md](features/mac-app.md) (scratch bundle and `mac/serve.ts` launcher checks).

## What an instance is

- A clone of this repo at `/tmp/verify-manuscript/<id>/repo`, on a branch `verify-<id>`, with no remote, so nothing can reach the author's repo.
- Thesis content is the repo's `HEAD`.
  Uncommitted thesis edits in the repo are not in the clone.
- App code is the repo's working tree: every file under `manuscript/` that Git sees (tracked or untracked, never ignored) is copied in.
  An ignored file such as `.env.local` never reaches the clone.
- `node_modules` folders are APFS clones of the repo's own, so they take about 8 seconds and almost no disk.
- Next.js runs from the clone with `MANUSCRIPT_ROOT` set to the clone, on the first free port from 3100 to 3199.
  It is `next dev` by default; with `up --prod` it is `next build` in the clone, then `next start`.
- Chrome runs headless with a fresh profile at `/tmp/verify-manuscript/<id>/chrome-profile`, at 1440 by 900.

Two instances can run side by side; each has its own id, port, clone and profile.
Port 3000 is the author's own Manuscript server on the real thesis: never drive it.
Never start a server or a build in the repo's `manuscript/` folder, because Next.js allows one dev server per folder and the author's production server reads `manuscript/.next`.

## Launch

Run every command from the repo root.

```sh
node .agents/skills/verify-manuscript/scripts/verify.mjs up
```

It is ready when it prints these lines, after about 20 seconds:

```text
Next.js ready at http://127.0.0.1:3100 (pid 69977, dev server)
Chrome ready (pid 70089, DevTools port 57606, 1440x900)
run id 20261124-054623-f813
evidence /…/.cache/verify-manuscript/20261124-054623-f813
```

Ready means usable: `up` waits until the map answers with the thesis title, the first desk answers and reads the clone, `/experiments` answers with a `board-token` meta tag of 64 hexadecimal characters and `GET /api/canvas` answers 200, and the browser page has hydrated.
If a step fails, `up` stops what it started and prints the error; then run `down --run <id>` to remove the scratch.

Options: `--prod`, `--port N`, `--width W --height H`.

Use `--prod` to prove a change on the production build, and for anything that can differ from the dev server: caching, static rendering, build-time environment, bundling.
It builds before it starts, so expect about 45 seconds; the ready line names the build id.
`--port` takes an integer from 1 to 65535 with no leading zero; `up --port 3000` is refused, because port 3000 is the author's.

After you change app code in the repo, run `sync` so the clone gets it; the dev server reloads it.
On a `--prod` instance, `sync` parks the page on `about:blank`, stops the server, rebuilds and starts it again, on the same port when it is still free and otherwise on a new one that it prints; then `open` the page again.
When the rebuild fails, the instance is down and `sync` says so: fix the cause it shows and run `sync` again, or run `down`.
A build that runs past `VERIFY_BUILD_TIMEOUT` seconds (300 by default, capped at 86400) fails the same way; `up --prod` and `sync` on a `--prod` instance warn on stderr when `VERIFY_BUILD_TIMEOUT` is not a positive number or exceeds 86400.
`up` and `sync` hold the instance's lock while they work, so a second `sync` is refused until the first ends.
On a dev instance `sync` only copies; if its server has died, `sync` says so, and the fix is `down`, then `up`.
`sync` mirrors the repo's app files into the clone and deletes app files that exist only there.
It leaves the clone's legacy canvas files and its SQLite Experiment Map under `.manuscript/app-data/` alone.

## Doctor

```sh
node .agents/skills/verify-manuscript/scripts/verify.mjs doctor
```

It only reads a live instance, and it exits 1 when the instance is not worth driving.
It checks that Next.js runs and holds the port in this instance's process group, that a `--prod` server runs the build on disk and no build is left running, that the map answers with a title, that `/experiments` and `GET /api/canvas` answer, that `board.ts check` passes on the clone's canvas, that the desk reads the clone and not the repo, that Chrome runs and its page is on this instance, and that the evidence folder exists.
On an instance whose `up` never finished, or that is being removed, it says so and exits 1.
It warns when the repo's app code changed since `up` (run `sync`) and when a write lock is active (`.manuscript/lock.json`).
Run it first whenever anything looks wrong.

## Drive

Every browser command acts on the instance's one page.
Pass `--run <id>` on every command after `up`, using the run id it printed, or set `VERIFY_RUN=<id>`.
Without either, a command takes the only live instance of this checkout, or its only instance when none is live.
An unknown option is refused, so a typo such as `--prd` never starts the wrong kind of instance.
An instance another checkout started is never picked by default, because sessions in other worktrees run their own instances at the same time.
Each shell call of an agent harness starts a fresh shell, so begin each one with this function and write `v open /`, `v board -- get --json` and so on:

```sh
v() { VERIFY_RUN=<id> node .agents/skills/verify-manuscript/scripts/verify.mjs "$@"; }
```

| Command | What it does |
| --- | --- |
| `open <path>` | Loads a page, waits for the new document and for React to hydrate. |
| `snapshot [-i] [--out F]` | Prints the accessibility tree; `-i` keeps controls, headings and named regions. |
| `click <target> [--double]` | Scrolls the element into view and clicks (or double-clicks) its centre with real mouse events; fails if something covers it. |
| `focus <target>` | Moves the keyboard focus to the element. |
| `fill <target> --value V` | Clicks a textbox, selects its text and types the value. |
| `type <text>` | Types into the focused element. |
| `press <Key> [--meta]` | `Enter`, `Escape`, `Backspace`, `Delete`, `Tab`, arrows, `Home`, `End`, `PageUp`, `PageDown`, `Space` or one character; add `--meta`, `--ctrl`, `--shift` or `--alt`. |
| `wait <target>` or `wait --text T` | Polls until the element or text is there, or with `--gone` until it is not; `--timeout` in seconds, default 30. |
| `text [<target>]` | Prints the visible text of the page or of one element. |
| `attr <target> --attr A` | Prints one attribute. |
| `shot <name> [--full]` | Saves a PNG in the evidence folder; a slash in the name makes a subfolder, as in `search/search-pick`. |
| `eval <expression>` | Reads a value from the page. |
| `drag <target> --by DX,DY` | Presses on the element's centre, moves in ten steps and releases; the Experiment Map board needs it. |
| `drag <target> --to-role R --to-name N` | Drags the element onto a second target with real HTML5 drag events (also `--to-has`, `--to-css`, `--to-nth`); References rows need it. |
| `upload <target> --file F` | Chooses a local file in a file input through the DevTools file chooser, as the picker does, and fires its change event; the Add figure dialogue needs it. |
| `errors [--out F]` | Prints the console errors and exceptions the page has logged, or `no console errors`. |
| `viewport <w> <h>` | Resizes the window; under 768 px wide the desk switches to its phone layout. |
| `board [--run ID] [--] <args>` | Runs `manuscript/scripts/board.ts` with the instance's `BOARD_URL` and `MANUSCRIPT_ROOT`, prints its output and `[exit N]` on stderr, and exits with its code. |
| `canvas [--card ID \| --board]` | Prints one validated canvas document from the clone's SQLite store, or lists the export paths. |
| `logs [--lines N]` | Prints the end of the Next.js log. |

A `<target>` is `--role R --name "exact name"`, `--role R --has "part of the name"`, or `--css 'selector'`, plus `--nth K` when several match.
With `--role`, `--within "name"` keeps the elements that have an ancestor with that name, and `--up R2` moves each match to its nearest ancestor with role R2, for example `--role button --name "Open Verify drag card" --up group`.
Take roles and names from `snapshot -i`, never from memory.
Use `--css` only for an attribute handle that has no role, such as `[aria-label^="Change at line"]`.
A command that matches nothing, or more than one element, fails and says so.
Every browser command prints the page errors that happened while it ran.
A browser or `board` command refuses to run when no server of the instance's own listens on its port, so it never drives a server that another session started there.
`sync`, the browser commands and `board` also refuse an instance whose `up` never finished, or that is being removed; `down` is the way out of both.

Stable handles in this app:

- Header (every page): `button "Toggle Sidebar"` (use `--nth 2` from `md` (768 px) up because `SidebarRail` shares the name), `navigation "breadcrumb"`, `switch "Dark theme"`.
- Map: `heading` with the thesis title, one `link` per section, `button "Go to section"`.
- Sidebar: `link "Map"`, `link "Experiment Map"`, `link "Figure Style"`, a `link` per chapter, `button "Show sections of <chapter>"`, and the footer `Local MCP` button.
- Figure Style: `heading "Figure Style"`, preset buttons (`"Nature Portfolio"`, `"Nature NPG (Editorial Palette)"`, `"Thesis (A4)"` or the active A4 preset), `button "Revert"`, `button "Save style"` (or `"Save Nature seed"` before the first edit when unseeded), `switch "Greyscale proof"`, `img` specimen, and `tablist "Export format"` (`tab "style.mplstyle"`, `"Python helper"`, `"style.json"`).
- Search: `dialog "Go to section"`, `combobox "Section title"` (focused when the dialogue opens), `option` per section.
- Desk: `heading` with the section title, links named `Plan thesis/plans/<name>.tex:<range>` and `Prose thesis/prose/<name>.tex:<range>` (a one-line range is one number), "No plan yet" when no plan exists, `group "Plan items"` with `button "All"` and `button "To do N"`, `tablist "Panel"` with `tab "MCP"`, `tab "References"` and `tab "Figures"`.
- References: `textbox "Filter references"`, `button "Add source"`, a `listitem` whose name starts with the reference label and `button "More for <label>"`, with `menuitem "Cite in a sentence…"`, `"Open paper"`, `"Open DOI"`, `"Open notes"`, `"Copy \cite{key}"` and `"Remove from library"`.
- Figures: `textbox "Filter figures"`, `button "Add figure"`, lists named `"In the PDF"`, `"Waiting for the next build"`, `"Planned"`, `"Not placed"`, `"Wanted"` and `"Figure problems"`, and per row `button "Details for <title>"` and `button "More for <title>"`, where the title is `Figure N` or `Table N` once the build numbers it and the label or path before that, with `menuitem "Go to where it is placed"`, `"Move into prose…"`, `"Edit caption…"`, `"Place in a section…"`, `"Copy path"` and `"Open file"`, and after a write `button "Undo the last change"` under the status line.
- Figure dialogues: `dialog "Add figure"` with the file input `input[type=file][aria-label="Figure file"]`, `combobox "Folder"`, `textbox "File name"` and `button "Add"`; `dialog "Place figure"` and `dialog "Move into prose"` with `combobox "Section"`; `dialog "Edit caption"` with `textbox "Caption"` and `button "Save"`.
- Citation actions: `button "Citation <chip text>"`, such as `"Citation [2]"`, with `menuitem "Show in references"`, `"Open paper"`, `"Open DOI"` and `"Remove from this sentence"`, plus `group "Cite here: <first words>"` targets and `button "Go"` under a reference's uses.
- Citation dialogues: `dialog "Cite in a sentence"` with `combobox "Sentence"`, and `dialog "Add source"` with `textbox "DOI or doi.org link"` and `button "Add"`.
- Local MCP companion: footer `button` containing `"Local MCP"` opens `dialog "Local MCP server"` with endpoint copy, capability counts, client config tabs (`"Claude Code"`, `"Codex"`, `"Cursor"`), and live activity; on Map or Desk, `button "MCP"` opens the companion pane with copyable prompt starters, client configs, and live activity.
- Experiment Map: the sidebar item `--css 'a[href="/experiments"]'` (the name `Experiment Map` is not unique), `heading "Experiment Map"`, `tab "Timeline"` and `tab "Board"`, `searchbox "Search"`, `region "Canvas"`, `combobox "Dataset"`, `"Model"` and `"Who ran it"`, `button "Show gaps"`, a `dialog` named after the open item, and on the Board `button "Add note"`, `"Add planned experiment"`, `"Add experiments"`, `"Tidy by lane"`, `"Export"` and `"Clear board"`.
- Phone layout: `tablist "Document"` with `tab "Section"` and `tab "LaTeX"`, plus `button "MCP"` to open the companion pane (`tab "MCP"`, `tab "References"`, `tab "Figures"`).
- LaTeX tab: `tablist "Document"` with `tab "Section"` and `tab "LaTeX"`, `button "Edit here"` in the section header, and inside `generic "LaTeX workspace"` `button "Show the whole thesis"` (then `"Show this section"`), `button "Save copy"`, `button "History"`, the `combobox "Source file"` (disabled in section view), a `status` with the save word, `button "Show in PDF"`, `button "Recompile"` (`"Recompiling…"` while a build runs), `button "Recompile options"` with `menuitem "Recompile from scratch"`, the problems count button (`"4 warnings"`, `"1 error, 4 warnings"` or `"No problems"`), `textbox "LaTeX source editor"`, and `generic "PDF preview"` with `button "Zoom out"`, `"Zoom in"`, `"Page width"` and one `region "Page N"` per page; on a phone, `tablist "Code or PDF"`.
- Version history: `dialog "Version history"` with `textbox "Copy name"`, `button "Save copy"`, filters `All`, `Saved copies` and `This file` when opened from a source file, and a `list "Versions"`.
  In the comparison, file rows have `button "Replace file: <path>"`, and the whole version has `button "Replace all thesis files"`.
  See `latex-section`, `latex-whole` and `latex-history` in [LaTeX tab](features/latex-tab.md).

## Evidence

Evidence goes to `.cache/verify-manuscript/<id>/` in the repo, which Git ignores; set `VERIFY_EVIDENCE` to put it elsewhere.
`shot` and `snapshot --out` write there, `verify board` appends to `board.log`, Chrome saves downloads (such as the board's Export) in `downloads/`, and `down` adds an `instance/` folder with `next.log`, `chrome.log`, `steps.log` (the clone and copy steps), `state.json`, the clone's run records (`runs/*.json`), `git-log.txt` and `git-status.txt`.

Proof standards:

- Drive the path a user takes: click, type and press.
  `eval` reads evidence; it never acts, and it never calls an API route in place of the page.
- Capture the action and the state it leads to: a screenshot or snapshot before and after, not only the end.
- Check side effects next to what the page shows: the clone's files (`git -C <clone> diff`), its commits (`git -C <clone> log`), its run records in the `runs/` folder under the `dataDir` shown by `verify.mjs board -- workspace show --json` and versions in `<dataDir>/history.git`.
  For the Experiment Map, check its exported documents with `verify canvas --card <id>` or `--board`, and the command line's view with `verify board -- get --card <id> --json`.
- Mock nothing; the scratch clone is the isolation.
- Experiment Map: approve only by clicking Approve in the instance's own browser, on the clone's canvas.
  Never click Approve on the author's server on port 3000.
  Never `POST /api/canvas/ops` or `/api/canvas/page` by hand, and never read the board token: test its shape with `eval` and a regular expression, and never print it.
  A write from the agent goes through `verify board`, and a write from the author goes through a click or a key.
  A write from the command line must show in the open page with no reload; prove it with `wait` after the `board` call.
  The lorax launcher is out of scope, so a `link-run` record in a journey is written by hand; say so in the report.
  End each journey with `verify errors`, and keep the file it saves.

## Cleanup

```sh
node .agents/skills/verify-manuscript/scripts/verify.mjs down
```

It stops the Chrome and Next.js process groups that `up` started, by the ids in `state.json`, copies the logs and records into the evidence folder, and deletes `/tmp/verify-manuscript/<id>`.
It prints the evidence folder and what it holds; check that it is there.
Run `down` after a failed run too.
`down` first stops an `up` or `sync` that is still working on the instance, then stops a clone, copy or build that an interrupted `up` or `sync` left behind.
When `down` itself is interrupted, it says so; run it again.
Stopping `up` or `sync` with Ctrl-C, SIGTERM or SIGHUP stops what that command started, and the message says what to run next; after SIGKILL, `down` stops it, and the next `sync` stops a build that a killed `sync` left.
`ls` lists every instance with its mode, whether its processes are up, a build that still runs, and `starting`, `up did not finish` or `being removed`, so you can find one you left behind.
Every process is kept as its pid and its start time, so a command does not signal a pid whose saved start time differs.
When `down` finds a saved pid that is alive with a missing or different start time, it leaves that process alone and prints `cleaned <id> (not signalled because its saved start time is missing or differs: ...)` instead of `stopped`.
Never stop a process by name, never stop the author's port 3000 server, and never stop an instance another session started unless it is yours by its id.

## Gotchas

- Changing the viewport across 768 px remounts the desk, so the plan filter and the open panel tab reset.
- `Edit here` and the LaTeX tab open the prose heading, while plan item line links open the plan file.
- The writing agent's guard runs only the six read-paper scripts, `bib.py`, `check_note.py`, `extract.py`, `fetch.py`, `text.py` and `zoom.py`, so it cannot run this helper.
- `verify board` runs the clone's `manuscript/scripts/board.ts`.
  With several live instances, put `--run <id>` before the `--`, as in `verify board --run <id> -- get --json`; after the `--` every word goes to `board.ts`.
  A bare `node manuscript/scripts/board.ts` can reach the author's active workspace and talks to port 3000 by default, so a recipe never uses it.
- The instance's one tab is a map page while `/experiments` is open, so `page` commands reach it; after `open /` they exit 4.
- `manuscript/scripts/check-page-bridge.mjs` and `shoot.mjs` start their own Chrome and never start a server.
  Run `check-page-bridge.mjs` against an instance with its `BOARD_URL` and `MANUSCRIPT_ROOT` set.
  Never run `shoot.mjs` from a recipe, because its default address is the author's port 3000.
- The background-command limit of an agent harness does not stop an instance, because `up` detaches it; only `down` does.

## Helpers

- `scripts/verify.mjs` is the tool above.
- `scripts/test-mac-cleanup.mjs` and `scripts/test-origin-guard.mjs` test the Mac cleanup block and instance origin guards (`make test-skills`).
- `scripts/test-board-workspace.mjs` runs the real board CLI and checks that `verify canvas` exports from the clone's SQLite store.
- `scripts/mac-launcher.mjs` drives `manuscript/mac/serve.ts` in a scratch clone for [features/mac-app.md](features/mac-app.md), checking `ready`, `port-in-use`, stdin EOF shutdown and `inputs-changed` freshness, and stops every launcher in a `finally` block.
- `scripts/check-lifecycle.mjs` tests `verify.mjs` itself, then checks that nothing survives each scenario.
  It interrupts `up --prod` during the copy and the build (SIGINT, SIGTERM, SIGHUP, two SIGTERMs, a Ctrl-C to its group, SIGKILL) and `sync` during its build (SIGTERM, and SIGKILL followed by a recovering `sync`).
  It runs `down` during an `up` and during a `sync`, interrupts a `down`, times out a build, fails a rebuild, runs two `sync` at once and three after a killed one, takes the port while `sync` rebuilds, puts a foreign server on the port of a down instance and on the wildcard address, freezes Chrome during `sync`, closes the reader of `up`'s output, kills `up` after Chrome starts and starts four `up --prod` half a second apart.
  It also plants a reused pid, checks `down` under another `TZ`, tests the `spawnedAt` fallback, isolates foreign checkouts in `findRun`, refuses old-format states with manual inspection steps, runs `ls` through a symlink (`symlink-entry`), recovers from a stale `.clean` lock directory, takes ports during `up --prod`, verifies the fingerprint is saved only after `sync` is ready, asks for port 3000, bad ports, a busy port and a mistyped option, starts a dev instance, runs `sync` on one whose server died and runs `doctor` on a half-started one.
  Run it alone under `caffeinate -i` after every change to `verify.mjs` so idle sleep does not expire scenario timeouts (`caffeinate -i` prevents idle sleep only, not lid-close or forced sleep); it takes about 20 minutes on an idle Mac (set `VERIFY_CHECK_WAIT_SCALE` to override its load-based wait multiplier) and writes `report.txt` to `.cache/verify-manuscript/check-<time>-<id>/`.

  ```sh
  caffeinate -i node .agents/skills/verify-manuscript/scripts/check-lifecycle.mjs            # every scenario
  node .agents/skills/verify-manuscript/scripts/check-lifecycle.mjs --list                   # their names
  caffeinate -i node .agents/skills/verify-manuscript/scripts/check-lifecycle.mjs pid-reuse  # some of them
  ```

  Each scenario uses its own scratch root under `/tmp/verify-manuscript-check-<time>-<id>/`, so it never sees or stops another session's instance.
