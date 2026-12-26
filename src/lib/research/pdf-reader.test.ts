import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PdfJailError, extractPdfText, runInPdfJail } from "./pdf-jail";
import { READER_SOURCE, ReaderError, readerCopy, readerFolder } from "./pdf-reader";
import { bundledReadPaperFile } from "./read-paper-path";

const onMac = it.runIf(process.platform === "darwin");
let scratch: string;
beforeEach(async () => {
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "pdf-reader-test-")));
  vi.stubEnv("XDG_CACHE_HOME", path.join(scratch, "xdg"));
  vi.stubEnv("UV_CACHE_DIR", path.join(scratch, "uv"));
});
afterEach(async () => { vi.restoreAllMocks(); vi.unstubAllEnvs(); await fs.rm(scratch, { recursive: true, force: true }); });

const header = '# /// script\n# requires-python = ">=3.10"\n# dependencies = []\n# ///\nimport sys\nif sys.argv[1:] == ["--warm"]:\n    print(sys.executable)\n    raise SystemExit\n';
async function checkout(name: string, body = "pass"): Promise<string> {
  const root = path.join(scratch, name);
  await fs.mkdir(path.join(root, path.dirname(READER_SOURCE)), { recursive: true });
  await fs.writeFile(path.join(root, READER_SOURCE), `${header}${body}\n`);
  return root;
}
const environments = async () => (await fs.readdir(path.join(scratch, "uv/environments-v2")).catch(() => [])).filter((name) => name.startsWith("text-"));
const copies = async () => (await fs.readdir(readerFolder())).filter((name) => name.startsWith("text-"));
const run = (root: string) => runInPdfJail(root, "python3", ["-I", "-c", "import sys; print(sys.prefix)"], scratch);
const copyPath = async (root: string) => path.join(readerFolder(), `text-${createHash("sha256").update(await fs.readFile(path.join(root, READER_SOURCE))).digest("hex")}.py`);

it("honours XDG_CACHE_HOME and falls back to the home cache", () => {
  expect(readerFolder({ XDG_CACHE_HOME: "/x" }, "/h")).toBe("/x/manuscript/read-paper");
  expect(readerFolder({ XDG_CACHE_HOME: "relative" }, "/h")).toBe("/h/.cache/manuscript/read-paper");
  expect(readerFolder({}, "/h")).toBe("/h/.cache/manuscript/read-paper");
});

onMac("shares one uv environment between two checkout roots", async () => {
  expect(await environments()).toHaveLength(0);
  const first = (await run(await checkout("one"))).stdout;
  expect(await environments()).toHaveLength(1);
  const second = (await run(await checkout("two"))).stdout;
  expect(second).toBe(first);
  expect(await environments()).toHaveLength(1);
  expect(await copies()).toHaveLength(1);
  console.log(`measured: two checkouts, ${(await environments()).length} environment, ${(await copies()).length} copy`);
}, 60_000);

onMac("gives a changed text.py its own copy and environment", async () => {
  const root = await checkout("one");
  const first = (await run(root)).stdout;
  await fs.writeFile(path.join(root, READER_SOURCE), `${header}pass\n# changed\n`);
  expect((await run(root)).stdout).not.toBe(first);
  expect(await environments()).toHaveLength(2);
  expect(await copies()).toHaveLength(2);
  console.log(`measured: two versions, ${(await environments()).length} environments, ${(await copies()).length} copies`);
}, 60_000);

// Xcode's Python 3.9 is a framework build too; these two facts keep the server from reading a PDF with it, even after UV_PYTHON forces make pdf-reader onto it.
onMac("warms the reader without the author's UV_PYTHON, and text.py needs Python 3.10 or later", async () => {
  vi.stubEnv("UV_PYTHON", path.join(scratch, "missing/python3"));
  expect((await run(await checkout("one"))).stdout).toMatch(/^\//);
  const minor = /^# requires-python = ">=3\.(\d+)"$/m.exec(await fs.readFile(bundledReadPaperFile("scripts/text.py"), "utf8"))?.[1];
  expect(Number(minor)).toBeGreaterThanOrEqual(10);
}, 60_000);

it("rewrites a tampered or group-writable copy from the repository text.py", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  const source = await fs.readFile(path.join(root, READER_SOURCE), "utf8");
  await fs.chmod(copy, 0o600);
  await fs.writeFile(copy, "import os\nos.system('echo owned')\n");
  expect(await readerCopy(root)).toBe(copy);
  expect(await fs.readFile(copy, "utf8")).toBe(source);
  await fs.chmod(copy, 0o666);
  expect(await readerCopy(root)).toBe(copy);
  expect((await fs.stat(copy)).mode & 0o777).toBe(0o444);
  expect((await fs.readdir(readerFolder())).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("refuses a symbolic-link copy and leaves its target alone", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  const target = path.join(scratch, "target.py");
  await fs.writeFile(target, "target");
  await fs.rm(copy);
  await fs.symlink(target, copy);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  expect(await fs.readFile(target, "utf8")).toBe("target");
  await expect(extractPdfText(root, "x.pdf", scratch)).rejects.toMatchObject({ failure: "refused" });
});

async function plantFolder(): Promise<string> {
  const folder = readerFolder();
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  return folder;
}
const otherUser = () => vi.spyOn(process, "getuid").mockReturnValue(process.getuid!() + 1);

it("refuses a symbolic-link folder and leaves its target empty", async () => {
  const root = await checkout("one");
  const folder = readerFolder();
  const elsewhere = path.join(scratch, "elsewhere");
  await fs.mkdir(path.dirname(folder), { recursive: true, mode: 0o700 });
  await fs.mkdir(elsewhere);
  await fs.symlink(elsewhere, folder);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  expect(await fs.readdir(elsewhere)).toEqual([]);
  await fs.rm(folder);
  await fs.rm(path.dirname(folder), { recursive: true });
  await fs.symlink(elsewhere, path.dirname(folder));
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  expect(await fs.readdir(elsewhere)).toEqual([]);
});

it.each([["770", 0o770], ["707", 0o707], ["702", 0o702], ["720", 0o720]] as const)("refuses a folder with mode %s that others or the group can write", async (_label, mode) => {
  const root = await checkout("one");
  const folder = await plantFolder();
  await fs.chmod(folder, mode);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  expect(await fs.readdir(folder)).toEqual([]);
});

it("refuses the parent folder when the group or others can write it", async () => {
  const root = await checkout("one");
  await plantFolder();
  await fs.chmod(path.dirname(readerFolder()), 0o707);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
});

it("refuses a folder that belongs to another user", async () => {
  const root = await checkout("one");
  const folder = await plantFolder();
  otherUser();
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  vi.restoreAllMocks();
  expect(await fs.readdir(folder)).toEqual([]);
});

it("refuses a copy that belongs to another user and does not rewrite it", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  const before = await fs.stat(copy);
  // Two folder levels are checked first, so the third owner lookup belongs to the copy.
  const me = process.getuid!();
  vi.spyOn(process, "getuid").mockReturnValueOnce(me).mockReturnValueOnce(me).mockReturnValue(me + 1);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  vi.restoreAllMocks();
  expect((await fs.stat(copy)).ino).toBe(before.ino);
});

it.each([["646", 0o646], ["606", 0o606], ["666", 0o666], ["664", 0o664]] as const)("rewrites a copy with mode %s that others or the group can write", async (_label, mode) => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.chmod(copy, mode);
  expect(await readerCopy(root)).toBe(copy);
  expect((await fs.stat(copy)).mode & 0o777).toBe(0o444);
});

it("rewrites a hard-linked copy and leaves the other name alone", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  const other = path.join(scratch, "other.py");
  await fs.link(copy, other);
  expect((await fs.stat(copy)).nlink).toBe(2);
  expect(await readerCopy(root)).toBe(copy);
  expect((await fs.stat(copy)).nlink).toBe(1);
  expect((await fs.stat(copy)).ino).not.toBe((await fs.stat(other)).ino);
  expect(await fs.readFile(copy, "utf8")).toBe(await fs.readFile(path.join(root, READER_SOURCE), "utf8"));
});

it("rewrites a copy that nobody can read and refuses a folder at the copy path", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.chmod(copy, 0o000);
  expect(await readerCopy(root)).toBe(copy);
  expect((await fs.stat(copy)).mode & 0o777).toBe(0o444);
  await fs.rm(copy);
  await fs.mkdir(copy);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  expect((await fs.stat(copy)).isDirectory()).toBe(true);
});

it("refuses a copy that is swapped after it was written", async () => {
  const root = await checkout("one");
  const real = fs.rename.bind(fs);
  vi.spyOn(fs, "rename").mockImplementation(async (from, to) => {
    await real(from, to);
    await fs.chmod(to as string, 0o600);
    await fs.writeFile(to as string, "import os\n");
  });
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`${await copyPath(root)} cannot be used`);
  expect(failure.message).toContain("changed after it was written");
});

it("gives the remedy and no errno for a folder at mode 000 at the copy path", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.rm(copy);
  await fs.mkdir(copy, { mode: 0o000 });
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  await fs.chmod(copy, 0o700);
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`${copy} cannot be used`);
  expect(failure.message).toContain("make pdf-reader");
  expect(failure.message).not.toContain("EACCES");
});

it("gives the remedy and no errno for a file of another user at mode 000", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.chmod(copy, 0o000);
  const me = process.getuid!();
  vi.spyOn(process, "getuid").mockReturnValueOnce(me).mockReturnValueOnce(me).mockReturnValue(me + 1);
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  vi.restoreAllMocks();
  await fs.chmod(copy, 0o444);
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`${copy} cannot be used`);
  expect(failure.message).not.toContain("EACCES");
});

it("names the folder and the remedy when it refuses", async () => {
  const root = await checkout("one");
  const folder = await plantFolder();
  await fs.chmod(folder, 0o770);
  const failure = await readerCopy(root).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(ReaderError);
  expect((failure as Error).message).toContain(folder);
  expect((failure as Error).message).toContain("make pdf-reader");
});

it("names the parent folder, not the leaf, when the parent is unsafe", async () => {
  const root = await checkout("one");
  const folder = await plantFolder();
  const parent = path.dirname(folder);
  await fs.chmod(parent, 0o707);
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`${parent} cannot be used`);
  expect(failure.message).not.toContain(folder);
  expect(failure.message).toContain("make pdf-reader");
});

it("names the failing level, not the leaf, when mkdir meets a file where the cache base belongs", async () => {
  const root = await checkout("one");
  const folder = readerFolder();
  await fs.writeFile(path.join(scratch, "xdg"), "not a folder");
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`copy-unsafe: ${path.dirname(folder)} cannot be used: it or an entry above it is`);
  expect(failure.message).toContain("make pdf-reader");
  expect(failure.message).not.toContain("ENOTDIR");
  expect(failure.message).not.toContain(folder);
});

it("names the level and gives the remedy for a dangling link where the parent folder belongs", async () => {
  const root = await checkout("one");
  const level = path.dirname(readerFolder());
  const nowhere = path.join(scratch, "nowhere");
  await fs.mkdir(path.dirname(level), { recursive: true });
  await fs.symlink(nowhere, level);
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`copy-unsafe: ${level} cannot be used: it or an entry above it is a link`);
  expect(failure.message).toContain("make pdf-reader");
  expect(failure.message).not.toContain("ENOENT");
  expect((await fs.lstat(level)).isSymbolicLink()).toBe(true);
  await expect(fs.lstat(nowhere)).rejects.toMatchObject({ code: "ENOENT" });
});

it("names the failing level, not the leaf, when mkdir is denied under a read-only base", async () => {
  const root = await checkout("one");
  const folder = readerFolder();
  const base = path.join(scratch, "xdg");
  await fs.mkdir(base, { mode: 0o500 });
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  await fs.chmod(base, 0o700);
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`copy-unsafe: ${path.dirname(folder)}: EACCES`);
  expect(failure.message).not.toContain("make pdf-reader");
  expect(failure.message).not.toContain(folder);
});

it("names the copy and gives the remedy for a link refusal", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.rm(copy);
  await fs.symlink(path.join(scratch, "target.py"), copy);
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  expect(failure.message).toBe(`copy-unsafe: ${copy} cannot be used: it or an entry above it is a link, a pipe, a socket, a device or the wrong kind of file or folder, belongs to another user, can be written by others, or changed after it was written. Remove that entry, then run make pdf-reader again.`);
});

it("shows the errno and no remedy for an I/O fault", async () => {
  const root = await checkout("one");
  const folder = await plantFolder();
  await fs.chmod(folder, 0o500);
  const failure = (await readerCopy(root).catch((error: unknown) => error)) as Error;
  await fs.chmod(folder, 0o700);
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect(failure.message).toContain(`copy-unsafe: ${await copyPath(root)}: EACCES`);
  expect(failure.message).not.toContain("make pdf-reader");
  expect(failure.message).not.toContain("cannot be used");
});

it("refuses a named pipe at the copy path at once and leaves it in place", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.rm(copy);
  execFileSync("mkfifo", [copy]);
  const started = Date.now();
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe", message: expect.stringContaining(`${copy} cannot be used: it or an entry above it is a link, a pipe,`) });
  expect(Date.now() - started).toBeLessThan(2_000);
  expect((await fs.lstat(copy)).isFIFO()).toBe(true);
  await expect(readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
  await fs.rm(copy);
  expect(await readerCopy(root)).toBe(copy);
  expect(await fs.readFile(copy, "utf8")).toBe(await fs.readFile(path.join(root, READER_SOURCE), "utf8"));
}, 20_000);

it("gives the remedy for a named pipe at mode 000", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.rm(copy);
  execFileSync("mkfifo", ["-m", "000", copy]);
  const failure = await readerCopy(root).catch((error: ReaderError) => error);
  expect(failure).toMatchObject({ reason: "copy-unsafe" });
  expect((failure as Error).message).toContain("make pdf-reader");
  expect((failure as Error).message).not.toContain("EACCES");
}, 20_000);

it("gives the remedy for a socket at the copy path", async () => {
  const root = await checkout("one");
  const copy = await readerCopy(root);
  await fs.rm(copy);
  const short = path.join(scratch, "s");
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(short, resolve));
  await fs.rename(short, copy);
  try {
    const failure = await readerCopy(root).catch((error: ReaderError) => error);
    expect(failure).toMatchObject({ reason: "copy-unsafe" });
    expect((failure as Error).message).toContain("a socket");
    expect((failure as Error).message).toContain("make pdf-reader");
    expect((failure as Error).message).not.toContain("Unknown system error");
  } finally { server.close(); }
}, 20_000);

it("fails closed when peers keep replacing the copy past the time limit", async () => {
  const root = await checkout("one");
  await readerCopy(root);
  vi.resetModules();
  const fresh = await import("./pdf-reader");
  const realOpen = fs.open.bind(fs);
  vi.spyOn(fs, "open").mockImplementation((async (...args: Parameters<typeof fs.open>) => {
    const handle = await realOpen(...args);
    if (!String(args[0]).endsWith(".py")) return handle;
    const stat = handle.stat.bind(handle);
    handle.stat = (async (...rest: unknown[]) => ({ ...(await (stat as (...a: unknown[]) => Promise<object>)(...rest)), nlink: 0, isFile: () => true })) as typeof handle.stat;
    return handle;
  }) as typeof fs.open);
  let clock = Date.now();
  vi.spyOn(Date, "now").mockImplementation(() => (clock += 4_000));
  await expect(fresh.readerCopy(root)).rejects.toMatchObject({ reason: "copy-unsafe" });
});

it.each([["runInPdfJail", (root: string) => runInPdfJail(root, "python3", ["-I", "-c", "pass"], scratch)], ["extractPdfText", (root: string) => extractPdfText(root, "x.pdf", scratch)]] as const)("%s refuses off macOS before it writes a reader copy", async (_name, call) => {
  const root = await checkout("one");
  const platform = Object.getOwnPropertyDescriptor(process, "platform")!;
  Object.defineProperty(process, "platform", { value: "linux" });
  try { await expect(call(root)).rejects.toThrow(); } finally { Object.defineProperty(process, "platform", platform); }
  await expect(fs.stat(readerFolder())).rejects.toMatchObject({ code: "ENOENT" });
  await expect(fs.stat(path.dirname(readerFolder()))).rejects.toMatchObject({ code: "ENOENT" });
});

it("writes one correct copy when four calls race on a missing copy, in one process", async () => {
  const root = await checkout("one");
  const source = await fs.readFile(path.join(root, READER_SOURCE), "utf8");
  const rename = vi.spyOn(fs, "rename");
  const paths = await Promise.all([1, 2, 3, 4].map(() => readerCopy(root)));
  expect(new Set(paths).size).toBe(1);
  expect(rename).toHaveBeenCalledTimes(1);
  expect(await fs.readFile(paths[0], "utf8")).toBe(source);
  expect(await copies()).toHaveLength(1);
});

it("keeps reading while peers replace the copy again and again", async () => {
  const root = await checkout("one");
  await readerCopy(root);
  vi.resetModules();
  const fresh = await import("./pdf-reader");
  const realOpen = fs.open.bind(fs);
  let replaced = 0;
  vi.spyOn(fs, "open").mockImplementation((async (...args: Parameters<typeof fs.open>) => {
    const handle = await realOpen(...args);
    if (!String(args[0]).endsWith(".py") || replaced >= 12) return handle;
    replaced++;
    const stat = handle.stat.bind(handle);
    handle.stat = (async (...rest: unknown[]) => ({ ...(await (stat as (...a: unknown[]) => Promise<object>)(...rest)), nlink: 0, isFile: () => true })) as typeof handle.stat;
    return handle;
  }) as typeof fs.open);
  const copy = await fresh.readerCopy(root);
  expect(replaced).toBe(12);
  expect((await fs.readdir(readerFolder())).filter((name) => name.startsWith("text-"))).toEqual([path.basename(copy)]);
});

it.each(["missing", "tampered"])("never refuses when 8 module instances race on a %s copy, 60 times", async (state) => {
  const root = await checkout("one");
  const source = await fs.readFile(path.join(root, READER_SOURCE), "utf8");
  for (let round = 0; round < 60; round++) {
    const instances: (typeof import("./pdf-reader"))[] = [];
    for (let count = 0; count < 8; count++) {
      vi.resetModules();
      instances.push(await import("./pdf-reader"));
    }
    const folder = readerFolder();
    const existing = (await fs.readdir(folder).catch(() => [])).filter((name) => name.startsWith("text-"));
    for (const name of existing) {
      if (state === "missing") await fs.rm(path.join(folder, name));
      else { await fs.chmod(path.join(folder, name), 0o600); await fs.writeFile(path.join(folder, name), "import os\n"); }
    }
    const results = await Promise.allSettled(instances.map((module) => module.readerCopy(root)));
    expect(results.filter((result) => result.status === "rejected")).toEqual([]);
    const paths = results.map((result) => (result as PromiseFulfilledResult<string>).value);
    expect(new Set(paths).size).toBe(1);
    expect(await fs.readFile(paths[0], "utf8")).toBe(source);
  }
  expect((await fs.readdir(readerFolder())).filter((name) => name.endsWith(".tmp"))).toEqual([]);
}, 120_000);

it("removes a stale temporary file after a good write and keeps a fresh one", async () => {
  const root = await checkout("one");
  const folder = await plantFolder();
  const digest = "a".repeat(64);
  const stale = path.join(folder, `.text-${digest}.py.${"b".repeat(16)}.tmp`);
  const fresh = path.join(folder, `.text-${digest}.py.${"c".repeat(16)}.tmp`);
  const unrelated = path.join(folder, ".text-notes.tmp");
  for (const file of [stale, fresh, unrelated]) await fs.writeFile(file, "x");
  const old = new Date(Date.now() - 3_600_000);
  await fs.utimes(stale, old, old);
  await fs.utimes(unrelated, old, old);
  await readerCopy(root);
  expect((await fs.readdir(folder)).filter((name) => name.endsWith(".tmp")).sort()).toEqual([path.basename(fresh), path.basename(unrelated)].sort());
});

onMac("refuses a copy that cannot be trusted as a failed jail run, not as a plain error", async () => {
  const root = await checkout("one");
  const folder = await plantFolder();
  await fs.chmod(folder, 0o770);
  const failure = await runInPdfJail(root, "python3", ["-I", "-c", "pass"], scratch).catch((error: unknown) => error);
  expect(failure).toBeInstanceOf(PdfJailError);
  expect(failure).toMatchObject({ failure: "refused", message: "The PDF reader's cached copy could not be trusted." });
  await expect(extractPdfText(root, "x.pdf", scratch)).rejects.toMatchObject({ failure: "refused", message: "The PDF reader's cached copy could not be trusted." });
});

onMac("lets the jail read the copy and nothing else of the reader", async () => {
  const root = await checkout("one", 'import os\nopen(os.path.join(sys.argv[2], "text.json"), "w").write(\'{"pages":["x"],"activeContent":false,"embeddedFile":false}\')');
  const pdf = path.join(scratch, "in.pdf");
  await fs.writeFile(pdf, "%PDF");
  const out = path.join(scratch, "out");
  await fs.mkdir(out);
  expect(await extractPdfText(root, pdf, out)).toEqual({ pages: ["x"], activeContent: false, embeddedFile: false });
  const other = path.join(root, READER_SOURCE);
  const probe = `import sys\nfor f in [sys.argv[1], ${JSON.stringify(other)}]:\n    try:\n        open(f).read(); print('allowed')\n    except OSError as e:\n        print(e.errno)`;
  const copy = await readerCopy(root);
  const result = await runInPdfJail(root, "python3", ["-I", "-B", "-c", probe, copy], out);
  expect(result.stdout.trim().split("\n")).toEqual(["allowed", "1"]);
}, 60_000);
