import fs from "node:fs";
import path from "node:path";
import { expect, it } from "vitest";
import type { BuildId, BuildRecord, SourcePath, Version, WorkspaceStatus } from "@/lib/latex/types";
import { deriveLedger } from "./ledger";

const library = fs.readFileSync(path.join(import.meta.dirname, "fixtures/library.bib"), "utf8");
const file = "thesis/prose.tex" as SourcePath;
const plan = "thesis/plan.tex" as SourcePath;
const record: BuildRecord = { id: "1760000000000-1" as BuildId, startedAt: "2026-11-25", durationMs: 1, sources: { [file]: "v1" as Version },
  outcome: { kind: "built", pages: 1, bytes: 1, diagnostics: [], floats: null, citations: { numbers: { song2023eeg: 2 }, inputs: [file] } } };
const status: WorkspaceStatus = { run: { working: false }, versions: record.sources, build: { shown: record, last: record, running: null, queued: false } };
const input = { library, sources: [{ path: file, text: "A \\cite{song2023eeg,missing}.\nAgain \\cite{missing}." }, { path: plan, text: "Plan \\cite{rashid2018eeg}." }], papers: new Set(["song2023eeg.pdf"]), notes: new Set<string>(), status };

it("derives numbered, waiting, planned and unused sources and deduplicates missing keys", () => {
  const ledger = deriveLedger(input);
  expect(ledger.numbering).toEqual({ state: "current", build: record.id });
  expect(ledger.entries.map((entry) => [entry.key, entry.use])).toEqual([["song2023eeg", { kind: "numbered", number: 2 }], ["rashid2018eeg", { kind: "planned" }]]);
  expect(ledger.problems).toEqual([{ kind: "missing", key: "missing" }]);
  expect(ledger.sites[0]).toMatchObject({ path: plan, inPdf: false });
  expect(deriveLedger({ ...input, sources: [{ path: file, text: "\\cite{rashid2018eeg}" }] }).entries[1].use).toEqual({ kind: "waiting" });
  expect(deriveLedger({ ...input, sources: [] }).entries[1].use).toEqual({ kind: "unused" });
});

it("distinguishes old records, queued builds, changed sources and a failed latest build", () => {
  expect(deriveLedger({ ...input, status: { ...status, build: { ...status.build, shown: null } } }).numbering).toEqual({ state: "none" });
  expect(deriveLedger({ ...input, status: { ...status, build: { ...status.build, queued: true } } }).numbering.state).toBe("behind");
  expect(deriveLedger({ ...input, status: { ...status, versions: { [file]: "v2" as Version } } }).numbering.state).toBe("behind");
  const failed: BuildRecord = { ...record, outcome: { kind: "crashed", message: "Failed" } };
  expect(deriveLedger({ ...input, status: { ...status, build: { ...status.build, last: failed } } }).numbering).toEqual({ state: "failed", build: record.id });
  expect(deriveLedger({ ...input, status: { ...status, run: { working: true, runId: "run", sectionId: "section" } } }).agentWorking).toBe(true);
});

it("treats only nocite's star as a wildcard and never inherits a number from Object", () => {
  const ledger = deriveLedger({ ...input, library: library.replace("song2023eeg", "constructor"), sources: [{ path: file, text: "\\nocite{*}\n\\cite{*}" }] });
  expect(ledger.problems).toEqual([{ kind: "missing", key: "*" }]);
  expect(ledger.entries.find((entry) => entry.key === "constructor")?.use).toEqual({ kind: "waiting" });
});
