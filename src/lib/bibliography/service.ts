import { asStorage, type Storage, type StorageInput } from "../workspace/index.ts";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { pidAlive, readRunLock } from "@/lib/lock";
import { SourceError, sourcePaths } from "@/lib/latex/sources";
import { latexWorkspace } from "@/lib/latex/workspace";
import type { SourcePath, SourceText } from "@/lib/latex/types";
import { citable, citeInLine, locate, scanCites, scanText, uncitedLine } from "./cites";
import { deriveLedger } from "./ledger";
import { importEntry } from "./import";
import { insertEntry, normaliseDoi, parseLibrary, removeEntry } from "./library";
import { evidenceChecker } from "@/lib/research/evidence-store";
import { stripCommentsForParsing } from "@/lib/thesis/latex";
import type { Bibliography, BibCommand, BibResult, CiteKey, LineAnchor, Revision, UndoToken } from "./types";

export interface BibliographyService {
  read(known: Revision | null): Promise<Bibliography | { unchanged: Revision }>;
  run(command: BibCommand): Promise<BibResult>;
  paper(key: CiteKey): Promise<{ file: string; bytes: number } | null>;
}

type Inverse =
  | { kind: "line"; at: LineAnchor; before: string }
  | { kind: "entry"; removed: string; after: CiteKey | null }
  | { kind: "addition"; key: CiteKey; tail: string }
  | { kind: "remove"; key: CiteKey };
type Change = { text: string; inverse: Inverse } | { status: "unchanged" } | { status: "moved" } | { status: "refused"; message: string };
type Edit = { key: CiteKey; change: Change };
const libraryPath = "references/library.bib" as SourcePath;

function createBibliography(storage: Storage): { service: BibliographyService; settle(): Promise<void> } {
  const { root, cache } = storage;
  const workspace = latexWorkspace(storage);
  const inverses = new Map<UndoToken, { key: CiteKey; inverse: Inverse }>();
  const cached = new Map<SourcePath, SourceText>();
  const checker = evidenceChecker(storage);
  const ready = (async () => {
    await cache.ensure("bibliography/tmp");
    const tmp = cache.dir("bibliography/tmp");
    for (const name of await fs.readdir(tmp)) if (/^[\da-f-]+\.bib$/.test(name)) await fs.rm(path.join(tmp, name), { force: true });
  })();

  /** The ledger's regular files, and every name for the evidence check, which gives a link, a folder or a pipe its reason. */
  async function names(folder: string): Promise<{ files: Set<string>; all: Set<string> }> {
    try {
      const items = await fs.readdir(path.join(root, folder), { withFileTypes: true });
      return { files: new Set(items.filter((item) => item.isFile()).map((item) => item.name)), all: new Set(items.map((item) => item.name)) };
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return { files: new Set(), all: new Set() }; throw error; }
  }

  async function read(known: Revision | null): Promise<Bibliography | { unchanged: Revision }> {
    await ready;
    const [status, papers, notes] = await Promise.all([workspace.status(), names("sources/papers"), names("notes/papers")]);
    for (const file of cached.keys()) if (!Object.hasOwn(status.versions, file)) cached.delete(file);
    await Promise.all(Object.entries(status.versions).map(async ([file, version]) => {
      const source = file as SourcePath;
      if (cached.get(source)?.version === version) return;
      try { cached.set(source, await workspace.read(source)); }
      catch (error) { if (error instanceof SourceError && error.status === 404) cached.delete(source); else throw error; }
    }));
    const library = cached.get(libraryPath)?.text ?? null;
    const evidence = await checker.read(library, papers.all, notes.all);
    // The evidence inputs hash each note's text, so an edited quote line changes the revision before its check finishes.
    const revision = createHash("sha256").update(JSON.stringify({ versions: Object.entries(status.versions).sort(), shown: status.build.shown?.id,
      last: status.build.last?.id, running: status.build.running?.id, queued: status.build.queued, run: status.run,
      papers: [...papers.files].sort(), notes: [...notes.files].sort(), evidence: evidence.inputs, states: [...evidence.evidence] })).digest("hex") as Revision;
    if (revision === known) return { unchanged: revision };
    return { revision, ...deriveLedger({ sources: [...cached.values()].filter((source) => source.path.endsWith(".tex")), library, papers: papers.files, notes: notes.files, status, evidence: evidence.evidence }) };
  }

  async function held(): Promise<Extract<BibResult, { status: "held" }> | null> {
    const lock = await readRunLock(storage);
    return lock && !lock.runId.startsWith("save-") && pidAlive(lock.pid) ? { status: "held", sectionId: lock.sectionId } : null;
  }

  function remember(key: CiteKey, inverse: Inverse): UndoToken {
    const token = randomUUID() as UndoToken;
    inverses.set(token, { key, inverse });
    if (inverses.size > 100) inverses.delete(inverses.keys().next().value!);
    return token;
  }

  async function edit(file: SourcePath, derive: (text: string) => Edit | Promise<Edit>): Promise<BibResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      const busy = await held();
      if (busy) return busy;
      let disk: SourceText;
      try { disk = await workspace.read(file); }
      catch (error) { if (error instanceof SourceError && error.status === 404) return { status: "moved" }; throw error; }
      const { key, change: next } = await derive(disk.text);
      if (!("text" in next)) return next.status === "unchanged" ? { status: "unchanged", key } : next;
      const saved = await workspace.save({ path: file, base: disk.text, text: next.text, onConflict: "refuse" });
      if (saved.status === "saved") {
        workspace.build({ fresh: false });
        return { status: "written", key, undo: remember(key, next.inverse) };
      }
      if (saved.status === "held") return saved;
      if (saved.status === "gone") return { status: "moved" };
    }
    return { status: "moved" };
  }

  function lineChange(text: string, at: LineAnchor, key: CiteKey, transform: (line: string) => string | null, needsCitable: boolean): Change {
    const lines = text.split("\n");
    const index = locate(lines, at);
    if (index === null) {
      const nearby = lines[at.line - 1];
      const settled = nearby !== undefined && (needsCitable ? scanCites(nearby).some((cite) => cite.keys.includes(key)) : transform(nearby) === null);
      return settled ? { status: "unchanged" } : { status: "moved" };
    }
    const before = lines[index];
    if (needsCitable && !citable(before)) {
      return { status: "refused", message: "This line leaves a LaTeX group open, so cite it in the LaTeX tab instead." };
    }
    const after = transform(before);
    if (after === null || after === before) return { status: "unchanged" };
    lines[index] = after;
    return { text: lines.join("\n"), inverse: { kind: "line", at: { path: at.path, line: index + 1, text: after }, before } };
  }

  async function removal(key: CiteKey, text: string): Promise<Change> {
    const parsed = parseLibrary(text);
    for (const problem of parsed.problems) {
      if (problem.kind === "unreadableLibrary") return { status: "refused", message: `The library cannot be read from line ${problem.line}. Fix that in the LaTeX tab first.` };
      if (problem.kind === "duplicateKey" && problem.key === key) return { status: "refused", message: `${key} appears more than once in the library. Fix that in the LaTeX tab first.` };
    }
    const sources = await Promise.all((await sourcePaths(root)).filter((file) => file.endsWith(".tex")).map((file) => workspace.read(file)));
    // Any other mention of the key, such as a custom citation macro, also keeps the entry.
    const mention = new RegExp(`(?:^|[^\\w:.-])${key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:$|[^\\w:.-])`);
    for (const source of sources) {
      const cited = scanText(source.text).find(({ cite }) => cite.keys.includes(key) || cite.command === "nocite" && cite.keys.some((key) => key === "*"));
      const line = cited?.line ?? source.text.split("\n").findIndex((line) => mention.test(stripCommentsForParsing(line))) + 1;
      if (line > 0) return { status: "refused", message: `This source is cited in ${source.path} at line ${line}. Remove that citation first.` };
    }
    const removed = removeEntry(text, key);
    return removed ? { text: removed.text, inverse: { kind: "entry", removed: removed.removed, after: removed.after } } : { status: "unchanged" };
  }

  async function add(doi: string): Promise<BibResult> {
    const normalised = normaliseDoi(doi);
    if (!normalised) return { status: "refused", message: "That is not a DOI or arXiv link." };
    try {
      let warnings: string[] | undefined;
      const written = await edit(libraryPath, async (text) => {
        const result = await importEntry(storage, text, { kind: "doi", doi: normalised });
        if ("refused" in result) return { key: "" as CiteKey, change: { status: "refused", message: result.refused } };
        const { key, next } = result;
        warnings = result.warnings;
        return { key, change: next === text ? { status: "unchanged" } : { text: next, inverse: { kind: "addition", key, tail: next.slice(text.length) } } };
      });
      return written.status === "written" && warnings ? { ...written, warnings } : written;
    } catch (error) {
      return { status: "refused", message: error instanceof Error ? error.message : String(error) };
    }
  }

  async function run(command: BibCommand): Promise<BibResult> {
    await ready;
    const busy = await held();
    if (busy) return busy;
    if (command.type === "add") return add(command.doi);
    if (command.type === "remove") return edit(libraryPath, async (text) => ({ key: command.key, change: await removal(command.key, text) }));
    if (command.type === "undo") {
      const stored = inverses.get(command.token);
      if (!stored) return { status: "refused", message: "This undo is no longer available." };
      const { key, inverse } = stored;
      let result: BibResult;
      if (inverse.kind === "remove") result = await edit(libraryPath, async (text) => ({ key, change: await removal(key, text) }));
      else if (inverse.kind === "addition") result = await edit(libraryPath, async (text) => {
        const removed = await removal(key, text);
        if (!("text" in removed)) return { key, change: removed };
        const at = text.indexOf(inverse.tail);
        if (at < 0) return { key, change: { status: "refused", message: "This source changed since it was added." } };
        return { key, change: { text: text.slice(0, at) + text.slice(at + inverse.tail.length), inverse: { kind: "entry", removed: inverse.tail, after: removed.inverse.kind === "entry" ? removed.inverse.after : null } } };
      });
      else if (inverse.kind === "entry") result = await edit(libraryPath, (text) => {
        const existing = parseLibrary(text).entries.find((entry) => entry.key === key);
        if (existing) return { key, change: { status: "unchanged" } };
        const restored = insertEntry(text, inverse.removed, inverse.after);
        return { key, change: restored === null ? { status: "moved" } : { text: restored, inverse: { kind: "remove", key } } };
      });
      else result = await edit(inverse.at.path, (text) => {
        const lines = text.split("\n");
        const index = locate(lines, inverse.at);
        if (index === null) return { key, change: { status: "moved" } };
        lines[index] = inverse.before;
        return { key, change: { text: lines.join("\n"), inverse: { kind: "line", at: { ...inverse.at, line: index + 1, text: inverse.before }, before: inverse.at.text } } };
      });
      if (result.status === "written" || result.status === "unchanged") inverses.delete(command.token);
      return result;
    }
    if (!command.at.path.endsWith(".tex")) throw new SourceError(403, "Choose a sentence in a LaTeX source.");
    return edit(command.at.path, async (text) => {
      if (command.type === "cite" && !parseLibrary((await workspace.read(libraryPath)).text).entries.some((entry) => entry.key === command.key)) {
        return { key: command.key, change: { status: "refused", message: "This source is no longer in the library." } };
      }
      return { key: command.key, change: lineChange(text, command.at, command.key, (line) => command.type === "cite" ? citeInLine(line, command.key) : uncitedLine(line, command.at.column, command.key), command.type === "cite") };
    });
  }

  async function paper(key: CiteKey): Promise<{ file: string; bytes: number } | null> {
    if (key.includes("/") || key === "." || key === "..") return null;
    if (!parseLibrary((await workspace.read(libraryPath)).text).entries.some((entry) => entry.key === key)) return null;
    const realRoot = await fs.realpath(root);
    let current = realRoot;
    try {
      for (const part of ["sources", "papers", `${key}.pdf`]) {
        current = path.join(/* turbopackIgnore: true */ current, part);
        if ((await fs.lstat(current)).isSymbolicLink()) return null;
      }
      const file = await fs.realpath(/* turbopackIgnore: true */ current);
      const relative = path.relative(realRoot, file);
      const stat = await fs.stat(file);
      return !stat.isFile() || relative.startsWith(`..${path.sep}`) || relative === ".." || path.isAbsolute(relative) ? null : { file, bytes: stat.size };
    } catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return null; throw error; }
  }

  return { service: { read, run, paper }, settle: checker.settle };
}

// Module scope, not globalThis: a reloaded module must not keep serving ledgers shaped by the code it replaced.
const services = new Map<string, ReturnType<typeof createBibliography>>();

function instance(input: StorageInput): ReturnType<typeof createBibliography> {
  const storage = asStorage(input);
  const { key } = storage;
  let created = services.get(key);
  if (!created) { created = createBibliography(storage); services.set(key, created); }
  return created;
}

export function bibliography(input: StorageInput): BibliographyService {
  return instance(input).service;
}

/** Test seam: waits for the evidence checks that the service for `input` has already queued. */
export function settleEvidence(input: StorageInput): Promise<void> {
  return instance(input).settle();
}
