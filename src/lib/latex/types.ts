declare const brand: unique symbol;
type Brand<T, B extends string> = T & { readonly [brand]: B };

/** A repo-relative POSIX path that passed `confineSource` on the server. Only the server mints one. */
export type SourcePath = Brand<string, "SourcePath">;

/** The SHA-256 hex digest of exact file bytes. Equal versions mean equal bytes. */
export type Version = Brand<string, "Version">;

/** `<server start ms>-<sequence>`, so ids sort by age within one server process. */
export type BuildId = Brand<string, "BuildId">;

export interface SourceAt {
  path: string;
  line: number;
}

export type SourceRole = "main" | "preamble" | "metadata" | "frontmatter" | "chapter" | "bibliography" | "other";

export interface SourceFile {
  path: SourcePath;
  role: SourceRole;
  /** The working copy differs from HEAD. */
}

/** `thesis/main.tex` first, then the order `main.tex` reaches each file, then the rest by path. */
export interface SourceList {
  files: SourceFile[];
}

export interface SourceText {
  path: SourcePath;
  text: string;
  version: Version;
  /** False when the bytes are not valid UTF-8 or the file is over the size limit. */
  editable: boolean;
}

export interface SaveRequest {
  path: SourcePath;
  /** The text the page and the disk last agreed on: the merge base. */
  base: string;
  text: string;
  /** "refuse" answers conflict; "mine" resolves only the overlapping lines in the author's favour. */
  onConflict: "refuse" | "mine";
}

export type SaveResult =
  /** On disk now as `version`. `merged` is the disk text when the disk had moved and the merge changed what was sent. */
  | { status: "saved"; version: Version; merged: string | null }
  /** A run works. Nothing was written. Send it again when the run ends. */
  | { status: "held"; sectionId: string }
  /** The disk moved over the same lines. Nothing was written. */
  | { status: "conflict"; disk: SourceText }
  /** The file is gone from disk. Nothing was written. */
  | { status: "gone" };

export type RunState = { working: false } | { working: true; runId: string; sectionId: string };

export interface Diagnostic {
  severity: "error" | "warning";
  origin: "latex" | "biber";
  /** Null when the log names no file the tab can open. */
  file: SourcePath | null;
  /** 1-based; null when the log gives no line. */
  line: number | null;
  message: string;
  /** The context TeX prints after `l.<n>`, when there is one. */
  context: string | null;
}

export interface BuildCitations {
  numbers: Record<string, number>;
  inputs: SourcePath[];
}

export type BuildOutcome =
  /** A fresh PDF exists. `diagnostics` may hold errors, because nonstopmode keeps going. */
  | { kind: "built"; pages: number; bytes: number; diagnostics: Diagnostic[]; citations: BuildCitations | null; floats: Record<string, { number: string; page: string }> | null }
  /** latexmk ran and made no fresh PDF. */
  | { kind: "failed"; diagnostics: Diagnostic[]; logTail: string }
  /** latexmk did not run to an end: missing, killed after the time limit, or the spawn failed. */
  | { kind: "crashed"; message: string };

export interface BuildRecord {
  id: BuildId;
  startedAt: string;
  durationMs: number;
  /** The version of each listed source as the build began, keyed by `SourcePath`. */
  sources: Record<string, Version>;
  outcome: BuildOutcome;
}

export interface BuildStatus {
  running: { id: BuildId; startedAt: string } | null;
  /** A change arrived during the running build, so one more build follows it. */
  queued: boolean;
  last: BuildRecord | null;
  /** The newest build whose outcome is "built": the PDF on screen. Kept when a later build fails. */
  shown: BuildRecord | null;
}

/** What the page polls. Each poll also asks for a build when the sources moved since the last build began. */
export interface WorkspaceStatus {
  run: RunState;
  build: BuildStatus;
  /** The version of every editable source, keyed by `SourcePath`. */
  versions: Record<string, Version>;
}

/** PDF points (1/72 in) from the page's top-left corner, the frame `synctex` uses. */
export interface PdfBox {
  page: number;
  left: number;
  top: number;
  width: number;
  height: number;
}

export type SyncRequest =
  | { to: "pdf"; build: BuildId; path: SourcePath; line: number; column: number }
  | { to: "source"; build: BuildId; page: number; x: number; y: number };

export type SyncResult =
  /** `stale` is true when the file changed after the build began, so the box may be a line or two off. */
  | { to: "pdf"; boxes: PdfBox[]; stale: boolean }
  | { to: "source"; path: SourcePath; line: number; stale: boolean }
  | { to: "nothing"; reason: string };
