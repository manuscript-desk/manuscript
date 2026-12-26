import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { envWithWritableTmpDir, writableTmpDir } from "../tmp-dir";
import type { Storage } from "../workspace/index.ts";
import { gitMode, inScope, readWorking, scopedFiles } from "./scope";
import { HistoryError } from "./types";

export const TIP = "refs/heads/main";
const SHA = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const EMPTY_SHA = "0".repeat(40);

class GitError extends Error {
  constructor(message: string, readonly code: string | number | undefined) {
    super(message);
  }
}

export type Git = (args: string[], input?: string | Buffer) => Promise<Buffer>;

function runner(root: string, dir: string, index: string): Git {
  return async (args, input) => {
    const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_")));
    const env = await envWithWritableTmpDir({
      GIT_DIR: dir, ...(args[0] === "init" ? {} : { GIT_WORK_TREE: root }), GIT_INDEX_FILE: index,
      GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_ATTR_NOSYSTEM: "1", GIT_NO_REPLACE_OBJECTS: "1",
      GIT_OPTIONAL_LOCKS: "0", GIT_NO_LAZY_FETCH: "1",
    }, clean);
    return new Promise((resolve, reject) => {
      const child = execFile("git", ["-c", "core.hooksPath=/dev/null", "-c", "maintenance.auto=false", "-c", "core.quotepath=false", "-c", "core.fsmonitor=false", ...args],
        { cwd: root, env, encoding: "buffer", maxBuffer: 256 * 1024 * 1024 },
        (error, stdout, stderr) => {
          if (error) reject(new GitError(stderr.toString().trim() || error.message, error.code ?? undefined));
          else resolve(stdout);
        });
      child.stdin?.on("error", () => {});
      child.stdin?.end(input);
    });
  };
}

async function withRunner<T>(storage: Storage, dir: string, work: (git: Git) => Promise<T>) {
  const tmp = await fs.mkdtemp(path.join(await writableTmpDir(), "manuscript-history-index-"));
  try { return await work(runner(storage.root, dir, path.join(tmp, "index"))); }
  finally { await fs.rm(tmp, { recursive: true, force: true }); }
}

async function hasHistory(dir: string): Promise<boolean> {
  const stat = await fs.lstat(dir).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  });
  if (!stat) return false;
  if (!stat.isDirectory() || await fs.realpath(dir) !== dir) throw new HistoryError(409, "The history folder is not a regular directory.");
  return true;
}

async function initialise(storage: Storage, dir: string) {
  if (await hasHistory(dir)) return;
  await storage.state.ensure();
  const temp = await fs.mkdtemp(path.join(path.dirname(dir), ".history-"));
  try {
    await withRunner(storage, temp, async (git) => {
      await git(["init", "--bare", "--object-format=sha1", "--initial-branch=main", "--template="]);
      for (const [key, value] of [
        ["user.name", "Manuscript"], ["user.email", "manuscript@local"], ["commit.gpgsign", "false"],
        ["core.autocrlf", "false"], ["gc.auto", "256"],
      ]) await git(["config", "--local", key, value]);
    });
    await fs.rename(temp, dir).catch(async (error) => {
      if (!(["EEXIST", "ENOTEMPTY"].includes(error.code) && await hasHistory(dir))) throw error;
    });
  } finally { await fs.rm(temp, { recursive: true, force: true }); }
}

export async function readHistory<T>(storage: Storage, work: (git: Git) => Promise<T>): Promise<T | null> {
  await storage.state.ensure("read");
  const dir = storage.state.dir("history.git");
  return await hasHistory(dir) ? withRunner(storage, dir, work) : null;
}

export async function writeHistory<T>(storage: Storage, work: (git: Git) => Promise<T>): Promise<T> {
  const dir = storage.state.dir("history.git");
  await initialise(storage, dir);
  return withRunner(storage, dir, work);
}

export const gitText = async (git: Git, args: string[], input?: string | Buffer) => (await git(args, input)).toString("utf8");
export const blobHash = (bytes: Buffer, length = 40) => createHash(length === 64 ? "sha256" : "sha1")
  .update(`blob ${bytes.length}\0`).update(bytes).digest("hex");

export async function tipOf(git: Git) {
  try { return (await gitText(git, ["rev-parse", "--verify", "-q", TIP])).trim(); }
  catch (error) { if (error instanceof GitError && error.code === 1) return null; throw error; }
}

export async function setTip(git: Git, id: string, parent: string | null): Promise<boolean> {
  try {
    await git(["update-ref", TIP, id, parent ?? EMPTY_SHA]);
    return true;
  } catch (error) {
    if (await tipOf(git) !== parent) return false;
    throw error;
  }
}

async function hasObjects(git: Git, ids: string[]): Promise<boolean> {
  const output = await gitText(git, ["cat-file", "--batch-check=%(objecttype)"], ids.join("\n") + "\n");
  return !output.includes(" missing\n");
}

function legacyReader(git: Git): Git {
  return (args, input) => {
    const command = args.find((arg) => arg !== "--literal-pathspecs");
    if (!command || !["cat-file", "rev-parse", "ls-tree", "diff-tree", "diff"].includes(command)) throw new Error("Legacy run objects are read only.");
    return git(args, input);
  };
}

export async function readRunObjects<T>(storage: Storage, ids: string[], work: (git: Git) => Promise<T>): Promise<T> {
  if (ids.some((id) => !SHA.test(id))) throw new HistoryError(404, "That run version is unavailable.");
  const local = await readHistory(storage, async (git) => await hasObjects(git, ids) ? { value: await work(git) } : null);
  if (local) return local.value;
  const legacy = path.join(storage.root, ".git");
  try { await fs.lstat(legacy); }
  catch (error) { if (missingGit(error)) throw new HistoryError(404, "That run version is unavailable."); throw error; }
  return withRunner(storage, legacy, async (git) => {
    if (!await hasObjects(git, ids)) throw new HistoryError(404, "That run version is unavailable.");
    return work(legacyReader(git));
  });
}

const missingGit = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export async function legacyAfter(storage: Storage, runId: string, base: string): Promise<string | null> {
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(runId) || !SHA.test(base)) return null;
  const legacy = path.join(storage.root, ".git");
  if (!await fs.lstat(legacy).catch((error) => { if (missingGit(error)) return null; throw error; })) return null;
  return withRunner(storage, legacy, async (git) => {
    if (!await hasObjects(git, [base])) return null;
    try { return (await gitText(git, ["rev-parse", "--verify", "-q", `refs/manuscript/runs/${runId}/after^{tree}`])).trim(); }
    catch (error) { if (error instanceof GitError && error.code === 1) return null; throw error; }
  });
}

export interface Entry { mode: string; oid: string }

export async function treeEntries(git: Git, tree: string): Promise<Map<string, Entry>> {
  const out = await gitText(git, ["ls-tree", "-r", "-z", tree]);
  const files = new Map<string, Entry>();
  for (const entry of out.split("\0")) {
    const match = /^(100644|100755) blob ([a-f0-9]+)\t([\s\S]+)$/.exec(entry);
    if (match && inScope(match[3])) files.set(match[3], { mode: match[1], oid: match[2] });
  }
  return files;
}

export async function writeTree(git: Git, files: Map<string, Entry>): Promise<string> {
  await git(["read-tree", "--empty"]);
  if (files.size) await git(["update-index", "-z", "--index-info"],
    [...files].map(([file, { mode, oid }]) => `${mode} ${oid}\t${file}\0`).join(""));
  return (await gitText(git, ["write-tree"])).trim();
}

export async function buildTree(storage: Storage, git: Git, base?: string, paths?: string[]) {
  const previous = base ? await treeEntries(git, base) : new Map<string, Entry>();
  const files = paths ? new Map(previous) : new Map<string, Entry>();
  const names = paths ? [...new Set(paths)].filter(inScope) : await scopedFiles(storage.root);
  for (let i = 0; i < names.length; i += 8) {
    await Promise.all(names.slice(i, i + 8).map(async (file) => {
      const current = await readWorking(storage.root, file);
      if (!current) { files.delete(file); return; }
      const oid = blobHash(current.bytes);
      if (previous.get(file)?.oid !== oid) await git(["hash-object", "-w", "--no-filters", "--stdin"], current.bytes);
      files.set(file, { mode: gitMode(current.stat), oid });
    }));
  }
  return writeTree(git, files);
}
