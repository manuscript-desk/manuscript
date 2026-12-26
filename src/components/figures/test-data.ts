import type { BuildId, SourcePath } from "@/lib/latex/types";
import type { FigureLibrary, FigureFile, FigurePath, FloatLabel, Placement } from "@/lib/figures/types";

export const file: FigureFile = { path: "unused.png" as FigurePath, type: "png", bytes: 9, modifiedMs: 1, origin: "Original report." };
export const placement: Placement = { id: "one", kind: "figure", env: "figure", at: { path: "thesis/plans/one.tex" as SourcePath, line: 4, text: "\\begin{figure}", inPdf: false }, endLine: 8,
  includes: [{ raw: "placed.png", line: 6, file: { kind: "library", path: "placed.png" as FigurePath } }], caption: "A bold caption.", captionSource: "A \\textbf{bold} caption.", label: "fig:one" as FloatLabel, partLabels: [], refs: [], use: { kind: "planned" }, heading: "sec:one" };
export const library: FigureLibrary = { revision: "a".repeat(64) as FigureLibrary["revision"], agentWorking: false, numbering: { state: "current", build: "1760000000000-1" as BuildId }, files: [file, { ...file, path: "placed.png" as FigurePath }], placements: [placement], unplaced: [file.path], wanted: [{ at: { ...placement.at, line: 10 }, text: "A wanted diagram.", heading: "sec:one" }], headings: [{ label: "sec:one", title: "One", chapter: "Chapter", level: 1, plan: placement.at.path, prose: "thesis/prose/one.tex" as SourcePath }], folders: ["", "diagrams"], problems: [], versions: {} };
