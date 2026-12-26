import type { SourcePath, Version } from "@/lib/latex/types";
import type { Numbering } from "@/lib/bibliography/types";

declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };
export type FigurePath = Brand<string, "FigurePath">;
export type FloatLabel = Brand<string, "FloatLabel">;
export type FigureRevision = Brand<string, "FigureRevision">;
export type FigureUndo = Brand<string, "FigureUndo">;
export type FloatFacts = Record<string, { number: string; page: string }>;

export interface Site { path: SourcePath; line: number; text: string; inPdf: boolean }
export type FileType = "png" | "jpg" | "pdf" | "gif" | "svg" | "eps" | "other";
export interface FigureFile { path: FigurePath; type: FileType; bytes: number; modifiedMs: number; origin: string | null }
export interface Include { raw: string; line: number; file:
  | { kind: "library"; path: FigurePath }
  | { kind: "outside"; path: string }
  | { kind: "missing" }
  | { kind: "macro" } }
export type Use = { kind: "inPdf"; number: string; page: string } | { kind: "waiting" } | { kind: "planned" };
export interface Placement {
  id: string; kind: "figure" | "table"; env: string; at: Site; endLine: number;
  includes: Include[]; caption: string | null; captionSource: string | null; label: FloatLabel | null; partLabels: FloatLabel[];
  refs: Site[]; use: Use; heading: string | null;
}
export interface Wanted { at: Site; text: string; heading: string | null }
export interface Heading { label: string; title: string; chapter: string; level: 0 | 1 | 2 | 3; plan: SourcePath | null; prose: SourcePath | null }
export type Problem =
  | { kind: "missingFile"; raw: string; at: Site }
  | { kind: "caseMismatch"; raw: string; actual: FigurePath; at: Site }
  | { kind: "duplicateLabel"; label: FloatLabel; sites: Site[] }
  | { kind: "unresolvedRef"; label: string; sites: Site[] }
  | { kind: "missingLabel" | "noCaption" | "labelBeforeCaption" | "wrongPrefix" | "unclosed"; at: Site }
  | { kind: "fileUsedTwice"; file: FigurePath; sites: Site[] }
  | { kind: "unsupportedType"; file: FigurePath; at: Site };
export interface FigureLibrary {
  revision: FigureRevision; agentWorking: boolean; numbering: Numbering;
  files: FigureFile[]; placements: Placement[]; unplaced: FigurePath[]; wanted: Wanted[];
  headings: Heading[]; folders: string[]; problems: Problem[]; versions: Record<string, Version>;
}
export type FigureCommand =
  | { type: "add"; folder: string; name: string; data: string }
  | { type: "place"; file: FigurePath; heading: string; into: "plan" | "prose"; kind: "figure" | "table"; caption: string; label: string }
  | { type: "move"; label: FloatLabel; heading: string }
  | { type: "caption"; label: FloatLabel; caption: string }
  | { type: "undo"; token: FigureUndo };
export type FigureResult =
  | { status: "written"; subject: string; undo: FigureUndo }
  | { status: "unchanged"; subject: string }
  | { status: "undone"; subject: string }
  | { status: "held"; sectionId: string }
  | { status: "moved" }
  | { status: "refused"; message: string };

export interface Range { from: number; to: number; line: number }
export interface ScannedInclude extends Range { raw: string }
export interface ScannedCaption extends Range { source: string; short: boolean }
export interface ScannedLabel extends Range { label: string; depth: number }
export interface ScannedHeading extends Range { label: string | null; title: string; level: 0 | 1 | 2 | 3 }
export interface ScannedFloat extends Range {
  env: string; kind: "figure" | "table"; endLine: number; depth: number; closed: boolean;
  includes: ScannedInclude[]; captions: ScannedCaption[]; labels: ScannedLabel[]; heading: string | null;
}
export interface ScannedSource {
  path: SourcePath; text: string; masked: string; floats: ScannedFloat[]; includes: ScannedInclude[];
  labels: ScannedLabel[]; refs: (Range & { label: string })[]; headings: ScannedHeading[];
  wanted: (Range & { text: string; heading: string | null })[]; graphics: string[];
  environments: (Range & { name: string; opening: boolean })[];
}
