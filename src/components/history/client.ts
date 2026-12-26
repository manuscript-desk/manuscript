import type { Snapshot } from "@/lib/history/types";

export const historyRestored = "manuscript:history-restored";

export async function requestHistory<T>(url: string, body?: object, signal?: AbortSignal): Promise<T> {
  const response = await fetch(url, body === undefined ? { cache: "no-store", signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal,
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(typeof data?.error === "string" ? data.error : "History is unavailable.");
  return data as T;
}

export async function saveCopy(label?: string) {
  const { snapshot } = await requestHistory<{ snapshot: Snapshot }>("/api/history", { label });
  return snapshot;
}
