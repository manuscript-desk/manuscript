export type ItemKind = "have" | "todo" | "figure" | "note";

export interface PlanItem {
  id: string;
  kind: ItemKind;
  label: string | null;
  text: string;
  line: number;
  endLine: number;
  depth: number;
  inlineTodos: number;
}

export interface ProseBlock {
  line: number;
  endLine: number;
  text: string;
  words: number;
}

export interface Counts {
  have: number;
  todo: number;
  figure: number;
  note: number;
  words: number;
}

export interface SourceLocation {
  file: string;
  line: number;
  endLine: number;
}

export interface Section {
  id: string;
  level: 1 | 2 | 3;
  title: string;
  label: string | null;
  file: string;
  line: number;
  endLine: number;
  planLocation: SourceLocation | null;
  proseLocation: SourceLocation | null;
  items: PlanItem[];
  prose: ProseBlock[];
  children: Section[];
  counts: Counts;
}

export interface Chapter {
  id: string;
  order: number;
  title: string;
  label: string | null;
  file: string;
  line: number;
  endLine: number;
  planLocation: SourceLocation | null;
  proseLocation: SourceLocation | null;
  items: PlanItem[];
  prose: ProseBlock[];
  sections: Section[];
  counts: Counts;
}

export interface Thesis {
  title: string | null;
  subtitle: string | null;
  author: string | null;
  chapters: Chapter[];
  counts: Counts;
}

export type HunkLine = { type: "context" | "add" | "del"; text: string };

export type Decision = "pending" | "kept" | "undone";

export interface Hunk {
  id: string;
  header: string;
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: HunkLine[];
  decision: Decision;
}

export interface FileChange {
  path: string;
  status: "added" | "modified" | "deleted";
  binary: boolean;
  drift: boolean;
  hunks: Hunk[];
}

export type WritingFocus = { kind: "map" } | { kind: "section"; id: string };
