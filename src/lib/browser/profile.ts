import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { errorCode } from "./lifecycle";
import type { TimeMachineExclusion } from "./oxford-session-types";
import { cleanProfileFiles, PASSWORD_STORE, SESSION_RESTORE_FILES } from "./password-store.mjs";
import { BrowserRefusal } from "./refusal";

export { PASSWORD_STORE, SESSION_RESTORE_FILES };

export const PROFILE_MARKER = ".manuscript-research-profile";
const absent = (error: unknown) => { if (errorCode(error) === "ENOENT") return null; throw error; };
const runExec = promisify(execFile);
const tmutil = "/usr/bin/tmutil";
const tmOptions = { encoding: "utf8", timeout: 5000, maxBuffer: 64 * 1024 } as const;
const BACKUP_EXCLUDE_ATTR = "com.apple.metadata:com_apple_backup_excludeItem";
// The binary plist for "com.apple.backupd" matches the attribute written by tmutil addexclusion.
const BACKUP_EXCLUDE_HEX = "62706c69737430305f1011636f6d2e6170706c652e6261636b75706408000000000000010100000000000000010000000000000000000000000000001c";

type TimeMachineExec = (file: string, args: string[], options: typeof tmOptions & { env: NodeJS.ProcessEnv }) => Promise<{ stdout: string }>;

export async function timeMachineStatus(dir: string, exec: TimeMachineExec = runExec): Promise<TimeMachineExclusion> {
  if (process.platform !== "darwin") return "unknown";
  try {
    if (!(await fs.lstat(dir)).isDirectory()) return "unknown";
    const { stdout } = await exec(tmutil, ["isexcluded", dir], { ...tmOptions, env: { ...process.env, LC_ALL: "C" } });
    const result = /^\[(Excluded|Included)\][ \t]+[^\r\n]+\r?\n?$/.exec(stdout);
    return result?.[1] === "Excluded" ? "excluded" : result?.[1] === "Included" ? "included" : "unknown";
  } catch { return "unknown"; }
}

export function inside(parent: string, candidate: string): boolean {
  const rel = path.relative(parent, candidate);
  return rel === "" || (rel !== ".." && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel));
}

async function canonical(file: string): Promise<string> {
  try { return await fs.realpath(file); }
  catch (error) {
    if (errorCode(error) !== "ENOENT") throw error;
    const parent = path.dirname(file);
    if (parent === file) throw error;
    return path.join(/* turbopackIgnore: true */ await canonical(parent), path.basename(file));
  }
}

// Each pair is a parent folder under HOME and the name prefix of a personal browser's user-data folder in it, for macOS and Linux.
const BROWSER_ROOTS: readonly (readonly [string, string])[] = [
  ["Library/Application Support/Google", "Chrome"], ["Library/Application Support", "Chromium"], ["Library/Application Support", "BraveSoftware"],
  ["Library/Application Support", "Microsoft Edge"], ["Library/Application Support", "Vivaldi"], ["Library/Application Support", "Arc"],
  [".config", "google-chrome"], [".config", "chromium"], [".config", "BraveSoftware"], [".config", "microsoft-edge"], [".config", "vivaldi"],
];

const missing = (error: unknown) => errorCode(error) === "ENOENT" || errorCode(error) === "ENOTDIR";

// A macOS volume folds case and the long s, so a missing "chromium" or "Braveſoftware" is the folder a personal "Chromium" or "BraveSoftware" opens later.
const fold = (name: string) => name.toUpperCase().toLowerCase();

async function personalBrowser(home: string, dir: string): Promise<boolean> {
  const target = fold(dir);
  const folders: string[] = [];
  for (const [parent, prefix] of BROWSER_ROOTS) {
    const base = await canonical(path.join(/* turbopackIgnore: true */ home, parent));
    if (inside(fold(base), target) && path.relative(fold(base), target).split(path.sep)[0].startsWith(fold(prefix))) return true;
    const names = await fs.readdir(/* turbopackIgnore: true */ base).catch((error: unknown) => { if (missing(error)) return []; throw error; });
    folders.push(path.join(/* turbopackIgnore: true */ base, prefix), ...names.filter((name) => fold(name).startsWith(fold(prefix))).map((name) => path.join(/* turbopackIgnore: true */ base, name)));
  }
  return (await Promise.all(folders.map(canonical))).some((folder) => inside(fold(folder), target) || inside(target, fold(folder)));
}

const plain = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);

const BROKEN_PREFERENCES = "Invalid research browser preferences. Delete Default/Preferences in the research profile folder (MANUSCRIPT_RESEARCH_PROFILE, by default ~/Library/Application Support/Manuscript/research-browser), and the next start writes a new one.";

async function readPrefs(file: string): Promise<Record<string, unknown>> {
  let prefs: unknown = null;
  try { prefs = JSON.parse(await fs.readFile(file, "utf8")); }
  catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  if (!plain(prefs)) throw new BrowserRefusal(BROKEN_PREFERENCES);
  return prefs;
}

// Chrome 158 no longer reads profile.password_manager_enabled (measured in chrome://prefs-internals), so false there only replaces the true that earlier seeds wrote.
// Chrome 158 kept a typed user name in Web Data's autocomplete until autofill.profile_enabled was false, and it drops a written autofill.enabled (measured, engine.test.ts).
function savingOff(prefs: Record<string, unknown>): Record<string, unknown> & { profile: Record<string, unknown> } {
  if ((prefs.profile !== undefined && !plain(prefs.profile)) || (prefs.autofill !== undefined && !plain(prefs.autofill))) throw new BrowserRefusal(BROKEN_PREFERENCES);
  return { ...prefs, credentials_enable_service: false, credentials_enable_autosignin: false, profile: { ...prefs.profile, password_manager_enabled: false },
    autofill: { ...prefs.autofill, profile_enabled: false, credit_card_enabled: false } };
}

// Only a new profile gets these, so the author's later choices of PDF handling and pop-ups stay.
function firstSeed(prefs: Record<string, unknown>): Record<string, unknown> {
  const off = savingOff(prefs);
  return { ...off,
    plugins: { ...prefs.plugins as object, always_open_pdf_externally: true },
    profile: { ...off.profile, default_content_setting_values: { popups: 2, ...off.profile.default_content_setting_values as object } },
    sync: { ...prefs.sync as object, requested: false },
  };
}

// An unmarked folder is taken only when it is missing, empty or holds just the seeded preferences, so a crash before the marker cannot block it.
async function refuseUnmarked(dir: string): Promise<void> {
  const names = await fs.readdir(dir).catch((error: unknown) => { if (errorCode(error) === "ENOENT") return []; throw error; });
  if (!names.length) return;
  const defaults = path.join(dir, "Default");
  if (names.length === 1 && names[0] === "Default") {
    const kind = await fs.lstat(defaults);
    if (kind.isSymbolicLink()) throw new BrowserRefusal("Research profile preferences must not be symbolic links.");
    if (kind.isDirectory()) {
      const inner = await fs.readdir(defaults);
      if (!inner.length) return;
      if (inner.length === 1 && inner[0] === "Preferences") {
        if (!(await fs.lstat(path.join(defaults, "Preferences"))).isFile()) throw new BrowserRefusal("Research profile preferences must be a regular file.");
        return;
      }
    }
  }
  throw new BrowserRefusal("Refusing an unmarked folder that is not empty as the research profile.");
}

export async function inspectResearchProfile(
  root: string, env: Record<string, string | undefined> = process.env, home = os.homedir(),
): Promise<{ dir: string; state: "absent" | "uninitialized" | "marked" }> {
  const configured = env.MANUSCRIPT_RESEARCH_PROFILE;
  if (configured !== undefined && (!configured.trim() || !path.isAbsolute(configured) || /[\x00-\x1f]/.test(configured))) {
    throw new BrowserRefusal("MANUSCRIPT_RESEARCH_PROFILE must be an absolute directory path.");
  }
  const dir = await canonical(configured ?? path.join(home, "Library/Application Support/Manuscript/research-browser"));
  const repo = await fs.realpath(root);
  if (inside(repo, dir)) throw new BrowserRefusal("The research profile must be outside the repository.");
  if (inside(dir, repo)) throw new BrowserRefusal("The research profile must not contain the repository.");
  for (const kept of [home, path.join(home, "Library/Application Support")]) {
    if (inside(dir, await canonical(kept))) throw new BrowserRefusal("The research profile must not contain the home folder or Application Support.");
  }
  if (await personalBrowser(home, dir)) {
    throw new BrowserRefusal("The research browser cannot use a personal browser profile or a folder that holds one.");
  }
  const folder = await fs.lstat(dir).catch(absent);
  if (!folder) return { dir, state: "absent" };
  if (!folder.isDirectory()) throw new BrowserRefusal("The research profile must be a directory.");
  const marker = await fs.lstat(path.join(dir, PROFILE_MARKER)).catch(absent);
  if (marker && !marker.isFile()) throw new BrowserRefusal("The research profile marker must be a regular file.");
  if (marker) return { dir, state: "marked" };
  await refuseUnmarked(dir);
  return { dir, state: "uninitialized" };
}

const preparationsKey = Symbol.for("manuscript.research-browser.profile-preparations");
const shared = globalThis as typeof globalThis & { [preparationsKey]?: Map<string, Promise<string>> };
const preparations = shared[preparationsKey] ??= new Map();

async function excludeFromTimeMachine(dir: string): Promise<void> {
  if (process.platform !== "darwin") return;
  try {
    await runExec("/usr/bin/xattr", ["-p", BACKUP_EXCLUDE_ATTR, dir], tmOptions);
  } catch {
    await runExec("/usr/bin/xattr", ["-wx", BACKUP_EXCLUDE_ATTR, BACKUP_EXCLUDE_HEX, dir], tmOptions).catch(() => {});
  }
}

export async function researchProfileDir(root: string, env: Record<string, string | undefined> = process.env, home = os.homedir()): Promise<string> {
  const inspected = await inspectResearchProfile(root, env, home);
  const pending = preparations.get(inspected.dir);
  if (pending) return pending;
  const prepared = prepareResearchProfile(inspected);
  preparations.set(inspected.dir, prepared);
  try { return await prepared; }
  finally { preparations.delete(inspected.dir); }
}

async function prepareResearchProfile({ dir, state }: Awaited<ReturnType<typeof inspectResearchProfile>>): Promise<string> {
  const marker = path.join(dir, PROFILE_MARKER);
  const file = path.join(dir, "Default", "Preferences");
  const existingMarker = await fs.lstat(marker).catch(absent);
  if (existingMarker && !existingMarker.isFile()) throw new BrowserRefusal("The research profile marker must be a regular file.");
  if (!existingMarker && state === "marked") throw new BrowserRefusal("The research profile marker went away during preparation.");
  const marked = existingMarker !== null;
  const seed = marked ? null : firstSeed(await fs.lstat(file).catch(absent) ? await readPrefs(file) : {});
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  await fs.chmod(dir, 0o700);
  if (seed) {
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    await fs.writeFile(file, JSON.stringify(seed), { mode: 0o600 });
    await fs.writeFile(marker, "Manuscript research browser\n", { flag: "wx", mode: 0o600 }).catch(async (error: unknown) => {
      if (errorCode(error) !== "EEXIST") throw error;
      if (!(await fs.lstat(marker)).isFile()) throw new BrowserRefusal("The research profile marker must be a regular file.");
    });
  }
  await excludeFromTimeMachine(dir);
  return dir;
}

// The engine calls this at each start, under its lease and before Chrome starts, so no Chrome holds these files.
// With saving off Chrome still fills a password that it saved before, so the store goes too, removed by name and never opened.
export async function keepSavingOff(dir: string): Promise<void> {
  const defaults = path.join(dir, "Default");
  const folder = await fs.lstat(defaults).catch(absent);
  if (folder?.isSymbolicLink()) throw new BrowserRefusal("Research profile preferences must not be symbolic links.");
  if (folder && !folder.isDirectory()) throw new BrowserRefusal("Research profile preferences must be in a folder.");
  const file = path.join(defaults, "Preferences");
  const kind = await fs.lstat(file).catch(absent);
  if (kind && !kind.isFile()) throw new BrowserRefusal("Research profile preferences must be a regular file.");
  // A marked profile that has lost its preferences gets the first seed again, so deleting a broken file, as the refusal says, keeps PDFs external.
  const prefs = kind ? savingOff(await readPrefs(file)) : firstSeed({});
  if (!folder) await fs.mkdir(defaults, { mode: 0o700 });
  await cleanProfileFiles(dir);
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    await fs.writeFile(temp, JSON.stringify(prefs), { flag: "wx", mode: 0o600 });
    await fs.rename(temp, file);
  } finally { await fs.rm(temp, { force: true }); }
}
