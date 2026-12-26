import type { Storage } from "../workspace/index.ts";

export interface PendingSave {
  since: number;
  label: string;
  timer?: ReturnType<typeof setTimeout>;
  due: number;
}

const state = globalThis as typeof globalThis & { manuscriptHistoryAutosaves?: Map<string, PendingSave> };
export const pending = state.manuscriptHistoryAutosaves ??= new Map();

export function cancelAutosave(storage: Storage) {
  const request = pending.get(storage.key);
  if (request) clearTimeout(request.timer);
  pending.delete(storage.key);
}
