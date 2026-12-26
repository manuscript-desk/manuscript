import { entryDoi, entryFamilyNames, entryFirstAuthor, normaliseDoi, type LibraryEntry } from "@/lib/bibliography/library";
import { latexToText } from "@/lib/thesis/latex";
import type { RecordField } from "@/lib/bibliography/types";
import type { SourceRecord } from "./records";

export type IdentityRule = "title-and-author" | "page-title";

export interface PdfRecord {
  rule?: IdentityRule;
  title: string;
  authors: readonly { family: string }[];
  doi: string | null;
}

export interface PdfText { pages: readonly string[] }

export type PdfIdentity =
  | { state: "same-paper"; by: "title-and-author" | "page-title"; printedDoi: string | null }
  | { state: "doubtful"; reasons: string[]; printedDoi: string | null }
  | { state: "different-paper"; printedDoi: string | null }
  | { state: "record-has-no-author" };

export function recordForPdf(entry: LibraryEntry): PdfRecord {
  const family = entryFirstAuthor(entry.fields) || latexToText(entry.fields.organization || entry.fields.institution || "");
  return { title: latexToText(entry.fields.title ?? ""), authors: family ? [{ family }] : [], doi: entryDoi(entry) };
}

const BREAK = "\u0001";
const DOI = /\b10\.\d{4,9}\/[^\s"<>,;]+[^\s"<>,;.)\]]/g;
const TOP = { characters: 3000, lines: 40 } as const;
const PAGE_TOP = 2000;
const TITLE_LINES = 6;
// pdfIdentity runs in the server process, so every regex sees only a bounded input: lines of one space-collapsed run, cut short, and a few hundred lines to a page.
// The cut counts the decomposed form, as fold and the byline checks decompose a line and one character decomposes to as many as 18.
const LINE_CHARACTERS = 300;
const PAGE_LINES = 400;
const FILLER_LINES = 20;
// A blank or punctuation-only line is never kept, so the kept-line cap does not bound the loop; this budget of source lines does.
const SOURCE_LINES = 4000;
const LEADER = /(?:\.\s?){4,}|\u2026{2,}/u;
const GREEK: Record<string, string> = {
  α: "alpha", β: "beta", γ: "gamma", δ: "delta", ε: "epsilon", ϵ: "epsilon", ζ: "zeta", η: "eta", θ: "theta", ϑ: "theta", ι: "iota", κ: "kappa", λ: "lambda",
  μ: "mu", ν: "nu", ξ: "xi", ο: "omicron", π: "pi", ρ: "rho", σ: "sigma", ς: "sigma", τ: "tau", υ: "upsilon", φ: "phi", ϕ: "phi", χ: "chi", ψ: "psi", ω: "omega",
};
const SUPERSCRIPT = /[\u00aa\u00b2\u00b3\u00b9\u00ba\u02b0-\u02b8\u02e0-\u02e4\u1d2c-\u1d6a\u1d78\u1d9b-\u1dbf\u2070-\u209f]/gu;
const HEADING = /^\s*(?:references(?:\s+(?:and|&)\s+notes)?|notes(?:\s+(?:and|&)\s+references)?|bibliography|literature\s+cited|works\s+cited|reference\s+list|endnotes|footnotes|(?:further|suggested|recommended)\s+reading|related\s+articles?|key\s+references)(?=\s*(?:$|[:.]|[[(]?\d))/iu;
const NUMBER = String.raw`(?:\[\d{1,3}\]|\(\d{1,3}\)|\d{1,3}[.)]?)`;
const FOOTNOTE = String.raw`(?:[\u00b9\u00b2\u00b3\u2070-\u2079]+|[*\u2020\u2021\u00a7\u00b6]+)`;
const VANCOUVER_NAME = String.raw`\p{Lu}[\p{L}'\u2019-]+(?:\s+(?:\p{Lu}{2,3}(?=[,.]|\s*$)|\p{Lu}(?=,|\s*$)|\p{Lu}\.(?!\s*\p{Lu}\p{Ll}))|,\s+\p{Lu}\.)`;
const IEEE_NAME = String.raw`(?:\p{Lu}\.\s?){1,3}\p{Lu}[\p{L}'\u2019-]+`;
const NUMBERED = new RegExp(String.raw`^\s*(?:${NUMBER}\s*(?:${VANCOUVER_NAME}|${IEEE_NAME})|${FOOTNOTE}\s*${VANCOUVER_NAME})`, "u");
const JOURNAL = /\b(?:19|20)\d{2}\)?\s*[;,:]\s*\d{1,4}\b|\b\d{1,4}\s*\(\d{1,4}\)\s*[:,]\s*\d|\bvol(?:ume)?\.?\s*\d|\bpp?\.\s*\d|\((?:19|20)\d{2}[a-z]?\)/iu;
const VANCOUVER = new RegExp(String.raw`^\s*${VANCOUVER_NAME}`, "u");
const GROUP = /\s(?:on\s+behalf\s+of|for)\s+the(?:\s+(?:\p{Lu}[\p{L}'\u2019-]*|of|and|in|for|on|&))*[\s,.;:]*$/u;
const PARTICLES = new Set(["and", "und", "et", "y", "e", "en", "och", "de", "da", "das", "do", "dos", "du", "del", "della", "der", "den", "di", "van", "von", "ten", "ter", "le", "la", "bin", "binti", "ibn", "al", "el", "zu", "of", "by"]);
const CONTINUES = /(?:-|\b(?:of|and|the|in|for|on|with|to|a|an|at|by|from|or))\s*$/iu;
const NOTICES = new Set([
  "letter to the editor", "authors reply", "author reply", "corrigendum", "erratum", "correction", "department of error", "retraction", "retraction notice", "notice of retraction",
  "expression of concern", "supplementary appendix", "supplementary material", "supplementary materials", "supplementary information", "supplemental material",
  "supporting information", "online supplement", "corrigenda", "errata", "corrections", "author correction", "publisher correction", "addendum", "withdrawn", "retractions",
  "authors replies", "letters to the editor", "contents", "table of contents", "in this issue", "book review", "book reviews",
  "see also", "related content", "most read", "most viewed", "most cited", "cited by", "you may also like", "recommended articles", "more like this",
]);
const NAME_PARTICLES = new Set(["d", "l", "y", "e", "de", "da", "das", "do", "dos", "du", "del", "della", "der", "den", "di", "van", "von", "ten", "ter", "le", "la", "bin", "binti", "ibn", "al", "el", "zu"]);
const CONNECTORS = new Set(["of", "the", "and", "for", "in", "on", "at", "to", "with", "from", "by", "an", "or"]);
const MARKS = /[*∗⁎†‡§¶]/u;
// The one source of what parts one name from the next: punctuation, "and", "&", the conjunction of another language and a spaced dash.
// The one-letter conjunctions count only in lower case between spaces, so an initial never splits a name.
const NAME_SEPARATOR = /[,;·•|&/\u3001\uff0c\uff1b]|(?<![\p{L}\p{N}])[Aa][Nn][Dd](?![\p{L}\p{N}])|(?<=^|\s)(?:et|und|en|och)(?=\s)|(?<=\s)(?:[eiy]|[-\u2013\u2014])(?=\s)/u;
const splitNames = (raw: string) => raw.replace(SUPERSCRIPT, " ").split(NAME_SEPARATOR).map((name) => name.trim());
const SEPARATOR = /[,;·•|/\u3001\uff0c\uff1b\uff0f+\u00d7\u22c5\u2027\u061b\u060c\t]|(?:^|\s)(?:and|et|und|en|och)\s|\s-\s|\s:\s|\u2016|\p{L}[\p{N}*\u2217\u2020\u2021\u00a7\u00b6]+\s/u;
const AUTHOR_LABEL = /^\s*(?:(?:written\s+)?by|authors?\s*:)\s*/iu;
const HONORIFIC = /^\s*(?:Dr|Prof|Professor|Mr|Mrs|Ms|Mx)\.?\s+/u;
const SUFFIX = /,?\s+(?:Jr|Sr|II|III|IV|MD|PhD|DPhil|MPhil|MRes|MSc|MPH|MBBS|MBChB|FRCP|FRCPC|BSc|BA|MA|MS|RN)\.?\s*$/u;

function dropSuffixes(text: string): string {
  let rest = text;
  for (let round = 0; round < 5; round++) {
    const next = rest.replace(SUFFIX, "");
    if (next === rest) break;
    rest = next;
  }
  return rest;
}
const PAGE_NUMBER = /^(?:\d{1,4}|(?=[ivx])x{0,3}(?:ix|iv|v?i{0,3}))$/u;

function fold(text: string): string {
  return text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/\u00ad\s*/gu, "").replace(/[\p{Dash_Punctuation}\u2212]/gu, "-").toLowerCase()
    .replace(/&/g, " and ").replace(/[\u03b1-\u03c9\u03d1\u03d5\u03f5]/gu, (letter) => GREEK[letter] ?? letter);
}

function words(text: string): string {
  return (fold(text).replace(/(?<=[\p{L}\p{N}])-[ \t]*\r?\n[ \t]*(?=[\p{L}\p{N}])/gu, BREAK).match(/[\p{L}\p{N}]+(?:\u0001[\p{L}\p{N}]+)*/gu) ?? []).join(" ");
}

// A hyphen at a line end may split one word or end a hyphenated compound, so a break may follow any letter and may stand for the space between two words.
// The title is matched by a walk, not a regular expression, because the pattern of a title of about a thousand characters is too large to compile.
// The walk from a given place has no choices, so it returns the one place where the title ends, or -1.
function titleWalk(text: string): ((candidate: string, from: number) => number) | null {
  const parts = words(text).split(/[ \u0001]/).filter(Boolean).map((part) => [...part]);
  if (parts.length === 0) return null;
  return (candidate, from) => {
    let at = from;
    for (const [index, part] of parts.entries()) {
      if (index > 0) {
        if (candidate[at] !== " " && candidate[at] !== BREAK) return -1;
        at++;
      }
      for (const [position, letter] of part.entries()) {
        if (position > 0 && candidate[at] === BREAK) at++;
        if (!candidate.startsWith(letter, at)) return -1;
        at += letter.length;
      }
    }
    return at;
  };
}

function titleMatcher(text: string): ((candidate: string) => boolean) | null {
  const walk = titleWalk(text);
  return walk && ((candidate) => walk(candidate, 0) === candidate.length);
}

// Affiliation markers may follow the family name as digits, a glued letter list such as "Newtona,b" or a glued letter before a footnote mark such as "Quina,∗".
function familyPattern(family: string): RegExp | null {
  const parts = fold(family).match(/[\p{L}\p{N}]+/gu);
  return parts ? new RegExp(`(?<![\\p{L}\\p{N}])${parts.join("[^\\p{L}\\p{N}]+")}(?:\\p{N}+|\\p{Ll}(?:,\\p{Ll})+(?!\\p{L})|\\p{Ll}(?=,?\\s*[*\\u2217\\u204e\\u2020\\u2021\\u00a7\\u00b6]))?(?![\\p{L}\\p{N}])`, "u") : null;
}

interface Line { raw: string; key: string; at: number }

/**
 * The line cut to at most 300 UTF-16 units and 300 units of its decomposed form, at a character boundary: the cut never
 * splits a surrogate pair, and it drops a letter whose combining marks it would cut off, with the marks it keeps.
 * The length of a string's decomposed form is the sum of its characters' decomposed lengths, since decomposition maps each character alone.
 */
export function cutLine(line: string): string {
  if (line.length <= LINE_CHARACTERS && line.normalize("NFKD").length <= LINE_CHARACTERS) return line;
  let units = 0;
  let length = 0;
  let end = 0;
  let base = 0;
  for (const char of line) {
    const mark = /\p{M}/u.test(char);
    units += char.length;
    length += char.normalize("NFKD").length;
    if (units > LINE_CHARACTERS || length > LINE_CHARACTERS) return line.slice(0, mark ? base : end);
    if (!mark) base = end;
    end += char.length;
  }
  return line;
}

function pageLines(page: string): Line[] {
  const lines: Line[] = [];
  let at = 0;
  for (const source of page.split("\n", SOURCE_LINES)) {
    const raw = cutLine(source.replace(/\s+/gu, (run) => (run.includes("\t") ? "\t" : " ")).trim());
    const key = LEADER.test(raw) ? "" : words(raw);
    if (key) lines.push({ raw, key, at });
    if (lines.length >= PAGE_LINES) break;
    at += source.length + 1;
  }
  return lines;
}

function citation(raw: string): boolean {
  return HEADING.test(raw) || NUMBERED.test(raw) || JOURNAL.test(raw) || VANCOUVER.test(raw);
}

// A byline holds names, initials, affiliation marks and particles; any other lower-case word marks prose. A trailing group credit is allowed.
function nameLine(raw: string): boolean {
  if (/\bet\s+al\b/iu.test(raw) || citation(raw)) return false;
  const tokens = raw.replace(GROUP, "").replace(SUPERSCRIPT, " ").normalize("NFKD").replace(/\p{M}/gu, "").match(/[\p{L}\p{N}]+/gu) ?? [];
  return tokens.every((token) => !/^\p{Ll}{2,}$/u.test(token) || PARTICLES.has(token));
}

// A running header differs from page to page only by a page number or a roman numeral at either end.
function headerKey(key: string): string {
  const parts = key.split(" ");
  if (parts.length > 1 && PAGE_NUMBER.test(parts[0])) parts.shift();
  if (parts.length > 1 && PAGE_NUMBER.test(parts.at(-1)!)) parts.pop();
  return parts.join(" ");
}

// Two or more names, or one name with an initial or an affiliation mark; a title-cased label such as "Open Access" is not a person byline.
// A number of three or more digits is a year, a postcode or a page, never an affiliation mark, so "Trinity Term 2020" is not a name.
function personByline(raw: string): boolean {
  if (!nameLine(raw) || /\p{N}{3}/u.test(raw.replace(SUPERSCRIPT, " "))) return false;
  let names = 0;
  let marked = MARKS.test(raw) || raw.search(SUPERSCRIPT) !== -1;
  for (const segment of raw.replace(GROUP, "").replace(SUPERSCRIPT, " ").normalize("NFKD").replace(/\p{M}/gu, "").split(NAME_SEPARATOR)) {
    const tokens = segment.match(/[\p{L}\p{N}]+/gu) ?? [];
    while (tokens.length && /^(?:\p{N}+|\p{Ll})$/u.test(tokens.at(-1)!)) { tokens.pop(); marked = true; }
    if (tokens.length && /\p{L}\p{N}+$/u.test(tokens.at(-1)!)) { tokens[tokens.length - 1] = tokens.at(-1)!.replace(/\p{N}+$/u, ""); marked = true; }
    if (tokens.length < 2) continue;
    if (tokens.length > 5 || tokens.some((token) => /\p{N}/u.test(token) || CONNECTORS.has(token.toLowerCase()) || !(/^\p{Lu}/u.test(token) || NAME_PARTICLES.has(token)))) return false;
    if (tokens.some((token) => /^\p{Lu}$/u.test(token))) marked = true;
    names++;
  }
  return names >= 2 || (names === 1 && marked);
}

// One plain name such as "Margaret Okonkwo" under another paper's title is that paper's byline, so a second header with one author counts too.
const PLAIN_NAME = /^\s*\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)?(?:\s+\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)?){1,2}\s*$/u;
// These forms are names too, but a label, a place or a masthead can take them: one name in capitals or of four words, surnames with initials only, surname-first names and CJK names.
const CAPS_NAME = /^\s*\p{Lu}{2,}(?:[-'\u2019]\p{Lu}{2,})?(?:\s+\p{Lu}{2,}(?:[-'\u2019]\p{Lu}{2,})?){1,3}\s*$/u;
const LONG_NAME = /^\s*\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)?(?:\s+\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)?){3}\s*$/u;
const SURNAME = /^\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)*$/u;
const GIVEN = /^\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)*(?:\s+\p{Lu}\.?)*$/u;
const INITIALLED = /^\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)*\s+(?:\p{Lu}\.?){1,3}$/u;
const INITIALS_FIRST = /^\s*\p{Lu}{2,3}\s+\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)*\s*$/u;
const CJK = String.raw`\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}`;
const CJK_NAME = new RegExp(`^[${CJK}]{2,4}$`, "u");
const CJK_CHAR = new RegExp(`[${CJK}]`, "gu");
const CJK_LINE = new RegExp(`^[${CJK}\\p{P}\\s]+$`, "u");
const CJK_NAME_PART = new RegExp(`\\p{L}{2}|[${CJK}]`, "u");
// Counted apart from the line check, so no nested quantifier can backtrack on a long line.
const cjkTitle = (raw: string) => CJK_LINE.test(raw) && (raw.match(CJK_CHAR) ?? []).length >= 5;
const NAME_PART = /^(?:\p{Lu}\p{Ll}+(?:[-'\u2019]?\p{Lu}\p{Ll}+|[-'\u2019]\p{Ll}+)*|(?:al|el)-\p{Lu}\p{Ll}+)$/u;

// clear: two or more people, or one with an initial or a mark; plain: one plain name such as "Margaret Okonkwo"; weak: a form that a label, a place or a masthead can also take.
type Kind = "clear" | "plain" | "weak";
type Header = "clear" | "weak";
interface Byline { kind: Kind; several: boolean }

const plainWords = (raw: string) => !raw.split(/\s+/).some((word) => CONNECTORS.has(word.toLowerCase()));

function names(raw: string): string[] {
  return splitNames(raw).filter((name) => CJK_NAME_PART.test(name));
}

const people = (raw: string) => names(raw).length;

// Every name has two to four words, and the line is in capitals or every name has initials, as in "ANNA JONES, BOB BROWN" or "JA Smith and PB Jones".
// A list of places, such as "King Fahd Hospital, Riyadh, Saudi Arabia" or "Washington University, St Louis", fails one of these.
function personList(raw: string): boolean {
  const list = names(raw).map((name) => name.replace(/[\p{N}*\u2217\u2020\u2021\u00a7\u00b6]+$/u, "").trim().split(/\s+/u));
  return list.length >= 2 && list.every((tokens) => tokens.length >= 2 && tokens.length <= 4)
    && (!/\p{Ll}/u.test(raw) || list.every((tokens) => tokens.some((token) => /^\p{Lu}{1,3}\.?$/u.test(token))));
}

// Whether a line under a title reads as names, and in which form; a leading "By" or "Author:", an honorific and a degree or suffix are dropped.
function byline(raw: string): Byline | null {
  const text = dropSuffixes(raw.replace(AUTHOR_LABEL, "").replace(HONORIFIC, ""));
  if (text.includes(":")) return null;
  const several = people(text) >= 2;
  if (personByline(text)) return { kind: "clear", several };
  if (nameLine(text) && PLAIN_NAME.test(text) && plainWords(text)) return { kind: "plain", several };
  const tokens = text.trim().split(/\s+/u);
  const linked = tokens.length >= 2 && tokens.length <= 5 && tokens.filter((token) => NAME_PART.test(token)).length >= 2 && tokens.every((token) => NAME_PART.test(token) || NAME_PARTICLES.has(token));
  if ((CAPS_NAME.test(text) || LONG_NAME.test(text) || INITIALS_FIRST.test(text) || linked) && plainWords(text)) return { kind: "weak", several };
  const names = splitNames(text).filter(Boolean);
  if (names.length && names.every((name) => INITIALLED.test(name))) return { kind: "weak", several };
  if (names.length >= 4 && names.length % 2 === 0 && names.every((name, index) => (index % 2 ? GIVEN : SURNAME).test(name))) return { kind: "weak", several };
  const cjk = text.trim().split(/[\s,;\u3001\uff0c\uff1b]+/u).filter(Boolean);
  return cjk.length && cjk.every((name) => CJK_NAME.test(name)) ? { kind: "weak", several: cjk.length >= 2 } : null;
}

// Three words of two or more letters, so a letter-spaced label such as "A R T I C L E" is not a title.
function titleLine(line: Line): boolean {
  return (line.raw.match(/[\p{L}\p{N}]{2,}/gu) ?? []).length >= 3 && !citation(line.raw) && !NOTICES.has(line.key) && !personByline(line.raw) && !/\b10\.\d{4,9}\//u.test(line.raw) && !/[,;]\s*$/u.test(line.raw);
}

// Folding keeps the length of most text, so the same offset finds a lower-case "y", "e" or "i" between names, where an initial would be upper case.
function namesFirst(raw: string, family: RegExp): boolean {
  const spaced = raw.replace(SUPERSCRIPT, "1 ");
  const text = fold(spaced);
  const match = family.exec(text);
  if (match === null || SEPARATOR.test(text.slice(0, match.index))) return false;
  const cased = spaced.normalize("NFKD").replace(/\p{M}/gu, "").replace(/\u00ad\s*/gu, "").replace(/[\p{Dash_Punctuation}\u2212]/gu, "-").replace(/&/g, " and ");
  return cased.length !== text.length || !/\s[eiy]\s/u.test(cased.slice(0, match.index));
}

function startsLower(text: string): boolean {
  return /^\p{Ll}/u.test(text.normalize("NFKD").replace(/[^\p{L}\p{N}]/gu, ""));
}

interface Target { title: (candidate: string) => boolean; family: RegExp; lowerTitle: boolean; repeated(key: string): boolean }
interface Match { page: number; start: number; end: number }

function wantedTitle(lines: readonly Line[], end: number, target: Target): boolean {
  for (let start = end; start >= 0 && start > end - TITLE_LINES; start--) {
    if (target.title(words(lines.slice(start, end + 1).map((line) => line.raw).join("\n")))) return true;
  }
  return false;
}

// The title must be whole lines followed at once by a byline that names the first author first, before any reference line or notice label.
function titlePage(lines: readonly Line[], before: readonly Line[], target: Target): Omit<Match, "page"> | null {
  if (before.some((line) => NOTICES.has(line.key))) return null;
  const stops = [lines.findIndex((line) => HEADING.test(line.raw) || NUMBERED.test(line.raw)), lines.findIndex((line) => NOTICES.has(line.key))].filter((index) => index >= 0);
  const limit = Math.min(lines.length, ...stops);
  for (let start = 0; start < Math.min(limit, TOP.lines) && lines[start].at < TOP.characters; start++) {
    if (start > 0 && CONTINUES.test(lines[start - 1].raw)) continue;
    if (startsLower(lines[start].raw) && !target.lowerTitle) continue;
    for (let end = start; end < Math.min(limit, start + TITLE_LINES); end++) {
      if (!target.title(words(lines.slice(start, end + 1).map((line) => line.raw).join("\n")))) continue;
      const byline = end + 1 < limit ? lines[end + 1] : undefined;
      if (!byline || target.repeated(byline.key) || !nameLine(byline.raw) || !namesFirst(byline.raw, target.family)) continue;
      return { start, end };
    }
  }
  return null;
}

// A clear title has no closing punctuation and is not cut off, unlike an affiliation or a sentence.
function clearTitle(line: Line): boolean {
  const raw = line.raw.trim();
  return !CONTINUES.test(raw) && !/[.,;:)]$/u.test(raw) && !/[@=]/u.test(raw) && /\p{Ll}/u.test(raw);
}

// A two-word title such as "Tidal Dynamics" over two or more full names is a weak header, as a label such as "Editorial board" can stand there too.
function shortTitle(line: Line): boolean {
  return line.key.split(" ").length === 2 && !citation(line.raw) && !NOTICES.has(line.key) && !personByline(line.raw) && clearTitle(line);
}

const NAME_WORD = /^(?:\p{Lu}\.?|\p{Lu}\p{Ll}+(?:[-'\u2019]\p{Lu}?\p{Ll}+)*)$/u;

// Two or more full names; a part that holds only affiliation marks, as in "Newton1,2", is not a name.
function clearByline(raw: string): boolean {
  const names = splitNames(raw).filter((name) => /\p{L}/u.test(name));
  return names.length >= 2 && names.every((name) => {
    const tokens = name.replace(/[\p{N}*\u2217\u2020\u2021\u00a7\u00b6]+$/u, "").trim().split(/\s+/u);
    return tokens.length >= 2 && tokens.length <= 6 && tokens.every((token) => NAME_WORD.test(token) || NAME_PARTICLES.has(token)) && /^\p{Lu}\p{Ll}/u.test(tokens.at(-1)!);
  });
}

// A title over a line of names, where the title ends at index and may start no earlier than first.
// A title whose last line has one or two words, a two-word title and a CJK title are weak headers.
function headerAt(lines: readonly Line[], index: number, target: Target, first: number): Byline | null {
  const title = lines[index];
  if (index + 1 >= lines.length || wantedTitle(lines, index, target)) return null;
  const names = byline(lines[index + 1].raw);
  if (names === null) return null;
  if (titleLine(title)) return names;
  const weak = { kind: "weak" as const, several: names.several };
  if (cjkTitle(title.raw) || shortTitle(title)) return weak;
  if (!titlePiece(title) || title.key.split(" ").length > 2) return null;
  for (let start = index - 1; start >= first && start > index - TITLE_LINES && titlePiece(lines[start]); start--) {
    if ((lines.slice(start, index + 1).map((line) => line.raw).join(" ").match(/[\p{L}\p{N}]{2,}/gu) ?? []).length >= 3) return weak;
  }
  return null;
}

// Body text: six or more words with three or more lower-case words of three or more letters that are not connectors, a sentence break,
// or a run of CJK text; a line with a link or an e-mail address is a masthead line.
function prose(line: Line): boolean {
  const tokens = line.raw.match(/\p{L}+/gu) ?? [];
  if (/www\.|https?:|@/iu.test(line.raw)) return false;
  return (tokens.length >= 6 && tokens.filter((token) => /^\p{Ll}{3,}/u.test(token) && !CONNECTORS.has(token)).length >= 3)
    || (tokens.length >= 5 && /[.;!?]\s+\p{Lu}\p{Ll}/u.test(line.raw)) || (line.raw.match(CJK_CHAR) ?? []).length >= 15;
}

const DOI_LINE = /^\s*(?:doi:?\s*|https?:\/\/(?:dx\.)?doi\.org\/)?10\.\d{4,9}\/\S+\s*$/iu;

// Lines that a list of papers may hold between one entry and the next: more full names, a short label, a page number,
// a citation or copyright line, a short line with a number such as "J. Tidal Stud. 12, 1-10." or "Materials Series, Paper 1", or a DOI.
function listFiller(line: Line): boolean {
  const words = line.key.split(" ").length;
  return clearByline(line.raw) || NOTICES.has(line.key) || citation(line.raw) || DOI_LINE.test(line.raw) || /^[\p{N}\s,*\u2217\u2020\u2021\u00a7\u00b6]+$/u.test(line.raw)
    || /^\s*(?:\u00a9|\(c\)|copyright\b)|all rights reserved/iu.test(line.raw) || (/\p{N}/u.test(line.raw) && (words <= 6 || (words <= 8 && /\.\s*$/u.test(line.raw))))
    || (words <= 4 && !/[@\p{N},;:]/u.test(line.raw));
}

const address = (raw: string) => (raw.match(/,/gu) ?? []).length >= 2 && !prose({ raw, key: "", at: 0 });

function titlePiece(line: Line): boolean {
  const raw = line.raw.trim();
  return !citation(raw) && !NOTICES.has(line.key) && !personByline(raw) && !/[@=]/u.test(raw) && !/[.,;]$/u.test(raw) && !/[.;!?]\s+\p{Lu}/u.test(raw) && (raw.match(/,/gu) ?? []).length < 2;
}

// After the paper's own address two or more people under a full title, or a two-word title over full names, count;
// one person, a wrapped title that ends in one or two words and a CJK title are skipped, because a label, a place or a masthead can take them.
function afterAddress(found: Byline, title: Line, next: string): boolean {
  return found.several && (found.kind === "clear" || titleLine(title) || (shortTitle(title) && clearByline(next)));
}

// After the match only the header block can hold another paper: a list of title-and-byline pairs, perhaps with a label between them.
// The block ends at e-mail addresses or prose, because below them a heading over names, such as "Statement of Author Contributions" over "Anna Jones, Bob Brown",
// cannot be told from a second paper; after the paper's own address (two or more commas) the forms that afterAddress names cast doubt, whatever the title's length,
// because an address line between two papers never leaves the result same-paper.
// A clear title over two or more full names calls it, and a looser list of two or more people casts doubt.
// One person there is the next author of a byline printed one author to a line, each over an affiliation, so it does not count.
// When the matched title is a running header, any header in the block calls it.
// The scan gives up after a fixed number of filler lines, so a long page costs no more than a short one.
function listedAfter(lines: readonly Line[], from: number, target: Target, header: boolean): Header | null {
  let filler = 0;
  let addressed = false;
  for (let index = from; index + 1 < lines.length; index++) {
    for (let end = index; end + 1 < lines.length && end < index + TITLE_LINES && titlePiece(lines[end]); end++) {
      const found = headerAt(lines, end, target, index);
      if (found === null) continue;
      if (addressed) {
        if (afterAddress(found, lines[end], lines[end + 1].raw)) return "weak";
        continue;
      }
      if (header) return found.kind === "weak" ? "weak" : "clear";
      if (found.kind === "clear" && clearByline(lines[end + 1].raw)) return clearTitle(lines[end]) ? "clear" : "weak";
      if (found.several && (found.kind === "weak" || personList(lines[end + 1].raw))) return "weak";
    }
    if (++filler > FILLER_LINES) return null;
    if (listFiller(lines[index])) continue;
    if (!address(lines[index].raw)) return null;
    addressed = true;
  }
  return null;
}

// Before the match a title over two or more people, or one with an initial or a mark, calls it anywhere on the first two pages.
// One plain name calls it when body text follows within three lines, and otherwise casts doubt, because a label such as
// "Contents lists available at ScienceDirect" over a journal name such as "Clinical Neurophysiology" has the same shape.
// A weak form casts doubt only when body text follows, so an article label such as "ORIGINAL RESEARCH" under a journal name is ignored.
function secondPaper(pages: readonly (readonly Line[])[], match: Match, target: Target): Header | null {
  const kinds: Header[] = [];
  for (let page = 0; page <= match.page; page++) {
    const lines = pages[page];
    const limit = page < match.page ? lines.length : match.start;
    for (let index = 0; index + 1 < limit; index++) {
      const found = headerAt(lines, index, target, 0);
      if (found === null) continue;
      const body = lines.slice(index + 2, Math.min(index + 5, limit)).some(prose);
      if (found.kind === "clear" || (found.kind === "plain" && body)) kinds.push("clear");
      else if (found.kind === "plain" || body) kinds.push("weak");
    }
  }
  const header = pages[match.page].slice(match.start, match.end + 1).every((line) => target.repeated(line.key));
  const listed = listedAfter(pages[match.page], match.end + 2, target, header);
  if (listed) kinds.push(listed);
  return kinds.includes("clear") ? "clear" : kinds.includes("weak") ? "weak" : null;
}

export function recordHasAuthor(record: PdfRecord): boolean {
  return familyPattern(record.authors[0]?.family ?? "") !== null;
}

function printedDois(text: PdfText, record: PdfRecord): { printed: string[]; expected: string | null; printedDoi: string | null } {
  const printed = [...new Set((text.pages.slice(0, 2).join("\n").match(DOI) ?? []).map(normaliseDoi).filter((doi): doi is string => doi !== null))];
  const expected = record.doi ? normaliseDoi(record.doi) : null;
  return { printed, expected, printedDoi: (expected && printed.includes(expected) ? expected : printed[0]) ?? null };
}

// A printed web page has no byline, so its title phrase may stand anywhere between word edges in the top of page one, before a reference-list heading.
// One walk from each word start, rather than a match of every pair of word gaps, keeps this server-process check linear in the page words.
function pageTitle(page: string, walk: (candidate: string, from: number) => number): boolean {
  const lines = pageLines(page.slice(0, PAGE_TOP));
  const heading = lines.findIndex((line) => HEADING.test(line.raw));
  const header = words((heading < 0 ? lines : lines.slice(0, heading)).map((line) => line.raw).join("\n"));
  const edge = (at: number) => at === header.length || header[at] === " " || header[at] === BREAK;
  const starts = [0, ...[...header.matchAll(/[ \u0001]/gu)].map((gap) => gap.index + 1)];
  return starts.some((start) => {
    const end = walk(header, start);
    return end > start && edge(end);
  });
}

function pageIdentity(text: PdfText, record: PdfRecord): PdfIdentity {
  const walk = titleWalk(record.title);
  const { printedDoi } = printedDois(text, record);
  const found = walk !== null && pageTitle(text.pages[0] ?? "", walk);
  return found ? { state: "same-paper", by: "page-title", printedDoi } : { state: "different-paper", printedDoi };
}

export function pdfIdentity(text: PdfText, record: PdfRecord): PdfIdentity {
  if (record.rule === "page-title") return pageIdentity(text, record);
  const family = familyPattern(record.authors[0]?.family ?? "");
  if (!family) return { state: "record-has-no-author" };
  const pages = text.pages.slice(0, 2).map(pageLines);
  const headers = pages.map((lines) => new Set(lines.map((line) => headerKey(line.key))));
  const title = titleMatcher(record.title);
  const target: Target | null = title ? {
    title, family, lowerTitle: startsLower(record.title),
    repeated: (key) => headers.length === 2 && headers.every((set) => set.has(headerKey(key))),
  } : null;
  let match: Match | null = null;
  for (let page = 0; target !== null && match === null && page < pages.length; page++) {
    const found = titlePage(pages[page], pages.slice(0, page).flat(), target);
    if (found) match = { page, ...found };
  }
  const second = target !== null && match !== null ? secondPaper(pages, match, target) : null;
  const found = target !== null && match !== null && second !== "clear";
  const { printed, expected, printedDoi } = printedDois(text, record);
  if (!found) return { state: "different-paper", printedDoi };
  const reasons: string[] = [];
  if (second === "weak") reasons.push("Near the matching title, another title stands over a line that may name its authors (in capitals, by surname and initials, surname first, in four words or in CJK script).");
  if (expected && printed.length && !printed.includes(expected)) reasons.push("The first two pages print other DOIs but not the record's DOI, despite matching the title and first author.");
  return reasons.length ? { state: "doubtful", printedDoi, reasons } : { state: "same-paper", by: "title-and-author", printedDoi };
}

export type FieldName = RecordField;

export type FieldCheck =
  | { field: FieldName; state: "match"; value: string }
  | { field: FieldName; state: "mismatch"; entry: string; record: string }
  | { field: FieldName; state: "entry-only"; entry: string }
  | { field: FieldName; state: "record-only"; record: string };

/** `unmet` names each deciding field that does not match and every other field that disagrees; it is empty when the entry matches. */
export interface RecordComparison { state: "matches" | "differs"; fields: FieldCheck[]; unmet: FieldName[] }

const DECIDING: Record<SourceRecord["kind"], readonly FieldName[]> = { registry: ["title", "authors", "year"], page: ["type", "title", "host"] };
const LISTED_NAMES = 5;

function nameList(names: readonly string[]): string {
  return names.length > LISTED_NAMES ? `${names.slice(0, LISTED_NAMES).join(", ")} and ${names.length - LISTED_NAMES} more` : names.join(", ");
}

function fieldWords(text: string): string {
  return words(text.replace(/\s+/g, " "));
}

// Particles such as "van der" or "De La" lead a family name in one source and are missing in another.
// The list is narrower than the byline list NAME_PARTICLES, because each word dropped here makes two family names equal.
const FAMILY_PARTICLES = new Set(["van", "von", "der", "den", "de", "del", "della", "di", "da", "das", "do", "dos", "du", "la", "le", "ten", "ter", "zu", "bin", "ibn", "al", "el"]);

function withoutParticles(name: string): string {
  const parts = name.trim().split(/\s+/u);
  let first = 0;
  while (first < parts.length - 1 && (/^\p{Ll}/u.test(parts[first]) || FAMILY_PARTICLES.has(fieldWords(parts[first])))) first++;
  return fieldWords(parts.slice(first).join(" "));
}

function sameName(entry: string, record: string): boolean {
  const name = withoutParticles(entry);
  return name !== "" && name === withoutParticles(record);
}

function urlHost(url: string | undefined): string | null {
  try { return url ? new URL(url.trim()).hostname.toLowerCase().replace(/^www\./u, "") : null; }
  catch { return null; }
}

function sameAuthors(entry: readonly string[], record: readonly string[]): boolean {
  const others = entry.at(-1)?.toLowerCase() === "others";
  const listed = others ? entry.slice(0, -1) : entry;
  if (!listed.length || (others ? record.length < listed.length : record.length !== listed.length)) return false;
  return listed.every((name, index) => sameName(name, record[index]));
}

function field(name: FieldName, entry: string | null | undefined, record: string | null | undefined, same: (entry: string, record: string) => boolean = (a, b) => fieldWords(a) === fieldWords(b)): FieldCheck | null {
  const left = entry?.trim() || null;
  const right = record?.trim() || null;
  if (left && right) return same(left, right) ? { field: name, state: "match", value: left } : { field: name, state: "mismatch", entry: left, record: right };
  if (left) return { field: name, state: "entry-only", entry: left };
  if (right) return { field: name, state: "record-only", record: right };
  return null;
}

// The dashes and minus signs bib.py record ends a first page at, since bib.py add writes a minus sign in pages as a range dash.
const PAGE_END = /\s*[-\u2010-\u2015\u2212\u207b\u208b]+\s*/u;

function firstPage(pages: string | undefined): string | undefined {
  return pages === undefined ? undefined : latexToText(pages).split(PAGE_END)[0];
}

/**
 * Compares a library entry with its record field by field after normalisation (LaTeX to text, accents, dashes, case and
 * punctuation); family names must agree whole, apart from leading lower-case particles. An entry matches a registry
 * record when title, authors and year agree, and an @online entry matches its page when type, title and URL host agree,
 * and the year when either gives one, since a page often names no author or date; in both cases no field may disagree. A field only one side gives is listed
 * but does not decide.
 */
export function compareRecord(entry: LibraryEntry, record: SourceRecord): RecordComparison {
  const fields = entry.fields;
  const entryTitle = latexToText(fields.title ?? "");
  const titles = [record.title, record.title && record.subtitle ? `${record.title}: ${record.subtitle}` : null].filter((title): title is string => !!title);
  const entryAuthors = entryFamilyNames(fields);
  const recordAuthors = record.authors.map((person) => person.family);
  const checks: (FieldCheck | null)[] = [
    field("type", entry.type.toLowerCase(), `${record.type} (${record.bibtexTypes.length ? record.bibtexTypes.join(" or ") : "no BibTeX type known"})`,
      (type) => record.bibtexTypes.includes(type)),
    field("title", entryTitle, titles[0], () => titles.some((title) => fieldWords(title) === fieldWords(entryTitle))),
    field("authors", nameList(entryAuthors), nameList(recordAuthors), () => sameAuthors(entryAuthors, recordAuthors)),
    field("year", fields.year ?? fields.date?.slice(0, 4), record.year === null ? null : String(record.year)),
  ];
  if (record.kind === "page") checks.push(field("host", urlHost(fields.url), urlHost(record.url)));
  if (record.kind === "registry") {
    const containers = [fields.journal, fields.journaltitle, fields.booktitle, fields.series].filter((value): value is string => !!value?.trim()).map(latexToText);
    checks.push(
      field("container", containers[0], record.containers[0], () => containers.some((name) => record.containers.some((container) => fieldWords(container) === fieldWords(name)))),
      field("volume", fields.volume && latexToText(fields.volume), record.volume),
      field("issue", (fields.number ?? fields.issue) && latexToText(fields.number ?? fields.issue), record.issue),
      field("firstPage", firstPage(fields.pages), record.firstPage),
    );
  }
  const listed = checks.filter((check): check is FieldCheck => check !== null);
  const state = (name: FieldName) => listed.find((check) => check.field === name)?.state;
  const deciding = record.kind === "page" && state("year") ? [...DECIDING.page, "year" as const] : DECIDING[record.kind];
  const unmet = [...new Set([...deciding.filter((name) => state(name) !== "match"), ...listed.filter((check) => check.state === "mismatch").map((check) => check.field)])];
  return { state: unmet.length ? "differs" : "matches", fields: listed, unmet };
}

/** One page, or two when the quote runs across a page break. */
export interface PageSpan { first: number; last: number }

export function spanText(span: PageSpan): string {
  return span.first === span.last ? `p. ${span.first}` : `pp. ${span.first}–${span.last}`;
}

export type QuoteMatch =
  | { state: "found"; at: PageSpan; span: string; stated: number | null; others: PageSpan[] }
  | { state: "other-page"; at: PageSpan; span: string; stated: number; others: PageSpan[] }
  | { state: "not-found"; closest: { page: number; words: number; of: number } | null }
  | { state: "no-text" };

const WORD = /[\p{L}\p{N}]/u;
const LIGATURE = /[\u0132\u0133\u01c4-\u01cc\u01f1-\u01f3\ufb00-\ufb06\ufb13-\ufb17]/u;
const LINE_END = /[^\S\r\n]*\r?\n[^\S\r\n]*(?=[\p{L}\p{N}])/uy;
const SOFT_HYPHEN = "\u00ad";
const DASH = /[\p{Dash_Punctuation}−]/u;
// After a dash at a line end the line break is read as a space or as nothing, as the quote has it.
const DASH_BREAK = "\u0002";

interface Folded { text: string; at: number[] }

function foldChar(char: string): string {
  if (LIGATURE.test(char)) return char.normalize("NFKC");
  if (/[‘’‚‛′ʼ]/u.test(char)) return "'";
  if (/[“”„‟″]/u.test(char)) return '"';
  return DASH.test(char) ? "-" : char;
}

/**
 * Canonical composition, then a narrow typographic fold: ligatures are spelt out, curly quote marks and primes become
 * straight, dashes and the minus sign become a hyphen and every run of white space becomes one space. Zero-width and
 * other format characters and control characters are dropped; digits, superscripts and all other characters stay.
 * In page text an ASCII hyphen after a letter or digit and before one newline and a letter or digit becomes BREAK, a
 * soft hyphen there joins the lines, and the line break after any other dash there becomes DASH_BREAK. `at` holds, for each UTF-16 unit of the folded text, the index of its character in the composed text.
 */
function foldQuote(source: string, lines: boolean): Folded {
  const text = source.normalize("NFC");
  const out: string[] = [];
  const at: number[] = [];
  const emit = (value: string, index: number) => {
    for (const char of value) {
      out.push(char);
      for (let unit = 0; unit < char.length; unit++) at.push(index);
    }
  };
  for (let index = 0; index < text.length;) {
    const char = String.fromCodePoint(text.codePointAt(index)!);
    const next = index + char.length;
    LINE_END.lastIndex = next;
    if (lines && (char === "-" || char === SOFT_HYPHEN) && WORD.test(out.at(-1) ?? "") && LINE_END.test(text)) {
      if (char === "-") emit(BREAK, index);
      index = LINE_END.lastIndex;
      continue;
    }
    LINE_END.lastIndex = next;
    if (lines && char !== "-" && DASH.test(char) && LINE_END.test(text)) {
      emit("-", index);
      emit(DASH_BREAK, next);
      index = LINE_END.lastIndex;
      continue;
    }
    const space = /\s/u.test(char) && !/\p{Cf}/u.test(char);
    if (space && out.at(-1) !== " ") emit(" ", index);
    else if (!space && char !== SOFT_HYPHEN && !/[\p{Cc}\p{Cf}]/u.test(char)) emit(foldChar(char), index);
    index = next;
  }
  return { text: out.join(""), at };
}

function pageText(page: string): string {
  return foldQuote(page, true).text;
}

/** The quote as it is matched: folded as page text is, except that a newline is only a space, and one pair of enclosing quote marks dropped. */
export function quoteText(quote: string): string {
  const plain = foldQuote(quote, false).text.trim();
  return plain.length > 1 && plain.startsWith('"') && plain.endsWith('"') ? plain.slice(1, -1).trim() : plain;
}

// BREAK counts as a letter at both ends, so a quote can never start or end inside a word split at a line end.
const EDGE = `[\\p{L}\\p{N}${BREAK}]`;

// A quote never starts or stops inside a printed number: a decimal point or a thousands separator at its edge, next to
// its own digit, must not touch a digit on the page, so "was 1." is not "was 1.5", and a digit at its edge must not
// touch such a mark that a digit follows, so "was 1" is not "was 1.5" and "5 mg" is not "10.5 mg".
// The cost: the rule cannot tell a decimal from a year before a footnote marker that the text layer runs on, so on the
// page "in 2019.7 Patients" the quotes "in 2019." and "in 2019" are not found; that is a false not-found, never a false found.
const NUMBER_MARK = /^[.,\u00b7\u066b\u066c]$/u;
const MARK = "[.,\\u00b7\\u066b\\u066c]";
const DIGIT = /^\p{N}$/u;

// A hyphen at a line end may split one word or end a hyphenated compound, so the pattern accepts both readings and nothing else.
function quotePattern(quote: string): RegExp {
  const chars = [...quote];
  const numberEdge = (mark: string, digit: string) => NUMBER_MARK.test(mark) && DIGIT.test(digit);
  let source = WORD.test(chars[0] ?? "") ? `(?<!${EDGE})` : numberEdge(chars[0] ?? "", chars[1] ?? "") ? "(?<!\\p{N})" : "";
  if (DIGIT.test(chars[0] ?? "")) source += `(?<!\\p{N}${MARK})`;
  chars.forEach((char, index) => {
    const before = chars[index - 1] ?? "";
    const after = chars[index + 1] ?? "";
    if (char === "-" && WORD.test(before) && WORD.test(after)) source += `(?:-${DASH_BREAK}?|${BREAK})`;
    else if (char === "-") source += WORD.test(after) ? `-${DASH_BREAK}?` : "-";
    else if (char === " " && before === "-") source += `(?: |${DASH_BREAK})`;
    else source += char.replace(/[\\^$.*+?()[\]{}|/]/u, "\\$&");
    if (WORD.test(char) && WORD.test(after)) source += `${BREAK}?`;
  });
  if (WORD.test(chars.at(-1) ?? "")) source += `(?!${EDGE})`;
  else if (numberEdge(chars.at(-1) ?? "", chars.at(-2) ?? "")) source += "(?!\\p{N})";
  if (DIGIT.test(chars.at(-1) ?? "")) source += `(?!${MARK}\\p{N})`;
  return new RegExp(source, "u");
}

/** Whether the quote starts or stops at a digit, or at a mark next to its own digit, where the number rule may refuse a match. */
export function atNumberEdge(quote: string): boolean {
  const chars = [...quoteText(quote)];
  const markEdge = (mark = "", digit = "") => NUMBER_MARK.test(mark) && DIGIT.test(digit);
  return DIGIT.test(chars[0] ?? "") || DIGIT.test(chars.at(-1) ?? "") || markEdge(chars[0], chars[1]) || markEdge(chars.at(-1), chars.at(-2));
}

const CLOSEST_CELLS = 20_000_000;

/** Only the page and how many of the quote's words it holds in order: the page's own words never reach the result. */
function closestRun(pages: readonly string[], quote: string): { page: number; words: number; of: number } | null {
  const want = (quote.match(/[\p{L}\p{N}]+/gu) ?? []).map((word) => word.toLowerCase());
  let best = { length: 0, page: 0 };
  let budget = CLOSEST_CELLS;
  pages.forEach((page, index) => {
    const tokens = pageText(page).replaceAll(BREAK, "").match(/[\p{L}\p{N}]+/gu) ?? [];
    if ((budget -= tokens.length * want.length) < 0) return;
    let previous = new Uint16Array(want.length + 1);
    tokens.forEach((token) => {
      const current = new Uint16Array(want.length + 1);
      const word = token.toLowerCase();
      want.forEach((wanted, position) => {
        if (wanted !== word) return;
        current[position + 1] = previous[position] + 1;
        if (current[position + 1] > best.length) best = { length: current[position + 1], page: index + 1 };
      });
      previous = current;
    });
  });
  return best.length >= 3 ? { page: best.page, words: best.length, of: want.length } : null;
}

/** A PDF none of whose pages holds a letter or digit has no text layer, as a scanned image has none. */
export function hasTextLayer(pages: readonly string[]): boolean {
  return pages.some((page) => WORD.test(page));
}

const SEAM_LINES = 4;
const FURNITURE = /^\s*(?:https?:\/\/|www\.)\S*\s*$|\bdoi:|©|\bcopyright\b|\blicen[cs]ed?\b/iu;
const lineKey = (line: string) => line.trim().replace(/\p{N}+/gu, "#").replace(/\s+/gu, " ");

/** Each page's top and foot lines, digits aside, and how many pages hold each, so a recurring line is found in one look-up per line. */
interface EdgeKeys { pages: Set<string>[]; counts: Map<string, number> }

function edgeKeys(pages: readonly string[]): EdgeKeys {
  const sets = pages.map((page) => {
    const lines = page.split(/\r?\n/).filter((line) => line.trim());
    return new Set([...lines.slice(0, SEAM_LINES), ...lines.slice(-SEAM_LINES)].map(lineKey));
  });
  const counts = new Map<string, number>();
  for (const set of sets) for (const key of set) counts.set(key, (counts.get(key) ?? 0) + 1);
  return { pages: sets, counts };
}

interface Side { text: string; start: number; end: number }

/**
 * The lines of one side of a page break without its page furniture: at most four lines next to the break that hold no
 * letter, a DOI, a licence or copyright notice or nothing but a link, or that recur, digits aside, at the top or foot of
 * another page. `start` and `end` are the kept text's offsets in the page.
 */
function seamSide(pages: readonly string[], keys: EdgeKeys, index: number, end: "head" | "tail"): Side {
  const page = pages[index];
  const lines = page.split("\n");
  const order = end === "tail" ? [...lines].reverse() : lines;
  let dropped = 0;
  let from = 0;
  for (; from < order.length; from++) {
    const key = lineKey(order[from]);
    if (!key) continue;
    const furniture = !/\p{L}/u.test(key) || FURNITURE.test(order[from]) || (keys.counts.get(key) ?? 0) > (keys.pages[index].has(key) ? 1 : 0);
    if (!furniture || dropped === SEAM_LINES) break;
    dropped++;
  }
  const offset = (count: number) => lines.slice(0, count).reduce((sum, line) => sum + line.length + 1, 0);
  const range = end === "head" ? { start: Math.min(page.length, offset(from)), end: page.length } : { start: 0, end: Math.max(0, offset(lines.length - from) - 1) };
  return { text: page.slice(range.start, range.end), ...range };
}

/**
 * The page's own characters for a match, with a ligature spelt out, white space as one space and each line-end hyphen
 * read as the quote reads it: kept where the quote has a hyphen, joined where the quote runs the word on.
 */
function pageWords(folded: Folded, composed: string, quote: string, start: number, end: number): string {
  const wanted = [...quote];
  const out: string[] = [];
  let position = 0;
  for (let index = start; index < end;) {
    const char = String.fromCodePoint(folded.text.codePointAt(index)!);
    index += char.length;
    if (char === BREAK || char === DASH_BREAK) {
      if (wanted[position] === (char === BREAK ? "-" : " ")) { out.push(wanted[position]); position++; }
      continue;
    }
    const source = String.fromCodePoint(composed.codePointAt(folded.at[index - char.length])!);
    out.push(char === " " || LIGATURE.test(source) ? char : source);
    position++;
  }
  return out.join("");
}

/** Where a word split by a hyphen at the foot of one page goes on at the top of the next: no single-page match may begin or end there. */
interface SplitEdges { start: number | null; end: number | null }

// A retry from inside a surrogate pair makes a /u search step back to the same match, so it starts after the whole first code point; matches then start ever later, which bounds the loop by the text's length.
const nextStart = (text: string, index: number) => index + ((text.codePointAt(index) ?? 0) > 0xffff ? 2 : 1);

function matchOn(pattern: RegExp, page: string, quote: string, split: SplitEdges): string | null {
  const folded = foldQuote(page, true);
  const search = new RegExp(pattern.source, "gu");
  for (let match = search.exec(folded.text); match; match = search.exec(folded.text)) {
    const end = match.index + match[0].length;
    if (folded.at[match.index] !== split.start && folded.at[end - 1] !== split.end) return pageWords(folded, page, quote, match.index, end);
    search.lastIndex = nextStart(folded.text, match.index);
  }
  return null;
}

function acrossSeam(pattern: RegExp, quote: string, tail: string, head: string): string | null {
  const composed = `${tail}\n${head}`;
  const joined = foldQuote(composed, true);
  const seam = tail.normalize("NFC").length;
  const firstHead = joined.at.findIndex((index) => index > seam);
  if (firstHead < 0) return null;
  const search = new RegExp(pattern.source, "gu");
  search.lastIndex = Math.max(0, firstHead - 2 * quote.length - 2);
  for (let match = search.exec(joined.text); match && match.index < firstHead; match = search.exec(joined.text)) {
    const end = match.index + match[0].length;
    if (joined.at[match.index] < seam && joined.at[end - 1] > seam) return pageWords(joined, composed.normalize("NFC"), quote, match.index, end);
    search.lastIndex = nextStart(joined.text, match.index);
  }
  return null;
}

/**
 * Finds the exact quote on reading-order page text after the typographic fold. Case, spaces and every other character
 * must agree, and the quote must start and end at word boundaries: a word split by a line-end hyphen counts as one word,
 * so neither half of it is a match, also when the hyphen ends a page. After a dash at a line end the line break reads as
 * a space or as nothing. A quote may also run from the foot of one page to the top of the next, past that break's page
 * furniture only. The stated page wins when the quote is on it; a near match is never a match, and
 * `closest` is only a hint. `span` is the page's own words for the match, as pageWords reads them.
 */
export function findQuote(source: readonly string[], quote: string, stated: number | null): QuoteMatch {
  if (!hasTextLayer(source)) return { state: "no-text" };
  const pages = source.map((page) => page.normalize("NFC"));
  const text = quoteText(quote);
  const pattern = quotePattern(text);
  const keys = edgeKeys(pages);
  const heads = pages.map((_, index) => seamSide(pages, keys, index, "head"));
  const tails = pages.map((_, index) => seamSide(pages, keys, index, "tail"));
  const splitAfter = pages.map((_, index) => {
    const foot = /([\p{L}\p{N}])[-\u00ad][^\S\r\n]*$/u.exec(tails[index].text);
    const top = index + 1 < pages.length ? /^\s*(?=[\p{L}\p{N}])/u.exec(heads[index + 1].text) : null;
    return foot && top ? { end: tails[index].start + foot.index, start: heads[index + 1].start + top[0].length } : null;
  });
  const hits: (PageSpan & { span: string })[] = pages.flatMap((page, index) => {
    const span = matchOn(pattern, page, text, { start: splitAfter[index - 1]?.start ?? null, end: splitAfter[index]?.end ?? null });
    return span === null ? [] : [{ first: index + 1, last: index + 1, span }];
  });
  for (let index = 0; index + 1 < pages.length; index++) {
    const span = acrossSeam(pattern, text, tails[index].text, heads[index + 1].text);
    if (span !== null) hits.push({ first: index + 1, last: index + 2, span });
  }
  if (!hits.length) return { state: "not-found", closest: closestRun(pages, text) };
  hits.sort((a, b) => a.first - b.first || a.last - b.last);
  const chosen = stated === null ? hits[0]
    : hits.find((hit) => hit.first === stated && hit.last === stated) ?? hits.find((hit) => hit.first <= stated && stated <= hit.last);
  const page = (hit: PageSpan): PageSpan => ({ first: hit.first, last: hit.last });
  const at = chosen ?? hits[0];
  const others = hits.filter((hit) => hit !== at).map(page);
  return stated === null || chosen ? { state: "found", at: page(at), span: at.span, stated, others } : { state: "other-page", at: page(at), span: at.span, stated, others };
}

export type NumberCheck =
  | { state: "none-in-claim" }
  | { state: "all-in-quote"; numbers: string[] }
  | { state: "missing"; numbers: string[]; missing: string[] };

const UNIT_NAMES: Record<string, string> = {
  "%": "%", "‰": "‰", percent: "%", "per cent": "%", thousand: "thousand", million: "million", billion: "billion", trillion: "trillion",
  s: "s", sec: "s", second: "s", seconds: "s", ms: "ms", millisecond: "ms", milliseconds: "ms", "µs": "µs", "μs": "µs", ns: "ns",
  min: "min", minute: "min", minutes: "min", h: "h", hr: "h", hour: "h", hours: "h",
  Hz: "Hz", mHz: "mHz", kHz: "kHz", MHz: "MHz", GHz: "GHz", hertz: "Hz",
  V: "V", mV: "mV", "µV": "µV", "μV": "µV", uV: "µV", nV: "nV", kV: "kV", volt: "V", volts: "V", mA: "mA", "µA": "µA", "μA": "µA", nA: "nA",
  W: "W", mW: "mW", kW: "kW", MW: "MW", dB: "dB", dBm: "dBm", dBV: "dBV", decibel: "dB", decibels: "dB", "Ω": "Ω", "kΩ": "kΩ", "MΩ": "MΩ",
  m: "m", cm: "cm", mm: "mm", "µm": "µm", "μm": "µm", nm: "nm", km: "km", g: "g", mg: "mg", "µg": "µg", "μg": "µg", ng: "ng", kg: "kg",
  gram: "g", grams: "g", kilogram: "kg", kilograms: "kg", milligram: "mg", milligrams: "mg",
  litre: "L", litres: "L", liter: "L", liters: "L", metre: "m", metres: "m", meter: "m", meters: "m",
  l: "L", L: "L", ml: "mL", mL: "mL", "µL": "µL", "μL": "µL", mol: "mol", mmol: "mmol", "µmol": "µmol", "μmol": "µmol",
  "°C": "°C", "℃": "°C", "°F": "°F", "°": "°", K: "K", bit: "bit", bits: "bit", kB: "kB", KB: "kB", MB: "MB", GB: "GB", TB: "TB",
  px: "px", fps: "fps", bpm: "bpm", mmHg: "mmHg",
};
const UNIT = Object.keys(UNIT_NAMES).sort((a, b) => b.length - a.length).map((name) => name.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&")).join("|");
const SUPERSCRIPT_DIGITS: Record<string, string> = { "⁰": "0", "¹": "1", "²": "2", "³": "3", "⁴": "4", "⁵": "5", "⁶": "6", "⁷": "7", "⁸": "8", "⁹": "9", "⁻": "-", "⁺": "+" };
const CLAIM_NUMBER = new RegExp(
  `(?<![\\p{L}\\p{N}])([-−‒–+±]?)(\\d+(?:[.,·]\\d+)*)(\\^[-−]?\\d+|[⁻⁺]?[⁰¹²³⁴⁵⁶⁷⁸⁹]+)?(?:[ \\u00a0\\u202f-]?(${UNIT})(?![\\p{L}\\p{N}]))?`, "gu");

/** Every Unicode decimal digit as its ASCII digit: decimal digits come in runs of ten from zero, so a digit's value is its place in its run. */
function asciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => {
    let zero = digit.codePointAt(0)!;
    while (/\p{Nd}/u.test(String.fromCodePoint(zero - 1))) zero--;
    return String((digit.codePointAt(0)! - zero) % 10);
  });
}

function numbers(text: string): string[] {
  return [...asciiDigits(text.normalize("NFC")).replaceAll("\u066b", ".").replaceAll("\u066c", ",").matchAll(CLAIM_NUMBER)].flatMap(([, sign, digits, power, unit]) => {
    const values = /^\d{1,3}(?:,\d{3})+(?:[.·]\d+)?$/.test(digits) ? [digits.replaceAll(",", "")] : digits.split(",");
    const minus = sign && "-−‒–".includes(sign) ? "-" : sign;
    const exponent = power ? `^${[...power.replace(/^\^/u, "")].map((char) => SUPERSCRIPT_DIGITS[char] ?? (char === "−" ? "-" : char)).join("")}` : "";
    const name = unit ? UNIT_NAMES[unit] : "";
    const suffix = !name ? "" : name === "%" || name === "‰" ? name : ` ${name}`;
    return values.map((value, index) => `${index === 0 ? minus : ""}${value.replaceAll("·", ".")}${index === values.length - 1 ? exponent + suffix : ""}`);
  });
}

/**
 * Every number written in the claim must be written in the quote with the same sign, digits, power and the percent sign
 * or unit next to it, so 50% is not 50 patients and −5 dB is not 5 dB. Digits of any script count, a thousands comma
 * (or the Arabic thousands separator) and a middle-dot or Arabic decimal point (1·5, ٥٫٥) are read, and a unit may
 * follow after one space or a hyphen. Number words, digits joined to a letter (ADS1299), units outside the known list,
 * ranges' dashes and comparison signs are not read. Both texts are folded as the quote is matched, so a format
 * character inside a number neither splits it nor hides it.
 */
export function claimNumbers(claim: string, quote: string): NumberCheck {
  const wanted = [...new Set(numbers(quoteText(claim)))];
  if (!wanted.length) return { state: "none-in-claim" };
  const present = new Set(numbers(quoteText(quote)));
  const missing = wanted.filter((number) => !present.has(number));
  return missing.length ? { state: "missing", numbers: wanted, missing } : { state: "all-in-quote", numbers: wanted };
}
