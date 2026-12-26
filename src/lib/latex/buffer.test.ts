import { describe, expect, it } from "vitest";
import { dirty, minimalChange, saveLabel, stepBuffer, type Buffer, type BufferEvent, type BufferEffect, type Sync } from "./buffer";
import type { SourcePath, SourceText, Version } from "./types";

const path = "thesis/chapters/a.tex" as SourcePath;
const v = (text: string) => text as Version;
const disk = (text: string): SourceText => ({ path, text, version: v(text), editable: true });
const initial = (): Buffer => ({ path, agreed: { text: "base", version: v("base") }, text: "base", editable: true, sync: { kind: "idle" } });
function script(events: BufferEvent[], buffer = initial()) {
  const effects: BufferEffect[][] = [];
  for (const event of events) {
    const next = stepBuffer(buffer, event);
    buffer = next.buffer;
    effects.push(next.effects);
  }
  return { buffer, effects };
}
const typed = (text: string): BufferEvent => ({ type: "typed", text });
const saved = (merged: string | null = null): BufferEvent => ({ type: "answered", result: { status: "saved", version: v("saved"), merged } });

describe("stepBuffer concurrency scripts", () => {
  it("(a) holds the author's text during a run and merges when it ends", () => {
    const { buffer, effects } = script([typed("mine"), { type: "idle" }, { type: "answered", result: { status: "held", sectionId: "intro" } }, { type: "disk", version: v("agent") }, { type: "runEnded" }, saved("both")]);
    expect(effects[0]).toEqual([{ type: "stash", text: "mine", base: "base" }]);
    expect(effects[3]).toEqual([]);
    expect(effects[4]).toEqual([{ type: "save", request: { path, base: "base", text: "mine", onConflict: "refuse" } }]);
    expect(buffer.text).toBe("both");
    expect(saveLabel(buffer)).toBe("Saved");
    expect(effects[5]).toEqual([{ type: "replace", text: "both" }, { type: "unstash" }]);
  });
  it("(a) follows live agent writes in a clean editor", () => {
    const result = script([{ type: "disk", version: v("agent") }, { type: "fetched", disk: disk("agent") }]);
    expect(result.effects).toEqual([[{ type: "fetch", path }], [{ type: "replace", text: "agent" }]]);
    expect(result.buffer.text).toBe("agent");
  });
  it("(b) follows VS Code when clean and preserves unsaved typing when dirty", () => {
    const result = script([{ type: "disk", version: v("external") }, typed("mine"), { type: "fetched", disk: disk("external") }, { type: "idle" }]);
    expect(result.buffer.text).toBe("mine");
    expect(result.effects[2]).toEqual([]);
    expect(result.effects[3]).toEqual([{ type: "save", request: { path, base: "base", text: "mine", onConflict: "refuse" } }]);
  });
  it.each(["(c) parallel builds leave source versions unchanged", "(d) duplicate build requests leave source versions unchanged"])("%s", () => {
    const result = script([typed("mine"), { type: "idle" }, { type: "disk", version: v("base") }, { type: "idle" }, saved()]);
    expect(result.effects.flat().filter((effect) => effect.type === "save")).toHaveLength(1);
    expect(result.buffer.text).toBe("mine");
    expect(dirty(result.buffer)).toBe(false);
  });
  it("uses the sent text as the next base when typing races a merged response", () => {
    const result = script([typed("sent"), { type: "idle" }, typed("sent plus typing"), saved("sent plus disk")]);
    expect(result.buffer.agreed).toEqual({ text: "sent", version: null });
    expect(result.buffer.text).toBe("sent plus typing");
    expect(result.effects[3]).toEqual([{ type: "stash", base: "sent", text: "sent plus typing" }, { type: "save", request: { path, base: "sent", text: "sent plus typing", onConflict: "refuse" } }]);
  });
  it.each(["mine", "disk"] as const)("resolves overlapping edits with %s", (keep) => {
    const result = script([typed("mine"), { type: "idle" }, { type: "answered", result: { status: "conflict", disk: disk("theirs") } }, { type: "resolve", keep }]);
    expect(result.effects[3]).toEqual(keep === "mine"
      ? [{ type: "save", request: { path, base: "base", text: "mine", onConflict: "mine" } }]
      : [{ type: "replace", text: "theirs" }, { type: "unstash" }]);
    expect(result.buffer.text).toBe(keep === "mine" ? "mine" : "theirs");
  });
  it("retries refused saves and counts repeated failures", () => {
    const result = script([typed("mine"), { type: "idle" }, { type: "refused", message: "Offline" }, { type: "refused", message: "Offline" }]);
    expect(result.buffer.sync).toEqual({ kind: "failed", message: "Offline", attempts: 2 });
    expect(stepBuffer(result.buffer, { type: "idle" }).effects[0]?.type).toBe("save");
  });
  it("unstashes text undone to its base and refuses edits to unavailable sources", () => {
    expect(script([typed("mine"), typed("base")]).effects[1]).toEqual([{ type: "unstash" }]);
    for (const buffer of [{ ...initial(), editable: false }, { ...initial(), sync: { kind: "gone" } as Sync }]) {
      expect(stepBuffer(buffer, typed("mine"))).toEqual({ buffer, effects: [] });
    }
  });
  it("marks deletion without losing unsaved text", () => {
    const result = script([typed("mine"), { type: "disk", version: null }, { type: "idle" }]);
    expect(saveLabel(result.buffer)).toBe("Deleted on disk");
    expect(result.buffer.text).toBe("mine");
    expect(result.effects[2]).toEqual([]);
  });
  it("fetches a reappearing file even when its version matches the old base", () => {
    const result = script([{ type: "disk", version: null }, { type: "disk", version: v("base") }, { type: "fetched", disk: disk("restored") }]);
    expect(result.effects[1]).toEqual([{ type: "fetch", path }]);
    expect(result.buffer.text).toBe("restored");
    expect(result.buffer.sync.kind).toBe("idle");
  });
  it("makes a dirty restored file editable and merges against the original base on save", () => {
    const result = script([typed("mine"), { type: "disk", version: null }, { type: "disk", version: v("restored") }, { type: "fetched", disk: disk("restored") }, { type: "idle" }]);
    expect(result.effects[2]).toEqual([{ type: "fetch", path }]);
    expect(result.effects[3]).toEqual([]);
    expect(result.buffer.text).toBe("mine");
    expect(result.effects[4]).toEqual([{ type: "save", request: { path, base: "base", text: "mine", onConflict: "refuse" } }]);
  });
  it("ignores an answer after deletion and a repeated own version", () => {
    expect(script([{ type: "disk", version: v("base") }]).effects).toEqual([[]]);
    expect(script([typed("mine"), { type: "idle" }, { type: "disk", version: null }, saved()]).buffer.sync.kind).toBe("gone");
  });
});

describe("saveLabel", () => {
  it.each<[Sync, string]>([[{ kind: "idle" }, "Saved"], [{ kind: "sending", sent: "x" }, "Saving"], [{ kind: "held", sectionId: "a" }, "Waits for the agent"], [{ kind: "conflict", disk: disk("x") }, "Changed on disk too"], [{ kind: "gone" }, "Deleted on disk"], [{ kind: "failed", attempts: 1, message: "Offline" }, "Not saved"]])("describes %j", (sync, label) => {
    expect(saveLabel({ ...initial(), sync })).toBe(label);
  });
  it("derives dirtiness", () => expect(saveLabel({ ...initial(), text: "mine" })).toBe("Not saved yet"));
});

describe("minimalChange", () => {
  it.each([["same", "same", null], ["", "abc", { from: 0, to: 0, insert: "abc" }], ["abc", "", { from: 0, to: 3, insert: "" }], ["abc def", "abc new def", { from: 4, to: 4, insert: "new " }], ["a😀z", "a😁z", { from: 1, to: 3, insert: "😁" }], ["a😀z", "a🨀z", { from: 1, to: 3, insert: "🨀" }]] as const)("changes %s to %s", (a, b, expected) => {
    const change = minimalChange(a, b);
    expect(change).toEqual(expected);
    if (change) expect(a.slice(0, change.from) + change.insert + a.slice(change.to)).toBe(b);
  });
});
