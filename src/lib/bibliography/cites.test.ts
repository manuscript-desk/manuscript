import { describe, expect, it } from "vitest";
import { latexToText, CITES } from "@/lib/thesis/latex";
import type { SourcePath } from "@/lib/latex/types";
import { chipLabel, citable, citeInLine, citeKey, labelCitations, locate, scanCites, scanText, splitCited, uncitedLine } from "./cites";
import type { Bibliography, Entry } from "./types";

const key = citeKey("song2023eeg")!;
const path = "thesis/a.tex" as SourcePath;

describe("sentence citations", () => {
  it.each([
    ["A finding.", "A finding~\\cite{song2023eeg}."],
    ['A finding?!")', 'A finding~\\cite{song2023eeg}?!")'],
    ["\\textbf{Have:} A $p < .05$ finding.", "\\textbf{Have:} A $p < .05$ finding~\\cite{song2023eeg}."],
    ["\\textbf{Have:}", "\\textbf{Have:}~\\cite{song2023eeg}"],
    ["A finding. % keep", "A finding~\\cite{song2023eeg}. % keep"],
    ["A 10\\% finding", "A 10\\% finding~\\cite{song2023eeg}"],
    ["A finding~\\cite{rashid2018eeg}.", "A finding~\\cite{rashid2018eeg,song2023eeg}."],
    ["A finding~\\cite[p.~3]{rashid2018eeg}.", "A finding~\\cite[p.~3]{rashid2018eeg}~\\cite{song2023eeg}."],
    ["A finding~\\cite*{rashid2018eeg}.", "A finding~\\cite*{rashid2018eeg}~\\cite{song2023eeg}."],
  ])("cites %s without changing the prose", (line, expected) => {
    expect(citeInLine(line, key)).toBe(expected);
    expect(citeInLine(expected, key)).toBeNull();
  });
  it("removes one key and the last command with its separator", () => {
    const line = "Finding~\\parencite[p. 3]{rashid2018eeg, song2023eeg}. % keep";
    const cite = scanCites(line)[0];
    expect(uncitedLine(line, cite.column, key)).toBe("Finding~\\parencite[p. 3]{rashid2018eeg}. % keep");
    expect(uncitedLine("Finding~\\cite{song2023eeg}.", 8, key)).toBe("Finding.");
    expect(uncitedLine(line, 0, key)).toBeNull();
  });
  it("recognises the shared command family and skips comments, escapes and verbatim", () => {
    for (const command of CITES) expect(scanCites(`\\${command}{song2023eeg}`)[0]?.command).toBe(command);
    expect(scanCites("\\\\cite{song2023eeg} % \\cite{song2023eeg}")).toEqual([]);
    expect(scanCites("\\verb|\\cite{song2023eeg}|")).toEqual([]);
    expect(scanCites("\\cite[see][{p. [3]}]{song2023eeg}")[0]?.plain).toBe(false);
    expect(latexToText("Text \\nocite{*} \\Cite{song2023eeg}.")).toBe("Text [song2023eeg].");
  });
  it("rejects keys that could change the citation syntax", () => {
    for (const value of ["", "a,b", "a%", "a b", "a\\b", "a{", "a\n", "a\u0000"]) expect(citeKey(value)).toBeNull();
  });
  it("adds a visible citation beside a nocite wildcard", () => {
    expect(citeInLine("A finding \\nocite{*}.", key)).toBe("A finding \\nocite{*}~\\cite{song2023eeg}.");
  });
});

it("finds a moved line only when its text is unique", () => {
  const at = { path, line: 2, text: "Finding." };
  expect(locate(["", "Finding."], at)).toBe(1);
  expect(locate(["", "", "", "", "Finding."], at)).toBe(4);
  expect(locate(["Finding.", "", "", "Finding."], at)).toBeNull();
  expect(locate(["Changed."], at)).toBeNull();
});

describe("lines a citation must not enter", () => {
  it("refuses a line that leaves a group open and places before the stop when it closes one", () => {
    expect(citable("A claim \\cite{a,")).toBe(false);
    expect(citeInLine("A claim \\cite{a,", key)).toBeNull();
    expect(citeInLine("\\emph{starts a wrapped phrase", key)).toBeNull();
    expect(citeInLine("continues here}.", key)).toBe("continues here}~\\cite{song2023eeg}.");
    expect(citable("")).toBe(false);
  });
  it("never adds a key to a command that prints a name, year, title or whole reference", () => {
    for (const command of ["citeauthor", "Citeauthor", "citetitle", "citeyear", "fullcite"]) {
      expect(citeInLine(`As \\${command}{rashid2018eeg}.`, key)).toBe(`As \\${command}{rashid2018eeg}~\\cite{song2023eeg}.`);
    }
    expect(citeInLine("As \\parencite{rashid2018eeg}.", key)).toBe("As \\parencite{rashid2018eeg,song2023eeg}.");
  });
  it("reads every key of a plural citation and leaves it to the LaTeX tab", () => {
    const line = "See \\parencites[p.~1]{rashid2018eeg}(post){song2023eeg,third}.";
    const [cite] = scanCites("See \\parencites(pre)(post)[p.~1]{rashid2018eeg}{song2023eeg,third}.");
    expect(cite).toMatchObject({ command: "parencites", multi: true, keys: ["rashid2018eeg", "song2023eeg", "third"] });
    expect(scanCites(line)[0].keys).toEqual(["rashid2018eeg"]);
    expect(uncitedLine("A \\cites{rashid2018eeg}{song2023eeg}.", 2, key)).toBeNull();
    expect(citeInLine("A \\cites{rashid2018eeg}{other}.", key)).toBe("A \\cites{rashid2018eeg}{other}~\\cite{song2023eeg}.");
  });
  it("finds a citation whose key list runs onto the next line, and ignores commented ones", () => {
    const text = "First line.\nA claim \\cite{rashid2018eeg,\n  song2023eeg}.\n% \\cite{third}\n";
    expect(scanText(text).map(({ line, column, cite }) => [line, column, cite.keys])).toEqual([[2, 8, ["rashid2018eeg", "song2023eeg"]]]);
  });
});

it("keeps scanning after a half-typed command or an unclosed verb", () => {
  const text = "\\begin{document}\n\\cite{zzz\n\nthe {bar} \\cite{a}\n\\verb|x \\cite{b}\n\\cite{c}\nsee \\parencites{a}{b}\n\n{\\bf hi} \\cite{z}\n";
  expect(scanText(text).map(({ line, cite }) => [line, cite.keys])).toEqual([[4, ["a"]], [6, ["c"]], [7, ["a", "b"]], [9, ["z"]]]);
  expect(latexToText("see \\textcites{a}{b} and \\parencites(x)(y)[p]{a}[q]{b,c}.")).toBe("see [a, b] and [a, b, c].");
});

it("shows citations by their chip text only where every key is in the library", () => {
  const entries = [{ key: citeKey("rashid2018eeg")!, label: "Rashid et al. 2018", use: { kind: "numbered", number: 1 } }, { key, label: "Song et al. 2023", use: { kind: "numbered", number: 2 } }] as Entry[];
  const ledger = { entries, numbering: { state: "current" } } as Bibliography;
  expect(labelCitations("A [song2023eeg, rashid2018eeg] and ref [5].", true, ledger)).toBe("A [1, 2] and ref [5].");
  expect(labelCitations("Plan [song2023eeg].", false, ledger)).toBe("Plan [Song 2023].");
  expect(labelCitations("A [song2023eeg, missing].", true, ledger)).toBe("A [2, missing].");
  expect(chipLabel(scanCites("\\citeyear{song2023eeg}")[0], true, ledger).text).toBe("[Song 2023]");
});

it("turns only citation renderings into chips", () => {
  const raw = "See \\ref{fig:x} and \\cite{song2023eeg}.";
  expect(splitCited(latexToText(raw), scanCites(raw))).toEqual([
    { kind: "text", text: "See [x] and " }, { kind: "cite", cite: scanCites(raw)[0] }, { kind: "text", text: "." },
  ]);
});

it("sorts PDF numbers and compresses runs of three while preserving two neighbours", () => {
  const keys = ["song2023eeg", "rashid2018eeg", "third", "fourth"].map((value) => citeKey(value)!);
  const entries = keys.map((key, i) => ({ key, label: "Song et al. 2023", use: { kind: "numbered", number: [3, 1, 2, 5][i] } }) as Entry);
  const ledger = { entries, numbering: { state: "current" } } as Bibliography;
  expect(chipLabel(scanCites(`\\cite{${keys.join(",")}}`)[0], true, ledger)).toEqual({ text: "[1–3, 5]", tone: "plain" });
  expect(chipLabel(scanCites(`\\cite{${keys[1]},${keys[2]}}`)[0], true, ledger).text).toBe("[1, 2]");
  expect(chipLabel(scanCites("\\cite{song2023eeg}")[0], false, ledger)).toEqual({ text: "[Song 2023]", tone: "planned" });
  expect(chipLabel(scanCites("\\cite{missing}")[0], true, ledger)).toEqual({ text: "[missing]", tone: "error" });
  entries[0].use = { kind: "waiting" };
  expect(chipLabel(scanCites("\\cite{song2023eeg}")[0], true, ledger).text).toBe("[…]");
});
