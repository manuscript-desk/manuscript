import { createHash } from "node:crypto";
import type { FileChange, Hunk, HunkLine } from "@/lib/types";
import { isStoragePath } from "../workspace/names.ts";
import { gitText, type Git } from "./repository";

const ZERO_SHA = /^0+$/;

export interface ParsedHunk extends Hunk {
  raw: string;
}

export interface ParsedFile {
  change: FileChange;
  header: string;
  hunks: ParsedHunk[];
  oldSha: string | null;
  newSha: string | null;
  oldMode: string;
  newMode: string;
}

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/;

function hunkId(file: string, lines: HunkLine[], seen: Map<string, number>): string {
  const hash = createHash("sha1");
  hash.update(file);
  for (const line of lines) hash.update(`\n${line.type}\0${line.text}`);
  const id = hash.digest("hex").slice(0, 12);
  const count = (seen.get(id) ?? 0) + 1;
  seen.set(id, count);
  return count === 1 ? id : `${id}-${count}`;
}

interface RawEntry {
  path: string;
  status: FileChange["status"];
  oldMode: string;
  newMode: string;
  oldSha: string | null;
  newSha: string | null;
}

function parsePatch(entry: RawEntry, patch: string, wholePdf = false): ParsedFile {
  const file = entry.path;
  const rows = patch.split("\n");
  if (rows[rows.length - 1] === "") rows.pop();
  const first = rows.findIndex((row) => row.startsWith("@@"));
  const header = first === -1 ? rows.join("\n") : rows.slice(0, first).join("\n");
  const hunks: ParsedHunk[] = [];
  const seen = new Map<string, number>();
  let current: { head: string; match: RegExpMatchArray; lines: HunkLine[]; raw: string[] } | null = null;

  const close = () => {
    if (!current) return;
    const { match, lines } = current;
    hunks.push({
      id: hunkId(file, lines, seen),
      header: current.head,
      oldStart: Number(match[1]),
      oldLines: match[2] === undefined ? 1 : Number(match[2]),
      newStart: Number(match[3]),
      newLines: match[4] === undefined ? 1 : Number(match[4]),
      lines,
      decision: "pending",
      raw: current.raw.join("\n") + "\n",
    });
    current = null;
  };

  if (first !== -1) {
    for (const row of rows.slice(first)) {
      const match = row.match(HUNK_HEADER);
      if (match) {
        close();
        current = { head: row, match, lines: [], raw: [row] };
        continue;
      }
      if (!current) continue;
      current.raw.push(row);
      if (row.startsWith("\\")) continue;
      const mark = row[0];
      const type = mark === "+" ? "add" : mark === "-" ? "del" : "context";
      current.lines.push({ type, text: row.slice(1) });
    }
    close();
  }

  const binary = wholePdf || first === -1 && /^(?:Binary files .* differ|GIT binary patch)$/m.test(patch);
  if (binary || first === -1) {
    const id = `${binary ? "binary" : "file"}-${createHash("sha1").update(`${file}\0${entry.newSha ?? ""}`).digest("hex").slice(0, 12)}`;
    hunks.push({
      id,
      header: binary ? "Binary file" : "Whole file",
      oldStart: 0,
      oldLines: 0,
      newStart: 0,
      newLines: 0,
      lines: [],
      decision: "pending",
      raw: "",
    });
  }

  const publicHunks: Hunk[] = hunks.map((hunk) => {
    const { raw, ...rest } = hunk;
    void raw;
    return rest;
  });
  return {
    change: { path: file, status: entry.status, binary, drift: false, hunks: publicHunks },
    header,
    hunks,
    oldSha: entry.oldSha,
    newSha: entry.newSha,
    oldMode: entry.oldMode,
    newMode: entry.newMode,
  };
}

async function rawEntries(git: Git, base: string, head: string, paths?: string[]): Promise<RawEntry[]> {
  const args = ["diff-tree", "-r", "--raw", "--no-renames", "-z", base, head, "--"];
  const out = await gitText(git, paths ? ["--literal-pathspecs", ...args, ...paths] : args);
  const parts = out.split("\0").filter(Boolean);
  const entries: RawEntry[] = [];
  for (let i = 0; i + 1 < parts.length; i += 2) {
    if (isStoragePath(parts[i + 1])) continue;
    const meta = parts[i].replace(/^:/, "").split(" ");
    const [oldMode, newMode, oldSha, newSha, code] = meta;
    const status = code === "A" ? "added" : code === "D" ? "deleted" : "modified";
    entries.push({
      path: parts[i + 1],
      status,
      oldMode,
      newMode,
      oldSha: ZERO_SHA.test(oldSha) ? null : oldSha,
      newSha: ZERO_SHA.test(newSha) ? null : newSha,
    });
  }
  return entries.sort((a, b) => a.path.localeCompare(b.path));
}

export async function parsedDiff(git: Git, base: string, head: string, paths?: string[]): Promise<ParsedFile[]> {
  if (paths && paths.length === 0) return [];
  const entries = await rawEntries(git, base, head, paths);
  const files: ParsedFile[] = [];
  for (const entry of entries) {
    if (/^figures\/.*\.pdf$/i.test(entry.path)) {
      files.push(parsePatch(entry, "", true));
      continue;
    }
    const patch = await gitText(git, [
      "--literal-pathspecs",
      "diff", "--no-color", "--no-ext-diff", "--no-textconv", "--no-renames", "-U3", base, head, "--", entry.path,
    ]);
    files.push(parsePatch(entry, patch));
  }
  return files;
}
