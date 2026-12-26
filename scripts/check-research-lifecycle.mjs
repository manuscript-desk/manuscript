import "./research-loader.mjs";
import assert from "node:assert/strict";
import childProcess, { fork } from "node:child_process";
import fs from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import os from "node:os";
import path from "node:path";
import { recordedPids, recordGone, recordPid, stopPids } from "./lifecycle-pids.mjs";
import { researchFixture } from "./research-fixture.mjs";

// Each server, Chrome and parent watch is recorded the moment it exists, so a test can stop it by PID also when this script dies before its own cleanup.
if (process.argv[2] === "child") {
  const { spawn } = childProcess;
  childProcess.spawn = (...args) => { const started = spawn(...args); recordPid(process.env.RESEARCH_LIFECYCLE_PIDS, started.pid); return started; };
  syncBuiltinESMExports();
}
const { createResearchBrowser } = await import("../src/lib/browser/engine.ts");
const { alive } = await import("../src/lib/browser/chrome-process.mjs");
const { PID_FILE } = await import("../src/lib/browser/lifecycle.ts");
const appDir = path.resolve(import.meta.dirname, "..");
const root = process.env.MANUSCRIPT_ROOT ?? appDir;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
if (process.argv[2] === "child") {
  const [folder, profile] = process.argv.slice(3);
  // Next's dev worker runs its cleanup on SIGTERM and then exits with 143.
  process.on("SIGTERM", () => { setTimeout(() => process.exit(143), 10); });
  const fixture = await researchFixture(folder);
  const browser = createResearchBrowser(root, { ...fixture.options, env: { ...fixture.options.env, MANUSCRIPT_RESEARCH_PROFILE: profile } });
  try {
    await browser.printPage("https://fixture.test/", { quarantine: await fs.mkdtemp(path.join(folder, "quarantine-")) });
    const lease = JSON.parse(await fs.readFile(path.join(profile, PID_FILE), "utf8"));
    process.send({ chrome: { ...lease.chrome, profile: lease.profile }, watcher: browser.watcherPid() });
  } catch (error) {
    process.send({ refused: String(error?.message ?? error) });
  }
} else {
  // A caller that names the PID file also removes that file's folder, so this scratch goes also when this script is killed.
  const recorded = process.env.RESEARCH_LIFECYCLE_PIDS;
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(recorded ? path.dirname(recorded) : os.tmpdir(), "research-parent-death-")));
  const profile = path.join(scratch, "profile");
  const pids = recorded ?? path.join(scratch, "pids");
  const groupAlive = (pgid) => { try { process.kill(-pgid, 0); return true; } catch { return false; } };
  // Each server leads its own process group, as the Mac app and `verify up` start it.
  const serve = async (name) => {
    const folder = path.join(scratch, name);
    await fs.mkdir(folder);
    const child = fork(import.meta.filename, ["child", folder, profile], { stdio: ["ignore", "ignore", "pipe", "ipc"], detached: true, env: { ...process.env, RESEARCH_LIFECYCLE_PIDS: pids } });
    recordPid(pids, child.pid);
    const details = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Child browser did not start")), 60_000);
      child.once("message", (message) => { clearTimeout(timer); if (message.refused) reject(new Error(`Child ${name} did not print: ${message.refused}`)); else resolve(message); });
      child.once("exit", () => { clearTimeout(timer); reject(new Error("Child exited before its browser was ready")); });
      child.once("error", reject);
    });
    assert.ok(await alive(details.chrome.pid)); assert.ok(await alive(details.watcher));
    return { child, ...details };
  };
  const gone = async ({ child, chrome, watcher }) => {
    const deadline = Date.now() + 30_000;
    while ((await alive(chrome.pid) || await alive(watcher)) && Date.now() < deadline) await sleep(100);
    assert.equal(await alive(chrome.pid), false); assert.equal(await alive(watcher), false);
    for (const pid of [child.pid, chrome.pid, watcher]) recordGone(pids, pid);
  };
  const leftovers = async () => (await fs.readdir(profile)).filter((name) => name === "SingletonLock" || name.startsWith(".com.google.Chrome."));
  // The Mac app's stop: SIGTERM to the server's process group, then SIGKILL to whatever is left after 3 s.
  const groupStop = async ({ child }) => {
    process.kill(-child.pid, "SIGTERM");
    for (const deadline = Date.now() + 3000; groupAlive(child.pid) && Date.now() < deadline;) await sleep(20);
    if (groupAlive(child.pid)) process.kill(-child.pid, "SIGKILL");
  };
  try {
    const first = await serve("group-stop");
    // engine.test.ts kills this script here, before its own cleanup, to prove that the test stops what the script started.
    if (process.env.RESEARCH_LIFECYCLE_KILL_AFTER_START === "1") process.kill(process.pid, "SIGKILL");
    await groupStop(first);
    await gone(first);
    assert.deepEqual(await leftovers(), []);
    console.log(`measured: PASS group stop on ${process.platform}: server=${first.child.pid}, Chrome=${first.chrome.pid}, watcher=${first.watcher}, all gone, no SingletonLock or Local State temporary file left`);
    const second = await serve("next-start");
    console.log(`measured: PASS next start on the same profile printed a page: Chrome=${second.chrome.pid}`);
    await groupStop(second);
    assert.ok(await alive(second.chrome.pid), "the stopped server's Chrome had exited before the restart");
    const third = await serve("restart-at-once");
    assert.equal(await alive(second.chrome.pid), false);
    console.log(`measured: PASS restart at once printed a page: the stopped server's Chrome ${second.chrome.pid} still ran at the restart and was gone after the print, Chrome=${third.chrome.pid}`);
    await gone(second);
    third.child.kill("SIGKILL");
    await gone(third);
    console.log(`measured: PASS parent SIGKILL on ${process.platform}: server=${third.child.pid}, Chrome=${third.chrome.pid}, watcher=${third.watcher}, all gone`);
  } finally {
    const left = await stopPids(await recordedPids(pids));
    await fs.rm(scratch, { recursive: true, force: true });
    console.log("measured: parent-death scratch profile removed");
    if (left.length > 0) { console.error(`measured: FAIL recorded processes ${left.join(", ")} still run after SIGKILL`); process.exitCode = 1; }
  }
}
