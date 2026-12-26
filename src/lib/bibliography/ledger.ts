import type { WorkspaceStatus, SourcePath } from "@/lib/latex/types";
import { latexToText } from "@/lib/thesis/latex";
import { scanText } from "./cites";
import { entryLabel, normaliseDoi, parseLibrary } from "./library";
import type { Bibliography, CiteKey, CiteSite, Entry, EntryEvidence, Numbering } from "./types";

export function numberingOf(status: WorkspaceStatus, hasFacts: boolean): Numbering {
  const { build, versions } = status;
  const shown = build.shown;
  if (!shown || !hasFacts) return { state: "none" };
  if (build.running || build.queued) return { state: "behind", build: shown.id };
  if (build.last && build.last.outcome.kind !== "built") return { state: "failed", build: shown.id };
  if (Object.keys(versions).length !== Object.keys(shown.sources).length || Object.entries(versions).some(([file, version]) => shown.sources[file] !== version)) return { state: "behind", build: shown.id };
  return { state: "current", build: shown.id };
}

export function deriveLedger(input: {
  sources: { path: SourcePath; text: string }[];
  library: string | null;
  papers: Set<string>;
  notes: Set<string>;
  status: WorkspaceStatus;
  evidence?: ReadonlyMap<CiteKey, EntryEvidence>;
}): Omit<Bibliography, "revision"> {
  const { build, versions } = input.status;
  const shown = build.shown;
  const citations = shown?.outcome.kind === "built" ? shown.outcome.citations : null;
  const numbering = numberingOf(input.status, citations !== null);
  const included = new Set<string>(citations?.inputs);
  const sites: CiteSite[] = input.sources.flatMap((source) => {
    const lines = source.text.split("\n");
    return scanText(source.text).map(({ line, column, cite }) => ({
      path: source.path, line, column, command: cite.command, keys: cite.keys, text: lines[line - 1], inPdf: included.has(source.path),
    }));
  }).sort((a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.column - b.column);
  const parsed = input.library === null ? { entries: [], problems: [{ kind: "unreadableLibrary" as const, line: 1 }] } : parseLibrary(input.library);
  const entries: Entry[] = [];
  const known = new Set<string>();
  for (const entry of parsed.entries) {
    if (known.has(entry.key)) continue;
    known.add(entry.key);
    const uses = sites.filter((site) => site.keys.includes(entry.key) || site.command === "nocite" && site.keys.some((key) => key === "*"));
    const number = citations && Object.hasOwn(citations.numbers, entry.key) ? citations.numbers[entry.key] : undefined;
    const use: Entry["use"] = number !== undefined ? { kind: "numbered", number } : uses.some((site) => site.inPdf) ? { kind: "waiting" } : uses.length ? { kind: "planned" } : { kind: "unused" };
    entries.push({ key: entry.key, type: entry.type, line: entry.line, label: entryLabel(entry.fields), title: latexToText(entry.fields.title ?? ""),
      container: latexToText(entry.fields.journal || entry.fields.booktitle || "") || null, year: entry.fields.year || entry.fields.date?.slice(0, 4) || null,
      doi: normaliseDoi(entry.fields.doi ?? ""), paper: input.papers.has(`${entry.key}.pdf`), notes: input.notes.has(`${entry.key}.md`), use,
      evidence: input.evidence?.get(entry.key) ?? null });
  }
  const order = { numbered: 0, waiting: 1, planned: 2, unused: 3 };
  entries.sort((a, b) => order[a.use.kind] - order[b.use.kind] || (a.use.kind === "numbered" && b.use.kind === "numbered" ? a.use.number - b.use.number : a.label.localeCompare(b.label)));
  const missing = new Map(sites.flatMap((site) => site.keys.filter((key) => !(site.command === "nocite" && key === "*"))).filter((key) => !known.has(key)).map((key) => [key, { kind: "missing" as const, key }]));
  return { agentWorking: input.status.run.working, numbering, entries, sites, problems: [...parsed.problems, ...missing.values()], versions, pdfInputs: citations?.inputs ?? [] };
}
