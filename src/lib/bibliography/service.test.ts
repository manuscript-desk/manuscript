import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import { latexWorkspace } from "@/lib/latex/workspace";
import type { SourcePath } from "@/lib/latex/types";
import { readSavedPdf } from "@/lib/research/pdf";
import { bundledReadPaperFile } from "@/lib/research/read-paper-path";
import { workspaceStorage, type StorageInput } from "@/lib/workspace";
import { citeKey } from "./cites";
import { removeEntry } from "./library";
import { bibliography, settleEvidence } from "./service";
import type { Bibliography, LineAnchor } from "./types";

vi.mock("@/lib/research/pdf", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/research/pdf")>();
  return { ...actual, readSavedPdf: vi.fn(actual.readSavedPdf) };
});

let root: string;
let bin: string;
let library: string;
const key = citeKey("song2023eeg")!;
const file = "thesis/main.tex" as SourcePath;
const original = "\\documentclass{article}\n\\begin{document}\nA finding.\nAnother finding.\n\\end{document}\n";
const at: LineAnchor = { path: file, line: 3, text: "A finding." };

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "bibliography-service-"));
  bin = await fs.mkdtemp(path.join(os.tmpdir(), "bibliography-bin-"));
  library = await fs.readFile(path.join(import.meta.dirname, "fixtures/library.bib"), "utf8");
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const folder of ["thesis", "references", "sources/papers", ".agents/skills/read-paper/scripts"]) await fs.mkdir(path.join(root, folder), { recursive: true });
  await fs.writeFile(path.join(root, file), original);
  await fs.writeFile(path.join(root, "references/library.bib"), library);
  await fs.copyFile(bundledReadPaperFile("scripts/bib.py"), path.join(root, ".agents/skills/read-paper/scripts/bib.py"));
  await fs.writeFile(path.join(bin, "latexmk"), '#!/bin/sh\nmkdir -p "$THESIS_OUT"\nprintf "%%PDF-1.4 fake" > "$THESIS_OUT/main.pdf"\nprintf "Input:1:%s/main.tex\\n" "$PWD" | gzip > "$THESIS_OUT/main.synctex.gz"\n', { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  execFileSync("git", ["add", "."], { cwd: root });
});

async function settleBuild(dir: StorageInput): Promise<void> {
  const workspace = latexWorkspace(dir);
  for (let i = 0; i < 400; i += 1) {
    const status = await workspace.status();
    if (!status.build.running && !status.build.queued) return;
    // status() debounces automatic builds; trigger a queued one directly so tests do not wait out the timer.
    if (status.build.queued && !status.build.running) workspace.build({ fresh: false });
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The build did not settle.");
}

afterEach(async () => {
  vi.restoreAllMocks();
  try {
    await releaseLock(root, "test-run");
    await settleBuild(root);
    if (process.env.MANUSCRIPT_ROOT === root) {
      const storage = workspaceStorage();
      await settleEvidence(storage);
      await settleBuild(storage);
    }
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
    await fs.rm(bin, { recursive: true, force: true });
  }
});

it("writes through the workspace, treats a repeat as unchanged and undoes exact bytes", async () => {
  const service = bibliography(root);
  const result = await service.run({ type: "cite", key, at });
  expect(result.status).toBe("written");
  expect(await fs.readFile(path.join(root, file), "utf8")).toBe(original.replace("A finding.", "A finding~\\cite{song2023eeg}."));
  expect(await service.run({ type: "cite", key, at })).toEqual({ status: "unchanged", key });
  if (result.status !== "written") throw new Error(result.status);
  expect((await service.run({ type: "undo", token: result.undo })).status).toBe("written");
  expect(await fs.readFile(path.join(root, file), "utf8")).toBe(original);
  expect(await service.run({ type: "undo", token: result.undo })).toMatchObject({ status: "refused" });
});

it("holds every write while an agent works and refuses a stale library key", async () => {
  await acquireLock(root, { runId: "test-run", sectionId: "background" });
  expect(await bibliography(root).run({ type: "cite", key, at })).toEqual({ status: "held", sectionId: "background" });
  expect(await fs.readFile(path.join(root, file), "utf8")).toBe(original);
  await releaseLock(root, "test-run");
  await fs.writeFile(path.join(root, "references/library.bib"), removeEntry(library, key)!.text);
  expect(await bibliography(root).run({ type: "cite", key, at })).toMatchObject({ status: "refused" });
});

it("merges a concurrent edit on another line and refuses a changed sentence", async () => {
  const workspace = latexWorkspace(root);
  const save = workspace.save.bind(workspace);
  vi.spyOn(workspace, "save").mockImplementationOnce(async (request) => {
    await fs.writeFile(path.join(root, file), original.replace("Another finding.", "Other editor."));
    return save(request);
  });
  expect((await bibliography(root).run({ type: "cite", key, at })).status).toBe("written");
  expect(await fs.readFile(path.join(root, file), "utf8")).toContain("Other editor.");
  await fs.writeFile(path.join(root, file), original);
  vi.spyOn(workspace, "save").mockImplementationOnce(async (request) => {
    await fs.writeFile(path.join(root, file), original.replace("A finding.", "Changed sentence."));
    return save(request);
  });
  expect(await bibliography(root).run({ type: "cite", key, at })).toEqual({ status: "moved" });
  expect(await fs.readFile(path.join(root, file), "utf8")).toContain("Changed sentence.");
});

it("removes an unused source with Undo and refuses cited sources including nocite star", async () => {
  const service = bibliography(root);
  const removed = await service.run({ type: "remove", key });
  expect(removed.status).toBe("written");
  if (removed.status !== "written") throw new Error(removed.status);
  await service.run({ type: "undo", token: removed.undo });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(library);
  for (const cite of ["\\cite{song2023eeg}", "\\nocite{*}"]) {
    await fs.writeFile(path.join(root, file), original.replace("A finding.", `A finding ${cite}.`));
    expect(await service.run({ type: "remove", key })).toMatchObject({ status: "refused", message: expect.stringContaining("thesis/main.tex at line 3") });
  }
});

it("adds real fixture metadata through a stub bib.py runner and maps DOI failures", async () => {
  const removed = removeEntry(library, key)!;
  await fs.writeFile(path.join(root, "references/library.bib"), removed.text);
  await fs.writeFile(path.join(root, ".new-entry.bib"), removed.removed);
  await fs.writeFile(path.join(bin, "python3"), '#!/bin/sh\nif [ "$4" = "10.9999/missing" ]; then echo "HTTP Error 404: Not Found" >&2; exit 1; fi\nprintf "\\n" >> "$6"\ncat .new-entry.bib >> "$6"\necho song2023eeg\n', { mode: 0o755 });
  const service = bibliography(root);
  const result = await service.run({ type: "add", doi: "https://doi.org/10.1109/tnsre.2022.3230250" });
  expect(result).toMatchObject({ status: "written", key });
  expect((await service.read(null) as Bibliography).entries.map((entry) => entry.key)).toContain(key);
  expect(await service.run({ type: "add", doi: "10.1109/tnsre.2022.3230250" })).toEqual({ status: "unchanged", key });
  expect(await fs.readdir(path.join(root, ".manuscript/bibliography/tmp"))).toEqual([]);
  expect(await service.run({ type: "add", doi: "10.9999/missing" })).toEqual({ status: "refused", message: "doi.org has no record of this DOI." });
  if (result.status !== "written") throw new Error(result.status);
  expect((await service.run({ type: "undo", token: result.undo })).status).toBe("written");
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(removed.text);
});

it("passes the bib.py font warnings of an added entry to the author", async () => {
  const removed = removeEntry(library, key)!;
  await fs.writeFile(path.join(root, "references/library.bib"), removed.text);
  await fs.writeFile(path.join(root, ".new-entry.bib"), removed.removed);
  const warning = "the thesis fonts cannot set U+4E2D in the title field, so make pdf will stop until the author changes the font setup or the entry";
  await fs.writeFile(path.join(bin, "python3"), `#!/bin/sh\nprintf "\\n" >> "$6"\ncat .new-entry.bib >> "$6"\necho "bib.py: warning: ${warning}" >&2\necho "Traceback" >&2\necho song2023eeg\n`, { mode: 0o755 });
  expect(await bibliography(root).run({ type: "add", doi: "10.1109/tnsre.2022.3230250" })).toEqual({ status: "written", key, undo: expect.any(String), warnings: [warning] });
});

it("reuses a known DOI with the real bib.py installed and answers thin unchanged revisions", async () => {
  const script = path.join(root, ".agents/skills/read-paper/scripts/bib.py");
  expect(execFileSync("python3", ["-I", script, "add", "10.3390/s18113721", "--bib", path.join(root, "references/library.bib")], { encoding: "utf8" }).trim()).toBe("rashid2018eeg");
  const service = bibliography(root);
  expect(await service.run({ type: "add", doi: "10.3390/s18113721" })).toMatchObject({ status: "unchanged", key: "rashid2018eeg" });
  await settleBuild(root);
  const model = await service.read(null) as Bibliography;
  expect(await service.read(model.revision)).toEqual({ unchanged: model.revision });
});

it("guards routes, accepts intents and serves only regular papers in the current library", async () => {
  vi.stubEnv("MANUSCRIPT_ROOT", root);
  const route = await import("../../app/api/bibliography/route");
  const paper = await import("../../app/api/bibliography/paper/route");
  const get = (url: string, site = "same-origin") => new Request(`http://localhost:3200${url}`, { headers: { host: "localhost:3200", "sec-fetch-site": site } });
  const post = (body: unknown) => new Request("http://localhost:3200/api/bibliography", { method: "POST", headers: { host: "localhost:3200", "content-type": "application/json" }, body: JSON.stringify(body) });
  expect((await route.GET(get("/api/bibliography", "cross-site"))).status).toBe(403);
  expect((await route.POST(post({ type: "cite", key: "a,b", at }))).status).toBe(400);
  expect(await (await route.POST(post({ type: "cite", key, at }))).json()).toMatchObject({ status: "written" });
  await fs.writeFile(path.join(root, `sources/papers/${key}.pdf`), "%PDF-local");
  expect(await (await paper.GET(get(`/api/bibliography/paper?key=${key}`))).text()).toBe("%PDF-local");
  expect((await paper.GET(get("/api/bibliography/paper?key=missing"))).status).toBe(404);
  await fs.rm(path.join(root, `sources/papers/${key}.pdf`));
  await fs.symlink(path.join(root, file), path.join(root, `sources/papers/${key}.pdf`));
  expect((await paper.GET(get(`/api/bibliography/paper?key=${key}`))).status).toBe(404);
});

it("keeps a source that a wrapped citation or a custom macro still names", async () => {
  const service = bibliography(root);
  for (const cite of ["\\cite{rashid2018eeg,\n  song2023eeg}", "\\mycite{song2023eeg}", "\\parencites{rashid2018eeg}{song2023eeg}"]) {
    await fs.writeFile(path.join(root, file), original.replace("A finding.", `A finding ${cite}.`));
    expect(await service.run({ type: "remove", key })).toMatchObject({ status: "refused", message: expect.stringContaining("thesis/main.tex at line 3") });
  }
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(library);
});

it("removes one of two entries that share a DOI, and refuses a line that leaves a group open", async () => {
  const twin = library.replace("@article{rashid2018eeg", "@article{twin2018eeg").split("@article{twin2018eeg")[1];
  await fs.writeFile(path.join(root, "references/library.bib"), `${library}\n@article{twin2018eeg${twin}`);
  const service = bibliography(root);
  expect((await service.read(null) as Bibliography).problems).toContainEqual(expect.objectContaining({ kind: "duplicateDoi" }));
  expect(await service.run({ type: "remove", key: citeKey("twin2018eeg")! })).toMatchObject({ status: "written" });
  await fs.writeFile(path.join(root, file), original.replace("A finding.", "A finding \\emph{runs on"));
  expect(await service.run({ type: "cite", key, at: { path: file, line: 3, text: "A finding \\emph{runs on" } })).toMatchObject({ status: "refused", message: expect.stringContaining("LaTeX tab") });
});

it("names the real reason a DOI lookup failed", async () => {
  await fs.writeFile(path.join(bin, "python3"), '#!/bin/sh\ncase "$4" in\n  10.9999/dataset) echo "refusing the entry type @dataset" >&2; exit 1;;\n  10.9999/down) echo "urllib.error.URLError: <urlopen error [Errno 8] nodename nor servname provided>" >&2; exit 1;;\nesac\nexit 1\n', { mode: 0o755 });
  const service = bibliography(root);
  expect(await service.run({ type: "add", doi: "10.9999/dataset" })).toEqual({ status: "refused", message: "doi.org lookup failed: refusing the entry type @dataset" });
  expect(await service.run({ type: "add", doi: "10.9999/down" })).toEqual({ status: "refused", message: "Could not reach doi.org. Try again." });
  const tools = await fs.mkdtemp(path.join(os.tmpdir(), "bibliography-tools-"));
  for (const tool of ["git", "mkdir", "gzip"]) await fs.symlink(execFileSync("/usr/bin/which", [tool], { encoding: "utf8" }).trim(), path.join(tools, tool));
  await fs.rm(path.join(bin, "python3"));
  const before = process.env.PATH;
  vi.stubEnv("PATH", `${bin}:${tools}`);
  expect(await service.run({ type: "add", doi: "10.9999/any" })).toMatchObject({ status: "refused", message: expect.stringContaining("Python 3 is not available") });
  vi.stubEnv("PATH", before);
  await fs.rm(tools, { recursive: true, force: true });
});

it("refuses a References add with the configuration message when MANUSCRIPT_WEB_HOSTS is malformed", async () => {
  const marker = path.join(bin, "python3-ran");
  await fs.writeFile(path.join(bin, "python3"), `#!/bin/sh\ntouch ${JSON.stringify(marker)}\nexit 1\n`, { mode: 0o755 });
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "https://bad.example");
  const service = bibliography(root);
  expect(await service.run({ type: "add", doi: "10.9999/new" })).toEqual({
    status: "refused", message: expect.stringContaining('MANUSCRIPT_WEB_HOSTS contains an invalid value "https://bad.example"'),
  });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(library);
  await expect(fs.access(marker)).rejects.toThrow();
});

it("removes stale import files at start and keeps unrelated files", async () => {
  const tmp = path.join(root, ".manuscript/bibliography/tmp");
  await fs.mkdir(tmp, { recursive: true });
  await fs.writeFile(path.join(tmp, "ab12-3456.bib"), "stale");
  await fs.writeFile(path.join(tmp, "keep.txt"), "keep");
  await bibliography(root).read(null);
  expect(await fs.readdir(tmp)).toEqual(["keep.txt"]);
});

it("returns refused when the workspace cannot read the library during an add", async () => {
  vi.spyOn(latexWorkspace(root), "read").mockRejectedValueOnce(new Error("The library could not be read."));
  expect(await bibliography(root).run({ type: "add", doi: "10.9999/example" })).toEqual({ status: "refused", message: "The library could not be read." });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(library);
});

it("answers moved, not unchanged, when the anchored sentence is gone and the line is now blank", async () => {
  await fs.writeFile(path.join(root, file), original.replace("A finding.\n", "Inserted.\nA finding.\n").replace("Another finding.", ""));
  expect(await bibliography(root).run({ type: "cite", key, at: { path: file, line: 5, text: "Old sentence." } })).toEqual({ status: "moved" });
});

it("changes the revision when a note's quote line changes, and shows the note's evidence", async () => {
  const service = bibliography(root);
  const notePath = path.join(root, "notes/papers/song2023eeg.md");
  await fs.mkdir(path.dirname(notePath), { recursive: true });
  const quote = '- "Conformer is a lightweight solution for EEG decoding without pre-training." (p. 9).';
  await fs.writeFile(notePath, `# EEG Conformer\n\n## Quotes\n\n${quote}\n`);
  await settleBuild(root);
  const first = await service.read(null) as Bibliography;
  expect(first.entries.find((entry) => entry.key === key)?.evidence).toEqual({ record: { state: "not-checked" }, pdf: { state: "none" }, quotes: { state: "not-checked", lines: 1, reason: "no-pdf" } });
  expect(first.entries.filter((entry) => entry.key !== key).map((entry) => entry.evidence)).toEqual(first.entries.filter((entry) => entry.key !== key).map(() => null));
  expect(await service.read(first.revision)).toEqual({ unchanged: first.revision });
  await fs.writeFile(notePath, `# EEG Conformer\n\n## Quotes\n\n${quote.replace("lightweight", "heavyweight")}\n`);
  const second = await service.read(first.revision);
  expect("unchanged" in second).toBe(false);
  await settleEvidence(root);
});

it("changes the revision when a background evidence check ends, then answers unchanged", async () => {
  const pages = ["EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization\nYonghao Song, Qingqing Zheng, Bingchuan Liu and Xiaorong Gao", "Conformer is a lightweight solution for EEG decoding without pre-training."];
  const bytes = Buffer.from("%PDF-fake for the injected reader");
  vi.mocked(readSavedPdf).mockImplementation(async (name) => ({ state: "read", path: `sources/papers/${name}.pdf`, sha256: createHash("sha256").update(bytes).digest("hex"), text: { pages, pageCount: 2 } }));
  try {
    await fs.writeFile(path.join(root, "sources/papers/song2023eeg.pdf"), bytes);
    await fs.mkdir(path.join(root, "notes/papers"), { recursive: true });
    await fs.writeFile(path.join(root, "notes/papers/song2023eeg.md"), '# EEG Conformer\n\n## Quotes\n\n- "Conformer is a lightweight solution for EEG decoding without pre-training." (p. 2).\n');
    const service = bibliography(root);
    await settleBuild(root);
    const first = await service.read(null) as Bibliography;
    expect(first.entries.find((entry) => entry.key === key)?.evidence).toEqual({ record: { state: "not-checked" }, pdf: { state: "not-checked" }, quotes: { state: "not-checked", lines: 1, reason: "pending" } });
    await settleEvidence(root);
    const second = await service.read(first.revision);
    if ("unchanged" in second) throw new Error("The revision did not change when the background check ended.");
    expect(second.entries.find((entry) => entry.key === key)?.evidence).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [] } });
    expect(await service.read(second.revision)).toEqual({ unchanged: second.revision });
    expect(readSavedPdf).toHaveBeenCalledTimes(1);
  } finally {
    vi.mocked(readSavedPdf).mockReset();
  }
});

// A socket path holds about 104 bytes, so a child binds the socket by its file name in its folder, and the socket stays after it exits.
const socketAt = (file: string) => execFileSync(process.execPath, ["-e", "require('node:net').createServer().listen(process.argv[1], () => process.exit(0))", path.basename(file)], { cwd: path.dirname(file) });
const danglingAt = (file: string, outside: string) => fs.symlink(path.join(path.dirname(outside), "nowhere"), file);

it.each([
  ["a note that is a symbolic link", "note", (file: string, outside: string) => fs.symlink(outside, file), "The note must be a regular file, never a symbolic link."],
  ["a folder named like the note", "note", (file: string) => fs.mkdir(file), "The note must be a regular file, not a folder."],
  ["a note that is a pipe", "note", (file: string) => execFileSync("mkfifo", [file]), "The note must be a regular file, not a pipe, socket or device."],
  ["a note that is a socket", "note", socketAt, "The note must be a regular file, not a pipe, socket or device."],
  ["a note that is a symbolic link to nothing", "note", danglingAt, "The note must be a regular file, never a symbolic link."],
  ["a PDF that is a symbolic link", "pdf", (file: string, outside: string) => fs.symlink(outside, file), "The PDF must be a regular file, never a symbolic link."],
  ["a folder named like the PDF", "pdf", (file: string) => fs.mkdir(file), "The PDF must be a regular file, not a folder."],
  ["a PDF that is a pipe", "pdf", (file: string) => execFileSync("mkfifo", [file]), "The PDF must be a regular file, not a pipe, socket or device."],
  ["a PDF that is a socket", "pdf", socketAt, "The PDF must be a regular file, not a pipe, socket or device."],
  ["a PDF that is a symbolic link to nothing", "pdf", danglingAt, "The PDF must be a regular file, never a symbolic link."],
  ["a PDF with a second name on disk", "pdf", async (file: string, outside: string) => fs.link(outside, file),
    "The PDF has more than one name on disk (a hard link), so its bytes may belong to another file."],
] as const)("names %s with a fixed reason, and follows no link and opens no pipe for it", async (_name, part, make, reason) => {
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "bibliography-outside-"));
  try {
    const rel = part === "note" ? "notes/papers/song2023eeg.md" : "sources/papers/song2023eeg.pdf";
    const outside = path.join(outsideDir, path.basename(rel));
    await fs.writeFile(outside, part === "note" ? '# EEG Conformer\n\n## Quotes\n\n- "Conformer is a lightweight solution for EEG decoding." (p. 9).\n' : `%PDF-1.4\n${"x".repeat(2048)}\n%%EOF\n`);
    await fs.mkdir(path.join(root, path.dirname(rel)), { recursive: true });
    await make(path.join(root, rel), outside);
    vi.mocked(readSavedPdf).mockClear();
    const opened = [vi.spyOn(fs, "open"), vi.spyOn(fs, "readFile")];
    const first = await bibliography(root).read(null) as Bibliography;
    await settleEvidence(root);
    const song = first.entries.find((entry) => entry.key === key);
    expect(song?.evidence).toEqual(part === "note"
      ? { record: { state: "not-checked" }, pdf: { state: "none" }, quotes: { state: "not-checked", lines: null, reason: "note", detail: reason } }
      : { record: { state: "not-checked" }, pdf: { state: "unreadable", reason }, quotes: { state: "none" } });
    expect([song?.paper, song?.notes]).toEqual([reason.includes("hard link"), false]);
    expect(first.entries.find((entry) => entry.key !== key)?.evidence).toBeNull();
    const touched = opened.flatMap((spy) => spy.mock.calls.map(([name]) => String(name))).filter((name) => name.endsWith(path.basename(rel)));
    expect(touched).toEqual([]);
    expect(readSavedPdf).not.toHaveBeenCalled();
  } finally {
    await fs.rm(outsideDir, { recursive: true, force: true });
  }
});

it("reads a note with a second name on disk, because only the PDF must have one name", async () => {
  const outsideDir = await fs.mkdtemp(path.join(os.tmpdir(), "bibliography-outside-"));
  try {
    const outside = path.join(outsideDir, "song2023eeg.md");
    await fs.writeFile(outside, '# EEG Conformer\n\n## Quotes\n\n- "Conformer is a lightweight solution for EEG decoding." (p. 9).\n');
    await fs.mkdir(path.join(root, "notes/papers"), { recursive: true });
    await fs.link(outside, path.join(root, "notes/papers/song2023eeg.md"));
    const song = (await bibliography(root).read(null) as Bibliography).entries.find((entry) => entry.key === key);
    await settleEvidence(root);
    expect(song?.evidence).toEqual({ record: { state: "not-checked" }, pdf: { state: "none" }, quotes: { state: "not-checked", lines: 1, reason: "no-pdf" } });
    expect([song?.paper, song?.notes]).toEqual([false, true]);
  } finally {
    await fs.rm(outsideDir, { recursive: true, force: true });
  }
});
