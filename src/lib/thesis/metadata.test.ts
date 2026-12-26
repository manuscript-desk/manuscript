import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { latexToText } from "./latex";
import { applyTitle, encodePlain, findDefinition, hasMarkup, metadataValue, normalisePlain, unprintable } from "./metadata";
import { BUILD_FORMATS, pdflatex, pdflatexMissing, requirePdflatex, runPdflatex, writeDocument } from "./test-pdflatex";

const HARD = [
  "Plain title",
  "R&D 100% of $5 #1 a_b {x} ~ ^ \\ end",
  "“Curly” quotes and ‘single’",
  "Café naïve Zoë",
  "A – B — C … D × E",
  "snake_case_name",
  "100%",
  "{}",
  "\\textbf{x}",
];

describe("findDefinition and metadataValue", () => {
  it("ignores a commented older definition", () => {
    const src = "% \\newcommand{\\thesistitle}{Old}\n\\newcommand{\\thesistitle}{New} % tail }\n";
    expect(metadataValue(src, "thesistitle")).toBe("New");
  });

  it("reads nested braces and escaped braces whole", () => {
    expect(metadataValue("\\newcommand{\\thesistitle}{A \\emph{B} C}", "thesistitle")).toBe("A \\emph{B} C");
    expect(metadataValue("\\newcommand{\\thesistitle}{\\{x\\}}", "thesistitle")).toBe("\\{x\\}");
  });

  it("reads renewcommand, the star form and the unbraced name, and the last live one wins", () => {
    expect(metadataValue("\\renewcommand{\\thesistitle}{R}", "thesistitle")).toBe("R");
    expect(metadataValue("\\newcommand*{\\thesistitle}{S}", "thesistitle")).toBe("S");
    expect(metadataValue("\\newcommand\\thesistitle{U}", "thesistitle")).toBe("U");
    expect(metadataValue("\\newcommand{\\thesistitle}{One}\n\\renewcommand{\\thesistitle}{Two}\n", "thesistitle")).toBe("Two");
  });

  it("does not match a longer command name", () => {
    expect(findDefinition("\\newcommand{\\thesistitlex}{X}", "thesistitle")).toEqual({ kind: "missing" });
  });

  it("marks arguments in square brackets, def, providecommand and unbalanced braces as unreadable", () => {
    expect(findDefinition("\\newcommand{\\thesistitle}[1]{#1}", "thesistitle").kind).toBe("unreadable");
    expect(findDefinition("\\def\\thesistitle{X}", "thesistitle").kind).toBe("unreadable");
    expect(findDefinition("\\providecommand{\\thesistitle}{X}", "thesistitle").kind).toBe("unreadable");
    expect(findDefinition("\\newcommand{\\thesistitle}{X", "thesistitle").kind).toBe("unreadable");
  });

  it("reads a placeholder and an empty value as null", () => {
    expect(metadataValue("\\newcommand{\\thesistitle}{Thesis Title}", "thesistitle")).toBeNull();
    expect(metadataValue("\\newcommand{\\thesissubtitle}{}", "thesissubtitle")).toBeNull();
    expect(metadataValue(null, "thesistitle")).toBeNull();
  });

  it("reports offsets that match the real source", () => {
    const src = "% c\r\n\\newcommand{\\thesistitle}{Abc}\r\nnext";
    const def = findDefinition(src, "thesistitle");
    if (def.kind !== "defined") throw new Error("not defined");
    expect(src.slice(def.from, def.to)).toBe("Abc");
    expect(src.slice(def.lineEnd)).toBe("next");
  });
});

describe("normalisePlain", () => {
  it("fixes typography that chktex rejects", () => {
    expect(normalisePlain("A -- B")).toBe("A – B");
    expect(normalisePlain("A --- B")).toBe("A — B");
    expect(normalisePlain("x - y")).toBe("x – y");
    expect(normalisePlain("10-20 system")).toBe("10–20 system");
    expect(normalisePlain("Wait... what")).toBe("Wait… what");
    expect(normalisePlain('A "quoted" title')).toBe("A “quoted” title");
    expect(normalisePlain('A lone " mark')).toBe("A lone ” mark");
    expect(normalisePlain("3 x 4 grid")).toBe("3 × 4 grid");
  });

  it("joins lines, collapses spaces and trims", () => {
    expect(normalisePlain("  a\n b\t\tc  ")).toBe("a b c");
    expect(normalisePlain("a\u0000b")).toBe("ab");
  });

  it("removes invisible format characters", () => {
    expect(normalisePlain("a\u00adb\u200bc\u200dd\u2060e\ufeff")).toBe("abcde");
  });

  it("is idempotent", () => {
    for (const t of ["a - - b", '"a" "b" "', "1-2-3 x 4 x 5", "....", "-- --- -", ...HARD]) {
      const once = normalisePlain(t);
      expect(normalisePlain(once)).toBe(once);
    }
  });
});

describe("encodePlain", () => {
  it("round-trips through latexToText for every normalised string", () => {
    for (const t of HARD.map(normalisePlain)) expect(latexToText(encodePlain(t))).toBe(t);
  });

  it("writes one escape for each special character", () => {
    expect(encodePlain("& % $ # _ { } ~ ^ \\")).toBe(
      "\\& \\% \\$ \\# \\_ \\{ \\} \\textasciitilde{} \\textasciicircum{} \\textbackslash{}",
    );
  });
});

describe("hasMarkup", () => {
  it("is false for writer output and true for markup and raw dashes", () => {
    for (const t of HARD.map(normalisePlain)) expect(hasMarkup(encodePlain(t))).toBe(false);
    expect(hasMarkup("\\emph{x}")).toBe(true);
    expect(hasMarkup("a -- b")).toBe(true);
    expect(hasMarkup("")).toBe(false);
  });
});

describe("applyTitle", () => {
  const six = [1, 2, 3, 4, 5, 6].map((n) => `\\newcommand{\\thesisother${n}}{v${n}}`);

  it("changes only the argument spans and leaves CRLF, comments and the other commands alone", () => {
    const lines = ["% header }", "\\newcommand{\\thesistitle}{Old} % keep", "\\newcommand{\\thesissubtitle}{}", ...six, ""];
    const src = lines.join("\r\n");
    const out = applyTitle(src, { title: "New \\& title", subtitle: "Sub" });
    if (out.status !== "next") throw new Error(out.status);
    expect(out.text).toBe(src.replace("{Old}", "{New \\& title}").replace("subtitle}{}", "subtitle}{Sub}"));
  });

  it("leaves a title with markup untouched when only the subtitle is given", () => {
    const src = "\\newcommand{\\thesistitle}{A \\emph{B} C}\n\\newcommand{\\thesissubtitle}{}\n";
    const out = applyTitle(src, { subtitle: "S" });
    expect(out).toEqual({ status: "next", text: "\\newcommand{\\thesistitle}{A \\emph{B} C}\n\\newcommand{\\thesissubtitle}{S}\n" });
  });

  it("inserts a missing subtitle after the title line and writes {} for an empty one", () => {
    const src = "\\newcommand{\\thesistitle}{T}\n\\newcommand{\\thesisauthor}{A}\n";
    const out = applyTitle(src, { subtitle: "" });
    expect(out).toEqual({
      status: "next",
      text: "\\newcommand{\\thesistitle}{T}\n\\newcommand{\\thesissubtitle}{}\n\\newcommand{\\thesisauthor}{A}\n",
    });
  });

  it("adds a line break when the title line is the last line without one", () => {
    const out = applyTitle("\\newcommand{\\thesistitle}{T}", { subtitle: "S" });
    expect(out).toEqual({ status: "next", text: "\\newcommand{\\thesistitle}{T}\n\\newcommand{\\thesissubtitle}{S}\n" });
  });

  it("inserts a missing title first, and both in order", () => {
    expect(applyTitle("x\n", { title: "T" })).toEqual({ status: "next", text: "\\newcommand{\\thesistitle}{T}\nx\n" });
    expect(applyTitle("x\r\n", { title: "T", subtitle: "S" })).toEqual({
      status: "next",
      text: "\\newcommand{\\thesistitle}{T}\r\n\\newcommand{\\thesissubtitle}{S}\r\nx\r\n",
    });
  });

  it("refuses an unreadable definition", () => {
    expect(applyTitle("\\def\\thesistitle{X}", { title: "T" })).toEqual({ status: "unreadable", field: "title" });
    expect(applyTitle("\\newcommand{\\thesissubtitle}[1]{}", { subtitle: "T" })).toEqual({ status: "unreadable", field: "subtitle" });
  });

  it("gives unchanged when the same input is applied twice", () => {
    const src = "\\newcommand{\\thesistitle}{Thesis Title}\n";
    const first = applyTitle(src, { title: "T", subtitle: "S" });
    if (first.status !== "next") throw new Error(first.status);
    expect(applyTitle(first.text, { title: "T", subtitle: "S" })).toEqual({ status: "unchanged" });
  });
});

describe("unprintable", () => {
  it("accepts the letters and punctuation the thesis fonts can print", () => {
    for (const text of ["Plain ASCII: 1-2 (x) <y> |z|", "é ß ł Ő ž Ž ñ ü Å", "A – B — C … D × E “q” ‘s’ ’", encodePlain("R&D 100% $5 #1 a_b {x} ~ ^ \\")]) {
      expect(unprintable(text), text).toBeNull();
    }
  });

  it("returns the first character the build cannot print", () => {
    for (const bad of ["α", "θ", "≥", "Ω", "漢", "😀", "ħ", "ſ", "\u00ad", "\u00a0", "\u0007", "\u2212"]) {
      expect(unprintable(`ok ${bad} then ß`), bad).toBe(bad);
    }
    expect(unprintable("a α b θ")).toBe("α");
  });

  it.skipIf(!pdflatex && !requirePdflatex)("prints every allowed character in both formats", () => {
    expect(pdflatex, pdflatexMissing).toBe(true);
    const allowed: string[] = [];
    for (let code = 0; code < 0x2100; code++) {
      const c = String.fromCodePoint(code);
      if (unprintable(c) === null) allowed.push(c);
    }
    const body = allowed.map((c) => `\\par\\noindent U+${c.codePointAt(0)!.toString(16)}: ${encodePlain(c)}`).join("\n");
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "title-chars-"));
    try {
      for (const [name, head] of BUILD_FORMATS) {
        writeDocument(dir, name, head, body);
        expect(runPdflatex(dir, name).match(/^.*(?:not set up for use with LaTeX|Missing character).*$|^! .*$/gm), name).toBeNull();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
