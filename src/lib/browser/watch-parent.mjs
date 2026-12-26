import fs from "node:fs/promises";
import { chromeRecord, CLEAN_EXIT_MS, ownExit, stopChrome } from "./chrome-process.mjs";
import { cleanProfileFiles } from "./password-store.mjs";

const chrome = chromeRecord(JSON.parse(process.argv[2] ?? "null"));
const lease = process.argv[3];
const cleanExitMs = Number(process.argv[4] ?? CLEAN_EXIT_MS);
if (!chrome || !lease?.startsWith("/") || !Number.isInteger(cleanExitMs) || cleanExitMs < 0) process.exit(2);

let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  try {
    // The server's exit closed Chrome's pipe, so Chrome is already closing by itself; a signal now would leave its SingletonLock behind.
    await ownExit(chrome, cleanExitMs);
    await stopChrome(chrome);
    const held = JSON.parse(await fs.readFile(lease, "utf8"));
    if (held?.watcher?.pid === process.pid && held?.chrome?.pid === chrome.pid && held.chrome.started === chrome.started) {
      await cleanProfileFiles(chrome.profile).catch(() => {});
      await fs.rm(lease, { force: true });
    }
  } catch {}
  process.exit(0);
}

process.stdin.resume();
process.stdin.once("end", stop);
process.stdin.once("error", stop);
process.stdout.write("ready\n");
