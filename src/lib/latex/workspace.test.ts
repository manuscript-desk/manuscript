import { execFileSync, spawnSync } from "node:child_process";
import { gzipSync } from "node:zlib";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, holdTreeForRun, LOCK_MAX_AGE_MS, lockFile, readRunLock, releaseLock, serializeWrites } from "../lock";
import { cancelAutosave, capture } from "../history";
import { adHocStorage, openStorage, workspace as selectWorkspace } from "../workspace/index.ts";
import { confineSource } from "./sources";
import { latexWorkspace, type LatexWorkspace } from "./workspace";
import type { BuildId, BuildRecord, SaveRequest, SourcePath } from "./types";

const texAvailable = ["latexmk", "synctex"].every((command) => !spawnSync(command, ["--version"]).error);
let root: string;
let workspace: LatexWorkspace;
let file: SourcePath;
const base = "one\ntwo\nthree\nfour\nfive\n";
const tiny = "\\documentclass{article}\n\\begin{document}\nFirst line.\\par\nSecond line.\n\\end{document}\n";

function git(...args: string[]): string {
  return execFileSync("git", args, { cwd: root, encoding: "utf8" });
}
async function write(file: string, text: string | Buffer): Promise<void> {
  await fs.writeFile(path.join(root, file), text);
}
function save(text: string, options: Partial<SaveRequest> = {}) {
  return workspace.save({ path: file, base, text, onConflict: "refuse", ...options });
}
async function completed(workspace: LatexWorkspace, previous?: BuildId): Promise<BuildRecord> {
  const deadline = Date.now() + 180_000;
  while (Date.now() < deadline) {
    const status = await workspace.status();
    if (!status.build.running && !status.build.queued && status.build.last && status.build.last.id !== previous) return status.build.last;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error("The real build did not finish.");
}

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "latex-workspace-")));
  git("init", "-q");
  await fs.mkdir(path.join(root, "thesis"));
  await write("thesis/main.tex", tiny);
  await write("thesis/notes.tex", base);
  await write("thesis/latexmkrc", "$pdf_mode = 1;\n$pdflatex = 'pdflatex -interaction=nonstopmode -file-line-error %O %S';\n$out_dir = $ENV{'THESIS_OUT'};\n");
  git("add", ".");
  workspace = latexWorkspace(root);
  file = await confineSource(root, "thesis/notes.tex");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  cancelAutosave(adHocStorage(root));
  await workspace.started();
  await fs.rm(root, { recursive: true, force: true });
});

it("resolves started only after the start-up work has made its state folders", async () => {
  const fresh = await fs.mkdtemp(path.join(os.tmpdir(), "latex-started-"));
  let open = () => {};
  const gate = new Promise<void>((resolve) => { open = resolve; });
  const mkdir = fs.mkdir.bind(fs);
  const held = vi.spyOn(fs, "mkdir").mockImplementation((async (...args: Parameters<typeof fs.mkdir>) => { await gate; return mkdir(...args); }) as typeof fs.mkdir);
  try {
    let done = false;
    const started = latexWorkspace(fresh).started().then(() => { done = true; });
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(done).toBe(false);
    open();
    await started;
    expect(await fs.readFile(path.join(fresh, ".manuscript/.gitignore"), "utf8")).toBe("*\n");
    for (const dir of ["out", "builds", "tmp"]) expect((await fs.stat(path.join(fresh, ".manuscript/latex", dir))).isDirectory()).toBe(true);
  } finally {
    open();
    held.mockRestore();
    await latexWorkspace(fresh).started();
    await fs.rm(fresh, { recursive: true, force: true });
  }
});

describe("author saves", () => {
  it("saves a matching base atomically, preserves the mode and leaves no lock or temp file", async () => {
    await fs.chmod(path.join(root, file), 0o640);
    expect(await save("author\n")).toMatchObject({ status: "saved", merged: null });
    expect((await workspace.read(file)).text).toBe("author\n");
    expect((await fs.stat(path.join(root, file))).mode & 0o777).toBe(0o640);
    expect(await readRunLock(root)).toBeNull();
    expect(await fs.readdir(path.join(root, ".manuscript/latex/tmp"))).toEqual([]);
  });
  it("merges a disk change that landed before the save", async () => {
    await write(file, base.replace("five", "disk"));
    const text = "author\ntwo\nthree\nfour\ndisk\n";
    expect(await save(base.replace("one", "author"))).toMatchObject({ status: "saved", merged: text });
    expect((await workspace.read(file)).text).toBe(text);
  });
  it("returns the disk text on a conflict without writing", async () => {
    await write(file, base.replace("one", "disk"));
    const disk = await workspace.read(file);
    expect(await save(base.replace("one", "author"))).toEqual({ status: "conflict", disk });
    expect(await workspace.read(file)).toEqual(disk);
  });
  it("resolves only overlaps in the author's favour", async () => {
    await write(file, base.replace("one", "disk").replace("five", "disk-five"));
    expect(await save(base.replace("one", "author"), { onConflict: "mine" })).toMatchObject({ status: "saved", merged: "author\ntwo\nthree\nfour\ndisk-five\n" });
  });
  it("answers gone for a deleted source", async () => {
    await fs.rm(path.join(root, file));
    expect(await save("author\n")).toEqual({ status: "gone" });
  });
  it.each([0, LOCK_MAX_AGE_MS + 1000])("waits for a live run even when its age is %i ms", async (age) => {
    const holder = await acquireLock(root, { runId: "agent", sectionId: "chapter-one" });
    await fs.writeFile(lockFile(root), JSON.stringify({ ...holder, startedAt: new Date(Date.now() - age).toISOString() }));
    expect(await save("author\n")).toEqual({ status: "held", sectionId: "chapter-one" });
    expect((await workspace.read(file)).text).toBe(base);
    expect((await readRunLock(root))?.runId).toBe("agent");
  });
  it("cleans up the sibling and releases the lock if publication fails", async () => {
    const target = path.join(root, file);
    const rename = fs.rename.bind(fs);
    const fault = vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
      if (to !== target) return rename(from, to);
      expect(path.dirname(String(from))).toBe(path.dirname(target));
      expect(path.basename(String(from))).toMatch(/^\.manuscript-save-[a-f\d-]+\.tmp$/);
      expect(await fs.readFile(from, "utf8")).toBe("author\n");
      expect(await fs.readFile(target, "utf8")).toBe(base);
      expect((await workspace.files()).files.map(({ path }) => path)).not.toContain(path.relative(root, String(from)));
      throw Object.assign(new Error("publication fault"), { code: "EIO" });
    });
    try {
      await expect(save("author\n")).rejects.toMatchObject({ code: "EIO" });
      expect(await readRunLock(root)).toBeNull();
      expect((await workspace.read(file)).text).toBe(base);
      expect(await fs.readdir(path.dirname(target))).not.toContainEqual(expect.stringMatching(/^\.manuscript-save-/));
    } finally { fault.mockRestore(); }
  });
  it("recreates merge scratch after eviction and publishes beside both TeX and Bib sources", async () => {
    const selected = openStorage(selectWorkspace({ MANUSCRIPT_ROOT: root }));
    const desk = latexWorkspace(selected);
    await desk.started();
    await fs.rm(selected.cacheDir, { recursive: true });
    await write(file, base.replace("five", "disk"));
    const cases = [
      { path: file, mode: 0o640, base, text: base.replace("one", "author"), expected: base.replace("one", "author").replace("five", "disk") },
      { path: "references/library.bib" as SourcePath, mode: 0o644, base: "% Old\n", text: "% New\n", expected: "% New\n" },
    ];
    await fs.mkdir(path.join(root, "references"));
    await write(cases[1].path, cases[1].base);
    for (const item of cases) {
      await fs.chmod(path.join(root, item.path), item.mode);
      expect(await desk.save({ path: item.path, base: item.base, text: item.text, onConflict: "refuse" })).toMatchObject({ status: "saved" });
      expect(await fs.readFile(path.join(root, item.path), "utf8")).toBe(item.expected);
      expect((await fs.stat(path.join(root, item.path))).mode & 0o777).toBe(item.mode);
    }
    expect(await fs.readdir(selected.cache.dir("latex/tmp"))).toEqual([]);
  });
  it("does not land a save inside an agent's base snapshot", async () => {
    const storage = adHocStorage(root);
    const hold = await holdTreeForRun(storage, "agent", "agent-conversation", "chapter-one");
    const [version, result] = await Promise.all([capture(storage, { kind: "agent-before", label: "Before edit", hold }), save("author\n")]);
    expect(result).toEqual({ status: "held", sectionId: "chapter-one" });
    expect(git("--git-dir=.manuscript/history.git", "show", `${version!.tree}:${file}`)).toBe(base);
    await hold.release();
    expect(await save("author\n")).toMatchObject({ status: "saved" });
  });
  it("waits for the shared write chain and reads the disk after it", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const other = serializeWrites(root, async () => { await gate; await write(file, base.replace("five", "other")); });
    const author = save(base.replace("one", "author"));
    expect((await workspace.read(file)).text).toBe(base);
    release();
    await other;
    expect(await author).toMatchObject({ status: "saved", merged: "author\ntwo\nthree\nfour\nother\n" });
  });
  it("returns read-only text for invalid UTF-8 and oversized sources", async () => {
    await write(file, Buffer.from([0xff]));
    expect((await workspace.read(file)).editable).toBe(false);
    await expect(save("author")).rejects.toMatchObject({ status: 403 });
    await write(file, "x".repeat(2_000_001));
    expect((await workspace.read(file)).editable).toBe(false);
  });
  it("preserves an initial UTF-8 BOM in the text and version", async () => {
    await write(file, "\ufefftext\n");
    expect((await workspace.read(file)).text).toBe("\ufefftext\n");
  });
});

describe.skipIf(!texAvailable)("real tiny-thesis builds (requires latexmk and synctex on PATH)", () => {
  it("builds once for a fingerprint, then follows source and non-source inputs and retains two PDFs", async () => {
    const main = await confineSource(root, "thesis/main.tex");
    const first = await workspace.status();
    expect(first.build.queued).toBe(true);
    const built = await completed(workspace);
    expect(built.outcome.kind).toBe("built");
    const quiet = await workspace.status();
    expect(quiet.build).toMatchObject({ running: null, queued: false, last: { id: built.id } });
    const sibling = "thesis/.manuscript-save-in-progress.tmp";
    await write(sibling, "staged author text");
    expect((await workspace.status()).build).toMatchObject({ running: null, queued: false, last: { id: built.id } });
    await fs.unlink(path.join(root, sibling));
    await write("thesis/main.tex", tiny.replace("First", "Changed"));
    expect((await workspace.status()).build.queued).toBe(true);
    const second = await completed(workspace, built.id);
    expect(second.sources[main]).not.toBe(built.sources[main]);
    await fs.mkdir(path.join(root, "figures"));
    await write("figures/input.dat", "one");
    const third = await completed(workspace, second.id);
    expect(third.outcome.kind).toBe("built");
    expect(await workspace.pdf(built.id)).toBeNull();
    expect(await fs.readdir(path.join(root, ".manuscript/latex/builds"))).toHaveLength(2);
    const pdf = await workspace.pdf(third.id);
    expect(pdf).toMatchObject({ file: path.join(root, ".manuscript/latex/builds", third.id, "main.pdf") });
    expect((await fs.readFile(pdf!.file)).subarray(0, 5).toString()).toBe("%PDF-");
    expect((await fs.stat(path.join(path.dirname(pdf!.file), "main.synctex.gz"))).size).toBeGreaterThan(0);
    const sync = await workspace.sync({ to: "pdf", build: third.id, path: main, line: 3, column: 1 });
    expect(sync).toMatchObject({ to: "pdf", stale: false });
    if (sync.to !== "pdf") throw new Error(sync.to);
    const box = sync.boxes[0];
    expect(await workspace.sync({ to: "source", build: third.id, page: box.page, x: box.left + 5, y: box.top + box.height / 2 })).toMatchObject({ to: "source", path: main, stale: false });
    const unchangedMtime = (await fs.stat(path.join(root, ".manuscript/latex/out/main.pdf"))).mtimeMs;
    workspace.build({ fresh: false });
    const noOp = await completed(workspace, third.id);
    expect(noOp.outcome.kind).toBe("built");
    expect((await fs.stat(path.join(root, ".manuscript/latex/out/main.pdf"))).mtimeMs).toBe(unchangedMtime);
    const latest = await workspace.sync({ to: "pdf", build: noOp.id, path: main, line: 3, column: 1 });
    expect(latest).toMatchObject({ to: "pdf", stale: false });
    await write("thesis/main.tex", "\\documentclass{latex-fixture-missing-class}\n");
    expect(await workspace.sync({ to: "pdf", build: noOp.id, path: main, line: 3, column: 1 })).toMatchObject({ to: "pdf", stale: true });
    const failed = await completed(workspace, noOp.id);
    expect(failed.outcome.kind).toBe("failed");
    expect((await workspace.status()).build.shown?.id).toBe(noOp.id);
    expect(await workspace.pdf(noOp.id)).not.toBeNull();
  }, 60_000);
});

it("ignores a save lock in the run state and serves thin validated routes", async () => {
  const holder = await acquireLock(root, { runId: "save-1", sectionId: "an author save" });
  expect((await workspace.status()).run).toEqual({ working: false });
  await releaseLock(root, holder.runId);
  await completed(workspace);
  vi.stubEnv("MANUSCRIPT_ROOT", root);
  const routes = await Promise.all([import("../../app/api/latex/files/route"), import("../../app/api/latex/file/route"), import("../../app/api/latex/status/route"), import("../../app/api/latex/pdf/[build]/route")]);
  const request = (url: string, site: string) => new Request(`http://localhost:3200${url}`, { headers: { host: "localhost:3200", "sec-fetch-site": site } });
  for (const route of [routes[0], routes[1], routes[2]]) expect((await route.GET(request("/api/latex/files", "cross-site"))).status).toBe(403);
  expect((await routes[3].GET(request("/api/latex/pdf/invalid", "same-site"), { params: Promise.resolve({ build: "invalid" }) })).status).toBe(403);
  expect((await routes[1].GET(request("/api/latex/file?path=thesis/../main.tex", "none"))).status).toBe(400);
  expect((await routes[0].GET(request("/api/latex/files", "same-origin"))).status).toBe(200);
  const posted = new Request("http://localhost:3200/api/latex/file", { method: "POST", headers: { host: "localhost:3200", "content-type": "application/json" }, body: JSON.stringify({ path: file, base, text: base }) });
  expect(await (await routes[1].POST(posted)).json()).toMatchObject({ status: "saved" });
}, 30_000);

it("returns nothing for a missing SyncTeX build", async () => {
  expect(await workspace.sync({ to: "pdf", build: "1234567890123-1" as BuildId, path: file, line: 1, column: 0 })).toMatchObject({ to: "nothing" });
});

it.skipIf(!texAvailable || process.env.LATEX_REAL_THESIS_FIXTURES !== "1")("captures real-thesis fixtures through the workspace (set LATEX_REAL_THESIS_FIXTURES=1)", async () => {
  const scratch = await fs.mkdtemp("/tmp/latex-real-thesis-");
  const sourceRoot = path.join(appRoot(), "examples/minimal-thesis");
  const fixtures = path.join(import.meta.dirname, "fixtures");
  try {
    for (const folder of ["thesis", "references", "figures"]) execFileSync("cp", ["-R", path.join(sourceRoot, folder), scratch]);
    execFileSync("git", ["init", "-q"], { cwd: scratch });
    await fs.writeFile(path.join(scratch, ".gitignore"), "thesis/build*/\n.manuscript/\n");
    execFileSync("git", ["add", "."], { cwd: scratch });
    await fs.mkdir(fixtures, { recursive: true });
    const real = latexWorkspace(scratch);
    const chapter = await confineSource(scratch, "thesis/prose/chapter-1.tex");
    const original = (await real.read(chapter)).text;
    let previous: BuildId | undefined;
    for (const [name, addition] of [
      ["clean", ""], ["undefined-command", "\\foo\n"], ["undefined-citation", "\\cite{latex-fixture-missing-citation}\n"],
      ["overfull", `\\noindent\\mbox{${"OverfullFixture".repeat(40)}}\\par\n`],
    ]) {
      await fs.writeFile(path.join(scratch, chapter), original + addition);
      if (name === "clean") await real.status();
      real.build({ fresh: name === "clean" });
      const record = await completed(real, previous);
      previous = record.id;
      expect(record.outcome.kind).toBe("built");
      const pdf = await real.pdf(record.id);
      expect(pdf?.file).toBe(path.join(scratch, ".manuscript/latex/builds", record.id, "main.pdf"));
      expect((await fs.readFile(pdf!.file)).subarray(0, 5).toString()).toBe("%PDF-");
      expect((await fs.stat(path.join(path.dirname(pdf!.file), "main.synctex.gz"))).size).toBeGreaterThan(0);
      for (const extension of ["log", "blg"]) {
        const bytes = await fs.readFile(path.join(scratch, ".manuscript/latex/out", `main.${extension}`));
        if (extension === "log") await fs.writeFile(path.join(fixtures, `${name}.log.gz`), gzipSync(bytes));
        else await fs.writeFile(path.join(fixtures, `${name}.${extension}`), bytes);
      }
      if (name === "clean") {
        const forward = await real.sync({ to: "pdf", build: record.id, path: chapter, line: 5, column: 1 });
        expect(forward).toMatchObject({ to: "pdf", stale: false });
        if (forward.to !== "pdf") throw new Error(forward.to);
        const box = forward.boxes[0];
        const inverse = await real.sync({ to: "source", build: record.id, page: box.page, x: box.left + 5, y: box.top + box.height / 2 });
        expect(inverse).toMatchObject({ to: "source", path: chapter, stale: false });
        console.log(JSON.stringify({ fixture: name, outcome: record.outcome.kind, pdfBytes: pdf!.bytes, forwardBoxes: forward.boxes.length, inverse }));
      } else {
        if (record.outcome.kind !== "built") throw new Error(record.outcome.kind);
        const match = name === "undefined-command" ? record.outcome.diagnostics.find((d) => d.severity === "error" && d.message.includes("Undefined control sequence"))
          : name === "undefined-citation" ? record.outcome.diagnostics.find((d) => d.message.includes("latex-fixture-missing-citation"))
          : record.outcome.diagnostics.find((d) => d.message.startsWith("Overfull"));
        expect(match).toBeTruthy();
        console.log(JSON.stringify({ fixture: name, outcome: record.outcome.kind, pdfBytes: pdf!.bytes, diagnostic: match }));
      }
    }
  } finally { await latexWorkspace(scratch).started(); await fs.rm(scratch, { recursive: true, force: true }); }
}, 180_000);
