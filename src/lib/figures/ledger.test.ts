import { expect, it } from "vitest";
import type { BuildId, BuildRecord, SourcePath, Version, WorkspaceStatus } from "@/lib/latex/types";
import { floatBlock } from "./place";
import { deriveLibrary } from "./ledger";
import { scanSource } from "./scan";
import type { FigureFile, FigurePath } from "./types";

const prose = "thesis/prose/one.tex" as SourcePath;
const plan = "thesis/plans/one.tex" as SourcePath;
const block = (label: string, file = "one.png") => floatBlock({ file: file as FigurePath, kind: "figure", caption: "One caption.", label });
const files = ["one.png", "two.png", "three.png", "unused.png"].map((path): FigureFile => ({ path: path as FigurePath, type: "png", bytes: 1, modifiedMs: 1, origin: null }));
const record: BuildRecord = { id: "1760000000000-1" as BuildId, startedAt: "2026-11-25", durationMs: 1, sources: { [prose]: "v1" as Version, [plan]: "v2" as Version },
  outcome: { kind: "built", pages: 1, bytes: 1, diagnostics: [], citations: { numbers: {}, inputs: [prose] }, floats: { "fig:one": { number: "2.3", page: "iv" }, "fig:three": { number: "9.9", page: "9" } } } };
const status: WorkspaceStatus = { run: { working: false }, versions: record.sources, build: { shown: record, last: record, running: null, queued: false } };
const sources = [scanSource("thesis/preamble.tex" as SourcePath, String.raw`\graphicspath{{../figures/}}`), scanSource(prose, block("fig:one") + "\n" + block("fig:two", "two.png") + "\n" + String.raw`\ref{fig:one}`), scanSource(plan, String.raw`\section{One}\label{sec:one}` + "\n" + block("fig:three", "three.png") + "\n" + String.raw`\item \textbf{Figure:} A wanted diagram.`)];

it("derives numbered, waiting, planned, unplaced and wanted groups and joined headings", () => {
  const ledger = deriveLibrary({ sources: [...sources, scanSource(prose, String.raw`\section{One}\label{sec:one}`)], files, status });
  expect(ledger.placements.map((placement) => placement.use)).toEqual([{ kind: "inPdf", number: "2.3", page: "iv" }, { kind: "waiting" }, { kind: "planned" }]);
  expect(ledger.placements[0].refs).toMatchObject([{ path: prose }]);
  expect(ledger.unplaced).toEqual(["unused.png"]);
  expect(ledger.wanted).toMatchObject([{ text: "A wanted diagram.", heading: "sec:one" }]);
  expect(ledger.headings).toEqual([{ label: "sec:one", title: "One", chapter: "", level: 1, plan, prose }]);
  const chaptered = deriveLibrary({ sources: [scanSource(plan, String.raw`\chapter{Methods}\label{chap:methods}` + "\n" + String.raw`\section{Results}\label{sec:results}`)], files, status });
  expect(chaptered.headings.map((heading) => [heading.label, heading.chapter])).toEqual([["chap:methods", "Methods"], ["sec:results", "Methods"]]);
  expect(ledger.problems.map((problem) => problem.kind)).not.toContain("unresolvedRef");
});
it("requires an aux number and compiled membership even for an unlabelled float", () => {
  const ledger = deriveLibrary({ sources: [sources[0], scanSource(prose, block("fig:one").replace("\\label{fig:one}", ""))], files, status });
  expect(ledger.placements[0].use).toEqual({ kind: "waiting" });
  expect(ledger.problems).toContainEqual(expect.objectContaining({ kind: "missingLabel" }));
});
it("shares the none, behind and failed numbering rule", () => {
  expect(deriveLibrary({ sources, files, status }).numbering.state).toBe("current");
  expect(deriveLibrary({ sources, files, status: { ...status, build: { ...status.build, shown: null } } }).numbering.state).toBe("none");
  expect(deriveLibrary({ sources, files, status: { ...status, build: { ...status.build, queued: true } } }).numbering.state).toBe("behind");
  expect(deriveLibrary({ sources, files, status: { ...status, versions: {} } }).numbering.state).toBe("behind");
  expect(deriveLibrary({ sources, files, status: { ...status, build: { ...status.build, last: { ...record, outcome: { kind: "crashed", message: "Failed" } } } } }).numbering.state).toBe("failed");
});
it("reports missing files, case differences, duplicate labels, unresolved refs and repeated file uses", () => {
  const text = block("fig:one") + "\n" + block("fig:one") + "\n" + block("fig:case", "ONE.PNG") + "\n" + block("fig:missing", "missing.png") + String.raw`\ref{fig:unknown}`;
  const ledger = deriveLibrary({ sources: [sources[0], scanSource(plan, text)], files, status });
  expect(ledger.problems.map((problem) => problem.kind).sort()).toEqual(["caseMismatch", "duplicateLabel", "fileUsedTwice", "missingFile", "unresolvedRef"].sort());
});
it("reports caption, prefix and environment problems and unsupported images", () => {
  const svg: FigureFile = { ...files[0], path: "one.svg" as FigurePath, type: "svg" };
  const text = String.raw`\begin{figure}\includegraphics{one.png}\end{figure}` + "\n" + block("tab:wrong", "one.svg") + "\n" + String.raw`\begin{figure}
\label{fig:early}\caption{Late.}
\includegraphics{missing.png}`;
  const ledger = deriveLibrary({ sources: [sources[0], scanSource(plan, text)], files: [...files, svg], status });
  expect(new Set(ledger.problems.map((problem) => problem.kind))).toEqual(new Set(["missingLabel", "noCaption", "wrongPrefix", "unsupportedType", "labelBeforeCaption", "unclosed", "missingFile"]));
});
