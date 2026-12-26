#!/usr/bin/env node
// Drives manuscript/mac/serve.ts in a scratch clone and checks ready, port-in-use (127.0.0.1 and ::1), stdin EOF shutdown and freshness.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

const [cloneArg, portArg] = process.argv.slice(2);
if (!cloneArg || !portArg || !/^[1-9]\d*$/.test(portArg) || Number(portArg) < 3500 || Number(portArg) > 3599) {
  console.error("usage: mac-launcher.mjs <scratch-clone-in-tmp> <port-3500-3599>");
  process.exit(2);
}
const port = Number(portArg);
let clone;
try {
  clone = fs.realpathSync(path.resolve(cloneArg));
} catch (e) {
  console.error(`error: cannot resolve ${cloneArg}: ${e.code ?? e.message}`);
  process.exit(1);
}
const tmpRoots = [...new Set([os.tmpdir(), "/tmp", "/private/tmp"].map((d) => {
  try {
    return fs.realpathSync(d);
  } catch {
    return d;
  }
}))];
if (!tmpRoots.some((root) => clone.startsWith(root + path.sep))) {
  console.error(`error: ${clone} must live under a temporary directory (${tmpRoots.join(", ")}), never the real repo`);
  process.exit(1);
}
const appDir = path.join(clone, "manuscript");
const serveScript = path.join(appDir, "mac", "serve.ts");
if (!fs.existsSync(serveScript)) {
  console.error(`error: ${serveScript} does not exist`);
  process.exit(1);
}

const layoutPath = path.join(appDir, "src", "app", "layout.tsx");
const origLayout = fs.readFileSync(layoutPath, "utf8");

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const active = new Set();

function groupAlive(pgid) {
  const r = spawnSync("ps", ["-A", "-o", "pgid=,stat="], { encoding: "utf8" });
  return r.stdout.split("\n").some((line) => {
    const [g, stat] = line.trim().split(/\s+/);
    return Number(g) === pgid && !!stat && !stat.startsWith("Z");
  });
}

async function stopGroup(pid) {
  if (!pid) return;
  if (!groupAlive(pid)) {
    active.delete(pid);
    return;
  }
  try {
    process.kill(-pid, "SIGTERM");
  } catch {}
  const d1 = Date.now() + 10_000;
  while (Date.now() < d1 && groupAlive(pid)) await sleep(100);
  if (groupAlive(pid)) {
    try {
      process.kill(-pid, "SIGKILL");
    } catch {}
    const d2 = Date.now() + 5_000;
    while (Date.now() < d2 && groupAlive(pid)) await sleep(100);
  }
  if (!groupAlive(pid)) active.delete(pid);
}

function holdPort(host, p) {
  return new Promise((resolve, reject) => {
    const server = net.createServer((s) => s.destroy());
    server.once("error", reject);
    server.listen(p, host, () => resolve(server));
  });
}

function startLauncher(label) {
  if (interrupted) throw new Error(`stopped by ${interrupted}`);
  const env = { ...process.env, MANUSCRIPT_ROOT: clone };
  delete env.CANVAS_DIR;
  delete env.MANUSCRIPT_DATA_DIR;
  delete env.MANUSCRIPT_CACHE_DIR;
  const child = spawn(process.execPath, [serveScript, "--app-dir", appDir, "--port", String(port)], {
    cwd: appDir,
    env,
    detached: true,
    stdio: ["pipe", "pipe", "pipe", "pipe"],
  });
  active.add(child.pid);
  console.log(`  [${label}] started (pid ${child.pid})`);
  const events = [];
  let buf = "";
  let stderr = "";
  const waiters = [];
  child.stderr.on("data", (d) => (stderr += d));
  child.stdio[3].setEncoding("utf8");
  child.stdio[3].on("data", (chunk) => {
    buf += chunk;
    let nl;
    while ((nl = buf.indexOf("\n")) !== -1) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const ev = JSON.parse(line);
      events.push(ev);
      console.log(`  [${label}] event: ${JSON.stringify(ev)}`);
      for (const w of waiters.splice(0)) w();
    }
  });
  const exited = new Promise((resolve) => child.on("exit", (code, signal) => resolve({ code, signal })));
  const waitEvent = (pred, timeoutMs = 180_000) =>
    new Promise((resolve, reject) => {
      let timer;
      const check = () => {
        const hit = events.find(pred);
        if (hit) {
          clearTimeout(timer);
          resolve(hit);
          return true;
        }
        return false;
      };
      if (check()) return;
      timer = setTimeout(() => reject(new Error(`[${label}] timed out waiting for event; events=${JSON.stringify(events)} stderr=${stderr.slice(-500)}`)), timeoutMs);
      const onEv = () => {
        if (!check()) waiters.push(onEv);
      };
      waiters.push(onEv);
      exited.then(({ code, signal }) => {
        if (!check()) {
          clearTimeout(timer);
          reject(new Error(`[${label}] exited early (${code ?? signal}); events=${JSON.stringify(events)} stderr=${stderr.slice(-500)}`));
        }
      });
    });
  return { pid: child.pid, child, events, exited, waitEvent };
}

async function closeAndWait(launcher, label) {
  launcher.child.stdin.end();
  const res = await Promise.race([launcher.exited, sleep(15_000).then(() => null)]);
  if (!res) throw new Error(`[${label}] did not exit within 15 s after stdin EOF`);
  const d = Date.now() + 5_000;
  while (Date.now() < d && groupAlive(launcher.pid)) await sleep(100);
  if (groupAlive(launcher.pid)) throw new Error(`[${label}] process group ${launcher.pid} still alive after stdin EOF`);
  active.delete(launcher.pid);
}

let editedLayout = false;
let holdServer = null;
let interrupted = null;
let cleaning = null;

function cleanup() {
  return (cleaning ??= (async () => {
    if (holdServer) {
      try {
        holdServer.close();
      } catch {}
      holdServer = null;
    }
    for (const pid of [...active]) await stopGroup(pid);
    if (editedLayout) {
      fs.writeFileSync(layoutPath, origLayout);
      editedLayout = false;
    }
  })());
}

for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
  process.on(sig, async () => {
    interrupted ??= sig;
    await cleanup();
    process.exit(128 + os.constants.signals[sig]);
  });
}

try {
  const l1 = startLauncher("launch-1");
  const ready1 = await l1.waitEvent((e) => e.type === "ready");
  if (ready1.url !== `http://127.0.0.1:${port}`) throw new Error(`unexpected ready url: ${ready1.url}`);
  for (const route of ["/", "/experiments", "/api/canvas"]) {
    const res = await fetch(`${ready1.url}${route}`);
    const body = await res.text();
    if (res.status !== 200) throw new Error(`GET ${route} returned ${res.status}`);
    if (route === "/" && !body.includes("<h1")) throw new Error("GET / missing <h1");
  }
  console.log("PASS mac-launcher-ready");

  const lDup = startLauncher("port-in-use-127");
  const dupEv = await lDup.waitEvent((e) => e.type === "failed", 30_000);
  if (dupEv.failure !== "port-in-use" || !dupEv.message.includes(`Port ${port} is in use`)) throw new Error(`expected port-in-use, got ${JSON.stringify(dupEv)}`);
  if (lDup.events.some((e) => e.type === "building")) throw new Error("port-in-use launcher started a build");
  await lDup.exited;
  await stopGroup(lDup.pid);
  console.log("PASS mac-launcher-port-in-use (127.0.0.1)");

  await closeAndWait(l1, "launch-1");
  console.log("PASS mac-launcher-lifetime");

  holdServer = await holdPort("::1", port);
  const lIpv6 = startLauncher("port-in-use-ipv6");
  const ipv6Ev = await lIpv6.waitEvent((e) => e.type === "failed", 30_000);
  if (ipv6Ev.failure !== "port-in-use" || !ipv6Ev.message.includes(`Port ${port} is in use`)) throw new Error(`expected ::1 port-in-use, got ${JSON.stringify(ipv6Ev)}`);
  if (lIpv6.events.some((e) => e.type === "building")) throw new Error("::1 port-in-use launcher started a build");
  await lIpv6.exited;
  await stopGroup(lIpv6.pid);
  holdServer.close();
  holdServer = null;
  console.log("PASS mac-launcher-port-in-use (::1)");

  const l2 = startLauncher("fresh-launch");
  await l2.waitEvent((e) => e.type === "ready", 60_000);
  if (l2.events.some((e) => e.type === "building")) throw new Error("unchanged launch triggered a build");
  await closeAndWait(l2, "fresh-launch");
  console.log("PASS mac-launcher-freshness (unchanged inputs skipped build)");

  if (interrupted) throw new Error(`stopped by ${interrupted}`);
  editedLayout = true;
  fs.writeFileSync(layoutPath, origLayout + "\n// verify-mac-freshness\n");
  if (interrupted) throw new Error(`stopped by ${interrupted}`);
  const l3 = startLauncher("inputs-changed");
  const buildEv = await l3.waitEvent((e) => e.type === "building", 60_000);
  if (buildEv.reason !== "inputs-changed") throw new Error(`expected inputs-changed, got ${JSON.stringify(buildEv)}`);
  await l3.waitEvent((e) => e.type === "ready", 180_000);
  await closeAndWait(l3, "inputs-changed");
  console.log("PASS mac-launcher-freshness (inputs-changed rebuilt and shut down cleanly)");
} finally {
  await cleanup();
}
