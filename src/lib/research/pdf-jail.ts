import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { appRoot } from "@/lib/app-root";
import { readProcessRssBytes } from "@/lib/process-rss";
import { ReaderError, readerCopy, readerEnv, warmReader } from "./pdf-reader";

export const PDF_LIMITS = { cpuSeconds: 20, memoryBytes: 768 * 1024 * 1024, memoryPollMs: 20, wallMs: 30_000, killSeconds: 60, outputBytes: 2 * 1024 * 1024 } as const;
export const PDF_TEXT_FILE = "text.json";
const exec = promisify(execFile);
const EXIT = { encrypted: 3, tooLarge: 4 } as const;

export type PdfJailFailure = "unreadable" | "encrypted" | "too-large" | "timed-out" | "not-installed" | "refused";
const MESSAGES = {
  unreadable: "The jailed PDF reader could not read the file.",
  encrypted: "The PDF is encrypted.",
  memory: "PDF extraction exceeded its resident-memory limit.",
  output: "PDF text exceeds the validation limit.",
  "timed-out": "PDF extraction exceeded its time limit.",
  monitor: "PDF extraction stopped because resident memory could not be measured.",
  "not-file": "The jailed PDF reader's output is not a regular file.",
  setup: "The PDF jail could not start.",
  "not-installed": "The PDF reader is not installed. Ask the author to run make pdf-reader once.",
  "reader-copy": "The PDF reader's cached copy could not be trusted.",
} as const;
const FAILURE_OF: Record<keyof typeof MESSAGES, PdfJailFailure> = {
  unreadable: "unreadable", encrypted: "encrypted", memory: "too-large", output: "too-large", "timed-out": "timed-out", monitor: "refused", "not-file": "refused", setup: "refused",
  "not-installed": "not-installed", "reader-copy": "refused",
};

// Messages are fixed so that nothing the jailed process prints can reach the agent, the author or a log.
export class PdfJailError extends Error {
  readonly failure: PdfJailFailure;
  constructor(cause: keyof typeof MESSAGES, readonly exitCode: number | null = null) {
    super(MESSAGES[cause]);
    this.name = "PdfJailError";
    this.failure = FAILURE_OF[cause];
  }
}

export function pdfProcessEnv(home: string): NodeJS.ProcessEnv {
  return { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: home, LANG: "en_US.UTF-8", PYTHONDONTWRITEBYTECODE: "1", NODE_ENV: process.env.NODE_ENV };
}

async function executablePaths(file: string): Promise<string[]> {
  const paths = [file];
  for (let count = 0; count < 8 && (await fs.lstat(file)).isSymbolicLink(); count++) {
    file = path.resolve(path.dirname(file), await fs.readlink(file));
    paths.push(file);
  }
  paths.push(await fs.realpath(file));
  const resolvedFolders = await Promise.all(paths.map(async (entry) => path.join(await fs.realpath(path.dirname(entry)), path.basename(entry))));
  return [...paths, ...resolvedFolders];
}

const runtimeSchema = z.object({ prefixes: z.array(z.string()), executable: z.string(), framework: z.string() });
type PythonRuntime = z.infer<typeof runtimeSchema>;
interface WarmedPython { python: string; identity: string; runtime: PythonRuntime }
const warmed = new Map<string, WarmedPython>();
const RUNTIME_QUERY = "import json,sys,sysconfig; print(json.dumps({'prefixes':[sys.prefix,sys.base_prefix],'executable':sys.executable,'framework':sysconfig.get_config_var('PYTHONFRAMEWORK') or ''}))";
const FRAMEWORK_APP = "Resources/Python.app/Contents/MacOS/Python";

async function interpreterIdentity(python: string): Promise<string> {
  const realPython = await fs.realpath(python);
  const configs = new Set([
    path.join(path.dirname(path.dirname(python)), "pyvenv.cfg"),
    path.join(path.dirname(realPython), "..", "pyvenv.cfg"),
  ]);
  const entries = await Promise.all([fs.stat(realPython), ...[...configs].map((file) => fs.stat(file).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return null;
    throw error;
  }))]);
  return JSON.stringify([realPython, ...entries.map((entry) => entry ? `${entry.dev}:${entry.ino}:${entry.mtimeMs}:${entry.size}` : "none")]);
}

// A framework build, such as Homebrew's, keeps its library in the version folder beside lib, and its bin/python3 replaces itself with the Python.app interpreter there.
// A link that leaves the resolved prefix, or a framework name that is not a plain file name, would put an unrelated file in the profile.
export async function frameworkFiles(basePrefix: string, framework: string): Promise<{ library: string[]; app: string[] }> {
  if (!framework || path.basename(framework) !== framework) return { library: [], app: [] };
  const prefix = await fs.realpath(basePrefix).catch(() => null);
  const inside = async (name: string): Promise<string[]> => {
    if (!prefix) return [];
    try {
      const file = await fs.realpath(path.join(prefix, name));
      return file.startsWith(prefix + path.sep) && (await fs.stat(file)).isFile() ? [file] : [];
    } catch { return []; }
  };
  return { library: await inside(framework), app: await inside(FRAMEWORK_APP) };
}

async function jailProfile(root: string, programs: string[], runtime: PythonRuntime, args: string[], directory: string, output: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const framework = await frameworkFiles(runtime.prefixes[1], runtime.framework);
  const executables = [...new Set((await Promise.all([runtime.executable, ...programs, ...framework.app].map(executablePaths))).flat())];
  const launcher = await fs.realpath(path.join(appRoot(), "scripts/pdf-jail.py"));
  const files = [...executables, ...framework.library, launcher, "/dev/null", "/dev/random", "/dev/urandom"];
  for (const prefix of runtime.prefixes) {
    try { files.push(await fs.realpath(path.join(prefix, "pyvenv.cfg"))); } catch {}
  }
  const jailArgs = await Promise.all(args.map(async (arg) => {
    try {
      const file = await fs.realpath(path.resolve(directory, arg));
      if (!(await fs.stat(file)).isFile()) return arg;
      files.push(file);
      return file;
    } catch { return arg; }
  }));
  const libraries = ["/System/Library", "/usr/lib", ...await Promise.all(runtime.prefixes.map((prefix) => fs.realpath(path.join(prefix, "lib"))))];
  const folders = [directory, path.resolve(output)];
  const writable = folders.map((folder) => path.join(folder, PDF_TEXT_FILE));
  const literal = (file: string) => `(literal ${JSON.stringify(file)})`;
  const subpath = (file: string) => `(subpath ${JSON.stringify(file)})`;
  const ancestors = (file: string) => `(path-ancestors ${JSON.stringify(file)})`;
  const unique = (values: string[]) => [...new Set(values)];
  const profile = [
    "(version 1)",
    "(deny default)",
    '(import "dyld-support.sb")',
    `(allow process-exec ${executables.map(literal).join(" ")})`,
    `(allow file-read* file-map-executable ${[...unique(files).map(literal), ...unique(libraries).map(subpath)].join(" ")})`,
    `(allow file-read-metadata file-test-existence ${unique([...files, ...libraries, ...folders]).map(ancestors).join(" ")})`,
    `(allow file-read* ${unique(folders).map(subpath).join(" ")})`,
    `(allow file-write* ${unique(writable).map((file) => `(require-all ${literal(file)} (vnode-type REGULAR-FILE))`).join(" ")})`,
    "(deny process-info*)",
    "(allow process-info* (target self))",
    "(deny sysctl*)",
  ].join("\n");
  return { profile, interpreter: runtime.executable, launcher, jailArgs };
}

function requireMac(): void {
  if (process.platform !== "darwin") throw new Error("PDF validation needs the macOS sandbox-exec jail.");
}

export async function runInPdfJail(
  root: string, command: string, args: string[], output: string, signal?: AbortSignal,
  timeout: number = PDF_LIMITS.wallMs, memoryBytes: number = PDF_LIMITS.memoryBytes, cpuSeconds: number = PDF_LIMITS.cpuSeconds, killSeconds: number = PDF_LIMITS.killSeconds,
) {
  requireMac();
  signal?.throwIfAborted();
  return runWithReader(await trustedReader(root, signal), root, command, args, output, signal, timeout, memoryBytes, cpuSeconds, killSeconds);
}

async function runWithReader(
  script: string, root: string, command: string, args: string[], output: string, signal: AbortSignal | undefined,
  timeout: number, memoryBytes: number, cpuSeconds: number, killSeconds: number,
) {
  signal?.throwIfAborted();
  const directory = await fs.realpath(output);
  if (command !== "python3" && !path.isAbsolute(command)) throw new Error("A jailed command must be python3 or an absolute path.");
  const profileFor = async () => {
    const { python, runtime } = await warmPython(script, root, directory, signal);
    return jailProfile(root, command === "python3" ? [python] : [python, command], runtime, args, directory, output, signal);
  };
  // uv cache clean removes the cached interpreter, so a vanished path is warmed once more.
  const { profile, interpreter, launcher, jailArgs } = await profileFor().catch((error: NodeJS.ErrnoException) => {
    if (error.code !== "ENOENT") throw error;
    warmed.delete(script);
    return profileFor();
  });
  const limits = [String(cpuSeconds), String(PDF_LIMITS.outputBytes), String(killSeconds)];
  const pending = exec("/usr/bin/sandbox-exec", ["-p", profile, interpreter, "-I", "-B", launcher, ...limits, command === "python3" ? interpreter : command, ...jailArgs], {
    cwd: directory, signal, timeout, killSignal: "SIGKILL", maxBuffer: PDF_LIMITS.outputBytes, env: pdfProcessEnv(directory),
  });
  let memoryExceeded = false;
  let monitorFailed = false;
  let failedSamples = 0;
  let checking: Promise<void> | undefined;
  const finished = () => pending.child.killed || pending.child.exitCode !== null || pending.child.signalCode !== null;
  const failSample = () => {
    if (finished() || ++failedSamples < 3) return;
    monitorFailed = true;
    pending.child.kill("SIGKILL");
  };
  // Darwin rejects finite memory rlimits; reserve half the ceiling for growth between RSS samples.
  const threshold = memoryBytes / 2;
  const monitor = setInterval(() => {
    if (checking || !pending.child.pid || finished()) return;
    checking = (async () => {
      try {
        const resident = await readProcessRssBytes(pending.child.pid!, { signal, env: pdfProcessEnv(directory) });
        if (resident === null || finished()) return;
        failedSamples = 0;
        if (resident > threshold) { memoryExceeded = true; pending.child.kill("SIGKILL"); }
      } catch { failSample(); }
    })().finally(() => { checking = undefined; });
  }, PDF_LIMITS.memoryPollMs);
  try { return { stdout: (await pending).stdout }; }
  catch (error) {
    signal?.throwIfAborted();
    if (memoryExceeded) throw new PdfJailError("memory");
    if (monitorFailed) throw new PdfJailError("monitor");
    const failure = error as { code?: number | string; killed?: boolean; signal?: string | null };
    if (failure.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" || failure.signal === "SIGXFSZ") throw new PdfJailError("output");
    if (failure.killed || failure.signal === "SIGXCPU" || failure.signal === "SIGALRM") throw new PdfJailError("timed-out");
    throw new PdfJailError("unreadable", typeof failure.code === "number" ? failure.code : null);
  } finally { clearInterval(monitor); await checking; }
}

async function trustedReader(root: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  try { return await readerCopy(root); }
  catch (error) {
    if (!(error instanceof ReaderError)) throw error;
    throw new PdfJailError(error.reason === "copy-unsafe" ? "reader-copy" : "setup");
  }
}

async function warmPython(script: string, root: string, directory: string, signal?: AbortSignal): Promise<WarmedPython> {
  signal?.throwIfAborted();
  const cached = warmed.get(script);
  if (cached && cached.identity === await interpreterIdentity(cached.python)) return cached;
  warmed.delete(script);
  const python = await warmReader(script, { offline: true, cwd: root, env: readerEnv(pdfProcessEnv(os.homedir())), signal })
    .catch((error) => { throw error instanceof ReaderError ? new PdfJailError("not-installed") : error; });
  const identity = await interpreterIdentity(python);
  const { stdout } = await exec(python, ["-I", "-B", "-c", RUNTIME_QUERY], { signal, timeout: 10_000, env: pdfProcessEnv(directory) });
  const entry = { python, identity, runtime: runtimeSchema.parse(JSON.parse(stdout)) };
  warmed.set(script, entry);
  return entry;
}

const textSchema = z.object({ pages: z.array(z.string().max(PDF_LIMITS.outputBytes)).max(2), activeContent: z.boolean(), embeddedFile: z.boolean() });
const pagesSchema = z.object({ pages: z.array(z.string().max(PDF_LIMITS.outputBytes)), pageCount: z.number().int().positive() })
  .refine((text) => text.pages.length === text.pageCount, "The PDF reader returned a page count that differs from its pages.");

export type PdfText = z.infer<typeof textSchema>;
export type PdfPageText = z.infer<typeof pagesSchema>;

export async function readJailOutput(file: string, signal?: AbortSignal): Promise<string> {
  signal?.throwIfAborted();
  const entry = await fs.lstat(file).catch(() => { throw new PdfJailError("unreadable"); });
  if (!entry.isFile() || entry.nlink !== 1) throw new PdfJailError("not-file");
  if (entry.size > PDF_LIMITS.outputBytes) throw new PdfJailError("output");
  const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK).catch(() => { throw new PdfJailError("not-file"); });
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.nlink !== 1 || opened.ino !== entry.ino || opened.dev !== entry.dev) throw new PdfJailError("not-file");
    if (opened.size > PDF_LIMITS.outputBytes) throw new PdfJailError("output");
    const chunks: Buffer[] = [];
    let total = 0;
    for (;;) {
      signal?.throwIfAborted();
      const { bytesRead, buffer } = await handle.read(Buffer.alloc(64 * 1024), 0, 64 * 1024, null);
      if (bytesRead === 0) break;
      total += bytesRead;
      if (total > PDF_LIMITS.outputBytes) throw new PdfJailError("output");
      chunks.push(buffer.subarray(0, bytesRead));
    }
    return Buffer.concat(chunks).toString("utf8");
  } finally { await handle.close(); }
}

async function extractText<T>(root: string, file: string, output: string, args: readonly string[], schema: z.ZodType<T>, signal?: AbortSignal): Promise<T> {
  try {
    requireMac();
    const copy = await trustedReader(root, signal);
    await runWithReader(copy, root, "python3", ["-I", "-B", copy, ...args, file, output], output, signal, PDF_LIMITS.wallMs, PDF_LIMITS.memoryBytes, PDF_LIMITS.cpuSeconds, PDF_LIMITS.killSeconds);
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof PdfJailError)) throw new PdfJailError("setup");
    if (error.exitCode === EXIT.encrypted) throw new PdfJailError("encrypted");
    if (error.exitCode === EXIT.tooLarge) throw new PdfJailError("output");
    throw error;
  }
  const text = await readJailOutput(path.join(output, PDF_TEXT_FILE), signal);
  let parsed: unknown;
  try { parsed = JSON.parse(text); } catch { throw new PdfJailError("unreadable"); }
  const result = schema.safeParse(parsed);
  if (!result.success) throw new PdfJailError("unreadable");
  return result.data;
}

export function extractPdfText(root: string, file: string, output: string, signal?: AbortSignal): Promise<PdfText> {
  return extractText(root, file, output, [], textSchema, signal);
}

/** Every page in the PDF's content-stream order, which keeps the columns of a two-column paper apart. */
export function extractReadingPages(root: string, file: string, output: string, signal?: AbortSignal): Promise<PdfPageText> {
  return extractText(root, file, output, ["--pages"], pagesSchema, signal);
}
