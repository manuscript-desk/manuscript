import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { FigurePath } from "./types";
import type { SourcePath } from "@/lib/latex/types";
import { scanSource } from "./scan";
import { codePoint } from "@/lib/thesis/metadata";
import { BUILD_FORMATS, pdflatex, pdflatexMissing, requirePdflatex, runPdflatex, writeDocument } from "@/lib/thesis/test-pdflatex";
import { captionProblem, extractFloat, floatBlock, insertFloat, removeBlock, replaceCaption, restoreCaption } from "./place";

const FORMULA = `A linear model $y=${Array.from({ length: 7 }, (_, n) => `\\alpha_{${n + 1}}x_{${n + 1}}`).join("+")}$ fits the data well.`;
const WRITTEN = [
  String.raw`Noise of \SI{5}{\milli\volt} at rest (TR \S2.1).`,
  String.raw`Cost in \$ per electrode, with \& without gel.`,
  String.raw`Values $a_b$ and $x^2$, inline \(x_1\) and logic $p \iff q$.`,
  String.raw`A \textit{note} with \cite{smith_2020}~here and \parencite[p.~5]{key}.`,
  String.raw`See Figure~\ref{fig:a_b} and \url{https://example.org/a_b}.`,
  String.raw`A 10\% gain with \{braces\}, \emph{stress}, \textbf{bold} and Schr\"odinger.`,
  String.raw`Caption \#1 at \SI{1.5e3}{\kilo\hertz\per\second} and \num{42}.`,
];
const WELL_FORMED = [
  String.raw`Caf\'e, se\~nor, h\^otel, na\"{i}ve and \=a.`,
  String.raw`Rate $\text{per } x^2$, $\left(\frac{a}{b}\right)^{2}$, $\sqrt[3]{x}$ and $\left\{ x \right.$.`,
  String.raw`Means $\left\langle x \right\rangle$ and $\hat{y} = \bar{x}$.`,
  String.raw`Values \num{-.5}, \num{1,5} and \SI{6.35e2}{\milli\metre}.`,
  "Pre–post “gain” of the café… set.",
  `Deep ${"{".repeat(16)}x${"}".repeat(16)}.`,
  String.raw`Address \url{https://example.org/a_b?x=1~y}.`,
  String.raw`Link \url{https://example.org/p-1_a.b/~c?d=1;e=2@f,g!h*i'(j)+k:l=m}.`,
  `Long ${"a".repeat(400)} word and \\url{https://example.org/${"b".repeat(450)}}.`,
  `Long maths $${"x".repeat(450)}$ and \\(${"y".repeat(450)}\\), and a long key \\cite{${"k".repeat(450)}}.`,
  `A long key with a note \\cite[a [b]]{${"k".repeat(450)}} and \\cite[ok $${"x".repeat(450)}$]{key}.`,
  FORMULA,
];
const FILE_WRITE = String.raw`Shape $^^5cimmediate^^5copenout3=pwn.txt ^^5cimmediate^^5cwrite3^^7bPWNED^^7d ^^5cimmediate^^5ccloseout3$.`;
const KEY_LIST = String.raw`See \cite{smith_2020, doe:2019/a+b} and \ref{fig:a.b-c}.`;
const file = "diagrams/one.png" as FigurePath;
const block = floatBlock({ file, kind: "figure", caption: "First sentence. Second sentence!", label: "fig:one" });
const before = String.raw`\section{One}\label{sec:one}

First paragraph.

\section{Two}\label{sec:two}
`;

describe("figure text edits", () => {
  it("formats the repository's caption and image table shapes", () => {
    expect(block).toContain("  \\caption{First sentence.\n    Second sentence!\n  }\\label{fig:one}");
    const table = floatBlock({ file, kind: "table", caption: "One sentence.", label: "tab:one" });
    expect(table.indexOf("\\caption")).toBeLessThan(table.indexOf("\\includegraphics"));
    expect(table).toContain("  \\caption{One sentence.}\\label{tab:one}");
  });
  it("inserts at the end of the chosen heading with one blank line on each side", () => {
    const result = insertFloat(before, { heading: "sec:one", block });
    expect(result).toEqual({ text: before.replace("\n\n\\section{Two}", `\n\n${block}\n\n\\section{Two}`) });
    if (!("text" in result)) throw new Error("No insertion.");
    expect(removeBlock(result.text, block)).toBe(before);
    expect(insertFloat(before, { heading: "sec:two", block })).toEqual({ text: before.trimEnd() + `\n\n${block}\n` });
  });
  it("refuses missing headings and an open environment at the insertion point", () => {
    expect(insertFloat(before, { heading: "sec:gone", block })).toEqual({ status: "moved" });
    expect(insertFloat(before + before, { heading: "sec:one", block })).toMatchObject({ status: "refused", message: expect.stringContaining("more than once") });
    expect(insertFloat(before.replace("First paragraph.", "\\begin{itemize}\n  \\item First paragraph."), { heading: "sec:one", block })).toMatchObject({ status: "refused" });
  });
  it("extracts complete lines and removes only common indentation", () => {
    const text = block.split("\n").map((line) => `    ${line}`).join("\n");
    const float = scanSource("thesis/plans/one.tex" as SourcePath, text).floats[0];
    expect(extractFloat(text, float)).toMatchObject({ block, original: text });
    expect(extractFloat(text.slice(0, -12), scanSource("thesis/plans/one.tex" as SourcePath, text.slice(0, -12)).floats[0])).toBeNull();
  });
  it("removes one blank neighbour only when both are blank and refuses changed blocks", () => {
    expect(removeBlock(`A.\n\n${block}\n\nB.\n`, block)).toBe("A.\n\nB.\n");
    expect(removeBlock(`A.\n${block}\nB.\n`, block)).toBe("A.\nB.\n");
    expect(removeBlock(block.replace("First", "Changed"), block)).toBeNull();
    expect(removeBlock(`${block}\n${block}`, block)).toBeNull();
  });
  it.each(WRITTEN)("accepts plain text, maths and the listed commands: %s", (caption) => { expect(captionProblem(caption)).toBeNull(); });
  it.each([
    [String.raw`Hello \endinput world`, "\\endinput"], [String.raw`Trace \stop`, "\\stop"], [String.raw`\verb|x|`, "\\verb"], [String.raw`a \[ x \] b`, "\\["],
    [String.raw`\scantokens{a}`, "\\scantokens"], [String.raw`\immediate\openout1=x.tex`, "\\immediate"], [String.raw`\write1{x}`, "\\write"],
    [String.raw`New \label{fig:two} caption.`, "\\label"], [String.raw`Bad \begin{figure}`, "\\begin"], [String.raw`Caption \iffalse hidden.`, "\\iffalse"],
    [String.raw`Text \fi more.`, "\\fi"], [String.raw`\csname relax`, "\\csname"], [String.raw`\input{foo}`, "\\input"], [String.raw`A \par B`, "\\par"],
    [String.raw`\def\x{y}`, "\\def"], [String.raw`Line\\ break`, "\\\\"], [String.raw`\SI[round-mode=places]{5}{\volt}`, "\\SI[…]"],
    [String.raw`$\endinput$`, "\\endinput"], [String.raw`\SI{5}{\endinput}`, "\\endinput"],
  ])("refuses a command outside the list and names it: %s", (caption, name) => { expect(captionProblem(caption)).toContain(name); });
  it.each([
    ["Caption\\", "unpaired backslash"], ["Caption #1.", "\\#"], ["a & b", "\\&"], ["a_b", "\\_"], ["a^b", "inside $"], ["Open $x maths", "Close the maths"],
    ["Bad {caption", "Balance"], ["Bad }caption", "Balance"], ["Bad % caption", "\\%"], ["First.\n\nSecond.", "blank lines"],
    [String.raw`\cite{a\b}`, "plain keys"], [String.raw`\cite{a b}`, "plain keys"], [String.raw`\SI{1}{m^2}`, "\\squared"], [String.raw`\SI{five}{\volt}`, "plain number"],
  ])("refuses unsafe plain characters with a reason: %s", (caption, reason) => { expect(captionProblem(caption)).toContain(reason); });
  it.each([
    String.raw`$^^5cinput x$`, String.raw`\cite{^^5cendinput}`, String.raw`\url{^^5cstop}`, String.raw`\SI{1}{\metre^^5cinput}`, String.raw`\(^^5cstop\)`,
    FILE_WRITE, String.raw`Note $^^5cendinput$ end.`, "Plain ^^ text",
  ])("refuses ^^ anywhere, because TeX reads it as another character: %s", (caption) => { expect(captionProblem(caption)).toBe("Leave ^^ out of the caption, because TeX reads it as another character, such as a backslash."); });
  it.each([[String.raw`\emph{\input{x}}`, "\\input"], [String.raw`\cite[\input{x}]{k}`, "\\input"], [String.raw`A \catcode`, "\\catcode"], [String.raw`\include{x}`, "\\include"]])("keeps refusing a command nested in an allowed one: %s", (caption, name) => {
    expect(captionProblem(caption)).toContain(name);
  });
  it.each(WELL_FORMED)("accepts well-formed accents, arguments, delimiters, numbers and printable characters: %s", (caption) => { expect(captionProblem(caption)).toBeNull(); });
  it.each([
    [String.raw`An \emph x caption.`, "its argument"], [String.raw`Ends with \emph`, "its argument"], [String.raw`$\frac{a}b$`, "both of its arguments"],
    [String.raw`$\hat x$`, "its argument"], [String.raw`$\text x$`, "its argument"], [String.raw`$\sqrt[3{x}$`, "Balance the brackets"],
    [String.raw`Ends with \'`, "Give the accent"], [String.raw`A \' e caption.`, "Give the accent"], [String.raw`$\'e$`, "outside the maths"],
    [String.raw`An empty \'{} accent.`, "Give the accent"], [String.raw`A nested \^{\^{}} accent.`, "Give the accent"], [String.raw`A maths \'{$x$} accent.`, "Give the accent"],
    [String.raw`A wide \'{ab} accent.`, "Give the accent"],
    [`A ${"a ".repeat(1001)}`, "2,000 characters"], [String.raw`\SI{1}{m^2}`, "not ^"],
    [String.raw`$\text{x^2}$`, "Put ^ inside $"], [String.raw`$\text{a_b}$`, "\\_"],
    [String.raw`$\left( x$`, "Pair each \\left"], [String.raw`$x \right)$`, "Pair each \\left"], ["${\\left( }\\right)$", "Pair each \\left"],
    [String.raw`$\left( { \right) }$`, "Pair each \\left"], [String.raw`$\left x \right)$`, "delimiter"],
    ["Display $$x$$ maths.", "not $$"], ["A\u0001B.", "U+0001"], ["Line\rbreak.", "U+000D"], ["Cafe\u0301.", "combining mark U+0301"], ["Gain ≤ 5.", "“≤”"], ["Angle $θ$.", "“θ”"], ["Sign $−1$.", "“−”"],
    ["Accent $é$.", "plain ASCII"], [String.raw`\SI{5}{\metre é}`, "plain ASCII"],
    [`Deep ${"{".repeat(17)}x${"}".repeat(17)}.`, "Nest fewer"], [`Deep $${"{".repeat(17)}x${"}".repeat(17)}$.`, "Nest fewer"],
    [String.raw`\num{e}`, "plain number"], [String.raw`\num{1.}`, "plain number"], [String.raw`\num{1 000}`, "plain number"], [String.raw`\SI{--1}{\volt}`, "plain number"],
  ])("refuses a caption whose structure would stop the build: %s", (caption, reason) => { expect(captionProblem(caption)).toContain(reason); });
  it("accepts a list of plain citation keys", () => { expect(captionProblem(KEY_LIST)).toBeNull(); });
  it.each([String.raw`\cite{a^b}`, String.raw`\ref{a^b}`, String.raw`\ref{fig:a^b}`, String.raw`\cite{a, b^c}`, String.raw`\cite{a b}`])("refuses a key outside the plain characters: %s", (caption) => {
    expect(captionProblem(caption)).toContain("plain keys");
  });
  it.each([String.raw`\url{a^b}`, String.raw`\url{a b}`, String.raw`\url{a\b}`, String.raw`\url{a%b}`, String.raw`\url{a#b}`, String.raw`\url{a&b}`, String.raw`\url{a{b}}`])("refuses an address outside the URL characters: %s", (caption) => {
    expect(captionProblem(caption)).toBe("Give \\url a plain address in braces, or edit this caption in the LaTeX tab.");
  });
  it("refuses every mark, separator, control and format character except space, tab and line feed, wherever it stands", () => {
    let checked = 0;
    for (let code = 0; code <= 0x10ffff; code++) {
      const c = String.fromCodePoint(code);
      if (c === " " || c === "\t" || c === "\n" || !/[\p{C}\p{Z}\p{M}]/u.test(c)) continue;
      for (const caption of [`a${c}b`, `$x^${c}^5cinput{x}$`, `\\cite{a${c}b}`]) {
        const problem = captionProblem(caption);
        const named = `${/\p{Z}/u.test(c) ? "space character" : /\p{M}/u.test(c) ? "combining mark" : "hidden character"} ${codePoint(c)}`;
        if (!problem?.includes(named)) expect(problem, `${codePoint(c)} in ${JSON.stringify(caption)}`).toContain(named);
      }
      checked++;
    }
    expect(checked).toBeGreaterThan(900_000);
    expect(captionProblem("a\ud800b")).toContain("hidden character U+D800");
    for (const c of ["\u0000", "\u001e", "\u007f"]) {
      expect(captionProblem(`$x^${c}^5cinput{x}$`)).toContain("hidden character");
      expect(captionProblem(FILE_WRITE.replaceAll("^^", `^${c}^`))).toContain("hidden character");
      expect(captionProblem(`\\(x^${c}^5cinput{x}\\)`)).toContain("hidden character");
      expect(captionProblem(`$\\text{x^${c}^5cinput{x}}$`)).toContain("hidden character");
    }
  }, 120_000);
  it("refuses a word of more than 400 characters, a layout guard against an overfull line and not a build check", () => {
    expect(captionProblem(`A ${"a".repeat(400)} word.`)).toBeNull();
    expect(captionProblem(`A ${"a".repeat(401)} word.`)).toBe("Break the caption's word of more than 400 characters, so that it fits on a line, or edit this caption in the LaTeX tab.");
  });
  it("leaves maths, keys and addresses out of the word rule and names a refused command first", () => {
    expect(captionProblem(FORMULA)).toBeNull();
    expect(captionProblem(`Maths $${"x".repeat(450)}$ and \\(${"y".repeat(450)}\\).`)).toBeNull();
    expect(captionProblem(String.raw`See \cite{${"k".repeat(450)}} and \parencite[p.~5]{${"k".repeat(450)}}.`)).toBeNull();
    expect(captionProblem(String.raw`See \cite[a [b]]{${"k".repeat(450)}}.`)).toBe(captionProblem(String.raw`See \cite{${"k".repeat(450)}}.`));
    expect(captionProblem(String.raw`See \parencite[${"p".repeat(401)}]{key}.`)).toContain("more than 400 characters");
    expect(captionProblem(String.raw`\input{x} ${"a".repeat(450)}`)).toContain("\\input");
    expect(captionProblem(`${"short word. ".repeat(40)}\\cite[ok $${"x".repeat(450)}$]{key}.`)).toBeNull();
    expect(captionProblem(`See \\cite[ $x$${"b".repeat(396)}]{key}.`)).toBeNull();
    expect(captionProblem(`See \\cite[${"a".repeat(393)}$x$ b]{key}.`)).toBeNull();
  });
  it.each([["$x$", 399], [String.raw`\cite{k}`, 394], [String.raw`\url{https://example.org}`, 395]] as const)("counts %s at its exact length before and after a run of letters", (span, longest) => {
    for (const caption of [`A ${span}${"a".repeat(longest)} word.`, `A ${"a".repeat(longest)}${span} word.`]) expect(captionProblem(caption), caption.slice(0, 40)).toBeNull();
    for (const caption of [`A ${span}${"a".repeat(longest + 1)} word.`, `A ${"a".repeat(longest + 1)}${span} word.`]) expect(captionProblem(caption), caption.slice(0, 40)).toContain("more than 400 characters");
  });
  it("counts a maths, key or address span as one character of the word around it", () => {
    expect(captionProblem(`A \\(y\\)${"x".repeat(399)} word.`)).toBeNull();
    expect(captionProblem(`A \\(y\\)${"x".repeat(400)} word.`)).toContain("more than 400 characters");
    for (const span of ["$x$", "\\cite{k}", "\\url{https://example.org}"]) {
      expect(captionProblem(`${"a".repeat(300)}${span}${"b".repeat(300)}.`), span).toContain("more than 400 characters");
      expect(captionProblem(`${"a".repeat(300)} ${span} ${"b".repeat(300)}.`), span).toBeNull();
    }
  });
  it("accepts a single tab and a single line feed, and refuses a blank line", () => {
    for (const caption of ["Tab\there.", "Two\nlines."]) expect(captionProblem(caption)).toBeNull();
    for (const caption of ["One.\n\nTwo.", "One.\n \nTwo.", "One.\n\t\nTwo."]) expect(captionProblem(caption)).toBe("Use a caption without blank lines.");
  });
  it.each(["\u00a0", "\u2003", "\u2028", "\u3000"])("names a space character the PDF cannot print: %j", (c) => {
    expect(captionProblem(`a${c}b`)).toBe(`The caption holds the space character ${codePoint(c)}, which the thesis PDF cannot print. Use an ordinary space.`);
  });
  it.skipIf(!pdflatex && !requirePdflatex)("builds the example captions in figures, tables and both lists, in both formats, and writes no other file", () => {
    expect(pdflatex, pdflatexMissing).toBe(true);
    const floats = [...WRITTEN, ...WELL_FORMED, KEY_LIST].flatMap((caption) => ["figure", "table"].map((env) => `\\begin{${env}}[h]\n\\centering\n\\caption{${caption}}\n\\end{${env}}`));
    for (const [name, head] of BUILD_FORMATS) {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "caption-build-"));
      try {
        writeDocument(dir, name, head, `\\listoffigures\n\\listoftables\n${floats.join("\n")}`);
        for (const round of [1, 2]) {
          expect(runPdflatex(dir, name).match(/Missing character|^! .*/gm), `${name}, pass ${round}`).toBeNull();
          expect(fs.readdirSync(dir).sort(), `${name}, pass ${round}`).toEqual(["aux", "bcf", "lof", "log", "lot", "out", "pdf", "run.xml", "tex"].map((extension) => `${name}.${extension}`));
        }
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    }
  }, 180_000);
  it("refuses to rewrite a caption that holds the float's label", () => {
    const text = String.raw`\begin{figure}[htbp]
  \centering
  \includegraphics{one.png}
  \caption{\label{fig:one}
    First sentence.
  }
\end{figure}`;
    const float = scanSource("thesis/plans/one.tex" as SourcePath, text).floats[0];
    expect(replaceCaption(text, float, "First sentence.")).toEqual({ status: "refused", message: "Edit this caption in the LaTeX tab, because its label sits inside the caption." });
  });
  it("leaves a caption alone when only its line breaks differ", () => {
    const text = block.replace("Second sentence!", "Second\n    sentence!");
    const float = scanSource("thesis/plans/one.tex" as SourcePath, text).floats[0];
    expect(replaceCaption(text, float, "First sentence. Second sentence!")).toMatchObject({ text });
  });
  it("changes only the caption and preserves labels, indentation and starred captions", () => {
    const text = `  ${block.replaceAll("\n", "\n  ").replace("\\caption", "\\caption*")}`;
    const float = scanSource("thesis/plans/one.tex" as SourcePath, text).floats[0];
    const result = replaceCaption(text, float, "New caption. Another sentence.");
    expect(result).toMatchObject({ text: expect.stringContaining("    \\caption*{New caption.\n      Another sentence.\n    }\\label{fig:one}") });
    if (!("text" in result) || !result.before || !result.after) throw new Error("No caption change.");
    const changed = scanSource("thesis/plans/one.tex" as SourcePath, result.text).floats[0];
    expect(restoreCaption(result.text, changed, result.before, result.after)).toBe(text);
    const other = result.text.replace("New caption", "Other caption");
    expect(restoreCaption(other, scanSource("thesis/plans/one.tex" as SourcePath, other).floats[0], result.before, result.after)).toBeNull();
  });
  it.each([block.replace("\\caption", "\\caption[Short]"), block.replace("\\end{figure}", "  \\caption{Again.}\n\\end{figure}")])("refuses a short or repeated caption", (text) => {
    const float = scanSource("thesis/plans/one.tex" as SourcePath, text).floats[0];
    expect(replaceCaption(text, float, "New.")).toEqual({ status: "refused", message: "Edit this caption in the LaTeX tab." });
  });
});
