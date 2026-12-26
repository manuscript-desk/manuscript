import fs from "node:fs/promises";
import path from "node:path";

/** @type {readonly string[]} */
export const PASSWORD_STORE = Object.freeze(["Login Data", "Login Data For Account"].flatMap((name) => ["", "-journal", "-wal", "-shm"].map((end) => name + end)));

/** @type {readonly string[]} */
export const SESSION_RESTORE_FILES = Object.freeze(["Sessions", "Sessions_Encrypted", "Current Session", "Current Tabs", "Last Session", "Last Tabs"]);

const databaseNames = (name) => ["", "-journal", "-wal", "-shm"].map((end) => name + end);
const COOKIE_FILES = databaseNames("Cookies");
const SESSION_DATABASES = [...COOKIE_FILES, ...databaseNames("Device Bound Sessions")].map((name) => ({ name, recursive: false }));
const WEB_STORAGE = [
  "Local Storage", "Session Storage", "IndexedDB", "Service Worker", ...databaseNames("SharedStorage"), "File System", "WebStorage",
].map((name) => ({ name, recursive: true }));
const lstat = (file) => fs.lstat(file).catch((error) => { if (error?.code === "ENOENT") return null; throw error; });
const directory = async (dir) => (await lstat(dir))?.isDirectory() ? dir : null;
const defaultDirectory = (profile) => directory(path.join(profile, "Default"));

async function removeEntries(defaults, entries) {
  let firstError;
  for (const entry of entries) {
    try {
      await fs.rm(path.join(defaults, entry.name), { recursive: entry.recursive, force: true });
    } catch (error) {
      firstError ??= error;
    }
  }
  if (firstError !== undefined) throw firstError;
}

/** @param {string} profile */
export async function removePasswordStore(profile) {
  const defaults = await defaultDirectory(profile);
  if (defaults) await removeEntries(defaults, PASSWORD_STORE.map((name) => ({ name, recursive: false })));
}

/** @param {string} profile */
export async function removeSessionRestoreFiles(profile) {
  const defaults = await defaultDirectory(profile);
  if (defaults) await removeEntries(defaults, SESSION_RESTORE_FILES.map((name) => ({ name, recursive: true })));
}

/** @param {string} profile */
export async function cleanProfileFiles(profile) {
  const defaults = await defaultDirectory(profile);
  if (!defaults) return;
  await removeEntries(defaults, [
    ...PASSWORD_STORE.map((name) => ({ name, recursive: false })),
    ...SESSION_RESTORE_FILES.map((name) => ({ name, recursive: true })),
  ]);
}

/** @param {string} profile */
export async function hasSessionCookies(profile) {
  const defaults = await defaultDirectory(profile);
  if (!defaults) return false;
  const network = await directory(path.join(defaults, "Network"));
  for (const dir of network ? [defaults, network] : [defaults]) {
    for (const name of COOKIE_FILES) if (await lstat(path.join(/* turbopackIgnore: true */ dir, name))) return true;
  }
  return false;
}

/** @param {string} profile */
export async function clearSessionData(profile) {
  const defaults = await defaultDirectory(profile);
  if (!defaults) return;
  let firstError;
  await removeEntries(defaults, [...SESSION_DATABASES, ...WEB_STORAGE]).catch((error) => { firstError ??= error; });
  try {
    const network = await directory(path.join(defaults, "Network"));
    if (network) await removeEntries(network, SESSION_DATABASES);
  } catch (error) { firstError ??= error; }
  await cleanProfileFiles(profile).catch((error) => { firstError ??= error; });
  if (firstError !== undefined) throw firstError;
}
