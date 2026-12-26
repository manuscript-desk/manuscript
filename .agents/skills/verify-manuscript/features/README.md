# Manuscript verification map

Use the `dataDir` reported by `verify.mjs board -- workspace show --json` for this instance.

This folder is the maintained source for verifying what the author sees and does in Manuscript.
Read this index before you drive the app, then use the matching feature file as the recipe.

## Baseline preconditions

- Start an instance with `verify up` and require `verify doctor` to print `healthy`.
- In every recipe, `verify` stands for `node .agents/skills/verify-manuscript/scripts/verify.mjs`, run from the repo root with `--run <id>` for the instance you started.
  The `v` function in the Drive section of [SKILL.md](../SKILL.md) sets the id once per shell call.
- A recipe runs the same way on a `verify up --prod` instance, which serves the production build.
- The instance's thesis is the repo's `HEAD`, in a scratch clone at `/tmp/verify-manuscript/<id>/repo`; `<clone>` below means that path.
- The recipes use a planned section from `examples/minimal-thesis/` (or the active thesis) that has Have points, To do items and no prose yet.
  If a later commit drafts it, pick another section that the map shows with `–` words, and note the swap in the proof.
- Never drive port 3000 or any instance that this run did not start.
- The `experiments-*` recipes use the clone's SQLite Experiment Map, seeded once from its legacy `manuscript/canvas/` folder.

## Driving conventions

- Start each recipe from a fresh `open` of its first page unless it says otherwise.
- Find controls by role and accessible name; take them from `verify snapshot -i`.
- Use `--css` only for the change rows, whose handle is the `aria-label` that starts with `Change at line`.
- Wait for the state you expect with `verify wait`, never with a fixed sleep.
- Treat each command as literal; keep quoted names unchanged.
- Run agent commands for the Experiment Map with `verify board -- <board.ts args>`, which sets the instance's `BOARD_URL` and `MANUSCRIPT_ROOT`, and read the validated export with `verify canvas`.
  Never run a bare `node manuscript/scripts/board.ts` in a recipe: it writes the real canvas and talks to port 3000.
- Use card ids that start with `verify-`, so evidence from different recipes does not mix.
- End each `experiments-*` recipe with `verify errors`.

## Proof and skip reporting

- Capture the action and the state it leads to, with `verify shot` and `verify snapshot -i --out`, before and after.
- Check the side effect next to the screen: `git -C <clone> diff`, `git -C <clone> log`, `<dataDir>/runs/*.json` and `git -C <clone> for-each-ref refs/manuscript`.
- Name the feature file and the sub-feature ID with each artefact, for example `review/review-keep-2-kept.png`.
- Report an entry point you could not reach with the command you ran and the precondition that was missing.
- Do not report a sub-feature as verified through a different entry point than the one it names.

## Feature entry contract

Each feature file starts with an H1 title and one paragraph on what the author sees.
It then has exactly four H2 sections in this order.

1. `Sub-features` lists short IDs with one line for each behaviour.
2. `How to get to it (user POV)` lists every way the author reaches it.
3. `Driving it with verify.mjs` starts with `Preconditions:` and pairs each action with an exact command and what proves it.
4. `Gotchas` lists traps that waste or spoil a run.

## Features

- [Map](./map.md) covers the outline of the thesis, the title dialogue, the sidebar, the theme and the state when no thesis is found.
- [Go to section](./go-to-section.md) covers the search dialogue from the button and from the keyboard.
- [Desk](./desk.md) covers one section's header, prose, plan, plan filter and the phone layout.
- [Research sources](./research.md) covers importing real records, saving open PDFs, the PDF jail (`make test-pdf-jail`), the PDF write guard, checking a source and its quotes, and browsing in the research browser.
- [LaTeX tab](./latex-tab.md) covers the source editor, autosave, the PDF that follows the disk, problems, SyncTeX both ways, the section view (`latex-section` and `latex-whole`) and version history (`latex-history`).
- [Experiment Map page](./experiments-page.md) covers the route, the sidebar entry, the write token, live updates, the figures and the guards.
- [Experiment timeline and filters](./experiments-timeline.md) covers the timeline, Search, the status and list filters, Density, Show gaps, the empty state and the themes.
- [Open an item on the Experiment Map](./experiments-open.md) covers the experiment and card sheets, Show on board, and closing.
- [Plan a card on the Experiment Map](./experiments-plan.md) covers Add planned experiment, `add-card`, live updates, editing and the privacy refusal.
- [Approve a run on the Experiment Map](./experiments-approval.md) covers the Approve popover, Revoke approval, a spec change that voids the approval, the run gate and the bridge refusal.
- [Arrange the Experiment Map board](./experiments-board.md) covers notes, dragging, lines, hiding and adding experiments, Tidy by lane, Export, Clear board and the themes.
- [Steer the Experiment Map as the agent](./experiments-bridge.md) covers `page snapshot`, `page act`, `page query` and the bridge's limits.
- [References](./references.md) covers the bibliography panel, dragging and keyboard citation, source navigation, registry imports, Undo and build numbering.
- [Figures](./figures.md) covers the figure library panel, problems, source navigation, adding a file, placing and moving a figure, Undo and build numbering.
- [Figure Style](./figure-style.md) covers `/figure-style`, the Nature Portfolio seed, presets, controls, greyscale proof, saving `figures/style.json` and `figures/style.mplstyle`, and export tabs.
- [Manuscript MCP](./mcp.md) covers `/api/mcp`, `/api/mcp/status`, the sidebar Local MCP dialogue, the MCP companion panel, SEP-2640 skills (`io.modelcontextprotocol/skills`), Thesis Map and Experiment Map tools, Figure Style resources, `localOnly` guards and the stdio bridge `scripts/mcp.ts`.
- [Mac app](./mac-app.md) covers the Swift and Node tests, scratch `Manuscript.app` bundle build and install guards, `mac/serve.ts` launcher events, freshness, port probing, EOF shutdown and the native AppKit shell limits.

## Proof status

Earlier historical proof records predated the move to the standalone local MCP-first architecture and removal of the built-in agent chat runtime.

Driven end to end with `verify.mjs` on 2026-11-23 (instance `20261124-054623-f813`):

- `map-list`, `map-summary`, `map-open`, `sidebar`, `theme`.
- `search-open-button`, `search-open-keyboard`, `search-filter`, `search-empty`, `search-pick`, `search-close`.
- `desk-header`, `desk-plan`, `desk-filter`, `desk-chapter`, `desk-phone`.

Driven end to end with `verify.mjs` on 2026-11-25 (instance `20261126-040652-3c1f`):

- `latex-open`, `latex-autosave`, `latex-rebuild`, `latex-problems`, `latex-forward`, `latex-inverse`, `latex-files`, `latex-external`, `latex-fresh`, `latex-phone`.

Driven end to end with `verify.mjs` on 2026-11-26 (instance `20261126-164551-0207`):

- `map-title`: save, clearing the subtitle, a markup title kept byte for byte, keyboard-only use and both themes.

The `experiments-*` recipes were driven with `verify.mjs` on 2026-11-26 (instance `20261126-043356-8672`, port 3150, Next.js dev) against the merged app: `page-sidebar`, `page-direct`, `page-token`, `page-live`, `page-stream`, `page-figure`, `page-guards`, the timeline search, status, list, density, gaps, empty, clear and dark-theme steps, `open-experiment`, `open-card`, `open-show-on-board`, `plan-browser`, `plan-cli`, `plan-after`, `plan-edit-browser`, `plan-edit-cli`, `plan-privacy`, every approval step, `board-note`, `board-drag`, `board-hide`, `board-tidy`, `board-export`, `board-clear`, `bridge-snapshot`, `bridge-act`, `bridge-query`, `bridge-refuse`, `bridge-routing` and `check-page-bridge.mjs` (all checks passed).
Not driven: `board-connect` and `board-label` (no stable handle), `board-theme` for the board and its card sheet, the server-restart case of `page-token`.

Driven end to end with `verify.mjs` on 2026-11-27 at `2e3fc77`:

- Every `search-*` step of [Go to section](./go-to-section.md) on the dev server (instance `20261127-214921-e25c`), by an agent that followed this skill cold.
- Every `search-*` step on the production build (instance `20261127-215034-b03c`, `up --prod`), with no console errors, and a `sync` that rebuilt the server and served a changed dialogue string.

Driven end to end on 2026-11-28 on the working tree that became `c894bfd` (evidence `.cache/verify-manuscript/check-20261128-100905-W46S5v/`, run alone on an idle Mac): all 33 scenarios in `scripts/check-lifecycle.mjs` passed in one run (21 minutes), covering failed-build `sync` followed by `down`, mid-build signals and `SIGKILL` recovery, `TZ`-independent process start checks, `spawnedAt` fallback, `findRun` checkout isolation, old-format state refusal, port contention during `up` and `sync`, fingerprint saving only after ready, frozen-Chrome `sync`, lock-holder handling and four parallel `up --prod` runs.

Driven end to end on 2026-11-28 for [Mac app](./mac-app.md) on the working tree that became `44b235f` (evidence `.cache/verify-manuscript/mac-app-20261128-195542.log`): `make test-mac` (Swift `ManuscriptCoreTests` and `ManuscriptLauncherTests`), `npm --prefix manuscript test -- mac/` (4 files, 61 tests), `mac-build` (scratch `npm run mac -- --port 3500 --dest "$D"`, `codesign --verify --strict`, `plutil` port check, and symlink plus foreign `Contents/Info.plist` bundle refusals at `"$D2/Manuscript.app"`) and `scripts/mac-launcher.mjs` (`mac-launcher-ready` with HTTP 200 on `/`, `/experiments` and `/api/canvas`, `mac-launcher-port-in-use` on both `127.0.0.1` and `::1`, `mac-launcher-lifetime` on stdin EOF, `mac-launcher-freshness` for unchanged inputs and `inputs-changed`, `layout.tsx` restoration and guard refusals for real repo / ports outside `3500–3599`) all passed; `mac-shell` was not driven (`make test-mac` covers only `ManuscriptCore` and `LauncherProcess` logic).

Driven on 2026-11-28 on the working tree built on `f13df63` (evidence `.cache/verify-manuscript/test-skills-20261128.log`): `scripts/test-mac-cleanup.mjs` passed through `make test-skills`, proving the Clean up block's `S` and exact `ID` guards across 1 valid verify ID, 9 invalid IDs (empty, missing, real, slash, `..`, newline, empty-suffix and mismatched) and 10 hostile `S` cases (including matching-ID nested/dot/dash/underscore/unanchored dirs, pre-source marker checks and `env.sh`-rewritten `S`).

Driven with `verify.mjs` on 2026-11-29 at `0bfe578` (instance `20261130-035256-f7fa`, dev server, evidence not kept): drove `go-to-section` keyboard pick, `desk` plan filter and phone layout (`--within Document`), `references` and `figures` panels, `latex-tab` PDF render, and Experiment Map timeline search, `Show on board` auto-close, CLI `add-note` sticky and page bridge.

- `experiments-approval` and `mcp` checks use the scratch clone's isolated workspace.
