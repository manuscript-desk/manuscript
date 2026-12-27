import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { resolveReadPaperFile } from "./read-paper-path.ts";

export const READER_SOURCE = ".agents/skills/read-paper/scripts/text.py";
const exec = promisify(execFile);

export type ReaderFailure = "copy-unsafe" | "source-unreadable" | "not-installed";
const REFUSAL_CODES = new Set(["ELOOP", "ENOTDIR", "EISDIR"]);
const REMEDY = "cannot be used: it or an entry above it is a link, a pipe, a socket, a device or the wrong kind of file or folder, belongs to another user, can be written by others, or changed after it was written. Remove that entry, then run make pdf-reader again.";

// A refusal of what is on disk carries the remedy; an I/O fault shows its own reason and errno, because removing a good entry would not help.
function copyUnsafeMessage(target: string, cause: unknown): string {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code;
  if (cause instanceof Error && code && !REFUSAL_CODES.has(code)) return `copy-unsafe: ${target}: ${cause.message}`;
  return `copy-unsafe: ${target} ${REMEDY}`;
}

export class ReaderError extends Error {
  readonly reason: ReaderFailure;
  constructor(reason: ReaderFailure, options?: { cause?: unknown; path?: string }) {
    super(options?.path ? copyUnsafeMessage(options.path, options.cause) : reason, { cause: options?.cause });
    this.name = "ReaderError";
    this.reason = reason;
  }
}

const unsafe = (target: string, cause?: unknown) => new ReaderError("copy-unsafe", { cause, path: target });

// uv keys a script environment by the script's path, so every checkout runs one content-addressed copy and shares one environment per version of text.py.
export function readerFolder(env: Record<string, string | undefined> = process.env, home: string = os.homedir()): string {
  const base = env.XDG_CACHE_HOME && path.isAbsolute(env.XDG_CACHE_HOME) ? env.XDG_CACHE_HOME : path.join(home, ".cache");
  return path.join(base, "manuscript", "read-paper");
}

function isMine(entry: { uid: number }): boolean {
  return process.getuid === undefined || entry.uid === process.getuid();
}

async function privateFolder(folder: string): Promise<void> {
  for (const level of [path.dirname(folder), folder]) {
    await fs.mkdir(level, { recursive: level === path.dirname(folder), mode: 0o700 }).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code === "EEXIST") return;
      // A recursive mkdir meets a dangling link with ENOENT and not EEXIST, so an entry in the way is refused by its kind and not shown as an errno.
      const entry = await fs.lstat(level).catch(() => null);
      if (entry && !entry.isDirectory()) throw unsafe(level);
      throw unsafe(level, error);
    });
    const entry = await fs.lstat(level).catch((cause) => { throw unsafe(level, cause); });
    if (!entry.isDirectory() || !isMine(entry) || (entry.mode & 0o022) !== 0) throw unsafe(level);
  }
}

// The handle is opened first and every check reads the handle, so a rename by a parallel writer between two calls cannot show a half-seen entry.
// A handle whose link count is 0 was replaced by a parallel writer after it was opened, so the name is read again until a handle holds a live entry.
// Peers can replace the name many times in a row, so the wait is bounded by time and not by a count.
const REPLACED_WAIT_MS = 10_000;
async function copyIsCurrent(file: string, digest: string): Promise<boolean> {
  const deadline = Date.now() + REPLACED_WAIT_MS;
  for (;;) {
    const current = await readCopy(file, digest);
    if (current !== "replaced") return current;
    if (Date.now() > deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, Math.random() * 4));
  }
}

async function readCopy(file: string, digest: string): Promise<boolean | "replaced"> {
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK).catch(async (error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    // A copy of ours that nobody can read, such as mode 000, is replaced; a link or a folder is refused.
    const entry = await fs.lstat(file).catch(() => null);
    if (error.code === "EACCES" && entry?.isFile() && isMine(entry)) return null;
    // Anything that is not our own regular file is a refusal of the entry whatever errno open gave, so the remedy shows and not the errno.
    if (entry && !(entry.isFile() && isMine(entry))) throw unsafe(file);
    throw unsafe(file, error);
  });
  if (!handle) return false;
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || !isMine(opened)) throw unsafe(file);
    if (opened.nlink === 0) return "replaced";
    if (opened.nlink !== 1 || (opened.mode & 0o022) !== 0) return false;
    return createHash("sha256").update(await handle.readFile()).digest("hex") === digest;
  } finally { await handle.close(); }
}

async function writeCopy(folder: string, file: string, bytes: Buffer): Promise<void> {
  const temporary = path.join(folder, `.${path.basename(file)}.${randomBytes(8).toString("hex")}.tmp`);
  try {
    const handle = await fs.open(temporary, "wx", 0o444);
    try { await handle.writeFile(bytes); await handle.sync(); } finally { await handle.close(); }
    await fs.rename(temporary, file);
  } catch (cause) {
    await fs.rm(temporary, { force: true });
    throw unsafe(file, cause);
  }
}

const STALE_TEMPORARY_MS = 10 * 60_000;
const TEMPORARY_NAME = /^\.text-[0-9a-f]{64}\.py\.[0-9a-f]{16}\.tmp$/;

// A writer that was killed leaves its temporary file; one that is still running is younger than the limit, so it stays.
async function removeStaleTemporaries(folder: string): Promise<void> {
  for (const name of await fs.readdir(folder).catch(() => [])) {
    if (!TEMPORARY_NAME.test(name)) continue;
    const entry = await fs.lstat(path.join(folder, name)).catch(() => null);
    if (entry?.isFile() && isMine(entry) && Date.now() - entry.mtimeMs > STALE_TEMPORARY_MS) await fs.rm(path.join(folder, name), { force: true });
  }
}

const inflight = new Map<string, Promise<string>>();

async function ensureCopy(folder: string, file: string, digest: string, bytes: Buffer): Promise<string> {
  if (await copyIsCurrent(file, digest)) return file;
  await writeCopy(folder, file, bytes);
  if (!(await copyIsCurrent(file, digest))) throw unsafe(file);
  await removeStaleTemporaries(folder);
  return file;
}

// Older text-*.py copies stay, because another checkout may still run that version; uv cache clean and removing the folder reclaim them.
export async function readerCopy(root: string, folder: string = readerFolder()): Promise<string> {
  const bytes = await fs.readFile(resolveReadPaperFile(root, "scripts/text.py")).catch((cause) => { throw new ReaderError("source-unreadable", { cause }); });
  const digest = createHash("sha256").update(bytes).digest("hex");
  await privateFolder(folder);
  const file = path.join(folder, `text-${digest}.py`);
  const running = inflight.get(file);
  if (running) return running;
  const pending = ensureCopy(folder, file, digest, bytes).finally(() => { inflight.delete(file); });
  inflight.set(file, pending);
  return pending;
}

export function readerEnv(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...base };
  for (const name of ["UV_CACHE_DIR", "XDG_CACHE_HOME"]) if (process.env[name]) env[name] = process.env[name];
  return env;
}

// make pdf-reader installs the reader online; the server warms it with offline set, so it never reaches a package index.
export async function warmReader(copy: string, options: { offline: boolean; cwd: string; env: NodeJS.ProcessEnv; signal?: AbortSignal }): Promise<string> {
  options.signal?.throwIfAborted();
  const args = ["run", ...(options.offline ? ["--offline"] : []), "--no-project", "--script", copy, "--warm"];
  const { stdout } = await exec("uv", args, {
    cwd: options.cwd, signal: options.signal, timeout: 120_000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024, env: options.env,
  }).catch((cause) => {
    options.signal?.throwIfAborted();
    throw new ReaderError("not-installed", { cause });
  });
  const interpreter = stdout.trim();
  if (!path.isAbsolute(interpreter) || interpreter.includes("\n")) throw new ReaderError("not-installed");
  return interpreter;
}
