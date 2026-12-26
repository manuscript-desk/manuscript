import fs from "node:fs/promises";
import path from "node:path";
import { holdTree, type TreeHold } from "../lock";
import type { Storage } from "../workspace/index.ts";
import { cancelAutosave } from "./autosave-state";
import { parsedDiff } from "./patch";
import { blobHash, buildTree, gitText, readHistory, setTip, tipOf, treeEntries, writeHistory, type Entry, type Git } from "./repository";
import { assertHistoryPath, gitMode, inScope, pathState, readWorking, removeWorking, writeWorking } from "./scope";
import { HistoryError, snapshotKinds, type RestoreResult, type Snapshot, type SnapshotKind } from "./types";

type Capture = Pick<Snapshot, "kind" | "label" | "runId" | "conversationId"> & { force?: boolean; hold?: TreeHold };
type Filter = { path?: string; kind?: SnapshotKind; limit?: number };
const snapshotId = /^[a-f0-9]{40}$/;

function parseSnapshot(id: string, message: string): Snapshot {
  const json = message.slice(message.indexOf("\n\n") + 2).trim();
  let data: Omit<Snapshot, "id">;
  try { data = JSON.parse(json); }
  catch { throw new HistoryError(409, "A version in history could not be read."); }
  if (!data || !snapshotKinds.includes(data.kind) || !snapshotId.test(data.tree) ||
      typeof data.label !== "string" || typeof data.createdAt !== "string" || !Array.isArray(data.changedPaths)) {
    throw new HistoryError(409, "A version in history could not be read.");
  }
  return { ...data, id };
}

async function snapshotAt(git: Git, id: string): Promise<Snapshot> {
  if (!snapshotId.test(id) || (await gitText(git, ["cat-file", "--batch-check=%(objecttype)"], id + "\n")).trim() !== "commit") {
    throw new HistoryError(404, "That version was not found.");
  }
  return parseSnapshot(id, await gitText(git, ["show", "-s", "--format=%B", "--no-show-signature", id]));
}

export async function changesBetween(git: Git, before: string, after: string): Promise<string[]> {
  return (await gitText(git, ["diff-tree", "-r", "--name-only", "--no-renames", "-z", before, after, "--"]))
    .split("\0").filter(Boolean).sort();
}

async function record(git: Git, tree: string, options: Capture): Promise<Snapshot | null> {
  for (;;) {
    const parentId = await tipOf(git);
    const parent = parentId ? await snapshotAt(git, parentId) : null;
    const { kind, force, runId, conversationId } = options;
    if (kind !== "manual" && !force && tree === parent?.tree) return null;
    const label = options.label.trim();
    const changedPaths = parent ? await changesBetween(git, parent.tree, tree) : [...(await treeEntries(git, tree)).keys()].sort();
    const data = { parentId, tree, kind, label, runId, conversationId, createdAt: new Date().toISOString(), changedPaths };
    const id = (await gitText(git, ["commit-tree", tree, ...(parentId ? ["-p", parentId] : [])],
      label.replace(/[\r\n]+/g, " ") + "\n\n" + JSON.stringify(data) + "\n")).trim();
    if (await setTip(git, id, parentId)) return { ...data, id };
  }
}

async function buildCurrent(storage: Storage, git: Git) {
  const tip = await tipOf(git);
  return buildTree(storage, git, tip ?? undefined);
}

export function capture(storage: Storage, options: Capture & ({ kind: "manual" } | { force: true })): Promise<Snapshot>;
export function capture(storage: Storage, options: Capture): Promise<Snapshot | null>;
export function capture(storage: Storage, options: Capture): Promise<Snapshot | null> {
  const save = () => writeHistory(storage, async (git) => record(git, await buildCurrent(storage, git), options));
  if (options.hold) {
    if (options.hold.storage.key !== storage.key) throw new HistoryError(409, "The write lock belongs to a different workspace.");
    return save();
  }
  return holdTree(storage, "a version save", save);
}

export async function list(storage: Storage, filter: Filter = {}): Promise<Snapshot[]> {
  const file = filter.path === undefined ? undefined : assertHistoryPath(filter.path, true);
  return await readHistory(storage, async (git) => {
    const tip = await tipOf(git);
    if (!tip) return [];
    const fields = (await gitText(git, ["log", "-z", "--format=%H%x00%B", "--no-show-signature", tip])).split("\0");
    const result: Snapshot[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      if (filter.limit !== undefined && result.length >= filter.limit) break;
      const item = parseSnapshot(fields[i], fields[i + 1]);
      if (filter.kind && item.kind !== filter.kind) continue;
      if (file && !item.changedPaths.some((p) => p === file || p.startsWith(file + "/"))) continue;
      result.push(item);
    }
    return result;
  }) ?? [];
}

export async function diff(storage: Storage, fromId: string, to: string | "working", paths?: string[]) {
  const files = paths?.map((p) => assertHistoryPath(p, true));
  const result = await readHistory(storage, async (git) => {
    const from = await snapshotAt(git, fromId);
    const after = to === "working" ? await buildCurrent(storage, git) : (await snapshotAt(git, to)).tree;
    return (await parsedDiff(git, from.tree, after, files)).map((file) => file.change);
  });
  if (!result) throw new HistoryError(404, "That version was not found.");
  return result;
}

export async function restore(storage: Storage, snapshot: string, paths?: string[]): Promise<RestoreResult> {
  const selected = paths?.map((p) => assertHistoryPath(p));
  return holdTree(storage, "a restore", async () => {
    const result = await readHistory(storage, async (git) => {
      const target = await snapshotAt(git, snapshot);
      const current = await buildCurrent(storage, git);
      const [before, after] = await Promise.all([treeEntries(git, current), treeEntries(git, target.tree)]);
      const changed = (selected ?? [...new Set([...before.keys(), ...after.keys()])]).filter((file) => {
        const a = before.get(file), b = after.get(file);
        return a?.oid !== b?.oid || a?.mode !== b?.mode;
      });
      const removals = new Set(changed.filter((file) => !after.has(file)));
      const writes = [...new Set(changed.filter((file) => after.has(file)))].sort();
      const removedPaths = [...removals].sort();
      const emptyDirs = new Set<string>();
      async function prepareDir(absolute: string) {
        const location = path.relative(storage.root, absolute);
        const conflict = () => new HistoryError(409, `${location} contains files outside this replacement.`);
        for (const name of await fs.readdir(absolute)) {
          const file = `${location}/${name}`;
          if (!inScope(file)) throw conflict();
          const { stat } = await pathState(storage.root, file);
          if (stat?.isDirectory()) await prepareDir(path.join(absolute, name));
          else if (stat && !removals.has(file)) throw conflict();
        }
        emptyDirs.add(absolute);
      }
      for (const file of new Set([...(selected ?? []), ...writes])) {
        const { target: location, stat, blocked } = await pathState(storage.root, file);
        if (blocked && !removals.has(blocked)) throw new HistoryError(409, `${blocked} occupies a folder needed for this replacement.`);
        if (stat?.isDirectory() && after.has(file)) await prepareDir(location);
        else if (stat?.isDirectory() && selected?.includes(file)) throw new HistoryError(400, "Choose a file rather than a folder.");
      }
      async function checked(file: string, entry: Entry | undefined) {
        const onDisk = await readWorking(storage.root, file);
        if (onDisk ? !entry || blobHash(onDisk.bytes) !== entry.oid || gitMode(onDisk.stat) !== entry.mode : entry) {
          throw new HistoryError(409, `${file} changed while preparing the replacement. Try again.`);
        }
        return onDisk?.stat ?? null;
      }
      const expected = new Map(await Promise.all([...removedPaths, ...writes].map(async (file) => [file, await checked(file, before.get(file))] as const)));
      cancelAutosave(storage);
      const safetySnapshot = await record(git, current, { kind: "before-restore", label: "Before restore", force: current !== target.tree });
      for (const file of removedPaths) await removeWorking(storage.root, file, expected.get(file)!);
      for (const dir of emptyDirs) await fs.rmdir(dir);
      for (const file of writes) {
        const entry = after.get(file)!;
        const bytes = await git(["cat-file", "blob", entry.oid]);
        await writeWorking(storage.root, file, bytes, entry.mode, expected.get(file));
      }
      return { safetySnapshot, restoredPaths: writes, removedPaths };
    });
    if (!result) throw new HistoryError(404, "That version was not found.");
    return result;
  });
}
