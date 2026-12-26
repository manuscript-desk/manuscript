import { activeLock, holdTree, RunLockedError } from "../lock";
import type { Storage } from "../workspace/index.ts";
import { cancelAutosave, pending, type PendingSave } from "./autosave-state";
import { capture } from "./store";

export { cancelAutosave };

const IDLE = 30_000;
const MAX_WAIT = 5 * 60_000;
const RETRY = 5_000;

function arm(storage: Storage, entry: PendingSave, due: number) {
  clearTimeout(entry.timer);
  entry.due = due;
  entry.timer = setTimeout(() => { void flush(storage, entry); }, Math.max(0, due - Date.now()));
  entry.timer.unref?.();
}

async function flush(storage: Storage, entry: PendingSave) {
  const due = entry.due;
  try {
    const busy = await activeLock(storage);
    if (pending.get(storage.key) !== entry || entry.due !== due) return;
    if (busy) { arm(storage, entry, Date.now() + RETRY); return; }
    await holdTree(storage, "a version save", async (hold) => {
      if (pending.get(storage.key) === entry && entry.due === due) {
        await capture(storage, { kind: "autosave", label: entry.label, hold });
      }
    });
  } catch (error) {
    if (error instanceof RunLockedError) {
      if (pending.get(storage.key) === entry && entry.due === due) arm(storage, entry, Date.now() + RETRY);
      return;
    }
    console.error("Could not save a version of the thesis:", error instanceof Error ? error.message : String(error));
  }
  if (pending.get(storage.key) === entry && entry.due === due) pending.delete(storage.key);
}

export function scheduleAutosave(storage: Storage, label = "Autosave") {
  const now = Date.now();
  const entry = pending.get(storage.key) ?? { since: now, label, due: 0 };
  entry.label = label;
  pending.set(storage.key, entry);
  arm(storage, entry, Math.min(now + IDLE, entry.since + MAX_WAIT));
}
