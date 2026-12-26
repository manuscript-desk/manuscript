import { latexToText } from "@/lib/thesis/latex";
import type { SourcePath } from "@/lib/latex/types";
import type { ScannedCaption, ScannedFloat, ScannedSource } from "./types";

export function groupEnd(text: string, at: number, open = "{", close = "}"): number | null {
  if (text[at] !== open) return null;
  let depth = 0;
  for (let i = at; i < text.length; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === open) depth++;
    else if (text[i] === close && --depth === 0) return i + 1;
  }
  return null;
}

export function maskText(text: string): string {
  const chars = text.split("");
  const mask = (from: number, to: number) => { for (let i = from; i < to; i++) if (chars[i] !== "\n" && chars[i] !== "\r") chars[i] = " "; };
  for (let i = 0; i < text.length; i++) {
    if (text[i] === "\\") {
      const verb = /^\\verb\*?([^\sA-Za-z])/.exec(text.slice(i));
      if (verb) {
        const start = i + verb[0].length;
        const close = text.indexOf(verb[1], start);
        const newline = text.indexOf("\n", start);
        const end = close < 0 || newline >= 0 && close > newline ? (newline < 0 ? text.length : newline) : close + 1;
        mask(i, end); i = end - 1;
      } else i++;
    } else if (text[i] === "%") { const end = text.indexOf("\n", i); mask(i, end < 0 ? text.length : end); i = end < 0 ? text.length : end; }
  }
  let code = chars.join("");
  for (const match of code.matchAll(/\\begin\{(verbatim\*?|lstlisting|minted|comment)\}/g)) {
    const close = code.indexOf(`\\end{${match[1]}}`, match.index + match[0].length);
    mask(match.index, close < 0 ? text.length : close + `\\end{${match[1]}}`.length);
  }
  code = chars.join("");
  let falseStart: number | null = null;
  let depth = 0;
  for (const match of code.matchAll(/\\(iffalse|if[a-zA-Z]*|fi)\b/g)) {
    if (falseStart === null) { if (match[1] === "iffalse") { falseStart = match.index; depth = 1; } }
    else if (match[1] === "fi") { if (--depth === 0) { mask(falseStart, match.index + match[0].length); falseStart = null; } }
    else depth++;
  }
  if (falseStart !== null) mask(falseStart, text.length);
  const end = chars.join("").indexOf("\\end{document}");
  if (end >= 0) mask(end + "\\end{document}".length, text.length);
  return chars.join("");
}

const FLOATS = new Set(["figure", "figure*", "table", "table*", "sidewaysfigure", "sidewaystable"]);
const LEVEL = { chapter: 0, section: 1, subsection: 2, subsubsection: 3 } as const;

export function scanSource(path: SourcePath, text: string): ScannedSource {
  const masked = maskText(text);
  const result: ScannedSource = { path, text, masked, floats: [], includes: [], labels: [], refs: [], headings: [], wanted: [], graphics: [], environments: [] };
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === "\n") starts.push(i + 1);
  const lineAt = (at: number) => {
    let lo = 0, hi = starts.length;
    while (lo + 1 < hi) { const mid = (lo + hi) >> 1; if (starts[mid] <= at) lo = mid; else hi = mid; }
    return lo + 1;
  };
  const range = (from: number, to: number) => ({ from, to, line: lineAt(from) });
  const stack: string[] = [];
  let active: ScannedFloat | null = null;
  let heading: string | null = null;
  const finish = (to: number, closed: boolean) => {
    if (!active) return;
    active.to = to; active.endLine = lineAt(Math.max(active.from, to - 1)); active.closed = closed;
    if (active.kind === "figure" || active.includes.length) result.floats.push(active);
    stack.length = active.depth;
    active = null;
  };
  const pattern = /\\([A-Za-z]+)\*?/g;
  for (let match = pattern.exec(masked); match; match = pattern.exec(masked)) {
    if (match.index > 0 && masked[match.index - 1] === "\\") continue;
    const command = match[1];
    let at = pattern.lastIndex;
    while (/\s/.test(masked[at] ?? "")) at++;
    const options: string[] = [];
    while (masked[at] === "[") {
      const end = groupEnd(masked, at, "[", "]");
      if (end === null) break;
      options.push(masked.slice(at + 1, end - 1)); at = end;
      while (/\s/.test(masked[at] ?? "")) at++;
    }
    const end = groupEnd(masked, at);
    if (end === null) continue;
    const source = masked.slice(at + 1, end - 1);
    const item = range(match.index, end);
    if (command === "begin" || command === "end") {
      const opening = command === "begin";
      if (opening && FLOATS.has(source)) {
        finish(starts[lineAt(match.index) - 1], false);
        active = { ...item, to: text.length, endLine: starts.length, env: source, kind: source.includes("table") ? "table" : "figure", depth: stack.length, closed: false, includes: [], captions: [], labels: [], heading };
      }
      result.environments.push({ ...item, name: source, opening });
      if (opening) stack.push(source);
      else if (active && source === active.env && stack.length === active.depth + 1) finish(end, true);
      else { const index = stack.lastIndexOf(source); if (index >= 0) stack.length = index; }
    } else if (command in LEVEL) {
      finish(starts[lineAt(match.index) - 1], false);
      const trailing = masked.slice(end, starts[lineAt(end)] ?? text.length);
      const label = /\\label\s*\{((?:chap|sec):[^}]+)\}/.exec(trailing)?.[1] ?? null;
      result.headings.push({ ...item, label, title: latexToText(source), level: LEVEL[command as keyof typeof LEVEL] });
      heading = label;
    } else if (command === "includegraphics") {
      const include = { ...item, raw: source.trim() };
      result.includes.push(include); active?.includes.push(include);
    } else if (command === "caption" && active && stack.length === active.depth + 1) {
      const caption: ScannedCaption = { ...item, source: text.slice(at + 1, end - 1).trim(), short: options.length > 0 };
      active.captions.push(caption);
    } else if (command === "label") {
      const label = { ...item, label: source.trim(), depth: stack.length };
      result.labels.push(label); active?.labels.push(label);
    } else if (["ref", "cref", "Cref", "autoref", "pageref", "vref"].includes(command)) {
      for (const label of source.split(",").map((part) => part.trim())) if (/^(fig|tab):/.test(label)) result.refs.push({ ...item, label });
    } else if (command === "graphicspath") {
      const directories: string[] = [];
      for (let i = 0; i < source.length; i++) {
        if (source[i] !== "{") continue;
        const to = groupEnd(source, i);
        if (to === null) break;
        directories.push(source.slice(i + 1, to - 1).trim()); i = to - 1;
      }
      result.graphics = directories;
    }
    if (["begin", "end", "includegraphics", "label", "graphicspath"].includes(command)) pattern.lastIndex = end;
  }
  finish(text.length, false);
  for (const match of masked.matchAll(/\\item\s+\\textbf\{Figure:\}/g)) {
    const tail = masked.slice(match.index + match[0].length);
    const next = /\\(?:item\b|begin\{|end\{|(?:chapter|section|subsection|subsubsection)\b)/.exec(tail);
    const to = match.index + match[0].length + (next?.index ?? tail.length);
    const body = masked.slice(match.index, to);
    if (result.refs.some((ref) => ref.from >= match.index && ref.from < to) || result.floats.some((float) => float.from >= match.index && float.from < to)) continue;
    result.wanted.push({ ...range(match.index, to), text: latexToText(body.replace(/^\\item\s+\\textbf\{Figure:\}/, "")).trim(), heading: result.headings.findLast((item) => item.from < match.index)?.label ?? null });
  }
  return result;
}
