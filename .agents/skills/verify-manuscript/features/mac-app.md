# Mac app

Manuscript ships as a native macOS app (`Manuscript.app`) built by `npm run mac` and installed in `~/Applications`.
It wraps a single `WKWebView` around a local production Next.js server started by `manuscript/mac/serve.ts`, rebuilds automatically when app inputs change, matches the page's Light/Dark theme, keeps the server alive when the window closes and stops the server on Quit.

## Sub-features

- `mac-tests` passes the Swift tests (`make test-mac`) for `ManuscriptCore` (server state reducer, navigation route table, config parser, event decoder, page theme), `ManuscriptLauncher` (`LauncherProcess`) and `Manuscript` (`AppLog` file modes on a scratch folder), plus the Node tests in `manuscript/mac/*.test.ts`.
- `mac-build` builds and ad-hoc signs `Manuscript.app` into a scratch `--dest` folder on a port in `3500–3599`, writes `ManuscriptConfig` into `Info.plist`, and refuses to overwrite a symlink or a foreign app bundle.
- `mac-launcher-ready` starts `manuscript/mac/serve.ts` on a scratch clone, emits `{"type":"ready","url":"http://127.0.0.1:<port>"}` on file descriptor 3 and serves `/`, `/experiments` and `GET /api/canvas` with HTTP 200.
- `mac-launcher-freshness` writes `.next/manuscript-app-build.json`, skips `next build` on a second launch when inputs are unchanged, and emits `{"type":"building","reason":"inputs-changed"}` when a file under `manuscript/src/` changes.
- `mac-launcher-port-in-use` refuses immediately with `{"type":"failed","failure":"port-in-use",...}` when the port is already held on `127.0.0.1` or `::1`, without rebuilding.
- `mac-launcher-lifetime` stops the launcher and its whole process group cleanly when standard input closes (EOF).
- `mac-shell` (author-only manual check) opens the native AppKit window from an isolated scratch bundle with its own bundle identifier, applies the saved Light/Dark theme through `ThemeBridge`, keeps the server running when the window closes (`Cmd+W`) and stops the server group on Quit (`Cmd+Q`).

To prove the shared Next.js production web pages in headless Chrome, use `verify up --prod` as described in [SKILL.md](../SKILL.md).

## How to get to it (user POV)

- Run `npm run mac` in `manuscript/` to build and install `Manuscript.app` in `~/Applications`.
- Open `Manuscript` from `~/Applications` or Spotlight.
- Use `View` (`Reload`, `Actual Size`, `Zoom In`, `Zoom Out`, `Enter Full Screen`), `History` (`Back`, `Forward`), `Window` (`Close`) and `Manuscript` (`Quit Manuscript`) in the menu bar.

## Driving it with verify.mjs

Preconditions:

- Xcode Command Line Tools (`swift`, `codesign`, `plutil`, `iconutil`, `qlmanage`) and Node 22 or newer are installed on macOS.
- Never touch `org.manuscript.app` itself, never install into `~/Applications` and never bind port 3000.
- Use a scratch clone separate from any `verify up` clone and pick a free port `P` in `3500–3599` (so it never clashes with `verify up` on `3100–3199`).
- Ensure no `serve.ts` launcher is serving `"$CLONE/manuscript"` when running the `mac-build` refusal checks, otherwise `npm run mac` refuses because a launcher is running from that folder rather than exercising the target guards.

- **Swift and Node unit tests (`mac-tests`).** Run `make test-mac` from the repo root and `npm --prefix manuscript test -- mac/` alone on an idle machine.
  Both commands exit 0.
- **Create the scratch clone and save its environment.** Make a separate throwaway clone (about 50 seconds) and write its variables to `"$S/env.sh"` so later shell calls can source them:

  ```sh
  P=$(node -e 'const n=require("node:net");const free=(h,p)=>new Promise(r=>{const s=n.createServer();s.once("error",()=>r(false));s.listen(p,h,()=>s.close(()=>r(true)));});(async()=>{for(let p=3500;p<=3599;p++){if(await free("127.0.0.1",p)&&await free("::1",p)){console.log(p);return;}}process.exit(1);})()')
  [ -n "$P" ] || { echo "no free port in 3500-3599" >&2; exit 1; }
  S=$(mktemp -d /tmp/verify-mac-app-XXXXXX)
  CLONE="$S/repo"
  D="$S/apps"
  D2="$S/apps-refuse"
  ID="org.manuscript.app.verify-$(basename "$S")"
  printf 'S=%q\nCLONE=%q\nD=%q\nD2=%q\nP=%q\nID=%q\n' "$S" "$CLONE" "$D" "$D2" "$P" "$ID" > "$S/env.sh"
  printf '%s\n' "$ID" > "$S/id"
  git clone --no-hardlinks . "$CLONE"
  git -C "$CLONE" checkout "$(git rev-parse HEAD)"
  cp -cR manuscript/node_modules "$CLONE/manuscript/node_modules"
  echo "env saved to $S/env.sh"
  ```

  Start every later shell call with `. "$S/env.sh"` (using the printed `$S` path); if `mac-launcher.mjs` hits `port-in-use` on launch 1 because another session took `"$P"`, pick another free port in `3500–3599` and update `"$S/env.sh"`.
- **Scratch bundle build and install guards (`mac-build`).** Source `"$S/env.sh"` and run `npm --prefix "$CLONE/manuscript" run mac -- --port "$P" --dest "$D"` (run in the background or with a generous timeout, as the first build compiles both Next.js and the Swift release binary):
  - It exits 0 and prints `Installed $D/Manuscript.app. It serves http://127.0.0.1:$P.`.
  - Run `codesign --verify --strict "$D/Manuscript.app"` and `plutil -extract ManuscriptConfig.port raw -o - "$D/Manuscript.app/Contents/Info.plist"`.
    `codesign` exits 0 and `plutil` prints `"$P"`.
  - Symlink refusal (pointing at a folder inside `"$S"`, never shared `/tmp`):

    ```sh
    . "$S/env.sh"
    mkdir -p "$S/dummy-target" "$D2"
    ln -s "$S/dummy-target" "$D2/Manuscript.app"
    npm --prefix "$CLONE/manuscript" run mac -- --port "$P" --dest "$D2"
    ```

    It exits 1 and prints `is a symbolic link, so npm run mac leaves it alone`.
  - Foreign bundle refusal:

    ```sh
    . "$S/env.sh"
    rm "$D2/Manuscript.app"
    mkdir -p "$D2/Manuscript.app/Contents"
    plutil -create xml1 "$D2/Manuscript.app/Contents/Info.plist"
    plutil -insert CFBundleIdentifier -string com.example.other "$D2/Manuscript.app/Contents/Info.plist"
    npm --prefix "$CLONE/manuscript" run mac -- --port "$P" --dest "$D2"
    ```

    It exits 1 and prints `is another app (com.example.other), so npm run mac leaves it alone`.
- **Launcher checks (`mac-launcher-ready`, `mac-launcher-port-in-use`, `mac-launcher-lifetime`, `mac-launcher-freshness`).** Source `"$S/env.sh"` and run the checked-in driver (allow a generous timeout or run in the background):

  ```sh
  . "$S/env.sh"
  node .agents/skills/verify-manuscript/scripts/mac-launcher.mjs "$CLONE" "$P"
  ```

  The driver prints each launcher PID and every fd-3 event, cleans up all process groups and restores `layout.tsx` even on `SIGINT`/`SIGTERM`/`SIGHUP`, and runs six checks:
  - Starts the first launcher and asserts `ready` on `http://127.0.0.1:$P` plus HTTP 200 on `/`, `/experiments` and `/api/canvas`.
  - Starts a second launcher on `"$P"` while the first holds `127.0.0.1` and asserts `port-in-use` with no `building` event.
  - Closes the first launcher's stdin and asserts its process group exits cleanly.
  - Holds `::1` on `"$P"`, starts a launcher and asserts `port-in-use` with no `building` event.
  - Starts a launcher with unchanged inputs, asserts `ready` with no `building` event, then closes its stdin and waits for its group to exit.
  - Appends a comment to `"$CLONE/manuscript/src/app/layout.tsx"`, asserts `{"type":"building","reason":"inputs-changed"}` followed by `ready`, closes its stdin and restores `layout.tsx`.
- **Native AppKit shell (`mac-shell`).** Agents must never run `mac-shell`; the author runs it by hand, and agents report it as not driven.
  `AppLog.swift` derives its log folder from the bundle identifier (`~/Library/Logs/Manuscript` for the main bundle and `~/Library/Logs/<bundle-id>` for alternate builds).
  When the author runs `mac-shell` by hand:
  - Refuse if the real app is running (`! pgrep -f '/Manuscript\.app/Contents/MacOS/Manuscript'`).
  - Back up `~/Library/Logs/Manuscript` into `LOG_BAK=$(mktemp -d /tmp/verify-mac-logs-XXXXXX)` and restore it in a `trap` (keeping `"$LOG_BAK"` if restore fails).
  - Source `"$S/env.sh"`, re-identify `"$D/Manuscript.app"` with `"${ID:?}"`, re-sign and verify:

    ```sh
    . "$S/env.sh"
    plutil -replace CFBundleIdentifier -string "${ID:?}" "$D/Manuscript.app/Contents/Info.plist"
    codesign --force --sign - "$D/Manuscript.app"
    codesign --verify --strict "$D/Manuscript.app"
    ```

  - Start the binary by path (`"$D/Manuscript.app/Contents/MacOS/Manuscript" & SHELL_PID=$!`), confirm the window loads the map and follows the Light/Dark toggle, press `Cmd+W` and confirm `curl -sf "http://127.0.0.1:$P/"` still answers, reopen from the Dock, then quit cleanly via `osascript -e 'tell application id "'"${ID:?}"'" to quit'` (falling back to `kill "$SHELL_PID"` only if it does not exit) and confirm port `"$P"` closes.
- **Clean up.** Run the block below in a single `bash -c` call (never paste a bare `exit 1` into an interactive shell), setting `S` to the printed scratch path; it validates `S` strictly against `^/tmp/verify-mac-app-[A-Za-z0-9]+$`, requires exact equality of `ID` against `org.manuscript.app.verify-$(basename "$S")`, unregisters the bundle first, deletes only that verify identifier's files, and removes `"$S"` last:

  ```sh
  S=<the printed path>
  [[ "${S:?}" =~ ^/tmp/verify-mac-app-[A-Za-z0-9]+$ ]] || { echo "refusing unexpected S: $S" >&2; exit 1; }
  . "${S:?}/env.sh"
  [[ "${S:?}" =~ ^/tmp/verify-mac-app-[A-Za-z0-9]+$ ]] || { echo "refusing unexpected S after env.sh: $S" >&2; exit 1; }
  [ -f "${S:?}/id" ] || { echo "missing ${S:?}/id" >&2; exit 1; }
  ID=$(cat "${S:?}/id")
  [ "${ID:?}" = "org.manuscript.app.verify-$(basename "$S")" ] || { echo "refusing unexpected ID: $ID" >&2; exit 1; }
  /System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -u "$D/Manuscript.app" 2>/dev/null || true
  defaults delete "${ID:?}" 2>/dev/null || true
  rm -rf "$HOME/Library/Preferences/${ID:?}.plist" "$HOME/Library/WebKit/${ID:?}" "$HOME/Library/Caches/${ID:?}"
  rm -rf "${S:?}"
  ```

## Gotchas

- Agents must never run `mac-shell`; the author runs it by hand, and agents report it as not driven (`make test-mac` covers only `ManuscriptCore`, `LauncherProcess` and the `AppLog` file modes).
- Run `mac-tests` alone on an idle machine: under heavy CPU load (`loadavg` 40+), `manuscript/mac/serve.test.ts` can hit 5-second timeouts.
- Never run `npm run mac` in the real repo without `--dest` and `--port`, because the default target is `~/Applications/Manuscript.app` on port 3000.
- `manuscript/mac/serve.ts` writes JSON events to file descriptor 3 and immediately ends its process group if fd 3 is closed or stdin reaches EOF; always drive it through `scripts/mac-launcher.mjs`.
- `npm run mac` refuses to build while any `serve.ts` launcher is serving the same `appDir` (matched by device and inode), so stop the scratch launcher before re-running `npm run mac` in `"$CLONE"`.
