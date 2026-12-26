import { execFile } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const STATUS = /^\s*(\S+)\s+(\S+\s+\S+\s+\d+\s+\d+:\d+:\d+\s+\d+)\s+(.*)$/s;

/**
 * @typedef {{ pid: number; started: string; profile: string }} ChromeRecord
 * @typedef {{ state: string; started: string; command: string }} ProcessStatus
 */

/** @param {number} pid @returns {Promise<ProcessStatus | null>} */
export async function processStatus(pid) {
  if (!Number.isInteger(pid) || pid < 1) return null;
  try {
    // The lease stores this start time and another process reads it again, so the zone and locale are pinned.
    const env = { ...process.env, LC_ALL: "C", TZ: "UTC" };
    const { stdout } = await run("/bin/ps", ["-ww", "-o", "stat=,lstart=,command=", "-p", String(pid)], { encoding: "utf8", timeout: 10_000, env });
    const match = STATUS.exec(stdout.trimEnd());
    return match ? { state: match[1], started: match[2].replace(/\s+/g, " "), command: match[3] } : null;
  } catch {
    return null;
  }
}

/** @param {number} pid */
export async function alive(pid) {
  const status = await processStatus(pid);
  return status !== null && !status.state.startsWith("Z");
}

/** @param {number} pid @returns {Promise<string | null>} */
export async function processStart(pid) {
  return (await processStatus(pid))?.started ?? null;
}

/** @param {number} pid @param {string} started */
export async function sameProcess(pid, started) {
  const status = await processStatus(pid);
  return status !== null && !status.state.startsWith("Z") && status.started === started;
}

/** @param {ChromeRecord} chrome */
export async function ownsChrome(chrome) {
  const status = await processStatus(chrome.pid);
  return status !== null && !status.state.startsWith("Z") && status.started === chrome.started &&
    status.command.includes(`--user-data-dir=${chrome.profile}`) && status.command.includes("--remote-debugging-pipe");
}

/** @param {number} pid @param {NodeJS.Signals} name */
function signal(pid, name) {
  try {
    process.kill(pid, name);
  } catch (error) {
    if (!(error instanceof Error) || !("code" in error) || error.code !== "ESRCH") throw error;
  }
}

// Measured on Chrome 158: when its pipe closes, Chrome exits cleanly and removes its SingletonLock, in 0.1 to 0.4 s before its first print context and in 1.8 to 5.9 s after one;
// a SIGTERM makes it exit at once and leave the lock, and a second signal can kill it in the middle of a Local State write.
export const CLEAN_EXIT_MS = 10_000;

/** @param {ChromeRecord} chrome @param {number} ms @returns {Promise<boolean>} whether the recorded Chrome exited by itself within `ms` */
export async function ownExit(chrome, ms) {
  const deadline = Date.now() + ms;
  while (await sameProcess(chrome.pid, chrome.started)) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return true;
}

// An exiting process keeps its PID and start time but hides its arguments, so the wait follows the start time.
/** @param {ChromeRecord} chrome @param {number} [graceMs] @returns {Promise<boolean>} whether this call stopped a running Chrome */
export async function stopChrome(chrome, graceMs = 3000) {
  if (!(await ownsChrome(chrome))) return false;
  for (const name of ["SIGTERM", "SIGKILL"]) {
    signal(chrome.pid, name);
    for (let waited = 0; waited < graceMs && (await sameProcess(chrome.pid, chrome.started)); waited += 100) await new Promise((resolve) => setTimeout(resolve, 100));
    if (!(await sameProcess(chrome.pid, chrome.started))) return true;
  }
  throw new Error(`The recorded research Chrome ${chrome.pid} did not stop.`);
}

/** @param {unknown} value @returns {ChromeRecord | null} */
export function chromeRecord(value) {
  if (!value || typeof value !== "object") return null;
  const { pid, started, profile } = value;
  return typeof pid === "number" && Number.isInteger(pid) && pid > 0 && typeof started === "string" && started.length > 0 &&
    typeof profile === "string" && profile.startsWith("/") ? { pid, started, profile } : null;
}
