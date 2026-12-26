import { constants, rmSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

async function isWritableDirectory(dir: string): Promise<boolean> {
  try {
    const stat = await fs.stat(dir);
    if (!stat.isDirectory()) return false;
    await fs.access(dir, constants.R_OK | constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

async function isPrivateOwnedDirectory(dir: string): Promise<boolean> {
  try {
    const stat = await fs.lstat(dir);
    if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
    if (typeof process.getuid === "function" && stat.uid !== process.getuid()) return false;
    if ((stat.mode & 0o077) !== 0) return false;
    await fs.access(dir, constants.R_OK | constants.W_OK | constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

const privateFallbacks = new Map<string, Promise<string>>();
const createdFallbacks = new Set<string>();
let exitHookRegistered = false;

export function cleanupFallbackTmpDirs(): void {
  for (const dir of createdFallbacks) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
  createdFallbacks.clear();
  privateFallbacks.clear();
}

function registerExitCleanup(): void {
  if (exitHookRegistered) return;
  exitHookRegistered = true;
  process.once("exit", cleanupFallbackTmpDirs);
}

async function createPrivateDir(base: string): Promise<string> {
  const created = await fs.mkdtemp(path.join(base, "manuscript-tmp-"));
  createdFallbacks.add(created);
  registerExitCleanup();
  return created;
}

async function privateDirUnder(base: string): Promise<string> {
  const pending = privateFallbacks.get(base);
  if (pending) {
    const existing = await pending.catch(() => null);
    if (existing && (await isPrivateOwnedDirectory(existing))) return existing;
    const current = privateFallbacks.get(base);
    // Join a replacement created by a concurrent caller while we awaited validation.
    if (current && current !== pending) return current;
    if (current === pending) privateFallbacks.delete(base);
  }
  const next = createPrivateDir(base);
  privateFallbacks.set(base, next);
  try {
    return await next;
  } catch (error) {
    if (privateFallbacks.get(base) === next) privateFallbacks.delete(base);
    throw error;
  }
}

export async function writableTmpDir(): Promise<string> {
  const configured = os.tmpdir();
  if (configured.length > 0) {
    const resolved = path.resolve(configured);
    if (await isWritableDirectory(resolved)) return resolved;
  }
  const seen = new Set<string>();
  for (const fallback of ["/tmp", "/private/tmp"]) {
    const resolved = path.resolve(/* turbopackIgnore: true */ fallback);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    if (await isWritableDirectory(resolved)) return privateDirUnder(resolved);
  }
  throw new Error("No writable temporary directory is available.");
}

export async function envWithWritableTmpDir(
  overrides?: Record<string, string>,
  baseEnv: Record<string, string | undefined> = process.env,
): Promise<NodeJS.ProcessEnv> {
  const merged = { ...baseEnv, ...overrides } as NodeJS.ProcessEnv;
  const current = merged.TMPDIR;
  if (current) {
    const resolved = path.resolve(current);
    if (await isWritableDirectory(resolved)) {
      return current === resolved ? merged : { ...merged, TMPDIR: resolved };
    }
  }
  return { ...merged, TMPDIR: await writableTmpDir() };
}
