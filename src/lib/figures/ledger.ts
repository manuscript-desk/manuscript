import type { WorkspaceStatus } from "@/lib/latex/types";
import { numberingOf } from "@/lib/bibliography/ledger";
import { latexToText } from "@/lib/thesis/latex";
import { INCLUDABLE } from "./names";
import { graphicPaths, resolveInclude } from "./resolve";
import type { FigureFile, FigureLibrary, FigurePath, FloatLabel, Heading, Placement, Problem, ScannedSource, Site } from "./types";

export function deriveLibrary(input: { sources: ScannedSource[]; files: FigureFile[]; status: WorkspaceStatus; paths?: Set<string> }): Omit<FigureLibrary, "revision"> {
  const { sources, files, status } = input;
  const shown = status.build.shown;
  const facts = shown?.outcome.kind === "built" ? shown.outcome.floats : null;
  const compiled = new Set(shown?.outcome.kind === "built" ? shown.outcome.citations?.inputs : []);
  const paths = new Set([...input.paths ?? [], ...files.map((file) => `figures/${file.path}`)]);
  const graphics = graphicPaths(sources);
  const problems: Problem[] = [];
  const labels = new Map<string, Site[]>();
  const references = new Map<string, Site[]>();
  const uses = new Map<FigurePath, Site[]>();
  const placements: Placement[] = [];
  const headings = new Map<string, Heading>();
  const wanted: FigureLibrary["wanted"] = [];
  const site = (source: ScannedSource, line: number): Site => ({ path: source.path, line, text: source.text.split("\n")[line - 1], inPdf: compiled.has(source.path) });
  for (const source of sources) {
    for (const label of source.labels) labels.set(label.label, [...labels.get(label.label) ?? [], site(source, label.line)]);
    for (const ref of source.refs) references.set(ref.label, [...references.get(ref.label) ?? [], site(source, ref.line)]);
    let chapter = "";
    for (const heading of source.headings) {
      if (heading.level === 0) chapter = heading.title;
      if (!heading.label || !/^thesis\/(plans|prose)\//.test(source.path)) continue;
      const entry = headings.get(heading.label) ?? { label: heading.label, title: heading.title, chapter, level: heading.level, plan: null, prose: null };
      if (source.path.startsWith("thesis/plans/")) { entry.plan = source.path; entry.title = heading.title; entry.chapter = chapter; }
      else entry.prose = source.path;
      headings.set(heading.label, entry);
    }
    const includes = new Map(source.includes.map((include) => {
      const resolved = resolveInclude(include.raw, paths, graphics);
      const at = site(source, include.line);
      if (resolved.file.kind === "missing") problems.push({ kind: "missingFile", raw: include.raw, at });
      if (resolved.caseMismatch) problems.push({ kind: "caseMismatch", raw: include.raw, actual: resolved.caseMismatch, at });
      if (resolved.file.kind === "library") {
        const file = resolved.file.path;
        uses.set(file, [...uses.get(file) ?? [], at]);
        if (!INCLUDABLE.test(file)) problems.push({ kind: "unsupportedType", file, at });
      }
      return [include.from, { raw: include.raw, line: include.line, file: resolved.file }] as const;
    }));
    for (const float of source.floats) {
      const at = site(source, float.line);
      const caption = float.captions[0];
      const top = float.labels.filter((label) => label.depth === float.depth + 1);
      const label = top.find((label) => caption && label.from > caption.from)?.label as FloatLabel | undefined;
      const partLabels = float.labels.filter((label) => label.depth > float.depth + 1).map((label) => label.label as FloatLabel);
      if (!float.closed) problems.push({ kind: "unclosed", at });
      if (!caption) problems.push({ kind: "noCaption", at });
      if (!label) problems.push({ kind: "missingLabel", at });
      if (caption && top.some((label) => label.from < caption.from)) problems.push({ kind: "labelBeforeCaption", at });
      if (label && !label.startsWith(float.kind === "figure" ? "fig:" : "tab:")) problems.push({ kind: "wrongPrefix", at });
      const number = label && facts && Object.hasOwn(facts, label) ? facts[label] : null;
      const use: Placement["use"] = at.inPdf ? number ? { kind: "inPdf", ...number } : { kind: "waiting" } : { kind: "planned" };
      placements.push({ id: `${source.path}:${float.line}`, kind: float.kind, env: float.env, at, endLine: float.endLine,
        includes: float.includes.map((include) => includes.get(include.from)!), caption: caption ? latexToText(caption.source) : null, captionSource: caption?.source ?? null,
        label: label ?? null, partLabels, refs: [], use, heading: float.heading });
    }
    wanted.push(...source.wanted.map((item) => ({ at: site(source, item.line), text: item.text, heading: item.heading })));
  }
  for (const placement of placements) placement.refs = [...new Map([placement.label, ...placement.partLabels].flatMap((label) => label ? references.get(label) ?? [] : []).map((site) => [`${site.path}:${site.line}`, site])).values()];
  for (const [label, sites] of labels) if (sites.length > 1 && /^(fig|tab):/.test(label)) problems.push({ kind: "duplicateLabel", label: label as FloatLabel, sites });
  for (const [label, sites] of references) if (!labels.has(label)) problems.push({ kind: "unresolvedRef", label, sites });
  for (const [file, sites] of uses) if (sites.length > 1) problems.push({ kind: "fileUsedTwice", file, sites });
  const order = { inPdf: 0, waiting: 1, planned: 2 };
  placements.sort((a, b) => order[a.use.kind] - order[b.use.kind] || (a.use.kind === "inPdf" && b.use.kind === "inPdf" ? a.use.number.localeCompare(b.use.number, undefined, { numeric: true }) : a.at.path.localeCompare(b.at.path) || a.at.line - b.at.line));
  const folders = new Set<string>([""]);
  for (const file of files) { const parts = file.path.split("/"); parts.pop(); while (parts.length) { folders.add(parts.join("/")); parts.pop(); } }
  return { agentWorking: status.run.working, numbering: numberingOf(status, facts !== null), files, placements,
    unplaced: files.filter((file) => !uses.has(file.path)).map((file) => file.path), wanted, headings: [...headings.values()],
    folders: [...folders].sort(), problems, versions: status.versions };
}
