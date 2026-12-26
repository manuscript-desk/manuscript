import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { execFile, execFileSync } from "node:child_process";
import { promisify } from "node:util";
import { createHash, randomUUID } from "node:crypto";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { citeKey } from "@/lib/bibliography/cites";
import { parseLibrary } from "@/lib/bibliography/library";
import { recordForPdf } from "./check";
import * as jailModule from "./pdf-jail";
import { PDF_LIMITS, PDF_TEXT_FILE, PdfJailError, extractPdfText, extractReadingPages, frameworkFiles, readJailOutput, runInPdfJail } from "./pdf-jail";
import { getPdf, readSavedPdf, validatePdf } from "./pdf";
import { readerCopy, readerEnv, warmReader } from "./pdf-reader";
import { bundledReadPaperFile } from "./read-paper-path";
import { formatAdd } from "./server";
import { FIXTURE_LIBRARY_BIB, PAPER_A_KEY, PAPER_B_KEY, fixturePdf, paperAPdf, paperBPdf } from "./test-fixtures";

const repo = path.join(appRoot(), "examples/minimal-thesis");
// One stable fake checkout per worktree; its reader copies and uv environments live in the test's own scratch caches.
const fakeRoot = path.join(os.tmpdir(), `manuscript-pdf-fake-reader-${createHash("sha256").update(repo).digest("hex").slice(0, 12)}`);
const secret = "sk-r4f2-FAKE-secret-marker";
afterAll(async () => { await fs.rm(fakeRoot, { recursive: true, force: true }); });

function isolateCaches() {
  vi.stubEnv("XDG_CACHE_HOME", path.join(scratch, "xdg-cache"));
  vi.stubEnv("UV_CACHE_DIR", path.join(scratch, "uv-cache"));
}

async function fakeReader(body: string): Promise<string> {
  isolateCaches();
  const scripts = path.join(fakeRoot, ".agents/skills/read-paper/scripts");
  await fs.mkdir(scripts, { recursive: true });
  const header = '# /// script\n# requires-python = ">=3.10"\n# dependencies = []\n# ///\nimport os, sys\nif sys.argv[1:] == ["--warm"]:\n    print(sys.executable)\n    raise SystemExit\nout = os.path.join(sys.argv[2], "text.json")\n';
  await fs.writeFile(path.join(scripts, "text.py"), `${header}${body}\n`);
  return fakeRoot;
}

async function samplePdf(): Promise<string> {
  const file = path.join(scratch, "input.pdf");
  await fs.writeFile(file, paperAPdf());
  return file;
}
let scratch: string;
beforeEach(async () => { scratch = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-validation-test-")); });
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(scratch, { recursive: true, force: true }); });
const onMac = it.runIf(process.platform === "darwin");

it.runIf(process.platform !== "darwin")("refuses PDF extraction without the macOS jail", async () => {
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", "pass"], scratch)).rejects.toThrow("macOS sandbox-exec jail");
});

onMac("validates both fixture papers against their entries and refuses each against the other entry", async () => {
  const entries = parseLibrary(FIXTURE_LIBRARY_BIB).entries;
  const keys = [PAPER_A_KEY, PAPER_B_KEY];
  for (const key of keys) {
    const file = path.join(scratch, `${key}.pdf`);
    await fs.writeFile(file, fixturePdf(key));
    const own = recordForPdf(entries.find((entry) => entry.key === key)!);
    const other = recordForPdf(entries.find((entry) => entry.key === keys.find((value) => value !== key))!);
    const result = await validatePdf(file, own, { root: repo });
    expect(result).toMatchObject({ ok: true, pdf: { identity: { state: "same-paper" }, sha256: expect.stringMatching(/^[a-f0-9]{64}$/), flags: key === PAPER_A_KEY ? ["embedded-file"] : [] } });
    expect(result.ok && Object.keys(result.pdf).sort()).toEqual(["file", "flags", "identity", "sha256"]);
    expect(await validatePdf(file, other, { root: repo })).toMatchObject({ ok: false, reason: { kind: "different-paper" } });
  }
  expect((await fs.readdir(scratch)).sort()).toEqual(keys.map((key) => `${key}.pdf`).sort());
}, 120_000);

onMac("reads every page in content-stream order for quotes and only two pages for identity", async () => {
  const workspaceRoot = path.join(scratch, "workspace");
  await fs.mkdir(path.join(workspaceRoot, "sources/papers"), { recursive: true });
  const file = path.join(workspaceRoot, `sources/papers/${PAPER_A_KEY}.pdf`);
  await fs.writeFile(file, paperAPdf());
  const output = path.join(scratch, "out");
  await fs.mkdir(output);
  const identity = await extractPdfText(workspaceRoot, file, output);
  const reading = await extractReadingPages(workspaceRoot, file, output);
  expect(identity.pages).toHaveLength(2);
  expect(reading.pages).toHaveLength(reading.pageCount);
  expect(reading.pages.slice(0, 2)).toEqual(identity.pages);
  expect(reading.pages[8]).toContain("Alumina barriers provide a lightweight\nsolution for halide retention without pre-annealing.");
  const saved = await readSavedPdf(PAPER_A_KEY, { root: workspaceRoot, quarantineRoot: scratch });
  expect(saved).toMatchObject({ state: "read", path: `sources/papers/${PAPER_A_KEY}.pdf`, text: { pageCount: reading.pageCount } });
  expect(Object.keys(saved).sort()).toEqual(["path", "sha256", "state", "text"]);
  expect(saved).toMatchObject({ sha256: expect.stringMatching(/^[0-9a-f]{64}$/u) });
  expect(await readSavedPdf("missing2020paper", { root: workspaceRoot, quarantineRoot: scratch })).toEqual({ state: "none", path: "sources/papers/missing2020paper.pdf" });
  expect((await fs.readdir(scratch)).sort()).toEqual(["out", "workspace"]);
}, 120_000);

it("refuses size, header, tail, folder and symlink failures on every platform before the jail runs", async () => {
  const record = { title: "A paper", authors: [{ family: "Example" }], doi: "10.1000/test" };
  const file = path.join(scratch, "paper.pdf");
  const jail = vi.spyOn(jailModule, "extractPdfText");
  await fs.writeFile(file, "%PDF-1.7\n%%EOF");
  expect(await validatePdf(file, record, { root: repo })).toEqual({ ok: false, reason: { kind: "size", bytes: 14 } });
  await fs.writeFile(file, "%PDF-1.7\n" + "x".repeat(1024 - 15) + "%%EOF\n");
  expect(await validatePdf(file, record, { root: repo, quarantineRoot: scratch })).not.toMatchObject({ reason: { kind: "size" } });
  const handle = await fs.open(file, "r+");
  await handle.truncate(100 * 1024 * 1024 + 1);
  await handle.close();
  expect(await validatePdf(file, record, { root: repo })).toEqual({ ok: false, reason: { kind: "size", bytes: 100 * 1024 * 1024 + 1 } });
  await fs.writeFile(file, "x".repeat(1024) + "%%EOF");
  expect(await validatePdf(file, record, { root: repo })).toEqual({ ok: false, reason: { kind: "not-pdf" } });
  await fs.writeFile(file, "%PDF-1.7\n" + "x".repeat(1024) + "%%EOF" + "y".repeat(1024));
  expect(await validatePdf(file, record, { root: repo })).toEqual({ ok: false, reason: { kind: "truncated" } });
  const alias = path.join(scratch, "alias.pdf");
  await fs.symlink(file, alias);
  expect(await validatePdf(alias, record, { root: repo })).toEqual({ ok: false, reason: { kind: "not-file" } });
  const folder = path.join(scratch, "folder.pdf");
  await fs.mkdir(folder);
  expect(await validatePdf(folder, record, { root: repo })).toEqual({ ok: false, reason: { kind: "not-file" } });
  expect(jail).toHaveBeenCalledTimes(1);
});

it("names the bytes it refused a saved PDF for, so a refusal can be kept for those bytes only", async () => {
  const root = path.join(scratch, "root");
  const quarantineRoot = path.join(scratch, "quarantine");
  await fs.mkdir(path.join(root, "sources/papers"), { recursive: true });
  await fs.mkdir(quarantineRoot);
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const bytes of ["<html>Rate limited</html>".padEnd(2048), "%PDF-1.7\n%%EOF"]) {
    await fs.writeFile(path.join(root, "sources/papers/page2020.pdf"), bytes);
    expect(await readSavedPdf("page2020", { root, quarantineRoot })).toMatchObject({ state: "unreadable", sha256: createHash("sha256").update(bytes).digest("hex") });
  }
  expect(await fs.readdir(quarantineRoot)).toEqual([]);
});

onMac("refuses a file that passes the byte checks but that the jailed reader cannot parse", async () => {
  const file = path.join(scratch, "paper.pdf");
  await fs.writeFile(file, "%PDF-1.7\n" + "x".repeat(1024) + "%%EOF");
  expect(await validatePdf(file, { title: "A paper", authors: [{ family: "Example" }], doi: null }, { root: repo })).toEqual({ ok: false, reason: { kind: "unreadable" } });
}, 60_000);

onMac("denies a real socket and outside writes while allowing output writes and enforcing process limits", async () => {
  const output = path.join(scratch, "out");
  await fs.mkdir(output);
  let connections = 0;
  const listener = net.createServer((socket) => { connections++; socket.destroy(); });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as net.AddressInfo).port;
  try {
    const probe = `import json,pathlib,resource,socket\nresult={}\ntry:\n socket.create_connection(('127.0.0.1',${port}),timeout=2)\n result['socket']='allowed'\nexcept OSError as error:\n result['socket']=error.errno\ntry:\n pathlib.Path(${JSON.stringify(path.join(scratch, "escape"))}).write_text('bad')\n result['write']='allowed'\nexcept OSError as error:\n result['write']=error.errno\npathlib.Path(${JSON.stringify(path.join(output, PDF_TEXT_FILE))}).write_text('ok')\nresult['cpu']=resource.getrlimit(resource.RLIMIT_CPU)[0]\nprint(json.dumps(result))`;
    const result = await runInPdfJail(repo, "python3", ["-I", "-c", probe], output);
    expect(JSON.parse(result.stdout)).toEqual({ socket: 1, write: 1, cpu: PDF_LIMITS.cpuSeconds });
    expect(connections).toBe(0);
    expect(await fs.readFile(path.join(output, PDF_TEXT_FILE), "utf8")).toBe("ok");
    await expect(fs.stat(path.join(scratch, "escape"))).rejects.toHaveProperty("code", "ENOENT");
  } finally { await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve())); }
});

onMac("kills jailed work at its wall-clock limit and reports quick exits as finished", async () => {
  for (let run = 0; run < 5; run++) {
    await expect(runInPdfJail(repo, "python3", ["-I", "-c", "import time; time.sleep(5)"], scratch, undefined, 200)).rejects.toMatchObject({ failure: "timed-out" });
    await expect(runInPdfJail(repo, "python3", ["-I", "-c", "pass"], scratch)).resolves.toMatchObject({ stdout: "" });
  }
}, 60_000);

onMac("kills the recorded jailed process when resident memory exceeds its limit", async () => {
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", "import time; data=bytearray(64*1024*1024); time.sleep(5)"], scratch, undefined, 5000, 32 * 1024 * 1024)).rejects.toThrow("resident-memory limit");
});

onMac("denies preferences IPC, launchctl and posix_spawn", async () => {
  const domain = `com.auditjail.r4.${randomUUID()}`;
  try {
    await expect(runInPdfJail(repo, "/usr/bin/defaults", ["write", domain, "k", "v"], scratch)).rejects.toThrow();
    await expect(promisify(execFile)("/usr/bin/defaults", ["read", domain, "k"])).rejects.toMatchObject({ stderr: expect.stringContaining(domain) });
  } finally {
    await promisify(execFile)("/usr/bin/defaults", ["delete", domain]).catch(() => {});
  }
  await expect(runInPdfJail(repo, "/bin/launchctl", ["list", "com.apple.cfprefsd.xpc.agent"], scratch)).rejects.toThrow();
  const probe = "import os,sys\ntry:\n os.posix_spawn(sys.executable,[sys.executable,'-I','-c','pass'],os.environ)\n print('allowed')\nexcept OSError as error:\n print(error.errno)";
  expect((await runInPdfJail(repo, "python3", ["-I", "-c", probe], scratch)).stdout.trim()).toBe("1");
});

// Homebrew, python.org and Xcode build Python as a framework: its library and the Python.app interpreter that bin/python3 runs sit beside lib, not in it.
onMac("runs a framework build of Python and still denies exec, spawning, network, outside reads and writes", async () => {
  const query = "import os,sys,sysconfig; print(sys.executable); print(os.path.realpath(sys.base_prefix)); print(sysconfig.get_config_var('PYTHONFRAMEWORK') or '')";
  const builds: { executable: string; base: string; library: string; app: string }[] = [];
  for (const candidate of ["/opt/homebrew/bin/python3", "/usr/local/bin/python3", "/Library/Frameworks/Python.framework/Versions/Current/bin/python3", "/usr/bin/python3"]) {
    const { stdout } = await promisify(execFile)(candidate, ["-I", "-B", "-c", query], { timeout: 10_000 }).catch(() => ({ stdout: "" }));
    const [executable, base, framework] = stdout.trim().split("\n");
    if (framework) builds.push({ executable, base, library: path.join(base, framework), app: path.join(base, "Resources/Python.app/Contents/MacOS/Python") });
  }
  expect(builds.length).toBeGreaterThan(0);
  isolateCaches();
  const output = path.join(scratch, "out");
  const outside = path.join(scratch, "outside.txt");
  const text = path.join(output, PDF_TEXT_FILE);
  const hosts = await fs.realpath("/etc/hosts");
  await fs.mkdir(output);
  await fs.writeFile(outside, "outside");
  let connections = 0;
  const listener = net.createServer((socket) => { connections++; socket.destroy(); });
  await new Promise<void>((resolve) => listener.listen(0, "127.0.0.1", resolve));
  const port = (listener.address() as net.AddressInfo).port;
  const parse = (value: string) => { try { return JSON.parse(value); } catch { return { unparsed: value.slice(0, 200) }; } };
  try {
    for (const [index, build] of builds.entries()) {
      const root = path.join(scratch, `root-${index}`);
      const bin = path.join(scratch, `bin-${index}`);
      await fs.mkdir(path.join(root, ".agents/skills/read-paper/scripts"), { recursive: true });
      await fs.writeFile(path.join(root, ".agents/skills/read-paper/scripts/text.py"), `# ${build.executable}\n`);
      await fs.mkdir(bin);
      await fs.writeFile(path.join(bin, "uv"), `#!/bin/sh\necho ${JSON.stringify(build.executable)}\n`, { mode: 0o700 });
      vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
      const copy = path.join(output, `python-copy-${index}`);
      await fs.copyFile(await fs.realpath(build.app), copy);
      await fs.chmod(copy, 0o700);
      const info = path.join(build.base, "Resources/Info.plist");
      const appInfo = path.join(build.base, "Resources/Python.app/Contents/Info.plist");
      await Promise.all([info, appInfo].map((file) => fs.access(file)));
      const beside = path.join(output, `beside-${index}.txt`);
      const escape = path.join(scratch, `escape-${index}.txt`);
      await fs.rm(text, { force: true });
      const prober = [
        "import json, os, socket, sys",
        "def probe(result, name, action):",
        "    try:",
        "        action()",
        "        result[name] = 'allowed'",
        "    except OSError as error:",
        "        result[name] = error.errno",
      ];
      // Python.app runs this after the exec, inherits the jail, and records the probes from before the exec with its own in text.json.
      const app = [
        ...prober,
        "result = json.loads(sys.argv[1])",
        "result['app'] = {}",
        `probe(result['app'], 'read', lambda: open(${JSON.stringify(outside)}).read())`,
        `probe(result['app'], 'socket', lambda: socket.create_connection(('127.0.0.1', ${port}), timeout=2))`,
        `probe(result['app'], 'write', lambda: open(${JSON.stringify(escape)}, 'w').write('bad'))`,
        `open(${JSON.stringify(text)}, 'w').write(json.dumps(result))`,
      ].join("\n");
      // posix_spawn fails on the fork denial alone, so only exec probes test the process-exec rule, and an exec of the library cannot run it.
      // /etc is a link, so a read rule on /private/etc shows only in the read of the resolved file; the prefix write opens Info.plist without writing to it.
      const probe = [
        ...prober,
        "result = {}",
        `for name, target in (('spawn', sys.executable), ('spawnApp', ${JSON.stringify(build.app)})):`,
        "    probe(result, name, lambda: os.posix_spawn(target, [target, '-I', '-c', 'pass'], {}))",
        "probe(result, 'execLs', lambda: os.execv('/bin/ls', ['/bin/ls', '/']))",
        "probe(result, 'execUsr', lambda: os.execv('/usr/bin/printf', ['/usr/bin/printf', 'usr ran']))",
        `probe(result, 'execCopy', lambda: os.execv(${JSON.stringify(copy)}, [${JSON.stringify(copy)}, '-I', '-c', 'print("copy ran")']))`,
        `probe(result, 'execLibrary', lambda: os.execv(${JSON.stringify(build.library)}, [${JSON.stringify(build.library)}]))`,
        `probe(result, 'read', lambda: open(${JSON.stringify(outside)}).read())`,
        "probe(result, 'readHosts', lambda: open('/etc/hosts').read())",
        `probe(result, 'readHostsFile', lambda: open(${JSON.stringify(hosts)}).read())`,
        `probe(result, 'readInfo', lambda: open(${JSON.stringify(info)}).read())`,
        `probe(result, 'readAppInfo', lambda: open(${JSON.stringify(appInfo)}).read())`,
        `probe(result, 'socket', lambda: socket.create_connection(('127.0.0.1', ${port}), timeout=2))`,
        `probe(result, 'writeBeside', lambda: open(${JSON.stringify(beside)}, 'w').write('bad'))`,
        `probe(result, 'writePrefix', lambda: os.close(os.open(${JSON.stringify(info)}, os.O_WRONLY)))`,
        `probe(result, 'execApp', lambda: os.execv(${JSON.stringify(build.app)}, [${JSON.stringify(build.app)}, '-I', '-c', ${JSON.stringify(app)}, json.dumps(result)]))`,
        "print(json.dumps(result))",
      ].join("\n");
      const result = await runInPdfJail(root, "python3", ["-I", "-c", probe], output).catch((error: Error) => ({ stdout: JSON.stringify({ failed: error.message }) }));
      const recorded = parse(await fs.readFile(text, "utf8").catch(() => result.stdout));
      expect({ build: build.executable, stdout: result.stdout, ...recorded }).toEqual({
        build: build.executable, stdout: "", spawn: 1, spawnApp: 1, execLs: 1, execUsr: 1, execCopy: 1, execLibrary: 1, read: 1, readHosts: 1, readHostsFile: 1, readInfo: 1, readAppInfo: 1,
        socket: 1, writeBeside: 1, writePrefix: 1, app: { read: 1, socket: 1, write: 1 },
      });
      for (const file of [beside, escape]) await expect(fs.stat(file)).rejects.toHaveProperty("code", "ENOENT");
    }
    expect(connections).toBe(0);
  } finally {
    vi.unstubAllEnvs();
    await new Promise<void>((resolve, reject) => listener.close((error) => error ? reject(error) : resolve()));
  }
}, 60_000);

it("adds a framework file only when its realpath stays inside the resolved base prefix", async () => {
  const base = path.join(scratch, "Python.framework/Versions/3.99");
  const library = path.join(base, "Python");
  const app = path.join(base, "Resources/Python.app/Contents/MacOS/Python");
  const outside = path.join(scratch, "outside");
  await fs.mkdir(path.dirname(app), { recursive: true });
  await fs.mkdir(`${base}-sibling`);
  await fs.writeFile(outside, "outside", { mode: 0o700 });
  await fs.writeFile(`${base}-sibling/Python`, "sibling");
  await fs.symlink(outside, library);
  await fs.symlink(outside, app);
  expect(await frameworkFiles(base, "Python")).toEqual({ library: [], app: [] });
  await fs.rm(library);
  await fs.symlink("../3.99-sibling/Python", library);
  expect((await frameworkFiles(base, "Python")).library).toEqual([]);
  await fs.rm(library);
  await fs.rm(app);
  await fs.writeFile(path.join(base, "Python.real"), "library");
  await fs.symlink("Python.real", library);
  await fs.writeFile(app, "app", { mode: 0o700 });
  const linked = path.join(scratch, "linked");
  await fs.symlink(base, linked);
  expect(await frameworkFiles(linked, "Python")).toEqual({ library: [await fs.realpath(path.join(base, "Python.real"))], app: [await fs.realpath(app)] });
  for (const name of ["Resources/Python.app/Contents/MacOS/Python", "../3.99-sibling/Python"]) {
    expect(await frameworkFiles(linked, name)).toEqual({ library: [], app: [] });
  }
});

onMac("passes no server secrets into the jail and refuses unrelated reads and listings", async () => {
  vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "audit-secret-marker");
  const outside = path.join(path.dirname(scratch), `r4-secret-${randomUUID()}`);
  try {
    await fs.writeFile(outside, "private marker");
    const attempts = { read: outside, repoRead: path.join(repo, "references/library.bib"), list: path.dirname(scratch), repoList: path.join(repo, "thesis") };
    const probe = `import json,os,pathlib\nr={'token':os.getenv('ANTHROPIC_AUTH_TOKEN'),'home':os.getenv('HOME')}\nfor name,target in json.loads(${JSON.stringify(JSON.stringify(attempts))}).items():\n try:\n  pathlib.Path(target).read_text() if 'read' in name.lower() else os.listdir(target)\n  r[name]='allowed'\n except OSError as e:\n  r[name]=e.errno\nprint(json.dumps(r))`;
    const result = JSON.parse((await runInPdfJail(repo, "python3", ["-I", "-c", probe], scratch)).stdout);
    expect(result).toEqual({ token: null, home: await fs.realpath(scratch), read: 1, repoRead: 1, list: 1, repoList: 1 });
  } finally { vi.unstubAllEnvs(); await fs.rm(outside, { force: true }); }
});

onMac("aborts the interpreter warm-up promptly", async () => {
  const interpreter = execFileSync("python3", ["-I", "-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
  const fakeUv = path.join(scratch, "uv");
  await fs.writeFile(fakeUv, `#!${interpreter}\nimport time,sys\ntime.sleep(10)\nprint(sys.executable)\n`, { mode: 0o700 });
  const root = path.join(scratch, "root");
  await fs.mkdir(path.join(root, ".agents/skills/read-paper/scripts"), { recursive: true });
  await fs.writeFile(path.join(root, ".agents/skills/read-paper/scripts/text.py"), "");
  isolateCaches();
  vi.stubEnv("PATH", `${scratch}:${process.env.PATH}`);
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), 100);
  const start = performance.now();
  try {
    await expect(extractPdfText(root, "unused.pdf", scratch, abort.signal)).rejects.toThrow();
    expect(performance.now() - start).toBeLessThan(3000);
  } finally { clearTimeout(timer); vi.unstubAllEnvs(); }
});

onMac("denies process information about any other process and every sysctl read", async () => {
  const probe = [
    "import json, os",
    "os.uname = lambda: os.uname_result(('Darwin', '', '25.0.0', '', 'arm64'))",
    "import ctypes",
    "libc = ctypes.CDLL(None, use_errno=True)",
    "libproc = ctypes.CDLL('/usr/lib/libproc.dylib', use_errno=True)",
    "def sysctl(*mib):",
    "    size = ctypes.c_size_t(0)",
    "    return 0 if libc.sysctl((ctypes.c_int * len(mib))(*mib), len(mib), None, ctypes.byref(size), None, 0) == 0 else ctypes.get_errno()",
    "def named(name):",
    "    size = ctypes.c_size_t(0)",
    "    return 0 if libc.sysctlbyname(name.encode(), None, ctypes.byref(size), None, 0) == 0 else ctypes.get_errno()",
    "parent = os.getppid()",
    "buffer = ctypes.create_string_buffer(4096)",
    "print(json.dumps({",
    "    'parentArguments': sysctl(1, 49, parent), 'parentProcess': sysctl(1, 14, 1, parent), 'allProcesses': sysctl(1, 14, 0),",
    "    'listPids': libproc.proc_listallpids(None, 0) > 0, 'parentPath': libproc.proc_pidpath(parent, buffer, 4096) > 0,",
    "    'initPath': libproc.proc_pidpath(1, buffer, 4096) > 0, 'parentInfo': libproc.proc_pidinfo(parent, 3, 0, buffer, 4096) > 0,",
    "    'ownPath': libproc.proc_pidpath(os.getpid(), buffer, 4096) > 0, 'hostname': named('kern.hostname'), 'cpus': named('hw.ncpu'),",
    "}))",
  ].join("\n");
  expect(JSON.parse((await runInPdfJail(repo, "python3", ["-I", "-c", probe], scratch)).stdout)).toEqual({
    parentArguments: 1, parentProcess: 1, allProcesses: 1, listPids: false, parentPath: false, initPath: false, parentInfo: false, ownPath: true, hostname: 1, cpus: 1,
  });
});

onMac("limits the jail to one regular output file no larger than the text limit", async () => {
  const outside = path.join(scratch, "outside.txt");
  await fs.writeFile(outside, "outside");
  const probe = [
    "import json, os, resource, sys",
    `out, target, limit = sys.argv[1], os.path.join(sys.argv[1], ${JSON.stringify(PDF_TEXT_FILE)}), ${PDF_LIMITS.outputBytes}`,
    "result = {'limit': list(resource.getrlimit(resource.RLIMIT_FSIZE))}",
    "def attempt(name, action):",
    "    try:",
    "        action()",
    "        result[name] = 'allowed'",
    "    except OSError as error:",
    "        result[name] = error.errno",
    "def oversized():",
    "    with open(target, 'wb') as handle:",
    "        handle.write(b'x' * (limit + 1))",
    "def sparse():",
    "    with open(target, 'r+b') as handle:",
    "        handle.truncate(1 << 40)",
    "attempt('oversized', oversized)",
    "result['size'] = os.stat(target).st_size",
    "attempt('sparse', sparse)",
    "attempt('second', lambda: open(os.path.join(out, 'second.txt'), 'w').write('x'))",
    "attempt('folder', lambda: os.mkdir(os.path.join(out, 'folder')))",
    "attempt('rename', lambda: os.rename(target, os.path.join(out, 'moved.json')))",
    "os.unlink(target)",
    "attempt('symlink', lambda: os.symlink('/dev/zero', target))",
    "attempt('fifo', lambda: os.mkfifo(target))",
    `attempt('hardlink', lambda: os.link(${JSON.stringify(outside)}, target))`,
    "print(json.dumps(result))",
  ].join("\n");
  const output = path.join(scratch, "out");
  await fs.mkdir(output);
  const result = JSON.parse((await runInPdfJail(repo, "python3", ["-I", "-c", probe, output], output)).stdout);
  expect(result).toEqual({
    limit: [PDF_LIMITS.outputBytes, PDF_LIMITS.outputBytes], oversized: 27, size: PDF_LIMITS.outputBytes, sparse: 27, second: 1, folder: 1, rename: 1, symlink: 1, fifo: 1, hardlink: 1,
  });
  expect(await fs.readdir(output)).toEqual([]);
});

onMac.each([
  ["a symbolic link to a secret file", (file: string) => `os.symlink(${JSON.stringify(file)}, out)`],
  ["a FIFO", () => "os.mkfifo(out)"],
  ["a symbolic link to /dev/zero", () => "os.symlink('/dev/zero', out)"],
  ["a hard link to a secret file", (file: string) => `os.link(${JSON.stringify(file)}, out)`],
])("never follows or blocks on %s made by the jailed reader", async (_case, make) => {
  const file = path.join(scratch, "secret.json");
  await fs.writeFile(file, JSON.stringify({ pages: [secret], pageCount: 1 }));
  const root = await fakeReader(make(file));
  const output = path.join(scratch, "out");
  await fs.mkdir(output);
  const start = performance.now();
  const failure = await extractPdfText(root, await samplePdf(), output).then(() => null, (error: unknown) => error);
  expect(failure).toBeInstanceOf(PdfJailError);
  expect(JSON.stringify({ message: (failure as Error).message, ...(failure as object) })).not.toContain(secret);
  expect(performance.now() - start).toBeLessThan(10_000);
}, 20_000);

onMac("keeps jailed stdout, stderr and output text out of every rejection, outcome and tool message", async () => {
  const record = { title: "A paper", authors: [{ family: "Example" }], doi: null };
  for (const [body, kind] of [
    [`sys.stderr.write(${JSON.stringify(`LEAKED ${secret}
`)})\nprint(${JSON.stringify(`LEAKED ${secret}`)})\nraise SystemExit(1)`, "unreadable"],
    [`open(out, "w").write(${JSON.stringify(`LEAKED ${secret}`)})`, "unreadable"],
    [`open(out, "w").write(${JSON.stringify(JSON.stringify({ pages: [`LEAKED ${secret}`], activeContent: false, embeddedFile: false }))})`, "different-paper"],
    [`print(${JSON.stringify(secret)})\nraise SystemExit(3)`, "encrypted"],
  ]) {
    const root = await fakeReader(body);
    const result = await validatePdf(await samplePdf(), record, { root, quarantineRoot: scratch });
    expect(result).toEqual({ ok: false, reason: kind === "different-paper" ? { kind, printedDoi: null } : { kind } });
    expect(JSON.stringify(result)).not.toContain(secret);
  }
  const root = await fakeReader(`sys.stderr.write(${JSON.stringify(secret)})\nraise SystemExit(1)`);
  execFileSync("git", ["init", "-q"], { cwd: root });
  await acquireLock(root, { runId: "leak-run", sectionId: "intro" });
  try {
    const rung = { id: "open-http" as const, async attempt(_ref: unknown, quarantine: string) {
      const target = path.join(quarantine, "download.pdf");
      await fs.writeFile(target, paperAPdf());
      return { kind: "file" as const, file: target };
    } };
    const outcome = await getPdf({ kind: "doi", doi: "10.1000/example" }, "example2012paper", record, { root, runId: "leak-run", signal: new AbortController().signal, quarantineRoot: scratch, onWrite: vi.fn() }, [rung]);
    expect(outcome).toEqual({ status: "refused", reason: "The jailed PDF reader could not read the file." });
    const text = formatAdd({ status: "added", key: citeKey("example2012paper")! }, outcome);
    expect(text).toBe("Added with key example2012paper. Cite it as \\cite{example2012paper}\nPDF refused: The jailed PDF reader could not read the file.");
  } finally { await releaseLock(root, "leak-run"); }
}, 60_000);

onMac.each([
  [1, "unreadable"],
  [3, "encrypted"],
  [4, "too-large"],
  [5, "unreadable"],
])("maps reader exit code %i to exactly %s", async (code, kind) => {
  const root = await fakeReader(`raise SystemExit(${code})`);
  expect(await validatePdf(await samplePdf(), { title: "A paper", authors: [{ family: "Example" }], doi: null }, { root, quarantineRoot: scratch })).toEqual({ ok: false, reason: { kind } });
}, 60_000);

onMac("refuses an encrypted PDF through the real reader as encrypted", async () => {
  const reader = await warmReader(await readerCopy(repo), { offline: true, cwd: repo, env: readerEnv(process.env) });
  const plain = path.join(scratch, "plain.pdf");
  await fs.writeFile(plain, paperBPdf());
  const file = path.join(scratch, "encrypted.pdf");
  const encrypt = "import pymupdf, sys\nwith pymupdf.open(sys.argv[1]) as d:\n    d.save(sys.argv[2], encryption=pymupdf.PDF_ENCRYPT_AES_256, user_pw='user', owner_pw='owner')";
  execFileSync(reader, ["-I", "-c", encrypt, plain, file]);
  const entries = parseLibrary(FIXTURE_LIBRARY_BIB).entries;
  expect(await validatePdf(file, recordForPdf(entries.find((entry) => entry.key === PAPER_B_KEY)!), { root: repo })).toEqual({ ok: false, reason: { kind: "encrypted" } });
}, 120_000);

onMac.each([
  ["its text file past the file-size limit", "import signal\nsignal.signal(signal.SIGXFSZ, signal.SIG_DFL)\nopen(out, 'w').write('x' * (3 * 1024 * 1024))"],
  ["its text file past the file-size limit and exits like text.py", "import errno\ntry:\n    open(out, 'w').write('x' * (3 * 1024 * 1024))\nexcept OSError as error:\n    raise SystemExit(4 if error.errno == errno.EFBIG else 1)"],
  ["standard output past the buffer limit", "sys.stdout.write('x' * (3 * 1024 * 1024))\nsys.stdout.flush()"],
])("refuses a reader that writes %s as too large", async (_case, body) => {
  const root = await fakeReader(body);
  expect(await validatePdf(await samplePdf(), { title: "A paper", authors: [{ family: "Example" }], doi: null }, { root, quarantineRoot: scratch })).toEqual({ ok: false, reason: { kind: "too-large" } });
}, 60_000);

onMac("stops a spinning reader at its CPU limit long before the wall-clock limit", async () => {
  const start = performance.now();
  await expect(runInPdfJail(repo, "python3", ["-I", "-c", "while True: pass"], scratch, undefined, 120_000, PDF_LIMITS.memoryBytes, 1)).rejects.toMatchObject({ failure: "timed-out" });
  expect(performance.now() - start).toBeLessThan(100_000);
}, 150_000);

async function interpreterCacheProbe() {
  isolateCaches();
  const interpreter = execFileSync("python3", ["-I", "-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
  const root = path.join(scratch, "root");
  const scripts = path.join(root, ".agents/skills/read-paper/scripts");
  const bin = path.join(scratch, "bin");
  const link = path.join(bin, "reader-python");
  const calls = path.join(scratch, "runtime-queries");
  const first = path.join(bin, "first-python");
  const second = path.join(bin, "second-python");
  await Promise.all([scripts, bin].map((folder) => fs.mkdir(folder, { recursive: true })));
  await fs.writeFile(path.join(scripts, "text.py"), "");
  await fs.writeFile(path.join(bin, "uv"), `#!${interpreter}\nprint(${JSON.stringify(link)})\n`, { mode: 0o700 });
  for (const target of [first, second]) {
    await fs.writeFile(target, [
      `#!${interpreter}`,
      "import os, sys",
      `with open(${JSON.stringify(calls)}, 'a') as log: log.write(${JSON.stringify(path.basename(target) + "\n")})`,
      `os.execv(${JSON.stringify(interpreter)}, [${JSON.stringify(interpreter)}, *sys.argv[1:]])`,
    ].join("\n"), { mode: 0o700 });
  }
  await fs.symlink(first, link);
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  return {
    first, second, link,
    run: async () => (await runInPdfJail(root, "python3", ["-I", "-c", "print('jailed')"], scratch)).stdout.trim(),
    queries: async () => (await fs.readFile(calls, "utf8")).trim().split("\n"),
  };
}

onMac("reuses the validated runtime query across two jailed calls", async () => {
  const probe = await interpreterCacheProbe();
  expect(await probe.run()).toBe("jailed");
  expect(await probe.run()).toBe("jailed");
  expect(await probe.queries()).toEqual(["first-python"]);
}, 60_000);

onMac("queries a retargeted interpreter even while the old target still exists", async () => {
  const probe = await interpreterCacheProbe();
  expect(await probe.run()).toBe("jailed");
  await fs.symlink(probe.second, `${probe.link}.next`);
  await fs.rename(`${probe.link}.next`, probe.link);
  expect((await fs.stat(probe.first)).isFile()).toBe(true);
  expect(await probe.run()).toBe("jailed");
  expect(await probe.queries()).toEqual(["first-python", "second-python"]);
}, 60_000);

onMac("queries the runtime again when pyvenv.cfg is rebuilt at the interpreter path", async () => {
  const probe = await interpreterCacheProbe();
  const cfg = path.join(scratch, "pyvenv.cfg");
  await fs.writeFile(cfg, "include-system-site-packages = false\n");
  expect(await probe.run()).toBe("jailed");
  await fs.writeFile(`${cfg}.next`, "include-system-site-packages = true\n");
  await fs.rename(`${cfg}.next`, cfg);
  expect(await probe.run()).toBe("jailed");
  expect(await probe.queries()).toEqual(["first-python", "first-python"]);
}, 60_000);

onMac("warms the reader again once when its cached interpreter disappears", async () => {
  const interpreter = execFileSync("python3", ["-I", "-c", "import sys; print(sys.executable)"], { encoding: "utf8" }).trim();
  const bin = path.join(scratch, "bin");
  const link = path.join(scratch, "reader-python");
  const calls = path.join(scratch, "warm-calls");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "uv"), [
    `#!${interpreter}`,
    "import os, sys",
    `open(${JSON.stringify(calls)}, "a").write(" ".join(sys.argv[1:4]) + "\\n")`,
    `if not os.path.lexists(${JSON.stringify(link)}):`,
    `    os.symlink(${JSON.stringify(interpreter)}, ${JSON.stringify(link)})`,
    `print(${JSON.stringify(link)})`,
  ].join("\n"), { mode: 0o700 });
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-rewarm-test-"));
  await fs.mkdir(path.join(root, ".agents/skills/read-paper/scripts"), { recursive: true });
  await fs.writeFile(path.join(root, ".agents/skills/read-paper/scripts/text.py"), "");
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  isolateCaches();
  try {
    expect((await runInPdfJail(root, "python3", ["-I", "-c", "print('first')"], scratch)).stdout.trim()).toBe("first");
    await fs.rm(link);
    expect((await runInPdfJail(root, "python3", ["-I", "-c", "print('second')"], scratch)).stdout.trim()).toBe("second");
    expect((await fs.readFile(calls, "utf8")).trim().split("\n")).toEqual(["run --offline --no-project", "run --offline --no-project"]);
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 60_000);

onMac("refuses with a fixed reason and no download when the reader is not installed", async () => {
  const home = path.join(scratch, "home");
  await fs.mkdir(home);
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-not-installed-test-"));
  await fs.mkdir(path.join(root, ".agents/skills/read-paper/scripts"), { recursive: true });
  await fs.copyFile(bundledReadPaperFile("scripts/text.py"), path.join(root, ".agents/skills/read-paper/scripts/text.py"));
  vi.stubEnv("HOME", home);
  vi.stubEnv("XDG_CACHE_HOME", undefined);
  vi.stubEnv("UV_CACHE_DIR", undefined);
  try {
    expect(await validatePdf(await samplePdf(), { title: "A paper", authors: [{ family: "Example" }], doi: null }, { root, quarantineRoot: scratch })).toEqual({ ok: false, reason: { kind: "not-installed" } });
    expect(await fs.readdir(path.join(home, ".cache/uv")).catch(() => [])).not.toContain("wheels-v5");
  } finally {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
  }
}, 120_000);

onMac("shares one uv environment between symbolic-link checkouts of one reader", async () => {
  const root = await fakeReader("pass");
  const prefixes: string[] = [];
  for (const name of ["first", "second"]) {
    const link = path.join(scratch, name);
    await fs.mkdir(link);
    await fs.symlink(path.join(root, ".agents"), path.join(link, ".agents"));
    prefixes.push((await runInPdfJail(link, "python3", ["-I", "-c", "import sys; print(sys.prefix)"], scratch)).stdout.trim());
  }
  expect(prefixes[0]).toBe(prefixes[1]);
});

it("reads jail output only from a regular, unlinked file within the size limit", async () => {
  const file = path.join(scratch, PDF_TEXT_FILE);
  const outside = path.join(scratch, "secret.txt");
  await fs.writeFile(outside, secret);
  await fs.writeFile(file, '{"pages":[],"pageCount":1}');
  await expect(readJailOutput(file)).resolves.toBe('{"pages":[],"pageCount":1}');
  await fs.link(file, path.join(scratch, "second-name.json"));
  await expect(readJailOutput(file)).rejects.toMatchObject({ failure: "refused" });
  await fs.rm(path.join(scratch, "second-name.json"));
  const aborted = new AbortController();
  aborted.abort();
  await expect(readJailOutput(file, aborted.signal)).rejects.toThrow();
  await fs.rm(file);
  await expect(readJailOutput(file)).rejects.toMatchObject({ failure: "unreadable" });
  for (const target of [outside, "/dev/zero"]) {
    await fs.symlink(target, file);
    const failure = await readJailOutput(file).then(() => null, (error: unknown) => error);
    expect(failure).toMatchObject({ failure: "refused" });
    expect(JSON.stringify({ message: (failure as Error).message })).not.toContain(secret);
    await fs.rm(file);
  }
  execFileSync("mkfifo", [file]);
  const start = performance.now();
  await expect(readJailOutput(file)).rejects.toMatchObject({ failure: "refused" });
  expect(performance.now() - start).toBeLessThan(2000);
  await fs.rm(file);
  const handle = await fs.open(file, "w");
  await handle.truncate(PDF_LIMITS.outputBytes + 1);
  await handle.close();
  await expect(readJailOutput(file)).rejects.toMatchObject({ failure: "too-large" });
});
