import { openStorage, workspace } from "../workspace";
import { closeExperimentMaps, experimentMap } from "../../experiment-map/server/store";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import lockfile from "proper-lockfile";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { observe } from "./capture";
import { runBackupPass } from "./folder";
import type { Sealed } from "./model";
import type { FolderTarget } from "./target";

const SEAL = ".manuscript-backup.json";
const STAGE = ".manuscript-stage.json";
const RETIRE = ".manuscript-retire.json";
const MAIN = "thesis/main.tex";
const DAY = 86_400_000;
const start = Date.parse("2026-11-20T10:00:00Z");

let tmp: string;
let root: string;
let cacheHome: string | undefined;
const selected = () => workspace({ MANUSCRIPT_ROOT: root, MANUSCRIPT_CACHE_DIR: cacheHome });
let target: FolderTarget;
let lane: string;
let time: number;
const run = () => runBackupPass({ workspace: selected(), target, now: () => time });
const write = async (relative: string, data: string) => {
  const file = path.join(root, relative);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, data);
};
const saved = (relative: string) => fs.readFile(path.join(lane, relative), "utf8");
const seal = async (relative = "Latest") => JSON.parse(await saved(`${relative}/${SEAL}`)) as Sealed;
const saveAs = async (text: string, at = time + DAY) => { time = at; await write(MAIN, text); return run(); };

beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "backup-folder-"));
  cacheHome = undefined;
  root = path.join(tmp, "my-project");
  target = { kind: "folder", cloud: false, parent: path.join(tmp, "backups") };
  time = start;
  await write(MAIN, "first draft");
});
afterEach(async () => { closeExperimentMaps(); await fs.rm(tmp, { recursive: true, force: true }); });

async function initial() {
  expect((await run()).kind).toBe("ready");
  const [name] = await fs.readdir(target.parent);
  lane = path.join(target.parent, name);
  return seal();
}

it("copies only the allow-listed regular files and the last built PDF; a repeat leaves Latest intact", async () => {
  cacheHome = path.join(tmp, "disposable-cache");
  await write("notes/ideas.md", "notes");
  await write("figures/chart.svg", "chart");
  await write("project-words.txt", "word");
  await experimentMap(selected()).commit([{ op: "add-card", card: { id: "good-card", title: "Good card", lane: "other" } }], "agent");
  await write("manuscript/canvas/cards/Wrong.json", "{}");
  await write("thesis/build-untracked/main.pdf", "junk");
  await write("thesis/.manuscript-save-in-progress.tmp", "unpublished");
  await write("notes/.env.private", "secret");
  await write("references/MAIN.AUX", "junk");
  await write("sources/main.log", "junk");
  await write("private.txt", "private");
  await fs.symlink(path.join(root, "private.txt"), path.join(root, "notes", "alias.md"));
  await fs.symlink(path.join(root, "notes"), path.join(root, "findings"));
  const storage = openStorage(selected());
  const build = path.join(storage.cache.dir("latex/builds"), "1790000000000-1");
  const builtAt = "2026-11-20T09:00:00.000Z";
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(path.join(build, "main.pdf"), "%PDF-1.4");
  await fs.writeFile(path.join(build, "record.json"), JSON.stringify({ id: "1790000000000-1", outcome: { kind: "built" }, startedAt: builtAt }));

  const first = await initial();
  expect(first.files.map((file) => file.path)).toEqual([
    "figures/chart.svg", "manuscript/canvas/board.json", "manuscript/canvas/cards/good-card.json",
    "notes/ideas.md", "project-words.txt", "thesis/main.tex",
  ]);
  expect(first.pdf?.builtAt).toBe(builtAt);
  expect(await saved("Latest/Manuscript.pdf")).toBe("%PDF-1.4");
  expect(await saved("Latest/notes/ideas.md")).toBe("notes");
  expect(await fs.readdir(path.join(lane, "Latest", "notes"))).toEqual(["ideas.md"]);
  expect(await saved("Read me.txt")).toContain("copy it from Latest or a dated folder");
  await fs.rm(storage.cacheDir, { recursive: true });
  expect(await run()).toMatchObject({ kind: "up-to-date", copy: { historyCount: 0, pdfBuiltAt: builtAt } });
  expect(await seal()).toEqual(first);

  expect(await saveAs("revised")).toMatchObject({ kind: "ready", copy: { historyCount: 1, pdfBuiltAt: builtAt } });
  expect(await saved("Latest/Manuscript.pdf")).toBe("%PDF-1.4");
  expect(await saved(`History/${first.id}/${MAIN}`)).toBe("first draft");
});

it("reports files changing when the selected PDF disappears before capture", async () => {
  cacheHome = path.join(tmp, "disposable-cache");
  const storage = openStorage(selected());
  const id = "1790000000000-1";
  const build = path.join(storage.cache.dir("latex/builds"), id);
  const pdf = path.join(build, "main.pdf");
  await fs.mkdir(build, { recursive: true });
  await fs.writeFile(pdf, "%PDF-1.4");
  await fs.writeFile(path.join(build, "record.json"), JSON.stringify({ id, outcome: { kind: "built" }, startedAt: new Date(start).toISOString() }));
  const open = fs.open.bind(fs);
  const fault = vi.spyOn(fs, "open").mockImplementation(async (file, ...args) => {
    if (file === pdf) await fs.rm(storage.cacheDir, { recursive: true });
    return open(file, ...args);
  });
  try {
    await expect(observe(storage, null, async () => [])).rejects.toMatchObject({ reason: "files-changing" });
  } finally { fault.mockRestore(); }
});

it("never creates CloudDocs when iCloud is unavailable, even if its parent exists", async () => {
  const cloudDocsRoot = path.join(tmp, "iCloud", "com~apple~CloudDocs");
  await fs.mkdir(path.dirname(cloudDocsRoot));
  target = { kind: "folder", cloud: true, cloudDocsRoot, parent: path.join(cloudDocsRoot, "Manuscript Backups") };
  expect(await run()).toMatchObject({ kind: "paused", reason: "drive-unavailable" });
  expect(await fs.readdir(path.dirname(cloudDocsRoot))).toEqual([]);
  await fs.writeFile(cloudDocsRoot, "not a directory");
  expect(await run()).toMatchObject({ kind: "paused", reason: "drive-unavailable" });
  await fs.unlink(cloudDocsRoot);
  await fs.mkdir(cloudDocsRoot);
  await initial();
  expect(await run()).toMatchObject({ kind: "up-to-date", copy: { folderInDrive: expect.stringMatching(/^iCloud Drive › Manuscript Backups › my-project-[a-f0-9]{8}$/) } });
});

it("uses separate lanes for separate checkouts with the same basename", async () => {
  await initial();
  root = path.join(tmp, "second", "my-project");
  await write(MAIN, "second checkout");
  expect(await run()).toMatchObject({ kind: "ready" });
  expect(await fs.readdir(target.parent)).toHaveLength(2);
  expect(await saved(`Latest/${MAIN}`)).toBe("first draft");
});

it("does not adopt a folder without a matching ownership marker or overwrite its contents", async () => {
  await initial();
  await fs.unlink(path.join(lane, ".manuscript-lane.json"));
  expect(await saveAs("new")).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
  expect(await saved(`Latest/${MAIN}`)).toBe("first draft");
  expect(await fs.readdir(lane)).toContain("Latest");
});

it("returns another-writer while a local lock is held", async () => {
  await initial();
  const local = path.join(selected().dataDir, "backup");
  const unlock = await lockfile.lock(local, { lockfilePath: path.join(local, "writer.lock") });
  try {
    expect(await saveAs("new")).toMatchObject({ kind: "paused", reason: "another-writer" });
    expect(await saved(`Latest/${MAIN}`)).toBe("first draft");
    expect(await fs.readdir(lane)).not.toContain("writer.lock");
    expect(await fs.readdir(local)).toContain("writer.lock");
  } finally { await unlock(); }
  expect(await run()).toMatchObject({ kind: "ready" });
});

it("freezes one board for a pass and exports a concurrent commit on the next pass", async () => {
  const map = experimentMap(selected());
  const first = await map.read();
  const exportFiles = map.exportFiles.bind(map);
  let exports = 0;
  map.exportFiles = async () => {
    const files = await exportFiles();
    if (++exports === 1) await map.commit([{ op: "add-sticky", id: "later", text: "Next pass", tint: "blue" }], "agent");
    return files;
  };
  try {
    await initial();
    expect(exports).toBe(1);
    expect(JSON.parse(await saved("Latest/manuscript/canvas/board.json"))).toEqual(first.board);
    expect(await run()).toMatchObject({ kind: "ready", copy: { historyCount: 1 } });
    expect(JSON.parse(await saved("Latest/manuscript/canvas/board.json")).stickies[0].id).toBe("later");
    expect(await run()).toMatchObject({ kind: "up-to-date" });
  } finally { map.exportFiles = exportFiles; }
});

it("keeps the sealed Latest when the Experiment Map cannot be validated", async () => {
  const first = await initial();
  closeExperimentMaps();
  await fs.unlink(path.join(selected().dataDir, "experiment-map.sqlite"));
  await write(MAIN, "new draft");
  expect(await run()).toMatchObject({ kind: "paused", reason: "experiment-map-unavailable" });
  expect(await seal()).toEqual(first);
  expect(await saved(`Latest/${MAIN}`)).toBe("first draft");
  expect(await fs.readdir(lane)).not.toContain(".incoming");
});

it("retains the existing writer and lane across code checkouts", async () => {
  root = path.join(tmp, "thesis-workspace");
  await write(MAIN, "draft");
  const owner = { format: 1, writerId: "9894f5d8-0000-4000-8000-000000000000", createdAt: new Date(time).toISOString() };
  await write(".manuscript/backup/writer.json", JSON.stringify(owner));
  const existing = path.join(target.parent, "thesis-workspace-9894f5d8");
  await fs.mkdir(existing, { recursive: true });
  const marker = path.join(existing, ".manuscript-lane.json");
  await fs.writeFile(marker, JSON.stringify(owner));
  const before = await fs.stat(marker);
  await initial();
  expect((await fs.stat(marker)).ino).toBe(before.ino);
  expect(JSON.parse(await fs.readFile(path.join(selected().dataDir, "backup/writer.json"), "utf8"))).toEqual(owner);
  expect(path.basename(lane)).toBe("thesis-workspace-9894f5d8");
  expect(JSON.parse(await fs.readFile(path.join(root, ".manuscript/backup/writer.json"), "utf8"))).toEqual(owner);
});

it.each(["store", "writer"])("pauses after losing the bound %s without creating another lane", async (lost) => {
  await initial();
  const before = await seal();
  const file = lost === "store" ? selected().dataDir : path.join(selected().dataDir, "backup/writer.json");
  await fs.rm(file, { recursive: true });
  expect(await saveAs("later draft")).toMatchObject({ kind: "paused", reason: "backup-unavailable" });
  expect(await fs.readdir(target.parent)).toEqual([path.basename(lane)]);
  expect(await seal()).toEqual(before);
  await expect(fs.lstat(file)).rejects.toHaveProperty("code", "ENOENT");
});

it.each(["empty", "missing", "many"] as const)("holds Latest if source deletion is suspicious (%s)", async (kind) => {
  for (let i = 0; i < 6; i++) await write(`notes/${i}.md`, "note");
  const first = await initial();
  if (kind === "empty") await write(MAIN, "");
  else if (kind === "missing") await fs.unlink(path.join(root, MAIN));
  else await fs.rm(path.join(root, "notes"), { recursive: true });
  expect(await run()).toMatchObject({ kind: "paused", reason: "mass-deletion", copy: { capturedAt: first.capturedAt } });
  expect(await seal()).toEqual(first);
  expect(await fs.readdir(lane)).not.toContain(".incoming");
});

it("never installs an empty first backup for a missing project or a linked main file", async () => {
  await fs.unlink(path.join(root, MAIN));
  const missing = path.join(tmp, "absent", "project");
  await fs.mkdir(missing, { recursive: true });
  const gone = workspace({ MANUSCRIPT_ROOT: missing });
  await fs.rmdir(missing);
  expect(await runBackupPass({ workspace: gone, target })).toMatchObject({ kind: "paused", reason: "project-unavailable" });
  await write("elsewhere.tex", "elsewhere");
  await fs.symlink(path.join(root, "elsewhere.tex"), path.join(root, MAIN));
  expect(await run()).toMatchObject({ kind: "paused", reason: "project-unavailable" });
  const [folder] = await fs.readdir(target.parent);
  expect(await fs.readdir(path.join(target.parent, folder))).not.toContain("Latest");
});

describe("recovery", () => {
  async function interruptedStage(archive: boolean, marker: boolean) {
    const first = await initial();
    expect((await saveAs("second draft")).kind).toBe("ready");
    const second = await seal();
    const slot = path.join(lane, ".incoming");
    await fs.rename(path.join(lane, "Latest"), slot);
    if (marker) await fs.copyFile(path.join(slot, SEAL), path.join(slot, STAGE));
    if (!archive) await fs.rename(path.join(lane, "History", first.id), path.join(lane, "Latest"));
    return { first, second, slot };
  }

  it.each([false, true])("completes a sealed copy after a stop (Latest already archived: %s)", async (archived) => {
    const { first, second } = await interruptedStage(archived, true);
    expect(await run()).toMatchObject({ kind: "up-to-date", copy: { historyCount: 1 } });
    expect(await seal()).toEqual(second);
    expect(await seal(`History/${first.id}`)).toEqual(first);
    expect(await fs.readdir(path.join(lane, "Latest"))).not.toContain(STAGE);
    expect(await fs.readdir(lane)).not.toContain(".incoming");
  });

  it("recovers after removing the stage marker, just before installing the sealed folder", async () => {
    const { second } = await interruptedStage(true, false);
    expect(await run()).toMatchObject({ kind: "up-to-date" });
    expect(await seal()).toEqual(second);
  });

  it("removes a partial owned copy with a recognisable claim and preserves Latest", async () => {
    const { first, slot } = await interruptedStage(false, true);
    await fs.unlink(path.join(slot, SEAL));
    await fs.writeFile(path.join(slot, `${SEAL}.tmp`), "incomplete");
    await fs.writeFile(path.join(slot, MAIN), "partial");
    await write(MAIN, "first draft");
    expect(await run()).toMatchObject({ kind: "up-to-date", copy: { historyCount: 0 } });
    expect(await seal()).toEqual(first);
    expect(await fs.readdir(lane)).not.toContain(".incoming");
  });

  it("recovers after the stage directory was created but its claim was not sealed", async () => {
    const first = await initial();
    await fs.mkdir(path.join(lane, ".incoming"));
    await fs.writeFile(path.join(lane, ".incoming", `${STAGE}.tmp`), "partial metadata");
    expect(await run()).toMatchObject({ kind: "up-to-date" });
    expect(await seal()).toEqual(first);
    expect(await fs.readdir(lane)).not.toContain(".incoming");
  });

  it("pauses if a partial stage cannot explain why Latest is missing", async () => {
    const { first, slot } = await interruptedStage(true, true);
    await fs.unlink(path.join(slot, SEAL));
    expect(await run()).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
    expect(await seal(`History/${first.id}`)).toEqual(first);
    expect(await fs.readdir(lane)).toContain(".incoming");
  });

  it("will not delete a foreign file found beside partial payload", async () => {
    const { first, slot } = await interruptedStage(false, true);
    await fs.unlink(path.join(slot, SEAL));
    await fs.writeFile(path.join(slot, "Keep.txt"), "mine");
    expect(await run()).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
    expect(await saved(".incoming/Keep.txt")).toBe("mine");
    expect(await seal()).toEqual(first);
  });

  it.each(["claimed", "payload-removed", "slot-removed"] as const)("recovers retirement at %s", async (boundary) => {
    const first = await initial();
    await saveAs("second");
    await saveAs("third");
    const latest = await seal();
    const archive = path.join(lane, "History", first.id);
    const retiring = path.join(lane, ".retiring");
    await fs.copyFile(path.join(archive, SEAL), path.join(lane, RETIRE));
    if (boundary !== "claimed") {
      await fs.rename(archive, retiring);
      if (boundary === "slot-removed") await fs.rm(retiring, { recursive: true });
      else await fs.unlink(path.join(retiring, MAIN));
    }
    expect(await run()).toMatchObject({ kind: "up-to-date", copy: { historyCount: 1 } });
    expect(await seal()).toEqual(latest);
    expect(await fs.readdir(lane)).not.toContain(".retiring");
    expect(await fs.readdir(lane)).not.toContain(RETIRE);
  });
});

it("prunes clean generations while preserving foreign additions and modified bytes in expired history", async () => {
  const first = await initial();
  await saveAs("second");
  const second = await seal();
  await saveAs("third");
  const third = await seal();
  await fs.writeFile(path.join(lane, "History", first.id, "keep.txt"), "my own");
  await fs.writeFile(path.join(lane, "History", second.id, MAIN), "custom");
  for (let i = 0; i < 9; i++) expect((await saveAs(`future ${i}`)).kind).toBe("ready");
  expect(await saved(`History/${first.id}/keep.txt`)).toBe("my own");
  expect(await saved(`History/${second.id}/${MAIN}`)).toBe("custom");
  expect(await fs.readdir(path.join(lane, "History"))).not.toContain(third.id);
});

it("recognises an evicted Latest payload and preserves evicted history during pruning", async () => {
  await write("notes/ideas.md", "ideas");
  await write("notes/_draft.md", "draft");
  const first = await initial();
  await fs.rename(path.join(lane, "Latest", "notes", "ideas.md"), path.join(lane, "Latest", "notes", ".ideas.md.icloud"));
  await fs.rename(path.join(lane, "Latest", "notes", "_draft.md"), path.join(lane, "Latest", "notes", "._draft.md.icloud"));
  expect(await run()).toMatchObject({ kind: "up-to-date" });
  for (let i = 0; i < 9; i++) expect((await saveAs(`new ${i}`)).kind).toBe("ready");
  expect(await saved(`History/${first.id}/notes/.ideas.md.icloud`)).toBe("ideas");
  expect(await saved(`History/${first.id}/notes/._draft.md.icloud`)).toBe("draft");
});

it("pauses and preserves Latest when a file inside Latest is altered externally", async () => {
  await initial();
  await fs.writeFile(path.join(lane, "Latest", MAIN), "edited externally");
  expect(await run()).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
  expect(await saved(`Latest/${MAIN}`)).toBe("edited externally");
});

it("ignores Finder metadata (.DS_Store and ._*) in Latest, History and expired history folders", async () => {
  await write(".DS_Store", "repo-finder");
  await write("thesis/._thesis.tex", "repo-appledouble");
  await write("notes/._n.md", "repo-appledouble");
  const first = await initial();
  expect(first.files.map((file) => file.path)).toEqual(["manuscript/canvas/board.json", MAIN]);
  expect(await fs.readdir(path.join(lane, "Latest", "thesis"))).toEqual(["main.tex"]);
  await saveAs("second");
  await fs.writeFile(path.join(lane, "Latest", ".DS_Store"), "finder");
  await fs.writeFile(path.join(lane, "Latest", "thesis", ".DS_Store"), "finder");
  await fs.writeFile(path.join(lane, "Latest", "thesis", "._main.tex"), "appledouble");
  await fs.writeFile(path.join(lane, "History", ".DS_Store"), "finder");
  await fs.writeFile(path.join(lane, "History", "._index"), "appledouble");
  await fs.writeFile(path.join(lane, "History", first.id, ".DS_Store"), "finder");
  await fs.writeFile(path.join(lane, "History", first.id, "thesis", "._main.tex"), "appledouble");
  expect(await run()).toMatchObject({ kind: "up-to-date", copy: { historyCount: 1 } });
  for (let i = 0; i < 9; i++) expect((await saveAs(`next ${i}`)).kind).toBe("ready");
  expect(await fs.readdir(path.join(lane, "History"))).not.toContain(first.id);
});

it.each([
  ["Latest", ".DS_Store", "dir"],
  ["Latest", "._x", "dir"],
  ["Latest", ".DS_Store", "symlink"],
  ["Latest", "._x", "symlink"],
  ["History", ".DS_Store", "dir"],
  ["History", "._x", "dir"],
  ["History", ".DS_Store", "symlink"],
  ["History", "._x", "symlink"],
  ["Latest", ".ds_store", "file"],
  ["Latest", ".DS_STORE", "file"],
  ["History", ".ds_store", "file"],
  ["History", ".DS_STORE", "file"],
] as const)("pauses on non-matching Finder-like %s/%s (%s)", async (slot, name, kind) => {
  await initial();
  await saveAs("second");
  const entry = path.join(lane, slot, name);
  if (kind === "dir") await fs.mkdir(entry);
  else if (kind === "symlink") await fs.symlink(path.join(root, MAIN), entry);
  else await fs.writeFile(entry, "x");
  expect(await run()).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
});

it("still pauses on a tampered main.tex beside a .DS_Store in Latest", async () => {
  await initial();
  await fs.writeFile(path.join(lane, "Latest", ".DS_Store"), "finder");
  await fs.writeFile(path.join(lane, "Latest", MAIN), "tampered");
  expect(await run()).toMatchObject({ kind: "paused", reason: "unrecognised-folder" });
});

it("accepts a mass deletion or emptied main.tex when acknowledged, refuses missing main.tex, and follows normal History pruning", async () => {
  for (let i = 0; i < 6; i++) await write(`notes/n${i}.md`, `note ${i}`);
  const first = await initial();
  for (let i = 0; i < 6; i++) await fs.unlink(path.join(root, `notes/n${i}.md`));
  expect(await run()).toMatchObject({ kind: "paused", reason: "mass-deletion" });
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 5 * 60_000), allowMassDeletion: true })).toMatchObject({
    kind: "ready",
    copy: { fileCount: 2, historyCount: 1 },
  });
  expect(await saved(`History/${first.id}/notes/n0.md`)).toBe("note 0");
  await expect(fs.stat(path.join(lane, "Latest/notes/n0.md"))).rejects.toThrow();

  await write(MAIN, "same-day one");
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 5 * 60_000) })).toMatchObject({ kind: "ready" });
  expect(await fs.readdir(path.join(lane, "History"))).toContain(first.id);
  await write(MAIN, "same-day two");
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 5 * 60_000) })).toMatchObject({ kind: "ready" });
  expect(await fs.readdir(path.join(lane, "History"))).not.toContain(first.id);

  await write(MAIN, "");
  expect(await run()).toMatchObject({ kind: "paused", reason: "mass-deletion" });
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 5 * 60_000), allowMassDeletion: true })).toMatchObject({
    kind: "ready",
  });
  expect(await saved(`Latest/${MAIN}`)).toBe("");

  await write(MAIN, "restored");
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 5 * 60_000) })).toMatchObject({ kind: "ready" });
  await fs.unlink(path.join(root, MAIN));
  expect(await runBackupPass({ workspace: selected(), target, now: () => (time += 5 * 60_000), allowMassDeletion: true })).toMatchObject({
    kind: "paused",
    reason: "mass-deletion",
    detail: expect.stringContaining("Restore thesis/main.tex"),
  });
  expect(await saved(`Latest/${MAIN}`)).toBe("restored");
});
