import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdTreeForRun } from "../lock";
import { adHocStorage, type Storage } from "../workspace";
import { cancelAutosave, list, scheduleAutosave } from "./index";

let storage: Storage;
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-autosave-"));
  storage = adHocStorage(root);
  await fs.mkdir(path.join(root, "notes"));
  await fs.writeFile(path.join(root, "notes/draft.md"), "First draft.\n");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
});
afterEach(async () => {
  cancelAutosave(storage);
  vi.useRealTimers();
  await fs.rm(root, { recursive: true, force: true });
});

const waitForCopies = (count: number) => vi.waitFor(async () => expect(await list(storage)).toHaveLength(count), { timeout: 3000 });

it("coalesces saves until the last edit has been quiet for 30 seconds", async () => {
  scheduleAutosave(storage);
  await vi.advanceTimersByTimeAsync(20_000);
  await fs.writeFile(path.join(root, "notes/draft.md"), "Second draft.\n");
  scheduleAutosave(storage, "Latest draft");
  await vi.advanceTimersByTimeAsync(29_999);
  expect(await list(storage)).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await waitForCopies(1);
  expect(await list(storage)).toMatchObject([{ label: "Latest draft", kind: "autosave", changedPaths: ["notes/draft.md"] }]);
});

it("saves after five minutes even when edits keep arriving", async () => {
  scheduleAutosave(storage);
  for (let i = 0; i < 14; i++) {
    await vi.advanceTimersByTimeAsync(20_000);
    scheduleAutosave(storage);
  }
  expect(await list(storage)).toEqual([]);
  await vi.advanceTimersByTimeAsync(20_000);
  await waitForCopies(1);
});

it("retries when a writing run holds the tree", async () => {
  const hold = await holdTreeForRun(storage, "run-1", "conversation", "Introduction");
  try {
    scheduleAutosave(storage);
    await vi.advanceTimersByTimeAsync(30_000);
    expect(await list(storage)).toEqual([]);
    await vi.waitFor(async () => {
      expect(await list(storage)).toEqual([]);
      expect(vi.getTimerCount()).toBe(1);
    });
  } finally { await hold.release(); }
  await vi.advanceTimersByTimeAsync(5_000);
  await waitForCopies(1);
});

it("can cancel a pending save and start another interval", async () => {
  scheduleAutosave(storage, "Abandoned");
  await vi.advanceTimersByTimeAsync(20_000);
  cancelAutosave(storage);
  scheduleAutosave(storage, "New interval");
  await vi.advanceTimersByTimeAsync(20_000);
  expect(await list(storage)).toEqual([]);
  await vi.advanceTimersByTimeAsync(10_000);
  await waitForCopies(1);
  expect((await list(storage))[0].label).toBe("New interval");
});
