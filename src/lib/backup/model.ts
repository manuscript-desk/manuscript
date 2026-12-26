import { isStorageArtifact } from "../workspace/names.ts";
import { ID_PATTERN } from "../../experiment-map/canvas/types";

type Brand<T, Name> = T & { readonly __brand: Name };
export type RelPath = Brand<string, "RelPath">;
export type Digest = Brand<string, "Digest">;
export type GenerationId = Brand<string, "GenerationId">;

const DOCUMENT_DIRS = ["thesis", "notes", "references", "figures", "findings", "sources"];
export const CAPTURE_ROOTS = [...DOCUMENT_DIRS, "project-words.txt"];
export const MAIN = "thesis/main.tex";
export const PDF = "Manuscript.pdf";
export const GENERATION_ID = /^\d{4}-\d{2}-\d{2}_\d{2}-\d{2}-\d{2}Z-[a-f0-9]{4,8}$/;
export const SHA256 = /^[a-f0-9]{64}$/;

const INTERMEDIATE = /(?:\.(?:aux|log|fls|fdb_latexmk|synctex\.gz|bbl|bcf|blg|out|toc|lof|lot|run\.xml|nav|snm|vrb|tmp|swp)|~)$/;

export function backupPathKind(relative: string): "directory" | "file" | "document" | null {
  if (/[\\\u0000-\u001f\u007f]/.test(relative)) return null;
  const parts = relative.split("/");
  const folded = parts.map((part) => part.normalize("NFC").toUpperCase().toLowerCase());
  if (folded.some((part) => !part || part.startsWith(".") || isStorageArtifact(part) || part === "node_modules" ||
      INTERMEDIATE.test(part))) return null;
  const [top, second, third, fourth] = parts;
  if (DOCUMENT_DIRS.includes(top)) {
    if (top === "thesis" && /^build(?:-|$)/.test(folded[1] ?? "")) return null;
    return parts.length === 1 ? "directory" : "document";
  }
  if (relative === "project-words.txt" || relative === "manuscript/canvas/board.json") return "file";
  if (relative === "manuscript/canvas" || relative === "manuscript/canvas/cards") return "directory";
  if (top === "manuscript" && second === "canvas" && third === "cards" && parts.length === 4 &&
      fourth.endsWith(".json") && ID_PATTERN.test(fourth.slice(0, -5))) return "file";
  return null;
}

export function parseBackupPath(relative: string): RelPath | null {
  const kind = backupPathKind(relative);
  return kind === "document" || kind === "file" ? relative as RelPath : null;
}

export function parseIcloudPlaceholder(name: string): string | null {
  const match = /^\.(.+)\.icloud$/.exec(name);
  return match && match[1] !== "." && match[1] !== ".." && !/[\/\\\u0000]/.test(match[1]) ? match[1] : null;
}

export function isFinderMetadata(name: string): boolean {
  return name === ".DS_Store" || name.startsWith("._");
}

export interface FileEntry { path: RelPath; bytes: number; digest: Digest }
export interface PdfEntry { build: string; builtAt: string; bytes: number; digest: Digest }
export interface Sealed {
  format: 1;
  id: GenerationId;
  parent: GenerationId | null;
  writerId: string;
  capturedAt: string;
  fingerprint: Digest;
  fileCount: number;
  totalBytes: number;
  pdf: PdfEntry | null;
  files: FileEntry[];
}

export function shouldHoldForMassDeletion(
  prev: ReadonlyMap<string, { bytes: number }>,
  next: ReadonlyMap<string, { bytes: number }>,
): boolean {
  if ((prev.get(MAIN)?.bytes ?? 0) > 0 && (next.get(MAIN)?.bytes ?? 0) === 0) return true;
  let deleted = 0;
  for (const file of prev.keys()) if (!next.has(file)) deleted++;
  return prev.size >= 5 && deleted >= 5 && deleted / prev.size >= 0.3;
}

type HistoryEntry = Pick<Sealed, "id" | "capturedAt" | "totalBytes">;
export function expiredHistory(
  history: ReadonlyMap<GenerationId, HistoryEntry>,
  latest: Pick<Sealed, "parent">,
  maxDays = 7,
  maxBytes = 512 * 1024 * 1024,
): GenerationId[] {
  const optional = [...history.values()].filter(({ id }) => id !== latest.parent)
    .sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt) || b.id.localeCompare(a.id));
  const days = new Set<string>();
  const keep = new Set<GenerationId>();
  let total = latest.parent ? history.get(latest.parent)?.totalBytes ?? 0 : 0;
  if (latest.parent) keep.add(latest.parent);
  for (const entry of optional) {
    const day = new Date(entry.capturedAt).toISOString().slice(0, 10);
    if (days.has(day) || days.size >= maxDays) continue;
    days.add(day);
    keep.add(entry.id);
    total += entry.totalBytes;
  }
  for (const entry of optional.slice().reverse()) {
    if (total <= maxBytes) break;
    if (keep.delete(entry.id)) total -= entry.totalBytes;
  }
  return optional.filter(({ id }) => !keep.has(id)).map(({ id }) => id);
}

export const QUIET_MS = 60_000;
export const MAX_WAIT_MS = 5 * 60_000;
export const MIN_GAP_MS = 60_000;
interface Schedule {
  lastPass: number | null;
  firstChange: number | null;
  lastChange: number | null;
  failures: number;
  retryAt: number | null;
}
export const EMPTY_SCHEDULE: Schedule = { lastPass: null, firstChange: null, lastChange: null, failures: 0, retryAt: null };

export function stepSchedule(previous: Schedule, { now, changed, periodic, forced }: {
  now: number; changed: boolean; periodic?: boolean; forced?: boolean;
}): { schedule: Schedule; run: boolean } {
  const schedule = changed ? { ...previous, firstChange: previous.firstChange ?? now, lastChange: now } : previous;
  if (forced || schedule.lastPass === null) return { schedule, run: true };
  if (schedule.retryAt !== null) return { schedule, run: now >= schedule.retryAt };
  if (now - schedule.lastPass < MIN_GAP_MS) return { schedule, run: false };
  const { firstChange, lastChange } = schedule;
  const run = firstChange === null || lastChange === null
    ? !!periodic
    : now - lastChange >= QUIET_MS || now - firstChange >= MAX_WAIT_MS;
  return { schedule, run };
}

export function markPassComplete(schedule: Schedule, now: number, success: boolean): Schedule {
  if (success) return { ...EMPTY_SCHEDULE, lastPass: now };
  const failures = Math.min(schedule.failures + 1, 5);
  return { ...schedule, lastPass: now, failures, retryAt: now + Math.min(60_000 * 2 ** (failures - 1), 900_000) };
}

export interface Layout {
  latest: Sealed | null;
  history: Map<GenerationId, Sealed>;
  stage: { kind: "none" | "partial-owned" } | { kind: "sealed"; seal: Sealed };
  retiring: "none" | "owned-retiring";
}
export type Step = { kind: "stable" | "pause" | "finish-retire" | "remove-partial" }
  | { kind: "archive-latest" | "install"; id: GenerationId };

export function nextStep({ latest, history, stage, retiring }: Layout): Step {
  if (retiring === "owned-retiring") return { kind: "finish-retire" };
  if (stage.kind === "partial-owned") {
    return { kind: latest || history.size === 0 ? "remove-partial" : "pause" };
  }
  if (stage.kind === "sealed") {
    const { id, parent } = stage.seal;
    if (latest) {
      return parent === latest.id && !history.has(latest.id)
        ? { kind: "archive-latest", id: latest.id } : { kind: "pause" };
    }
    return (parent === null ? history.size === 0 : history.has(parent))
      ? { kind: "install", id } : { kind: "pause" };
  }
  return { kind: !latest && history.size ? "pause" : "stable" };
}
