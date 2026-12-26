import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { addFile, figurePaths, listFiles, removeAdded, type AddedFile } from "./files";
import { INCLUDABLE, LISTED, NAME, PLAIN_PATH } from "./names";
import type { FigurePath } from "./types";

let root: string;
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 1]);
const identity = { GIT_AUTHOR_NAME: "Test", GIT_AUTHOR_EMAIL: "test@example.com", GIT_COMMITTER_NAME: "Test", GIT_COMMITTER_EMAIL: "test@example.com" };
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8", env: { ...process.env, ...identity } });
beforeEach(async () => { root = await fs.mkdtemp(path.join(os.tmpdir(), "figure-files-")); git("init", "-q"); });
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });
const add = (name = "one.png", bytes = png, folder = "diagrams") => addFile(root, { name, bytes, folder });
async function addition(): Promise<AddedFile> { const result = await add(); if (result.status !== "added") throw new Error("The fixture was not added."); return result.addition; }

it("publishes exact bytes without overwriting and removes its scratch file", async () => {
  const result = await add();
  expect(result.status).toBe("added");
  expect(await fs.readFile(path.join(root, "figures/diagrams/one.png"))).toEqual(png);
  expect(await fs.readdir(path.join(root, ".manuscript/figures/tmp"))).toEqual([]);
  expect(await add()).toEqual({ status: "unchanged", file: "diagrams/one.png" });
  expect(await add("one.png", Buffer.concat([png, Buffer.from([2])]))).toMatchObject({ status: "refused" });
  expect(await add("one.pdf", Buffer.from("%PDF-1.7"))).toMatchObject({ status: "refused" });
});
it.each(["jpg", "jpeg"])("accepts a JPEG with the %s extension and preserves its bytes", async (extension) => {
  const bytes = Buffer.from([255, 216, 255, 224, 0, 16, 255, 217]);
  expect(await add(`one.${extension}`, bytes)).toMatchObject({ status: "added" });
  expect(await fs.readFile(path.join(root, `figures/diagrams/one.${extension}`))).toEqual(bytes);
  expect(await listFiles(root)).toMatchObject([{ path: `diagrams/one.${extension}`, type: "jpg" }]);
});
it("accepts an exactly 8,000,000-byte upload and preserves every byte", async () => {
  const bytes = Buffer.alloc(8_000_000, 42);
  png.copy(bytes);
  expect(await add("one.png", bytes)).toMatchObject({ status: "added" });
  expect(await fs.readFile(path.join(root, "figures/diagrams/one.png"))).toEqual(bytes);
});
it("accepts a PDF signature within the first 1024 bytes", async () => {
  const bytes = Buffer.concat([Buffer.alloc(1019), Buffer.from("%PDF-1.7")]);
  expect(await add("one.pdf", bytes)).toMatchObject({ status: "added" });
  expect(await fs.readFile(path.join(root, "figures/diagrams/one.pdf"))).toEqual(bytes);
});
it.each(["png", "jpg", "jpeg", "pdf"])("refuses mismatched magic bytes for %s", async (extension) => {
  expect(await add(`one.${extension}`, Buffer.from("not an image"))).toMatchObject({ status: "refused" });
  expect(await fs.readdir(root)).toEqual([".git"]);
});
it.each([
  ["png", "png", true], ["jpg", "jpg", true], ["jpeg", "jpg", true], ["pdf", "pdf", true],
  ["gif", "gif", false], ["svg", "svg", false], ["eps", "eps", false],
] as const)("lists %s with its file type and matching inclusion rules", async (extension, type, includable) => {
  await fs.mkdir(path.join(root, "figures"));
  await fs.writeFile(path.join(root, `figures/one.${extension}`), "fixture");
  expect(await listFiles(root)).toMatchObject([{ path: `one.${extension}`, type }]);
  expect(LISTED.test(`one.${extension.toUpperCase()}`)).toBe(true);
  expect(INCLUDABLE.test(`one.${extension.toUpperCase()}`)).toBe(includable);
  expect(NAME.test(`one.${extension}`)).toBe(includable);
  expect(PLAIN_PATH.test(`diagrams/one.${extension}`)).toBe(includable);
});
it.each([["ONE.png", png, "diagrams"], ["one.png", Buffer.from("fake"), "diagrams"], ["one.png", Buffer.alloc(8_000_001), "diagrams"], ["one.png", png, "../escape"]] as const)("refuses invalid names, magic bytes, size and folder traversal", async (name, bytes, folder) => {
  expect(await add(name, bytes, folder)).toMatchObject({ status: "refused" });
  expect(await fs.readdir(root)).toEqual([".git"]);
});
it("refuses ignored names and symbolic folders", async () => {
  await fs.writeFile(path.join(root, ".gitignore"), "figures/diagrams/*\n");
  expect(await add()).toMatchObject({ status: "refused", message: expect.stringContaining("Git ignores") });
  await fs.rm(path.join(root, ".gitignore"));
  await fs.mkdir(path.join(root, "figures"));
  await fs.symlink(root, path.join(root, "figures/diagrams"));
  expect(await add()).toMatchObject({ status: "refused", message: expect.stringContaining("symbolic") });
  expect(await figurePaths(root)).toEqual([]);
});
it("refuses a case-only stem collision", async () => {
  await fs.mkdir(path.join(root, "figures/diagrams"), { recursive: true });
  await fs.writeFile(path.join(root, "figures/diagrams/ONE.PNG"), png);
  expect(await add()).toMatchObject({ status: "refused" });
});
it("refuses a symbolic link at the target name without writing through it", async () => {
  await fs.mkdir(path.join(root, "figures/diagrams"), { recursive: true });
  const outside = path.join(root, "outside.png");
  const original = Buffer.from("Keep these bytes.");
  await fs.writeFile(outside, original);
  const target = path.join(root, "figures/diagrams/one.png");
  await fs.symlink(outside, target);
  expect(await add()).toMatchObject({ status: "refused" });
  expect(await fs.readFile(outside)).toEqual(original);
  expect(await fs.readlink(target)).toBe(outside);
});
it("removes new folders after a late refusal and keeps existing folders", async () => {
  await fs.mkdir(path.join(root, "figures"));
  await fs.writeFile(path.join(root, ".gitignore"), "figures/diagrams/*\n");
  expect(await add("one.png", png, "diagrams/nested")).toMatchObject({ status: "refused", message: expect.stringContaining("Git ignores") });
  expect(await fs.readdir(path.join(root, "figures"))).toEqual([]);
  await expect(fs.lstat(path.join(root, "figures/diagrams"))).rejects.toMatchObject({ code: "ENOENT" });
});
it("lists existing images and origin notes while excluding symlinks", async () => {
  await add();
  await fs.writeFile(path.join(root, "figures/diagrams/README.md"), "- `one.png`: From the original report.\n");
  git("add", "figures"); git("commit", "-qm", "Add fixture images");
  expect(await listFiles(root)).toMatchObject([{ path: "diagrams/one.png", type: "png", bytes: png.length, origin: "From the original report." }]);
  await fs.writeFile(path.join(root, "figures/diagrams/one.png"), Buffer.concat([png, Buffer.from([9])]));
  await fs.symlink("one.png", path.join(root, "figures/diagrams/link.png"));
  expect(await figurePaths(root)).toEqual(["figures/diagrams/one.png"]);
  await fs.rm(path.join(root, "figures/diagrams/one.png"));
  expect(await figurePaths(root)).toEqual([]);
  expect(await listFiles(root)).toEqual([]);
});
it("undo removes only the untouched untracked addition and its new folders", async () => {
  const item = await addition();
  expect(await removeAdded(root, item, new Set())).toEqual({ status: "removed" });
  expect(await fs.stat(path.join(root, "figures")).catch(() => null)).toBeNull();
});
it("can add, list and undo an upload without Git", async () => {
  await fs.rm(path.join(root, ".git"), { recursive: true });
  const item = await addition();
  expect((await listFiles(root)).map((entry) => entry.path)).toEqual([item.file]);
  expect(await removeAdded(root, item, new Set())).toEqual({ status: "removed" });
});
it.each(["used", "changed", "index", "head"])("keeps an addition when it is %s", async (reason) => {
  const item = await addition();
  const used = new Set<FigurePath>();
  if (reason === "used") used.add(item.file);
  if (reason === "changed") await fs.writeFile(path.join(root, "figures/diagrams/one.png"), Buffer.concat([png, Buffer.from([9])]));
  if (reason === "index" || reason === "head") git("add", "figures");
  if (reason === "head") { git("commit", "-qm", "Keep fixture image"); git("rm", "--cached", "figures/diagrams/one.png"); }
  expect(await removeAdded(root, item, used)).toMatchObject({ status: "refused" });
  expect((await fs.stat(path.join(root, "figures/diagrams/one.png"))).isFile()).toBe(true);
});
