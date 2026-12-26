import { sql } from "../../experiment-map/tests/helpers";
import { workspace } from "../workspace";
import { closeExperimentMaps, experimentMap } from "../../experiment-map/server/store";
import { unlinkSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createBackupService } from "./service";
import type { FolderTarget } from "./target";

let tmp: string;
let root: string;
const selected = () => workspace({ MANUSCRIPT_ROOT: root });
let main: string;
let target: FolderTarget;
let time: number;
let service: ReturnType<typeof createBackupService> | undefined;
const start = Date.parse("2026-11-29T21:40:00Z");

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "backup-service-"));
  root = path.join(tmp, "project");
  main = path.join(root, "thesis", "main.tex");
  await fs.mkdir(path.dirname(main), { recursive: true });
  await fs.writeFile(main, "version one");
  target = { kind: "folder", cloud: false, parent: path.join(tmp, "copies") };
  time = start;
});
afterEach(async () => { closeExperimentMaps();
  service?.stop();
  service = undefined;
  vi.restoreAllMocks();
  await fs.rm(tmp, { recursive: true, force: true });
});

const at = (seconds: number) => { time = start + seconds * 1000; };
const startService = () => service = createBackupService({ workspace: selected(), target, now: () => time });
const latest = async () => {
  const [name] = await fs.readdir(target.parent);
  return fs.readFile(path.join(target.parent, name, "Latest", "thesis", "main.tex"), "utf8");
};

it("catches up without waiting for the first tick, then waits for a quiet minute", async () => {
  const backup = startService();
  expect(backup.status()).toMatchObject({ kind: "checking", lastCheck: null });
  await vi.waitFor(() => expect(backup.status()).toMatchObject({ kind: "ready", pending: false }));
  expect(await latest()).toBe("version one");
  at(15);
  await fs.writeFile(main, "version two");
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", pending: true });
  at(74);
  await backup.tick();
  expect(await latest()).toBe("version one");
  at(75);
  await backup.tick();
  expect(await latest()).toBe("version two");
  expect(backup.status()).toMatchObject({ kind: "ready", pending: false, lastCopy: { historyCount: 1 } });
});

it("finds same-size and same-mtime edits on a periodic full check", async () => {
  const timestamp = new Date("2026-11-28T01:00:00Z");
  await fs.utimes(main, timestamp, timestamp);
  const backup = startService();
  await backup.tick();
  const first = backup.status().lastCopy;
  await fs.writeFile(main, "version two");
  await fs.utimes(main, timestamp, timestamp);
  at(299);
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", pending: false, lastCopy: first });
  expect(await latest()).toBe("version one");
  at(300);
  await backup.tick();
  expect(await latest()).toBe("version two");
});

it("honours backoff and lets Back up now retry a newly available drive immediately", async () => {
  const cloudDocsRoot = path.join(tmp, "CloudDocs");
  target = { kind: "folder", cloud: true, cloudDocsRoot, parent: path.join(cloudDocsRoot, "Manuscript Backups") };
  const backup = startService();
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "paused", reason: "drive-unavailable" });
  await fs.mkdir(cloudDocsRoot);
  at(15);
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "paused", reason: "drive-unavailable" });
  expect(await backup.act({ kind: "now" })).toMatchObject({ kind: "ready", lastCopy: { historyCount: 0 } });
  at(16);
  await fs.writeFile(main, "manual");
  expect(await backup.act({ kind: "now" })).toMatchObject({ kind: "ready", lastCopy: { historyCount: 1 } });
  expect(await latest()).toBe("manual");
});

it("requires explicit one-shot acknowledgement from the mass-deletion state only", async () => {
  const seedNotes = async (prefix: string, count: number) => {
    for (let i = 0; i < count; i++) {
      const file = path.join(root, "notes", `${prefix}${i}.md`);
      await fs.mkdir(path.dirname(file), { recursive: true });
      await fs.writeFile(file, `note ${i}`);
    }
  };
  await seedNotes("a", 6);
  const backup = startService();
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", lastCopy: { fileCount: 8, historyCount: 0 } });

  for (let i = 0; i < 6; i++) await fs.unlink(path.join(root, "notes", `a${i}.md`));
  expect(await backup.act({ kind: "now", acknowledge: "mass-deletion" })).toMatchObject({
    kind: "paused", reason: "mass-deletion", lastCopy: { fileCount: 8, historyCount: 0 },
  });
  expect(await backup.act({ kind: "now" })).toMatchObject({
    kind: "paused", reason: "mass-deletion", lastCopy: { fileCount: 8, historyCount: 0 },
  });

  at(120);
  await fs.writeFile(main, "edited after cleanup");
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "paused", reason: "mass-deletion" });

  expect(await backup.act({ kind: "now", acknowledge: "mass-deletion" })).toMatchObject({
    kind: "ready", lastCopy: { fileCount: 2, historyCount: 1 },
  });
  expect(await latest()).toBe("edited after cleanup");

  await seedNotes("b", 6);
  at(240);
  await backup.tick();
  at(300);
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", lastCopy: { fileCount: 8 } });

  for (let i = 0; i < 6; i++) await fs.unlink(path.join(root, "notes", `b${i}.md`));
  at(360);
  await backup.tick();
  at(420);
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "paused", reason: "mass-deletion" });
});

it("refuses mass-deletion acknowledgement while paused for another reason and handles emptied vs removed main.tex", async () => {
  const cloudDocsRoot = path.join(tmp, "CloudDocs");
  await fs.mkdir(cloudDocsRoot);
  target = { kind: "folder", cloud: true, cloudDocsRoot, parent: path.join(cloudDocsRoot, "Manuscript Backups") };
  for (let i = 0; i < 6; i++) {
    const file = path.join(root, "notes", `c${i}.md`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, `note ${i}`);
  }
  const backup = startService();
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", lastCopy: { fileCount: 8 } });

  const parked = path.join(tmp, "CloudDocs-parked");
  await fs.rename(cloudDocsRoot, parked);
  at(15);
  expect(await backup.act({ kind: "now" })).toMatchObject({ kind: "paused", reason: "drive-unavailable" });

  await fs.rename(parked, cloudDocsRoot);
  for (let i = 0; i < 6; i++) await fs.unlink(path.join(root, "notes", `c${i}.md`));
  expect(await backup.act({ kind: "now", acknowledge: "mass-deletion" })).toMatchObject({
    kind: "paused", reason: "mass-deletion", lastCopy: { fileCount: 8 },
  });

  await fs.writeFile(main, "");
  expect(await backup.act({ kind: "now", acknowledge: "mass-deletion" })).toMatchObject({ kind: "ready" });
  expect(await latest()).toBe("");

  await fs.writeFile(main, "restored");
  expect(await backup.act({ kind: "now" })).toMatchObject({ kind: "ready" });
  await fs.unlink(main);
  expect(await backup.act({ kind: "now" })).toMatchObject({ kind: "paused", reason: "mass-deletion" });
  expect(await backup.act({ kind: "now", acknowledge: "mass-deletion" })).toMatchObject({
    kind: "paused", reason: "mass-deletion", detail: expect.stringContaining("Restore thesis/main.tex"),
  });
  expect(await latest()).toBe("restored");
});

it("computes mass-deletion acknowledgement after an in-flight pass settles", async () => {
  const notes = Array.from({ length: 6 }, (_, i) => path.join(root, "notes", `d${i}.md`));
  const writeNotes = async () => {
    await fs.mkdir(path.join(root, "notes"), { recursive: true });
    for (const [i, file] of notes.entries()) await fs.writeFile(file, `note ${i}`);
  };
  await writeNotes();

  let deleteOnFinished = false;
  const backup = service = createBackupService({
    workspace: selected(),
    target,
    now: () => {
      if (deleteOnFinished && backup.status().kind === "checking") {
        deleteOnFinished = false;
        for (const file of notes) unlinkSync(file);
      }
      return time;
    },
  });
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", lastCopy: { fileCount: 8, historyCount: 0 } });

  for (const file of notes) await fs.unlink(file);
  expect(await backup.act({ kind: "now" })).toMatchObject({
    kind: "paused", reason: "mass-deletion", lastCopy: { fileCount: 8, historyCount: 0 },
  });

  await writeNotes();
  let entered!: () => void;
  const inFlight = new Promise<void>((resolve) => { entered = resolve; });
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const realpath = fs.realpath.bind(fs);
  vi.spyOn(fs, "realpath").mockImplementationOnce(async (...args) => {
    entered();
    await gate;
    return realpath(...args);
  });

  deleteOnFinished = true;
  const plain = backup.act({ kind: "now" });
  await inFlight;
  const staleAck = backup.act({ kind: "now", acknowledge: "mass-deletion" });
  release();

  expect(await plain).toMatchObject({ kind: "ready", lastCopy: { fileCount: 8, historyCount: 0 } });
  expect(await staleAck).toMatchObject({ kind: "ready", lastCopy: { fileCount: 8, historyCount: 0 } });
  expect(await backup.act({ kind: "now" })).toMatchObject({
    kind: "paused", reason: "mass-deletion", lastCopy: { fileCount: 8, historyCount: 0 },
  });
});

it("schedules a board-only change from its stamp and preserves the previous copy on tampering", async () => {
  const map = experimentMap(selected());
  const backup = startService();
  await backup.tick();
  const first = backup.status().lastCopy;
  await map.commit([{ op: "add-sticky", id: "new", text: "New note", tint: "blue" }], "agent");
  at(15);
  await backup.tick();
  expect(backup.status()).toMatchObject({ kind: "ready", pending: true, lastCopy: first });
  at(75);
  await backup.tick();
  const good = backup.status().lastCopy;
  expect(good?.historyCount).toBe(1);
  sql(root, "UPDATE head SET rev = ?", "f".repeat(64));
  expect(await backup.act({ kind: "now" })).toMatchObject({ kind: "paused", reason: "experiment-map-unavailable", lastCopy: good });
  expect(await latest()).toBe("version one");
});

it("reveals only the validated lane of this checkout", async () => {
  const reveal = vi.fn();
  const backup = service = createBackupService({ workspace: selected(), target, now: () => time, platform: "darwin", reveal });
  await backup.tick();
  const [name] = await fs.readdir(target.parent);
  const marker = path.join(target.parent, name, ".manuscript-lane.json");
  expect(await backup.act({ kind: "reveal" })).toMatchObject({ kind: "ready" });
  expect(reveal).toHaveBeenCalledExactlyOnceWith(path.join(target.parent, name));
  await fs.unlink(marker);
  expect(await backup.act({ kind: "reveal" })).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
  expect(reveal).toHaveBeenCalledTimes(1);
});

it("ignores reveal on non-darwin platforms", async () => {
  const reveal = vi.fn();
  const backup = service = createBackupService({ workspace: selected(), target, now: () => time, platform: "linux", reveal });
  await backup.tick();
  expect(await backup.act({ kind: "reveal" })).toMatchObject({ kind: "ready" });
  expect(reveal).not.toHaveBeenCalled();
});

it("keeps automatic and manual work off for an isolated or invalid target", async () => {
  for (const option of [
    { kind: "off", reason: "isolated-run" },
    { kind: "invalid", detail: "Choose an absolute backup folder." },
  ] as const) {
    const reveal = vi.fn();
    const backup = createBackupService({ workspace: selected(), target: option, platform: "darwin", reveal });
    const initial = structuredClone(backup.status());
    await backup.tick();
    expect(await backup.act({ kind: "reveal" })).toEqual(initial);
    expect(await backup.act({ kind: "now" })).toEqual(initial);
    expect(backup.status()).toEqual(initial);
    expect(reveal).not.toHaveBeenCalled();
    expect(await fs.readdir(root)).toEqual(["thesis"]);
  }
});
