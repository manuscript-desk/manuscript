# Experiment Map page

The Experiment Map is a second page of Manuscript, at `/experiments`.
The author opens it from the sidebar, sees the 84 chapter experiments on a timeline and on a board, and an agent changes the board through a command line while the page updates at once.

## Sub-features

- `page-sidebar` opens the page from `Experiment Map` in the sidebar, with a client-side move and no full reload.
- `page-direct` opens the page from its address, with the breadcrumb `Experiment Map` and the heading `Experiment Map`.
- `page-token` holds the write token in a `board-token` meta tag of 64 hexadecimal characters, after a direct load and after a client-side move from `/`.
- `page-live` shows a card written by the command line in the open page, with no reload.
- `page-stream` serves `GET /api/canvas/events` as a live stream: `ready` at once, `canvas:update` after a write, and a ping within 15 seconds.
- `page-figure` loads a figure of an experiment from `/figures/...`, refuses a path outside `figures/`, and sets a sandbox policy.
- `page-guards` refuses a page call that carries an `Origin` header.
- `page-map-intact` leaves the thesis map at `/` and a desk working.

## How to get to it (user POV)

- The author chooses `Experiment Map` in the sidebar, under `Map`.
- The author types `http://127.0.0.1:3000/experiments`, or the instance's port in a verify instance.
- The agent runs `npm run board -- <command>` in `manuscript/`, or `node manuscript/scripts/board.ts <command>`.

## Driving it with verify.mjs

Preconditions:

- `verify doctor` prints `healthy`, including the `/experiments` and `board.ts check` lines.
- `<url>` below is the instance address from `verify ls`, for example `http://127.0.0.1:3100`.
- No card `verify-live` exists: `verify board -- get --card verify-live` exits 1.

- **Sidebar (`page-sidebar`).** Start on the map and move by the sidebar.
  Run `verify open /`, then `verify eval '(window.__sameDocument = "yes")'` to mark the document, then `verify click --css 'a[href="/experiments"]'` and `verify wait --role heading --name "Experiment Map"`.
  `verify eval 'location.pathname'` prints `"/experiments"`.
  `verify eval 'window.__sameDocument'` still prints `"yes"`, so the document was not reloaded.
  Run `verify snapshot -i --out experiments/page-sidebar.aria` and `verify shot experiments/page-sidebar`.
  The snapshot shows the breadcrumb `Experiment Map` and `tab "Timeline" [selected]`.
- **Direct load (`page-direct`).** Run `verify open /experiments` and `verify wait --role heading --name "Experiment Map"`.
  The snapshot shows the breadcrumb `Experiment Map`, `tab "Timeline" [selected]`, `searchbox "Search"` and `region "Canvas"` with chips.
  Run `verify shot experiments/page-direct`.
- **Token (`page-token`).** Test the shape and never print the value.
  After the direct load, run `verify eval '/^[0-9a-f]{64}$/.test(document.querySelector("meta[name=board-token]")?.content ?? "")'`; it prints `true`.
  Run `verify open /`, `verify click --css 'a[href="/experiments"]'`, `verify wait --role heading --name "Experiment Map"` and the same `eval`; it prints `true` again.
- **Live card (`page-live`).** With the page open, write a card from the agent side.
  Run `verify board -- add-card --id verify-live --title "Verify live card" --lane lorax --question "Does the page update with no reload?"`.
  It exits 0, and `verify wait --role button --has "Verify live card" --within Canvas` passes with no `open` between them.
  `verify canvas --card verify-live` shows the persisted card.
  Run `verify shot experiments/page-live`.
- **Stream (`page-stream`).** Read the stream with `curl`, which is a reader and never writes.
  Run `curl -sN -m 20 -H 'Accept-Encoding: gzip' <url>/api/canvas/events > <evidence>/experiments/stream.txt &`, then `verify board -- add-note "Stream probe" --card verify-live`, then `wait`.
  The file starts with `event: ready` and a one-line `data:` with `conn` and `boot`, holds an `event: canvas:update` frame, and holds `: ping` after 15 seconds.
  The file holds no `board-token` text.
  Its `rev` field is a 64-character content hash of the canvas, not the token.
- **Figure (`page-figure`).** Run `curl -si <url>/figures/transfer-report/tr-fig-05.png` and read only the headers: `200`, `content-type: image/png`, `x-content-type-options: nosniff`, `cache-control: no-cache` and `content-security-policy: sandbox; default-src 'none'; style-src 'unsafe-inline'`.
  Run `curl -si --path-as-is <url>/figures/../package.json | head -1`; it prints `404`.
  In the page, open the sheet of `IEDNet, electrode-failure robustness` as in [Open an item](./experiments-open.md); the figure image loads, and `verify eval '[...document.images].filter((i) => i.src.includes("/figures/")).every((i) => i.naturalWidth > 0)'` prints `true`.
- **Guards (`page-guards`).** Run `curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Origin: http://evil.example' -H 'Content-Type: application/json' -d '{}' <url>/api/page/snapshot`; it prints `403`.
  Do not probe `POST /api/canvas/ops`: the guard table is proved by `npm test`, and a hand-made write is never proof.
- **Map and desk (`page-map-intact`).** Run `verify open /` and `verify wait --role button --name "Go to section"`; the map lists the thesis as before.
  Run one check of [Map](./map.md), such as `map-open`, so the shared sidebar and layout still work.
- **Proof.** Run `verify errors --out experiments/page-errors` and require `no console errors`.

## Gotchas

- The page is client-only, so its heading is not in the server HTML; wait for it in the browser, not with `curl`.
- The name `Experiment Map` is not unique: the sidebar link, the breadcrumb, and on the map a section called "Experiment Map" all carry it, so click the sidebar item with `--css 'a[href="/experiments"]'`.
- The first load of `/experiments` in `next dev` compiles the page and can take 20 seconds; `up` already waits for it.
- Never print the token.
  Test its shape with `eval` and a regular expression, as above.
- The token changes when the server restarts, and the page then reloads itself.
  `verify.mjs` has no restart command, so report that case as not reached; never stop Next.js by hand.
- A stream test with `curl` needs `-N`, or `curl` buffers the frames.
- Use only `curl` GET reads and the one negative `Origin` probe above.
  Never `POST /api/canvas/ops` or `/api/canvas/page` by hand.
