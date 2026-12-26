import type { SaveRequest, SaveResult, SourcePath, SourceText, Version } from "./types";

export interface Buffer {
  path: SourcePath;
  agreed: { text: string; version: Version | null };
  text: string;
  editable: boolean;
  sync: Sync;
}

export type Sync =
  | { kind: "idle" }
  | { kind: "sending"; sent: string }
  | { kind: "held"; sectionId: string }
  | { kind: "conflict"; disk: SourceText }
  | { kind: "gone" }
  | { kind: "failed"; message: string; attempts: number };

export type BufferEvent =
  | { type: "typed"; text: string }
  | { type: "idle" }
  | { type: "answered"; result: SaveResult }
  | { type: "refused"; message: string }
  | { type: "disk"; version: Version | null }
  | { type: "fetched"; disk: SourceText }
  | { type: "runEnded" }
  | { type: "resolve"; keep: "mine" | "disk" };

export type BufferEffect =
  | { type: "save"; request: SaveRequest }
  | { type: "fetch"; path: SourcePath }
  | { type: "replace"; text: string }
  | { type: "stash"; text: string; base: string }
  | { type: "unstash" };

export const dirty = (buffer: Buffer) => buffer.text !== buffer.agreed.text;

function stash(buffer: Buffer): BufferEffect {
  return dirty(buffer)
    ? { type: "stash", text: buffer.text, base: buffer.agreed.text }
    : { type: "unstash" };
}

function send(buffer: Buffer, onConflict: SaveRequest["onConflict"] = "refuse") {
  return {
    buffer: { ...buffer, sync: { kind: "sending", sent: buffer.text } as Sync },
    effects: [{ type: "save", request: { path: buffer.path, base: buffer.agreed.text, text: buffer.text, onConflict } }] as BufferEffect[],
  };
}

export function stepBuffer(buffer: Buffer, event: BufferEvent): { buffer: Buffer; effects: BufferEffect[] } {
  const unchanged = { buffer, effects: [] };
  switch (event.type) {
    case "typed": {
      if (!buffer.editable || buffer.sync.kind === "gone") return unchanged;
      const next = { ...buffer, text: event.text };
      return { buffer: next, effects: [stash(next)] };
    }
    case "idle":
      return buffer.editable && dirty(buffer) && (buffer.sync.kind === "idle" || buffer.sync.kind === "failed")
        ? send(buffer) : unchanged;
    case "answered": {
      if (buffer.sync.kind !== "sending") return unchanged;
      const result = event.result;
      if (result.status === "saved") {
        const sent = buffer.sync.sent;
        if (buffer.text !== sent) {
          const next = { ...buffer, agreed: { text: sent, version: null }, sync: { kind: "idle" } as Sync };
          const sending = send(next);
          return { ...sending, effects: [stash(next), ...sending.effects] };
        }
        const text = result.merged ?? sent;
        return {
          buffer: { ...buffer, agreed: { text, version: result.version }, text, sync: { kind: "idle" } },
          effects: [...(text !== buffer.text ? [{ type: "replace", text } as BufferEffect] : []), { type: "unstash" }],
        };
      }
      const sync: Sync = result.status === "held" ? { kind: "held", sectionId: result.sectionId }
        : result.status === "conflict" ? { kind: "conflict", disk: result.disk } : { kind: "gone" };
      return { buffer: { ...buffer, sync }, effects: [] };
    }
    case "refused":
      return { buffer: { ...buffer, sync: { kind: "failed", message: event.message, attempts: buffer.sync.kind === "failed" ? buffer.sync.attempts + 1 : 1 } }, effects: [] };
    case "disk":
      if (event.version === null) return { buffer: { ...buffer, sync: { kind: "gone" } }, effects: [] };
      return buffer.sync.kind === "gone" || (event.version !== buffer.agreed.version && !dirty(buffer) && buffer.sync.kind === "idle")
        ? { buffer, effects: [{ type: "fetch", path: buffer.path }] } : unchanged;
    case "fetched":
      return !dirty(buffer) && buffer.sync.kind !== "sending"
        ? { buffer: { ...buffer, agreed: { text: event.disk.text, version: event.disk.version }, text: event.disk.text, editable: event.disk.editable, sync: { kind: "idle" } }, effects: [{ type: "replace", text: event.disk.text }] }
        : buffer.sync.kind === "gone"
          ? { buffer: { ...buffer, editable: event.disk.editable, sync: { kind: "idle" } }, effects: [] }
          : unchanged;
    case "runEnded":
      return buffer.sync.kind === "held" ? send(buffer) : unchanged;
    case "resolve": {
      if (buffer.sync.kind !== "conflict") return unchanged;
      if (event.keep === "mine") return send(buffer, "mine");
      const disk = buffer.sync.disk;
      return { buffer: { ...buffer, agreed: { text: disk.text, version: disk.version }, text: disk.text, editable: disk.editable, sync: { kind: "idle" } }, effects: [{ type: "replace", text: disk.text }, { type: "unstash" }] };
    }
  }
}

export function saveLabel(buffer: Buffer) {
  switch (buffer.sync.kind) {
    case "sending": return "Saving";
    case "held": return "Waits for the agent";
    case "conflict": return "Changed on disk too";
    case "gone": return "Deleted on disk";
    case "failed": return "Not saved";
    case "idle": return dirty(buffer) ? "Not saved yet" : "Saved";
  }
}

const splitsPair = (text: string, at: number) => at > 0 && at < text.length
  && /[\uD800-\uDBFF]/.test(text[at - 1]) && /[\uDC00-\uDFFF]/.test(text[at]);

export function minimalChange(a: string, b: string): { from: number; to: number; insert: string } | null {
  if (a === b) return null;
  let from = 0;
  while (from < a.length && from < b.length && a[from] === b[from]) from++;
  if (splitsPair(a, from) || splitsPair(b, from)) from--;
  let endA = a.length;
  let endB = b.length;
  while (endA > from && endB > from && a[endA - 1] === b[endB - 1]) { endA--; endB--; }
  if (splitsPair(a, endA) || splitsPair(b, endB)) { endA++; endB++; }
  return { from, to: endA, insert: b.slice(from, endB) };
}
