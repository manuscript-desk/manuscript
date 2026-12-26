import { latexToText } from "./latex";

export const PLACEHOLDERS: ReadonlySet<string> = new Set(["Thesis Title", "Author Name"]);

export type Definition =
  | { kind: "missing" }
  | { kind: "defined"; from: number; to: number; latex: string; lineEnd: number }
  | { kind: "unreadable" };

export type Applied =
  | { status: "next"; text: string }
  | { status: "unchanged" }
  | { status: "unreadable"; field: "title" | "subtitle" };

function maskComments(source: string): string {
  let out = "";
  let comment = false;
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (comment) {
      if (c === "\n" || c === "\r") {
        comment = false;
        out += c;
      } else {
        out += " ";
      }
    } else if (c === "\\") {
      out += c + (source[i + 1] ?? "");
      i++;
    } else if (c === "%") {
      comment = true;
      out += " ";
    } else {
      out += c;
    }
  }
  return out;
}

function groupEnd(src: string, open: number): number | null {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === "\\") i++;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) return i;
  }
  return null;
}

export function findDefinition(source: string, command: string): Definition {
  const masked = maskComments(source);
  const name = `\\\\${command}(?![A-Za-z])`;
  if (new RegExp(`\\\\def\\s*${name}|\\\\providecommand\\*?\\s*(?:\\{\\s*)?${name}`).test(masked)) {
    return { kind: "unreadable" };
  }
  const head = new RegExp(`\\\\(?:re)?newcommand\\*?\\s*(?:\\{\\s*${name}\\s*\\}|${name})\\s*`, "g");
  let last: RegExpExecArray | null = null;
  for (let m = head.exec(masked); m; m = head.exec(masked)) last = m;
  if (!last) return { kind: "missing" };
  const open = last.index + last[0].length;
  if (masked[open] !== "{") return { kind: "unreadable" };
  const close = groupEnd(masked, open);
  if (close === null) return { kind: "unreadable" };
  const newline = source.indexOf("\n", close);
  return {
    kind: "defined",
    from: open + 1,
    to: close,
    latex: source.slice(open + 1, close),
    lineEnd: newline === -1 ? source.length : newline + 1,
  };
}

export function metadataValue(source: string | null, command: string): string | null {
  if (source === null) return null;
  const found = findDefinition(source, command);
  if (found.kind !== "defined") return null;
  const value = found.latex.trim();
  if (!value || PLACEHOLDERS.has(value)) return null;
  return value;
}

export function normalisePlain(text: string): string {
  return text
    .normalize("NFC")
    .replace(/[\t\n\r]/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/---/g, "—")
    .replace(/--/g, "–")
    .replace(/(?<=\s)-(?=\s)/g, "–")
    .replace(/(?<=\d)-(?=\d)/g, "–")
    .replace(/\.\.\./g, "…")
    .replace(/"([^"]*)"/g, "“$1”")
    .replace(/"/g, "”")
    .replace(/(?<=\d) x (?=\d)/g, " × ");
}

const ESCAPES: Record<string, string> = {
  "\\": "\\textbackslash{}",
  "{": "\\{",
  "}": "\\}",
  "&": "\\&",
  "%": "\\%",
  $: "\\$",
  "#": "\\#",
  _: "\\_",
  "~": "\\textasciitilde{}",
  "^": "\\textasciicircum{}",
};

export function encodePlain(text: string): string {
  let out = "";
  for (const c of text) out += ESCAPES[c] ?? c;
  return out;
}

const PRINTABLE: readonly (readonly [number, number])[] = [
  [0x20, 0x7e],
  [0xa1, 0xac],
  [0xae, 0x125],
  [0x128, 0x137],
  [0x139, 0x13e],
  [0x141, 0x148],
  [0x14a, 0x165],
  [0x168, 0x17e],
  [0x2013, 0x2014],
  [0x2018, 0x2019],
  [0x201c, 0x201d],
  [0x2026, 0x2026],
];

/** Marks, separators and control or format characters, which a message names by code point because they are hard to see. */
export const INVISIBLE = /[\p{M}\p{Z}\p{C}]/u;
export const codePoint = (c: string) => `U+${(c.codePointAt(0) as number).toString(16).toUpperCase().padStart(4, "0")}`;
export const characterName = (c: string) => INVISIBLE.test(c) ? `“${c}” (${codePoint(c)})` : `“${c}”`;

export function unprintable(text: string): string | null {
  for (const c of text) {
    const code = c.codePointAt(0) as number;
    if (!PRINTABLE.some(([low, high]) => code >= low && code <= high)) return c;
  }
  return null;
}

export function hasMarkup(latex: string): boolean {
  return encodePlain(latexToText(latex)) !== latex.trim();
}

interface Edit {
  at: number;
  to: number;
  text: string;
}

export function applyTitle(source: string, next: { title?: string; subtitle?: string }): Applied {
  const eol = source.includes("\r\n") ? "\r\n" : "\n";
  const edits: Edit[] = [];
  const title = next.title === undefined ? null : findDefinition(source, "thesistitle");
  const subtitle = next.subtitle === undefined ? null : findDefinition(source, "thesissubtitle");
  if (title?.kind === "unreadable") return { status: "unreadable", field: "title" };
  if (subtitle?.kind === "unreadable") return { status: "unreadable", field: "subtitle" };

  const titleLine = (v: string) => `\\newcommand{\\thesistitle}{${v}}${eol}`;
  const subtitleLine = (v: string) => `\\newcommand{\\thesissubtitle}{${v}}${eol}`;
  const titleMissing = title?.kind === "missing";
  const subtitleMissing = subtitle?.kind === "missing";

  if (title?.kind === "defined") edits.push({ at: title.from, to: title.to, text: next.title as string });
  if (subtitle?.kind === "defined") edits.push({ at: subtitle.from, to: subtitle.to, text: next.subtitle as string });

  const existing = findDefinition(source, "thesistitle");
  const anchor = existing.kind === "defined" ? existing.lineEnd : 0;
  const lead = anchor > 0 && !source.slice(0, anchor).endsWith("\n") ? eol : "";

  if (titleMissing && subtitleMissing) {
    edits.push({ at: 0, to: 0, text: titleLine(next.title as string) + subtitleLine(next.subtitle as string) });
  } else if (titleMissing) {
    edits.push({ at: 0, to: 0, text: titleLine(next.title as string) });
  } else if (subtitleMissing) {
    edits.push({ at: anchor, to: anchor, text: lead + subtitleLine(next.subtitle as string) });
  }

  let text = source;
  for (const e of edits.sort((a, b) => b.at - a.at)) text = text.slice(0, e.at) + e.text + text.slice(e.to);
  return text === source ? { status: "unchanged" } : { status: "next", text };
}
