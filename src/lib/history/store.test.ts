import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { holdTreeForRun } from "../lock";
import { openStorage, workspace, type Storage } from "../workspace/index.ts";
import { capture, diff, list, restore } from "./index";
import type { SnapshotKind } from "./types";

let scratch: string, root: string, storage: Storage;
const target = (file: string) => path.join(root, file);
const read = (file: string) => fs.readFile(target(file), "utf8");
const git = (...args: string[]) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
const privateGit = (...args: string[]) => git(`--git-dir=${storage.state.dir("history.git")}`, ...args);

async function write(file: string, data: string | Buffer) {
  await fs.mkdir(path.dirname(target(file)), { recursive: true });
  await fs.writeFile(target(file), data);
}

const save = async (label = "Draft", kind: SnapshotKind = "manual") => (await capture(storage, { kind, label }))!;

beforeEach(async () => {
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-history-")));
  root = path.join(scratch, "draft");
  await fs.mkdir(root);
  storage = openStorage(workspace({ MANUSCRIPT_ROOT: root, MANUSCRIPT_DATA_DIR: path.join(scratch, "data") }));
  await write("thesis/main.tex", "First draft.\n");
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(scratch, { recursive: true, force: true }); });

describe("capture and list", () => {
  it("creates history lazily and saves in a non-Git workspace", async () => {
    expect(await list(storage)).toEqual([]);
    await expect(fs.stat(storage.state.dir("history.git"))).rejects.toMatchObject({ code: "ENOENT" });
    const entry = await save("First draft");
    expect(entry).toMatchObject({ label: "First draft", kind: "manual", parentId: null, changedPaths: ["thesis/main.tex"] });
    expect(await list(storage)).toEqual([entry]);
    expect(privateGit("rev-parse", "--is-bare-repository").trim()).toBe("true");
    expect(privateGit("log", "-1", "--format=%an/%ae/[%G?]")).toBe("Manuscript/manuscript@local/[N]\n");
    await expect(fs.stat(target(".git"))).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("uses disk bytes only, leaving checkout objects, refs, index, attributes and inherited config alone", async () => {
    git("init", "-q");
    git("add", "thesis/main.tex");
    await write("thesis/main.tex", "Second draft.\r\n");
    await write(".gitattributes", "thesis/*.tex text eol=lf\n");
    const before = await fs.readFile(target(".git/index"));
    const objects = git("count-objects");
    const inherited = { GIT_DIR: target(".git"), GIT_WORK_TREE: root, GIT_INDEX_FILE: target(".git/index"),
      GIT_CONFIG_COUNT: "2", GIT_CONFIG_KEY_0: "commit.gpgsign", GIT_CONFIG_VALUE_0: "true",
      GIT_CONFIG_KEY_1: "user.name", GIT_CONFIG_VALUE_1: "Wrong name" };
    for (const [key, val] of Object.entries(inherited)) vi.stubEnv(key, val);
    const entry = await save("Keep line endings");
    vi.unstubAllEnvs();
    expect(privateGit("show", `${entry.id}:thesis/main.tex`)).toBe("Second draft.\r\n");
    expect(privateGit("log", "-1", "--format=%an")).toBe("Manuscript\n");
    expect(await fs.readFile(target(".git/index"))).toEqual(before);
    expect(git("for-each-ref")).toBe("");
    expect(git("count-objects")).toBe(objects);
  });

  it("uses the thesis allowlist, skips links and intermediate files, and retains figure PDFs", async () => {
    const included = ["cspell.config.yaml", "figures/sample.pdf", "figures/figure.log", "findings/f.md", "notes/n.md",
      "project-words.txt", "references/library.bib", "thesis/main.tex", "thesis/.latexmkrc"];
    const excluded = ["manuscript/src/file.ts", ".manuscript/lock.other", ".manuscript-storage/private.json",
      "thesis/build/main.pdf", "thesis/build-oxford/main.pdf", "thesis/prose/chapter.aux", "thesis/prose/chapter.synctex.gz",
      "thesis/main.run.xml", "thesis/.DS_Store", "figures/.DS_Store", "notes/.manuscript-save-x.tmp", "findings/.manuscript-storage/secret.txt",
      "findings/.git/x", "sources/papers/sample.pdf", ".env"];
    for (const file of [...included, ...excluded]) await write(file, file === "figures/sample.pdf" ? Buffer.from("%PDF-1.7\n\0\x01") : "bytes\n");
    const outside = path.join(scratch, "outside");
    await fs.mkdir(outside);
    await fs.writeFile(path.join(outside, "escape.tex"), "outside");
    await fs.symlink(outside, target("thesis/alias"));
    await fs.symlink(path.join(outside, "escape.tex"), target("notes/shortcut.tex"));
    await write(".gitignore", "figures/*.pdf\n");
    const saved = await save();
    expect(saved.changedPaths).toEqual(included.sort());
    expect(privateGit("ls-tree", "-r", "--name-only", saved.id).trim().split("\n")).toEqual(included.sort());
  });

  it("deduplicates autosaves, retains copies of identical content, and filters before applying the limit", async () => {
    const first = await save("Initial", "autosave");
    expect(await capture(storage, { kind: "autosave", label: "Repeated" })).toBeNull();
    const named = await save("Same contents");
    const another = await save("Same contents");
    await write("notes/entry.md", "A note.\n");
    const latest = await save("New note", "autosave");
    expect(another).toMatchObject({ tree: first.tree, parentId: named.id, changedPaths: [] });
    expect(await list(storage)).toEqual([latest, another, named, first]);
    expect(await list(storage, { kind: "manual", limit: 1 })).toEqual([another]);
    expect(await list(storage, { path: "thesis/main.tex" })).toEqual([first]);
    expect(await list(storage, { path: "notes", limit: 1 })).toEqual([latest]);
  });

  it("keeps all concurrently requested copies in order on one chain", async () => {
    const copies = await Promise.all(["One", "Two", "Three"].map((name) => save(name)));
    const versions = await list(storage);
    expect(versions).toEqual(copies.reverse());
    expect(versions.map((item) => item.parentId)).toEqual([versions[1].id, versions[2].id, null]);
  });

  it("supports holding the tree for a run and does not let a separate author action write during it", async () => {
    const hold = await holdTreeForRun(storage, "run-1", "conversation", "Introduction");
    try {
      await expect(save("Not during an edit")).rejects.toHaveProperty("name", "RunLockedError");
      const before = await capture(storage, { hold, kind: "agent-before", label: "Before", force: true, runId: "run-1", conversationId: "conversation" });
      expect(before).toMatchObject({ kind: "agent-before", runId: "run-1", conversationId: "conversation" });
    } finally { await hold.release(); }
  });
});

describe("diff and restore", () => {
  it("compares against disk or another copy and includes both hunks and binary files", async () => {
    const old = await save();
    await write("thesis/main.tex", "Second draft.\n");
    await write("figures/new.pdf", "%PDF-1.7\n%%EOF\n");
    const revised = await save("Second");
    const files = await diff(storage, old.id, "working");
    expect(files).toEqual(await diff(storage, old.id, revised.id));
    expect(files).toMatchObject([{ path: "figures/new.pdf", status: "added", binary: true },
      { path: "thesis/main.tex", status: "modified", hunks: [{ lines: [{ type: "del", text: "First draft." }, { type: "add", text: "Second draft." }] }] }]);
    expect(await diff(storage, old.id, "working", ["thesis/main.tex"])).toEqual([files[1]]);
  });

  it("replaces one file and saves the full prior state even when it matches history's tip", async () => {
    await fs.chmod(target("thesis/main.tex"), 0o600);
    const old = await save();
    await write("thesis/main.tex", "Second draft.\n");
    await write("notes/untouched.md", "Still here.\n");
    const tip = await save("Second");
    const result = await restore(storage, old.id, ["thesis/main.tex"]);
    expect(result).toMatchObject({ safetySnapshot: { kind: "before-restore", tree: tip.tree, parentId: tip.id, changedPaths: [] },
      restoredPaths: ["thesis/main.tex"], removedPaths: [] });
    expect(await read("thesis/main.tex")).toBe("First draft.\n");
    expect((await fs.stat(target("thesis/main.tex"))).mode & 0o777).toBe(0o600);
    expect(await read("notes/untouched.md")).toBe("Still here.\n");
    await restore(storage, result.safetySnapshot!.id, ["thesis/main.tex"]);
    expect(await read("thesis/main.tex")).toBe("Second draft.\n");
    expect(await fs.readdir(target("thesis"))).toEqual(["main.tex"]);
  });

  it("restores missing files, modes and exact binaries, removing only later thesis additions", async () => {
    const pdf = Buffer.from("%PDF-1.7\n\0\x01");
    await write("figures/old.pdf", pdf);
    await write("notes/tool.md", "Original\n");
    await fs.chmod(target("notes/tool.md"), 0o755);
    const old = await save();
    await fs.unlink(target("figures/old.pdf"));
    await fs.chmod(target("notes/tool.md"), 0o644);
    await write("notes/new.md", "New.\n");
    await write("thesis/build/main.pdf", "Latest build");
    await write("manuscript/other.ts", "Outside the thesis scope");
    const result = await restore(storage, old.id);
    expect(result.restoredPaths).toEqual(["figures/old.pdf", "notes/tool.md"]);
    expect(result.removedPaths).toEqual(["notes/new.md"]);
    expect(await fs.readFile(target("figures/old.pdf"))).toEqual(pdf);
    expect((await fs.stat(target("notes/tool.md"))).mode & 0o777).toBe(0o755);
    await expect(read("notes/new.md")).rejects.toHaveProperty("code", "ENOENT");
    expect(await read("thesis/build/main.pdf")).toBe("Latest build");
    expect(await read("manuscript/other.ts")).toBe("Outside the thesis scope");
    await restore(storage, result.safetySnapshot!.id);
    expect(await read("notes/new.md")).toBe("New.\n");
    expect((await fs.stat(target("notes/tool.md"))).mode & 0o777).toBe(0o644);
    await expect(read("figures/old.pdf")).rejects.toHaveProperty("code", "ENOENT");
  });

  it("handles file to folder replacements in both directions", async () => {
    await write("notes/item", "A file\n");
    const old = await save();
    await fs.unlink(target("notes/item"));
    await write("notes/item/deep/inside.md", "A folder\n");
    const current = await save("A folder");
    await restore(storage, old.id);
    expect(await read("notes/item")).toBe("A file\n");
    await restore(storage, current.id);
    expect(await read("notes/item/deep/inside.md")).toBe("A folder\n");
  });

  it("refuses traversal, symlink targets, or a folder with excluded files without overwriting anything", async () => {
    await write("notes/item", "original\n");
    const old = await save();
    const outside = path.join(scratch, "untouched");
    await fs.writeFile(outside, "private\n");
    await fs.unlink(target("notes/item"));
    await fs.symlink(outside, target("notes/item"));
    for (const file of ["../untouched", "thesis/../notes/item", "thesis/build/a.tex", ".git/config", "notes/.manuscript-save-f.tmp"]) {
      await expect(restore(storage, old.id, [file])).rejects.toMatchObject({ status: 400 });
    }
    await expect(restore(storage, old.id)).rejects.toMatchObject({ status: 409 });
    expect(await fs.readFile(outside, "utf8")).toBe("private\n");
    await fs.unlink(target("notes/item"));
    await write("notes/item/.DS_Store", "excluded");
    await expect(restore(storage, old.id)).rejects.toMatchObject({ status: 409 });
    expect(await read("notes/item/.DS_Store")).toBe("excluded");
    expect(await list(storage)).toEqual([old]);
  });

  it("returns a 404 for a missing snapshot and does not snapshot a repeated no-op restore", async () => {
    const old = await save();
    await expect(restore(storage, "0".repeat(40))).rejects.toMatchObject({ status: 404 });
    expect(await restore(storage, old.id)).toEqual({ restoredPaths: [], removedPaths: [], safetySnapshot: null });
  });
});
