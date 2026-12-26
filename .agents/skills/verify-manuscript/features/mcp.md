# Manuscript MCP

Manuscript exposes a local-only Model Context Protocol server at `/api/mcp` and a stdio bridge at `manuscript/scripts/mcp.ts` so external agents can read and update the Thesis Map, Experiment Map, Figures library, Figure Style and SEP-2640 Agent Skills (`io.modelcontextprotocol/skills`).

## Sub-features

- `mcp-discover` returns `405` with `Allow: POST` on `GET /api/mcp` for Streamable HTTP compliance and handles both `initialize` and stateless `server/discover` (`2026-07-28`) over `POST /api/mcp`, advertising `io.modelcontextprotocol/skills` with `directoryRead: true`.
- `mcp-skills-sep2640` serves `skills/list`, `skills/get`, `resources/directory/read` and `resources/read` for `skill://manuscript/<skill>/<path>` with exact byte sizes and `sha256:` digests matching `.agents/skills/`.
- `mcp-thesis` reads the Thesis Map and sections (`thesis_get_map`, `thesis_get_section`, `thesis_read_source`, `manuscript://thesis/map`), applies lint-gated edits (`thesis_edit_source`, `thesis_add_plan_item`), manages validated domain terms in `project-words.txt` (`thesis_get_dictionary`, `thesis_add_dictionary_words`, `manuscript://thesis/dictionary`), and refuses edits to `thesis/preamble.tex` and `references/library.bib`.
- `mcp-experiments` reads live chapter experiments and mutates the Experiment Map (`experiments_get_board`, `experiments_add_card`, `experiments_record_external`, `experiments_set_status`, `experiments_link_run`, plus the remaining card, lane, note and check tools) with `actor: "agent"`, live SSE updates (`canvas:update` and `chapter:update`) on `/experiments`, privacy enforcement and no approval command.
- `mcp-figures` uploads, places, captions, moves and undoes thesis figures (`figures_add`, `figures_place`, `figures_caption`, `figures_move`, `figures_undo`) up to 8 MB decoded inside a 12 MB JSON-RPC body, returning HTTP `413` above 12 MB and refusing invalid magic bytes, path traversal and cspell directives in captions.
- `mcp-figure-style` reads and updates `figures/style.json` and `figures/style.mplstyle` via `figures_get_style`, `figures_update_style`, `manuscript://figures/style` and `manuscript://figures/style.mplstyle`.
- `mcp-status` serves `GET /api/mcp/status` with server metadata, dynamic endpoint URL, workspace status, live tool/resource/prompt/skill counts, recent MCP activity and copy-paste configs for Claude Code, Codex and Cursor.
- `mcp-sidebar` renders the footer `Local MCP` button on every page and opens `dialog "Local MCP server"` with endpoint copy, capability counts, client config tabs and live client activity.
- `mcp-companion` renders the `MCP` companion tab on the Map and section Desk with context-aware copyable prompt starters, client config tabs and live activity updated as external MCP calls arrive.
- `mcp-guards` enforces `localOnly` (refusing cross-site `Origin` or `Sec-Fetch-Site` headers with 403 and non-JSON POST bodies with 403).
- `mcp-stdio` forwards newline-delimited JSON-RPC 2.0 via `MANUSCRIPT_MCP_URL=<url>/api/mcp node manuscript/scripts/mcp.ts`.

## How to get to it (user POV)

- Open the `Local MCP` button in the sidebar footer to inspect status, copy the endpoint or grab ready-to-paste client configs.
- Open the `MCP` companion tab on the Map or any section Desk to copy prompt starters and watch live MCP tool calls.
- Configure an MCP client to connect over Streamable HTTP to the author's server at `http://127.0.0.1:3000/api/mcp`.
  During verification, substitute the scratch instance's `<url>` from `verify ls` or `verify up` and never target port 3000.
- Or configure a stdio MCP client to run `node manuscript/scripts/mcp.ts` (or `npm --prefix manuscript run mcp`), setting `MANUSCRIPT_MCP_URL` when using another port.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`.
- Read `<url>` (for example `http://127.0.0.1:3100`) from `verify ls` or `verify up`; never target port 3000.

- **Status API (`mcp-status`).** Run `curl -sS <url>/api/mcp/status` and require `server.name === "manuscript"`, `endpoint === "<url>/api/mcp"`, `counts.tools >= 27`, and `clients` entries for `claude-code`, `codex` and `cursor` without hardcoded home paths.
  Run `curl -s -o /dev/null -w '%{http_code}\n' -H 'Origin: https://evil.example' <url>/api/mcp/status` and require `403`.
- **Sidebar MCP dialogue (`mcp-sidebar`).** Run `verify open /` and `verify click --role button --has "Local MCP"`.
  Run `verify wait --role dialog --name "Local MCP server"` and `verify snapshot -i --out mcp/sidebar-dialog.aria`.
  Confirm the endpoint URL, capability counts and client tabs (`Claude Code`, `Codex`, `Cursor`) render cleanly, then close the dialogue with `verify press Escape`.
- **Companion panel and live activity (`mcp-companion`).** Open a section with `verify open /s/<section-id>`, click `verify click --role button --name "MCP"` (if the pane is closed) and select `tab "MCP"`.
  Verify copyable prompt starters, client config tabs and the live activity section render without console errors.
  Send an `initialize` call naming a client followed by a `thesis_get_map` tool call to `<url>/api/mcp`, then confirm the client name and `thesis_get_map` call appear in `GET <url>/api/mcp/status` and in the companion activity list.
- **Discovery (`mcp-discover`).** Run `curl -sS -i <url>/api/mcp` and require status `405` with header `allow: POST`.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"protocolVersion":"2026-07-28"}}' <url>/api/mcp` and require `result.capabilities.extensions["io.modelcontextprotocol/skills"].directoryRead === true`.
- **SEP-2640 skills (`mcp-skills-sep2640`).** Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":2,"method":"skills/list","params":{}}' <url>/api/mcp` and require `academic-prose`, `nature-figures`, `phd-researcher`, `read-paper` and `find-papers` with `sha256:` resource digests.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":3,"method":"skills/get","params":{"uri":"skill://manuscript/nature-figures/SKILL.md"}}' <url>/api/mcp` and `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":4,"method":"resources/read","params":{"uri":"skill://manuscript/nature-figures/SKILL.md"}}' <url>/api/mcp`.
  Compare the `SKILL.md` entry in `result.skill.resources[].digest` (from `skills/get`) and `result.contents[0]._meta.digest` (from `resources/read`) against `sha256:` plus the hex digest printed by `shasum -a 256` on the active skill file.
- **Thesis Map, allowed write and guard (`mcp-thesis`).** Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"thesis_get_map","arguments":{}}}' <url>/api/mcp` and verify chapters are returned.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"thesis_edit_source","arguments":{"path":"thesis/preamble.tex","oldText":"\\usepackage","newText":"\\usepackage"}}}' <url>/api/mcp` and require `isError: true` with text containing `MCP edits are allowed only under thesis/plans/, thesis/prose/ and thesis/frontmatter/`.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"thesis_add_plan_item","arguments":{"sectionId":"<section-id>","kind":"note","text":"Verification note added via MCP."}}}' <url>/api/mcp` and verify `isError` is absent and the plan file contains `Verification note added via MCP.`.
  Clean up the plan file with `git -C <clone> checkout -- thesis/plans/` so later desk checks keep the original line range.
  Call `thesis_add_dictionary_words` with a novel token (such as `Zorflimnark`), verify `thesis_get_dictionary` and `manuscript://thesis/dictionary` list it, verify `thesis_edit_source` now accepts that token while `thesis_add_dictionary_words` refuses `cspell:disable` and invalid tokens, then restore `project-words.txt` and the edited `.tex` file.
- **Figures upload, placement and 12 MB limit (`mcp-figures`).** Upload a valid >2 MB PNG or PDF via `figures_add` over both Streamable HTTP and stdio (`MANUSCRIPT_MCP_URL=<url>/api/mcp node manuscript/scripts/mcp.ts`), then exercise `figures_place`, `figures_caption`, `figures_move` and `figures_undo`.
  Confirm that a body over 12,000,000 bytes returns HTTP `413` cleanly over both Streamable HTTP and stdio, and that bad magic bytes, `../` folders and cspell directives in captions are refused.
- **Experiment Map live sync, external recording and approval boundary (`mcp-experiments`).** Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":8,"method":"tools/call","params":{"name":"experiments_add_card","arguments":{"id":"verify-mcp-card","title":"Verify MCP card","lane":"other"}}}' <url>/api/mcp`.
  Run `verify wait --text "Verify MCP card"` to prove live SSE sync with no reload.
  Record an externally completed experiment with `experiments_record_external`, confirm it appears live on `/experiments` with `"Recorded externally"` provenance and no approval control, and confirm `experiments_set_spec` and `experiments_set_status` refuse it while counts below 5 fail privacy checks.
  Append a temporary experiment era to `<clone>/thesis/plans/chapter-1.tex` and confirm `/experiments` refreshes live via `chapter:update` into a derived lane, then restore `chapter-1.tex`.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"experiments_set_status","arguments":{"id":"verify-mcp-card","status":"approved"}}}' <url>/api/mcp` and require `isError: true` with text naming `Invalid arguments for experiments_set_status` and `status`.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"experiments_link_run","arguments":{"id":"verify-mcp-card","run":{"sha":"abcdef1","app_id":"verify-app","spec_hash":"0000000000000000000000000000000000000000000000000000000000000000","started":"2026-11-29T00:00:00Z","finished":null,"outcome":"running","results_path":"results/verify.json","metrics":{"auroc":0.8},"counts":{"subjects":20}}}}}' <url>/api/mcp` and require `isError: true` with text refusing the unapproved card.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"experiments_get_board","arguments":{"cardId":"verify-mcp-card"}}}' <url>/api/mcp` and require `result.structuredContent.status === "idea"`.
- **Figure Style (`mcp-figure-style`).** Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":12,"method":"tools/call","params":{"name":"figures_get_style","arguments":{"format":"summary"}}}' <url>/api/mcp` and `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":13,"method":"resources/read","params":{"uri":"manuscript://figures/style.mplstyle"}}' <url>/api/mcp`; require the active style spec and `pdf.fonttype: 42`.
  Run `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":14,"method":"tools/call","params":{"name":"figures_update_style","arguments":{"preset":"academic-thesis"}}}' <url>/api/mcp` and verify `<clone>/figures/style.json` holds `"academic-thesis"`.
  Restore the Nature seed with `curl -sS -X POST -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":15,"method":"tools/call","params":{"name":"figures_update_style","arguments":{"preset":"nature"}}}' <url>/api/mcp` and verify `<clone>/figures/style.json` holds `"nature"`.
- **HTTP guards (`mcp-guards`).** Run `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: https://evil.example' -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":16,"method":"ping"}' <url>/api/mcp` and require `403`.
  Run `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Sec-Fetch-Site: cross-site' -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":17,"method":"ping"}' <url>/api/mcp` and require `403`.
  Run `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'content-type: text/plain' -d '{"jsonrpc":"2.0","id":18,"method":"ping"}' <url>/api/mcp` and require `403`.
- **Stdio bridge (`mcp-stdio`).** Pipe `{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"protocolVersion":"2026-07-28"}}` into `MANUSCRIPT_MCP_URL=<url>/api/mcp node manuscript/scripts/mcp.ts` and require a JSON-RPC reply with `serverInfo.name === "manuscript"`.
- **Proof.** Run `verify errors --out mcp/errors` and require `no console errors`.

## Gotchas

- Never run `node manuscript/scripts/mcp.ts` without `MANUSCRIPT_MCP_URL` during verification, because its default endpoint is the author's server on port 3000.
- `verify.mjs` copies uncommitted files only under `manuscript/`; uncommitted edits under `.agents/skills/` or `figures/` are read from `HEAD` unless committed or copied into `<clone>`.
- This recipe writes a card to the clone's Experiment Map and restores `figures/style.json`.
  Run it last or on its own instance so it does not affect other recipes.
- Every `thesis_edit_source` and `thesis_add_plan_item` call runs `latexindent`, `chktex` and `cspell` synchronously and can take several seconds.
