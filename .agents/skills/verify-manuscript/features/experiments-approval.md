# Approve a run on the Experiment Map

The author approves the exact spec of a proposed card with the Approve button, withdraws it with Revoke approval, and sees the approval fall away when the agent changes the spec.
The agent can propose and record runs but can never approve.

## Sub-features

- `approve-open` opens the viewport-bounded `Approve this run?` dialogue with the frozen spec, its short hash and the cost.
- `approve-confirm` moves the card to Approved, stores the approval with the spec hash, and logs it as the author's.
- `approve-revoke` moves an approved card back to Waiting for approval and logs the withdrawal.
- `approve-void` removes the approval when the agent sets a new spec, and logs why.
- `approve-run-gate` refuses a run whose spec hash is not the approved hash as a conflict, and accepts the right one.
- `approve-agent-refused` refuses every approve or revoke attempt through the page bridge.

## How to get to it (user POV)

- The author opens a proposed card from its timeline chip, from the Waiting for approval filter, or with Open on its board card, and uses Approve in the Approval section of the sheet.
- The author uses Approve on the card face on the board.
- The author uses Revoke approval in the Approval section of an approved card.
- The agent proposes with `set-spec` and records runs with `link-run`.
  There is no approve command.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
- No card `verify-approve` exists (`verify board -- get --card verify-approve` exits 1).
- Approve only in the instance's own browser, on the clone's canvas.
  Never click Approve on the author's own server on port 3000, and never POST to `/api/canvas/ops` by hand.
  Never read the board token; the click in the page is the only way to approve.

Set these once in each shell call that needs them:

```sh
SPEC='{"repo":"runner","step":"train","args":["--epochs","3"],"view":"spectra","feature":"absorption","arm":"frozen","seeds":[0,1,2],"gpu":"A100","timeout_s":3600,"cost_estimate_usd":4.5,"kill_rule":"stop if the loss is NaN","protocol_sha":"abc1234"}'
SPEC2='{"repo":"runner","step":"train","args":["--epochs","5"],"view":"spectra","feature":"absorption","arm":"frozen","seeds":[0,1,2],"gpu":"A100","timeout_s":3600,"cost_estimate_usd":6,"kill_rule":"stop if the loss is NaN","protocol_sha":"abc1234"}'
```

- **Propose.** The agent adds a card and sets its spec.
  Run `verify board -- add-card --id verify-approve --title "Verify approve flow" --lane other --question "Does the Approve button bind to the spec?"` and `verify board -- set-spec verify-approve --json "$SPEC"`.
  Both exit 0, and `verify wait --role button --has "Waiting for approval 1"` passes with no reload.
- **Open the card.** Choose its chip on the timeline.
  Run `verify click --role button --has "Verify approve flow" --within Canvas` and `verify wait --text "Waiting for you"`.
  A dialog named `Verify approve flow` shows the spec.
  Run `verify shot approval/1-sheet-proposed`.
- **Open the dialogue (`approve-open`).** Choose Approve.
  Run `verify click --role button --name Approve --within "Verify approve flow"`, `verify wait --role dialog --name "Approve this run?"` and `verify wait --text "US\$4.50 estimated"`.
  Run `verify shot approval/2-approve-popover`; it shows the spec, `Spec hash <12 hex>` and `US$4.50 estimated`.
- **Approve (`approve-confirm`).** Choose Approve run.
  Run `verify click --role button --name "Approve run" --within "Approve this run?"` and `verify wait --text "Approved by"`.
  Run `verify shot approval/3-approved`.
  `verify board -- get --card verify-approve --json` shows `"status": "approved"` and an `approval` with `"via": "board-button"` and a `spec_hash`.
  `verify canvas --card verify-approve` shows the stored approval and a log entry `Approved the spec <12 hex>.`.
- **Run gate (`approve-run-gate`).** The agent records a run with the wrong hash, then the right one.
  Run `verify board -- link-run verify-approve --json '{"sha":"abc1234","app_id":"ap-verify-1","spec_hash":"0000000000000000000000000000000000000000000000000000000000000000","started":"2026-11-24T06:00:00Z","finished":null,"outcome":"running","results_path":"results/verify","metrics":{},"counts":{}}'`; it exits 3 with `the run does not match the approved spec`, and the card stays approved.
  Read the approved hash with `verify board -- get --card verify-approve --json`, then run the same `link-run` with that `spec_hash`; it exits 0.
  `verify wait --role button --has "Running 1"` passes, and the sheet badge reads Running.
  This run record is hand-written because external job launchers are out of scope; say so in the report.
- **Revoke (`approve-revoke`).** Use a second card, because a card with a run cannot go back.
  Run `verify board -- add-card --id verify-revoke --title "Verify revoke flow" --lane other` and `verify board -- set-spec verify-revoke --json "$SPEC"`, close the sheet with `verify press Escape` and `verify wait --role dialog --name "Verify approve flow" --gone`, then open `Verify revoke flow`, and approve it as in the steps above, waiting for the `Approve this run?` dialog and for `estimated` before each click on Approve run.
  Run `verify click --role button --name "Revoke approval"` and `verify wait --text "Waiting for you"`.
  `verify board -- get --card verify-revoke --json` shows `"status": "proposed"`, `"approval": null` and the log entry `Withdrew the approval.`.
- **Void on a new spec (`approve-void`).** Approve `verify-revoke` again, then let the agent change the spec.
  Run `verify board -- set-spec verify-revoke --json "$SPEC2"` and `verify wait --text "Waiting for you"`.
  Run `verify shot approval/4-spec-changed`.
  `verify board -- get --card verify-revoke --json` shows `"status": "proposed"`, `"approval": null` and an agent log entry `New spec: the approval of <12 hex> no longer applies.`
- **Bridge refusal (`approve-agent-refused`).** With the `Verify revoke flow` sheet open and its Approve button on screen, try to approve through the bridge.
  Run `verify board -- page act Approve press`, `verify board -- page act Approve click`, `verify board -- page act Revoke click` and `verify board -- page act Canvas approve card:verify-revoke`.
  Each exits 1 with `"ok": false`.
  The first three say `No component "Approve"` (or `"Revoke"`), because the bridge does not list those buttons, and the last says `canvas c<N> takes no approve now. It takes: open, close, showOnBoard.`
  Copy each message into the report.
  `verify board -- get --card verify-revoke --json` still shows `"status": "proposed"` and `"approval": null`.
- **Proof.** Run `verify errors --out approval/errors` and require `no console errors`.
  Keep `<evidence>/approval/*.png`, `<evidence>/board.log` and, after `down`, `<evidence>/instance/`.

## Gotchas

- The sheet's Approve and the board card's Approve share the name `Approve`.
  On the timeline, scope with `--within "<card title>"`; on the board, the card face sits in a `group`, so scope with the sheet closed.
- Approve run stays disabled until the dialogue has worked out the hash.
  Wait for `estimated` with a price before you choose it.
- A card that is running cannot be revoked or re-proposed (`revoke` requires `approved`; `set-spec` refuses only `running`, so finished or verdict cards can be re-proposed); use a fresh card for each sub-feature that needs a clean state.
- `set-spec` while the sheet is open changes the sheet live; wait for `Waiting for you`, not for a reload.
- A `page act` step that exits 2 is a usage error, not a refusal.
  Check that each argument went in as its own word before you count it as proof.
- Approve in a verify instance only.
  `verify board` only uses the clone's Experiment Map.
  Never run a bare `node manuscript/scripts/board.ts` during verification: it writes the real canvas and talks to port 3000.
