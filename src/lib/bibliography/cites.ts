import { CITES, PLURAL_CITES } from "@/lib/thesis/latex";
import type { Bibliography, CiteKey, LineAnchor } from "./types";

export const CITE_MIME = "application/x-manuscript-cite";

export function citeKey(value: string): CiteKey | null {
  return value.length > 0 && value.length <= 256 && !/[\s,{}%#~\\"'()\u0000-\u001f\u007f]/.test(value) ? value as CiteKey : null;
}

// These print a name, a year, a title or a whole reference instead of the number, so a key never joins them.
const NOT_NUMBERED = new Set(["citeauthor", "Citeauthor", "citetitle", "citeyear", "fullcite", "nocite"]);

export interface RawCite {
  column: number;
  end: number;
  command: string;
  plain: boolean;
  multi: boolean;
  keys: CiteKey[];
  keysFrom: number;
  keysTo: number;
}
export type Segment = { kind: "text"; text: string } | { kind: "cite"; cite: RawCite };

function commentAt(line: string): number {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === "\\") i++;
    else if (line[i] === "%") return i;
  }
  return line.length;
}

// A group never runs past a blank line, so one half-typed command cannot swallow the rest of the file.
function groupEnd(code: string, start: number, open: string, close: string): number | null {
  let depth = 0;
  for (let i = start; i < code.length; i++) {
    if (code[i] === "\\") i++;
    else if (code[i] === "\n" && /^\n[ \t]*\n/.test(code.slice(i))) return null;
    else if (code[i] === open) depth++;
    else if (code[i] === close && --depth === 0) return i;
  }
  return null;
}

function skipSpace(code: string, i: number): number {
  while (/\s/.test(code[i] ?? "") && !/^\n[ \t]*\n/.test(code.slice(i))) i++;
  return i;
}

function keyList(code: string, from: number, to: number): CiteKey[] | null {
  const keys = code.slice(from, to).split(",").map((key) => citeKey(key.trim()));
  return keys.length && keys.every((key) => key !== null) ? keys as CiteKey[] : null;
}

function readCite(code: string, column: number, command: string, at: number): RawCite | null {
  if (PLURAL_CITES.has(command)) {
    at = skipSpace(code, at);
    for (let round = 0; round < 2 && code[at] === "("; round++) {
      const end = groupEnd(code, at, "(", ")");
      if (end === null) return null;
      at = skipSpace(code, end + 1);
    }
    const keys: CiteKey[] = [];
    let last: number | null = null;
    for (;;) {
      let next = at;
      while (code[next] === "[") {
        const end = groupEnd(code, next, "[", "]");
        if (end === null) break;
        next = skipSpace(code, end + 1);
      }
      if (code[next] !== "{") break;
      const end = groupEnd(code, next, "{", "}");
      const group = end === null ? null : keyList(code, next + 1, end);
      if (end === null || !group) break;
      keys.push(...group);
      last = end;
      at = skipSpace(code, end + 1);
    }
    return last === null ? null : { column, end: last + 1, command, plain: false, multi: true, keys, keysFrom: last, keysTo: last };
  }
  if (!CITES.has(command)) return null;
  let plain = true;
  if (code[at] === "*") { plain = false; at++; }
  at = skipSpace(code, at);
  while (code[at] === "[") {
    plain = false;
    const end = groupEnd(code, at, "[", "]");
    if (end === null) return null;
    at = skipSpace(code, end + 1);
  }
  if (code[at] !== "{") return null;
  const end = groupEnd(code, at, "{", "}");
  const keys = end === null ? null : keyList(code, at + 1, end);
  return end === null || !keys ? null : { column, end: end + 1, command, plain, multi: false, keys, keysFrom: at + 1, keysTo: end };
}

function scanCode(code: string): RawCite[] {
  const cites: RawCite[] = [];
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== "\\") continue;
    const match = /^\\([A-Za-z]+)/.exec(code.slice(i));
    if (!match) { i++; continue; }
    const column = i;
    const after = i + match[0].length;
    if (match[1] === "verb") {
      const open = code[after] === "*" ? after + 1 : after;
      const lineEnd = code.indexOf("\n", open);
      const close = code.indexOf(code[open], open + 1);
      i = close < 0 || lineEnd >= 0 && close > lineEnd ? (lineEnd < 0 ? code.length : lineEnd) : close;
      continue;
    }
    const cite = readCite(code, column, match[1], after);
    if (cite) { cites.push(cite); i = cite.end - 1; }
    else i = after - 1;
  }
  return cites;
}

export function scanCites(line: string): RawCite[] {
  return scanCode(line.slice(0, commentAt(line)));
}

/** Every citation in a whole file, including one whose key list runs onto the next line. */
export function scanText(text: string): { line: number; column: number; cite: RawCite }[] {
  const lines = text.split("\n");
  const starts: number[] = [];
  let offset = 0;
  const code = lines.map((line) => {
    starts.push(offset);
    offset += line.length + 1;
    const comment = commentAt(line);
    return line.slice(0, comment) + " ".repeat(line.length - comment);
  }).join("\n");
  return scanCode(code).map((cite) => {
    let line = 0;
    while (line + 1 < starts.length && starts[line + 1] <= cite.column) line++;
    return { line: line + 1, column: cite.column - starts[line], cite };
  });
}

/** A line can take a citation only when it leaves no group open, because the citation would land inside it. */
export function citable(line: string): boolean {
  const code = line.slice(0, commentAt(line));
  let depth = 0;
  for (let i = 0; i < code.length; i++) {
    if (code[i] === "\\") i++;
    else if (code[i] === "{") depth++;
    else if (code[i] === "}") depth = Math.max(0, depth - 1);
  }
  return depth === 0 && code.trim() !== "";
}

function citationPoint(code: string): number {
  let braces = 0;
  let math = false;
  let stop: number | null = null;
  for (let i = 0; i < code.length; i++) {
    const char = code[i];
    if (char === "\\") { i++; continue; }
    if (char === "{") braces++;
    else if (char === "}") braces = Math.max(0, braces - 1);
    else if (char === "$") math = !math;
    else if (!braces && !math && /[.!?]/.test(char) && /^[.!?]*[\s"'`’”\])]*$/.test(code.slice(i))) { stop = i; break; }
  }
  return stop ?? code.trimEnd().length;
}

export function citeInLine(line: string, key: CiteKey): string | null {
  if (!citable(line)) return null;
  const comment = commentAt(line);
  const code = line.slice(0, comment);
  const cites = scanCites(code);
  if (cites.some((cite) => cite.keys.includes(key))) return null;
  const point = citationPoint(code);
  const before = code.slice(0, point).trimEnd();
  const touching = cites.findLast((cite) => cite.end === before.length && cite.plain && !NOT_NUMBERED.has(cite.command));
  if (touching) return line.slice(0, touching.keysTo) + "," + key + line.slice(touching.keysTo);
  return before + `~\\cite{${key}}` + line.slice(before.length);
}

export function uncitedLine(line: string, column: number, key: CiteKey): string | null {
  const cite = scanCites(line).find((cite) => cite.column === column && cite.keys.includes(key));
  if (!cite || cite.multi) return null;
  if (cite.keys.filter((existing) => existing !== key).length === 0) {
    const start = /[~ ]/.test(line[cite.column - 1] ?? "") ? cite.column - 1 : cite.column;
    return line.slice(0, start) + line.slice(cite.end);
  }
  const original = line.slice(cite.keysFrom, cite.keysTo);
  const separator = original.match(/,\s*/)?.[0] ?? ",";
  const keys = cite.keys.filter((existing) => existing !== key).join(separator);
  return line.slice(0, cite.keysFrom) + keys + line.slice(cite.keysTo);
}

// A moved line is found again only when its text is unique, because a repeated plan line could be the wrong claim.
export function locate(lines: string[], at: LineAnchor): number | null {
  if (lines[at.line - 1] === at.text) return at.line - 1;
  const matches = lines.flatMap((line, index) => line === at.text ? [index] : []);
  return matches.length === 1 ? matches[0] : null;
}

export function splitCited(rendered: string, cites: RawCite[]): Segment[] {
  const result: Segment[] = [];
  let from = 0;
  for (const cite of cites) {
    if (cite.command === "nocite") continue;
    const label = `[${cite.keys.join(", ")}]`;
    const at = rendered.indexOf(label, from);
    if (at < 0) continue;
    if (at > from) result.push({ kind: "text", text: rendered.slice(from, at) });
    result.push({ kind: "cite", cite });
    from = at + label.length;
  }
  if (from < rendered.length) result.push({ kind: "text", text: rendered.slice(from) });
  return result;
}

export function chipLabel(site: RawCite, inPdf: boolean, ledger: Bibliography): { text: string; tone: "plain" | "muted" | "planned" | "error" } {
  const entries = new Map(ledger.entries.map((entry) => [entry.key, entry]));
  const numbers: number[] = [];
  const labels: string[] = [];
  let missing = false;
  for (const key of site.keys) {
    const entry = entries.get(key);
    if (!entry) { missing = true; labels.push(key); }
    else if (!inPdf || NOT_NUMBERED.has(site.command)) labels.push(entry.label.replace(" et al.", ""));
    else if (entry.use.kind === "numbered") numbers.push(entry.use.number);
    else labels.push("…");
  }
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length; i++) {
    let end = i;
    while (sorted[end + 1] === sorted[end] + 1) end++;
    if (end - i >= 2) { ranges.push(`${sorted[i]}–${sorted[end]}`); i = end; }
    else ranges.push(String(sorted[i]));
  }
  const tone = missing ? "error" : !inPdf ? "planned" : ledger.numbering.state === "current" ? "plain" : "muted";
  return { text: `[${[...ranges, ...labels].join(", ")}]`, tone };
}

/** Rendered text with each `[key, key]` that names a library entry shown as its chip text; `ref [5]` stays as written. */
export function labelCitations(rendered: string, inPdf: boolean, ledger: Bibliography): string {
  const known = new Set<string>(ledger.entries.map((entry) => entry.key));
  return rendered.replace(/\[([^[\]]+)\]/g, (whole, inner: string) => {
    const keys = inner.split(",").map((part) => citeKey(part.trim()));
    if (!keys.every((key): key is CiteKey => key !== null) || !keys.some((key) => known.has(key))) return whole;
    return chipLabel({ column: 0, end: 0, command: "cite", plain: true, multi: false, keys, keysFrom: 0, keysTo: 0 }, inPdf, ledger).text;
  });
}
