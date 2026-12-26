import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { insideFolder, sameFolder } from "./same-folder.mts";

let tmp: string;
beforeEach(async () => { tmp = await fs.mkdtemp(path.join(os.tmpdir(), "same-folder-")); });
afterEach(async () => { await fs.rm(tmp, { recursive: true, force: true }); });

it("follows existing and dangling aliases and folds only the missing names", async () => {
  await fs.mkdir(path.join(tmp, "real"));
  await fs.symlink("real", path.join(tmp, "link"));
  await fs.symlink("link/future", path.join(tmp, "dangling"));
  expect(sameFolder(path.join(tmp, "dangling", "CAFÉ"), path.join(tmp, "real", "future", "cafe\u0301"))).toBe(true);
  expect(insideFolder(path.join(tmp, "dangling", "x"), path.join(tmp, "real", "FUTURE"))).toBe(true);
  expect(insideFolder(path.join(tmp, "link"), path.join(tmp, "real"))).toBe(true);
});

it("walks existing ancestors by inode and distinguishes sibling prefixes", async () => {
  await fs.mkdir(path.join(tmp, "real", "sub"), { recursive: true });
  await fs.symlink("real/sub", path.join(tmp, "elsewhere"));
  expect(insideFolder(path.join(tmp, "elsewhere", "new"), path.join(tmp, "real"))).toBe(true);
  expect(insideFolder(path.join(tmp, "real"), path.join(tmp, "elsewhere"))).toBe(false);
  expect(insideFolder(path.join(tmp, "real-sibling"), path.join(tmp, "real"))).toBe(false);
});
