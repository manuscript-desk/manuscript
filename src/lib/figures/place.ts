import type { SourcePath } from "@/lib/latex/types";
import { characterName, codePoint, INVISIBLE, unprintable } from "@/lib/thesis/metadata";
import { groupEnd, scanSource } from "./scan";
import type { FigurePath, ScannedFloat } from "./types";

const path = "thesis/prose/figure.tex" as SourcePath;
export type TextChange = { text: string } | { status: "moved" } | { status: "refused"; message: string };

const SYMBOLS = new Set(["%", "&", "_", "#", "$", "{", "}", ","]);
const TEXT = new Set(["emph", "textit", "textbf", "textsuperscript", "textsubscript", "S", "ldots", "dots"]);
const KEYS = new Set(["cite", "parencite", "textcite", "autocite", "ref", "autoref", "cref", "Cref", "eqref", "pageref", "url"]);
const UNITS = new Set(["yocto", "zepto", "atto", "femto", "pico", "nano", "micro", "milli", "centi", "deci", "deca", "hecto", "kilo", "mega", "giga", "tera", "peta",
  "metre", "meter", "gram", "second", "ampere", "kelvin", "mole", "candela", "hertz", "newton", "pascal", "joule", "watt", "coulomb", "volt", "farad", "ohm", "siemens",
  "weber", "tesla", "henry", "degreeCelsius", "lumen", "lux", "becquerel", "gray", "sievert", "katal", "percent", "decibel", "bel", "minute", "hour", "day", "degree",
  "litre", "liter", "tonne", "electronvolt", "bit", "byte", "per", "square", "cubic", "squared", "cubed"]);
const MATHS = new Set(["alpha", "beta", "gamma", "delta", "epsilon", "varepsilon", "zeta", "eta", "theta", "vartheta", "iota", "kappa", "lambda", "mu", "nu", "xi", "pi",
  "rho", "sigma", "tau", "upsilon", "phi", "varphi", "chi", "psi", "omega", "Gamma", "Delta", "Theta", "Lambda", "Xi", "Pi", "Sigma", "Upsilon", "Phi", "Psi", "Omega",
  "times", "cdot", "pm", "mp", "div", "leq", "geq", "le", "ge", "neq", "approx", "sim", "simeq", "equiv", "propto", "infty", "partial", "nabla", "sum", "prod", "int",
  "frac", "sqrt", "mathrm", "mathbf", "mathit", "mathcal", "text", "left", "right", "log", "ln", "exp", "sin", "cos", "tan", "max", "min", "arg", "lim", "ldots",
  "cdots", "to", "rightarrow", "leftarrow", "Rightarrow", "Leftarrow", "iff", "in", "notin", "subset", "subseteq", "cup", "cap", "circ", "prime", "hat", "bar",
  "tilde", "vec", "dot", "langle", "rangle", "quad", "qquad", "mid", "ell", "hbar"]);
const ARGUMENTS: Readonly<Record<string, number>> = { emph: 1, textit: 1, textbf: 1, textsuperscript: 1, textsubscript: 1, frac: 2, sqrt: 1, mathrm: 1, mathbf: 1,
  mathit: 1, mathcal: 1, hat: 1, bar: 1, tilde: 1, vec: 1, dot: 1 };
const ACCENTS = new Set(["'", "`", "^", "\"", "~", "=", "."]);
const DELIMITER = /^(?:[()[\]|./]|\\[{}]|\\[lr]angle(?![A-Za-z]))/;
const NUMBER = /^[-+]?\d*[.,]?\d+(?:[eE][-+]?\d+)?$/;
// TeX allows 255 open groups; a caption needs far fewer, and a deep one is more likely a mistake.
const DEPTH_LIMIT = 16;
const PAIR = "Pair each \\left with a \\right in the same group of the caption.";
type Mode = "text" | "maths" | "units";
// Maths, keys and addresses are not set as words, so the layout guard on long words counts each span as one character of the word around it.
type Spans = { list: [number, number][]; base: number };
const LONGEST_WORD = 400;
const KEY_LIST = /^[A-Za-z0-9:_.\/+-]+(?:\s*,\s*[A-Za-z0-9:_.\/+-]+)*$/;
const URL_TEXT = /^[A-Za-z0-9:_.\/+\-?=~@,;!*'()]+$/;
const refusedCommand = (name: string) => `This caption uses ${name}, which the tab does not write. Edit it in the LaTeX tab instead.`;
const needsArguments = (name: string, count: number) => `Give \\${name} ${count === 2 ? "both of its arguments" : "its argument"} in braces, or edit this caption in the LaTeX tab.`;

function closing(text: string, from: number, close: "$" | "\\)"): number {
  for (let i = from; i < text.length; i++) {
    if (text.startsWith(close, i)) return i;
    if (text[i] === "\\") i++;
  }
  return -1;
}

function argument(text: string, at: number, open = "{", close = "}"): { content: string; next: number } | null {
  while (text[at] === " ") at++;
  const end = groupEnd(text, at, open, close);
  return end === null ? null : { content: text.slice(at + 1, end - 1), next: end };
}

function captionTextProblem(text: string, mode: Mode, depth = 0, spans?: Spans): string | null {
  const open: ("{" | "left")[] = [];
  const unclosed = () => open.at(-1) === "left" ? PAIR : "Balance the braces in the caption.";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    const nested = depth + open.length + 1;
    if (mode !== "text" && c > "~") return "Use only plain ASCII characters in the maths and units of the caption, such as \\alpha for α.";
    if (c === "\\") {
      const name = /^\\([A-Za-z]+|[^A-Za-z]?)/.exec(text.slice(i))![1];
      if (!name) return "Do not end the caption with an unpaired backslash.";
      i += name.length;
      if (mode === "text" && name === "(") {
        const end = closing(text, i + 1, "\\)");
        if (end < 0) return "Close the maths in the caption.";
        const inner = captionTextProblem(text.slice(i + 1, end), "maths", nested); if (inner) return inner;
        spans?.list.push([spans.base + i - 1, spans.base + end + 2]);
        i = end + 1; continue;
      }
      if (ACCENTS.has(name)) {
        if (mode !== "text") return `Put the accent \\${name} outside the maths in the caption.`;
        if (!/^(?:[A-Za-z]|\{[A-Za-z]\})/.test(text.slice(i + 1))) return `Give the accent \\${name} a letter, such as \\${name}e, or edit this caption in the LaTeX tab.`;
        continue;
      }
      if (!/^[A-Za-z]/.test(name)) { if (SYMBOLS.has(name)) continue; return refusedCommand(`\\${name}`); }
      if (mode === "maths" && (name === "left" || name === "right")) {
        let at = i + 1;
        while (text[at] === " ") at++;
        const delimiter = DELIMITER.exec(text.slice(at));
        if (!delimiter) return `Give \\${name} a delimiter such as ( or ., or edit this caption in the LaTeX tab.`;
        if (name === "left") open.push("left");
        else if (open.pop() !== "left") return PAIR;
        i = at + delimiter[0].length - 1; continue;
      }
      if ((mode === "text" ? TEXT : mode === "maths" ? MATHS : UNITS).has(name)) {
        let at = i + 1;
        if (name === "sqrt") {
          while (text[at] === " ") at++;
          const index = text[at] === "[" ? argument(text, at, "[", "]") : null;
          if (text[at] === "[" && !index) return "Balance the brackets in the caption.";
          if (index) { const inner = captionTextProblem(index.content, "maths", nested); if (inner) return inner; at = index.next; i = at - 1; }
        }
        if (name === "text") {
          const body = argument(text, at);
          if (!body) return needsArguments(name, 1);
          const inner = captionTextProblem(body.content, "text", nested); if (inner) return inner;
          i = body.next - 1; continue;
        }
        const count = ARGUMENTS[name] ?? 0;
        for (let round = 0; round < count; round++) {
          const next = argument(text, at);
          if (!next) return needsArguments(name, count);
          at = next.next;
        }
        continue;
      }
      if (mode === "text" && KEYS.has(name)) {
        let at = i + 1;
        for (let round = 0; round < 2; round++) {
          const optional = text[at] === "[" ? argument(text, at, "[", "]") : null;
          if (!optional) break;
          const inner = captionTextProblem(optional.content, "text", nested, spans && { list: spans.list, base: spans.base + at + 1 }); if (inner) return inner;
          at = optional.next;
        }
        const key = argument(text, at);
        if (!key || !(name === "url" ? URL_TEXT : KEY_LIST).test(key.content)) return name === "url" ? "Give \\url a plain address in braces, or edit this caption in the LaTeX tab." : `Give \\${name} plain keys in braces, or edit this caption in the LaTeX tab.`;
        spans?.list.push([spans.base + key.next - key.content.length - 2, spans.base + key.next]);
        i = key.next - 1; continue;
      }
      if (mode === "text" && (name === "SI" || name === "si" || name === "num")) {
        if (text[i + 1] === "[") return refusedCommand(`\\${name}[…]`);
        let at = i + 1;
        if (name !== "si") {
          const value = argument(text, at);
          if (!value || !NUMBER.test(value.content)) return `Give \\${name} a plain number in braces, such as 1.5e-3, or edit this caption in the LaTeX tab.`;
          at = value.next;
        }
        if (name !== "num") {
          const units = argument(text, at);
          if (!units) return `Give \\${name} its units in braces, or edit this caption in the LaTeX tab.`;
          const inner = captionTextProblem(units.content, "units", nested); if (inner) return inner;
          at = units.next;
        }
        i = at - 1; continue;
      }
      return refusedCommand(`\\${name}`);
    }
    if (c === "$" && mode === "text") {
      if (text[i + 1] === "$") return "Write maths in the caption as $…$, not $$…$$.";
      const end = closing(text, i + 1, "$");
      if (end < 0) return "Close the maths in the caption.";
      const inner = captionTextProblem(text.slice(i + 1, end), "maths", nested); if (inner) return inner;
      spans?.list.push([spans.base + i, spans.base + end + 1]);
      i = end; continue;
    }
    if (c === "$") return "Close the maths in the caption.";
    if (c === "%") return "Escape the percent sign in the caption as \\%.";
    if (c === "#") return "Escape the hash sign in the caption as \\#.";
    if (c === "&") return "Escape the ampersand in the caption as \\&.";
    if (mode === "text" && c === "_") return "Write _ as \\_ in the caption, or put it inside $…$.";
    if (mode === "text" && c === "^") return "Put ^ inside $…$ in the caption.";
    if (mode === "units" && c === "^") return "Write a power in units with \\squared or \\cubed, not ^.";
    if (c === "{") {
      open.push("{");
      if (nested > DEPTH_LIMIT) return "Nest fewer groups in the caption.";
    } else if (c === "}") {
      const top = open.pop();
      if (top !== "{") return top === "left" ? PAIR : "Balance the braces in the caption.";
    }
  }
  return open.length ? unclosed() : null;
}

/** Captions take plain text, maths and the commands listed above; every other command is refused by name. */
export function captionProblem(caption: string): string | null {
  if (caption.length > 2000) return "Shorten the caption to 2,000 characters or fewer.";
  // TeX drops some control characters and re-reads what it wrote to the .aux, .lof and .lot files, so a hidden character can join two characters into a command.
  for (const c of caption) {
    if (c === " " || c === "\t" || c === "\n" || !INVISIBLE.test(c)) continue;
    if (/\p{Z}/u.test(c)) return `The caption holds the space character ${codePoint(c)}, which the thesis PDF cannot print. Use an ordinary space.`;
    if (/\p{M}/u.test(c)) return `The caption holds the combining mark ${codePoint(c)}, which the thesis PDF cannot print. Write the accented letter itself, such as é.`;
    return `The caption holds the hidden character ${codePoint(c)}, which cannot be seen but changes how TeX reads the caption. Delete it, for example by retyping the words around it.`;
  }
  if (!caption.trim() || /\n\s*\n/.test(caption)) return "Use a caption without blank lines.";
  if (caption.includes("^^")) return "Leave ^^ out of the caption, because TeX reads it as another character, such as a backslash.";
  const stray = unprintable(caption.replace(/[\t\n]/g, " "));
  if (stray) return `The caption holds ${characterName(stray)}, which the thesis PDF cannot print. Write it another way, such as $\\theta$ for θ.`;
  const text = caption.trimEnd();
  const spans: Spans = { list: [], base: 0 };
  const problem = captionTextProblem(text, "text", 0, spans);
  if (problem) return problem;
  let words = text;
  for (const [from, to] of [...spans.list].sort((a, b) => b[0] - a[0])) words = words.slice(0, from) + "x" + words.slice(to);
  return new RegExp(`\\S{${LONGEST_WORD + 1},}`).test(words) ? `Break the caption's word of more than ${LONGEST_WORD} characters, so that it fits on a line, or edit this caption in the LaTeX tab.` : null;
}

export function captionLines(caption: string, indent: string, suffix = "", starred = false): string {
  const sentences = caption.trim().replace(/\s+/g, " ").split(/(?<=[.!?]) (?=[A-Z])/);
  const command = starred ? "\\caption*" : "\\caption";
  return sentences.length === 1 ? `${indent}${command}{${sentences[0]}}${suffix}`
    : `${indent}${command}{${sentences[0]}\n${sentences.slice(1).map((sentence) => `${indent}  ${sentence}`).join("\n")}\n${indent}}${suffix}`;
}

export function floatBlock(input: { file: FigurePath; kind: "figure" | "table"; caption: string; label: string }): string {
  const caption = captionLines(input.caption, "  ", `\\label{${input.label}}`);
  const image = `  \\includegraphics[width=0.85\\linewidth]{${input.file}}`;
  return [`\\begin{${input.kind}}[htbp]`, "  \\centering", ...(input.kind === "table" ? [caption, image] : [image, caption]), `\\end{${input.kind}}`].join("\n");
}

export function insertFloat(text: string, input: { heading: string; block: string }): TextChange {
  const scan = scanSource(path, text);
  const matches = scan.headings.filter((heading) => heading.label === input.heading);
  if (!matches.length) return { status: "moved" };
  if (matches.length > 1) return { status: "refused", message: "This heading label appears more than once in the file. Fix that in the LaTeX tab first." };
  const heading = matches[0];
  const next = scan.headings.find((candidate) => candidate.from > heading.from);
  const documentEnd = scan.environments.find((env) => !env.opening && env.name === "document" && env.from > heading.from);
  const at = Math.min(next ? text.lastIndexOf("\n", next.from) + 1 : text.length, documentEnd?.from ?? text.length);
  const stack: string[] = [];
  for (const env of scan.environments.filter((env) => env.from < at)) {
    if (env.opening) stack.push(env.name);
    else { const index = stack.lastIndexOf(env.name); if (index >= 0) stack.length = index; }
  }
  if (stack.length) return { status: "refused", message: "This section leaves an environment open, so place it in the LaTeX tab instead." };
  const before = text.slice(0, at).trimEnd();
  const after = text.slice(at).replace(/^\s+/, "");
  return { text: `${before}${before ? "\n\n" : ""}${input.block}\n${after ? `\n${after}` : ""}` };
}

export function extractFloat(text: string, float: ScannedFloat): { block: string; original: string; from: number; to: number } | null {
  if (!float.closed) return null;
  const from = text.lastIndexOf("\n", float.from) + 1;
  let to = text.indexOf("\n", float.to);
  if (to < 0) to = text.length;
  if (text.slice(from, float.from).trim() || text.slice(float.to, to).trim()) return null;
  const original = text.slice(from, to);
  const lines = original.split("\n");
  const indents = lines.filter((line) => line.trim()).map((line) => /^\s*/.exec(line)![0].length);
  const common = Math.min(...indents);
  return { block: lines.map((line) => line.slice(Math.min(common, /^\s*/.exec(line)![0].length))).join("\n"), original, from, to };
}

export function removeBlock(text: string, block: string): string | null {
  const lines = text.split("\n"), wanted = block.split("\n");
  const matches: number[] = [];
  for (let i = 0; i <= lines.length - wanted.length; i++) if (wanted.every((line, index) => line === lines[i + index])) matches.push(i);
  if (matches.length !== 1) return null;
  const at = matches[0];
  let count = wanted.length;
  if (at > 0 && lines[at - 1].trim() === "" && lines[at + count]?.trim() === "") count++;
  lines.splice(at, count);
  return lines.join("\n");
}

export function replaceCaption(text: string, float: ScannedFloat, caption: string): { text: string; before: string; after: string } | { status: "refused"; message: string } {
  const problem = captionProblem(caption);
  if (problem) return { status: "refused", message: problem };
  if (float.captions.length !== 1 || float.captions[0].short) return { status: "refused", message: "Edit this caption in the LaTeX tab." };
  const current = float.captions[0];
  if (float.labels.some((label) => label.from > current.from && label.from < current.to)) return { status: "refused", message: "Edit this caption in the LaTeX tab, because its label sits inside the caption." };
  const lineStart = text.lastIndexOf("\n", current.from) + 1;
  const prefix = text.slice(lineStart, current.from);
  if (prefix.trim()) return { status: "refused", message: "Edit this caption in the LaTeX tab." };
  const before = text.slice(lineStart, current.to);
  const plain = (value: string) => value.replace(/\s+/g, " ").trim();
  if (plain(caption) === plain(current.source)) return { text, before, after: before };
  const after = captionLines(caption, prefix, "", text.slice(current.from).startsWith("\\caption*"));
  return { text: text.slice(0, lineStart) + after + text.slice(current.to), before, after };
}

export function restoreCaption(text: string, float: ScannedFloat, before: string, after: string): string | null {
  if (float.captions.length !== 1) return null;
  const lineStart = text.lastIndexOf("\n", float.captions[0].from) + 1;
  return text.slice(lineStart, float.captions[0].to) === after ? text.slice(0, lineStart) + before + text.slice(float.captions[0].to) : null;
}
