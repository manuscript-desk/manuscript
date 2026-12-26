import { workspace } from "../workspace";
import { closeExperimentMaps } from "../../experiment-map/server/store";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { backupIssue, runBackupPass } from "./folder";
import { MAIN } from "./model";
import type { FolderTarget } from "./target";

let tmp: string;
let root: string;
const selected = () => workspace({ MANUSCRIPT_ROOT: root });
let target: FolderTarget;
let lane: string;
let time: number;

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "backup-hardening-"));
  root = path.join(tmp, "project");
  target = { kind: "folder", cloud: false, parent: path.join(tmp, "copies") };
  time = Date.parse("2026-11-29T21:40:00Z");
  await fs.mkdir(path.join(root, "thesis"), { recursive: true });
  await fs.writeFile(path.join(root, MAIN), "initial draft");
});

afterEach(async () => { closeExperimentMaps();
  vi.restoreAllMocks();
  await fs.rm(tmp, { recursive: true, force: true });
});

async function seedBackup() {
  expect(await runBackupPass({ workspace: selected(), target, now: () => time })).toMatchObject({ kind: "ready" });
  const [name] = await fs.readdir(target.parent);
  lane = path.join(target.parent, name);
}

type TreeSnapshot = Record<string, { kind: string; dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint }>;

async function snapshotTree(dir: string, skip?: string): Promise<TreeSnapshot> {
  const result: TreeSnapshot = {};
  const walk = async (rel: string) => {
    if (skip && (rel === skip || rel.startsWith(`${skip}/`))) return;
    const full = rel ? path.join(dir, rel) : dir;
    const stat = await fs.lstat(full, { bigint: true });
    const kind = stat.isSymbolicLink() ? "symlink" : stat.isDirectory() ? "dir" : stat.isFile() ? "file" : "other";
    result[rel || "."] = { kind, dev: stat.dev, ino: stat.ino, size: stat.size, mtimeNs: stat.mtimeNs };
    if (stat.isDirectory()) {
      for (const name of (await fs.readdir(full)).sort()) {
        await walk(rel ? `${rel}/${name}` : name);
      }
    }
  };
  await walk("");
  return result;
}

it.each([
  ["ELOCKED", "another-writer"],
  ["ECOMPROMISED", "another-writer"],
  ["EPERM", "permission-denied"],
  ["EACCES", "permission-denied"],
  ["EROFS", "permission-denied"],
  ["ENOSPC", "out-of-space"],
  ["EDQUOT", "out-of-space"],
  ["EIO", "backup-unavailable"],
] as const)("maps errno %s to %s", (code, expected) => {
  expect(backupIssue(Object.assign(new Error(code), { code }))).toBe(expected);
});

it.each(["lane", "Latest", "History", ".incoming"] as const)(
  "pauses without modifying a realistic outside copy when %s is replaced by a symlink",
  async (slot) => {
    await seedBackup();
    const outside = path.join(tmp, "outside");
    const replaced = slot === "lane" ? lane : path.join(lane, slot);

    if (slot === ".incoming") {
      await fs.mkdir(outside, { recursive: true });
      await fs.copyFile(path.join(lane, "Latest", ".manuscript-backup.json"), path.join(outside, ".manuscript-stage.json"));
    } else {
      await fs.rename(replaced, outside);
    }
    await fs.symlink(outside, replaced);
    await fs.writeFile(path.join(root, MAIN), "next draft");

    const beforeOutside = await snapshotTree(outside);
    const beforeRepo = await snapshotTree(root, path.relative(selected().root, path.join(selected().dataDir, "backup")));

    expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 60_000) })).toMatchObject({
      kind: "paused",
      reason: "unrecognised-folder",
    });
    expect(await snapshotTree(outside)).toEqual(beforeOutside);
    expect(await snapshotTree(root, path.relative(selected().root, path.join(selected().dataDir, "backup")))).toEqual(beforeRepo);
  },
);

it("pauses without touching the repo when a backup slot symlinks directly to the repo root", async () => {
  await seedBackup();
  const replaced = path.join(lane, "History");
  await fs.rm(replaced, { recursive: true, force: true });
  await fs.symlink(root, replaced);
  await fs.writeFile(path.join(root, MAIN), "next draft");
  const beforeRepo = await snapshotTree(root, path.relative(selected().root, path.join(selected().dataDir, "backup")));

  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 60_000) })).toMatchObject({
    kind: "paused",
    reason: "unrecognised-folder",
  });
  expect(await snapshotTree(root, path.relative(selected().root, path.join(selected().dataDir, "backup")))).toEqual(beforeRepo);
});

it("pauses on a stray History entry and on a foreign writerId in the lane marker", async () => {
  await seedBackup();
  await fs.writeFile(path.join(lane, "History", "stray.txt"), "hands off");
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 60_000) })).toMatchObject({
    kind: "paused",
    reason: "unrecognised-folder",
  });
  expect(await fs.readFile(path.join(lane, "History", "stray.txt"), "utf8")).toBe("hands off");
  await fs.unlink(path.join(lane, "History", "stray.txt"));

  const markerPath = path.join(lane, ".manuscript-lane.json");
  const marker = JSON.parse(await fs.readFile(markerPath, "utf8")) as { format: 1; writerId: string; createdAt: string };
  await fs.writeFile(markerPath, `${JSON.stringify({ ...marker, writerId: randomUUID() })}\n`);
  await fs.writeFile(path.join(root, MAIN), "changed");
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 60_000) })).toMatchObject({
    kind: "paused",
    reason: "unrecognised-folder",
  });
  expect(await fs.readFile(path.join(lane, "Latest", MAIN), "utf8")).toBe("initial draft");
});

it.skipIf(process.getuid?.() === 0)("reports permission-denied for a read-only backup parent", async () => {
  const readonlyParent = path.join(tmp, "readonly");
  await fs.mkdir(readonlyParent, { mode: 0o500 });
  try {
    expect(await runBackupPass({ workspace: selected(), target: { kind: "folder", cloud: false, parent: readonlyParent }, now: () => time }))
      .toMatchObject({ kind: "paused", reason: "permission-denied" });
  } finally {
    await fs.chmod(readonlyParent, 0o700);
  }
});

it("reports out-of-space on ENOSPC during staging and preserves the last good copy", async () => {
  await seedBackup();
  await fs.writeFile(path.join(root, MAIN), "trigger enospc");
  const realWriteFile = fs.writeFile.bind(fs);
  let hit = false;
  vi.spyOn(fs, "writeFile").mockImplementation(async (...args) => {
    const targetPath = String(args[0]);
    if (!hit && targetPath.includes(`${path.sep}.incoming${path.sep}`)) {
      hit = true;
      throw Object.assign(new Error("no space"), { code: "ENOSPC" });
    }
    return realWriteFile(...args);
  });

  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 60_000) })).toMatchObject({
    kind: "paused",
    reason: "out-of-space",
  });
  expect(hit).toBe(true);
  expect(await fs.readFile(path.join(lane, "Latest", MAIN), "utf8")).toBe("initial draft");

  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 60_000) })).toMatchObject({ kind: "ready" });
  expect(await fs.readdir(lane)).not.toContain(".incoming");
  expect(await fs.readFile(path.join(lane, "Latest", MAIN), "utf8")).toBe("trigger enospc");
});
