import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { confineSource, inputOrder, listSources } from "./sources";

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "latex-sources-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "thesis", "prose"), { recursive: true });
  await fs.mkdir(path.join(root, "references"));
  await fs.writeFile(path.join(root, "thesis/main.tex"), "\\input{preamble}\n\\include{prose/b}\n\\include{prose/a}\n");
  for (const file of ["thesis/preamble.tex", "thesis/prose/a.tex", "thesis/prose/b.tex", "thesis/z.tex", "references/library.bib"]) await fs.writeFile(path.join(root, file), "text\n");
  execFileSync("git", ["add", "."], { cwd: root });
});
afterEach(async () => { await fs.rm(root, { recursive: true, force: true }); });

describe("source paths", () => {
  it("orders the main inputs before bibliography and other files", async () => {
    const list = await listSources(root);
    expect(list.files.map((file) => [file.path, file.role])).toEqual([
      ["thesis/main.tex", "main"], ["thesis/preamble.tex", "preamble"], ["thesis/prose/b.tex", "chapter"],
      ["thesis/prose/a.tex", "chapter"], ["references/library.bib", "bibliography"], ["thesis/z.tex", "other"],
    ]);
  });
  it("lists and reads source files without a Git checkout", async () => {
    await fs.rm(path.join(root, ".git"), { recursive: true });
    expect((await listSources(root)).files[0]).toMatchObject({ path: "thesis/main.tex", role: "main" });
    await expect(confineSource(root, "thesis/main.tex")).resolves.toBe("thesis/main.tex");
  });
  it("keeps plan sources as other because the role union has no plan role", async () => {
    await fs.mkdir(path.join(root, "thesis/plans"));
    await fs.writeFile(path.join(root, "thesis/plans/a.tex"), "Plan text\n");
    expect((await listSources(root)).files.find((file) => file.path === "thesis/plans/a.tex")?.role).toBe("other");
  });
  it("ignores commented inputs and handles whitespace and extensions", () => {
    expect(inputOrder("% \\input{bad}\n\\input {preamble.tex}\n\\include{prose/a}")).toEqual(["thesis/preamble.tex", "thesis/prose/a.tex"]);
  });
  it.each(["/thesis/main.tex", "thesis//main.tex", "thesis/./main.tex", "thesis/../main.tex", "thesis\\main.tex", "thesis/\0.tex"])("rejects malformed %j", async (file) => {
    await expect(confineSource(root, file)).rejects.toMatchObject({ status: 400 });
  });
  it.each(["thesis/.GiT/a.tex", "thesis/build-a/main.tex", "thesis/manuscript/a.tex", "thesis/.manuscript/a.tex", "references/other.bib", "notes/a.tex", "thesis/a.TEX"])("refuses non-source %j", async (file) => {
    await expect(confineSource(root, file)).rejects.toMatchObject({ status: 403 });
  });
  it("refuses ignored sources even when tracked", async () => {
    await fs.writeFile(path.join(root, ".gitignore"), "thesis/z.tex\n");
    await expect(confineSource(root, "thesis/z.tex")).rejects.toMatchObject({ status: 403 });
    expect((await listSources(root)).files.some((file) => file.path === "thesis/z.tex")).toBe(false);
  });
  it("refuses symlinks to files and directories inside and outside the root", async () => {
    await fs.symlink(path.join(root, "thesis/main.tex"), path.join(root, "thesis/link.tex"));
    await fs.symlink(path.join(root, "thesis/prose"), path.join(root, "thesis/linked"));
    await fs.symlink("/tmp", path.join(root, "thesis/outside"));
    for (const file of ["thesis/link.tex", "thesis/linked/a.tex", "thesis/outside/a.tex"]) await expect(confineSource(root, file)).rejects.toMatchObject({ status: 403 });
  });
  it("distinguishes a missing source from a directory", async () => {
    await expect(confineSource(root, "thesis/gone.tex")).rejects.toMatchObject({ status: 404 });
    await fs.mkdir(path.join(root, "thesis/folder.tex"));
    await expect(confineSource(root, "thesis/folder.tex")).rejects.toMatchObject({ status: 403 });
  });
});
