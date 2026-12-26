#!/usr/bin/env node
// Starts and drives a throwaway Manuscript instance: a scratch clone of the repo, its own port and its own headless Chrome.
// No npm packages: it speaks the Chrome DevTools Protocol over Node's built-in WebSocket.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { stopResearchBrowser, stopResearchBrowserAfterFailure } from "./research-browser.mjs";

const newRunId = () => `${new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15)}-${crypto.randomBytes(2).toString("hex")}`;

const SKILL_DIR = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const REPO = path.resolve(SKILL_DIR, "../../..");
const APP_SUBDIR = fs.existsSync(path.join(REPO, "manuscript/package.json")) ? "manuscript" : "";
const appPath = (root, ...parts) => (APP_SUBDIR ? path.join(root, APP_SUBDIR, ...parts) : path.join(root, ...parts));
const workspacePath = (clone) => (fs.existsSync(path.join(clone, "thesis/main.tex")) ? clone : path.join(clone, "examples/minimal-thesis"));
const SCRATCH_ROOT = process.env.VERIFY_SCRATCH ?? "/tmp/verify-manuscript";
const EVIDENCE_ROOT = process.env.VERIFY_EVIDENCE ?? path.join(REPO, ".cache", "verify-manuscript");
const APP_COPY_SKIP = /(^|\/)(node_modules|\.next)(\/|$)|(^|\/)next-env\.d\.ts$/;
const AUTHOR_PORT = 3000;

export function buildTimeoutSeconds(raw = process.env.VERIFY_BUILD_TIMEOUT) {
  if (raw === undefined || raw === "") return 300;
  const n = Number(raw);
  if (!(n > 0)) {
    console.error(`warn: VERIFY_BUILD_TIMEOUT=${raw} is not a positive number; using 300 s`);
    return 300;
  }
  if (n > 86400) {
    console.error(`warn: VERIFY_BUILD_TIMEOUT=${raw} is above 86400 s; using 86400 s`);
    return 86400;
  }
  return n;
}

const USAGE = `verify.mjs <command> [options]

Instance
  up [--prod] [--port N] [--width 1440] [--height 900]   start a scratch instance and its browser (--prod: next build, then next start)
  doctor                     read-only health check of the instance
  sync                       copy the current app code from the repo into the instance (--prod instance: rebuild and restart)
  logs [--lines 40]          the end of the Next.js server log
  ls                         list instances under ${SCRATCH_ROOT}
  down                       stop the instance, keep the evidence, delete the scratch

Experiment Map (the instance's own canvas and server)
  board [--run ID] [--] <board.ts args>   run board.ts with this instance's BOARD_URL and MANUSCRIPT_ROOT
  canvas [--card ID | --board]            print or list the clone's exported canvas documents

Browser (the instance's own headless Chrome)
  open <path>                load a page and wait for React to hydrate
  snapshot [-i] [--out F]    accessibility tree as text (-i: controls and headings only)
  click  <target> [--double] real mouse click (or double-click) at the centre of the element
  focus  <target>
  fill   <target> --value V  replace the text of a textbox the way typing does
  type   <text>              type into the focused element
  press  <Key> [--meta|--ctrl|--shift|--alt]   Enter, Escape, Backspace, Delete, Tab, arrows, Home, End, PageUp, PageDown, a letter
  wait   <target>|--text T [--gone] [--timeout 30]
  text   [<target>]          visible text of the page or of one element
  attr   <target> --attr A   one attribute of an element
  shot   <name> [--full]     PNG into the evidence folder
  eval   <expression>        read a value from the page (evidence only, never to act)
  drag   <target> --by DX,DY press on the element, move and release
  drag   <target> --to-role R --to-name N   HTML5 drag and drop onto a second target (--to-has, --to-css, --to-nth)
  upload <target> --file F   choose a local file in a file input, as the file picker does
  errors [--out F]           console errors and exceptions the page has logged, "no console errors" when none
  viewport <width> <height>

<target> is --role R --name N (exact accessible name), --role R --has S (name contains S) or --css SELECTOR; add --nth K to pick the K-th match (from 1).
With --role, --within W keeps the elements that have an ancestor named W, and --up R2 moves each match to its nearest ancestor with role R2.
Every command takes --run ID (or VERIFY_RUN=ID). Without it the only live instance started from this checkout is used, or its only instance when none is live.`;

const FLAGS = new Set(["gone", "full", "meta", "ctrl", "shift", "alt", "i", "double", "board", "prod"]);
const NUMBERS = new Set(["width", "height", "timeout", "nth", "lines"]);
const VALUES = new Set(["port", "width", "height", "run", "role", "name", "has", "css", "nth", "within", "up", "value", "text", "timeout", "out", "attr", "file", "by", "to-role", "to-name", "to-has", "to-css", "to-nth", "card", "lines"]);

// A mistyped option would otherwise change nothing, as `--prd` starting a dev server.
function parseArgs(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "-i") out.i = true;
    else if (a.startsWith("--")) {
      const key = a.slice(2);
      if (FLAGS.has(key)) out[key] = true;
      else if (!VALUES.has(key)) fail(`unknown option ${a}; run verify.mjs with no command for the usage`);
      else if (i + 1 >= argv.length) fail(`${a} needs a value`);
      else if (key === "port" && (!/^[1-9]\d*$/.test(argv[i + 1]) || Number(argv[i + 1]) > 65535)) fail(`--port needs an integer 1-65535, not ${argv[i + 1]}`);
      else if (NUMBERS.has(key) && !(Number(argv[i + 1]) >= 0)) fail(`${a} needs a number, not ${argv[i + 1]}`);
      else out[key] = argv[++i];
    } else out._.push(a);
  }
  return out;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const real = (p) => fs.realpathSync(p);
const inClone = (run, file) => !!file && [run.clone, real(run.clone)].some((root) => file.startsWith(root + "/"));

function fail(message) {
  throw new Error(message);
}

function alive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function git(args, cwd = REPO) {
  return execFileSync("git", args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function statePath(id) {
  return path.join(SCRATCH_ROOT, id, "state.json");
}

function listRuns() {
  if (!fs.existsSync(SCRATCH_ROOT)) return [];
  return fs
    .readdirSync(SCRATCH_ROOT)
    .filter((id) => fs.existsSync(statePath(id)))
    .flatMap((id) => {
      try {
        return [JSON.parse(fs.readFileSync(statePath(id), "utf8"))];
      } catch {
        return [];
      }
    });
}

export function oldFormatMessage(run) {
  const intPid = (p) => (Number.isSafeInteger(p) && p > 1 ? p : null);
  const entries = [
    ["nextPid", intPid(run.nextPid)],
    ["chromePid", intPid(run.chromePid)],
  ].filter(([, p]) => p !== null);
  const detail = entries.length ? ` (saved ${entries.map(([k, p]) => `${k} ${p}`).join(", ")})` : "";
  const lines = [`instance ${run.id} was started by an older verify.mjs that kept no process start times${detail}.`];
  if (entries.length) {
    lines.push("Check each saved pid first and kill only a Next.js or Chrome process of this instance:");
    for (const [, p] of entries) {
      lines.push(`  ps -o pid,lstart,command -p ${p}`);
      lines.push(`  kill -- -${p}`);
    }
  }
  if (typeof run.scratch === "string" && run.scratch) {
    if (/[\p{C}\p{Zl}\p{Zp}]/u.test(run.scratch)) {
      lines.push("Scratch path contains control, format or line-separator characters and is not printed; remove it by hand.");
    } else {
      const quoted = `'${run.scratch.replace(/'/g, "'\\''")}'`;
      lines.push("Then remove its scratch folder:");
      lines.push(`  rm -rf ${quoted}`);
    }
  }
  return lines.join("\n");
}

// "drive" needs a finished `up`; "inspect" reads any instance that is not being removed; "any" is for `down` and `logs`.
function loadRun(args, use = "drive") {
  const run = findRun(args);
  if (!run.procs) fail(oldFormatMessage(run));
  if (use === "any") return run;
  if (fs.existsSync(removingMark(run))) fail(`instance ${run.id} is being removed, or its \`down\` was interrupted; run \`verify.mjs down --run ${run.id}\` again`);
  if (use === "drive" && !run.ready) fail(notReady(run));
  return run;
}

function notReady(run) {
  const holder = lockHolder(run);
  if (running(holder)) return `instance ${run.id} is still starting (\`${holder.command}\`, pid ${holder.pid}); wait for it`;
  return `instance ${run.id} never finished its \`up\`; remove it with \`verify.mjs down --run ${run.id}\``;
}

function findRun(args) {
  const id = args.run ?? process.env.VERIFY_RUN;
  if (id) {
    if (!fs.existsSync(statePath(id))) fail(`no instance ${id} under ${SCRATCH_ROOT}`);
    return JSON.parse(fs.readFileSync(statePath(id), "utf8"));
  }
  // Other checkouts on this machine start instances too; never drive one of theirs by default.
  const mine = listRuns().filter((r) => r.source === REPO);
  const live = mine.filter((r) => running(r.procs?.next));
  const pick = live.length ? live : mine;
  if (pick.length === 1) return pick[0];
  if (!pick.length) fail(`no instance started from ${REPO}; run \`verify.mjs up\` first or pass --run ID`);
  fail(`${pick.length} ${live.length ? "live " : ""}instances from this checkout (${pick.map((r) => r.id).join(", ")}); pass --run ID`);
}

// `down` marks the scratch before it stops anything, so a command that races it stops and says why.
const removingMark = (run) => path.join(path.dirname(statePath(run.id)), "removing");

// Other sessions read this file while it changes, so it is replaced whole, never rewritten in place.
function saveRun(run) {
  if (!fs.existsSync(path.dirname(statePath(run.id)))) return;
  const tmp = `${statePath(run.id)}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(run, null, 2) + "\n");
  fs.renameSync(tmp, statePath(run.id));
}

// A server on the wildcard address does not stop a bind to 127.0.0.1 on macOS, so lsof has the last word.
function freePort(port) {
  return new Promise((resolve) => {
    const server = net.createServer();
    server.once("error", () => resolve(false));
    server.listen(port, "127.0.0.1", () => server.close(() => resolve(listeners(port).size === 0)));
  });
}

function refuseAuthorPort(port) {
  if (Number(port) === AUTHOR_PORT) fail(`port ${AUTHOR_PORT} is the author's own Manuscript server; never start or drive an instance there`);
}

// Prefers the instance's last port, then 3100 to 3199, skipping ports that other instances' state claims.
async function pickPort(run, wanted, tried) {
  if (wanted) {
    refuseAuthorPort(wanted);
    if (!(await freePort(Number(wanted)))) fail(`port ${wanted} is in use`);
    return Number(wanted);
  }
  const claimed = new Set(listRuns().filter((r) => r.id !== run.id && r.port).map((r) => r.port));
  const order = [run.port, ...Array.from({ length: 100 }, (_, i) => 3100 + i)].filter(Boolean);
  for (const port of order) if (!tried.has(port) && !claimed.has(port) && (await freePort(port))) return port;
  fail("no free port between 3100 and 3199");
}

function findChrome() {
  const candidates = [];
  if (process.env.VERIFY_CHROME) candidates.push(process.env.VERIFY_CHROME);
  const shellRoot = path.join(process.env.HOME ?? "", ".t3/tools/chrome-headless-shell");
  if (fs.existsSync(shellRoot)) {
    for (const platform of fs.readdirSync(shellRoot)) {
      const versions = fs.readdirSync(path.join(shellRoot, platform)).sort().reverse();
      for (const v of versions) candidates.push(path.join(shellRoot, platform, v, "chrome-headless-shell"));
    }
  }
  candidates.push(
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
    "/usr/bin/google-chrome",
    "/usr/bin/chromium",
  );
  const found = candidates.find((c) => fs.existsSync(c));
  if (!found) fail("no Chrome found; set VERIFY_CHROME to a Chrome or chrome-headless-shell binary");
  return found;
}

async function cloneTree(run, src, dst) {
  const what = `copy ${path.relative(REPO, src)}`;
  try {
    await step(run, what, "cp", process.platform === "darwin" ? ["-cR", src, dst] : ["--reflink=auto", "-R", src, dst]);
  } catch (e) {
    if (interruption || gone(run)) throw e;
    fs.rmSync(dst, { recursive: true, force: true });
    await step(run, `${what} without cloning`, "cp", ["-R", src, dst]);
  }
}

function appFiles(root) {
  const prefix = APP_SUBDIR ? `${APP_SUBDIR}/` : "";
  const lsArgs = APP_SUBDIR
    ? ["ls-files", "-z", "-c", "-o", "--exclude-standard", "--", APP_SUBDIR]
    : ["ls-files", "-z", "-c", "-o", "--exclude-standard"];
  return new Set(
    git(lsArgs, root)
      .split("\0")
      .filter((f) => f && !APP_COPY_SKIP.test(prefix ? f.slice(prefix.length) : f)),
  );
}

// Mirrors the app files Git sees in the repo (tracked or untracked, never ignored), so a local .env never reaches the scratch.
function copyApp(clone, { keepCanvas = false } = {}) {
  const canvasPrefix = APP_SUBDIR ? `${APP_SUBDIR}/canvas/` : "canvas/";
  const want = appFiles(REPO);
  let changed = 0;
  for (const rel of want) {
    if (keepCanvas && rel.startsWith(canvasPrefix)) continue;
    const from = path.join(REPO, rel);
    const to = path.join(clone, rel);
    if (!fs.existsSync(from)) continue;
    if (fs.existsSync(to) && fs.readFileSync(from).equals(fs.readFileSync(to))) continue;
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
    changed++;
  }
  for (const rel of appFiles(clone)) {
    if (rel.startsWith(canvasPrefix)) continue;
    if (!want.has(rel) || !fs.existsSync(path.join(REPO, rel))) {
      fs.rmSync(path.join(clone, rel), { force: true });
      changed++;
    }
  }
  return changed;
}

function appFingerprint() {
  const head = git(["rev-parse", "HEAD"]);
  const diff = git(APP_SUBDIR ? ["diff", "HEAD", "--", APP_SUBDIR] : ["diff", "HEAD"]);
  const untracked = git(APP_SUBDIR ? ["ls-files", "-o", "--exclude-standard", "--", APP_SUBDIR] : ["ls-files", "-o", "--exclude-standard"]);
  return { head, app: crypto.createHash("sha256").update(diff).update(untracked).digest("hex").slice(0, 12) };
}

// A process this tool started is its pid and its start time, so a pid the system has given to another process is never taken for ours.
// A zombie has exited and only waits for its parent to reap it, so it counts as gone.
function procStart(pid) {
  const r = spawnSync("ps", ["-o", "stat=,lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  const [stat, ...started] = r.status === 0 ? r.stdout.trim().split(/\s+/) : [];
  return stat && !stat.startsWith("Z") ? started.join(" ") : null;
}

function groupAlive(pgid) {
  const r = spawnSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  return r.stdout.split("\n").some((line) => {
    const [group, stat] = line.trim().split(/\s+/);
    return Number(group) === pgid && !!stat && !stat.startsWith("Z");
  });
}

function running(proc) {
  if (!proc?.pid || !alive(proc.pid)) return false;
  const now = procStart(proc.pid);
  if (!now) return false;
  if (proc.started) return now === proc.started;
  return !!proc.spawnedAt && Math.abs(Date.parse(now + " UTC") - proc.spawnedAt) <= 3000;
}

// The leader may exit before the workers it spawned; a group id cannot be reused while any member is left.
function groupOurs(proc) {
  if (!proc?.pid) return false;
  return alive(proc.pid) && procStart(proc.pid) ? running(proc) : groupAlive(proc.pid);
}

function signalGroup(proc, sig) {
  try {
    process.kill(-proc.pid, sig);
  } catch {}
}

async function stopGroup(proc) {
  if (!groupOurs(proc)) return;
  signalGroup(proc, "SIGTERM");
  const termDeadline = Date.now() + 10_000;
  while (Date.now() < termDeadline && groupOurs(proc)) await sleep(250);
  if (groupOurs(proc)) signalGroup(proc, "SIGKILL");
  const killDeadline = Date.now() + 5_000;
  while (Date.now() < killDeadline && groupOurs(proc)) await sleep(250);
}

// What this command started and must stop if it is interrupted; a successful `up` or `sync` hands them over to the instance.
const owned = new Set();
let current = null;
let command = null;
let heldLock = null;
// The main flow sees its children die too and would exit first with their error, so it waits for this instead.
let interruption = null;

function forget(run, proc) {
  owned.delete(proc);
  for (const [key, p] of Object.entries(run?.procs ?? {})) if (p === proc) run.procs[key] = null;
}

// Every child runs in its own process group, so a Ctrl-C to the terminal reaches only this script, which stops the group itself.
// The pid is saved before its start time is read, so a SIGKILL in between still leaves a group that `down` can find.
function launch(run, key, cmd, args, { cwd, env, log, what, outlives = false } = {}) {
  const out = log ? fs.openSync(log, "a") : "ignore";
  const child = spawn(cmd, args, { cwd, env, detached: true, stdio: ["ignore", out, out] });
  if (log) fs.closeSync(out);
  const exited = new Promise((resolve) => {
    child.once("error", (error) => resolve({ error }));
    child.once("exit", (code, signal) => resolve({ code, signal }));
  });
  if (!child.pid) return { proc: null, exited };
  if (outlives) child.unref();
  const stuck = run.procs[key];
  if (groupOurs(stuck)) {
    signalGroup({ pid: child.pid }, "SIGKILL");
    fail(`process group ${stuck.pid} from an earlier ${key} would not stop; run \`verify.mjs down --run ${run.id}\``);
  }
  const proc = { pid: child.pid, spawnedAt: Date.now(), ...(what ? { what } : {}) };
  run.procs[key] = proc;
  owned.add(proc);
  saveRun(run);
  proc.started = procStart(child.pid);
  saveRun(run);
  if (interruption) fail("interrupted");
  if (fs.existsSync(removingMark(run))) fail(nextSteps(run));
  return { proc, exited };
}

// A group that would not stop stays in the state, so `down` can still find it.
async function drop(run, key) {
  const proc = run.procs[key];
  await stopGroup(proc);
  if (groupOurs(proc)) owned.delete(proc);
  else forget(run, proc);
  saveRun(run);
}

async function step(run, what, cmd, args, opts = {}) {
  const { exited } = launch(run, "step", cmd, args, { log: run.stepLog, ...opts, what });
  const result = await exited;
  await drop(run, "step");
  if (result.error || result.code !== 0) fail(`${what} failed (${result.error?.message ?? `exit ${result.code ?? result.signal}`}); see ${run.stepLog}`);
}

// `up` and `sync` hold this lock while they change the instance's processes; `down` stops the holder before it removes anything.
const lockPath = (run) => path.join(path.dirname(statePath(run.id)), "busy.lock");

function readHolder(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return e.code === "ENOENT" ? undefined : null;
  }
}

const lockHolder = (run) => readHolder(lockPath(run)) ?? null;
const busy = (run, holder) => `another \`${holder.command ?? "command"}\` (pid ${holder.pid}) is working on instance ${run.id}; wait for it to finish`;

function rawLock(file) {
  try {
    return fs.readFileSync(file, "utf8");
  } catch {
    return null;
  }
}

function ageMs(file) {
  try {
    return Date.now() - fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function takeLock(run) {
  const file = lockPath(run);
  const me = JSON.stringify({ pid: process.pid, started: procStart(process.pid), command });
  const tmp = `${file}.${process.pid}.tmp`;
  const cleanDir = `${file}.clean`;
  for (let attempt = 0; attempt < 5; attempt++) {
    // linkSync publishes the finished file atomically so another process never reads an empty lock.
    fs.writeFileSync(tmp, me);
    try {
      fs.linkSync(tmp, file);
      fs.rmSync(tmp, { force: true });
      heldLock = { file, me };
      return;
    } catch (e) {
      fs.rmSync(tmp, { force: true });
      if (e.code !== "EEXIST") throw e;
    }
    const judged = rawLock(file);
    const holder = readHolder(file);
    if (holder === undefined) continue;
    if (holder && (running(holder) || (!holder.started && alive(holder.pid)))) fail(busy(run, holder));
    if (holder === null && ageMs(file) < 5000) fail(`another command is taking the lock of instance ${run.id}; try again`);
    if (rawLock(file) !== judged) continue;
    // Serialise stale-lock removal with an atomic directory so a live lock is never unlinked.
    let cleaning = false;
    try {
      fs.mkdirSync(cleanDir);
      cleaning = true;
    } catch (e) {
      if (e.code !== "EEXIST") throw e;
      if (ageMs(cleanDir) >= 5000) {
        try {
          fs.rmdirSync(cleanDir);
        } catch {}
        continue;
      }
      fail(`another command is taking the lock of instance ${run.id}; try again`);
    }
    try {
      if (rawLock(file) === judged) fs.rmSync(file, { force: true });
    } finally {
      if (cleaning) {
        try {
          fs.rmdirSync(cleanDir);
        } catch {}
      }
    }
  }
  fail(`cannot take the lock ${file}`);
}

function releaseLock() {
  try {
    if (heldLock && fs.readFileSync(heldLock.file, "utf8") === heldLock.me) fs.rmSync(heldLock.file, { force: true });
  } catch {}
  heldLock = null;
}

const gone = (run) => !fs.existsSync(statePath(run.id)) || fs.existsSync(removingMark(run));

function nextSteps(run, cause) {
  if (command === "down") return `\`down\` was interrupted; run \`verify.mjs down --run ${run.id}\` again`;
  if (gone(run)) return "the instance was removed by `down` while this command ran";
  if (command === "up") return `the instance never came up; remove it with \`verify.mjs down --run ${run.id}\``;
  const fix = cause === "failed" ? "fix the cause shown above and run" : "run";
  return `the instance is down: ${fix} \`verify.mjs sync --run ${run.id}\` again, or run \`verify.mjs down --run ${run.id}\``;
}

async function interrupt(reason, code, error) {
  let stopped = 0;
  const left = [];
  try {
    await cleanUp();
  } catch (e) {
    console.error(`cleaning up after ${reason} failed: ${e.message}`);
  }
  const parts = [`stopped by ${reason}${error ? ` (${String(error.stack ?? error).split("\n").slice(0, 2).join(" ")})` : ""}`];
  if (stopped) parts.push(`stopped the ${stopped} process group(s) this command started`);
  if (left.length) parts.push(`process group(s) ${left.join(", ")} did not stop`);
  try {
    if (current && (command === "down" || left.length || !running(current.procs.next))) parts.push(nextSteps(current, "interrupted"));
  } catch {}
  console.error(parts.join("; "));
  process.exit(code);

  async function cleanUp() {
  while (owned.size) {
    for (const proc of [...owned]) {
      owned.delete(proc);
      await stopGroup(proc);
      if (groupOurs(proc)) left.push(proc.pid);
      else {
        forget(current, proc);
        stopped++;
      }
    }
  }
  releaseLock();
  if (current) saveRun(current);
  }
}

const IS_MAIN = !!process.argv[1] && real(process.argv[1]) === real(fileURLToPath(import.meta.url));
if (IS_MAIN) {
  for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(sig, () => (interruption ??= interrupt(sig, 128 + os.constants.signals[sig])));
  for (const event of ["uncaughtException", "unhandledRejection"]) process.on(event, (e) => (interruption ??= interrupt("an unexpected error", 1, e)));
  // A reader that closes the pipe early, such as `| head`, must not crash a command halfway.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {});
}

const runAppDir = (run) =>
  fs.existsSync(path.join(run.clone, "manuscript/scripts/board.ts")) || fs.existsSync(path.join(run.clone, "manuscript/package.json"))
    ? path.join(run.clone, "manuscript")
    : run.clone;

export function nextEnv(run) {
  const env = { ...process.env, MANUSCRIPT_ROOT: workspacePath(run.clone), NEXT_TELEMETRY_DISABLED: "1",
    MANUSCRIPT_RESEARCH_PROFILE: run.researchProfile, MANUSCRIPT_RESEARCH_HEADLESS: "1" };
  delete env.CANVAS_DIR;
  delete env.MANUSCRIPT_DATA_DIR;
  delete env.MANUSCRIPT_CACHE_DIR;
  return env;
}

const nextBin = (run) => path.join(runAppDir(run), "node_modules/.bin/next");

async function build(run) {
  if (groupOurs(run.procs.build)) {
    console.log(`stopping next build ${run.procs.build.pid}, which an earlier command left running`);
    owned.add(run.procs.build);
  }
  await drop(run, "build");
  const cwd = runAppDir(run);
  const started = Date.now();
  const { exited } = launch(run, "build", nextBin(run), ["build"], { cwd, env: nextEnv(run), log: run.nextLog });
  const timeoutS = buildTimeoutSeconds();
  let timer;
  const timedOut = new Promise((resolve) => (timer = setTimeout(() => resolve({ timeout: true }), timeoutS * 1000)));
  const result = await Promise.race([exited, timedOut]);
  clearTimeout(timer);
  await drop(run, "build");
  if (result.timeout) fail(`next build did not finish in ${timeoutS} s (VERIFY_BUILD_TIMEOUT); see ${run.nextLog}`);
  if (result.error) fail(`next build could not start (${result.error.message})`);
  if (result.code !== 0) fail(`next build failed (exit ${result.code ?? result.signal}); see ${run.nextLog}`);
  run.buildId = fs.readFileSync(path.join(cwd, ".next/BUILD_ID"), "utf8").trim();
  saveRun(run);
  console.log(`next build ${run.buildId} passed in ${((Date.now() - started) / 1000).toFixed(1)} s`);
}

// The process groups that listen on the port, on any address.
function listeners(port) {
  const groups = new Set();
  if (!port) return groups;
  const quiet = { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] };
  let pids = [];
  try {
    pids = execFileSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], quiet).split("\n").filter(Boolean);
  } catch {}
  for (const pid of pids) {
    try {
      groups.add(Number(execFileSync("ps", ["-o", "pgid=", "-p", pid], quiet).trim()));
    } catch {}
  }
  return groups;
}

// Ready to trust only once this instance's own group listens: until then the port may answer for another session's server.
async function waitListening(run, logFrom) {
  const deadline = Date.now() + 120000;
  while (Date.now() < deadline) {
    if (listeners(run.port).has(run.procs.next.pid)) return true;
    if (!running(run.procs.next)) {
      if (/EADDRINUSE/.test(fs.readFileSync(run.nextLog, "utf8").slice(logFrom))) return false;
      fail(`Next.js exited during start; see ${run.nextLog}`);
    }
    await sleep(250);
  }
  fail(`Next.js did not listen on port ${run.port} in 120 s; see ${run.nextLog}`);
}

async function serve(run, wanted) {
  const tried = new Set();
  for (;;) {
    run.port = await pickPort(run, wanted, tried);
    run.url = `http://127.0.0.1:${run.port}`;
    tried.add(run.port);
    saveRun(run);
    const logFrom = fs.existsSync(run.nextLog) ? fs.statSync(run.nextLog).size : 0;
    const args = [run.mode === "prod" ? "start" : "dev", "-H", "127.0.0.1", "-p", String(run.port)];
    const { proc, exited } = launch(run, "next", nextBin(run), args, { cwd: runAppDir(run), env: nextEnv(run), log: run.nextLog, outlives: true });
    if (!proc) fail(`Next.js could not start (${(await exited).error?.message})`);
    if (await waitListening(run, logFrom)) return;
    await drop(run, "next");
    if (wanted) fail(`port ${run.port} is in use`);
    console.log(`port ${run.port} was taken before Next.js listened on it; trying another`);
  }
}

// A server that answers on the port is trusted only when it is this instance's own.
function requireServer(run) {
  if (running(run.procs.next) && listeners(run.port).has(run.procs.next.pid)) return;
  const holder = lockHolder(run);
  if (running(holder)) fail(busy(run, holder));
  const fix = run.mode === "prod" ? `run \`verify.mjs sync --run ${run.id}\` to start it again` : `run \`verify.mjs down --run ${run.id}\`, then \`up\` again`;
  fail(`instance ${run.id} has no server of its own on port ${run.port ?? "none"}; ${fix}, or \`verify.mjs down --run ${run.id}\``);
}

async function fetchText(url, timeout = 30000) {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeout) });
    return { status: res.status, body: await res.text() };
  } catch (e) {
    throw new Error(e.name === "TimeoutError" ? `${url} did not answer in ${timeout / 1000} s` : `${url} did not answer (${e.message})`);
  }
}

async function waitServer(run, deadline) {
  let last = "no answer";
  while (Date.now() < deadline) {
    if (!running(run.procs.next)) fail(`Next.js exited during start; see ${run.nextLog}`);
    try {
      const { status, body } = await fetchText(run.url + "/");
      if (status === 200 && body.includes("<h1") && !body.includes("No thesis found")) return body;
      last = `HTTP ${status}${body.includes("No thesis found") ? " (No thesis found)" : ""}`;
    } catch (e) {
      last = String(e.message ?? e);
    }
    await sleep(1000);
  }
  fail(`the map never became usable (${last}); see ${run.nextLog}`);
}

// Tests the shape only; the token value is never printed or kept.
const BOARD_TOKEN_META = /<meta\b(?=[^>]*\bname="board-token")(?=[^>]*\bcontent="[0-9a-f]{64}")[^>]*>/;

async function boardReady(run) {
  const page = await fetchText(run.url + "/experiments", 120000);
  if (page.status !== 200) return `/experiments answered ${page.status}`;
  if (!BOARD_TOKEN_META.test(page.body)) return "/experiments has no board-token meta of 64 hex characters";
  const api = await fetchText(run.url + "/api/canvas", 30000);
  if (api.status !== 200) return `GET /api/canvas answered ${api.status}`;
  return null;
}

function runBoardCli(run, argv) {
  const result = spawnSync(process.execPath, ["scripts/board.ts", ...argv], {
    cwd: runAppDir(run),
    encoding: "utf8",
    timeout: 60000,
    env: { ...nextEnv(run), BOARD_URL: run.url },
  });
  return { code: result.status ?? 1, out: result.stdout ?? "", err: result.stderr ?? "" };
}

async function waitBoard(run, deadline) {
  let last = "no answer";
  while (Date.now() < deadline) {
    if (!running(run.procs.next)) fail(`Next.js exited during start; see ${run.nextLog}`);
    try {
      last = await boardReady(run);
      if (!last) return null;
    } catch (e) {
      last = String(e.message ?? e);
    }
    await sleep(1000);
  }
  return last;
}

async function deskRoot(run, sectionId) {
  const { status, body } = await fetchText(`${run.url}/s/${sectionId}`, 120000);
  const href = /href="vscode:\/\/file([^"]+?):\d+"/.exec(body)?.[1];
  return { status, root: href ? decodeURI(href) : null };
}

// ---------- Chrome DevTools Protocol ----------

// Every step has a deadline, so a frozen browser fails a command instead of holding it open.
async function connect(wsUrl, timeout = 60000) {
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      ws.close();
      reject(new Error(`the browser did not answer at ${wsUrl} in ${timeout / 1000} s`));
    }, timeout);
    ws.onopen = () => {
      clearTimeout(timer);
      resolve();
    };
    ws.onerror = () => {
      clearTimeout(timer);
      reject(new Error(`cannot reach the browser at ${wsUrl}`));
    };
  });
  let seq = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onclose = () => {
    for (const { reject, method } of pending.values()) reject(new Error(`the browser closed the connection during ${method}`));
    pending.clear();
  };
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject, method } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(`${method}: ${msg.error.message}`));
      else resolve(msg.result);
    } else if (msg.method) for (const fn of listeners) fn(msg);
  };
  return {
    send: (method, params = {}) =>
      new Promise((resolve, reject) => {
        const id = ++seq;
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error(`the browser did not answer ${method} in ${timeout / 1000} s`));
        }, timeout);
        pending.set(id, {
          resolve: (v) => (clearTimeout(timer), resolve(v)),
          reject: (e) => (clearTimeout(timer), reject(e)),
          method,
        });
        ws.send(JSON.stringify({ id, method, params }));
      }),
    on: (fn) => listeners.add(fn),
    close: () => ws.close(),
  };
}

async function pageTarget(run, timeout = 10000) {
  const signal = () => AbortSignal.timeout(timeout);
  const list = await (await fetch(`http://127.0.0.1:${run.cdpPort}/json/list`, { signal: signal() })).json();
  let page = list.find((t) => t.type === "page");
  if (!page) page = await (await fetch(`http://127.0.0.1:${run.cdpPort}/json/new?about:blank`, { method: "PUT", signal: signal() })).json();
  return page;
}

async function withPage(run, fn, { timeout = 60000 } = {}) {
  if (!running(run.procs.chrome)) fail(`the instance's Chrome (pid ${run.procs.chrome?.pid ?? "none"}) is not running`);
  const target = await pageTarget(run, Math.min(timeout, 10000));
  const page = await connect(target.webSocketDebuggerUrl, timeout);
  const errors = [];
  page.on((msg) => {
    if (msg.method === "Runtime.exceptionThrown") {
      const d = msg.params.exceptionDetails;
      errors.push(d.exception?.description?.split("\n")[0] ?? d.text);
    }
    if (msg.method === "Runtime.consoleAPICalled" && msg.params.type === "error") {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? "").join(" "));
    }
    if (msg.method === "Log.entryAdded" && msg.params.entry.level === "error") {
      errors.push(`${msg.params.entry.text} ${msg.params.entry.url ?? ""}`.trim());
    }
  });
  try {
    await page.send("Runtime.enable");
    await page.send("Log.enable");
    await page.send("DOM.enable");
    await page.send("Accessibility.enable");
    await page.send("Page.enable");
    const downloads = path.join(run.evidence, "downloads");
    fs.mkdirSync(downloads, { recursive: true });
    await page.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: downloads }).catch(() => {});
    return await fn(page, target, errors);
  } finally {
    await sleep(150);
    if (errors.length) console.log(`page errors while this ran:\n  ${errors.join("\n  ")}`);
    page.close();
  }
}

async function evaluate(page, expression) {
  const r = await page.send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

const HYDRATED = `(() => {
  if (document.readyState !== "complete") return false;
  const el = document.querySelector("header") ?? document.body?.firstElementChild;
  return !!el && Object.keys(el).some((k) => k.startsWith("__reactFiber"));
})()`;

async function waitHydrated(page, timeout = 60000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await evaluate(page, HYDRATED).catch(() => false)) return;
    await sleep(200);
  }
  throw new Error("the page did not hydrate in time");
}

async function navigate(page, url) {
  await evaluate(page, "window.__verifyOld = true").catch(() => {});
  const r = await page.send("Page.navigate", { url });
  if (r.errorText) throw new Error(`cannot open ${url}: ${r.errorText}`);
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline && (await evaluate(page, "window.__verifyOld === true").catch(() => true))) await sleep(100);
  await waitHydrated(page);
}

const SKIP_ROLES = new Set(["generic", "none", "InlineTextBox", "LineBreak", "presentation", "LabelText"]);
const CONTROL_ROLES = new Set([
  "button", "link", "textbox", "searchbox", "combobox", "tab", "tablist", "tabpanel", "switch", "checkbox",
  "radio", "option", "menuitem", "slider", "treeitem", "heading", "dialog", "alert", "status", "listbox",
  "toolbar", "group", "region", "navigation", "main", "banner", "form",
]);
const STATE_PROPS = ["focused", "selected", "checked", "pressed", "expanded", "disabled", "required", "invalid", "level"];
const LEVEL_ROLES = new Set(["heading"]);

async function axTree(page) {
  const { nodes } = await page.send("Accessibility.getFullAXTree");
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  return { nodes, byId, root: nodes[0] };
}

function nodeInfo(n) {
  const role = n.role?.value ?? "";
  const name = (n.name?.value ?? "").trim();
  const props = {};
  for (const p of n.properties ?? []) {
    if (STATE_PROPS.includes(p.name) && (p.name !== "level" || LEVEL_ROLES.has(role))) props[p.name] = p.value?.value;
  }
  return { role, name, props };
}

function renderTree(tree, interactive) {
  const lines = [];
  const walk = (n, depth, parentName) => {
    const { role, name, props } = nodeInfo(n);
    let shown = !n.ignored && !(SKIP_ROLES.has(role) && !name) && role !== "InlineTextBox";
    if (role === "StaticText") shown = !interactive && name.length > 0 && !parentName.includes(name);
    if (interactive && !CONTROL_ROLES.has(role) && role !== "RootWebArea" && !(role === "generic" && name)) shown = false;
    if (shown && role !== "StaticText" && !name && ["group", "region", "form", "toolbar"].includes(role)) shown = !interactive;
    if (shown) {
      const state = Object.entries(props)
        .filter(([, v]) => v !== false && v !== undefined && v !== "false")
        .map(([k, v]) => (v === true || v === "true" ? k : `${k}=${v}`));
      const label = role === "StaticText" ? `text ${JSON.stringify(name)}` : `${role}${name ? ` ${JSON.stringify(name)}` : ""}`;
      lines.push(`${"  ".repeat(depth)}- ${label}${state.length ? ` [${state.join(", ")}]` : ""}`);
    }
    for (const id of n.childIds ?? []) {
      const child = tree.byId.get(id);
      if (child) walk(child, shown ? depth + 1 : depth, shown && role !== "StaticText" ? name : parentName);
    }
  };
  walk(tree.root, 0, "");
  return lines.join("\n");
}

function describeTarget(args) {
  if (args.css) return `css ${JSON.stringify(args.css)}`;
  const base = `${args.role} ${args.name !== undefined ? JSON.stringify(args.name) : `containing ${JSON.stringify(args.has)}`}`;
  return base + (args.within !== undefined ? ` within ${JSON.stringify(args.within)}` : "") + (args.up ? ` up to ${args.up}` : "");
}

async function findAll(page, args) {
  if (args.css) {
    const { root } = await page.send("DOM.getDocument", { depth: 0 });
    const { nodeIds } = await page.send("DOM.querySelectorAll", { nodeId: root.nodeId, selector: args.css });
    const out = [];
    for (const nodeId of nodeIds) {
      const { node } = await page.send("DOM.describeNode", { nodeId });
      out.push({ backendNodeId: node.backendNodeId, label: `<${node.localName}>` });
    }
    return out;
  }
  if (!args.role || (args.name === undefined && args.has === undefined)) fail("a target needs --role with --name or --has, or --css");
  const tree = await axTree(page);
  const ancestors = (n) => {
    const out = [];
    for (let p = tree.byId.get(n.parentId); p; p = tree.byId.get(p.parentId)) out.push(p);
    return out;
  };
  const hits = tree.nodes
    .filter((n) => !n.ignored && n.backendDOMNodeId)
    .map((n) => ({ n, ...nodeInfo(n) }))
    .filter(({ role, name }) => role === args.role && (args.name !== undefined ? name === args.name : name.includes(args.has)))
    .filter(({ n }) => args.within === undefined || ancestors(n).some((a) => nodeInfo(a).name === args.within));
  return hits.flatMap(({ n, role, name }) => {
    const target = args.up ? ancestors(n).find((a) => a.backendDOMNodeId && nodeInfo(a).role === args.up) : n;
    if (!target) return [];
    const info = target === n ? { role, name } : nodeInfo(target);
    return [{ backendNodeId: target.backendDOMNodeId, label: `${info.role} ${JSON.stringify(info.name)}` }];
  });
}

async function findOne(page, args) {
  const all = await findAll(page, args);
  if (args.nth) {
    const hit = all[Number(args.nth) - 1];
    if (!hit) throw new Error(`no match number ${args.nth} for ${describeTarget(args)} (${all.length} found)`);
    return hit;
  }
  if (all.length === 0) throw new Error(`nothing matches ${describeTarget(args)}; run \`verify.mjs snapshot\` to see the page`);
  if (all.length > 1) {
    throw new Error(`${all.length} elements match ${describeTarget(args)}: ${all.map((a) => a.label).join(", ")}; add --nth K`);
  }
  return all[0];
}

async function resolve(page, backendNodeId) {
  const { object } = await page.send("DOM.resolveNode", { backendNodeId });
  return object.objectId;
}

async function callOn(page, objectId, fn, args = []) {
  const r = await page.send("Runtime.callFunctionOn", {
    objectId,
    functionDeclaration: fn,
    arguments: args,
    returnByValue: true,
    awaitPromise: true,
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text);
  return r.result.value;
}

async function centre(page, backendNodeId) {
  await page.send("DOM.scrollIntoViewIfNeeded", { backendNodeId }).catch(() => {});
  await sleep(60);
  const { quads } = await page.send("DOM.getContentQuads", { backendNodeId });
  if (!quads?.length) throw new Error("the element has no box on screen (hidden or zero size)");
  const q = quads[0];
  return { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
}

async function click(page, hit, double = false) {
  const { x, y } = await centre(page, hit.backendNodeId);
  const target = await resolve(page, hit.backendNodeId);
  const covered = await callOn(
    page,
    target,
    "function (x, y) { const top = document.elementFromPoint(x, y); return !top || this === top || this.contains(top) || top.contains(this) && top.tagName === 'LABEL' ? null : top.outerHTML.slice(0, 160); }",
    [{ value: x }, { value: y }],
  );
  if (covered) throw new Error(`${hit.label} is covered by ${covered}`);
  const steps = [["mouseMoved", 1], ["mousePressed", 1], ["mouseReleased", 1]];
  if (double) steps.push(["mousePressed", 2], ["mouseReleased", 2]);
  for (const [type, clickCount] of steps) {
    await page.send("Input.dispatchMouseEvent", {
      type,
      x,
      y,
      button: type === "mouseMoved" ? "none" : "left",
      buttons: type === "mousePressed" ? 1 : 0,
      clickCount,
    });
  }
}

// Chrome starts a real HTML5 drag only when it can hand the drag to the embedder, so the drag is intercepted and replayed.
async function dropOnto(page, from, to) {
  await centre(page, from.backendNodeId);
  const b = await centre(page, to.backendNodeId);
  const { quads } = await page.send("DOM.getContentQuads", { backendNodeId: from.backendNodeId });
  if (!quads?.length) throw new Error(`${from.label} has no box on screen`);
  const q = quads[0];
  const a = { x: (q[0] + q[2] + q[4] + q[6]) / 4, y: (q[1] + q[3] + q[5] + q[7]) / 4 };
  let started = null;
  const intercepted = new Promise((resolve) => {
    started = resolve;
    page.on((msg) => msg.method === "Input.dragIntercepted" && resolve(msg.params.data));
  });
  await page.send("Input.setInterceptDrags", { enabled: true });
  try {
    await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: a.x, y: a.y, button: "none" });
    await page.send("Input.dispatchMouseEvent", { type: "mousePressed", x: a.x, y: a.y, button: "left", buttons: 1, clickCount: 1 });
    for (let i = 1; i <= 6; i++) {
      const x = a.x + ((b.x - a.x) * i) / 6;
      const y = a.y + ((b.y - a.y) * i) / 6;
      await page.send("Input.dispatchMouseEvent", { type: "mouseMoved", x, y, button: "left", buttons: 1 });
    }
    const data = await Promise.race([intercepted, sleep(3000).then(() => null)]);
    if (!data) throw new Error(`${from.label} did not start a drag; is it draggable?`);
    for (const type of ["dragEnter", "dragOver", "drop"]) {
      await page.send("Input.dispatchDragEvent", { type, x: b.x, y: b.y, data });
    }
    await page.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: b.x, y: b.y, button: "left", buttons: 0, clickCount: 1 });
  } finally {
    started?.(null);
    await page.send("Input.setInterceptDrags", { enabled: false });
  }
}

const KEYS = {
  Enter: { code: "Enter", keyCode: 13, text: "\r" },
  Escape: { code: "Escape", keyCode: 27 },
  Backspace: { code: "Backspace", keyCode: 8 },
  Delete: { code: "Delete", keyCode: 46 },
  Tab: { code: "Tab", keyCode: 9 },
  ArrowUp: { code: "ArrowUp", keyCode: 38 },
  ArrowDown: { code: "ArrowDown", keyCode: 40 },
  ArrowLeft: { code: "ArrowLeft", keyCode: 37 },
  ArrowRight: { code: "ArrowRight", keyCode: 39 },
  Home: { code: "Home", keyCode: 36 },
  End: { code: "End", keyCode: 35 },
  PageUp: { code: "PageUp", keyCode: 33 },
  PageDown: { code: "PageDown", keyCode: 34 },
  Space: { key: " ", code: "Space", keyCode: 32, text: " " },
};

async function press(page, name, args) {
  const modifiers = (args.alt ? 1 : 0) | (args.ctrl ? 2 : 0) | (args.meta ? 4 : 0) | (args.shift ? 8 : 0);
  let spec = KEYS[name];
  if (!spec && name.length === 1) {
    const upper = name.toUpperCase();
    spec = { key: name, code: /[a-z]/i.test(name) ? `Key${upper}` : `Digit${name}`, keyCode: upper.charCodeAt(0), text: name };
  }
  if (!spec) fail(`unknown key ${name}`);
  const key = spec.key ?? name;
  const text = modifiers & ~8 ? undefined : spec.text;
  await page.send("Input.dispatchKeyEvent", {
    type: text ? "keyDown" : "rawKeyDown",
    key,
    code: spec.code,
    windowsVirtualKeyCode: spec.keyCode,
    modifiers,
    text,
  });
  await page.send("Input.dispatchKeyEvent", { type: "keyUp", key, code: spec.code, windowsVirtualKeyCode: spec.keyCode, modifiers });
}

function evidencePath(run, name, ext) {
  const file = path.isAbsolute(name) ? name : path.join(run.evidence, name.endsWith(ext) ? name : name + ext);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return file;
}

// ---------- commands ----------

async function up(args) {
  if (args.port) {
    refuseAuthorPort(args.port);
    if (!(await freePort(Number(args.port)))) fail(`port ${args.port} is in use`);
  }
  const nextBin = appPath(REPO, "node_modules/.bin/next");
  if (!fs.existsSync(nextBin)) fail("the app has no dependencies; run `npm ci` first");
  const hasCspell = fs.existsSync(appPath(REPO, "node_modules/.bin/cspell")) || fs.existsSync(path.join(REPO, "node_modules/.bin/cspell"));
  if (!hasCspell) fail("cspell is missing; run `npm ci` first");

  const id = newRunId();
  const dir = path.join(SCRATCH_ROOT, id);
  fs.mkdirSync(dir, { recursive: true });
  const run = {
    id,
    source: REPO,
    scratch: dir,
    storageFormat: 2,
    clone: path.join(dir, "repo"),
    profile: path.join(dir, "chrome-profile"),
    researchProfile: path.join(dir, "research-profile"),
    evidence: path.join(EVIDENCE_ROOT, id),
    nextLog: path.join(dir, "next.log"),
    chromeLog: path.join(dir, "chrome.log"),
    stepLog: path.join(dir, "steps.log"),
    mode: args.prod ? "prod" : "dev",
    width: Number(args.width ?? 1440),
    height: Number(args.height ?? 900),
    startedAt: new Date().toISOString(),
    fingerprint: appFingerprint(),
    procs: { step: null, build: null, next: null, chrome: null },
  };
  fs.mkdirSync(run.evidence, { recursive: true });
  saveRun(run);
  current = run;
  command = "up";
  takeLock(run);

  try {
    await step(run, "git clone", "git", ["clone", "-q", "--no-hardlinks", REPO, run.clone], { cwd: REPO });
    git(["checkout", "-q", "-b", `verify-${id}`], run.clone);
    git(["remote", "remove", "origin"], run.clone);
    run.cloneHead = git(["rev-parse", "HEAD"], run.clone);
    const copied = copyApp(run.clone);
    await cloneTree(run, appPath(REPO, "node_modules"), appPath(run.clone, "node_modules"));
    if (APP_SUBDIR && fs.existsSync(path.join(REPO, "node_modules"))) {
      await cloneTree(run, path.join(REPO, "node_modules"), path.join(run.clone, "node_modules"));
    }
    console.log(`scratch clone ${run.clone} at ${run.cloneHead.slice(0, 7)}, ${copied} app files differ from HEAD and were copied from the repo`);

    if (run.mode === "prod") await build(run);
    await serve(run, args.port);

    const map = await waitServer(run, Date.now() + 120000);
    run.firstSection = /href="\/s\/([^"]+)"/.exec(map)?.[1] ?? null;
    if (run.firstSection) {
      const desk = await deskRoot(run, run.firstSection);
      if (desk.status !== 200) fail(`the desk /s/${run.firstSection} answered ${desk.status}`);
      if (!inClone(run, desk.root)) fail(`the desk reads ${desk.root}, not the scratch clone`);
    }
    const board = await waitBoard(run, Date.now() + 120000);
    if (board) fail(`the Experiment Map is not usable: ${board}; see ${run.nextLog}`);
    console.log(`Next.js ready at ${run.url} (pid ${run.procs.next.pid}, ${run.mode === "prod" ? `production build ${run.buildId}` : "dev server"})`);

    const chrome = findChrome();
    const downloads = path.join(run.evidence, "downloads");
    fs.mkdirSync(path.join(run.profile, "Default"), { recursive: true });
    fs.writeFileSync(
      path.join(run.profile, "Default/Preferences"),
      JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false, directory_upgrade: true } }),
    );
    const flags = [
      `--user-data-dir=${run.profile}`,
      "--remote-debugging-port=0",
      "--remote-debugging-address=127.0.0.1",
      `--window-size=${run.width},${run.height}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--hide-scrollbars",
      "--mute-audio",
      "--disable-features=Translate,MediaRouter",
      "about:blank",
    ];
    if (!chrome.endsWith("chrome-headless-shell")) flags.unshift("--headless=new");
    run.chrome = chrome;
    const browser = launch(run, "chrome", chrome, flags, { log: run.chromeLog, outlives: true });
    if (!browser.proc) fail(`Chrome could not start (${(await browser.exited).error?.message})`);
    const portFile = path.join(run.profile, "DevToolsActivePort");
    const portDeadline = Date.now() + 30_000;
    while (Date.now() < portDeadline && !fs.existsSync(portFile)) await sleep(100);
    if (!fs.existsSync(portFile)) fail(`Chrome did not open its DevTools port; see ${run.chromeLog}`);
    run.cdpPort = Number(fs.readFileSync(portFile, "utf8").split("\n")[0]);
    saveRun(run);

    await withPage(run, (page) => navigate(page, run.url + "/"));
    run.ready = true;
    saveRun(run);
    owned.clear();
    console.log(`Chrome ready (pid ${run.procs.chrome.pid}, DevTools port ${run.cdpPort}, ${run.width}x${run.height})`);
    console.log(`run id ${run.id}`);
    console.log(`evidence ${run.evidence}`);
  } catch (e) {
    if (interruption) await interruption;
    for (const key of ["step", "build", "chrome", "next"]) await drop(run, key);
    console.error((await stopResearchBrowserAfterFailure(run.researchProfile)).note);
    const left = Object.values(run.procs).filter(groupOurs).map((p) => p.pid);
    const stopped = left.length ? `process group(s) ${left.join(", ")} did not stop` : "stopped what this start made";
    fail(`${e.message}\n${gone(run) ? nextSteps(run) : `${stopped}; logs stay in ${run.scratch}; remove it with \`verify.mjs down --run ${run.id}\``}`);
  } finally {
    releaseLock();
  }
}

async function doctor(args) {
  const run = loadRun(args, "inspect");
  let bad = 0;
  const check = (ok, text, level = "FAIL") => {
    if (!ok && level === "FAIL") bad++;
    console.log(`${ok ? "ok  " : level === "FAIL" ? "FAIL" : "warn"} ${text}`);
  };
  const mode = run.mode ?? "dev";
  if (!run.ready) fail(notReady(run));
  const holder = lockHolder(run);
  if (running(holder)) check(false, busy(run, holder));
  console.log(`instance ${run.id} at ${run.url} (${mode === "prod" ? "production build" : "dev server"}), scratch ${run.clone}`);
  check(running(run.procs.next), `Next.js process ${run.procs.next?.pid ?? "none"} is running`);
  if (groupOurs(run.procs.build)) check(false, `a next build (process group ${run.procs.build.pid}) is still running`);
  if (mode === "prod") {
    const built = path.join(runAppDir(run), ".next/BUILD_ID");
    const id = fs.existsSync(built) ? fs.readFileSync(built, "utf8").trim() : null;
    check(running(run.procs.next) && !!id && id === run.buildId, `the server runs production build ${run.buildId} (on disk: ${id ?? "none"})`);
  }
  const owners = listeners(run.port);
  const ours = !!run.procs.next && owners.has(run.procs.next.pid);
  check(ours, `port ${run.port} is held by this instance's process group (${[...owners].join(", ") || "nobody"})`);
  if (ours && owners.size > 1) check(false, `other process groups also listen on port ${run.port}: ${[...owners].filter((g) => g !== run.procs.next.pid).join(", ")}`, "warn");
  try {
    const { status, body } = await fetchText(run.url + "/", 30000);
    const title = /<h1[^>]*>([^<]*)/.exec(body)?.[1];
    check(status === 200 && !!title && !body.includes("No thesis found"), `the map answers ${status} with the title "${title ?? "none"}"`);
  } catch (e) {
    check(false, `the map does not answer (${e.message})`);
  }
  const board = await boardReady(run).catch((e) => `no answer (${e.message})`);
  check(!board, board ? `the Experiment Map is not usable: ${board}` : "/experiments answers with a board-token meta and GET /api/canvas answers 200");
  const verdict = runBoardCli(run, ["check"]);
  check(verdict.code === 0, `board.ts check on the clone's Experiment Map exits ${verdict.code}`);
  if (run.firstSection) {
    const desk = await deskRoot(run, run.firstSection).catch(() => ({ status: 0, root: null }));
    check(!!inClone(run, desk.root), `the desk reads the scratch clone (${desk.root ?? "no editor link"})`);
  }
  const now = appFingerprint();
  check(
    now.head === run.fingerprint.head && now.app === run.fingerprint.app,
    now.head === run.fingerprint.head && now.app === run.fingerprint.app
      ? "the instance runs the repo's current app code"
      : `the repo's app code changed since \`up\`; run \`verify.mjs sync\`${mode === "prod" ? " to rebuild" : ""}`,
    "warn",
  );
  check(running(run.procs.chrome), `Chrome process ${run.procs.chrome?.pid ?? "none"} is running`);
  try {
    const page = await pageTarget(run);
    check(page.url.startsWith(run.url) || page.url === "about:blank", `the browser page is ${page.url}`);
  } catch (e) {
    check(false, `the browser DevTools port ${run.cdpPort} does not answer (${e.message})`);
  }
  const lock = path.join(run.clone, ".manuscript/lock.json");
  check(!fs.existsSync(lock), fs.existsSync(lock) ? "a write lock is active (.manuscript/lock.json exists)" : "no write lock is active", "warn");
  check(fs.existsSync(run.evidence), `evidence folder ${run.evidence}`);
  console.log(bad ? `${bad} check(s) failed: do not drive this instance` : "healthy");
  process.exit(bad ? 1 : 0);
}

async function sync(args) {
  const run = loadRun(args);
  current = run;
  command = "sync";
  takeLock(run);
  try {
    // Another command may have changed the instance between the first read and the lock; `down` marks before it reads the lock, so one of the two always sees the other.
    if (gone(run)) fail(nextSteps(run));
    Object.assign(run, JSON.parse(fs.readFileSync(statePath(run.id), "utf8")));
    await rebuild(run);
  } finally {
    releaseLock();
  }
}

async function rebuild(run) {
  const copied = copyApp(run.clone, { keepCanvas: true });
  const fingerprint = appFingerprint();
  if (run.mode !== "prod") {
    if (!running(run.procs.next)) fail(`the dev server of instance ${run.id} is down and \`sync\` does not restart it; run \`verify.mjs down --run ${run.id}\`, then \`up\` again`);
    run.fingerprint = fingerprint;
    saveRun(run);
    return console.log(`${copied} app files changed in ${run.clone}/manuscript; Next.js reloads them`);
  }
  console.log(`${copied} app files changed in ${run.clone}/manuscript; rebuilding`);
  // A page left open keeps polling the stopped server and logs errors that the next command would report as the app's.
  if (running(run.procs.chrome)) {
    await withPage(run, (page) => page.send("Page.navigate", { url: "about:blank" }), { timeout: 5000 }).catch((e) =>
      console.log(`warn: the page was not parked on about:blank (${e.message}); it may log errors from the restart`),
    );
  }
  const oldPort = run.port;
  if (run.procs.next) owned.add(run.procs.next);
  const old = run.procs.next;
  await drop(run, "next");
  if (groupOurs(old)) fail(`Next.js process group ${old.pid} did not stop`);
  run.buildId = null;
  saveRun(run);
  try {
    await build(run);
    await serve(run, null);
    await waitServer(run, Date.now() + 120000);
    const board = await waitBoard(run, Date.now() + 120000);
    if (board) fail(`the Experiment Map is not usable: ${board}; see ${run.nextLog}`);
  } catch (e) {
    if (interruption) await interruption;
    for (const key of ["build", "next"]) await drop(run, key);
    fail(`${e.message}\n${nextSteps(run, "failed")}`);
  }
  owned.clear();
  run.fingerprint = fingerprint;
  saveRun(run);
  const moved = !oldPort || run.port === oldPort ? "" : `; port ${oldPort} was taken during the build, so the instance moved to ${run.url}`;
  console.log(`Next.js ready at ${run.url} (pid ${run.procs.next.pid}, production build ${run.buildId})${moved}; \`open\` the page again`);
}

async function logs(args) {
  const run = loadRun(args, "any");
  if (!fs.existsSync(run.nextLog)) fail(`instance ${run.id} has no Next.js log yet`);
  const lines = fs.readFileSync(run.nextLog, "utf8").trimEnd().split("\n");
  console.log(lines.slice(-Number(args.lines ?? 40)).join("\n"));
}

function ls() {
  const runs = listRuns();
  if (!runs.length) return console.log(`no instances under ${SCRATCH_ROOT}`);
  for (const r of runs) {
    if (!r.procs) {
      console.log(`${r.id}  ${r.url ?? "-"}  started by an older verify.mjs  ${r.scratch}`);
      continue;
    }
    const state = (proc) => (proc ? (running(proc) ? "up" : "down") : "none");
    const building = groupOurs(r.procs.build) ? "  build running" : "";
    const phase = fs.existsSync(removingMark(r)) ? "  being removed" : r.ready ? "" : running(lockHolder(r)) ? "  starting" : "  up did not finish";
    console.log(`${r.id}  ${r.url ?? "-"}  ${r.mode ?? "dev"}  next ${state(r.procs.next)}  chrome ${state(r.procs.chrome)}${building}${phase}  ${r.scratch}`);
  }
}

async function down(args) {
  let run = loadRun(args, "any");
  command = "down";
  current = run;
  if (fs.existsSync(run.scratch)) fs.writeFileSync(removingMark(run), String(process.pid));
  const skipped = [];
  const holder = lockHolder(run);
  if (running(holder)) {
    console.log(`stopping the \`${holder.command}\` (pid ${holder.pid}) that is working on this instance`);
    const signal = (sig) => {
      try {
        process.kill(holder.pid, sig);
      } catch {}
    };
    signal("SIGTERM");
    const termDeadline = Date.now() + 60_000;
    while (Date.now() < termDeadline && running(holder)) await sleep(250);
    if (running(holder)) {
      signal("SIGKILL");
      const killDeadline = Date.now() + 5_000;
      while (Date.now() < killDeadline && running(holder)) await sleep(100);
    }
  } else if (holder?.pid && alive(holder.pid) && procStart(holder.pid)) {
    skipped.push(`lock holder pid ${holder.pid}`);
  }
  if (fs.existsSync(statePath(run.id))) run = current = JSON.parse(fs.readFileSync(statePath(run.id), "utf8"));
  for (const key of ["step", "build", "chrome", "next"]) {
    const proc = run.procs[key];
    if (proc?.pid && alive(proc.pid) && procStart(proc.pid) && !running(proc)) {
      skipped.push(`${key} pid ${proc.pid}`);
      continue;
    }
    await stopGroup(proc);
  }
  const research = await stopResearchBrowser(run.researchProfile ?? path.join(run.scratch, "research-profile"));
  console.log(research.note);
  const keep = path.join(run.evidence, "instance");
  fs.mkdirSync(keep, { recursive: true });
  for (const f of [run.nextLog, run.chromeLog, run.stepLog, statePath(run.id)]) if (f && fs.existsSync(f)) fs.copyFileSync(f, path.join(keep, path.basename(f)));
  if (fs.existsSync(run.clone)) {
    const workspace = workspacePath(run.clone);
    const bound = fs.existsSync(path.join(workspace, ".manuscript-storage/binding.json"));
    const base = run.storageFormat === 2 || bound
      ? (await import("../../../../src/lib/workspace/index.ts")).isolatedLayout(workspace).dataDir
      : path.join(workspace, ".manuscript");
    const runs = path.join(base, "runs");
    if (fs.existsSync(runs)) fs.cpSync(runs, path.join(keep, "runs"), { recursive: true });
    try {
      fs.writeFileSync(path.join(keep, "git-log.txt"), git(["log", "--oneline", "-15", "--decorate"], run.clone) + "\n");
      fs.writeFileSync(path.join(keep, "git-status.txt"), git(["status", "--short"], run.clone) + "\n");
    } catch {}
  }
  const leftover = Object.values(run.procs).filter(groupOurs).map((p) => `process group ${p.pid}`);
  if (research.survivor) leftover.push(`research Chrome ${research.pid}`);
  if (leftover.length) fail(`${leftover.join(", ")} did not stop; the scratch stays at ${run.scratch}`);
  // state.json and the marker go last, so a scratch that cannot be removed stays visible to `ls` and `down` as being removed.
  for (let attempt = 1; ; attempt++) {
    try {
      for (const entry of fs.readdirSync(run.scratch)) if (entry !== "state.json" && entry !== "removing") fs.rmSync(path.join(run.scratch, entry), { recursive: true, force: true });
      break;
    } catch (e) {
      if (attempt === 5) fail(`cannot remove ${run.scratch} (${e.message}); its state stays, so run \`down --run ${run.id}\` again`);
      await sleep(500);
    }
  }
  fs.rmSync(run.scratch, { recursive: true, force: true });
  const kept = fs.readdirSync(run.evidence);
  if (skipped.length) {
    console.log(`cleaned ${run.id} (not signalled because its saved start time is missing or differs: ${skipped.join(", ")}); scratch ${run.scratch} removed`);
  } else {
    console.log(`stopped ${run.id}; scratch ${run.scratch} removed`);
  }
  console.log(`evidence kept in ${run.evidence}: ${kept.join(", ")}`);
}

function board(raw) {
  const rest = raw.slice(1);
  const runFlag = rest[0] === "--run" ? { run: rest[1] } : {};
  const argv = rest.slice(rest[0] === "--run" ? 2 : 0);
  if (argv[0] === "--") argv.shift();
  if (!argv.length) fail("board needs a board.ts command, for example `verify.mjs board -- get --json`");
  const run = loadRun(runFlag);
  requireServer(run);
  const result = runBoardCli(run, argv);
  process.stdout.write(result.out);
  process.stderr.write(result.err);
  process.stderr.write(`[exit ${result.code}]\n`);
  fs.mkdirSync(run.evidence, { recursive: true });
  fs.appendFileSync(
    path.join(run.evidence, "board.log"),
    `# ${new Date().toISOString()} board.ts ${argv.map((a) => JSON.stringify(a)).join(" ")}\n${result.out}${result.err}[exit ${result.code}]\n`,
  );
  process.exit(result.code);
}

function canvas(args) {
  const run = loadRun(args);
  const dir = fs.mkdtempSync(path.join(run.scratch, "canvas-export-"));
  try {
    const result = runBoardCli(run, ["export", dir]);
    if (result.code !== 0) fail(result.err.trim() || "The Experiment Map could not be exported.");
    if (args.board) return console.log(fs.readFileSync(path.join(dir, "board.json"), "utf8").trimEnd());
    const cards = fs.readdirSync(path.join(dir, "cards")).sort();
    if (args.card) {
      const name = `${args.card}.json`;
      if (!cards.includes(name)) fail("The card was not found in the Experiment Map export.");
      return console.log(fs.readFileSync(path.join(dir, "cards", name), "utf8").trimEnd());
    }
    console.log(["board.json", ...cards.map((name) => `cards/${name}`)].join("\n"));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

export function resolveInstanceUrl(where, runUrl) {
  const expectedOrigin = new URL(runUrl).origin;
  let targetUrl;
  try {
    targetUrl = new URL(where, runUrl);
  } catch {
    throw new Error(`invalid navigation target: ${where}`);
  }
  if (targetUrl.origin !== expectedOrigin) {
    throw new Error(`refusing to navigate outside this instance (${expectedOrigin}): ${where}`);
  }
  return targetUrl.href;
}

export function assertInstancePageOrigin(currentHref, runUrl, cmd) {
  if (!currentHref || currentHref === "about:blank") return;
  const expectedOrigin = new URL(runUrl).origin;
  let currentOrigin;
  try {
    currentOrigin = new URL(currentHref).origin;
  } catch {
    throw new Error(`refusing ${cmd}: browser is at invalid URL ${currentHref}, outside this instance (${expectedOrigin})`);
  }
  if (currentOrigin !== expectedOrigin) {
    throw new Error(`refusing ${cmd}: browser is at ${currentHref}, outside this instance (${expectedOrigin})`);
  }
}

async function browserCommand(cmd, args) {
  const run = loadRun(args);
  requireServer(run);
  await withPage(run, async (page, _target, errors) => {
    if (cmd !== "open" && cmd !== "viewport" && cmd !== "errors") {
      try {
        assertInstancePageOrigin(String(await evaluate(page, "location.href")), run.url, cmd);
      } catch (error) {
        fail(error instanceof Error ? error.message : String(error));
      }
    }
    switch (cmd) {
      case "open": {
        const where = args._[1] ?? "/";
        let targetHref;
        try {
          targetHref = resolveInstanceUrl(where, run.url);
        } catch (error) {
          fail(error instanceof Error ? error.message : String(error));
        }
        await navigate(page, targetHref);
        console.log(`opened ${await evaluate(page, "location.href")}: ${await evaluate(page, "document.title")}`);
        break;
      }
      case "snapshot": {
        const text = renderTree(await axTree(page), args.i);
        if (args.out) {
          const file = evidencePath(run, args.out, ".txt");
          fs.writeFileSync(file, text + "\n");
          console.log(`saved ${file}`);
        } else console.log(text);
        break;
      }
      case "click": {
        const hit = await findOne(page, args);
        await click(page, hit, args.double);
        await sleep(300);
        console.log(`${args.double ? "double-clicked" : "clicked"} ${hit.label}`);
        break;
      }
      case "focus": {
        const hit = await findOne(page, args);
        await page.send("DOM.scrollIntoViewIfNeeded", { backendNodeId: hit.backendNodeId }).catch(() => {});
        await page.send("DOM.focus", { backendNodeId: hit.backendNodeId });
        console.log(`focused ${hit.label}`);
        break;
      }
      case "fill": {
        if (args.value === undefined) fail("fill needs --value");
        const hit = await findOne(page, args);
        await click(page, hit);
        const obj = await resolve(page, hit.backendNodeId);
        await callOn(
          page,
          obj,
          "function () { this.focus(); if (typeof this.select === 'function') this.select(); else { const r = document.createRange(); r.selectNodeContents(this); const s = getSelection(); s.removeAllRanges(); s.addRange(r); } }",
        );
        if (args.value === "") await press(page, "Backspace", {});
        else await page.send("Input.insertText", { text: args.value });
        await sleep(200);
        console.log(`filled ${hit.label} with ${JSON.stringify(args.value)}`);
        break;
      }
      case "type": {
        await page.send("Input.insertText", { text: args._.slice(1).join(" ") });
        await sleep(200);
        console.log("typed");
        break;
      }
      case "press": {
        const key = args._[1];
        if (!key) fail("press needs a key");
        await press(page, key, args);
        await sleep(300);
        console.log(`pressed ${[args.meta && "Meta", args.ctrl && "Ctrl", args.alt && "Alt", args.shift && "Shift", key].filter(Boolean).join("+")}`);
        break;
      }
      case "wait": {
        const deadline = Date.now() + Number(args.timeout ?? 30) * 1000;
        const started = Date.now();
        const what = args.text !== undefined ? `text ${JSON.stringify(args.text)}` : describeTarget(args);
        for (;;) {
          const present =
            args.text !== undefined
              ? await evaluate(page, `document.body.innerText.includes(${JSON.stringify(args.text)})`)
              : (await findAll(page, args)).length > 0;
          if (present !== !!args.gone) break;
          if (Date.now() > deadline) fail(`waited ${args.timeout ?? 30}s and ${what} is ${args.gone ? "still there" : "not there"}`);
          await sleep(500);
        }
        console.log(`${what} ${args.gone ? "is gone" : "is there"} after ${((Date.now() - started) / 1000).toFixed(1)}s`);
        break;
      }
      case "text": {
        if (args.role || args.css) {
          const hit = await findOne(page, args);
          console.log(await callOn(page, await resolve(page, hit.backendNodeId), "function () { return this.innerText ?? this.textContent; }"));
        } else console.log(await evaluate(page, "document.body.innerText"));
        break;
      }
      case "attr": {
        if (!args.attr) fail("attr needs --attr NAME");
        const hit = await findOne(page, args);
        console.log(await callOn(page, await resolve(page, hit.backendNodeId), "function (n) { return this.getAttribute(n); }", [{ value: args.attr }]));
        break;
      }
      case "shot": {
        const name = args._[1] ?? `shot-${Date.now()}`;
        const params = { format: "png" };
        if (args.full) {
          const m = await page.send("Page.getLayoutMetrics");
          const { width, height } = m.cssContentSize ?? m.contentSize;
          Object.assign(params, { captureBeyondViewport: true, clip: { x: 0, y: 0, width, height, scale: 1 } });
        }
        const { data } = await page.send("Page.captureScreenshot", params);
        const file = evidencePath(run, name, ".png");
        fs.writeFileSync(file, Buffer.from(data, "base64"));
        console.log(`saved ${file}`);
        break;
      }
      case "eval": {
        console.log(JSON.stringify(await evaluate(page, args._.slice(1).join(" ")), null, 2));
        break;
      }
      case "drag": {
        const to = { role: args["to-role"], name: args["to-name"], has: args["to-has"], css: args["to-css"], nth: args["to-nth"] };
        if (to.css || to.role) {
          const from = await findOne(page, args);
          const into = await findOne(page, to);
          await dropOnto(page, from, into);
          await sleep(300);
          console.log(`dragged ${from.label} onto ${into.label}`);
          break;
        }
        const by = /^(-?\d+),(-?\d+)$/.exec(args.by ?? "");
        if (!by) fail("drag needs --by DX,DY, or a drop target with --to-role R and --to-name N or --to-has S, or --to-css SELECTOR");
        const hit = await findOne(page, args);
        const { x, y } = await centre(page, hit.backendNodeId);
        const [dx, dy] = [Number(by[1]), Number(by[2])];
        const mouse = (type, px, py, buttons) =>
          page.send("Input.dispatchMouseEvent", { type, x: px, y: py, button: type === "mouseMoved" && !buttons ? "none" : "left", buttons, clickCount: type === "mouseMoved" ? 0 : 1 });
        await mouse("mouseMoved", x, y, 0);
        await mouse("mousePressed", x, y, 1);
        for (let i = 1; i <= 10; i++) await mouse("mouseMoved", x + (dx * i) / 10, y + (dy * i) / 10, 1);
        await mouse("mouseReleased", x + dx, y + dy, 0);
        await sleep(400);
        console.log(`dragged ${hit.label} by ${dx},${dy}`);
        break;
      }
      case "upload": {
        if (!args.file) fail("upload needs --file PATH");
        const file = path.resolve(args.file);
        if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) fail(`${file} is not a file`);
        const hit = await findOne(page, args);
        await page.send("DOM.setFileInputFiles", { files: [file], backendNodeId: hit.backendNodeId });
        await sleep(300);
        console.log(`chose ${file} in ${hit.label}`);
        break;
      }
      case "errors": {
        await sleep(500);
        const lines = errors.splice(0);
        const text = lines.length ? lines.join("\n") : "no console errors";
        if (args.out) {
          const file = evidencePath(run, args.out, ".txt");
          fs.writeFileSync(file, text + "\n");
          console.log(`saved ${file}`);
        }
        console.log(text);
        break;
      }
      case "viewport": {
        const [w, h] = [Number(args._[1]), Number(args._[2])];
        if (!w || !h) fail("viewport needs a width and a height");
        const version = await fetch(`http://127.0.0.1:${run.cdpPort}/json/version`, { signal: AbortSignal.timeout(10000) });
        const browser = await connect((await version.json()).webSocketDebuggerUrl);
        try {
          const target = await pageTarget(run);
          const { windowId } = await browser.send("Browser.getWindowForTarget", { targetId: target.id });
          await browser.send("Browser.setWindowBounds", { windowId, bounds: { width: w, height: h } });
        } finally {
          browser.close();
        }
        await sleep(400);
        console.log(`viewport ${await evaluate(page, "innerWidth + 'x' + innerHeight")}`);
        break;
      }
    }
  });
}

if (IS_MAIN) {
  if (process.argv[2] === "board") {
    try {
      board(process.argv.slice(2));
    } catch (e) {
      console.error(`error: ${e.message ?? e}`);
      process.exit(1);
    }
  }
  const BROWSER = new Set(["open", "snapshot", "click", "focus", "fill", "type", "press", "wait", "text", "attr", "shot", "eval", "drag", "upload", "errors", "viewport"]);
  try {
    const args = parseArgs(process.argv.slice(2));
    const cmd = args._[0];
    if (cmd === "up") await up(args);
    else if (cmd === "doctor") await doctor(args);
    else if (cmd === "sync") await sync(args);
    else if (cmd === "logs") await logs(args);
    else if (cmd === "ls") ls();
    else if (cmd === "down") await down(args);
    else if (cmd === "canvas") canvas(args);
    else if (BROWSER.has(cmd)) await browserCommand(cmd, args);
    else {
      console.log(USAGE);
      process.exit(cmd ? 1 : 0);
    }
  } catch (e) {
    if (interruption) await interruption;
    console.error(`error: ${e.message ?? e}`);
    process.exit(1);
  }
}
