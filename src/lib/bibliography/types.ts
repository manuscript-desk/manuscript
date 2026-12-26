import type { BuildId, SourcePath, Version } from "@/lib/latex/types";

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

export type CiteKey = Brand<string, "CiteKey">;
export type Revision = Brand<string, "Revision">;
export type UndoToken = Brand<string, "UndoToken">;

export interface LineAnchor { path: SourcePath; line: number; text: string }
export interface CiteTarget { kind: "sentence" | "item"; anchor: LineAnchor; text: string; heading: string }
export interface CiteSite {
  path: SourcePath;
  line: number;
  column: number;
  command: string;
  keys: CiteKey[];
  text: string;
  inPdf: boolean;
}

export type Use =
  | { kind: "numbered"; number: number }
  | { kind: "waiting" }
  | { kind: "planned" }
  | { kind: "unused" };

export interface Entry {
  key: CiteKey;
  type: string;
  line: number;
  label: string;
  title: string;
  container: string | null;
  year: string | null;
  doi: string | null;
  paper: boolean;
  notes: boolean;
  use: Use;
  /** Null when the entry has no PDF, no note and no record check, so a fresh library stays quiet. */
  evidence: EntryEvidence | null;
}

export type RecordField = "type" | "title" | "authors" | "year" | "host" | "container" | "volume" | "issue" | "firstPage";

export const RECORD_FIELD_LABELS: Record<RecordField, string> = {
  type: "type", title: "title", authors: "authors", year: "year", host: "URL host", container: "container", volume: "volume", issue: "issue", firstPage: "first page",
};

export interface PageRange { first: number; last: number }

/** Only check_source fetches the record, so an entry nobody checked, or one edited since, is not checked. */
export type RecordEvidence =
  | { state: "not-checked" }
  | { state: "matches"; source: "doi.org" | "page"; readAt: string }
  | { state: "differs"; source: "doi.org" | "page"; readAt: string; fields: RecordField[] };

/**
 * "store": the workspace evidence folder is not a plain folder, so nothing is checked or saved; "failed": the check
 * could not finish and runs again a few minutes later.
 */
export type NotCheckedReason = "store" | "failed";

export type PdfEvidence =
  | { state: "not-checked"; reason?: NotCheckedReason }
  | { state: "none" }
  | { state: "same-paper" }
  | { state: "doubtful"; reasons: string[] }
  | { state: "different-paper" }
  | { state: "no-author" }
  | { state: "no-text" }
  | { state: "unreadable"; reason: string };

export interface QuoteMiss {
  quote: string;
  at: PageRange;
  state: "not-found" | "other-page" | "too-short" | "too-long";
  /** Where the words are when they are on another page than the note states. */
  foundAt?: PageRange;
}

export type QuoteEvidence =
  | { state: "none" }
  | { state: "not-checked"; lines: number; reason: "no-pdf" | "pdf" | "pending" | NotCheckedReason }
  /** The note is not read, for example because it is a link or too large, so its lines are not counted. */
  | { state: "not-checked"; lines: null; reason: "note"; detail: string }
  | { state: "checked"; found: number; notFound: QuoteMiss[] };

/**
 * The PDF and quote parts are derived from the entry, its PDF and its note; the record part is the one stored verdict,
 * which only check_source writes and the app cannot derive again.
 */
export interface EntryEvidence { record: RecordEvidence; pdf: PdfEvidence; quotes: QuoteEvidence }

export type Numbering =
  | { state: "none" }
  | { state: "current"; build: BuildId }
  | { state: "behind"; build: BuildId }
  | { state: "failed"; build: BuildId };

export type Problem =
  | { kind: "missing"; key: CiteKey }
  | { kind: "duplicateKey"; key: CiteKey; lines: number[] }
  | { kind: "duplicateDoi"; doi: string; keys: CiteKey[] }
  | { kind: "unreadableLibrary"; line: number };

export interface Bibliography {
  revision: Revision;
  agentWorking: boolean;
  numbering: Numbering;
  entries: Entry[];
  sites: CiteSite[];
  problems: Problem[];
  versions: Record<string, Version>;
  /** The sources TeX read for the shown PDF. */
  pdfInputs: SourcePath[];
}

export type BibCommand =
  | { type: "cite"; key: CiteKey; at: LineAnchor }
  | { type: "uncite"; key: CiteKey; at: LineAnchor & { column: number } }
  | { type: "add"; doi: string }
  | { type: "remove"; key: CiteKey }
  | { type: "undo"; token: UndoToken };

export type BibResult =
  | { status: "written"; key: CiteKey; undo: UndoToken; warnings?: string[] }
  | { status: "unchanged"; key: CiteKey }
  | { status: "held"; sectionId: string }
  | { status: "moved" }
  | { status: "refused"; message: string };
