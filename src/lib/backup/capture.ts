import { createHash } from "node:crypto";
import { constants, createWriteStream, type BigIntStats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { experimentMap } from "../../experiment-map/server/store";
import { asStorage, openStorage, type StorageInput, type Workspace } from "../workspace/index.ts";
import { latestBuiltPdf } from "../latex/latest-pdf";
import { backupPathKind, parseBackupPath, CAPTURE_ROOTS, MAIN, PDF, type Digest, type FileEntry, type PdfEntry, type RelPath } from "./model";
import type { BackupIssue } from "./types";

export class BackupProblem extends Error {
  constructor(readonly reason: BackupIssue, readonly detail?: string) { super(detail ?? reason); }
}

export const codeOf = (error: unknown) => (error as NodeJS.ErrnoException)?.code;

export async function lstatOrNull(file: string) {
  try { return await fs.lstat(file, { bigint: true }); }
  catch (error) {
    if (codeOf(error) === "ENOENT" || codeOf(error) === "ENOTDIR") return null;
    throw error;
  }
}

const changing = () => new BackupProblem("files-changing");
export const statSignature = (stat: BigIntStats) => [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
const digestJson = (value: unknown): Digest => createHash("sha256").update(JSON.stringify(value)).digest("hex") as Digest;

export async function lstatWithin(root: string, relative: string): Promise<BigIntStats | null> {
  const segments = relative.split("/");
  if (!(await lstatOrNull(root))?.isDirectory() || segments.some((part) => !part || part === "." || part === "..")) return null;
  let file = root;
  for (const [index, segment] of segments.entries()) {
    file = path.join(file, segment);
    const stat = await lstatOrNull(file);
    if (!stat) return null;
    if (index === segments.length - 1) return stat;
    if (!stat.isDirectory()) return null;
  }
  return null;
}

export async function digestFile(root: string, relative: string, destination?: string) {
  const file = path.join(root, relative);
  const before = await lstatWithin(root, relative);
  if (!before?.isFile()) throw changing();
  let handle;
  try {
    handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "ELOOP"].includes(codeOf(error) ?? "")) throw changing();
    throw error;
  }
  try {
    const opened = await handle.stat({ bigint: true });
    const atPath = await lstatWithin(root, relative);
    if (!opened.isFile() || !atPath || statSignature(opened) !== statSignature(before) || statSignature(opened) !== statSignature(atPath)) throw changing();
    const hash = createHash("sha256");
    let bytes = 0;
    const read = handle.createReadStream({ autoClose: false });
    if (destination) {
      await pipeline(read, new Transform({
        transform(chunk: Buffer, _, callback) {
          bytes += chunk.length;
          hash.update(chunk);
          callback(null, chunk);
        },
      }), createWriteStream(destination, { flags: "wx", mode: 0o600 }));
    } else {
      for await (const chunk of read) {
        bytes += chunk.length;
        hash.update(chunk);
      }
    }
    const after = await lstatWithin(root, relative);
    if (!after || statSignature(opened) !== statSignature(after) || BigInt(bytes) !== after.size) throw changing();
    return { bytes, digest: hash.digest("hex") as Digest };
  } finally {
    await handle.close();
  }
}

interface ListedFile { path: RelPath; stat: BigIntStats }
async function list(root: string): Promise<{ files: ListedFile[]; main: boolean }> {
  try {
    if (!(await lstatOrNull(root))?.isDirectory()) throw new BackupProblem("project-unavailable");
    await fs.access(root, constants.R_OK | constants.X_OK);
  } catch (error) {
    if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(codeOf(error) ?? "")) throw new BackupProblem("project-unavailable");
    throw error;
  }

  const files: ListedFile[] = [];
  async function walk(relative: string) {
    const kind = backupPathKind(relative);
    if (kind === null) return;
    const stat = await lstatWithin(root, relative);
    if (!stat) return;
    if (stat.isFile() && kind !== "directory") files.push({ path: relative as RelPath, stat });
    if (stat.isDirectory() && kind !== "file") {
      const names = await fs.readdir(path.join(root, relative)).catch((error) => {
        if (["ENOENT", "ENOTDIR"].includes(codeOf(error) ?? "")) throw changing();
        throw error;
      });
      const current = await lstatWithin(root, relative);
      if (!current?.isDirectory() || current.dev !== stat.dev || current.ino !== stat.ino) throw changing();
      for (const name of names) await walk(`${relative}/${name}`);
    }
  }
  for (const entry of CAPTURE_ROOTS) await walk(entry);
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return { files, main: files.some((file) => file.path === MAIN) };
}

async function fromMap<T>(read: () => Promise<T>): Promise<T> {
  try { return await read(); } catch { throw new BackupProblem("experiment-map-unavailable"); }
}

export async function quickFingerprint(ws: Workspace): Promise<Digest> {
  const { files } = await list(ws.root);
  const pdf = await latestBuiltPdf(openStorage(ws));
  const stamp = await fromMap(() => experimentMap(ws).stamp());
  return digestJson([files.map(({ path, stat }) => [path, stat.size.toString(), stat.mtimeNs.toString()]), pdf?.build ?? null, stamp.generation, stamp.rev]);
}

interface InlineFile { path: RelPath; bytes: Buffer }

export function boardFiles(ws: Workspace): Promise<InlineFile[]> {
  return fromMap(async () => (await experimentMap(ws).exportFiles()).map(file => {
    const relative = parseBackupPath(`manuscript/canvas/${file.path}`);
    if (!relative) throw new Error("Invalid Experiment Map export path.");
    return { path: relative, bytes: Buffer.from(file.text) };
  }));
}

export interface PriorBackup {
  root: string;
  pdf: PdfEntry | null;
}

export interface Capture {
  files: FileEntry[];
  pdf: PdfEntry | null;
  pdfSource: { root: string; relative: string } | null;
  inline: ReadonlyMap<RelPath, Buffer>;
  fingerprint: Digest;
}

export function captureFingerprint(files: FileEntry[], pdf: PdfEntry | null): Digest {
  return digestJson([files.map(({ path, bytes, digest }) => [path, bytes, digest]),
    pdf && [pdf.build, pdf.builtAt, pdf.bytes, pdf.digest]]);
}

export async function observe(input: StorageInput, prior: PriorBackup | null, board: () => Promise<InlineFile[]>): Promise<Capture | null> {
  const storage = asStorage(input);
  const { root } = storage;
  const listed = await list(root);
  if (!listed.main) return null;
  const files: FileEntry[] = [];
  for (const file of listed.files) {
    files.push({ path: file.path, ...await digestFile(root, file.path) });
  }
  const inline = new Map<RelPath, Buffer>();
  for (const file of await board()) {
    inline.set(file.path, file.bytes);
    files.push({ path: file.path, bytes: file.bytes.length, digest: createHash("sha256").update(file.bytes).digest("hex") as Digest });
  }
  files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const built = await latestBuiltPdf(storage);
  const pdfSource = built?.source ?? (prior?.pdf ? { root: prior.root, relative: PDF } : null);
  const pdf = built
    ? { build: built.build, builtAt: built.builtAt, ...await digestFile(built.source.root, built.source.relative) }
    : prior?.pdf ?? null;
  const after = await list(root);
  if (listed.files.length !== after.files.length ||
      listed.files.some((file, index) => file.path !== after.files[index].path || statSignature(file.stat) !== statSignature(after.files[index].stat))) {
    throw changing();
  }
  return {
    files,
    pdf,
    pdfSource,
    inline,
    fingerprint: captureFingerprint(files, pdf),
  };
}
