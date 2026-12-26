import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireLock, readRunLock, releaseLock, RunLockedError } from "../lock";
import { confineSource } from "./sources";
import { latexWorkspace } from "./workspace";

const gate = vi.hoisted(() => {
  let open: () => void = () => {};
  let entered: () => void = () => {};
  const state = { opened: Promise.resolve(), reached: Promise.resolve() };
  return {
    state,
    close() {
      state.opened = new Promise<void>((resolve) => { open = resolve; });
      state.reached = new Promise<void>((resolve) => { entered = resolve; });
    },
    open: () => open(),
    enter: () => entered(),
  };
});

vi.mock("./merge", async (original) => {
  const real = await original<typeof import("./merge")>();
  return {
    ...real,
    mergeText: async (...args: Parameters<typeof real.mergeText>) => {
      gate.enter();
      await gate.state.opened;
      return real.mergeText(...args);
    },
  };
});

const base = "one\ntwo\nthree\nfour\nfive\n";
let root: string;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "latex-barrier-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "thesis"));
  await fs.writeFile(path.join(root, "thesis/main.tex"), "\\documentclass{article}\n");
  await fs.writeFile(path.join(root, "thesis/notes.tex"), base.replace("five", "disk"));
  execFileSync("git", ["add", "."], { cwd: root });
});
afterEach(async () => {
  gate.open();
  await fs.rm(root, { recursive: true, force: true });
});

it("holds the run lock for the whole save, so a run cannot start between its read and its write", async () => {
  const file = await confineSource(root, "thesis/notes.tex");
  gate.close();
  const saving = latexWorkspace(root).save({ path: file, base, text: base.replace("one", "author"), onConflict: "refuse" });
  await gate.state.reached;
  expect((await readRunLock(root))?.runId).toMatch(/^save-/);
  await expect(acquireLock(root, { runId: "agent", sectionId: "chapter-one" })).rejects.toBeInstanceOf(RunLockedError);
  gate.open();
  expect(await saving).toMatchObject({ status: "saved", merged: "author\ntwo\nthree\nfour\ndisk\n" });
  await acquireLock(root, { runId: "agent", sectionId: "chapter-one" });
  expect(await fs.readFile(path.join(root, file), "utf8")).toBe("author\ntwo\nthree\nfour\ndisk\n");
  await releaseLock(root, "agent");
});
