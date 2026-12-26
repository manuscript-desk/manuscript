import { latexToText } from "@/lib/thesis/latex";
import { citeKey } from "./cites";
import type { CiteKey, Problem } from "./types";

export interface LibraryEntry {
  key: CiteKey;
  type: string;
  line: number;
  fields: Record<string, string>;
  from: number;
  to: number;
}

export function normaliseDoi(value: string): string | null {
  let doi = value.trim().replace(/^doi:\s*/i, "");
  const arxiv = /^(?:arxiv:|https?:\/\/(?:www\.)?arxiv\.org\/abs\/)(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)\/?$/i.exec(doi);
  if (arxiv) doi = `10.48550/arXiv.${arxiv[1]}`;
  else if (/^https?:\/\/(?:dx\.)?doi\.org\//i.test(doi)) {
    try { doi = decodeURIComponent(new URL(doi).pathname.slice(1)); } catch { return null; }
  }
  return /^10\.\d{4,9}\/[^\s\u0000-\u001f\u007f]+$/i.test(doi) && doi.length <= 512 ? doi.toLowerCase() : null;
}

// Quotes delimit a value only at the entry's own level, and inside braces a quote or a parenthesis is ordinary text.
function closing(text: string, at: number, quotes = false): number | null {
  const parens = text[at] === "(";
  let depth = 0;
  let braces = 0;
  let quoted = false;
  for (let i = at; i < text.length; i++) {
    const char = text[i];
    if (char === "\\") { i++; continue; }
    if (parens && i > at) {
      if (char === "{") braces++;
      else if (char === "}") braces = Math.max(0, braces - 1);
      if (braces > 0 || char === "{" || char === "}") continue;
    }
    if (quotes && char === '"' && depth === 1) quoted = !quoted;
    else if (!quoted && char === text[at]) depth++;
    else if (!quoted && char === (parens ? ")" : "}") && --depth === 0) return i + 1;
  }
  return null;
}

function fieldsOf(body: string, strings: Map<string, string>): Record<string, string> | null {
  const fields: Record<string, string> = {};
  let i = 0;
  while (i < body.length) {
    const match = /^[\s,]*([\w-]+)\s*=\s*/.exec(body.slice(i));
    if (!match) return /^[\s,]*$/.test(body.slice(i)) ? fields : null;
    i += match[0].length;
    const parts: string[] = [];
    while (i < body.length) {
      if (body[i] === "{") {
        const end = closing(body, i);
        if (end === null) return null;
        parts.push(body.slice(i + 1, end - 1));
        i = end;
      } else if (body[i] === '"') {
        let end = i + 1;
        for (; end < body.length; end++) {
          if (body[end] === "\\") end++;
          else if (body[end] === '"') break;
        }
        if (end >= body.length) return null;
        parts.push(body.slice(i + 1, end));
        i = end + 1;
      } else {
        const value = /^[^,#]+/.exec(body.slice(i));
        if (!value) return null;
        const word = value[0].trim();
        parts.push(strings.get(word.toLowerCase()) ?? word);
        i += value[0].length;
      }
      while (/\s/.test(body[i] ?? "")) i++;
      if (body[i] !== "#") break;
      i++;
      while (/\s/.test(body[i] ?? "")) i++;
    }
    fields[match[1].toLowerCase()] = parts.join("");
  }
  return fields;
}

export function parseLibrary(text: string): { entries: LibraryEntry[]; problems: Problem[] } {
  const entries: LibraryEntry[] = [];
  const problems: Problem[] = [];
  const strings = new Map<string, string>();
  const pattern = /@([A-Za-z]+)\s*([{(])/g;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const from = match.index;
    const line = text.slice(0, from).split("\n").length;
    const to = closing(text, pattern.lastIndex - 1, match[1].toLowerCase() !== "comment");
    if (to === null) { problems.push({ kind: "unreadableLibrary", line }); break; }
    pattern.lastIndex = to;
    const type = match[1].toLowerCase();
    if (type === "comment" || type === "preamble") continue;
    const body = text.slice(from + match[0].length, to - 1);
    if (type === "string") {
      const fields = fieldsOf(body, strings);
      if (fields) for (const [name, value] of Object.entries(fields)) strings.set(name, value);
      else problems.push({ kind: "unreadableLibrary", line });
      continue;
    }
    const comma = body.indexOf(",");
    const key = citeKey(body.slice(0, comma).trim());
    const fields = comma < 0 ? null : fieldsOf(body.slice(comma + 1), strings);
    if (!key || !fields) { problems.push({ kind: "unreadableLibrary", line }); break; }
    entries.push({ key, type, line, fields, from, to });
  }
  const keys = new Map<CiteKey, number[]>();
  const dois = new Map<string, CiteKey[]>();
  for (const entry of entries) {
    keys.set(entry.key, [...keys.get(entry.key) ?? [], entry.line]);
    const doi = normaliseDoi(entry.fields.doi ?? "");
    if (doi) dois.set(doi, [...dois.get(doi) ?? [], entry.key]);
  }
  for (const [key, lines] of keys) if (lines.length > 1) problems.push({ kind: "duplicateKey", key, lines });
  for (const [doi, keys] of dois) if (new Set(keys).size > 1) problems.push({ kind: "duplicateDoi", doi, keys: [...new Set(keys)] });
  return { entries, problems };
}

function names(list: string): string[] {
  const parts: string[] = [];
  let depth = 0;
  let from = 0;
  for (let i = 0; i < list.length; i++) {
    if (list[i] === "{") depth++;
    else if (list[i] === "}") depth--;
    else if (depth === 0 && /^\s+and\s+/i.test(list.slice(i)) && /\s/.test(list[i])) {
      parts.push(list.slice(from, i).trim());
      i += /^\s+and\s+/i.exec(list.slice(i))![0].length - 1;
      from = i + 1;
    }
  }
  parts.push(list.slice(from).trim());
  return parts.filter(Boolean);
}

function topLevelWords(name: string): string[] {
  const words: string[] = [];
  let depth = 0;
  let word = "";
  for (const char of name) {
    if (char === "{") depth++;
    else if (char === "}") depth--;
    if (depth === 0 && /\s/.test(char)) { if (word) words.push(word); word = ""; }
    else word += char;
  }
  if (word) words.push(word);
  return words;
}

function topLevelComma(name: string): number {
  let depth = 0;
  for (let i = 0; i < name.length; i++) {
    if (name[i] === "{") depth++;
    else if (name[i] === "}") depth--;
    else if (name[i] === "," && depth === 0) return i;
  }
  return -1;
}

function familyName(name: string): string {
  const words = topLevelWords(name);
  const corporate = words.length === 1 && name.startsWith("{");
  const comma = topLevelComma(name);
  return latexToText(corporate ? name : comma >= 0 ? name.slice(0, comma) : words.at(-1) ?? "");
}

/** The entry's DOI, or for an arXiv eprint the DOI arXiv gives it. */
export function entryDoi(entry: LibraryEntry): string | null {
  const eprint = entry.fields.eprinttype?.toLowerCase() === "arxiv" && entry.fields.eprint ? `10.48550/arxiv.${entry.fields.eprint}` : "";
  return normaliseDoi(entry.fields.doi ?? "") ?? normaliseDoi(eprint);
}

export function entryFirstAuthor(fields: Record<string, string>): string {
  return familyName(names(fields.author || fields.editor || "")[0] ?? "");
}

/** Family names of the authors (or editors) in order; BibTeX's "and others" stays as "others". */
export function entryFamilyNames(fields: Record<string, string>): string[] {
  return names(fields.author || fields.editor || "").map(familyName);
}

export function entryLabel(fields: Record<string, string>): string {
  const authors = names(fields.author || fields.editor || "");
  const surname = entryFirstAuthor(fields);
  const name = surname || latexToText(fields.title ?? "") || "Untitled source";
  const year = fields.year || fields.date?.slice(0, 4);
  return `${name}${authors.length > 2 ? " et al." : ""}${year ? ` ${year}` : ""}`;
}

export function removeEntry(text: string, key: CiteKey): { text: string; removed: string; after: CiteKey | null } | null {
  const entries = parseLibrary(text).entries;
  const index = entries.findIndex((entry) => entry.key === key);
  if (index < 0) return null;
  const entry = entries[index];
  if (index === entries.length - 1 && index > 0 && /^\s*$/.test(text.slice(entry.to))) {
    const kept = text.slice(0, entry.from).replace(/\n+$/, "\n");
    return { text: kept, removed: text.slice(kept.length), after: entries[index - 1].key };
  }
  const whitespace = /^(?:\r?\n){1,2}/.exec(text.slice(entry.to))?.[0] ?? "";
  const end = entry.to + whitespace.length;
  return { text: text.slice(0, entry.from) + text.slice(end), removed: text.slice(entry.from, end), after: entries[index - 1]?.key ?? null };
}

export function insertEntry(text: string, removed: string, after: CiteKey | null): string | null {
  const restoring = parseLibrary(removed).entries[0];
  if (!restoring) return null;
  const entries = parseLibrary(text).entries;
  if (entries.some((entry) => entry.key === restoring.key)) return null;
  let at = entries[0]?.from ?? text.length;
  if (after !== null) {
    const neighbour = entries.findIndex((entry) => entry.key === after);
    if (neighbour < 0) return null;
    at = entries[neighbour + 1]?.from ?? text.length;
  }
  return text.slice(0, at) + removed + text.slice(at);
}
