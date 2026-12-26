import { spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import lockfile from "proper-lockfile";
import { z } from "zod";
import { CLEAN_EXIT_MS, ownExit, ownsChrome, processStart, processStatus, stopChrome, type ChromeRecord } from "./chrome-process.mjs";
import { BrowserRefusal } from "./refusal";

export const PID_FILE = ".manuscript-browser.json";
const processSchema = z.object({ pid: z.number().int().positive(), started: z.string().min(1) }).strict();
const leaseSchema = z.object({
  engine: z.uuid(), profile: z.string().min(1), owner: processSchema, chrome: processSchema.nullable(),
  watcher: processSchema.nullable().optional(),
}).strict();
export type LeaseRecord = z.infer<typeof leaseSchema>;
type ProcessRecord = z.infer<typeof processSchema>;

const SERVER_IN_USE = "Another server owns the research browser profile.";
const profileInUse = Symbol.for("manuscript.research-browser.profile-in-use");
export class ProfileInUse extends BrowserRefusal {
  readonly [profileInUse] = true;
}

export function isProfileInUse(error: unknown): error is ProfileInUse {
  return error instanceof Error && profileInUse in error;
}

export function errorCode(error: unknown): string | undefined {
  return error instanceof Error && "code" in error && typeof error.code === "string" ? error.code : undefined;
}

function parseLease(text: string): LeaseRecord | null {
  try { return leaseSchema.parse(JSON.parse(text)); } catch { return null; }
}

async function readLease(file: string): Promise<{ text: string; record: LeaseRecord | null } | null> {
  try {
    if (!(await fs.lstat(file)).isFile()) throw new ProfileInUse("The research browser profile lease is not a regular file.");
    const text = await fs.readFile(file, "utf8");
    return { text, record: parseLease(text) };
  } catch (error) {
    if (errorCode(error) === "ENOENT") return null;
    throw error;
  }
}

async function removeIfUnchanged(file: string, text: string, assertLocked?: () => void): Promise<void> {
  const now = await readLease(file);
  if (now && now.text === text) {
    assertLocked?.();
    await fs.rm(file, { force: true });
  }
}

async function writeAtomically(file: string, record: LeaseRecord, install: (temp: string) => Promise<void>): Promise<void> {
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(record), { flag: "wx", mode: 0o600 });
    await install(temp);
  } finally { await fs.rm(temp, { force: true }); }
}

async function liveProcess(pid: number) {
  const status = await processStatus(pid);
  if (status) return status.state.startsWith("Z") ? null : status;
  try { process.kill(pid, 0); }
  catch (error) { if (errorCode(error) === "ESRCH") return null; }
  throw new ProfileInUse("The research browser profile owner could not be checked.");
}

async function checkOwner(record: LeaseRecord | null, engine: string): Promise<void> {
  if (record && record.engine !== engine && (await liveProcess(record.owner.pid))?.started === record.owner.started) {
    throw new ProfileInUse(SERVER_IN_USE);
  }
}

interface LeaseRecovery {
  staleChrome?: "stop" | "refuse";
  cleanExitMs?: number;
}

export async function clearStaleLease(
  profile: string, engine: string, { staleChrome = "stop", cleanExitMs = CLEAN_EXIT_MS }: LeaseRecovery = {},
): Promise<void> {
  const file = path.join(profile, PID_FILE);
  const held = await readLease(file);
  if (!held) return;
  await checkOwner(held.record, engine);
  let compromised = false;
  const assertLocked = () => {
    if (compromised) throw new ProfileInUse("The research browser profile lease lock was lost.");
  };
  const unlock = await lockfile.lock(file, {
    realpath: false, stale: 60_000, retries: 0, onCompromised: () => { compromised = true; },
  }).catch((error: unknown) => {
    if (errorCode(error) === "ENOENT") return null;
    if (errorCode(error) === "ELOCKED") throw new ProfileInUse(SERVER_IN_USE);
    throw error;
  });
  if (!unlock) return;
  try { await recoverLease(); }
  finally { await unlock().catch(() => undefined); }

  async function recoverLease(): Promise<void> {
    const held = await readLease(file);
    if (!held) return;
    await checkOwner(held.record, engine);
    const { record } = held;
    if (record?.watcher && (await liveProcess(record.watcher.pid))?.started === record.watcher.started) {
      if (staleChrome === "refuse" || !await ownExit({ ...record.watcher, profile }, cleanExitMs) ||
          (await liveProcess(record.watcher.pid))?.started === record.watcher.started) {
        throw new ProfileInUse("The previous research browser is still closing.");
      }
      return recoverLease();
    }
    const chrome = record?.chrome && { ...record.chrome, profile };
    if (staleChrome === "refuse" && chrome && (await liveProcess(chrome.pid))?.started === chrome.started) {
      throw new ProfileInUse("The previous research browser is still closing.");
    }
    if (!record || record.profile !== profile || staleChrome === "refuse") {
      await singletonToClear(profile);
    } else if (chrome && await ownsChrome(chrome) && !(await ownExit(chrome, cleanExitMs))) {
      // Chrome 158 can drop SingletonLock several seconds before its process exits.
      const lock = await fs.readlink(path.join(profile, "SingletonLock")).catch(() => "");
      if (singletonPid(lock) !== chrome.pid) throw new ProfileInUse("The stale research browser PID and profile lock do not agree.");
      assertLocked();
      await stopChrome(chrome);
    }
    await removeIfUnchanged(file, held.text, assertLocked);
  }
}

export interface Lease {
  readonly file: string;
  attach(chrome: ChromeRecord): Promise<void>;
  watch(watcher: ProcessRecord): Promise<void>;
  release(): Promise<void>;
}

export async function claimLease(profile: string, engine: string, recovery?: LeaseRecovery): Promise<Lease> {
  const file = path.join(profile, PID_FILE);
  const started = await processStart(process.pid);
  if (!started) throw new BrowserRefusal("The server's own start time is unreadable.");
  let record: LeaseRecord = { engine, profile, owner: { pid: process.pid, started }, chrome: null, watcher: null };
  for (let attempt = 0; ; attempt++) {
    try {
      await writeAtomically(file, record, (temp) => fs.link(temp, file));
      break;
    } catch (error) {
      if (errorCode(error) !== "EEXIST" || attempt > 0) {
        throw errorCode(error) === "EEXIST" ? new ProfileInUse(SERVER_IN_USE) : error;
      }
      await clearStaleLease(profile, engine, recovery);
    }
  }
  const holds = (text: string) => parseLease(text)?.engine === engine;
  const update = async (change: Partial<LeaseRecord>) => {
    const held = await readLease(file);
    if (!held || !holds(held.text)) throw new BrowserRefusal("The research browser profile lease was lost.");
    record = { ...record, ...change };
    await writeAtomically(file, record, (temp) => fs.rename(temp, file));
  };
  return {
    file,
    attach: ({ pid, started }) => update({ chrome: { pid, started } }),
    watch: (watcher) => update({ watcher }),
    async release() {
      const held = await readLease(file);
      if (held && holds(held.text)) await removeIfUnchanged(file, held.text);
    },
  };
}

function singletonPid(lock: string): number {
  return Number(/^.+-(\d+)$/.exec(lock)?.[1]);
}

// Measured on Chrome 158: a SingletonLock left by a killed Chrome whose PID another Chrome now has makes the next start wait 20 s and then kill that Chrome.
// liveProcess ignores zombie states ("Z"), so the lock of a Chrome that has exited but is not yet reaped goes too.
async function singletonToClear(profile: string): Promise<boolean> {
  const lock = await fs.readlink(path.join(profile, "SingletonLock")).catch((error: unknown) => {
    if (errorCode(error) !== "ENOENT") throw new ProfileInUse("The research browser profile lock could not be verified.");
    return null;
  });
  if (lock === null) return false;
  const pid = singletonPid(lock);
  if (!Number.isSafeInteger(pid) || pid < 1) throw new ProfileInUse("The research browser profile lock could not be verified.");
  const status = await liveProcess(pid);
  if (status && (!status.command || status.command.includes(`--user-data-dir=${profile}`))) {
    throw new ProfileInUse("Another Chrome is using the research browser profile.");
  }
  return true;
}

export async function clearStaleSingleton(profile: string): Promise<void> {
  if (!await singletonToClear(profile)) return;
  for (const name of ["SingletonLock", "SingletonSocket", "SingletonCookie"]) await fs.rm(path.join(/* turbopackIgnore: true */ profile, name), { force: true });
}

function moduleFolder(): string | null {
  try { return path.dirname(fileURLToPath(import.meta.url)); } catch { return null; }
}

// A bundler may give this module a URL outside the source tree, so the app folder is the fallback.
function watcherScript(): string {
  const folder = moduleFolder();
  const candidates = [...(folder ? [path.join(folder, "watch-parent.mjs")] : []),
    path.join(/* turbopackIgnore: true */ process.cwd(), "src/lib/browser/watch-parent.mjs")];
  const found = candidates.find((file) => existsSync(file));
  if (!found) throw new BrowserRefusal("The research browser parent watch is missing.");
  return found;
}

export async function watchParent(chrome: ChromeRecord, lease: string, cleanExitMs: number, signal?: AbortSignal): Promise<ChildProcess> {
  const watcher = spawn(process.execPath, [watcherScript(), JSON.stringify(chrome), lease, String(cleanExitMs)], { detached: true, stdio: ["pipe", "pipe", "ignore"] });
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => done(new BrowserRefusal("Research browser parent watch did not start.")), 10_000);
      const aborted = () => done(new BrowserRefusal("The research browser start was stopped."));
      function done(error?: Error) {
        clearTimeout(timer); signal?.removeEventListener("abort", aborted);
        if (error) reject(error); else resolve();
      }
      signal?.addEventListener("abort", aborted, { once: true });
      watcher.once("error", done);
      watcher.once("exit", () => done(new BrowserRefusal("Research browser parent watch exited.")));
      watcher.stdout?.once("data", () => done());
    });
  } catch (error) {
    watcher.stdin?.destroy();
    if (watcher.exitCode === null && watcher.signalCode === null) watcher.kill("SIGKILL");
    throw error;
  }
  watcher.unref();
  return watcher;
}
