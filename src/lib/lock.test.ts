import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { acquireLock, activeLock, LOCK_MAX_AGE_MS, lockFile, releaseLock, RunLockedError, serializeWrites } from "./lock";

let root: string;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-lock-"));
});

afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

function plant(lock: Partial<{ runId: string; sectionId: string; pid: number; startedAt: string }>) {
  fs.mkdirSync(path.dirname(lockFile(root)), { recursive: true });
  fs.writeFileSync(
    lockFile(root),
    JSON.stringify({ runId: "old", sectionId: "old/section", pid: process.pid, startedAt: new Date().toISOString(), ...lock }),
  );
}

function deadPid(): number {
  for (let pid = 4_000_000; ; pid += 1) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ESRCH") return pid;
    }
  }
}

describe("run lock", () => {
  it("writes runId, sectionId, pid and startedAt", async () => {
    const lock = await acquireLock(root, { runId: "r1", sectionId: "a/b" });
    expect(JSON.parse(fs.readFileSync(lockFile(root), "utf8"))).toEqual(lock);
    expect(lock).toMatchObject({ runId: "r1", sectionId: "a/b", pid: process.pid });
    expect(Number.isNaN(Date.parse(lock.startedAt))).toBe(false);
  });

  it("refuses a second run while the first is live and names its section", async () => {
    await acquireLock(root, { runId: "r1", sectionId: "a/b" });
    const second = acquireLock(root, { runId: "r2", sectionId: "c/d" });
    await expect(second).rejects.toBeInstanceOf(RunLockedError);
    await expect(second).rejects.toThrow("Another run is working on a/b.");
  });

  it("lets only one of two simultaneous runs through", async () => {
    const results = await Promise.allSettled([
      acquireLock(root, { runId: "r1", sectionId: "a" }),
      acquireLock(root, { runId: "r2", sectionId: "b" }),
    ]);
    expect(results.map((result) => result.status).sort()).toEqual(["fulfilled", "rejected"]);
  });

  it("replaces a lock whose process is dead", async () => {
    plant({ pid: deadPid() });
    const lock = await acquireLock(root, { runId: "r2", sectionId: "c/d" });
    expect(lock.runId).toBe("r2");
  });

  it("replaces a lock older than two hours", async () => {
    plant({ startedAt: new Date(Date.now() - LOCK_MAX_AGE_MS - 1000).toISOString() });
    expect(await activeLock(root)).toBeNull();
    expect((await acquireLock(root, { runId: "r2", sectionId: "c/d" })).runId).toBe("r2");
  });

  it("replaces an unreadable lock file", async () => {
    fs.mkdirSync(path.dirname(lockFile(root)), { recursive: true });
    fs.writeFileSync(lockFile(root), "{");
    const old = new Date(Date.now() - 6000);
    fs.utimesSync(lockFile(root), old, old);
    expect((await acquireLock(root, { runId: "r2", sectionId: "c/d" })).runId).toBe("r2");
  });

  it("releases only its own lock", async () => {
    await acquireLock(root, { runId: "r1", sectionId: "a/b" });
    await releaseLock(root, "other");
    expect(fs.existsSync(lockFile(root))).toBe(true);
    await releaseLock(root, "r1");
    expect(fs.existsSync(lockFile(root))).toBe(false);
    await expect(acquireLock(root, { runId: "r3", sectionId: "a/b" })).resolves.toMatchObject({ runId: "r3" });
  });
});

it("does not remove a newly published but unreadable lock", async () => {
  fs.mkdirSync(path.dirname(lockFile(root)), { recursive: true });
  fs.writeFileSync(lockFile(root), "");
  await expect(acquireLock(root, { runId: "r2", sectionId: "b" })).rejects.toBeInstanceOf(RunLockedError);
  expect(fs.readFileSync(lockFile(root), "utf8")).toBe("");
});

it("publishes complete content while many callers race to acquire", async () => {
  for (let round = 0; round < 10; round += 1) {
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, index) =>
      acquireLock(root, { runId: `r${round}-${index}`, sectionId: "a" })));
    const winners = results.filter((result) => result.status === "fulfilled");
    expect(winners).toHaveLength(1);
    const published = JSON.parse(fs.readFileSync(lockFile(root), "utf8"));
    expect(published).toEqual(winners[0].status === "fulfilled" ? winners[0].value : null);
    await releaseLock(root, published.runId);
  }
});

it("serialises writes and continues after a rejected write", async () => {
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const first = serializeWrites(root, async () => { events.push("first"); await gate; throw new Error("failed"); });
  const failure = expect(first).rejects.toThrow("failed");
  const second = serializeWrites(root, async () => { events.push("second"); return 2; });
  await new Promise((resolve) => setImmediate(resolve));
  expect(events).toEqual(["first"]);
  release();
  await failure;
  expect(await second).toBe(2);
  expect(events).toEqual(["first", "second"]);
});

it("lets exactly one of many callers replace a stale lock", async () => {
  for (let round = 0; round < 25; round += 1) {
    plant({ pid: deadPid() });
    const results = await Promise.allSettled(Array.from({ length: 6 }, (_, i) => acquireLock(root, { runId: `racer-${i}`, sectionId: "s" })));
    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    fs.rmSync(lockFile(root), { force: true });
  }
});
