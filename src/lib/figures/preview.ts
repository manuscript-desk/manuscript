import { asStorage, type StorageInput } from "../workspace/index.ts";
import { execFile, spawn, type ChildProcessByStdio } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, type Stats } from "node:fs";
import fs, { type FileHandle } from "node:fs/promises";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { promisify } from "node:util";
import { appRoot } from "@/lib/app-root";
import { readProcessRssBytes } from "@/lib/process-rss";
import { pdfThumbPath, pdfThumbSourceHash } from "../../../mac/pdfthumb";

export const PDF_PREVIEW_LIMITS = {
  inputBytes: 16 * 1024 * 1024,
  capMB: 384,
  wallS: 12,
  parentKillMs: 15_000,
  parentRssBytes: 512 * 1024 * 1024,
  stdoutBytes: 4 * 1024 * 1024,
  px: 1536,
  queue: 64,
} as const;

const LIMITS = PDF_PREVIEW_LIMITS;
const COOLDOWN_MS = 60_000;
const MAX_CACHE_AGE = 30 * 24 * 60 * 60 * 1000;
const MAX_CACHE_BYTES = 256 * 1024 * 1024;
const NO_ENV = {} as NodeJS.ProcessEnv;
// __CF_USER_TEXT_ENCODING stops CoreFoundation's __CFInitialize from calling getpwuid_r -> notify_register_check -> bootstrap_look_up2.
// OS_ACTIVITY_MODE=disable suppresses libsystem_trace activity streaming noise inside the sandboxed helper.
export function pdfThumbHelperEnv(): NodeJS.ProcessEnv {
  const uid = process.getuid?.() ?? 0;
  return {
    __CF_USER_TEXT_ENCODING: `0x${uid.toString(16)}:0x08000100:0`,
    OS_ACTIVITY_MODE: "disable",
  } as unknown as NodeJS.ProcessEnv;
}
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;
const PERMANENT = ["too-large", "unreadable", "encrypted", "no-page", "bad-box", "render", "memory", "timeout", "signal", "stdout-overflow", "bad-png"] as const;
type Failure = typeof PERMANENT[number];
type Rendered = { status: "rendered"; png: Buffer };
type Failed = { status: "failed"; reason: Failure };
type Unavailable = { status: "unavailable"; reason?: "missing" | "cooldown" | "failed" | "stopped"; retryAfterSeconds?: number };
type RunDetail = { exitCode: number | null; signal: NodeJS.Signals | null };
type RunOutcome = Rendered | (Failed & RunDetail) | (Unavailable & RunDetail);
export type PdfPreviewResult = { status: "ok"; png: Buffer; etag: string } | Failed | Unavailable | { status: "not-found" } | { status: "busy" };
type Child = ChildProcessByStdio<Writable, Readable, null>;
const unavailable = { status: "unavailable" } as const;
const notFound = { status: "not-found" } as const;
const failed = (reason: Failure): Failed => ({ status: "failed", reason });
const sha = () => createHash("sha256");

type Spawner = (command: string, argv: string[], options: {
  env: NodeJS.ProcessEnv; cwd: string; stdio: ["pipe", "pipe", "ignore"]; detached: false;
}) => Child;

interface Options {
  root: StorageInput;
  appDir?: string;
  platform?: NodeJS.Platform;
  spawner?: Spawner;
  readRss?: (pid: number) => Promise<number | null>;
  helperPath?: string;
  previewVersion?: string;
  macOsBuildString?: string;
}

export interface PdfPreviewService {
  get(file: string, signal?: AbortSignal): Promise<PdfPreviewResult>;
  prune(): Promise<void>;
  shutdown(): void;
}

function ancestorDirs(filePath: string): string[] {
  const dirs: string[] = [];
  let current = path.dirname(filePath);
  while (current && !dirs.includes(current)) {
    dirs.push(current);
    const parent = path.dirname(current);
    if (parent === current) break;
    current = parent;
  }
  return dirs;
}

export function pdfThumbJailProfile(helperRealPath: string): string {
  const helper = JSON.stringify(helperRealPath);
  // Allow stat metadata on each literal ancestor so dyld can resolve helpers stored under /private/tmp or nested worktrees.
  // (with no-report) keeps every default denial (EPERM) intact while stopping Sandbox.kext/sandboxd from synchronously stalling launchd's bootstrap_look_up2 error reply on cold runs.
  const metadata = ancestorDirs(helperRealPath).map((dir) => `(literal ${JSON.stringify(dir)})`).join(" ");
  return [
    "(version 1)",
    "(deny default (with no-report))",
    '(import "dyld-support.sb")',
    `(allow process-exec (literal ${helper}))`,
    `(allow file-read* (literal ${helper}) (subpath "/System/Library") (subpath "/usr/lib"))`,
    `(allow file-read-metadata ${metadata})`,
    "(allow sysctl-read)",
    "(deny network*)",
  ].join("\n");
}

export function isValidPreviewPng(bytes: Uint8Array, maxPx: number = LIMITS.px): boolean {
  if (bytes.length < 33 || ![137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return false;
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (header.getUint32(8) !== 13 || header.getUint32(12) !== 0x49484452) return false;
  const width = header.getUint32(16);
  const height = header.getUint32(20);
  return width > 0 && width <= maxPx && height > 0 && height <= maxPx;
}

export function isPdfPreviewPath(file: string): boolean {
  return path.posix.extname(file).toLowerCase() === ".pdf" &&
    !path.posix.isAbsolute(file) && !path.win32.isAbsolute(file) &&
    file.split("/").every((part) => part !== "" && part !== "." && part !== ".." && !/[\\\0]/.test(part));
}

async function openFigure(root: string, file: string): Promise<FileHandle> {
  let current = await fs.realpath(path.join(root, "figures"));
  const parts = file.split("/");
  for (const part of parts.slice(0, -1)) {
    current = path.join(current, part);
    if (!(await fs.lstat(current)).isDirectory()) throw new Error("Not a figure directory.");
  }
  const target = path.join(current, parts.at(-1)!);
  const entry = await fs.lstat(target);
  if (!entry.isFile()) throw new Error("Not a figure file.");
  const handle = await fs.open(target, OPEN_FLAGS);
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || entry.dev !== opened.dev || entry.ino !== opened.ino || await fs.realpath(target) !== target) {
      throw new Error("Figure path changed.");
    }
    return handle;
  } catch (error) {
    await handle.close();
    throw error;
  }
}

async function trustedHelper(file: string, expected?: string): Promise<{ helper: string; identity: string } | null> {
  try {
    const folder = path.dirname(file);
    const uid = process.getuid?.();
    const [directory, binary, real, entries] = await Promise.all([fs.lstat(folder), fs.lstat(file), fs.realpath(file), fs.readdir(folder)]);
    if (!directory.isDirectory() || directory.uid !== uid || (directory.mode & 0o077) !== 0 ||
        !binary.isFile() || binary.uid !== uid || (binary.mode & 0o022) !== 0 || (binary.mode & 0o100) === 0 ||
        entries.length !== 1 || entries[0] !== path.basename(file) || (expected !== undefined && real !== expected)) return null;
    return { helper: real, identity: fingerprint(binary) };
  } catch { return null; }
}

const fingerprint = (stat: Stats) => [stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs].join(":");
type FigureKey = { key: string; fingerprint: string; version: string; oversized: boolean };

async function inspectFigure(handle: FileHandle, version: string, memo: Map<string, FigureKey>): Promise<FigureKey> {
  const stat = await handle.stat();
  const identity = fingerprint(stat);
  const memoKey = `${identity}:${version}`;
  const cached = memo.get(memoKey);
  if (cached) return cached;
  let oversized = stat.size > LIMITS.inputBytes;
  const hash = sha();
  if (!oversized) {
    const buffer = Buffer.allocUnsafe(64 * 1024);
    let offset = 0;
    while (offset <= LIMITS.inputBytes) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, LIMITS.inputBytes + 1 - offset), offset);
      if (bytesRead === 0) break;
      offset += bytesRead;
      hash.update(buffer.subarray(0, bytesRead));
    }
    oversized = offset > LIMITS.inputBytes;
    if (!oversized && (offset !== stat.size || fingerprint(await handle.stat()) !== identity)) throw new Error("Figure changed while hashing.");
  }
  const key = (oversized ? sha().update(`\0oversized\0${identity}`) : hash).update("\0").update(version).digest("hex");
  const result = { key, fingerprint: identity, version, oversized };
  if (memo.size >= 2048) memo.delete(memo.keys().next().value!);
  memo.set(memoKey, result);
  return result;
}

async function readFigure(handle: FileHandle, expected: FigureKey): Promise<Buffer | null> {
  const stat = await handle.stat();
  if (fingerprint(stat) !== expected.fingerprint || stat.size > LIMITS.inputBytes) return null;
  const bytes = Buffer.allocUnsafe(stat.size + 1);
  let offset = 0;
  while (offset < bytes.length) {
    const { bytesRead } = await handle.read(bytes, offset, bytes.length - offset, offset);
    if (bytesRead === 0) break;
    offset += bytesRead;
  }
  if (offset !== stat.size || fingerprint(await handle.stat()) !== expected.fingerprint) return null;
  const pdf = bytes.subarray(0, offset);
  return sha().update(pdf).update("\0").update(expected.version).digest("hex") === expected.key ? pdf : null;
}

const exec = promisify(execFile);
let macBuild: Promise<string> | undefined;
function macOsBuild(): Promise<string> {
  return macBuild ??= exec("/usr/bin/sw_vers", ["-buildVersion"], { env: NO_ENV, timeout: 3000 })
    .then(({ stdout }) => stdout.trim()).catch((error: unknown) => { macBuild = undefined; throw error; });
}

async function pruneCache(directory: string): Promise<void> {
  const cutoff = Date.now() - MAX_CACHE_AGE;
  const entries = (await Promise.all((await fs.readdir(directory)).map(async (name) => {
    if (!/^[a-f0-9]{64}\.(?:png|fail)$/.test(name)) return null;
    const file = path.join(directory, name);
    const stat = await fs.lstat(file).catch(() => null);
    return stat?.isFile() ? { file, size: stat.size, used: stat.mtimeMs } : null;
  }))).filter((entry) => entry !== null).sort((a, b) => a.used - b.used);
  let remaining = entries.reduce((total, entry) => total + entry.size, 0);
  for (const entry of entries) {
    if (entry.used >= cutoff && remaining <= MAX_CACHE_BYTES) break;
    await fs.rm(entry.file, { force: true });
    remaining -= entry.size;
  }
}

async function cached(directory: string, key: string): Promise<PdfPreviewResult | null> {
  for (const ext of ["fail", "png"] as const) {
    const file = path.join(/* turbopackIgnore: true */ directory, `${key}.${ext}`);
    const handle = await fs.open(/* turbopackIgnore: true */ file, OPEN_FLAGS).catch(() => null);
    if (!handle) continue;
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > (ext === "fail" ? 32 : LIMITS.stdoutBytes)) continue;
      const bytes = Buffer.allocUnsafe(stat.size);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      if (bytesRead !== bytes.length) continue;
      const reason = ext === "fail" ? PERMANENT.find((code) => code === bytes.toString()) : undefined;
      const result = reason ? failed(reason) : ext === "png" && isValidPreviewPng(bytes) ? { status: "ok" as const, png: bytes, etag: key } : null;
      if (!result) continue;
      const now = new Date();
      await handle.utimes(now, now).catch(() => {});
      return result;
    } finally { await handle.close(); }
  }
  return null;
}

const EXIT_FAILURE: Readonly<Record<number, Failure>> = {
  11: "unreadable", 12: "encrypted", 13: "no-page", 14: "bad-box", 15: "render", 16: "render", 17: "render",
  72: "memory", 73: "timeout",
};

export const SELF_TEST_PDF = Buffer.from(`%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 32 32] /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 12 >>
stream
0 0 8 8 re f
endstream
endobj
xref
0 5
0000000000 65535 f\x20
0000000009 00000 n\x20
0000000058 00000 n\x20
0000000115 00000 n\x20
0000000200 00000 n\x20
trailer
<< /Size 5 /Root 1 0 R >>
startxref
262
%%EOF
`);

type Job = {
  file: string;
  figure: FigureKey;
  promise: Promise<PdfPreviewResult>;
  resolve: (value: PdfPreviewResult) => void;
  waiters: number;
};

export function createPdfPreviewService(options: Options): PdfPreviewService {
  const { platform = process.platform, spawner = spawn, readRss = readProcessRssBytes } = options;
  const { root, cache } = asStorage(options.root);
  const directory = cache.dir("figure-previews");
  const memo = new Map<string, FigureKey>();
  const queue = new Map<string, Job>();
  let active: Job | undefined;
  let stopChild: (() => void) | undefined;
  let stopped = false;
  let testedHelper: string | undefined;
  let cooldownUntil = 0;
  let cooldownIdentity: string | undefined;
  let initialised: Promise<void> | undefined;
  const prune = () => initialised ??= cache.ensure("figure-previews")
    .then(() => pruneCache(directory))
    .catch((error: unknown) => { initialised = undefined; throw error; });

  async function installation() {
    const installDir = options.appDir ?? appRoot();
    const sourceHash = options.previewVersion && options.helperPath ? "" : pdfThumbSourceHash(installDir);
    const file = options.helperPath ?? pdfThumbPath(installDir, sourceHash);
    const expected = options.helperPath === undefined ? pdfThumbPath(await fs.realpath(installDir), sourceHash) : undefined;
    const trusted = await trustedHelper(file, expected);
    if (!trusted) return null;
    const version = options.previewVersion ?? sha().update(sourceHash).update(JSON.stringify(LIMITS))
      .update(options.macOsBuildString ?? (platform === "darwin" ? await macOsBuild() : platform)).digest("hex");
    return { ...trusted, version };
  }

  function run(helper: string, pdf: Buffer): Promise<RunOutcome> {
    return new Promise((resolve) => {
      let child: Child;
      try {
        child = spawner("/usr/bin/sandbox-exec", ["-p", pdfThumbJailProfile(helper), helper, String(LIMITS.px), String(LIMITS.capMB), String(LIMITS.wallS)], {
          env: pdfThumbHelperEnv(), cwd: "/", stdio: ["pipe", "pipe", "ignore"], detached: false,
        });
      } catch { resolve({ status: "unavailable", reason: "failed", exitCode: null, signal: null }); return; }

      let limit: Failure | undefined;
      let output: Buffer | undefined;
      let length = 0;
      let sampling = false;
      let finished = false;
      const live = () => !finished && !child.killed && child.exitCode === null && child.signalCode === null;
      const kill = () => { if (child.pid && live()) child.kill("SIGKILL"); };
      const enforce = (reason: Failure) => {
        if (finished || limit || stopped) return;
        limit = reason;
        kill();
      };
      stopChild = kill;

      const wall = setTimeout(() => enforce("timeout"), LIMITS.parentKillMs);
      const rss = setInterval(async () => {
        if (!child.pid || !live() || sampling) return;
        sampling = true;
        try {
          const bytes = await readRss(child.pid);
          if (bytes !== null && bytes > LIMITS.parentRssBytes) enforce("memory");
        } catch {} finally { sampling = false; }
      }, 100);
      const finish = (result: RunOutcome) => {
        if (finished) return;
        finished = true;
        clearTimeout(wall);
        clearInterval(rss);
        stopChild = undefined;
        resolve(stopped ? { status: "unavailable", reason: "stopped", exitCode: null, signal: null } : result);
      };
      child.on("error", () => { kill(); finish({ status: "unavailable", reason: "failed", exitCode: null, signal: null }); });
      child.once("close", (code: number | null, signal: NodeJS.Signals | null) => {
        if (limit) return finish({ ...failed(limit), exitCode: code, signal });
        if (signal) return finish({ ...failed("signal"), exitCode: code, signal });
        if (code !== null && EXIT_FAILURE[code]) return finish({ ...failed(EXIT_FAILURE[code]), exitCode: code, signal });
        if (code !== 0) return finish({ status: "unavailable", reason: "failed", exitCode: code, signal });
        const png = output?.subarray(0, length);
        finish(png && isValidPreviewPng(png) ? { status: "rendered", png } : { ...failed("bad-png"), exitCode: code, signal });
      });
      child.stdout.on("data", (chunk: Buffer) => {
        if (limit || stopped) return;
        if (length + chunk.length > LIMITS.stdoutBytes) { enforce("stdout-overflow"); return; }
        output ??= Buffer.allocUnsafe(LIMITS.stdoutBytes);
        chunk.copy(output, length);
        length += chunk.length;
      });
      child.stdin.on("error", () => {});
      child.stdin.end(pdf);
    });
  }

  async function publish(key: string, result: Failed | Rendered): Promise<PdfPreviewResult> {
    await cache.ensure("figure-previews");
    const file = path.join(/* turbopackIgnore: true */ directory, `${key}.${result.status === "failed" ? "fail" : "png"}`);
    const temp = path.join(directory, `.${randomUUID()}.tmp`);
    try {
      await fs.writeFile(temp, result.status === "failed" ? result.reason : result.png, { flag: "wx", mode: 0o600 });
      if (stopped) return unavailable;
      await fs.rename(temp, file);
    } finally { await fs.rm(temp, { force: true }); }
    return result.status === "failed" ? failed(result.reason) : { status: "ok", png: result.png, etag: key };
  }

  function checkCooldown(installed: { helper: string; identity: string } | null): Unavailable | null {
    if (Date.now() >= cooldownUntil) return null;
    if (installed && cooldownIdentity !== undefined && installed.identity !== cooldownIdentity) {
      cooldownUntil = 0;
      cooldownIdentity = undefined;
      testedHelper = undefined;
      return null;
    }
    return {
      status: "unavailable",
      reason: "cooldown",
      retryAfterSeconds: Math.max(1, Math.ceil((cooldownUntil - Date.now()) / 1000)),
    };
  }

  function coolDown(identity: string): Unavailable {
    testedHelper = undefined;
    cooldownIdentity = identity;
    cooldownUntil = Date.now() + COOLDOWN_MS;
    return { status: "unavailable", reason: "cooldown", retryAfterSeconds: Math.max(1, Math.ceil(COOLDOWN_MS / 1000)) };
  }

  async function render(job: Job): Promise<PdfPreviewResult> {
    if (stopped) return unavailable;
    const installed = await installation();
    const cooling = checkCooldown(installed);
    if (cooling) return cooling;
    if (stopped || !installed || installed.version !== job.figure.version) return unavailable;
    const hit = await cached(directory, job.figure.key);
    if (stopped) return unavailable;
    if (hit) return hit;
    const { helper, identity } = installed;
    if (testedHelper !== identity) {
      const probe = await run(helper, SELF_TEST_PDF);
      if (stopped) return unavailable;
      if (probe.status !== "rendered") {
        console.warn("[figures/preview] pdfthumb self-test failed", {
          outcome: probe.status,
          reason: probe.reason,
          exitCode: probe.exitCode,
          signal: probe.signal,
        });
        return coolDown(identity);
      }
      testedHelper = identity;
    }
    const handle = await openFigure(root, job.file).catch(() => null);
    if (!handle) return notFound;
    const pdf = await readFigure(handle, job.figure).finally(() => handle.close());
    if (stopped || !pdf) return unavailable;
    const result = await run(helper, pdf);
    if (stopped) return unavailable;
    if (result.status === "unavailable") {
      console.warn("[figures/preview] pdfthumb render unavailable", {
        exitCode: result.exitCode,
        signal: result.signal,
      });
      return coolDown(identity);
    }
    return publish(job.figure.key, result);
  }

  function pump(): void {
    if (active || stopped) return;
    const next = queue.values().next().value;
    if (!next) return;
    queue.delete(next.figure.key);
    active = next;
    void render(next).catch(() => unavailable).then((result) => {
      active = undefined;
      next.resolve(result);
      pump();
    });
  }

  function join(job: Job, signal?: AbortSignal): Promise<PdfPreviewResult> {
    job.waiters++;
    if (!signal) return job.promise;
    return new Promise((resolve) => {
      const abort = () => {
        if (active === job) return;
        if (--job.waiters === 0 && queue.get(job.figure.key) === job) {
          queue.delete(job.figure.key);
          job.resolve(unavailable);
        }
        resolve(unavailable);
      };
      signal.addEventListener("abort", abort, { once: true });
      if (signal.aborted) abort();
      void job.promise.then((result) => {
        signal.removeEventListener("abort", abort);
        resolve(result);
      });
    });
  }

  return {
    prune,
    shutdown() {
      stopped = true;
      stopChild?.();
      for (const job of queue.values()) job.resolve(unavailable);
      queue.clear();
    },
    async get(file, signal) {
      if (!isPdfPreviewPath(file)) return notFound;
      if (platform !== "darwin" || stopped || signal?.aborted) return unavailable;
      try {
        const installed = await installation();
        const cooling = checkCooldown(installed);
        if (cooling) return cooling;
        if (!installed) return unavailable;
        const handle = await openFigure(root, file).catch(() => null);
        if (!handle) return notFound;
        const figure = await inspectFigure(handle, installed.version, memo).finally(() => handle.close());
        await prune();
        const hit = await cached(directory, figure.key);
        if (stopped || signal?.aborted) return unavailable;
        const coolingAfter = checkCooldown(installed);
        if (coolingAfter) return coolingAfter;
        if (hit) return hit;
        if (figure.oversized) return await publish(figure.key, failed("too-large"));

        const existing = active?.figure.key === figure.key ? active : queue.get(figure.key);
        if (existing) return join(existing, signal);
        if (queue.size >= LIMITS.queue) return { status: "busy" };

        const { promise, resolve } = Promise.withResolvers<PdfPreviewResult>();
        const job = { file, figure, promise, resolve, waiters: 0 };
        queue.set(figure.key, job);
        const result = join(job, signal);
        pump();
        return result;
      } catch { return unavailable; }
    },
  };
}

const globals = globalThis as typeof globalThis & { manuscriptPdfPreviews?: Map<string, PdfPreviewService> };
const services = globals.manuscriptPdfPreviews ??= new Map();

function shutdownPreviews(): void {
  for (const service of services.values()) service.shutdown();
}

export function pdfPreviews(input: StorageInput): PdfPreviewService {
  const storage = asStorage(input);
  const { key } = storage;
  let service = services.get(key);
  if (!service) {
    if (!services.size) {
      process.once("exit", shutdownPreviews);
      for (const signal of ["SIGTERM", "SIGINT"] as const) {
        const stop = () => {
          shutdownPreviews();
          if (process.listenerCount(signal) === 0) process.kill(process.pid, signal);
        };
        process.prependOnceListener(signal, stop);
      }
    }
    service = createPdfPreviewService({ root: storage });
    services.set(key, service);
  }
  return service;
}
