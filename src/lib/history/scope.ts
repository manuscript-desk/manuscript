import { randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { isStorageArtifact } from "../workspace/names.ts";
import { HistoryError } from "./types";

const folders = ["thesis", "notes", "references", "figures", "findings"];
const rootFiles = ["project-words.txt", "cspell.config.yaml"];
const intermediates = /\.(?:aux|bbl|bcf|blg|fdb_latexmk|fls|log|out|run\.xml|synctex\.gz|toc|lof|lot|nav|snm|vrb)$/i;

const excluded = (part: string) => isStorageArtifact(part) || [".git", ".manuscript", "manuscript", ".ds_store"].includes(part.toLowerCase());
const relative = (file: string) => !/[\\\0]/.test(file) && file.split("/").every((part) => part && part !== "." && part !== ".." && !excluded(part));

export function inScope(file: string): boolean {
  if (!relative(file)) return false;
  const [top, second] = file.split("/");
  if (!second) return rootFiles.includes(top);
  if (!folders.includes(top)) return false;
  return top !== "thesis" || (!/^build(?:-|$)/i.test(second) && !intermediates.test(file));
}

export function assertHistoryPath(file: string, folder = false): string {
  if (!inScope(file) && !(folder && folders.includes(file))) throw new HistoryError(400, "Choose a path inside the thesis files.");
  return file;
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";
const conflict = (file: string) => new HistoryError(409, `Cannot replace ${file} safely. Check for a link, folder or another edit at that path.`);

async function statAt(file: string): Promise<Stats | null> {
  return fs.lstat(file).catch((error) => { if (missing(error)) return null; throw error; });
}

export async function scopedFiles(root: string, roots = [...folders, ...rootFiles]): Promise<string[]> {
  root = await fs.realpath(root);
  const files: string[] = [];
  async function walk(file: string) {
    if (!inScope(file) && !folders.includes(file)) return;
    const target = path.join(root, file);
    const stat = await statAt(target);
    if (stat?.isFile() && inScope(file)) files.push(file);
    if (stat?.isDirectory() && !rootFiles.includes(file) && await fs.realpath(target) === target) {
      for (const name of await fs.readdir(target)) await walk(`${file}/${name}`);
    }
  }
  for (const dir of roots) {
    if (!folders.includes(dir) && !rootFiles.includes(dir)) throw new HistoryError(400, "Choose a thesis folder.");
    await walk(dir);
  }
  return files.sort();
}

export async function pathState(root: string, file: string, create = false) {
  if (!relative(file)) throw new HistoryError(400, "Choose a relative file path within the workspace.");
  const parts = file.split("/");
  const target = path.join(root, file);
  let location = root;
  if (await fs.realpath(root) !== root) throw conflict(file);
  for (const [index, part] of parts.entries()) {
    location = path.join(location, part);
    let stat = await statAt(location);
    if (index === parts.length - 1) {
      if (stat && !stat.isFile() && !stat.isDirectory()) throw conflict(file);
      return { target, stat, blocked: null };
    }
    if (!stat && create) {
      await fs.mkdir(location).catch((error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; });
      stat = await statAt(location);
    }
    if (!stat) return { target, stat: null, blocked: null };
    if (stat.isFile()) return { target, stat: null, blocked: parts.slice(0, index + 1).join("/") };
    if (!stat.isDirectory() || await fs.realpath(location) !== location) throw conflict(file);
  }
  throw conflict(file);
}

const sameFile = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino;
const sameVersion = (a: Stats, b: Stats) => sameFile(a, b) && a.ctimeMs === b.ctimeMs && a.mtimeMs === b.mtimeMs && a.size === b.size;

export async function readWorking(root: string, file: string) {
  const { target, stat } = await pathState(root, file);
  if (!stat?.isFile()) return null;
  const handle = await fs.open(target, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !sameVersion(stat, opened) || await fs.realpath(target) !== target) throw conflict(file);
    const bytes = await handle.readFile();
    if (!sameVersion(opened, await handle.stat())) throw conflict(file);
    return { bytes, stat: opened };
  } finally { await handle.close(); }
}

export function gitMode(stat: Stats) {
  return stat.mode & 0o100 ? "100755" : "100644";
}

export async function writeWorking(root: string, file: string, bytes: Buffer, mode: string, expected?: Stats | null) {
  const { target, stat, blocked } = await pathState(root, file, true);
  if (blocked || (stat && !stat.isFile()) || (expected === null && stat) || (expected && (!stat || !sameVersion(stat, expected)))) throw conflict(file);
  const dir = path.dirname(target);
  const dirStat = await fs.lstat(dir);
  const temp = path.join(dir, `.manuscript-save-${randomUUID()}.tmp`);
  const handle = await fs.open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      const permissions = !stat ? (mode === "100755" ? 0o755 : 0o644) & ~process.umask()
        : gitMode(stat) === mode ? stat.mode & 0o777
        : mode === "100755" ? (stat.mode & 0o777) | ((stat.mode & 0o444) >> 2) | 0o100 : stat.mode & 0o666;
      await handle.chmod(permissions);
      await handle.sync();
    } finally { await handle.close(); }
    const current = await pathState(root, file);
    if (current.blocked || (stat ? !current.stat || !sameVersion(stat, current.stat) : current.stat) ||
        !sameFile(dirStat, await fs.lstat(dir))) throw conflict(file);
    await fs.rename(temp, target);
  } finally { await fs.unlink(temp).catch((error) => { if (!missing(error)) throw error; }); }
}

export async function removeWorking(root: string, file: string, expected: Stats) {
  const { target, stat } = await pathState(root, file);
  if (!stat?.isFile() || !sameVersion(stat, expected)) throw conflict(file);
  await fs.unlink(target);
}
