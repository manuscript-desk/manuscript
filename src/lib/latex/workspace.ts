import { scheduleAutosave, scopedFiles } from "../history";
import { asStorage, type Storage, type StorageInput } from "../workspace/index.ts";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { constants, createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { readCitations } from "../bibliography/build";
import { spawnGroup } from "../process-group";
import { readFloats } from "../figures/build";
import { holdTree, pidAlive, readRunLock, RunLockedError } from "../lock";
import { stepQueue, type Queue } from "./build-queue";
import { texJail, texJailForDesk, type TexJail } from "./jail.ts";
import { grantDeskOut, verifyDeskOut } from "./out-grant.ts";
import { openOutputFile, readOutputFile } from "./output-file.ts";
import { BUILD_ID, parseBuiltRecord } from "./latest-pdf";
import { parseBiberLog, parseLatexLog } from "./log";
import { mergeText } from "./merge";
import { confineSource, listSources, SourceError, sourcePaths } from "./sources";
import { editArgs, parseEdit, parseView, viewArgs } from "./synctex";
import type { BuildId, BuildOutcome, BuildRecord, BuildStatus, SaveRequest, SaveResult, SourceList, SourcePath, SourceText, SyncRequest, SyncResult, Version, WorkspaceStatus } from "./types";

export interface AuthorWrite {
  read(path: SourcePath): Promise<SourceText>;
  save(request: SaveRequest): Promise<Exclude<SaveResult, { status: "held" }>>;
}

export interface LatexWorkspace {
  files(): Promise<SourceList>;
  read(path: SourcePath): Promise<SourceText>;
  save(request: SaveRequest): Promise<SaveResult>;
  authorWrite<T>(sectionId: string, write: (tx: AuthorWrite) => Promise<T>): Promise<T | { status: "held"; sectionId: string }>;
  status(): Promise<WorkspaceStatus>;
  build(options: { fresh: boolean }): BuildStatus;
  pdf(id: BuildId): Promise<{ file: string; bytes: number } | null>;
  sync(request: SyncRequest): Promise<SyncResult>;
  /** Resolves when the start-up work that the workspace begins on creation ends, whether it succeeded or failed; a failure shows on the next status() or other call. */
  started(): Promise<void>;
}

const exec = promisify(execFile);
const MAX_BYTES = 2_000_000;
const processStart = Date.now();
let sequence = 0;

function version(bytes: Uint8Array): Version {
  return createHash("sha256").update(bytes).digest("hex") as Version;
}

function sourceText(file: SourcePath, bytes: Buffer): SourceText {
  let text = "";
  let editable = bytes.length <= MAX_BYTES;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    editable = false;
    text = bytes.toString("utf8");
  }
  return { path: file, text, version: version(bytes), editable };
}

const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

async function optionalText(out: string, file: string): Promise<string> {
  try {
    return (await readOutputFile(out, file)).toString("utf8");
  } catch (error) {
    if (missing(error)) return "";
    throw error;
  }
}

async function syncParent(dir: string): Promise<void> {
  const handle = await fs.open(dir, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

function createWorkspace(storage: Storage): LatexWorkspace {
  const { root, cache } = storage;
  const out = cache.dir("latex/out");
  const builds = cache.dir("latex/builds");
  const tmp = cache.dir("latex/tmp");
  let queue: Queue = { kind: "idle" };
  let running: BuildStatus["running"] = null;
  let last: BuildRecord | null = null;
  let shown: BuildRecord | null = null;
  let beganFingerprint: string | null = null;
  let requestedFingerprint: string | null = null;
  let observedDisk: string | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const records = new Map<BuildId, BuildRecord>();

  async function prune(): Promise<void> {
    const newest = [...records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 2);
    const keep = new Set(newest.map((record) => record.id));
    if (shown) keep.add(shown.id);
    for (const name of await fs.readdir(builds)) {
      if (keep.has(name as BuildId)) continue;
      await fs.rm(path.join(builds, name), { recursive: true, force: true });
      records.delete(name as BuildId);
    }
  }

  const ensureBuildDirs = async () => {
    await cache.ensure("latex/out");
    await cache.ensure("latex/builds");
  };

  const ready = (async () => {
    await ensureBuildDirs();
    await cache.ensure("latex/tmp");
    for (const name of await fs.readdir(builds)) {
      if (!BUILD_ID.test(name)) continue;
      try {
        const record = parseBuiltRecord(await fs.readFile(path.join(builds, name, "record.json"), "utf8"), name);
        if (!record) continue;
        record.outcome.citations ??= null;
        record.outcome.floats ??= null;
        await fs.stat(path.join(builds, name, "main.pdf"));
        records.set(record.id, record);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    shown = [...records.values()].sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null;
    last = shown;
    await prune();
  })();
  // A synchronous build request can precede the first awaited workspace call.
  void ready.catch(() => undefined);

  async function read(file: SourcePath): Promise<SourceText> {
    const safe = await confineSource(root, file);
    return sourceText(safe, await fs.readFile(path.join(root, safe)));
  }

  async function inputs(): Promise<{ versions: Record<string, Version>; fingerprint: string; disk: string }> {
    const versions: Record<string, Version> = {};
    const files = await scopedFiles(root);
    const sources = new Set<string>(await sourcePaths(root, files));
    const build: string[] = [];
    const disk: string[] = [];
    for (const file of files) {
      try {
        const stat = await fs.lstat(path.join(root, file));
        if (!stat.isFile()) continue;
        const stamp = `${file}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
        disk.push(stamp);
        if (sources.has(file)) {
          const data = await fs.readFile(path.join(root, file));
          versions[file] = version(data);
          build.push(`${file}:${versions[file]}`);
        } else if (/^(?:thesis|references|figures)\//.test(file)) build.push(stamp);
      } catch (error) {
        if (!missing(error) && !(error instanceof SourceError && error.status === 404)) throw error;
      }
    }
    return { versions, fingerprint: version(Buffer.from(build.join("\n"))), disk: version(Buffer.from(disk.join("\n"))) };
  }

  function buildStatus(): BuildStatus {
    return { running, queued: queue.kind === "waiting" || (queue.kind === "running" && queue.next !== null), last, shown };
  }

  async function forgetEvictedBuilds() {
    for (const [id] of records) {
      const file = path.join(builds, id, "main.pdf");
      const present = await fs.lstat(file).catch((error) => { if (missing(error)) return null; throw error; });
      if (present?.isFile()) continue;
      records.delete(id);
      if (shown?.id === id) {
        shown = null;
        beganFingerprint = requestedFingerprint = null;
      }
    }
  }

  async function executeBuild(active: NonNullable<BuildStatus["running"]>, fresh: boolean): Promise<BuildRecord> {
    let sources: Record<string, Version> = {};
    const start = Date.now();
    let outcome: BuildOutcome;
    try {
      await ready;
      await forgetEvictedBuilds();
      await ensureBuildDirs();
      const captured = await inputs();
      sources = captured.versions;
      beganFingerprint = captured.fingerprint;
      if (queue.kind === "running" && queue.next === null) requestedFingerprint = beganFingerprint;
      const args = ["-synctex=1", "-no-shell-escape", ...(fresh ? ["-gg"] : []), "main.tex"];
      const env = { ...process.env, THESIS_OUT: out };
      const grant = process.platform === "darwin" && cache.base !== path.join(root, ".manuscript") ? await grantDeskOut(storage) : null;
      // The model can run only on macOS, because its sign-in needs the Mac app's Keychain, so elsewhere no build compiles a model's write.
      const jail: TexJail | null = process.platform !== "darwin" ? null
        : grant ? await texJailForDesk(root, args, process.env, grant) : await texJail(root, "latexmk", args, env);
      const result = await new Promise<{ code: number | null; crashed: string | null; tail: string }>((resolve) => {
        let tail = "";
        let crashed: string | null = null;
        const child = spawnGroup(jail?.command ?? "latexmk", jail?.args ?? args, { cwd: path.join(root, "thesis"), env: jail?.env ?? env });
        const append = (chunk: Buffer) => { tail = (tail + chunk.toString("utf8")).slice(-64 * 1024); };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        const limit = setTimeout(() => {
          crashed = "The build exceeded its 180 second limit.";
          if (child.pid) {
            try { process.kill(-child.pid, "SIGTERM"); } catch { /* The process may have just exited. */ }
          }
        }, 180_000);
        child.on("error", (error) => {
          clearTimeout(limit);
          resolve({ code: null, crashed: error.message, tail });
        });
        child.on("close", (code, signal) => {
          clearTimeout(limit);
          resolve({ code, crashed: crashed ?? (signal ? `The build ended with ${signal}.` : null), tail });
        });
      }).finally(() => jail?.dispose());
      if (result.crashed) outcome = { kind: "crashed", message: result.crashed };
      else {
        if (grant) await verifyDeskOut(root, grant);
        const [log, bibliography] = await Promise.all([optionalText(out, "main.log"), optionalText(out, "main.blg")]);
        const resolve = (texPath: string): SourcePath | null => {
          const absolute = path.isAbsolute(texPath) ? texPath : path.resolve(root, "thesis", texPath);
          const file = path.relative(root, absolute).split(path.sep).join("/");
          return Object.hasOwn(sources, file) ? file as SourcePath : null;
        };
        const realOut = await fs.realpath(out);
        const diagnostics = [...parseLatexLog(log, resolve), ...parseBiberLog(bibliography, (file) =>
          file === "references/library.bib" && Object.hasOwn(sources, file) ? file as SourcePath : resolve(file))]
          .map((item) => ({ ...item, message: item.message.replaceAll(`${realOut}/`, "").replaceAll(`${out}/`, "") }));
        const pdf = await openOutputFile(out, "main.pdf").catch((error) => { if (missing(error)) return null; throw error; });
        try {
          if (pdf && (result.code === 0 || pdf.stat.mtimeMs >= start)) {
            const folder = path.join(builds, active.id);
            const synctex = await openOutputFile(out, "main.synctex.gz");
            try {
              await fs.mkdir(folder, { mode: 0o700 });
              for (const [file, handle] of [["main.pdf", pdf.handle], ["main.synctex.gz", synctex.handle]] as const) {
                await pipeline(handle.createReadStream({ autoClose: false }), createWriteStream(path.join(/* turbopackIgnore: true */ folder, file), { flags: "wx", mode: 0o600 }));
              }
            } finally { await synctex.handle.close(); }
            const output = log.replace(/\r?\n/g, "").match(/Output written on .*?\((\d+) pages?,\s*(\d+) bytes\)/);
            outcome = { kind: "built", pages: output ? Number(output[1]) : 0, bytes: output ? Number(output[2]) : pdf.stat.size, diagnostics,
              citations: await readCitations(out, root, new Set(Object.keys(sources))), floats: await readFloats(out) };
          } else outcome = { kind: "failed", diagnostics, logTail: (log || result.tail).trimEnd().split("\n").slice(-60).join("\n") };
        } finally { await pdf?.handle.close(); }
      }
    } catch (error) {
      outcome = { kind: "crashed", message: error instanceof Error ? error.message : String(error) };
    }
    const record: BuildRecord = { ...active, sources, durationMs: Date.now() - start, outcome };
    if (outcome.kind === "built") {
      const previousShown = shown;
      try {
        await fs.writeFile(path.join(builds, active.id, "record.json"), JSON.stringify(record));
        records.set(record.id, record);
        shown = record;
        await prune();
      } catch (error) {
        shown = previousShown;
        records.delete(record.id);
        record.outcome = { kind: "crashed", message: error instanceof Error ? error.message : String(error) };
      }
    }
    return record;
  }

  function startBuild(): void {
    if (queue.kind !== "waiting") return;
    const fresh = queue.fresh;
    queue = stepQueue(queue, { type: "start" });
    const active = { id: `${processStart}-${++sequence}` as BuildId, startedAt: new Date().toISOString() };
    running = active;
    void executeBuild(active, fresh).then((record) => {
      last = record;
      running = null;
      queue = stepQueue(queue, { type: "finish" });
      if (queue.kind === "waiting") startBuild();
      else requestedFingerprint = beganFingerprint;
    });
  }

  function want(fresh: boolean, immediate: boolean): void {
    queue = stepQueue(queue, { type: "want", fresh });
    if (queue.kind !== "waiting") return;
    if (timer) clearTimeout(timer);
    timer = null;
    if (immediate) startBuild();
    else timer = setTimeout(() => { timer = null; startBuild(); }, 400);
  }

  async function saveInside(request: SaveRequest): Promise<Exclude<SaveResult, { status: "held" }>> {
    let safe: SourcePath;
    try { safe = await confineSource(root, request.path); }
    catch (error) {
      if (error instanceof SourceError && error.status === 404) return { status: "gone" };
      throw error;
    }
    let disk: SourceText;
    try { disk = await read(safe); }
    catch (error) {
      if (error instanceof SourceError && error.status === 404 || (error as NodeJS.ErrnoException).code === "ENOENT") return { status: "gone" };
      throw error;
    }
    if (!disk.editable || Buffer.byteLength(request.text, "utf8") > MAX_BYTES) throw new SourceError(403, "This source is not editable or the text exceeds 2 MB.");
    let text = request.text;
    if (disk.text !== request.base) {
      await cache.ensure("latex/tmp");
      const result = await mergeText(request.base, request.text, disk.text, request.onConflict, tmp);
      if (!result.clean) return { status: "conflict", disk };
      text = result.text;
    }
    if (Buffer.byteLength(text, "utf8") > MAX_BYTES) throw new SourceError(403, "The merged source exceeds 2 MB.");
    const target = path.join(root, safe);
    const dir = path.dirname(target);
    const stat = await fs.lstat(target);
    const temp = path.join(dir, `.manuscript-save-${randomUUID()}.tmp`);
    const handle = await fs.open(temp, constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_WRONLY, 0o600);
    try {
      try {
        await handle.writeFile(text, "utf8");
        await handle.chmod(stat.mode & 0o7777);
        await handle.sync();
      } finally { await handle.close(); }
      const current = await read(safe);
      if (current.version !== disk.version) return { status: "conflict", disk: current };
      await fs.rename(temp, target);
      await syncParent(dir).catch(() => undefined);
    } finally {
      await fs.unlink(temp).catch((error) => { if (!missing(error)) throw error; });
    }
    scheduleAutosave(storage);
    return { status: "saved", version: version(Buffer.from(text)), merged: text === request.text ? null : text };
  }

  async function authorWrite<T>(sectionId: string, write: (tx: AuthorWrite) => Promise<T>): Promise<T | { status: "held"; sectionId: string }> {
    await ready;
    try { return await holdTree(storage, sectionId, () => write({ read, save: saveInside })); }
    catch (error) {
      if (error instanceof RunLockedError) return { status: "held", sectionId: error.sectionId };
      throw error;
    }
  }

  function save(request: SaveRequest): Promise<SaveResult> {
    return authorWrite("an author save", (tx) => tx.save(request));
  }

  async function pdf(id: BuildId): Promise<{ file: string; bytes: number } | null> {
    await ready;
    if (!BUILD_ID.test(id) || !records.has(id)) return null;
    const file = path.join(builds, id, "main.pdf");
    try { return { file, bytes: (await fs.stat(file)).size }; }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw error;
    }
  }

  async function sync(request: SyncRequest): Promise<SyncResult> {
    const built = await pdf(request.build);
    if (!built) return { to: "nothing", reason: "This build is no longer available." };
    const record = records.get(request.build)!;
    try {
      if (request.to === "pdf") {
        const source = await read(request.path);
        const result = await exec("synctex", viewArgs(path.join(root, source.path), built.file, request.line, request.column), { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
        const boxes = parseView(result.stdout);
        return boxes.length ? { to: "pdf", boxes, stale: source.version !== record.sources[source.path] } : { to: "nothing", reason: "There is no PDF position for this line." };
      }
      const result = await exec("synctex", editArgs(built.file, request.page, request.x, request.y), { timeout: 10_000, maxBuffer: 4 * 1024 * 1024 });
      const at = parseEdit(result.stdout);
      if (!at) return { to: "nothing", reason: "There is no source position here." };
      const [realRoot, input] = await Promise.all([fs.realpath(root), fs.realpath(at.input)]);
      const relative = path.relative(realRoot, input);
      if (relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative)) return { to: "nothing", reason: "This position is outside the editable sources." };
      const source = await read(await confineSource(root, path.posix.normalize(relative.split(path.sep).join("/"))));
      return { to: "source", path: source.path, line: at.line, stale: source.version !== record.sources[source.path] };
    } catch (error) {
      if (request.to === "source" && (error instanceof SourceError || (error as NodeJS.ErrnoException).code === "ENOENT")) {
        return { to: "nothing", reason: "This position is outside the editable sources." };
      }
      if (error instanceof SourceError) throw error;
      return { to: "nothing", reason: error instanceof Error ? error.message : String(error) };
    }
  }

  return {
    files: () => listSources(root), read, save, authorWrite, pdf, sync,
    started: () => ready.then(() => undefined, () => undefined),
    async status(): Promise<WorkspaceStatus> {
      await ready;
      if (!running) await forgetEvictedBuilds();
      const [holder, captured] = await Promise.all([readRunLock(storage), inputs()]);
      if (captured.disk !== observedDisk) {
        observedDisk = captured.disk;
        scheduleAutosave(storage);
      }
      if (captured.fingerprint !== beganFingerprint && captured.fingerprint !== requestedFingerprint) {
        requestedFingerprint = captured.fingerprint;
        want(false, false);
      }
      return { run: holder && !holder.runId.startsWith("save-") && pidAlive(holder.pid)
        ? { working: true, runId: holder.runId, sectionId: holder.sectionId } : { working: false },
      build: buildStatus(), versions: captured.versions };
    },
    build({ fresh }): BuildStatus { want(fresh, true); return buildStatus(); },
  };
}

const workspaceState = globalThis as typeof globalThis & { manuscriptLatex?: Map<string, LatexWorkspace> };
const workspaces = workspaceState.manuscriptLatex ??= new Map();

export function latexWorkspace(input: StorageInput): LatexWorkspace {
  const storage = asStorage(input);
  const { key } = storage;
  let workspace = workspaces.get(key);
  if (!workspace) { workspace = createWorkspace(storage); workspaces.set(key, workspace); }
  return workspace;
}
