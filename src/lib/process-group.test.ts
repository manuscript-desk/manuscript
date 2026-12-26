import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, expect, it } from "vitest";

const MODULE = pathToFileURL(path.join(import.meta.dirname, "process-group.ts")).href;

let scratch: string;
let sleeper: number | null = null;

const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeEach(() => { scratch = fs.mkdtempSync(path.join(os.tmpdir(), "process-group-")); });

afterEach(() => {
  if (sleeper !== null && alive(sleeper)) process.kill(sleeper, "SIGKILL");
  sleeper = null;
  fs.rmSync(scratch, { recursive: true, force: true });
});

it("ends a group it started, with the children of its leader, when the process exits", async () => {
  const script = `
import fs from "node:fs";
import { spawnGroup } from ${JSON.stringify(MODULE)};
const child = spawnGroup("sh", ["-c", "sleep 60 & echo $! > sleep.pid; wait"], { cwd: process.cwd(), env: process.env });
child.stdout.resume();
const exitOnceStarted = () => fs.existsSync("sleep.pid") && fs.readFileSync("sleep.pid", "utf8").endsWith("\\n") ? process.exit(0) : setTimeout(exitOnceStarted, 10);
exitOnceStarted();
`;
  const server = spawn(process.execPath, ["--input-type=module", "--eval", script], { cwd: scratch, stdio: "inherit" });
  const code = await new Promise((resolve) => server.on("exit", resolve));
  expect(code).toBe(0);
  sleeper = Number(fs.readFileSync(path.join(scratch, "sleep.pid"), "utf8"));
  const deadline = Date.now() + 2000;
  while (alive(sleeper) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(alive(sleeper)).toBe(false);
});

it("sends nothing at exit to a group that has already ended, and SIGKILL to one that runs", async () => {
  const script = `
import fs from "node:fs";
import { spawnGroup } from ${JSON.stringify(MODULE)};
const ended = spawnGroup("true", [], { cwd: process.cwd(), env: process.env });
ended.stdout.resume();
ended.on("close", () => {
  const running = spawnGroup("sleep", ["60"], { cwd: process.cwd(), env: process.env });
  fs.writeFileSync("pids.json", JSON.stringify({ ended: ended.pid, running: running.pid }));
  const kill = process.kill;
  process.kill = (pid, signal) => { fs.appendFileSync("kills", pid + " " + signal + "\\n"); return kill.call(process, pid, signal); };
  process.exit(0);
});
`;
  const server = spawn(process.execPath, ["--input-type=module", "--eval", script], { cwd: scratch, stdio: "inherit" });
  expect(await new Promise((resolve) => server.on("exit", resolve))).toBe(0);
  const { running } = JSON.parse(fs.readFileSync(path.join(scratch, "pids.json"), "utf8")) as { ended: number; running: number };
  sleeper = running;
  expect(fs.readFileSync(path.join(scratch, "kills"), "utf8")).toBe(`${-running} SIGKILL\n`);
  const deadline = Date.now() + 2000;
  while (alive(running) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(alive(running)).toBe(false);
});

it("keeps a group in the exit set after its leader and pipes are gone, while a background job still runs", async () => {
  const script = `
import fs from "node:fs";
import { spawnGroup } from ${JSON.stringify(MODULE)};
const child = spawnGroup("sh", ["-c", "sleep 60 >/dev/null 2>&1 & echo $! > sleep.pid"], { cwd: process.cwd(), env: process.env });
child.stdout.resume();
child.on("close", () => process.exit(0));
`;
  const server = spawn(process.execPath, ["--input-type=module", "--eval", script], { cwd: scratch, stdio: "inherit" });
  expect(await new Promise((resolve) => server.on("exit", resolve))).toBe(0);
  sleeper = Number(fs.readFileSync(path.join(scratch, "sleep.pid"), "utf8"));
  const deadline = Date.now() + 2000;
  while (alive(sleeper) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 20));
  expect(alive(sleeper)).toBe(false);
});

it("drops a group from the exit set once a background job that outlived its leader ends", async () => {
  const script = `
import fs from "node:fs";
import { spawnGroup } from ${JSON.stringify(MODULE)};
const child = spawnGroup("sh", ["-c", "sleep 1 >/dev/null 2>&1 & echo $! > sleep.pid"], { cwd: process.cwd(), env: process.env });
child.stdout.resume();
child.on("close", () => {
  const job = Number(fs.readFileSync("sleep.pid", "utf8"));
  const kill = process.kill;
  process.kill = (pid, signal) => {
    if (signal !== 0) fs.appendFileSync("kills", pid + " " + signal + "\\n");
    return kill.call(process, pid, signal);
  };
  const exitAfterTheJob = () => {
    try { kill.call(process, job, 0); } catch { return void setTimeout(() => process.exit(0), 600); }
    setTimeout(exitAfterTheJob, 20);
  };
  exitAfterTheJob();
});
`;
  const server = spawn(process.execPath, ["--input-type=module", "--eval", script], { cwd: scratch, stdio: "inherit" });
  expect(await new Promise((resolve) => server.on("exit", resolve))).toBe(0);
  sleeper = Number(fs.readFileSync(path.join(scratch, "sleep.pid"), "utf8"));
  expect(fs.existsSync(path.join(scratch, "kills"))).toBe(false);
});
