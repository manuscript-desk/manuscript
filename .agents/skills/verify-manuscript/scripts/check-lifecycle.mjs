#!/usr/bin/env node
// Interrupts, races and breaks verify.mjs the way parallel agents do, and checks that nothing it started survives.
// Each scenario runs in its own scratch root, so it never sees or stops another session's instances.
import { spawn, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildTimeoutSeconds, oldFormatMessage } from "./verify.mjs";

const DIR = path.dirname(fileURLToPath(import.meta.url));
const VERIFY = path.join(DIR, "verify.mjs");
const REPO = path.resolve(DIR, "../../../..");
const STAMP = new Date().toISOString().replace(/[-:]/g, "").replace("T", "-").slice(0, 15);
let SCRATCH = "";
let EVIDENCE = "";
const waitScale = () => Math.max(1, Number(process.env.VERIFY_CHECK_WAIT_SCALE) || Math.ceil(os.loadavg()[0] / 12));
const waitMs = (ms) => Math.round(ms * waitScale());
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const children = new Set();
let interrupted = null;

function env(root, extra = {}) {
  const e = { ...process.env, VERIFY_SCRATCH: root, VERIFY_EVIDENCE: EVIDENCE, ...extra };
  delete e.VERIFY_RUN;
  return e;
}

// Async, so a signal to this checker is handled at once instead of after a long verify.mjs call.
async function verify(root, args, { timeout = waitMs(600000), extra, script = VERIFY } = {}) {
  const p = start(root, args, { extra, script });
  const timer = setTimeout(() => p.child.kill("SIGTERM"), timeout);
  const r = await p.exited;
  clearTimeout(timer);
  return r;
}

// `ownGroup` puts verify.mjs in a group of its own, so a signal to that group stands for a Ctrl-C in its terminal.
function start(root, args, { extra, ownGroup = false, script = VERIFY } = {}) {
  if (interrupted) throw new Error(`stopped by ${interrupted}`);
  const child = spawn(process.execPath, [script, ...args], { env: env(root, extra), stdio: ["ignore", "pipe", "pipe"], detached: ownGroup });
  children.add(child);
  let out = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (out += d));
  const t0 = Date.now();
  const exited = new Promise((resolve) =>
    child.on("exit", (code, signal) => {
      children.delete(child);
      resolve({ code, signal, out, seconds: (Date.now() - t0) / 1000 });
    }),
  );
  return { child, exited, output: () => out };
}

const within = (p, ms) => Promise.race([p, sleep(ms).then(() => null)]);

function states(root) {
  if (!fs.existsSync(root)) return [];
  return fs
    .readdirSync(root)
    .map((id) => path.join(root, id, "state.json"))
    .filter((f) => fs.existsSync(f))
    .flatMap((f) => {
      try {
        return [JSON.parse(fs.readFileSync(f, "utf8"))];
      } catch {
        return [];
      }
    });
}

const state = (root, id) => states(root).find((s) => s.id === id) ?? null;
const runId = (out) => /^run id (\S+)/m.exec(out)?.[1] ?? null;

function table() {
  return spawnSync("ps", ["-A", "-o", "pid=,pgid=,stat=,command="], { encoding: "utf8" })
    .stdout.split("\n")
    .map((l) => /^\s*(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(l))
    .filter(Boolean)
    .map(([, pid, pgid, stat, cmd]) => ({ pid: Number(pid), pgid: Number(pgid), stat, cmd }))
    .filter((p) => !p.stat.startsWith("Z"));
}

const groupAlive = (pgid) => table().some((p) => p.pgid === pgid);
const alive = (pid) => table().some((p) => p.pid === pid);

function procStart(pid) {
  const r = spawnSync("ps", ["-o", "lstart=", "-p", String(pid)], { encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" } });
  return r.stdout.trim().split(/\s+/).join(" ") || null;
}

async function freeAppPort(from = 3100, to = 3200) {
  for (let port = from; port < to; port++) {
    const probe = await hold(port).catch(() => null);
    if (!probe) continue;
    probe.close();
    if (!spawnSync("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], { encoding: "utf8" }).stdout.trim()) return port;
  }
  throw new Error(`no free port in ${from}-${to}`);
}

async function spawnOrphanSleeper(root, name, { ignoreTerm = false, seconds = 120 } = {}) {
  fs.mkdirSync(root, { recursive: true });
  const pidFile = path.join(root, `${name}.pid`);
  const sig = ignoreTerm ? "import signal; signal.signal(signal.SIGTERM, signal.SIG_IGN); " : "";
  spawnSync("/bin/sh", ["-c", `python3 -c 'import os, time; os.setpgrp(); ${sig}open("${pidFile}", "w").write(str(os.getpid())); time.sleep(${seconds})' >/dev/null 2>&1 &`]);
  const pid = Number(await until(`the ${name} to start`, () => fs.existsSync(pidFile) && fs.readFileSync(pidFile, "utf8"), waitMs(10000)));
  fs.rmSync(pidFile);
  return pid;
}

function plantState(root, id, fields = {}) {
  const dir = path.join(root, id);
  fs.mkdirSync(dir, { recursive: true });
  const s = {
    id,
    source: REPO,
    scratch: dir,
    clone: path.join(dir, "repo"),
    evidence: path.join(EVIDENCE, id),
    nextLog: path.join(dir, "next.log"),
    chromeLog: path.join(dir, "chrome.log"),
    mode: "dev",
    procs: { step: null, build: null, chrome: null, next: null },
    ...fields,
  };
  fs.mkdirSync(s.evidence, { recursive: true });
  fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify(s));
  return s;
}

// Chrome's profile and the next-server title carry no clone path, so survivors are looked up by every group the state ever named and by the scratch path.
function survivors(t, s) {
  const groups = t.groups.get(s.id) ?? new Set();
  return table().filter((p) => groups.has(p.pgid) || p.cmd.includes(s.scratch + "/"));
}

function track(t, s) {
  if (!s) return s;
  if (!t.groups.has(s.id)) t.groups.set(s.id, new Set());
  for (const proc of Object.values(s.procs ?? {})) if (proc?.pid) t.groups.get(s.id).add(proc.pid);
  return s;
}

async function until(what, fn, timeout) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const v = fn();
    if (v) return v;
    await sleep(100);
  }
  throw new Error(`timed out after ${timeout / 1000} s waiting for ${what}`);
}

function plantBrokenPage(clone) {
  const page = path.join(clone, "manuscript/src/app/verify-check-broken/page.tsx");
  fs.mkdirSync(path.dirname(page), { recursive: true });
  fs.writeFileSync(page, "export default function Broken() {\n  return <div>\n}\n");
  // The clone's own exclude file keeps `sync` from mirroring the plant away, and never touches the repo.
  fs.appendFileSync(path.join(clone, ".git/info/exclude"), "\nmanuscript/src/app/verify-check-broken/\n");
}

function hold(port, host = "127.0.0.1") {
  return new Promise((resolve, reject) => {
    const server = net.createServer((socket) => {
      server.hits++;
      socket.destroy();
    });
    server.hits = 0;
    server.once("error", reject);
    server.listen(port, host, () => resolve(server));
  });
}

async function upProd(t, root, extra) {
  const r = await verify(root, ["up", "--prod"], { extra });
  t.expect(r.code === 0, `up --prod exits 0 (got ${r.code})`, r.out);
  const id = runId(r.out);
  if (!id) throw new Error(`up --prod printed no run id:\n${r.out}`);
  t.note(r.out.match(/next build \S+ passed in [\d.]+ s/)?.[0] ?? "no build line");
  const s = track(t, state(root, id));
  return s;
}

async function waitFor(t, root, what, pick, timeout = waitMs(180000)) {
  return track(t, await until(what, () => states(root).find(pick), timeout));
}

function expectClean(t, s, when) {
  const left = survivors(t, s);
  t.expect(!left.length, `no process of the instance survives ${when}`, left.map((p) => `${p.pid} ${p.pgid} ${p.cmd.slice(0, 120)}`).join("\n"));
}

async function expectDown(t, root, args, s) {
  const r = await verify(root, ["down", ...args]);
  t.expect(r.code === 0, `down ${args.join(" ") || "(no --run)"} exits 0 (got ${r.code}/${r.signal})`, r.out);
  t.expect(!fs.existsSync(s.scratch), "down removes the scratch", r.out);
  const kept = /evidence kept in (\S+):/.exec(r.out)?.[1];
  t.expect(!!kept && fs.existsSync(path.join(kept, "instance/state.json")), "the evidence keeps instance/state.json after down", r.out);
  expectClean(t, s, "down");
  await sleep(3000);
  t.expect(!fs.existsSync(s.scratch), "nothing writes the scratch again after down");
}

async function interruptBuild(t, root, sig, code) {
  const p = start(root, ["up", "--prod"]);
  const s = await waitFor(t, root, "the build to start", (x) => x.procs?.build);
  await sleep(2000);
  p.child.kill(sig);
  const r = await within(p.exited, 60000);
  t.expect(!!r && r.code === code, `up exits ${code} on ${sig} (got ${r?.code ?? "no exit in 60 s"})`, r?.out);
  t.expect(/stopped by .*the instance never came up/.test(r?.out ?? ""), "up says it was stopped and what to do", r?.out);
  expectClean(t, s, sig);
  t.expect(Object.values(state(root, s.id)?.procs ?? { x: 1 }).every((v) => v === null), "the state names no process after the interrupt");
  await expectDown(t, root, [], s);
}

const SCENARIOS = {
  async "refuse-bad-input"(t, root) {
    const typo = await verify(root, ["up", "--prd"]);
    t.expect(typo.code === 1 && /unknown option --prd/.test(typo.out), "a mistyped option is refused", typo.out);
    const bare = await verify(root, ["up", "--port"]);
    t.expect(bare.code === 1 && /--port needs a value/.test(bare.out), "an option with no value is refused", bare.out);
    const author = await verify(root, ["up", "--port", "3000"]);
    t.expect(author.code === 1 && /port 3000 is the author's/.test(author.out), "up --port 3000 is refused", author.out);
    for (const bad of ["0", "03100", "70000", "1.5"]) {
      const r = await verify(root, ["up", "--port", bad]);
      t.expect(r.code === 1 && /--port needs an integer 1-65535/.test(r.out), `up --port ${bad} is refused`, r.out);
    }
    const busy = await hold(0);
    const port = busy.address().port;
    const t0 = Date.now();
    const r = await verify(root, ["up", "--port", String(port)]);
    busy.close();
    t.expect(r.code === 1 && /is in use/.test(r.out), `up --port ${port} with the port held is refused`, r.out);
    t.expect(Date.now() - t0 < 5000, "the busy-port refusal comes before any clone");
    t.expect(states(root).length === 0, "no refusal makes an instance");
  },

  async "pid-reuse"(t, root) {
    // Orphaned at once, so launchd reaps it when it stops; a child of this blocked script would linger as a zombie.
    const pid = await spawnOrphanSleeper(root, "sleeper");
    try {
      plantState(root, "check-reused", { procs: { step: null, build: null, chrome: null, next: { pid, started: "Mon Jan 1 00:00:00 2001" } } });
      const ls = await verify(root, ["ls"]);
      t.expect(/check-reused\s.*next down/.test(ls.out), "ls shows a pid with another start time as down", ls.out);
      const r = await verify(root, ["down", "--run", "check-reused"]);
      t.expect(r.code === 0, `down of the reused-pid instance exits 0 (got ${r.code})`, r.out);
      t.expect(!/^stopped /m.test(r.out) && new RegExp(`not signalled .*next pid ${pid}`).test(r.out), "down names the reused pid as not signalled instead of printing stopped", r.out);
      t.expect(alive(pid), "down never signals a pid whose start time differs from the saved one");
      plantState(root, "check-owned", { procs: { step: null, build: null, chrome: null, next: { pid, started: procStart(pid) } } });
      const owned = await verify(root, ["down", "--run", "check-owned"]);
      t.expect(owned.code === 0, `down of the matching-pid instance exits 0 (got ${owned.code})`, owned.out);
      await until("the sleeper to stop", () => !alive(pid), waitMs(15000)).catch(() => {});
      t.expect(!alive(pid), "down stops a pid whose start time matches");
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  },

  async "lock-holder"(t, root) {
    // An orphan that ignores SIGTERM, so only down's SIGKILL fallback can end it.
    const holder = await spawnOrphanSleeper(root, "holder", { ignoreTerm: true, seconds: 300 });
    try {
      const fake = (id, started, extra = {}) => {
        const s = plantState(root, id, { mode: "prod", ...extra });
        fs.writeFileSync(path.join(s.scratch, "busy.lock"), JSON.stringify({ pid: holder, started, command: "up" }));
        return s;
      };
      const stale = fake("check-stale-holder", "Mon Jan 1 00:00:00 2001");
      const ls = await verify(root, ["ls"]);
      t.expect(/check-stale-holder\s.*up did not finish/.test(ls.out), "ls does not take a holder with another start time for a live up", ls.out);
      const t0 = Date.now();
      const r = await verify(root, ["down", "--run", stale.id]);
      t.expect(r.code === 0 && !/stopping the/.test(r.out), "down does not signal a lock holder whose start time differs", r.out);
      t.expect(!/^stopped /m.test(r.out) && new RegExp(`not signalled .*lock holder pid ${holder}`).test(r.out), "down names the stale lock holder pid as not signalled instead of printing stopped", r.out);
      t.expect(alive(holder) && Date.now() - t0 < 10000, "the unrelated process lives, and down did not wait for it");
      const noStart = fake("check-nostart-holder", null, { ready: true });
      const syncRefused = await verify(root, ["sync", "--run", noStart.id]);
      t.expect(syncRefused.code === 1 && new RegExp(`another \`up\` \\(pid ${holder}\\) is working`).test(syncRefused.out), "takeLock refuses a live holder with no saved start time", syncRefused.out);
      const rmNoStart = await verify(root, ["down", "--run", noStart.id]);
      t.expect(rmNoStart.code === 0 && alive(holder), "down cleans the no-start-time holder state without signalling the holder", rmNoStart.out);
      t.expect(!/^stopped /m.test(rmNoStart.out) && new RegExp(`not signalled .*lock holder pid ${holder}`).test(rmNoStart.out), "down names the no-start-time lock holder pid as not signalled instead of printing stopped", rmNoStart.out);
      const live = fake("check-live-holder", procStart(holder));
      const ls2 = await verify(root, ["ls"]);
      t.expect(/check-live-holder\s.*starting/.test(ls2.out), "ls shows an instance whose up still holds the lock as starting", ls2.out);
      const doc = await verify(root, ["doctor", "--run", live.id]);
      t.expect(doc.code === 1 && /is still starting \(`up`, pid \d+\)/.test(doc.out), "doctor says the instance is still starting", doc.out);
      const t1 = Date.now();
      const d = await verify(root, ["down", "--run", live.id]);
      const took = (Date.now() - t1) / 1000;
      t.note(`down took ${took.toFixed(0)} s with a holder that ignores SIGTERM`);
      t.expect(d.code === 0 && /stopping the `up` \(pid \d+\)/.test(d.out), "down stops the lock holder first", d.out);
      t.expect(!alive(holder) && took >= 55, "a holder that ignores SIGTERM is ended by SIGKILL after the wait");
    } finally {
      if (alive(holder)) process.kill(holder, "SIGKILL");
    }
  },

  async "research-chrome-down"(t, root) {
    // A planted instance with a fake research Chrome stands for one whose server already stopped, as after a crash.
    const fake = path.join(REPO, "manuscript/src/lib/browser/fixtures/fake-chrome.mjs");
    const launched = [];
    let reused = null, exiting = null;
    const plant = async (id, chrome) => {
      const profile = path.join(root, id, "research-profile");
      fs.mkdirSync(profile, { recursive: true });
      const real = fs.realpathSync(profile);
      let record = chrome;
      if (!record) {
        const child = spawn(fake, ["--remote-debugging-pipe", `--user-data-dir=${real}`], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
        launched.push(child);
        await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
        record = { pid: child.pid, started: procStart(child.pid) };
      }
      fs.writeFileSync(path.join(real, ".manuscript-browser.json"), JSON.stringify({ engine: randomUUID(), profile: real, owner: { pid: process.pid, started: procStart(process.pid) }, chrome: record }));
      return { s: plantState(root, id, { researchProfile: profile }), pid: record.pid };
    };
    try {
      const stopped = await plant("check-research-stopped");
      const r = await verify(root, ["down", "--run", stopped.s.id]);
      t.expect(r.code === 0 && r.out.includes(`research Chrome ${stopped.pid} stopped`), "down stops the recorded research Chrome by its PID", r.out);
      t.expect(!alive(stopped.pid) && !fs.existsSync(stopped.s.scratch), "the research Chrome is gone and the scratch removed after down", r.out);

      const survivor = await plant("check-research-survivor");
      const preload = path.join(root, "unkillable.mjs");
      fs.writeFileSync(preload, "const target = Number(process.env.VERIFY_CHECK_UNKILLABLE);\nconst kill = process.kill.bind(process);\nprocess.kill = (pid, signal) => (pid === target && signal !== 0 ? true : kill(pid, signal));\n");
      const held = await verify(root, ["down", "--run", survivor.s.id], { extra: { NODE_OPTIONS: `--import=${pathToFileURL(preload).href}`, VERIFY_CHECK_UNKILLABLE: String(survivor.pid) } });
      t.expect(held.code === 1 && held.out.includes(`The recorded research Chrome ${survivor.pid} did not stop.`), "down fails when the research Chrome survives SIGTERM and SIGKILL", held.out);
      t.expect(alive(survivor.pid) && fs.existsSync(survivor.s.scratch), "the scratch of the surviving Chrome stays for another down");
      const again = await verify(root, ["down", "--run", survivor.s.id]);
      t.expect(again.code === 0 && !alive(survivor.pid) && !fs.existsSync(survivor.s.scratch), "a second down stops the Chrome and removes the scratch", again.out);

      reused = await spawnOrphanSleeper(root, "reused");
      const taken = await plant("check-research-reused", { pid: reused, started: "Mon Jan  1 00:00:00 2001" });
      const left = await verify(root, ["down", "--run", taken.s.id]);
      t.expect(left.code === 0 && left.out.includes(`research Chrome ${reused} was not running`), "down passes over a research Chrome PID that another process took since", left.out);
      t.expect(alive(reused), "down never signals the process that took the PID");

      // An exiting Chrome keeps its PID and start time but hides its flags; a sleeper recorded with its own start time and no Chrome flags stands for one.
      exiting = await spawnOrphanSleeper(root, "exiting");
      const hidden = await plant("check-research-exiting", { pid: exiting, started: procStart(exiting) });
      const stays = await verify(root, ["down", "--run", hidden.s.id]);
      t.expect(stays.code === 1 && stays.out.includes(`research Chrome ${exiting} did not stop; the scratch stays at ${hidden.s.scratch}`), "down fails while the recorded PID and start time still run", stays.out);
      t.expect(alive(exiting) && fs.existsSync(hidden.s.scratch), "down never signals a process without the research Chrome's flags, and keeps the scratch");
      process.kill(exiting, "SIGKILL");
      await until("the exiting process to end", () => !alive(exiting), waitMs(10000));
      const ended = await verify(root, ["down", "--run", hidden.s.id]);
      t.expect(ended.code === 0 && !fs.existsSync(hidden.s.scratch), "a second down after that process ends removes the scratch", ended.out);
    } finally {
      for (const child of launched) if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      if (reused && alive(reused)) process.kill(reused, "SIGKILL");
      if (exiting && alive(exiting)) process.kill(exiting, "SIGKILL");
      fs.rmSync(path.join(root, "unkillable.mjs"), { force: true });
    }
  },

  async "dev-up"(t, root) {
    const r = await verify(root, ["up"]);
    t.expect(r.code === 0 && /dev server/.test(r.out), `up (dev) exits 0 (got ${r.code})`, r.out);
    const s = track(t, state(root, runId(r.out)));
    const doc = await verify(root, ["doctor"]);
    t.expect(doc.code === 0, `doctor without --run is healthy (got ${doc.code})`, doc.out);
    await expectDown(t, root, [], s);
  },

  async "signals-during-up-build"(t, root) {
    for (const [sig, code] of [
      ["SIGINT", 130],
      ["SIGTERM", 143],
      ["SIGHUP", 129],
    ]) {
      t.note(`--- ${sig}`);
      await interruptBuild(t, root, sig, code);
    }
  },

  async "double-signal-during-up-build"(t, root) {
    const p = start(root, ["up", "--prod"]);
    const s = await waitFor(t, root, "the build to start", (x) => x.procs?.build);
    await sleep(2000);
    p.child.kill("SIGTERM");
    await sleep(50);
    p.child.kill("SIGTERM");
    const r = await within(p.exited, 60000);
    t.expect(!!r && r.code === 143, `a second SIGTERM does not cut the cleanup short (got ${r?.code ?? "no exit"})`, r?.out);
    expectClean(t, s, "two SIGTERMs");
    t.expect(state(root, s.id)?.procs.build === null, "the state was saved after the cleanup");
    await expectDown(t, root, [], s);
  },

  async "ctrl-c-during-copy"(t, root) {
    const p = start(root, ["up", "--prod"], { ownGroup: true });
    const s = await waitFor(t, root, "the node_modules copy", (x) => x.procs?.step?.what?.startsWith("copy"), 120000);
    const t0 = Date.now();
    process.kill(-p.child.pid, "SIGINT");
    const r = await within(p.exited, 30000);
    const took = (Date.now() - t0) / 1000;
    t.note(`exit ${took.toFixed(1)} s after the Ctrl-C`);
    t.expect(!!r && r.code === 130, `up exits 130 on a Ctrl-C to its group (got ${r?.code ?? "no exit"})`, r?.out);
    t.expect(took < 15, `the Ctrl-C is acted on at once, not after the copy (${took.toFixed(1)} s)`);
    t.expect(!fs.existsSync(path.join(s.clone, "manuscript/node_modules/node_modules")), "no plain-copy fallback nests node_modules");
    expectClean(t, s, "the Ctrl-C");
    await expectDown(t, root, [], s);
  },

  async "kill-during-copy"(t, root) {
    const p = start(root, ["up", "--prod"]);
    const s = await waitFor(t, root, "the node_modules copy", (x) => x.procs?.step?.what?.startsWith("copy"), 120000);
    p.child.kill("SIGKILL");
    await p.exited;
    t.note(`the copy group ${s.procs.step.pid} is ${groupAlive(s.procs.step.pid) ? "still running" : "already done"} after SIGKILL`);
    await expectDown(t, root, [], s);
  },

  async "kill-during-up-build"(t, root) {
    const p = start(root, ["up", "--prod"]);
    const s = await waitFor(t, root, "the build to start", (x) => x.procs?.build);
    await sleep(2000);
    p.child.kill("SIGKILL");
    await p.exited;
    t.expect(groupAlive(s.procs.build.pid), "after SIGKILL the build group is left, as no handler can run");
    await expectDown(t, root, [], s);
  },

  async "down-during-up-build"(t, root) {
    const p = start(root, ["up", "--prod"]);
    const s = await waitFor(t, root, "the build to start", (x) => x.procs?.build);
    await sleep(2000);
    await expectDown(t, root, ["--run", s.id], s);
    const r = await within(p.exited, 30000);
    t.expect(!!r && r.code === 143, `down stops the up that is still working, which exits 143 (got ${r?.code ?? "no exit"})`, r?.out);
    t.expect(/removed by `down`/.test(r?.out ?? ""), "the up says down removed the instance", r?.out);
    t.expect(!fs.existsSync(s.scratch), "the up does not write the removed scratch again");
  },

  async "build-timeout"(t, root) {
    t.expect(buildTimeoutSeconds("999999") === 86400 && buildTimeoutSeconds("abc") === 300 && buildTimeoutSeconds("120") === 120, "buildTimeoutSeconds caps at 86400, defaults invalid to 300 and keeps valid values");
    const lsQuiet = await verify(root, ["ls"], { extra: { VERIFY_BUILD_TIMEOUT: "abc" } });
    t.expect(lsQuiet.code === 0 && !/warn: VERIFY_BUILD_TIMEOUT/.test(lsQuiet.out), "VERIFY_BUILD_TIMEOUT=abc does not warn on ls", lsQuiet.out);
    const bad = start(root, ["up", "--prod"], { extra: { VERIFY_BUILD_TIMEOUT: "abc" } });
    const b = await waitFor(t, root, "the build to start", (x) => x.procs?.build);
    await sleep(3000);
    t.expect(groupAlive(b.procs.build.pid), "VERIFY_BUILD_TIMEOUT=abc falls back to the default instead of timing out at once");
    t.expect(/warn: VERIFY_BUILD_TIMEOUT=abc is not a positive number/.test(bad.output()), "VERIFY_BUILD_TIMEOUT=abc prints a warning in up", bad.output());
    bad.child.kill("SIGTERM");
    await bad.exited;
    await expectDown(t, root, ["--run", b.id], b);
    const huge = start(root, ["up", "--prod"], { extra: { VERIFY_BUILD_TIMEOUT: "999999" } });
    const h = await waitFor(t, root, "the huge-timeout build to start", (x) => x.procs?.build);
    await sleep(1000);
    t.expect(/warn: VERIFY_BUILD_TIMEOUT=999999 is above 86400 s; using 86400 s/.test(huge.output()), "VERIFY_BUILD_TIMEOUT above 86400 warns and caps at 86400 s in up", huge.output());
    huge.child.kill("SIGTERM");
    await huge.exited;
    await expectDown(t, root, ["--run", h.id], h);
    const r = await verify(root, ["up", "--prod"], { extra: { VERIFY_BUILD_TIMEOUT: "1" } });
    t.expect(r.code === 1 && /did not finish in 1 s/.test(r.out), "a build that runs past VERIFY_BUILD_TIMEOUT fails with its own message", r.out);
    const s = track(t, states(root)[0]);
    expectClean(t, s, "the timeout");
    await expectDown(t, root, [], s);
    const prod = await upProd(t, root);
    const syncWarn = await verify(root, ["sync", "--run", prod.id], { extra: { VERIFY_BUILD_TIMEOUT: "999999" } });
    t.expect(syncWarn.code === 0 && /warn: VERIFY_BUILD_TIMEOUT=999999 is above 86400 s; using 86400 s/.test(syncWarn.out), "sync on a --prod instance warns and caps VERIFY_BUILD_TIMEOUT at 86400 s", syncWarn.out);
    track(t, state(root, prod.id));
    await expectDown(t, root, ["--run", prod.id], prod);
  },

  async "failed-sync-then-down"(t, root) {
    const s = await upProd(t, root);
    plantBrokenPage(s.clone);
    const r = await verify(root, ["sync", "--run", s.id]);
    t.expect(r.code === 1, `sync with a broken page exits 1 (got ${r.code})`, r.out);
    t.expect(/the instance is down: fix the cause shown above and run `verify\.mjs sync/.test(r.out), "sync says the instance is down and what to do", r.out);
    const after = state(root, s.id);
    t.expect(after.procs.next === null && after.procs.build === null && after.buildId === null, "the state names no server and no build");
    t.expect(!groupAlive(s.procs.next.pid), "the old server is gone");
    const doc = await verify(root, ["doctor", "--run", s.id]);
    t.expect(doc.code === 1, `doctor exits 1 on the down instance (got ${doc.code})`, doc.out);
    const ls = await verify(root, ["ls"]);
    t.expect(new RegExp(`${s.id}\\s.*next none`).test(ls.out), "ls shows the instance with no server", ls.out);
    await expectDown(t, root, [], s);
  },

  async "term-during-sync-build"(t, root) {
    const s = await upProd(t, root);
    const p = start(root, ["sync", "--run", s.id]);
    const build = (await waitFor(t, root, "the sync build to start", (x) => x.id === s.id && x.procs.build, 120000)).procs.build;
    await sleep(2000);
    p.child.kill("SIGTERM");
    const r = await within(p.exited, 60000);
    t.expect(!!r && r.code === 143, `sync exits 143 on SIGTERM (got ${r?.code ?? "no exit"})`, r?.out);
    t.expect(/the instance is down: run `verify\.mjs sync/.test(r?.out ?? ""), "sync says the instance is down and what to do", r?.out);
    t.expect(!groupAlive(build.pid), "no process of the sync build survives SIGTERM");
    const after = state(root, s.id);
    t.expect(after.procs.next === null && after.procs.build === null, "the state names no server and no build");
    t.expect((await verify(root, ["doctor", "--run", s.id])).code === 1, "doctor exits 1 while the instance is down");
    const again = await verify(root, ["sync", "--run", s.id]);
    t.expect(again.code === 0, `a second sync brings the instance back (got ${again.code})`, again.out);
    track(t, state(root, s.id));
    const doc = await verify(root, ["doctor", "--run", s.id]);
    t.expect(doc.code === 0, `doctor is healthy after the second sync (got ${doc.code})`, doc.out);
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "kill-during-sync-build-then-sync"(t, root) {
    const s = await upProd(t, root);
    const p = start(root, ["sync", "--run", s.id]);
    const orphan = (await waitFor(t, root, "the sync build to start", (x) => x.id === s.id && x.procs.build, 120000)).procs.build;
    await sleep(2000);
    p.child.kill("SIGKILL");
    await p.exited;
    t.expect(groupAlive(orphan.pid), "after SIGKILL the sync build is left running");
    const r = await verify(root, ["sync", "--run", s.id]);
    t.expect(r.code === 0, `the next sync recovers (got ${r.code})`, r.out);
    t.expect(/stopping next build \d+, which an earlier command left running/.test(r.out), "the next sync stops the orphaned build first", r.out);
    t.expect(!groupAlive(orphan.pid), "the orphaned build is gone");
    track(t, state(root, s.id));
    t.expect((await verify(root, ["doctor", "--run", s.id])).code === 0, "doctor is healthy after the recovery");
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "concurrent-sync"(t, root) {
    const s = await upProd(t, root);
    const a = start(root, ["sync", "--run", s.id]);
    await sleep(300);
    const b = start(root, ["sync", "--run", s.id]);
    const [ra, rb] = await Promise.all([a.exited, b.exited]);
    t.expect(ra.code === 0, `the first sync finishes (got ${ra.code})`, ra.out);
    t.expect(rb.code === 1 && /another `sync` \(pid \d+\) is working/.test(rb.out), "the second sync is refused while the first runs", rb.out);
    track(t, state(root, s.id));
    t.expect((await verify(root, ["doctor", "--run", s.id])).code === 0, "doctor is healthy after both");
    t.expect(!fs.existsSync(path.join(s.scratch, "busy.lock")), "the lock is released");
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "sync-port-taken"(t, root) {
    const s = await upProd(t, root);
    const p = start(root, ["sync", "--run", s.id]);
    await until("the old server to stop", () => state(root, s.id)?.procs.next === null, 120000);
    const dummy = await hold(s.port);
    const r = await within(p.exited, 180000);
    t.expect(!!r && r.code === 0, `sync finishes although its port was taken (got ${r?.code ?? "no exit"})`, r?.out);
    const after = track(t, state(root, s.id));
    t.expect(after.port !== s.port && after.url === `http://127.0.0.1:${after.port}`, `the instance moved to a new port (${s.port} to ${after.port})`);
    t.expect((r?.out ?? "").includes(`port ${s.port} was taken during the build, so the instance moved to ${after.url}`), "sync prints the new address", r?.out);
    const doc = await verify(root, ["doctor", "--run", s.id]);
    t.expect(doc.code === 0, `doctor is healthy on the new port (got ${doc.code})`, doc.out);
    const open = await verify(root, ["open", "/", "--run", s.id]);
    t.expect(open.code === 0 && open.out.includes(`opened ${after.url}/`), "open uses the new port", open.out);
    const board = await verify(root, ["board", "--run", s.id, "--", "get", "--json"]);
    t.expect(board.code === 0, `board talks to the new port (got ${board.code})`, board.out);
    t.expect(dummy.hits === 0, `nothing talked to the server that took the old port (${dummy.hits} connections)`);
    dummy.close();
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "foreign-server-refused"(t, root) {
    const s = await upProd(t, root);
    plantBrokenPage(s.clone);
    t.expect((await verify(root, ["sync", "--run", s.id])).code === 1, "a failed sync leaves the instance down");
    const dummy = await hold(s.port);
    const open = await verify(root, ["open", "/", "--run", s.id]);
    t.expect(open.code === 1 && /has no server of its own/.test(open.out), "open refuses a server that is not the instance's own", open.out);
    const board = await verify(root, ["board", "--run", s.id, "--", "get", "--json"]);
    t.expect(board.code === 1 && /has no server of its own/.test(board.out), "board refuses it too", board.out);
    t.expect(dummy.hits === 0, `nothing talked to the foreign server (${dummy.hits} connections)`);
    dummy.close();
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "frozen-chrome-sync"(t, root) {
    const s = await upProd(t, root);
    process.kill(-s.procs.chrome.pid, "SIGSTOP");
    let r;
    const t0 = Date.now();
    try {
      r = await verify(root, ["sync", "--run", s.id], { timeout: 180000 });
    } finally {
      process.kill(-s.procs.chrome.pid, "SIGCONT");
    }
    const took = (Date.now() - t0) / 1000;
    t.note(`sync with a frozen Chrome took ${took.toFixed(1)} s`);
    t.expect(r.code === 0, `sync finishes with a frozen Chrome (got ${r.code}${r.signal ? `, ${r.signal}` : ""})`, r.out);
    t.expect(/was not parked/.test(r.out), "sync warns that it could not park the page", r.out);
    t.expect(took < 120, `sync does not hang on the frozen Chrome (${took.toFixed(1)} s)`);
    track(t, state(root, s.id));
    const doc = await verify(root, ["doctor", "--run", s.id]);
    t.expect(doc.code === 0 && /runs the repo's current app code/.test(doc.out), "doctor is healthy and current after Chrome resumes", doc.out);
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "doctor-half-started"(t, root) {
    const p = start(root, ["up", "--prod"]);
    const s = await waitFor(t, root, "the clone step", (x) => x.procs?.step, 60000);
    p.child.kill("SIGKILL");
    await p.exited;
    const doc = await verify(root, ["doctor", "--run", s.id]);
    t.expect(doc.code === 1 && /never finished its `up`/.test(doc.out) && !/usage|lsof/i.test(doc.out), "doctor on a half-started instance says it never came up", doc.out);
    await expectDown(t, root, [], s);
  },

  async "interrupted-down"(t, root) {
    const s = await upProd(t, root);
    const d = start(root, ["down", "--run", s.id]);
    await until("down to mark the scratch", () => fs.existsSync(path.join(s.scratch, "removing")), 30000);
    d.child.kill("SIGINT");
    const r = await within(d.exited, 30000);
    t.expect(!!r && r.code === 130 && /`down` was interrupted; run `verify\.mjs down --run/.test(r.out), "an interrupted down says to run down again", r?.out);
    const sync = await verify(root, ["sync", "--run", s.id]);
    t.expect(sync.code === 1 && /is being removed/.test(sync.out), "sync refuses an instance whose down was interrupted", sync.out);
    const open = await verify(root, ["open", "/", "--run", s.id]);
    t.expect(open.code === 1 && /is being removed/.test(open.out), "open refuses it too", open.out);
    const ls = await verify(root, ["ls"]);
    t.expect(new RegExp(`${s.id}\\s.*being removed`).test(ls.out), "ls shows it as being removed", ls.out);
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "down-during-sync"(t, root) {
    const s = await upProd(t, root);
    const p = start(root, ["sync", "--run", s.id]);
    await waitFor(t, root, "the sync build to start", (x) => x.id === s.id && x.procs.build, 120000);
    await expectDown(t, root, ["--run", s.id], s);
    const r = await within(p.exited, 30000);
    t.expect(!!r && r.code === 143 && /removed by `down`/.test(r.out), "down stops the sync, which says down removed the instance", r?.out);
  },

  async "stale-lock-race"(t, root) {
    const s = await upProd(t, root);
    const killed = start(root, ["sync", "--run", s.id]);
    const orphan = (await waitFor(t, root, "the sync build to start", (x) => x.id === s.id && x.procs.build, 120000)).procs.build;
    killed.child.kill("SIGKILL");
    await killed.exited;
    t.expect(fs.existsSync(path.join(s.scratch, "busy.lock")), "the killed sync left its lock");
    const racers = [0, 1, 2].map(() => start(root, ["sync", "--run", s.id]));
    const results = await Promise.all(racers.map((p) => p.exited));
    const won = results.filter((r) => r.code === 0).length;
    const refused = results.filter((r) => r.code === 1 && /(?:another `sync` \(pid \d+\) is working|another command is taking the lock)/.test(r.out)).length;
    t.expect(won === 1 && refused === 2, `exactly one of three racing syncs takes over the stale lock (${won} won, ${refused} refused)`, results.map((r) => r.out).join("\n---\n"));
    t.expect(!groupAlive(orphan.pid), "the build the killed sync left is gone");
    track(t, state(root, s.id));
    t.expect((await verify(root, ["doctor", "--run", s.id])).code === 0, "doctor is healthy after the race");
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "epipe-up"(t, root) {
    const child = spawn(process.execPath, [VERIFY, "up", "--prod"], { env: env(root), stdio: ["ignore", "pipe", "pipe"] });
    children.add(child);
    child.stdout.once("data", () => child.stdout.destroy());
    child.stderr.resume();
    const code = await new Promise((resolve) => child.on("exit", (c) => (children.delete(child), resolve(c))));
    const s = track(t, states(root)[0]);
    t.expect(code === 0, `up finishes although its reader closed stdout (got ${code})`);
    t.expect(s?.ready === true, "the instance is marked ready");
    t.expect((await verify(root, ["doctor", "--run", s.id])).code === 0, "doctor is healthy");
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "kill-after-chrome"(t, root) {
    const p = start(root, ["up", "--prod"]);
    const s = await waitFor(t, root, "Chrome to start", (x) => x.procs?.chrome && !x.ready, 180000);
    p.child.kill("SIGKILL");
    await p.exited;
    const ls = await verify(root, ["ls"]);
    t.expect(new RegExp(`${s.id}\\s.*up did not finish`).test(ls.out), "ls says up did not finish", ls.out);
    for (const args of [["doctor"], ["sync"], ["open", "/"]]) {
      const r = await verify(root, [...args, "--run", s.id]);
      t.expect(r.code === 1 && /never finished its `up`/.test(r.out), `${args[0]} refuses the half-started instance`, r.out);
    }
    await expectDown(t, root, [], s);
  },

  async "tz-down"(t, root) {
    const pid = await spawnOrphanSleeper(root, "tz");
    try {
      const id = "check-tz";
      plantState(root, id, { procs: { step: null, build: null, chrome: null, next: { pid, started: procStart(pid) } } });
      const ls = await verify(root, ["ls"], { extra: { TZ: "Asia/Tokyo" } });
      t.expect(/check-tz\s.*next up/.test(ls.out), "ls under another TZ still sees the live process as up", ls.out);
      const d = await verify(root, ["down", "--run", id], { extra: { TZ: "America/New_York" } });
      t.expect(d.code === 0 && /^stopped check-tz/m.test(d.out), "down under another TZ stops the instance", d.out);
      await until("the sleeper to stop", () => !alive(pid), waitMs(15000)).catch(() => {});
      t.expect(!alive(pid), "the process is actually stopped under another TZ");
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  },

  async "spawned-at-fallback"(t, root) {
    const pid = await spawnOrphanSleeper(root, "spawned");
    try {
      const startedAt = Date.parse(procStart(pid) + " UTC");
      plantState(root, "check-spawn-old", { procs: { step: null, build: null, chrome: null, next: { pid, spawnedAt: startedAt - 60000 } } });
      const old = await verify(root, ["down", "--run", "check-spawn-old"], { extra: { TZ: "Asia/Tokyo" } });
      t.expect(old.code === 0 && !/^stopped /m.test(old.out) && new RegExp(`not signalled .*next pid ${pid}`).test(old.out), "down under Asia/Tokyo skips a no-started pid whose spawnedAt is 60 s old", old.out);
      t.expect(alive(pid), "the sleeper lives when spawnedAt is 60 s old");
      plantState(root, "check-spawn-now", { procs: { step: null, build: null, chrome: null, next: { pid, spawnedAt: startedAt } } });
      const now = await verify(root, ["down", "--run", "check-spawn-now"], { extra: { TZ: "Asia/Tokyo" } });
      t.expect(now.code === 0 && /^stopped check-spawn-now/m.test(now.out), "down under Asia/Tokyo stops a no-started pid whose spawnedAt matches procStart", now.out);
      await until("the sleeper to stop", () => !alive(pid), waitMs(15000)).catch(() => {});
      t.expect(!alive(pid), "the sleeper is stopped when spawnedAt is within 3 s");
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  },

  async "find-run-selection"(t, root) {
    const p1 = await spawnOrphanSleeper(root, "sel1");
    const p2 = await spawnOrphanSleeper(root, "sel2");
    try {
      const foreign = plantState(root, "check-foreign", { source: "/tmp/other-checkout", procs: { step: null, build: null, chrome: null, next: { pid: p2, started: procStart(p2) } } });
      const live1 = plantState(root, "check-mine-live1", { procs: { step: null, build: null, chrome: null, next: { pid: p1, started: procStart(p1) } } });
      const dead = plantState(root, "check-mine-dead", { procs: { step: null, build: null, chrome: null, next: { pid: 99999, started: "Mon Jan 1 00:00:00 2001" } } });
      const d1 = await verify(root, ["down"]);
      t.expect(d1.code === 0 && d1.out.includes(live1.id), "down with no --run picks the live instance of this checkout", d1.out);
      await until("p1 to stop", () => !alive(p1), waitMs(15000)).catch(() => {});
      t.expect(!alive(p1) && fs.existsSync(foreign.scratch) && alive(p2), "down stopped our live instance and never touched the foreign one");
      const p3 = await spawnOrphanSleeper(root, "sel3");
      try {
        plantState(root, "check-mine-a", { procs: { step: null, build: null, chrome: null, next: { pid: p2, started: procStart(p2) } } });
        plantState(root, "check-mine-b", { procs: { step: null, build: null, chrome: null, next: { pid: p3, started: procStart(p3) } } });
        const two = await verify(root, ["down"]);
        t.expect(two.code === 1 && /2 live instances from this checkout/.test(two.out), "down with no --run refuses when two live instances of this checkout exist", two.out);
        t.expect(fs.existsSync(foreign.scratch) && alive(p2) && alive(p3), "refusing on two live leaves all instances untouched");
        for (const id of [dead.id, "check-mine-a", "check-mine-b"]) fs.rmSync(path.join(root, id), { recursive: true, force: true });
        const none = await verify(root, ["down"]);
        t.expect(none.code === 1 && /no instance started from/.test(none.out), "down with no --run fails when only a foreign instance exists", none.out);
        t.expect(fs.existsSync(foreign.scratch) && alive(p2), "foreign instance is still untouched when none of ours exist");
      } finally {
        if (alive(p3)) process.kill(p3, "SIGKILL");
      }
      fs.rmSync(foreign.scratch, { recursive: true, force: true });
    } finally {
      for (const pid of [p1, p2]) if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  },

  async "old-format-state"(t, root) {
    const id = "check-old-format";
    const dir = path.join(root, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "state.json"), JSON.stringify({ id, source: REPO, scratch: dir, nextPid: 99998, chromePid: 99999, url: "http://127.0.0.1:3100" }));
    const ls = await verify(root, ["ls"]);
    t.expect(/check-old-format\s.*started by an older verify\.mjs/.test(ls.out), "ls flags an old-format state", ls.out);
    for (const cmd of ["down", "logs"]) {
      const r = await verify(root, [cmd, "--run", id]);
      t.expect(
        r.code === 1 &&
          /nextPid 99998/.test(r.out) &&
          /chromePid 99999/.test(r.out) &&
          r.out.includes("  ps -o pid,lstart,command -p 99998\n  kill -- -99998") &&
          r.out.includes("  ps -o pid,lstart,command -p 99999\n  kill -- -99999") &&
          r.out.includes(`rm -rf '${dir}'`) &&
          !/&&/.test(r.out),
        `${cmd} refuses old-format state with both ps/kill pairs and single-quoted rm`,
        r.out,
      );
    }
    const hostileId = "check-old-hostile";
    const hostileDir = path.join(root, hostileId);
    fs.mkdirSync(hostileDir, { recursive: true });
    const evilScratch = "/tmp/x y $(id); touch /tmp/bad'dir";
    fs.writeFileSync(path.join(hostileDir, "state.json"), JSON.stringify({ id: hostileId, source: REPO, scratch: evilScratch, nextPid: 1, chromePid: "1; echo hi" }));
    const hostile = await verify(root, ["down", "--run", hostileId]);
    t.expect(
      hostile.code === 1 &&
        !hostile.out.includes("kill -- -1") &&
        !hostile.out.includes("1; echo hi") &&
        hostile.out.includes("rm -rf '/tmp/x y $(id); touch /tmp/bad'\\''dir'"),
      "old-format refusal rejects pid 1 and non-integer pids and single-quotes space/$(...)/quote scratch paths",
      hostile.out,
    );
    const nlId = "check-old-newline";
    const nlDir = path.join(root, nlId);
    fs.mkdirSync(nlDir, { recursive: true });
    fs.writeFileSync(path.join(nlDir, "state.json"), JSON.stringify({ id: nlId, source: REPO, scratch: "/tmp/x\nrm -rf /", nextPid: 1 }));
    const nl = await verify(root, ["down", "--run", nlId]);
    t.expect(
      nl.code === 1 && !nl.out.includes("kill -- -1") && !nl.out.includes("rm -rf") && /control, format or line-separator characters/.test(nl.out),
      "old-format refusal does not print a scratch path containing a newline",
      nl.out,
    );
    const badPidCases = [
      ["check-old-zero-neg", { nextPid: 0, chromePid: -5 }],
      ["check-old-float-huge", { nextPid: 1.5, chromePid: 1e21 }],
      ["check-old-unsafe-str", { nextPid: 2 ** 53, chromePid: "7" }],
    ];
    const extraDirs = [];
    for (const [caseId, pids] of badPidCases) {
      const caseDir = path.join(root, caseId);
      extraDirs.push(caseDir);
      fs.mkdirSync(caseDir, { recursive: true });
      fs.writeFileSync(path.join(caseDir, "state.json"), JSON.stringify({ id: caseId, source: REPO, scratch: caseDir, ...pids }));
      const res = await verify(root, ["down", "--run", caseId]);
      t.expect(
        res.code === 1 &&
          /started by an older verify\.mjs/.test(res.out) &&
          res.out.includes(`rm -rf '${caseDir}'`) &&
          !res.out.includes("kill --") &&
          !res.out.includes("ps -o pid,lstart,command -p"),
        `old-format refusal rejects invalid pids (${JSON.stringify(pids)})`,
        res.out,
      );
    }
    for (const [label, ch] of [
      ["C1 CSI U+009B", "\u009b"],
      ["bidi override U+202E", "\u202e"],
      ["line separator U+2028", "\u2028"],
      ["paragraph separator U+2029", "\u2029"],
    ]) {
      const caseId = `check-old-${label.split(" ").pop().toLowerCase()}`;
      const caseDir = path.join(root, caseId);
      extraDirs.push(caseDir);
      fs.mkdirSync(caseDir, { recursive: true });
      fs.writeFileSync(path.join(caseDir, "state.json"), JSON.stringify({ id: caseId, source: REPO, scratch: `/tmp/x${ch}y`, nextPid: 99998 }));
      const res = await verify(root, ["down", "--run", caseId]);
      t.expect(res.code === 1 && !res.out.includes("rm -rf") && /control, format or line-separator characters/.test(res.out), `old-format refusal blocks ${label}`, res.out);
    }
    const blockedCategory = /^[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]$/u;
    let blockedCount = 0;
    let allowedCount = 0;
    let missedBlocked = null;
    let missedAllowed = null;
    for (let cp = 0; cp <= 0x10ffff; cp++) {
      const ch = String.fromCodePoint(cp);
      const shouldBlock = blockedCategory.test(ch);
      const hasRm = oldFormatMessage({ id: "sweep", scratch: `/tmp/a${ch}b` }).includes("rm -rf");
      if (shouldBlock) {
        blockedCount++;
        if (hasRm && missedBlocked === null) missedBlocked = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      } else {
        allowedCount++;
        if (!hasRm && missedAllowed === null) missedAllowed = `U+${cp.toString(16).toUpperCase().padStart(4, "0")}`;
      }
    }
    t.expect(
      blockedCount > 0 && missedBlocked === null,
      missedBlocked ? `oldFormatMessage missed blocked ${missedBlocked}` : `oldFormatMessage blocks all ${blockedCount} code points in Cc/Cf/Cs/Co/Cn/Zl/Zp`,
    );
    t.expect(
      allowedCount > 0 && missedAllowed === null,
      missedAllowed ? `oldFormatMessage rejected allowed ${missedAllowed}` : `oldFormatMessage allows all ${allowedCount} code points outside Cc/Cf/Cs/Co/Cn/Zl/Zp`,
    );
    for (const d of [dir, hostileDir, nlDir, ...extraDirs]) fs.rmSync(d, { recursive: true, force: true });
  },

  async "symlink-entry"(t, root) {
    fs.mkdirSync(root, { recursive: true });
    const link = path.join(root, "verify-link.mjs");
    fs.symlinkSync(VERIFY, link);
    try {
      const r = await verify(root, ["ls"], { script: link });
      t.expect(r.code === 0, `ls through a symlink to verify.mjs exits 0 (got ${r.code})`, r.out);
      t.expect(/no instances under /.test(r.out), "ran its CLI through the symlink", r.out);
    } finally {
      fs.rmSync(link, { force: true });
    }
  },

  async "stale-lock-clean-dir"(t, root) {
    const pid = await spawnOrphanSleeper(root, "clean-dir");
    try {
      const s = plantState(root, "check-clean-dir", { ready: true, procs: { step: null, build: null, chrome: null, next: { pid, started: procStart(pid) } } });
      fs.mkdirSync(path.join(s.clone, "manuscript"), { recursive: true });
      spawnSync("git", ["init", "-q"], { cwd: s.clone });
      const lock = path.join(s.scratch, "busy.lock");
      const cleanDir = `${lock}.clean`;
      fs.writeFileSync(lock, JSON.stringify({ pid: 99999, started: "Mon Jan 1 00:00:00 2001", command: "sync" }));
      fs.mkdirSync(cleanDir);
      const oldTime = new Date(Date.now() - 10000);
      fs.utimesSync(cleanDir, oldTime, oldTime);
      const r = await verify(root, ["sync", "--run", s.id]);
      t.expect(r.code === 0 && /app files changed/.test(r.out), `sync recovers from a stale lock plus an old .clean dir (got ${r.code})`, r.out);
      t.expect(!fs.existsSync(lock) && !fs.existsSync(cleanDir), "both busy.lock and busy.lock.clean are removed after sync");
      await expectDown(t, root, ["--run", s.id], s);
    } finally {
      if (alive(pid)) process.kill(pid, "SIGKILL");
    }
  },

  async "up-port-taken"(t, root) {
    const p1 = start(root, ["up", "--prod"]);
    await waitFor(t, root, "the build to start", (x) => x.procs?.build);
    const taken1 = await freeAppPort();
    const dummy1 = await hold(taken1);
    const r1 = await within(p1.exited, waitMs(240000));
    t.expect(!!r1 && r1.code === 0, `up --prod finishes when port ${taken1} is taken during the build (got ${r1?.code ?? "no exit"})`, r1?.out);
    const s1 = track(t, state(root, runId(r1?.out ?? "")));
    t.expect(!!s1 && s1.port !== taken1 && s1.port >= 3100 && s1.port <= 3199, `up --prod skips taken port ${taken1} and picks another in 3100-3199 (got ${s1?.port})`);
    t.expect(dummy1.hits === 0, `nothing talked to the server that took ${taken1} (${dummy1.hits} connections)`);
    dummy1.close();
    t.expect((await verify(root, ["doctor", "--run", s1.id])).code === 0, "doctor is healthy on the chosen port");
    await expectDown(t, root, ["--run", s1.id], s1);

    const wanted = await freeAppPort();
    const p2 = start(root, ["up", "--prod", "--port", String(wanted)]);
    const s2 = await Promise.race([
      waitFor(t, root, "the --port build to start", (x) => x.procs?.build),
      p2.exited.then((r) => {
        throw new Error(`up --prod --port ${wanted} exited early (code ${r.code}):\n${p2.output()}`);
      }),
    ]);
    const dummy2 = await hold(wanted);
    const r2 = await within(p2.exited, waitMs(240000));
    t.expect(!!r2 && r2.code === 1 && new RegExp(`port ${wanted} is in use`).test(r2.out), `up --prod --port ${wanted} fails when the port is taken during the build (got ${r2?.code ?? "no exit"})`, r2?.out);
    t.expect(dummy2.hits === 0, `nothing talked to the server that took --port ${wanted} (${dummy2.hits} connections)`);
    dummy2.close();
    expectClean(t, s2, "the taken --port");
    await expectDown(t, root, ["--run", s2.id], s2);
  },

  async "fingerprint-after-ready"(t, root) {
    const repoCopy = path.join(root, "repo-copy");
    const instRoot = path.join(root, "instances");
    fs.mkdirSync(root, { recursive: true });
    let s = null;
    const script = path.join(repoCopy, ".agents/skills/verify-manuscript/scripts/verify.mjs");
    try {
      const cl = spawnSync("git", ["clone", "--no-hardlinks", REPO, repoCopy], { encoding: "utf8" });
      if (cl.status !== 0) throw new Error(`git clone failed: ${cl.stderr}`);
      fs.copyFileSync(VERIFY, script);
      for (const rel of ["node_modules", "manuscript/node_modules"]) {
        const cp = spawnSync("cp", ["-cR", path.join(REPO, rel), path.join(repoCopy, rel)], { encoding: "utf8" });
        if (cp.status !== 0) throw new Error(`cp ${rel} failed: ${cp.stderr}`);
      }
      const up = await verify(instRoot, ["up", "--prod"], { script });
      t.expect(up.code === 0, `up --prod from scratch repo exits 0 (got ${up.code})`, up.out);
      s = track(t, state(instRoot, runId(up.out)));
      const fp0 = s.fingerprint;
      const target = path.join(repoCopy, "manuscript/src/app/layout.tsx");
      const orig = fs.readFileSync(target, "utf8");
      fs.writeFileSync(target, orig + "\nexport const __verifyBroken = (<div>;\n");
      const badSync = await verify(instRoot, ["sync", "--run", s.id], { script });
      t.expect(badSync.code === 1, `sync with broken edit exits 1 (got ${badSync.code})`, badSync.out);
      t.expect(state(instRoot, s.id)?.fingerprint?.app === fp0.app, "failed sync does not overwrite the saved fingerprint");
      fs.writeFileSync(target, orig + "\n// verify-fingerprint-probe\n");
      const killed = start(instRoot, ["sync", "--run", s.id], { script });
      await waitFor(t, instRoot, "the sync build to start", (x) => x.id === s.id && x.procs.build);
      await sleep(1500);
      killed.child.kill("SIGTERM");
      await within(killed.exited, waitMs(60000));
      t.expect(state(instRoot, s.id)?.fingerprint?.app === fp0.app, "interrupted sync does not overwrite the saved fingerprint");
      const goodSync = await verify(instRoot, ["sync", "--run", s.id], { script });
      t.expect(goodSync.code === 0, `good sync exits 0 (got ${goodSync.code})`, goodSync.out);
      track(t, state(instRoot, s.id));
      t.expect(state(instRoot, s.id)?.fingerprint?.app !== fp0.app, "good sync saves the new fingerprint once ready");
      const doc = await verify(instRoot, ["doctor", "--run", s.id], { script });
      t.expect(doc.code === 0 && /runs the repo's current app code/.test(doc.out), "doctor reports current app code after good sync", doc.out);
      const down = await verify(instRoot, ["down", "--run", s.id], { script });
      t.expect(down.code === 0 && !fs.existsSync(s.scratch), "down cleans up the scratch repo instance", down.out);
      expectClean(t, s, "down");
      s = null;
    } finally {
      if (s && fs.existsSync(s.scratch)) spawnSync(process.execPath, [script, "down", "--run", s.id], { env: env(instRoot), encoding: "utf8" });
      fs.rmSync(repoCopy, { recursive: true, force: true });
      fs.rmSync(instRoot, { recursive: true, force: true });
    }
  },

  async "wildcard-listener"(t, root) {
    const port = await freeAppPort();
    const dummy = await hold(port, "0.0.0.0");
    const s = await upProd(t, root);
    t.expect(s.port !== port, `up skips port ${port}, where a server listens on the wildcard address (got ${s.port})`);
    t.expect((await verify(root, ["doctor", "--run", s.id])).code === 0, "doctor is healthy");
    t.expect(dummy.hits === 0, `nothing talked to the wildcard server (${dummy.hits} connections)`);
    dummy.close();
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "dev-sync-dead-server"(t, root) {
    const r = await verify(root, ["up"]);
    t.expect(r.code === 0, `up (dev) exits 0 (got ${r.code})`, r.out);
    const s = track(t, state(root, runId(r.out)));
    process.kill(-s.procs.next.pid, "SIGTERM");
    await until("the dev server to stop", () => !groupAlive(s.procs.next.pid), 20000);
    const sync = await verify(root, ["sync", "--run", s.id]);
    t.expect(sync.code === 1 && /dev server .* is down/.test(sync.out), "sync on a dev instance with a dead server says so", sync.out);
    await expectDown(t, root, ["--run", s.id], s);
  },

  async "parallel-up"(t, root) {
    const runs = [];
    for (let i = 0; i < 4; i++) {
      runs.push(start(root, ["up", "--prod"]));
      await sleep(500);
    }
    const results = await Promise.all(runs.map((p) => p.exited));
    const ids = results.map((r) => runId(r.out));
    results.forEach((r, i) => t.expect(r.code === 0 && !!ids[i], `parallel up --prod ${i + 1} exits 0 in ${r.seconds.toFixed(0)} s (got ${r.code})`, r.out));
    const all = ids.filter(Boolean).map((id) => track(t, state(root, id)));
    const ports = all.map((s) => s.port);
    t.note(`ports ${ports.join(", ")}`);
    t.expect(new Set(ports).size === ports.length, `the instances hold different ports (${ports.join(", ")})`);
    for (const s of all) {
      const doc = await verify(root, ["doctor", "--run", s.id]);
      t.expect(doc.code === 0, `doctor of ${s.id} is healthy (got ${doc.code})`, doc.out);
    }
    for (const s of all) await expectDown(t, root, ["--run", s.id], s);
  },
};

async function cleanup(root) {
  for (const child of children) child.kill("SIGTERM");
  await sleep(children.size ? 5000 : 0);
  for (const s of states(root)) {
    if (!s.procs) continue;
    const r = spawnSync(process.execPath, [VERIFY, "down", "--run", s.id], { env: env(root), encoding: "utf8" });
    if (r.status !== 0) console.log(`  cleanup: down --run ${s.id} failed; its scratch stays at ${s.scratch}\n${r.stdout}${r.stderr}`);
  }
  if (fs.existsSync(root) && !fs.readdirSync(root).length) fs.rmSync(root, { recursive: true });
}

const wanted = process.argv.slice(2);
if (wanted.includes("--list")) {
  console.log(Object.keys(SCENARIOS).join("\n"));
  process.exit(0);
}
const unknown = wanted.filter((w) => !SCENARIOS[w]);
if (unknown.length) {
  console.error(`unknown scenario ${unknown.join(", ")}; --list shows them`);
  process.exit(2);
}
SCRATCH = fs.mkdtempSync(path.join("/tmp", `verify-manuscript-check-${STAMP}-`));
EVIDENCE = path.join(process.env.VERIFY_EVIDENCE ?? path.join(REPO, ".cache", "verify-manuscript"), path.basename(SCRATCH).replace(/^verify-manuscript-/, ""));
for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, () => {
    interrupted ??= sig;
    for (const child of children) child.kill("SIGTERM");
  });
}
fs.mkdirSync(EVIDENCE, { recursive: true });
const headRes = spawnSync("git", ["rev-parse", "HEAD"], { cwd: REPO, encoding: "utf8" });
const statusRes = spawnSync("git", ["status", "--short"], { cwd: REPO, encoding: "utf8" });
const headSha = headRes.status === 0 ? (headRes.stdout ?? "").trim() || "unknown" : "unknown";
const dirtyStatus = statusRes.status === 0 ? (statusRes.stdout ?? "").trimEnd() : null;
const statusLines =
  headRes.status !== 0 || statusRes.status !== 0
    ? ["status unknown"]
    : dirtyStatus
      ? dirtyStatus.split("\n").map((l) => `status ${l}`)
      : ["status clean"];
const report = [`head ${headSha}`, ...statusLines];
let failed = 0;
for (const name of wanted.length ? wanted : Object.keys(SCENARIOS)) {
  if (interrupted) break;
  const root = path.join(SCRATCH, name);
  const lines = [];
  const t = {
    groups: new Map(),
    bad: false,
    expect(ok, what, detail) {
      lines.push(`  ${ok ? "ok  " : "FAIL"} ${what}`);
      if (!ok && detail) lines.push(detail.trimEnd().split("\n").slice(-12).map((l) => `       | ${l}`).join("\n"));
      if (!ok) t.bad = true;
    },
    note(text) {
      lines.push(`  note ${text}`);
    },
  };
  const t0 = Date.now();
  try {
    await SCENARIOS[name](t, root);
  } catch (e) {
    t.expect(false, `the scenario threw: ${e.message}`);
  } finally {
    await cleanup(root);
  }
  const head = `${t.bad ? "FAIL" : "PASS"} ${name} (${((Date.now() - t0) / 1000).toFixed(0)} s)`;
  if (t.bad) failed++;
  console.log([head, ...lines].join("\n"));
  report.push(head, ...lines);
}
if (fs.existsSync(SCRATCH) && !fs.readdirSync(SCRATCH).length) fs.rmSync(SCRATCH, { recursive: true });
const summary = `${interrupted ? `stopped by ${interrupted}; ` : ""}${failed ? `${failed} scenario(s) failed` : "all scenarios passed"}; report ${path.join(EVIDENCE, "report.txt")}`;
fs.writeFileSync(path.join(EVIDENCE, "report.txt"), [...report, summary, ""].join("\n"));
console.log(summary);
process.exit(failed || interrupted ? 1 : 0);
