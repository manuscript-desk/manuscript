import { randomBytes } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import lockfile from "proper-lockfile";
import { instant, ownerSchema, writerIdSchema, type BackupOwner } from "../workspace/owner.ts";
import { z } from "zod";
import { asStorage, openStorage, type Storage, type StorageInput, type Workspace } from "../workspace/index.ts";
import { BUILD_ID, isBuildTime } from "../latex/latest-pdf";
import { BackupProblem, boardFiles, captureFingerprint, codeOf, digestFile, lstatOrNull, lstatWithin, observe, statSignature, type Capture } from "./capture";
import {
  expiredHistory, GENERATION_ID, isFinderMetadata, MAIN, nextStep, parseBackupPath, parseIcloudPlaceholder, PDF, SHA256,
  shouldHoldForMassDeletion, type GenerationId, type Layout, type RelPath, type Sealed,
} from "./model";
import { BACKUP_ROOT_NAME, type FolderTarget } from "./target";
import type { BackupCopy, BackupIssue } from "./types";

const LANE = ".manuscript-lane.json";
const SEAL = ".manuscript-backup.json";
const STAGE = ".manuscript-stage.json";
const RETIRE = ".manuscript-retire.json";
const README = "Read me.txt";
const READ_ME = [
  "Latest is the most recent copy of your manuscript files.",
  "Open Latest/Manuscript.pdf to read the last successfully built PDF, if there is one.",
  "History contains dated copies. To recover a file, copy it from Latest or a dated folder back into your project.",
  "To recover an Experiment Map into a workspace with no board, run npm run board -- import <folder> with the saved manuscript/canvas folder.",
  "You can find these folders in Finder or in the Files app on iPhone when iCloud Drive has synced them.",
  "",
].join("\n");

const digest = z.string().regex(SHA256);
const generation = z.string().regex(GENERATION_ID);
const size = z.number().int().nonnegative();
const sealSchema = z.strictObject({
  format: z.literal(1), id: generation, parent: generation.nullable(), writerId: writerIdSchema,
  capturedAt: instant, fingerprint: digest, fileCount: size, totalBytes: size,
  pdf: z.strictObject({ build: z.string().regex(BUILD_ID), builtAt: z.string().refine(isBuildTime), bytes: size, digest }).nullable(),
  files: z.array(z.strictObject({ path: z.string().refine((value) => parseBackupPath(value) !== null), bytes: size, digest })),
});

type RunOptions = { workspace: Workspace; target: FolderTarget; now?: () => number; allowMassDeletion?: boolean };
type PassResult =
  | { kind: "ready" | "up-to-date"; copy: BackupCopy }
  | { kind: "paused"; reason: BackupIssue; detail?: string; copy: BackupCopy | null };

const foreign = () => new BackupProblem("unrecognised-folder");
const unavailable = () => new BackupProblem("backup-unavailable");

export function backupIssue(error: unknown): BackupIssue {
  if (error instanceof BackupProblem) return error.reason;
  switch (codeOf(error)) {
    case "ELOCKED":
    case "ECOMPROMISED": return "another-writer";
    case "EPERM":
    case "EACCES":
    case "EROFS": return "permission-denied";
    case "ENOSPC":
    case "EDQUOT": return "out-of-space";
    default: return "backup-unavailable";
  }
}

async function directory(dir: string, create = false): Promise<boolean> {
  if (create) await fs.mkdir(dir, { mode: 0o700 }).catch((error) => {
    if (codeOf(error) !== "EEXIST") throw error;
  });
  const stat = await lstatOrNull(dir);
  if (!stat) return false;
  if (!stat.isDirectory()) throw foreign();
  return true;
}

async function requireDrive(target: FolderTarget) {
  if (target.cloud && !(await lstatOrNull(target.cloudDocsRoot))?.isDirectory()) {
    throw new BackupProblem("drive-unavailable");
  }
}

async function readJson<T>(dir: string, name: string, schema: z.ZodType<T>): Promise<T | null> {
  const file = path.join(dir, name);
  const stat = await lstatOrNull(file);
  if (!stat) {
    if ((await lstatOrNull(path.join(dir, `.${name}.icloud`)))?.isFile()) throw unavailable();
    return null;
  }
  if (!stat.isFile()) throw foreign();
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat({ bigint: true });
    if (!opened.isFile() || opened.dev !== stat.dev || opened.ino !== stat.ino) throw foreign();
    let value: unknown;
    try { value = JSON.parse(await handle.readFile("utf8")); }
    catch (error) { if (error instanceof SyntaxError) throw foreign(); throw error; }
    const result = schema.safeParse(value);
    if (!result.success) throw foreign();
    return result.data;
  } finally { await handle.close(); }
}

async function unlinkPlain(dir: string, name: string) {
  const file = path.join(dir, name);
  const stat = await lstatOrNull(file);
  if (!stat) return;
  if (!stat.isFile()) throw foreign();
  await fs.unlink(file);
}

async function atomicJson(dir: string, name: string, value: unknown) {
  const tmp = `${name}.tmp`;
  await fs.writeFile(path.join(dir, tmp), `${JSON.stringify(value)}\n`, { flag: "wx", mode: 0o600 });
  await fs.rename(path.join(dir, tmp), path.join(dir, name));
}

async function localOwner({ state }: Storage): Promise<BackupOwner | null> {
  if (state.verifiedOwner) return state.verifiedOwner();
  await state.ensure("read");
  if (!(await directory(state.base))) return null;
  const dir = state.dir("backup");
  if (!(await directory(dir))) return null;
  return readJson(dir, "writer.json", ownerSchema);
}

function laneName(root: string, writerId: string) {
  const slug = path.basename(root).normalize("NFKD").toLowerCase().replace(/[^a-z0-9-]+/g, "-")
    .slice(0, 64).replace(/^-+|-+$/g, "");
  return `${slug || "manuscript"}-${writerId.slice(0, 8)}`;
}

async function findLane(root: string, target: FolderTarget, owner: BackupOwner, create: boolean): Promise<string> {
  await requireDrive(target);
  if (create && !target.cloud) await fs.mkdir(target.parent, { recursive: true, mode: 0o700 });
  if (!(await directory(target.parent, create && target.cloud))) throw unavailable();
  const lane = path.join(target.parent, laneName(root, owner.writerId));
  if (!(await directory(lane, create))) throw unavailable();
  const marker = await readJson(lane, LANE, ownerSchema);
  if (marker !== null) {
    if (marker.writerId !== owner.writerId) throw foreign();
    return lane;
  }
  if (!create) throw foreign();
  const contents = await fs.readdir(lane);
  if (contents.some((name) => name !== `${LANE}.tmp`)) throw foreign();
  if (contents.length) {
    const temporary = await readJson(lane, `${LANE}.tmp`, ownerSchema);
    if (temporary?.writerId !== owner.writerId) throw foreign();
    await fs.rename(path.join(lane, `${LANE}.tmp`), path.join(lane, LANE));
  } else await atomicJson(lane, LANE, owner);
  return lane;
}

export async function ownedLane(input: StorageInput, target: FolderTarget): Promise<string> {
  await requireDrive(target);
  const storage = asStorage(input);
  const canonical = await fs.realpath(storage.root);
  const owner = await localOwner(storage);
  if (!owner) throw unavailable();
  return findLane(canonical, target, owner, false);
}

async function readSeal(dir: string, name: string, writerId: string): Promise<Sealed | null> {
  const disk = await readJson(dir, name, sealSchema);
  if (!disk) return null;
  const seal = disk as Sealed;
  if (seal.writerId !== writerId || seal.id === seal.parent || seal.fileCount !== seal.files.length ||
      !seal.files.some((file) => file.path === MAIN) ||
      seal.files.some(({ path }, index) => index > 0 && path <= seal.files[index - 1].path) ||
      seal.files.reduce((total, file) => total + file.bytes, seal.pdf?.bytes ?? 0) !== seal.totalBytes ||
      captureFingerprint(seal.files, seal.pdf) !== seal.fingerprint) throw foreign();
  return seal;
}

function payload(seal: Sealed) {
  const files = new Map<string, { bytes: number; digest: string }>(seal.files.map((file) => [file.path, file]));
  if (seal.pdf) files.set(PDF, seal.pdf);
  return files;
}

type Existing = { path: string; evicted: boolean; ignored?: boolean; stamp: string };
async function inspectPayload(
  dir: string,
  seal: Sealed | null,
  metadata: readonly string[],
): Promise<{ dirs: string[]; files: Existing[]; unexpected: boolean }> {
  const allowed = payloadPaths(seal, metadata);
  const dirs: string[] = [];
  const files: Existing[] = [];
  let unexpected = false;
  async function walk(prefix: string) {
    const current = prefix ? await lstatWithin(dir, prefix) : await lstatOrNull(dir);
    if (!current?.isDirectory()) throw foreign();
    for (const name of await fs.readdir(path.join(dir, prefix))) {
      const key = prefix ? `${prefix}/${name}` : name;
      const stat = await lstatWithin(dir, key);
      if (stat?.isDirectory() && allowed.dirs.has(key)) {
        await walk(key);
        dirs.push(key);
      } else if (stat?.isFile()) {
        const placeholder = parseIcloudPlaceholder(name);
        const original = placeholder && (prefix ? `${prefix}/${placeholder}` : placeholder);
        if (allowed.files.has(key)) files.push({ path: key, evicted: false, stamp: statSignature(stat) });
        else if (original && allowed.files.has(original)) files.push({ path: key, evicted: true, stamp: statSignature(stat) });
        else if (isFinderMetadata(name)) files.push({ path: key, evicted: false, ignored: true, stamp: statSignature(stat) });
        else unexpected = true;
      } else unexpected = true;
    }
  }
  await walk("");
  return { dirs, files, unexpected };
}

function payloadPaths(seal: Sealed | null, metadata: readonly string[]) {
  const files = new Set([...metadata, ...(seal ? payload(seal).keys() : [])]);
  const dirs = new Set<string>();
  for (const file of files) {
    for (let dir = path.posix.dirname(file); dir !== "."; dir = path.posix.dirname(dir)) dirs.add(dir);
  }
  return { files, dirs };
}

async function fullPayloadPresent(dir: string, seal: Sealed, metadata: readonly string[]) {
  const inventory = await inspectPayload(dir, seal, metadata);
  if (inventory.unexpected) throw foreign();
  for (const name of payload(seal).keys()) {
    const file = await lstatWithin(dir, name);
    const marker = await lstatWithin(dir, path.posix.join(path.posix.dirname(name), `.${path.posix.basename(name)}.icloud`));
    if (!file?.isFile() && !marker?.isFile()) throw foreign();
  }
}

async function removeTree(dir: string, inventory: Awaited<ReturnType<typeof inspectPayload>>, last: readonly string[]) {
  if (inventory.unexpected) throw foreign();
  async function removeFile(file: Existing) {
    const stat = await lstatWithin(dir, file.path);
    if (!stat?.isFile() || statSignature(stat) !== file.stamp) throw foreign();
    await fs.unlink(path.join(dir, file.path));
  }
  for (const file of inventory.files) {
    if (!last.includes(file.path)) await removeFile(file);
  }
  for (const sub of inventory.dirs) {
    if (!(await lstatWithin(dir, sub))?.isDirectory()) throw foreign();
    await fs.rmdir(path.join(dir, sub));
  }
  for (const file of inventory.files) {
    if (last.includes(file.path)) await removeFile(file);
  }
  await fs.rmdir(dir);
}

async function ensureParents(stage: string, relative: string) {
  if (!(await directory(stage))) throw unavailable();
  let dir = stage;
  for (const segment of relative.split("/").slice(0, -1)) {
    dir = path.join(dir, segment);
    if (!(await directory(dir, true))) throw unavailable();
  }
}

function openLane(lane: string, writerId: string, guard: () => Promise<void>) {
  const latestDir = path.join(lane, "Latest");
  const historyDir = path.join(lane, "History");
  const incoming = path.join(lane, ".incoming");
  const retiring = path.join(lane, ".retiring");

  async function inspect(): Promise<Layout> {
    if (!(await directory(lane))) throw unavailable();
    const latestExists = await directory(latestDir);
    const latest = latestExists ? await readSeal(latestDir, SEAL, writerId) : null;
    if (latestExists && !latest) throw foreign();
    if (latest) await fullPayloadPresent(latestDir, latest, [SEAL]);
    const history = new Map<GenerationId, Sealed>();
    if (await directory(historyDir)) {
      for (const name of await fs.readdir(historyDir)) {
        const dir = path.join(historyDir, name);
        if (isFinderMetadata(name) && (await lstatOrNull(dir))?.isFile()) continue;
        if (!GENERATION_ID.test(name) || !(await directory(dir))) throw foreign();
        const seal = await readSeal(dir, SEAL, writerId);
        if (!seal || seal.id !== name || seal.id === latest?.id) throw foreign();
        history.set(seal.id, seal);
      }
    }
    let stage: Layout["stage"] = { kind: "none" };
    if (await directory(incoming)) {
      const seal = await readSeal(incoming, SEAL, writerId);
      if (seal) {
        const claim = await readSeal(incoming, STAGE, writerId);
        if (claim && JSON.stringify(claim) !== JSON.stringify(seal)) throw foreign();
        if (seal.id === latest?.id || history.has(seal.id)) throw foreign();
        await fullPayloadPresent(incoming, seal, [STAGE, SEAL]);
      }
      stage = seal ? { kind: "sealed", seal } : { kind: "partial-owned" };
    }
    const claim = await readSeal(lane, RETIRE, writerId);
    const retireExists = await directory(retiring);
    if (retireExists && !claim) throw foreign();
    if (retireExists && claim && (claim.id === latest?.id || claim.id === latest?.parent || history.has(claim.id))) throw foreign();
    return { latest, history, stage, retiring: claim ? "owned-retiring" : "none" };
  }

  async function removePartial() {
    const claim = await readSeal(incoming, STAGE, writerId);
    const metadata = claim ? [STAGE, `${SEAL}.tmp`] : [`${STAGE}.tmp`];
    const inventory = await inspectPayload(incoming, claim, metadata);
    if (inventory.files.some((file) => file.evicted)) throw unavailable();
    await removeTree(incoming, inventory, claim ? [STAGE] : []);
  }

  async function unchanged(dir: string, seal: Sealed, allowMissing = false) {
    const inventory = await inspectPayload(dir, seal, [SEAL]);
    if (inventory.unexpected) return null;
    if (inventory.files.some((file) => file.evicted)) {
      if (allowMissing) throw unavailable();
      return null;
    }
    const expected = payload(seal);
    const tracked = inventory.files.filter((file) => !file.ignored);
    if (!allowMissing && tracked.length !== expected.size + 1) return null;
    for (const file of tracked) {
      if (file.path === SEAL) {
        const current = await readSeal(dir, SEAL, writerId);
        if (JSON.stringify(current) !== JSON.stringify(seal)) return null;
        continue;
      }
      const entry = expected.get(file.path);
      if (!entry) return null;
      try {
        const actual = await digestFile(dir, file.path);
        if (actual.bytes !== entry.bytes || actual.digest !== entry.digest) return null;
      } catch (error) {
        if (error instanceof BackupProblem && error.reason === "files-changing") return null;
        throw error;
      }
    }
    return inventory;
  }

  async function finishRetire(layout: Layout, claim?: Sealed) {
    const seal = claim ?? await readSeal(lane, RETIRE, writerId);
    if (!seal) throw foreign();
    const from = path.join(historyDir, seal.id);
    if (!(await directory(retiring)) && layout.latest && layout.latest.parent !== seal.id &&
        layout.history.has(seal.id) && await unchanged(from, seal)) {
      await guard();
      await fs.rename(from, retiring);
    }
    if (await directory(retiring)) {
      const contents = await unchanged(retiring, seal, true);
      if (!contents) throw foreign();
      await guard();
      await removeTree(retiring, contents, [SEAL]);
    }
    await unlinkPlain(lane, RETIRE);
  }

  async function reconcile(): Promise<Layout> {
    for (;;) {
      const layout = await inspect();
      const step = nextStep(layout);
      await guard();
      switch (step.kind) {
        case "stable":
          await unlinkPlain(lane, `${RETIRE}.tmp`);
          return layout;
        case "pause": throw foreign();
        case "finish-retire": await finishRetire(layout); break;
        case "remove-partial": await removePartial(); break;
        case "archive-latest":
          if (!(await directory(historyDir, true))) throw unavailable();
          await fs.rename(latestDir, path.join(historyDir, step.id));
          break;
        case "install":
          await unlinkPlain(incoming, STAGE);
          await fs.rename(incoming, latestDir);
          break;
      }
    }
  }

  async function stage(root: string, captured: Capture, parent: GenerationId | null, now: number, verify: () => Promise<Capture | null>) {
    const capturedAt = new Date(now).toISOString();
    const id = `${capturedAt.slice(0, 19).replace("T", "_").replaceAll(":", "-")}Z-${randomBytes(4).toString("hex")}` as GenerationId;
    const { files, pdf, fingerprint, pdfSource } = captured;
    const seal: Sealed = {
      format: 1, id, parent, writerId, capturedAt, fingerprint, fileCount: files.length,
      totalBytes: files.reduce((sum, file) => sum + file.bytes, pdf?.bytes ?? 0), pdf, files,
    };
    await guard();
    if (!(await directory(historyDir, true))) throw unavailable();
    await fs.mkdir(incoming, { mode: 0o700 });
    await atomicJson(incoming, STAGE, seal);
    for (const [relative, expected] of payload(seal)) {
      await guard();
      await ensureParents(incoming, relative);
      const bytes = captured.inline.get(relative as RelPath);
      if (bytes) {
        await fs.writeFile(path.join(incoming, relative), bytes, { flag: "wx", mode: 0o600 });
        const staged = await digestFile(incoming, relative);
        if (staged.bytes !== expected.bytes || staged.digest !== expected.digest) throw unavailable();
        continue;
      }
      const from = relative === PDF ? pdfSource : { root, relative };
      if (!from) throw unavailable();
      if (from.root === latestDir &&
          !(await lstatWithin(latestDir, from.relative)) &&
          (await lstatWithin(latestDir, path.posix.join(path.posix.dirname(from.relative), `.${path.posix.basename(from.relative)}.icloud`)))?.isFile()) {
        throw unavailable();
      }
      const actual = await digestFile(from.root, from.relative, path.join(incoming, relative));
      if (actual.bytes !== expected.bytes || actual.digest !== expected.digest) throw new BackupProblem("files-changing");
    }
    if ((await verify())?.fingerprint !== fingerprint) throw new BackupProblem("files-changing");
    const readme = await lstatOrNull(path.join(lane, README));
    if (readme && !readme.isFile()) throw foreign();
    if (!readme && !(await lstatOrNull(path.join(lane, `.${README}.icloud`)))?.isFile()) {
      await fs.writeFile(path.join(lane, README), READ_ME, { flag: "wx", mode: 0o600 });
    }
    await guard();
    await atomicJson(incoming, SEAL, seal);
  }

  async function prune(layout: Layout): Promise<Layout> {
    if (!layout.latest) return layout;
    for (const id of expiredHistory(layout.history, layout.latest)) {
      const seal = layout.history.get(id);
      if (!seal) continue;
      const folder = path.join(historyDir, id);
      if (!await unchanged(folder, seal)) continue;
      await guard();
      await atomicJson(lane, RETIRE, seal);
      await fs.rename(folder, retiring);
      await finishRetire(layout, seal);
      layout.history.delete(id);
    }
    return layout;
  }

  async function verifyLatest(seal: Sealed) {
    const inventory = await inspectPayload(latestDir, seal, [SEAL]);
    if (inventory.unexpected) throw foreign();
    const expected = payload(seal);
    const seen = new Set<string>();
    for (const file of inventory.files) {
      if (file.ignored) continue;
      if (file.path === SEAL) {
        const current = await readSeal(latestDir, SEAL, writerId);
        if (JSON.stringify(current) !== JSON.stringify(seal)) throw foreign();
        continue;
      }
      if (file.evicted) {
        const placeholder = parseIcloudPlaceholder(path.posix.basename(file.path));
        if (!placeholder) throw foreign();
        const dirPart = path.posix.dirname(file.path);
        const original = dirPart === "." ? placeholder : `${dirPart}/${placeholder}`;
        if (!expected.has(original)) throw foreign();
        seen.add(original);
        continue;
      }
      const entry = expected.get(file.path);
      if (!entry) throw foreign();
      const actual = await digestFile(latestDir, file.path);
      if (actual.bytes !== entry.bytes || actual.digest !== entry.digest) throw foreign();
      seen.add(file.path);
    }
    if (seen.size !== expected.size) throw foreign();
  }

  return { latestDir, reconcile, verifyLatest, stage, prune };
}

function copyFacts(target: FolderTarget, lanePath: string, { latest, history }: Layout): BackupCopy | null {
  if (!latest) return null;
  const label = target.cloud ? `iCloud Drive › ${BACKUP_ROOT_NAME}` : "Backup folder";
  return {
    folderInDrive: `${label} › ${path.basename(lanePath)}`, capturedAt: latest.capturedAt,
    pdfBuiltAt: latest.pdf?.builtAt ?? null, fileCount: latest.fileCount, historyCount: history.size,
  };
}

export async function runBackupPass({ workspace, target, now = Date.now, allowMassDeletion = false }: RunOptions): Promise<PassResult> {
  const storage = openStorage(workspace);
  let root = storage.root;
  let copy: BackupCopy | null = null;
  let release: (() => Promise<void>) | undefined;
  let compromised = false;
  const guard = async () => { await storage.state.ensure(); if (compromised) throw new BackupProblem("another-writer"); };
  try {
    try {
      root = await fs.realpath(root);
      if (!(await fs.stat(root)).isDirectory()) throw new BackupProblem("project-unavailable");
      await fs.access(root, constants.R_OK | constants.X_OK);
    } catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(codeOf(error) ?? "")) throw new BackupProblem("project-unavailable");
      throw error;
    }
    await storage.state.ensure();
    const local = storage.state.dir("backup");
    if (!(await directory(local, true))) throw unavailable();
    release = await lockfile.lock(local, {
      lockfilePath: path.join(local, "writer.lock"), stale: 60_000, retries: 0,
      onCompromised: () => { compromised = true; },
    });

    const owner = await localOwner(storage);
    if (!owner) throw unavailable();
    const lanePath = await findLane(root, target, owner, true);
    const lane = openLane(lanePath, owner.writerId, guard);
    const previous = await lane.reconcile();
    copy = copyFacts(target, lanePath, previous);
    const latest = previous.latest;
    if (latest) await lane.verifyLatest(latest);
    const prior = latest
      ? {
          root: lane.latestDir,
          pdf: latest.pdf,
        }
      : null;
    let frozen: ReturnType<typeof boardFiles> | undefined;
    const board = () => frozen ??= boardFiles(workspace);
    const fileMap = (files: Sealed["files"]) => new Map(files.map((file) => [file.path, file]));
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const captured = await observe(storage, prior, board);
        if (!captured) {
          throw (latest?.files.find((file) => file.path === MAIN)?.bytes ?? 0) > 0
            ? new BackupProblem("mass-deletion", "thesis/main.tex was removed. Your last backup was kept. Restore thesis/main.tex before trying again.")
            : new BackupProblem("project-unavailable");
        }
        if (latest && captured.fingerprint === latest.fingerprint && copy) {
          return { kind: "up-to-date", copy };
        }
        if (!allowMassDeletion && latest && shouldHoldForMassDeletion(fileMap(latest.files), fileMap(captured.files))) throw new BackupProblem("mass-deletion");
        await lane.stage(root, captured, latest?.id ?? null, now(), () => observe(storage, prior, board));
        const installed = await lane.reconcile();
        copy = copyFacts(target, lanePath, installed);
        if (!copy) throw unavailable();
        await lane.prune(installed);
        return { kind: "ready", copy: copyFacts(target, lanePath, installed) ?? copy };
      } catch (error) {
        if (!(error instanceof BackupProblem) || error.reason !== "files-changing") throw error;
        await lane.reconcile();
        if (attempt === 1) throw error;
      }
    }
    throw unavailable();
  } catch (error) {
    if (codeOf(error) === "ENOENT" && target.cloud) {
      try { await requireDrive(target); } catch (driveError) { error = driveError; }
    }
    const detail = error instanceof BackupProblem ? error.detail : undefined;
    return { kind: "paused", reason: backupIssue(error), ...(detail ? { detail } : {}), copy };
  } finally {
    await release?.().catch(() => undefined);
  }
}
