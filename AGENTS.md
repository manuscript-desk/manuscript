<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

# Experiment Map: rules for agents

The author plans experiments on the Experiment Map (`/experiments`) and talks to you.
You do the rest: you read the board, write cards and specs, run the work, and put the results on the cards.

## Read and write the board only through the CLI

- Run `npm run board -- <command>` in `manuscript/`, or `node manuscript/scripts/board.ts <command>` from the repo root.
- Never edit the SQLite database or the legacy `manuscript/canvas/` files by hand.
  The CLI checks every write for privacy and uses the same store as the browser.
- Start with `npm run board -- get` to see the board, and `get --card <id> --json` for one card.
- Run `npm run board -- check` to validate the active workspace's board.

## Show the author things in the page

- Use `npm run board -- page snapshot` to see what the author looks at: the view, the filters and the open item.
- Use `page act` to steer the view for them, for example to open a card, show it on the board, or set the filters.
- Use the page only to show things.
  Write every change to the board with the CLI commands above.
- The bridge refuses Approve and Revoke, and cannot see controls that write the board.
  Never try to get around that.
- The page answers only while `/experiments` is open in the Mac app or a browser.
  Without a page the CLI exits 4.

## Approval

- Only the author approves a run, with the Approve button on the card in the app or a browser.
- There is no approve command.
  Never write an approval into a file, never call the HTTP API, and never read the write token from the page.
  You can do these things as the same computer user, so the rule, not the code, is what stops you.
- An approval binds to the hash of the spec.
  If you change the spec with `set-spec`, the approval goes and the card waits for the author again.
- Never launch a run for a card whose status is not `approved`.
  `link-run` refuses a run whose `spec_hash` is not the approved hash.
- After a verdict, a new run needs a new spec and a new approval.

## The loop

1. `add-card` for a new idea, with `--after` to link it to the experiments it builds on.
2. `set-spec` with the full spec, then tell the author in chat that the card waits for approval, with the cost and the kill rule.
3. When the card shows `approved`, launch the run on your experiment runner and record it with `link-run` (`finished: null`, `outcome: "running"`).
4. When the run ends, `link-run` again with the same `app_id`, the finish time, the outcome, the metrics and the counts.
5. Read the results, then `set-status` with the verdict and `add-note --card <id>` with one or two sentences on what it means.
6. When a result is final, draft its entry for the experiment map in `thesis/plans/chapter-1.tex` and ask the author before you change the chapter.
   Edits to `thesis/plans/chapter-1.tex` appear live on `/experiments` with no extractor script.
7. To record an already-completed external experiment (such as an external audit completed outside Manuscript) without editing `thesis/plans/chapter-1.tex`, use `record-external` (`npm run board -- record-external` or MCP `experiments_record_external`).
   Recorded cards keep their recorded fields and evidence immutable (append-only log notes remain allowed via `add-note` or `experiments_add_note`), carry no spec, approval or runs, enforce the same privacy checks and never launch compute or bypass approval on runnable cards.

## Privacy

The author shares this screen with supervisors, and the board can appear in exports and backups.

- Put only aggregate counts and metrics on a card.
  Never put a participant, subject, session or file identifier on a card, in a path, or in a note.
- Every count must be at least 5 (minimum cell-size threshold).
  Merge or leave out smaller cells before you write them.
- Never put sensitive raw records or personal text on a card.
- The CLI refuses writes that break these rules.
  If it refuses, fix the data, not the check.
- The check is a safety net, not a guarantee.
  Read your own text for counts below 5 in any phrasing before you write it.

## Facts

- Never invent a result.
  A number goes on a card only if it comes from a run record or a results file that you read.
- Write British English, one sentence on each line in Markdown.
- To see a change to the Experiment Map work in the real app, use `.agents/skills/verify-manuscript/SKILL.md` and its `experiments-*` recipes.
  Never run the board CLI against the author's own server on port 3000 for a test.
