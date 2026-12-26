import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { writeTarget } from "@/lib/write-target";
import { lockHolds, serializeWrites } from "@/lib/lock";
import { entryDoi, type LibraryEntry } from "@/lib/bibliography/library";
import { latexToText } from "@/lib/thesis/latex";
import { resolveReadPaperFile } from "./read-paper-path";
import { quoteText, spanText, type PageSpan } from "./check";

export const NOTE_TEMPLATE = ".agents/skills/read-paper/assets/note-template.md";
const PLACEHOLDER = '- "A short quote worth citing" (p. N).';
const HEADING = /^ {0,3}##[ \t]+Quotes(?:[ \t]+#+)?[ \t]*$/;
const SECTION_END = /^ {0,3}#{1,2}(?:[ \t]|$)/;
const ITEM = /^\s*[-*]\s/;
const FENCE = /^ {0,3}(`{3,}|~{3,})/;
// Both forms are in the repo's notes: with and without the final period.
const QUOTE_LINE = /^\s*[-*]\s+["“](.*)["”]\s*\((?:p\.\s*(\d+)|pp\.\s*(\d+)\s*[–-]\s*(\d+))\)\.?\s*$/;
// A bare link or email address breaks markdownlint's MD034, so it goes in angle brackets, where nothing is escaped.
// The forms cover GFM's, which MD034 reads: http:// or https:// in any case after anything but an ASCII letter, and an
// ASCII email address whose domain has a dot and ends in a letter.
// An address is wrapped only where CommonMark reads an autolink, as GFM links a@b.org in <a@b.org.-x>, which is no autolink.
// Every other at sign is escaped, as GFM's syntax, which MD034 reads, links no address without a bare one.
// A link stops before a square bracket, as markdownlint's MD011 reads (x)[y] inside the brackets as a reversed link.
// A www. link is not wrapped, as <www.…> is no CommonMark autolink and GFM reads links inside it; the dot after www is
// escaped instead, so GFM's syntax never starts a link there, with or without a domain after it.
// remark-gfm still links an escaped address or www.; ARCHITECTURE.md says where that reaches.
// An address starts only at the start of its run of address characters, so a long run costs one pass, not one for each start;
// the bracket that closes an address starts a new run, as GFM reads it, so an address glued to its end is wrapped too.
const SCHEME = String.raw`[Hh][Tt][Tt][Pp][Ss]?:\/\/`;
const LABEL = String.raw`[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?`;
const EMAIL = String.raw`[\w.%+-]+@(?:${LABEL}\.)+(?:[A-Za-z0-9][A-Za-z0-9-]{0,61})?[A-Za-z]`;
const AUTOLINK = new RegExp(String.raw`(?<![A-Za-z])${SCHEME}[^\s<>"[]*[^\s<>"[.,;:!?'")\]}’”]|(?<![\w.%+-])${EMAIL}`, "gu");
const GLUED = new RegExp(EMAIL, "uy");
// Notes written before the www. rule hold <www.…>, which still reads as its link.
const WRAPPED = new RegExp(`^(?:${SCHEME}|[Ww]{3}\\.)|@`, "u");
// MD026 reads a run of these marks at the end of a heading as trailing punctuation; the run is found by a backwards scan,
// as an end-anchored regex retries from each mark of a long run and so takes the square of its length.
const HEADING_END = /[\s.,;:!。，；：！]/u;
// A tilde, which GFM reads as strikethrough, and an ampersand that starts a character reference are escaped too.
const MARKDOWN = /[\\`*_[\]<>@~]|&(?=#?[A-Za-z0-9]+;)|(?<=[Ww]{3})\./gu;

export type NoteWrite =
  | { state: "written"; path: string; line: string; created: boolean }
  | { state: "unchanged"; path: string; line: string }
  | { state: "refused"; path: string; reason: string };

/** The quote as the agent gave it, on one line and without enclosing quote marks. */
export function quoteDisplay(quote: string): string {
  const line = quote.replace(/\s+/gu, " ").trim();
  return line.length > 1 && /^["“]/u.test(line) && /["”]$/u.test(line) ? line.slice(1, -1).trim() : line;
}

/**
 * Markdown for the words: emphasis, strikethrough, code, link, HTML and character reference marks, backslashes, the dot
 * after www and an at sign outside an address escaped, links and email addresses in angle brackets.
 */
function markdownText(words: string): string {
  let out = "";
  let from = 0;
  AUTOLINK.lastIndex = 0;
  for (let link = AUTOLINK.exec(words); link; link = AUTOLINK.exec(words)) {
    for (let start = link.index, text = link[0]; text; start = from, text = GLUED.exec(words)?.[0] ?? "") {
      out += words.slice(from, start).replace(MARKDOWN, "\\$&") + `<${text}>`;
      GLUED.lastIndex = from = start + text.length;
    }
    AUTOLINK.lastIndex = from;
  }
  return out + words.slice(from).replace(MARKDOWN, "\\$&");
}

function plainText(markdown: string): string {
  return markdown.replace(/<([^<>\s]+)>|\\([\\`*_[\]<>.@~&])/gu, (whole, link: string | undefined, escaped: string | undefined) =>
    (link !== undefined && WRAPPED.test(link) ? link : escaped ?? whole));
}

// A white space control character becomes a space and every other control or format character is dropped, as the quote
// match folds them, so a line reads back as a quote that matches the page's words and a second check adds nothing.
// A lone surrogate is dropped too, as UTF-8 cannot hold it and the note on disk would hold U+FFFD in its place.
const withoutControls = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Cs}]/gu, (char) => (/\s/u.test(char) && !/\p{Cf}/u.test(char) ? " " : ""));

/** The template's quote form for the page's words, on one line, with control and format characters dropped and lint-clean. */
export function quoteLine(words: string, at: PageSpan): string {
  return `- "${markdownText(quoteDisplay(withoutControls(words)))}" (${spanText(at)}).`;
}

/** For each line, whether it is a fence of a fenced code block or inside one. */
function inFence(lines: readonly string[]): boolean[] {
  return fences(lines).code;
}

function fences(lines: readonly string[]): { code: boolean[]; unclosed: boolean } {
  let open: string | null = null;
  const code = lines.map((line) => {
    const fence = FENCE.exec(line)?.[1];
    if (open === null) {
      open = fence ?? null;
      return fence !== undefined;
    }
    if (fence && fence[0] === open[0] && fence.length >= open.length && line.trim() === fence) open = null;
    return true;
  });
  return { code, unclosed: open !== null };
}

/** A fence that never closes runs to the end of the note, so a line added after it would be code. */
export function hasUnclosedFence(note: string): boolean {
  return fences(note.split(/\r?\n/)).unclosed;
}

function quoteSection(lines: readonly string[]): { start: number; end: number; code: boolean[] } | null {
  const code = inFence(lines);
  const start = lines.findIndex((line, index) => !code[index] && HEADING.test(line));
  if (start < 0) return null;
  const end = lines.findIndex((line, index) => index > start && !code[index] && SECTION_END.test(line));
  return { start, end: end < 0 ? lines.length : end, code };
}

export function parseQuoteLines(note: string): { quote: string; at: PageSpan }[] {
  const lines = note.split(/\r?\n/);
  const section = quoteSection(lines);
  if (!section) return [];
  return lines.slice(section.start + 1, section.end).flatMap((line, offset) => {
    const match = section.code[section.start + 1 + offset] ? null : QUOTE_LINE.exec(line);
    if (!match) return [];
    return [{ quote: plainText(match[1]), at: match[2] ? { first: Number(match[2]), last: Number(match[2]) } : { first: Number(match[3]), last: Number(match[4]) } }];
  });
}

/** The last line of a list item: its indented lines, also after a blank line, and the unindented lines run on to it. */
function itemEnd(lines: readonly string[], code: readonly boolean[], item: number, end: number): number {
  let last = item;
  for (let index = item + 1; index < end; index++) {
    const line = lines[index];
    if (!line.trim()) continue;
    const runOn = index === last + 1 && !code[index] && !ITEM.test(line) && !FENCE.test(line) && !/^#/.test(line);
    if (!/^\s/.test(line) && !runOn) break;
    last = index;
  }
  return last;
}

// A backwards scan, since an end-anchored regex retries from each newline of a blank run inside the note and so takes the square of its length.
function withoutEndNewlines(text: string): string {
  let end = text.length;
  while (text[end - 1] === "\n") end -= text[end - 2] === "\r" ? 2 : 1;
  return text.slice(0, end);
}

/**
 * Adds the quote line for the page's words under ## Quotes, after the whole last item, making the heading when it is
 * missing; a line already there changes nothing. Headings and items in fenced code are not read, and the note keeps its
 * line ending.
 */
export function withQuoteLine(note: string, words: string, at: PageSpan): { text: string; changed: boolean } {
  const wanted = quoteText(withoutControls(words));
  if (parseQuoteLines(note).some((line) => spanText(line.at) === spanText(at) && quoteText(line.quote) === wanted)) return { text: note, changed: false };
  const crlf = /\r\n/.test(note);
  const body = withoutEndNewlines(note);
  const blankEnd = note.slice(body.length).replace(/^\r?\n/u, "");
  const rows = body ? `${body}${crlf ? "\r" : ""}`.split("\n") : [];
  const lines = rows.map((row) => row.replace(/\r$/u, ""));
  const edit = (index: number, remove: number, ...added: string[]) => {
    lines.splice(index, remove, ...added);
    rows.splice(index, remove, ...added.map((text) => (crlf ? `${text}\r` : text)));
  };
  const line = quoteLine(words, at);
  const section = quoteSection(lines);
  if (!section) {
    const code = inFence(lines);
    const followUp = lines.findIndex((text, index) => !code[index] && /^ {0,3}##[ \t]+Follow-up[ \t]*$/.test(text));
    const index = followUp < 0 ? lines.length : followUp;
    edit(index, 0, ...(index > 0 && lines[index - 1] !== "" ? [""] : []), "## Quotes", "", line, ...(followUp < 0 ? [] : [""]));
  } else {
    const { start, end, code } = section;
    const inSection = (index: number) => index > start && index < end && !code[index];
    const placeholder = lines.findIndex((text, index) => inSection(index) && text.trim() === PLACEHOLDER);
    const lastItem = lines.findLastIndex((text, index) => inSection(index) && ITEM.test(text));
    if (placeholder >= 0) edit(placeholder, 1, line);
    else if (lastItem >= 0) edit(itemEnd(lines, code, lastItem, end) + 1, 0, line);
    else if (lines[start + 1] === "") edit(start + 2, 0, line, ...(start + 2 < lines.length && lines[start + 2] !== "" ? [""] : []));
    else edit(start + 1, 0, "", line, ...(start + 1 < lines.length ? [""] : []));
  }
  return { text: `${rows.join("\n")}\n${blankEnd}`, changed: true };
}

/**
 * The title as a lint-clean heading: on one line, Markdown escaped and without the marks MD026 reads at its end. Every
 * hash of a run at its end is escaped, glued to a word or not, as markdownlint reads any bare one as a closing sequence.
 */
function headingText(title: string): string {
  const text = withoutControls(title).replace(/\s+/gu, " ").trim();
  let end = text.length;
  while (end > 0 && HEADING_END.test(text[end - 1])) end--;
  return markdownText(text.slice(0, end)).replace(/#+$/u, (run) => run.replaceAll("#", "\\#"));
}

/**
 * A new note from the read-paper template with the title, Key, DOI and PDF lines filled and the example quote left for withQuoteLine to replace.
 * The DOI gets the quote's Markdown escaping, as a registry DOI may hold link, bracket or emphasis text.
 */
export function seedNote(template: string, entry: LibraryEntry): string {
  const doi = entryDoi(entry);
  const lines = template.split("\n");
  const title = lines.findIndex((line) => /^# /.test(line));
  return lines.map((line, index) => {
    if (index === title) return `# ${headingText(latexToText(entry.fields.title ?? "")) || entry.key}`;
    if (line.startsWith("- Key: ")) return `- Key: \`${entry.key}\``;
    if (line.startsWith("- DOI: ")) return `- DOI: ${doi === null ? "none" : markdownText(doi)}`;
    if (line.startsWith("- PDF: ")) return `- PDF: \`sources/papers/${entry.key}.pdf\``;
    return line;
  }).join("\n");
}

async function readOptional(file: string): Promise<string | null> {
  try { return await fs.readFile(file, "utf8"); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

/** A fixed reason for a failed read or write of the note, because the engine's own error names absolute paths. */
function writeFailure(error: unknown): string {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  if (code === "EACCES" || code === "EPERM" || code === "EROFS") return "The notes folder does not allow this note to be read or written.";
  return code === "ENOSPC" ? "The disk is full." : "The note could not be written.";
}

export interface NoteContext { root: string; runId: string; signal: AbortSignal; onWrite(rel: string): void }

export function writeQuoteLine(context: NoteContext, entry: LibraryEntry, words: string, at: PageSpan): Promise<NoteWrite> {
  return serializeWrites(context.root, async () => {
    const rel = `notes/papers/${entry.key}.md`;
    const line = quoteLine(words, at);
    const refused = (reason: string): NoteWrite => ({ state: "refused", path: rel, reason });
    const allowed = async (): Promise<string | null> => {
      const target = writeTarget(context.root, rel);
      if ("error" in target) return target.error;
      if (target.rel !== rel) return "The note path must not pass through a symbolic link.";
      return context.signal.aborted || !await lockHolds(context.root, context.runId) ? "The agent run is no longer working." : null;
    };
    if (!/^[a-z0-9]+$/.test(entry.key)) return refused("The note key is invalid.");
    const blocked = await allowed();
    if (blocked) return refused(blocked);
    const file = path.join(context.root, rel);
    // Only the file system calls are caught: a fault in the pure code below is a bug, which the check's own catch logs.
    const failed = (error: unknown): NoteWrite => {
      console.error(`check_source could not write ${rel}:`, error);
      return refused(writeFailure(error));
    };
    let before: string | null;
    let template: string | null = null;
    let mode: number | null = null;
    try {
      before = await readOptional(file);
      if (before === null) template = await readOptional(resolveReadPaperFile(context.root, "assets/note-template.md"));
      else mode = (await fs.stat(file)).mode & 0o777;
    } catch (error) {
      return failed(error);
    }
    let base = before;
    if (base === null) {
      if (template === null) return refused(`The note template ${NOTE_TEMPLATE} is missing.`);
      base = seedNote(template, entry);
    }
    const next = withQuoteLine(base, words, at);
    if (before !== null && !next.changed) return { state: "unchanged", path: rel, line };
    if (hasUnclosedFence(base)) return refused("The note has a code fence that is never closed, so the line has no safe place. Close the fence and try again.");
    const temp = path.join(path.dirname(file), `.${randomUUID()}.md`);
    try {
      await fs.mkdir(path.dirname(file), { recursive: true });
      try {
        // The rename installs the temporary file's mode, so it is made with the note's own and never holds the text under a
        // wider one; a new note keeps the mode a new file gets.
        await fs.writeFile(temp, next.text, { flag: "wx", mode: mode ?? 0o666 });
        // The umask narrows the mode at creation, so a note mode it masks, such as 664 under the umask 022, needs the chmod.
        if (mode !== null) await fs.chmod(temp, mode);
        const late = await allowed();
        if (late) return refused(late);
        if (await readOptional(file) !== before) return refused("The note changed during the check. Try again.");
        if (before === null) {
          // link installs without overwriting a note the agent's own Write created meanwhile; rename would replace it.
          try { await fs.link(temp, file); }
          catch (error) {
            if ((error as NodeJS.ErrnoException).code === "EEXIST") return refused("The note appeared during the check. Try again.");
            throw error;
          }
        } else await fs.rename(temp, file);
      } finally {
        await fs.rm(temp, { force: true }).catch(() => undefined);
      }
    } catch (error) {
      return failed(error);
    }
    context.onWrite(rel);
    return { state: "written", path: rel, line, created: before === null };
  });
}
