import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import { asStorage, type Storage, type StorageInput } from "./workspace/index.ts";

export interface RunLock {
  conversationId?: string;
  runId: string;
  sectionId: string;
  pid: number;
  startedAt: string;
}

export const THESIS_LOCK_LABEL = "the whole thesis";

export const LOCK_MAX_AGE_MS = 2 * 60 * 60 * 1000;

function fallbackConversation(sectionId: string | null) {
  return "legacy-" + (sectionId === null ? "thesis" : createHash("sha1").update(sectionId).digest("hex"));
}

export class RunLockedError extends Error {
  constructor(readonly sectionId: string, runId: string) {
    const bySave = runId.startsWith("save-");
    super(bySave
      ? `${sectionId.charAt(0).toUpperCase()}${sectionId.slice(1)} is in progress. Try again in a moment.`
      : `Another run is working on ${sectionId}.`);
    this.name = "RunLockedError";
  }
}

export function lockFile(input: StorageInput): string {
  return asStorage(input).tree.lock;
}

export function pidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

async function readLock(file: string): Promise<{ raw: string; lock: RunLock | null; recent: boolean } | null> {
  let raw: string;
  try {
    raw = await fs.readFile(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
    throw error;
  }
  try {
    const value = JSON.parse(raw) as Partial<RunLock> | null;
    if (!value || typeof value.runId !== "string" || typeof value.sectionId !== "string" ||
      typeof value.pid !== "number" || typeof value.startedAt !== "string") throw new Error("Invalid lock.");
    return { raw, lock: value as RunLock, recent: false };
  } catch {
    try {
      const stat = await fs.stat(file);
      return { raw, lock: null, recent: Date.now() - stat.mtimeMs < 5000 };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }
}

function isLive(lock: RunLock | null, now: number): boolean {
  if (!lock) return false;
  const age = now - Date.parse(lock.startedAt);
  return pidAlive(lock.pid) && Number.isFinite(age) && age < LOCK_MAX_AGE_MS;
}

// Only the caller that creates the breaker file may remove a stale lock. While the stale file exists nobody can
// link a new one, so the breaker holder removes exactly the file it judged stale and never a fresh lock.
async function breakStale(file: string, breaker: string, raw: string): Promise<boolean> {
  try {
    await fs.writeFile(breaker, String(process.pid), { flag: "wx" });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
    const stat = await fs.stat(breaker).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > 10_000) await fs.rm(breaker, { force: true });
    return false;
  }
  try {
    if ((await fs.readFile(file, "utf8").catch(() => null)) !== raw) return false;
    await fs.rm(file, { force: true });
    return true;
  } finally {
    await fs.rm(breaker, { force: true });
  }
}

export async function acquireLock(input: StorageInput, lock: Omit<RunLock, "pid" | "startedAt">): Promise<RunLock> {
  const { state, tree } = asStorage(input);
  await state.ensure("read");
  const file = tree.lock;
  await tree.ensure();
  const full: RunLock = { ...lock, pid: process.pid, startedAt: new Date().toISOString() };
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(full), { flag: "wx" });
    for (let attempt = 0; attempt < 5; attempt += 1) {
      try {
        await fs.link(temp, file);
        return full;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
      const held = await readLock(file);
      if (!held) continue;
      if (held.recent || isLive(held.lock, Date.now()) ||
        (lock.runId.startsWith("save-") && held.lock && pidAlive(held.lock.pid))) throw new RunLockedError(held.lock?.sectionId ?? "another section", held.lock?.runId ?? "");
      if (await breakStale(file, tree.lockBreaker, held.raw)) attempt -= 1;
    }
    const held = await readLock(file);
    throw new RunLockedError(held?.lock?.sectionId ?? "another section", held?.lock?.runId ?? "");
  } finally {
    await fs.rm(temp, { force: true });
  }
}

export async function releaseLock(input: StorageInput, runId: string): Promise<void> {
  const file = lockFile(input);
  const held = await readLock(file);
  if (held?.lock?.runId === runId) await fs.rm(file, { force: true });
}

export async function lockHolds(input: StorageInput, runId: string): Promise<boolean> {
  const held = await readLock(lockFile(input));
  return held?.lock?.runId === runId && isLive(held.lock, Date.now());
}

export async function readRunLock(input: StorageInput): Promise<RunLock | null> {
  return (await readLock(lockFile(input)))?.lock ?? null;
}

const writeState = globalThis as typeof globalThis & { manuscriptWrites?: Map<string, Promise<unknown>> };
const writes = writeState.manuscriptWrites ??= new Map();

export function serializeWrites<T>(input: StorageInput, write: () => Promise<T>): Promise<T> {
  const key = asStorage(input).tree.root;
  const step = (writes.get(key) ?? Promise.resolve()).catch(() => undefined).then(write);
  writes.set(key, step);
  void step.then(
    () => writes.get(key) === step && writes.delete(key),
    () => writes.get(key) === step && writes.delete(key),
  );
  return step;
}

const held = Symbol("Manuscript tree hold");
export interface TreeHold { readonly [held]: true; readonly root: string; readonly storage: Storage }
export interface RunHold extends TreeHold { readonly runId: string; readonly conversationId: string; release(): Promise<void> }
export interface AuthorHold extends TreeHold { readonly step: string }

export async function activeLock(input: StorageInput) {
  const lock = await readRunLock(input);
  if (!lock || !isLive(lock, Date.now())) return null;
  return lock.runId.startsWith("save-") ? { kind: "author" as const, step: lock.sectionId } : {
    kind: "run" as const, runId: lock.runId, title: lock.sectionId,
    conversationId: lock.conversationId ?? fallbackConversation(lock.sectionId === THESIS_LOCK_LABEL ? null : lock.sectionId),
  };
}

export async function holdTreeForRun(input: StorageInput, runId: string, conversationId: string, title: string): Promise<RunHold> {
  const storage = asStorage(input);
  await acquireLock(storage, { runId, conversationId, sectionId: title });
  return { [held]: true, root: storage.root, storage, runId, conversationId, release: () => releaseLock(storage, runId) };
}

export function holdTree<T>(input: StorageInput, step: string, work: (hold: AuthorHold) => Promise<T>): Promise<T> {
  const storage = asStorage(input);
  return serializeWrites(storage, async () => {
    const id = `save-${randomUUID()}`;
    await acquireLock(storage, { runId: id, sectionId: step });
    try { return await work({ [held]: true, root: storage.root, storage, step }); }
    finally { await releaseLock(storage, id); }
  });
}
