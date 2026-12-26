// Stops a verification instance's research Chrome by the PID its profile lease records, through the app's own ownership check.
import fs from "node:fs";
import path from "node:path";
import { chromeRecord, sameProcess, stopChrome } from "../../../../src/lib/browser/chrome-process.mjs";

export const LEASE_FILE = ".manuscript-browser.json";

function recordedChrome(profile) {
  let text;
  try {
    text = fs.readFileSync(path.join(profile, LEASE_FILE), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") return { chrome: null, note: "no research browser lease" };
    throw error;
  }
  let lease;
  try {
    lease = JSON.parse(text);
  } catch {
    return { chrome: null, note: text.trim() ? "an unreadable research browser lease" : "an empty research browser lease" };
  }
  if (lease?.chrome === null) return { chrome: null, note: "a lease with no Chrome yet" };
  const chrome = chromeRecord({ ...lease?.chrome, profile: lease?.profile });
  if (!chrome || lease.profile !== fs.realpathSync(profile)) return { chrome: null, note: "a research browser lease for another profile" };
  return { chrome, note: "" };
}

// `survivor` is judged by PID and start time, so a PID that another process took since is not reported as a Chrome that did not stop.
export async function stopResearchBrowser(profile) {
  if (!fs.existsSync(profile)) return { pid: null, note: "no research profile", survivor: false };
  const { chrome, note } = recordedChrome(profile);
  if (!chrome) return { pid: null, note, survivor: false };
  const stopped = await stopChrome(chrome);
  return { pid: chrome.pid, note: stopped ? `research Chrome ${chrome.pid} stopped` : `research Chrome ${chrome.pid} was not running`, survivor: await sameProcess(chrome.pid, chrome.started) };
}

export async function stopResearchBrowserAfterFailure(profile) {
  try {
    return await stopResearchBrowser(profile);
  } catch (error) {
    return { pid: null, note: `could not stop the research Chrome: ${error.message}`, survivor: false };
  }
}
