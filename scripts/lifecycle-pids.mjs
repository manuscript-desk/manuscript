import { appendFileSync } from "node:fs";
import fs from "node:fs/promises";

// A sandbox that denies `ps` still lets a process signal its own descendants, so these helpers use only `process.kill`.
// Each recorded process was started with `detached: true` and leads its own process group, which also holds Chrome's helpers.
// A PID whose process and group the run saw gone is marked so, and no later stop signals a process that has taken that PID since.

/** @param {number} target */
function signalled(target) {
  try {
    process.kill(target, 0);
    return true;
  } catch (error) {
    return /** @type {NodeJS.ErrnoException} */ (error).code === "EPERM";
  }
}

/** @param {number} pid @returns {boolean} whether the process or any member of its process group still exists */
export const running = (pid) => signalled(pid) || signalled(-pid);

/** @param {string | undefined} file @param {number | undefined} pid */
export function recordPid(file, pid) {
  if (file && pid) appendFileSync(file, `${pid}\n`);
}

/** @param {string | undefined} file @param {number | undefined} pid @returns {boolean} whether the process and its group were gone and are now marked so */
export function recordGone(file, pid) {
  if (!file || !pid || running(pid)) return false;
  appendFileSync(file, `-${pid}\n`);
  return true;
}

/** @param {string} file @returns {Promise<number[]>} the recorded processes that the run did not see gone */
export async function recordedPids(file) {
  const text = await fs.readFile(file, "utf8").catch((error) => {
    if (error?.code === "ENOENT") return "";
    throw error;
  });
  const open = new Set();
  for (const value of text.split("\n").filter(Boolean).map(Number)) {
    if (value < 0) open.delete(-value);
    else open.add(value);
  }
  return [...open].filter((pid) => Number.isInteger(pid) && pid > 1 && pid !== process.pid);
}

/** @param {number[]} pids @param {number} [ms] @returns {Promise<number[]>} the recorded processes that still run after `ms` */
export async function stopPids(pids, ms = 10_000) {
  for (const pid of pids.filter(running)) {
    for (const target of [-pid, pid]) {
      try {
        process.kill(target, "SIGKILL");
      } catch {
        // ESRCH: that group or process has gone; EPERM leaves it running, and the caller reports it.
      }
    }
  }
  for (const deadline = Date.now() + ms; pids.some(running) && Date.now() < deadline;) await new Promise((resolve) => setTimeout(resolve, 50));
  return pids.filter(running);
}
