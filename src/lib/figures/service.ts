import { asStorage, type Storage, type StorageInput } from "../workspace/index.ts";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { findCspellDirective } from "@/lib/latex/dictionary";
import { SourceError, sourcePaths } from "@/lib/latex/sources";
import { latexWorkspace, type AuthorWrite } from "@/lib/latex/workspace";
import type { SourcePath, SourceText } from "@/lib/latex/types";
import { addFile, listFiles, removeAdded, type AddedFile } from "./files";
import { deriveLibrary } from "./ledger";
import { passesLint } from "./lint";
import { INCLUDABLE, INCLUDABLE_TEXT, LABEL, PLAIN_PATH } from "./names";
import { captionProblem, extractFloat, floatBlock, insertFloat, removeBlock, replaceCaption, restoreCaption } from "./place";
import { graphicPaths, includeCandidates, resolveInclude } from "./resolve";
import { scanSource } from "./scan";
import type { FigureCommand, FigureLibrary, FigurePath, FigureResult, FigureRevision, FigureUndo, FloatLabel, ScannedFloat, ScannedSource } from "./types";

export interface FigureService {
  read(known: FigureRevision | null): Promise<FigureLibrary | { unchanged: FigureRevision }>;
  run(command: FigureCommand): Promise<FigureResult>;
}
type Inverse =
  | { kind: "add"; addition: AddedFile }
  | { kind: "place"; path: SourcePath; block: string; before: string; after: string }
  | { kind: "caption"; path: SourcePath; label: FloatLabel; before: string; after: string }
  | { kind: "move"; plan: SourcePath; prose: SourcePath; original: string; block: string; preceding: string; line: number; planBefore: string; planAfter: string; proseBefore: string; proseAfter: string };
type Attempt = FigureResult | { status: "retry" };
const refusal = (message: string): Extract<FigureResult, { status: "refused" }> => ({ status: "refused", message });
const directiveProblem = (caption: string): string | null => {
  const token = findCspellDirective(caption);
  return token ? `Figure captions may not contain cspell directive tokens (${token}). Remove the directive or use the LaTeX tab instead.` : null;
};
const duplicate = () => refusal("This label appears more than once. Fix that in the LaTeX tab first.");
const floatsLabelled = (sources: ScannedSource[], label: string): { source: ScannedSource; float: ScannedFloat }[] =>
  sources.flatMap((source) => source.floats.filter((float) => float.labels.some((item) => item.label === label && item.depth === float.depth + 1)).map((float) => ({ source, float })));

function createFigures(storage: Storage): FigureService {
  const { root } = storage;
  const workspace = latexWorkspace(storage);
  const cached = new Map<SourcePath, SourceText>();
  const inverses = new Map<FigureUndo, { subject: string; inverse: Inverse }>();
  function written(subject: string, inverse: Inverse): FigureResult {
    const undo = randomUUID() as FigureUndo;
    inverses.set(undo, { subject, inverse });
    if (inverses.size > 100) inverses.delete(inverses.keys().next().value!);
    return { status: "written", subject, undo };
  }
  async function scanned(tx: AuthorWrite): Promise<ScannedSource[]> {
    const sources: ScannedSource[] = [];
    for (const file of (await sourcePaths(root)).filter((file) => file.endsWith(".tex"))) {
      try { const source = await tx.read(file); sources.push(scanSource(source.path, source.text)); }
      catch (error) { if (!(error instanceof SourceError && error.status === 404)) throw error; }
    }
    return sources;
  }
  async function existing(sources: ScannedSource[], extra: string[] = []): Promise<Set<string>> {
    const candidates = new Set([...sources.flatMap((source) => source.includes.map((include) => include.raw)), ...extra].flatMap((raw) => includeCandidates(raw, graphicPaths(sources))));
    const found = new Set<string>();
    for (const candidate of candidates) {
      if (candidate.startsWith("figures/") || candidate.startsWith("../") || candidate.startsWith("/") || candidate.includes("\0")) continue;
      try {
        const real = await fs.realpath(path.join(root, candidate));
        const relative = path.relative(await fs.realpath(root), real);
        if (!relative.startsWith(`..${path.sep}`) && relative !== ".." && !path.isAbsolute(relative) && (await fs.stat(real)).isFile()) found.add(candidate);
      } catch (error) { if (!["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error; }
    }
    return found;
  }
  async function read(known: FigureRevision | null): Promise<FigureLibrary | { unchanged: FigureRevision }> {
    const [status, files] = await Promise.all([workspace.status(), listFiles(root)]);
    const revision = createHash("sha256").update(JSON.stringify({ versions: Object.entries(status.versions).sort(), shown: status.build.shown?.id,
      last: status.build.last?.id, running: status.build.running?.id, queued: status.build.queued, run: status.run,
      files: files.map((file) => [file.path, file.bytes, file.modifiedMs, file.origin]) })).digest("hex") as FigureRevision;
    if (known === revision) return { unchanged: revision };
    for (const file of cached.keys()) if (!Object.hasOwn(status.versions, file)) cached.delete(file);
    await Promise.all(Object.entries(status.versions).filter(([file]) => file.endsWith(".tex")).map(async ([file, version]) => {
      const source = file as SourcePath;
      if (cached.get(source)?.version !== version) {
        try { cached.set(source, await workspace.read(source)); }
        catch (error) { if (error instanceof SourceError && error.status === 404) cached.delete(source); else throw error; }
      }
    }));
    const order = (await workspace.files()).files.map((file) => file.path as string);
    const rank = (file: string) => { const at = order.indexOf(file.replace(/^thesis\/plans\//, "thesis/prose/")); return (at < 0 ? order.length : at) * 2 + (file.startsWith("thesis/plans/") ? 0 : 1); };
    const sources = [...cached.values()].sort((a, b) => rank(a.path) - rank(b.path) || a.path.localeCompare(b.path)).map((source) => scanSource(source.path, source.text));
    return { revision, ...deriveLibrary({ sources, files, status, paths: await existing(sources) }) };
  }
  async function save(tx: AuthorWrite, file: SourcePath, before: string, after: string): Promise<Attempt | null> {
    const result = await tx.save({ path: file, base: before, text: after, onConflict: "refuse" });
    return result.status === "saved" ? null : result.status === "gone" ? { status: "moved" } : { status: "retry" };
  }
  function destination(sources: ScannedSource[], heading: string, into: "plan" | "prose"): ScannedSource | null {
    const matches = sources.filter((source) => source.path.startsWith(`thesis/${into === "plan" ? "plans" : "prose"}/`) && source.headings.some((item) => item.label === heading));
    return matches.length === 1 ? matches[0] : null;
  }
  async function checked(file: SourcePath, before: string, after: string, spell?: string): Promise<FigureResult | null> {
    const result = await passesLint(storage, { file, before, after, spell });
    return result.ok ? null : refusal(result.message);
  }
  async function undo(tx: AuthorWrite, command: Extract<FigureCommand, { type: "undo" }>, sources: ScannedSource[]): Promise<Attempt> {
    const stored = inverses.get(command.token);
    if (!stored) return refusal("This undo is no longer available.");
    const inverse = stored.inverse;
    if (inverse.kind === "add") {
      const files = await listFiles(root);
      const paths = new Set([...await existing(sources), ...files.map((file) => `figures/${file.path}`)]);
      const used = new Set<FigurePath>(sources.flatMap((source) => source.includes.flatMap((include) => {
        const resolved = resolveInclude(include.raw, paths, graphicPaths(sources)).file;
        return resolved.kind === "library" ? [resolved.path] : [];
      })));
      const result = await removeAdded(storage, inverse.addition, used);
      if (result.status === "refused") return result;
    } else if (inverse.kind === "caption" || inverse.kind === "place") {
      const source = sources.find((source) => source.path === inverse.path);
      if (!source) return { status: "moved" };
      let text: string | null;
      if (inverse.kind === "caption") {
        const copies = floatsLabelled(sources, inverse.label).filter((copy) => copy.source.path === inverse.path);
        text = copies.length === 1 ? restoreCaption(source.text, copies[0].float, inverse.before, inverse.after) : null;
      } else text = source.text === inverse.after ? inverse.before : removeBlock(source.text, inverse.block);
      if (text === null) return refusal(inverse.kind === "caption" ? "This caption changed since it was edited." : "This figure changed since it was placed.");
      const failed = await checked(source.path, source.text, text);
      if (failed) return failed;
      const result = await save(tx, source.path, source.text, text); if (result) return result;
    } else {
      const plan = sources.find((source) => source.path === inverse.plan), prose = sources.find((source) => source.path === inverse.prose);
      if (!plan || !prose) return { status: "moved" };
      const removed = prose.text === inverse.proseAfter ? inverse.proseBefore : removeBlock(prose.text, inverse.block);
      if (removed === null) return refusal("This figure changed since it was moved.");
      let restored = plan.text;
      if (plan.text === inverse.planAfter) restored = inverse.planBefore;
      else if (!plan.text.includes(inverse.original)) {
        const lines = plan.text.split("\n");
        let at = inverse.line;
        if (lines[at - 1] !== inverse.preceding) {
          const matches = lines.flatMap((line, index) => line === inverse.preceding ? [index + 1] : []);
          if (matches.length !== 1) return { status: "moved" };
          at = matches[0];
        }
        if (lines[at]?.trim() === "") at++;
        lines.splice(at, 0, inverse.original, ""); restored = lines.join("\n");
      }
      const failed = await checked(plan.path, plan.text, restored) ?? await checked(prose.path, prose.text, removed);
      if (failed) return failed;
      if (restored !== plan.text) { const result = await save(tx, plan.path, plan.text, restored); if (result) return result; }
      const result = await save(tx, prose.path, prose.text, removed);
      if (result) return refusal("The figure is in the plan now, but the prose still holds it. Remove it there in the LaTeX tab.");
    }
    inverses.delete(command.token);
    return { status: "undone", subject: "Undid the change." };
  }
  async function perform(tx: AuthorWrite, command: FigureCommand): Promise<Attempt> {
    if (command.type === "add") {
      const result = await addFile(storage, { folder: command.folder, name: command.name, bytes: Buffer.from(command.data, "base64") });
      if (result.status === "refused") return result;
      if (result.status === "unchanged") return { status: "unchanged", subject: result.file };
      return written(`Added figures/${result.addition.file}.`, { kind: "add", addition: result.addition });
    }
    const sources = await scanned(tx);
    if (command.type === "undo") return undo(tx, command, sources);
    if (command.type === "place") {
      const problem = captionProblem(command.caption) ?? directiveProblem(command.caption);
      if (problem) return refusal(problem);
      if (!LABEL.test(command.label) || !command.label.startsWith(command.kind === "figure" ? "fig:" : "tab:")) return refusal("Use a fig: label for a figure or a tab: label for a table.");
      if (sources.some((source) => source.labels.some((label) => label.label === command.label))) return refusal("This label is already used.");
      const files = await listFiles(root);
      if (!files.some((file) => file.path === command.file)) return refusal("This file is no longer in the library.");
      if (!INCLUDABLE.test(command.file)) return refusal(`pdfLaTeX cannot include this type. Use ${INCLUDABLE_TEXT}.`);
      if (!PLAIN_PATH.test(command.file)) return refusal("Add a copy of this file under a name of letters, digits and dashes, then place that copy.");
      const resolved = resolveInclude(command.file, new Set([...await existing(sources, [command.file]), ...files.map((file) => `figures/${file.path}`)]), graphicPaths(sources)).file;
      if (resolved.kind !== "library" || resolved.path !== command.file) return refusal("TeX would find another file with this name first. Rename the figure, then place it.");
      const source = destination(sources, command.heading, command.into);
      if (!source) return refusal("This section has no matching source. Open it in the LaTeX tab first.");
      const block = floatBlock(command);
      const inserted = insertFloat(source.text, { heading: command.heading, block });
      if (!("text" in inserted)) return inserted;
      const failed = await checked(source.path, source.text, inserted.text, block); if (failed) return failed;
      const result = await save(tx, source.path, source.text, inserted.text); if (result) return result;
      return written(`Placed ${command.label} in ${source.path}.`, { kind: "place", path: source.path, block, before: source.text, after: inserted.text });
    }
    const copies = floatsLabelled(sources, command.label).map((copy) => ({ ...copy, extracted: extractFloat(copy.source.text, copy.float) }));
    if (!copies.length) return { status: "moved" };
    const mentions = sources.flatMap((source) => source.labels.filter((label) => label.label === command.label));
    if (mentions.length > 1) {
      const plan = copies.find((copy) => copy.source.path.startsWith("thesis/plans/")), prose = copies.find((copy) => copy.source.path.startsWith("thesis/prose/"));
      if (command.type !== "move" || copies.length !== 2 || mentions.length !== 2 || !plan?.extracted || !prose?.extracted || plan.extracted.block !== prose.extracted.block) return duplicate();
      const text = removeBlock(plan.source.text, plan.extracted.original);
      if (text === null) return { status: "moved" };
      const failed = await checked(plan.source.path, plan.source.text, text); if (failed) return failed;
      const result = await save(tx, plan.source.path, plan.source.text, text); if (result) return result;
      const inverse = moveInverse(plan.source, prose.source, plan.extracted, text, prose.source.text);
      inverse.proseBefore = removeBlock(prose.source.text, prose.extracted.original)!;
      inverse.block = prose.extracted.original;
      return written(`Moved ${command.label} into the prose.`, inverse);
    }
    const { source, float, extracted } = copies[0];
    if (command.type === "caption") {
      const directive = directiveProblem(command.caption);
      if (directive) return refusal(directive);
      const changed = replaceCaption(source.text, float, command.caption);
      if (!("text" in changed)) return changed;
      if (changed.text === source.text) return { status: "unchanged", subject: command.label };
      const failed = await checked(source.path, source.text, changed.text, changed.after); if (failed) return failed;
      const result = await save(tx, source.path, source.text, changed.text); if (result) return result;
      return written(`Changed the caption of ${command.label}.`, { kind: "caption", path: source.path, label: command.label, before: changed.before, after: changed.after });
    }
    if (source.path.startsWith("thesis/prose/")) return { status: "unchanged", subject: command.label };
    if (!source.path.startsWith("thesis/plans/") || !extracted) return refusal("Move this figure in the LaTeX tab.");
    const paths = new Set([...await existing(sources), ...(await listFiles(root)).map((file) => `figures/${file.path}`)]);
    for (const include of float.includes) {
      const resolved = resolveInclude(include.raw, paths, graphicPaths(sources)).file;
      if (resolved.kind === "macro") return refusal("This figure names its file through a macro. Move it in the LaTeX tab.");
      if (resolved.kind === "missing") return refusal(`The file ${include.raw} is missing. Add it under figures/ before you move the figure.`);
      if (!INCLUDABLE.test(resolved.path)) return refusal(`pdfLaTeX cannot include this figure's file. Use ${INCLUDABLE_TEXT}.`);
    }
    const prose = destination(sources, command.heading, "prose");
    if (!prose) return refusal("This section has no prose heading. Open it in the LaTeX tab first.");
    const inserted = insertFloat(prose.text, { heading: command.heading, block: extracted.block });
    if (!("text" in inserted)) return inserted;
    const removed = removeBlock(source.text, extracted.original);
    if (removed === null) return { status: "moved" };
    const failed = await checked(prose.path, prose.text, inserted.text, extracted.block) ?? await checked(source.path, source.text, removed);
    if (failed) return failed;
    const result = await save(tx, prose.path, prose.text, inserted.text); if (result) return result;
    const second = await save(tx, source.path, source.text, removed);
    if (second) return refusal("The figure is in the prose now, but the plan still holds it. Remove it there in the LaTeX tab.");
    return written(`Moved ${command.label} into the prose.`, moveInverse(source, prose, extracted, removed, inserted.text));
  }
  function moveInverse(plan: ScannedSource, prose: ScannedSource, extracted: NonNullable<ReturnType<typeof extractFloat>>, planAfter: string, proseAfter: string): Extract<Inverse, { kind: "move" }> {
    const lines = plan.text.slice(0, extracted.from).split("\n");
    let line = lines.length - 1;
    while (line > 0 && !lines[line - 1].trim()) line--;
    return { kind: "move", plan: plan.path, prose: prose.path, original: extracted.original, block: extracted.block,
      preceding: lines[line - 1] ?? "", line, planBefore: plan.text, planAfter, proseBefore: prose.text, proseAfter };
  }
  async function run(input: FigureCommand): Promise<FigureResult> {
    // macOS input and paste can give a letter and its combining accent, which the PDF cannot print, so captions are written precomposed.
    const command = "caption" in input ? { ...input, caption: input.caption.normalize("NFC") } as FigureCommand : input;
    const result = await workspace.authorWrite("a figure edit", async (tx): Promise<FigureResult> => {
      for (let attempt = 0; attempt < 3; attempt++) { const result = await perform(tx, command); if (result.status !== "retry") return result; }
      return { status: "moved" };
    });
    if (result.status === "written" || result.status === "undone") workspace.build({ fresh: false });
    return result;
  }
  return { read, run };
}

const KEY = Symbol.for("manuscript.figures");
const holder = globalThis as typeof globalThis & { [KEY]?: Map<string, FigureService> };
const services = holder[KEY] ??= new Map();
export function figures(input: StorageInput): FigureService {
  const storage = asStorage(input);
  const { key } = storage;
  let service = services.get(key);
  if (!service) { service = createFigures(storage); services.set(key, service); }
  return service;
}
