import { asStorage, type StorageInput } from "../workspace/index.ts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { scopedFiles } from "../history";
import { FOLDER, FORMATS, INCLUDABLE_TEXT, LISTED, NAME, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_TEXT } from "./names";
import type { FigureFile, FigurePath } from "./types";

const exec = promisify(execFile);
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const refused = (message: string) => ({ status: "refused" as const, message });

async function regularPath(root: string, file: string, absent: boolean): Promise<boolean> {
  let current = await fs.realpath(root);
  const parts = file.split("/");
  for (const [index, part] of parts.entries()) {
    if (!part || part === "." || part === ".." || part.includes("\\") || part.includes("\0")) return false;
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) return false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return absent;
      if ((error as NodeJS.ErrnoException).code === "ENOTDIR") return false;
      throw error;
    }
  }
  return true;
}

async function hasGit(root: string) {
  return !!await fs.lstat(path.join(root, ".git")).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
}

export async function figurePaths(root: string): Promise<string[]> {
  return (await scopedFiles(root, ["figures"])).filter((file) => LISTED.test(file));
}

export async function originNotes(root: string, folder: string): Promise<Map<string, string>> {
  const file = `figures/${folder ? `${folder}/` : ""}README.md`;
  if (!await regularPath(root, file, false)) return new Map();
  const text = await fs.readFile(path.join(root, file), "utf8");
  return new Map([...text.matchAll(/^-\s+`([^`]+)`:\s*(.+)$/gm)].map((match) => [match[1], match[2].trim()]));
}

export async function listFiles(root: string): Promise<FigureFile[]> {
  const paths = await figurePaths(root);
  const notes = new Map<string, Map<string, string>>();
  const files: FigureFile[] = [];
  for (const file of paths) {
    let stat;
    try { stat = await fs.lstat(path.join(root, file)); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") continue; throw error; }
    const name = file.slice(8) as FigurePath;
    const folder = path.posix.dirname(name) === "." ? "" : path.posix.dirname(name);
    if (!notes.has(folder)) notes.set(folder, await originNotes(root, folder));
    const extension = path.extname(name).slice(1).toLowerCase();
    const type = FORMATS[extension]?.type ?? "other";
    files.push({ path: name, type, bytes: stat.size, modifiedMs: stat.mtimeMs, origin: notes.get(folder)!.get(path.posix.basename(name)) ?? null });
  }
  return files;
}

export interface AddedFile { file: FigurePath; sha256: string; folders: string[] }
export type FileResult = { status: "added"; addition: AddedFile } | { status: "unchanged"; file: FigurePath } | { status: "refused"; message: string };

export async function addFile(inputStorage: StorageInput, input: { folder: string; name: string; bytes: Buffer }): Promise<FileResult> {
  const { root, cache } = asStorage(inputStorage);
  if (!FOLDER.test(input.folder) || !NAME.test(input.name)) return refused(`Choose a lower-case folder and a ${INCLUDABLE_TEXT} file name.`);
  if (input.folder.split("/")[0] === "figures") return refused("Leave figures/ out of the folder, because every folder is already inside figures/.");
  if (input.bytes.length > UPLOAD_LIMIT_BYTES) return refused(`This file is over ${UPLOAD_LIMIT_TEXT}.`);
  const format = FORMATS[path.extname(input.name).slice(1).toLowerCase()];
  if (!format?.magic?.(input.bytes)) return refused(`This file is not a real ${INCLUDABLE_TEXT}.`);
  const file = `${input.folder ? `${input.folder}/` : ""}${input.name}` as FigurePath;
  const target = `figures/${file}`;
  const created: string[] = [];
  let temp: string | null = null;
  let published = false;
  try {
    const realRoot = await fs.realpath(root);
    let current = realRoot;
    for (const part of ["figures", ...input.folder.split("/").filter(Boolean)]) {
      current = path.join(current, part);
      try { await fs.mkdir(current); created.push(current); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error; }
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) return refused("Figure folders must be real directories, without symbolic links.");
    }
    const resolved = await fs.realpath(current);
    const relative = path.relative(path.join(realRoot, "figures"), resolved);
    if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) return refused("The figure folder is outside figures/.");
    current = resolved;
    if (await hasGit(root)) {
      try { await exec("git", ["check-ignore", "--no-index", "--", target], { cwd: root }); return refused("Git ignores this file name."); }
      catch (error) { if ((error as { code?: number }).code !== 1) throw error; }
    }
    const collision = (await fs.readdir(current)).find((name) => path.parse(name).name.toLowerCase() === path.parse(input.name).name.toLowerCase());
    if (collision) {
      const existing = path.join(current, collision);
      if (collision === input.name && (await fs.lstat(existing)).isFile() && !(await fs.lstat(existing)).isSymbolicLink() && digest(await fs.readFile(existing)) === digest(input.bytes)) return { status: "unchanged", file };
      return refused(`${target} already exists. Choose another name.`);
    }
    await cache.ensure("figures/tmp");
    const scratch = cache.dir("figures/tmp");
    temp = path.join(scratch, randomUUID());
    await fs.writeFile(temp, input.bytes, { flag: "wx", mode: 0o644 });
    const destination = path.join(current, input.name);
    try { await fs.link(temp, destination); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== "EXDEV") throw error; await fs.copyFile(temp, destination, constants.COPYFILE_EXCL); }
    published = true;
    return { status: "added", addition: { file, sha256: digest(input.bytes), folders: created.map((folder) => path.relative(root, folder)) } };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") return refused(`${target} already exists. Choose another name.`);
    throw error;
  } finally {
    if (temp) await fs.rm(temp, { force: true });
    if (!published) for (const folder of created.reverse()) await fs.rmdir(folder).catch(() => undefined);
  }
}

export async function removeAdded(input: StorageInput, addition: AddedFile, used: Set<FigurePath>): Promise<{ status: "removed" } | { status: "refused"; message: string }> {
  const { root } = asStorage(input);
  const file = `figures/${addition.file}`;
  const stay = () => refused("This file changed or is already in use, so it stays.");
  if (used.has(addition.file) || !await regularPath(root, file, false)) return stay();
  if (await hasGit(root)) {
    const indexed = await exec("git", ["--literal-pathspecs", "ls-files", "-z", "--cached", "--", file], { cwd: root });
    if (indexed.stdout) return stay();
    const head = await exec("git", ["rev-parse", "--verify", "-q", "HEAD"], { cwd: root }).catch((error) => {
      if (error.code === 1) return null;
      throw error;
    });
    if (head && (await exec("git", ["--literal-pathspecs", "ls-tree", "-z", head.stdout.trim(), "--", file], { cwd: root })).stdout) return stay();
  }
  if (digest(await fs.readFile(path.join(root, file))) !== addition.sha256) return stay();
  await fs.unlink(path.join(root, file));
  for (const folder of [...addition.folders].reverse()) await fs.rmdir(path.join(root, folder)).catch(() => undefined);
  return { status: "removed" };
}
