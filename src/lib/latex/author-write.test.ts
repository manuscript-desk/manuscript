import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it } from "vitest";
import { acquireLock, readRunLock, RunLockedError } from "../lock";
import { latexWorkspace } from "./workspace";
import type { SourcePath } from "./types";

let root: string;
afterEach(async () => { if (root) await fs.rm(root, { recursive: true, force: true }); });

it("holds the queue and run lock across two saves while another author waits", async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "author-transaction-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "thesis"));
  await fs.writeFile(path.join(root, "thesis/a.tex"), "A.\n");
  await fs.writeFile(path.join(root, "thesis/b.tex"), "B.\n");
  const workspace = latexWorkspace(root);
  const a = "thesis/a.tex" as SourcePath, b = "thesis/b.tex" as SourcePath;
  let resume!: () => void;
  let entered!: () => void;
  const waiting = new Promise<void>((resolve) => { entered = resolve; });
  const hold = new Promise<void>((resolve) => { resume = resolve; });
  const first = workspace.authorWrite("two files", async (tx) => {
    expect(await tx.save({ path: a, base: "A.\n", text: "First.\n", onConflict: "refuse" })).toMatchObject({ status: "saved" });
    entered();
    await hold;
    expect((await tx.read(b)).text).toBe("B.\n");
    return tx.save({ path: b, base: "B.\n", text: "Second.\n", onConflict: "refuse" });
  });
  await waiting;
  let secondEnded = false;
  const second = workspace.save({ path: a, base: "First.\n", text: "Later.\n", onConflict: "refuse" }).then((result) => { secondEnded = true; return result; });
  expect((await readRunLock(root))?.sectionId).toBe("two files");
  await expect(acquireLock(root, { runId: "agent", sectionId: "section" })).rejects.toBeInstanceOf(RunLockedError);
  expect(secondEnded).toBe(false);
  expect((await workspace.read(a)).text).toBe("First.\n");
  resume();
  expect(await first).toMatchObject({ status: "saved" });
  expect(await second).toMatchObject({ status: "saved" });
  expect((await workspace.read(a)).text).toBe("Later.\n");
  expect((await workspace.read(b)).text).toBe("Second.\n");
  expect(await readRunLock(root)).toBeNull();
});
