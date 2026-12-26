import { gunzipSync } from "node:zlib";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { parseBiberLog, parseLatexLog } from "./log";
import type { SourcePath } from "./types";

const resolve = (file: string): SourcePath | null => {
  const normal = file.replace(/^\.\//, "");
  if (normal === "references/library.bib") return normal as SourcePath;
  return normal.startsWith("chapters/") ? `thesis/${normal}` as SourcePath : null;
};
it("attaches file-line errors to their nearby context", () => {
  expect(parseLatexLog("./chapters/a.tex:52: Undefined control sequence.\n<argument> text\nl.52 text \\foo\n", resolve)).toEqual([
    { severity: "error", origin: "latex", file: "thesis/chapters/a.tex", line: 52, message: "Undefined control sequence.", context: "text \\foo" },
  ]);
});
it("uses balanced file entries for warnings and returns null when no file is known", () => {
  const log = "(./chapters/a.tex\nLaTeX Warning: Citation `missing' on page 1 undefined on input line 5.\n(./unknown.sty)\nOverfull \\hbox (10.0pt too wide) at lines 7--8\n)\nPackage x Warning: A reference is missing on input line 10.\n";
  expect(parseLatexLog(log, resolve).map((d) => [d.file, d.line, d.severity])).toEqual([
    ["thesis/chapters/a.tex", 5, "warning"], ["thesis/chapters/a.tex", 7, "warning"], [null, 10, "warning"],
  ]);
});
it("joins TeX's 79-column wraps and multiline package warnings", () => {
  const message = "LaTeX Warning: " + "x".repeat(64);
  expect(message.length).toBe(79);
  const log = `(./chapters/a.tex\n${message}\non input line 8.\n\nPackage biblatex Warning: Citation 'key' on page 1 undefined\n(biblatex)                on input line 12.\n)`;
  expect(parseLatexLog(log, resolve).map((d) => d.line)).toEqual([8, 12]);
});
it("reads Biber severities and identifies the named bibliography", () => {
  expect(parseBiberLog("[42] Biber.pm:1> ERROR - Bad entry in library.bib\nWARN - A missing key\nINFO - Done", resolve)).toEqual([
    { severity: "error", origin: "biber", file: "references/library.bib", line: null, message: "Bad entry in library.bib", context: null },
    { severity: "warning", origin: "biber", file: null, line: null, message: "A missing key", context: null },
  ]);
});

describe("real thesis log fixtures", () => {
  const fixture = (name: string) => name.endsWith(".log")
    ? gunzipSync(fs.readFileSync(path.join(import.meta.dirname, "fixtures", `${name}.gz`))).toString("utf8")
    : fs.readFileSync(path.join(import.meta.dirname, "fixtures", name), "utf8");
  it("reads a clean build without LaTeX or Biber errors", () => {
    expect(parseLatexLog(fixture("clean.log"), resolve).filter((d) => d.severity === "error")).toEqual([]);
    expect(parseBiberLog(fixture("clean.blg"), resolve).filter((d) => d.severity === "error")).toEqual([]);
  });
  it("finds the undefined command, its file, line and context", () => {
    const diagnostics = parseLatexLog(fixture("undefined-command.log"), resolve);
    expect(diagnostics.find((d) => d.message === "Undefined control sequence.")).toMatchObject({ severity: "error", file: "thesis/chapters/chapter-1.tex", context: "\\foo" });
    expect(diagnostics.find((d) => d.message === "Undefined control sequence.")?.line).toBe(1441);
  });
  it("finds the missing citation and the Biber warning", () => {
    expect(parseLatexLog(fixture("undefined-citation.log"), resolve).find((d) => d.message.includes("latex-fixture-missing-citation")))
      .toMatchObject({ severity: "warning", file: "thesis/chapters/chapter-1.tex", line: 1441 });
    expect(parseBiberLog(fixture("undefined-citation.blg"), resolve).find((d) => d.message.includes("latex-fixture-missing-citation")))
      .toMatchObject({ severity: "warning" });
  });
  it("finds a real overfull line in its chapter", () => {
    const warning = parseLatexLog(fixture("overfull.log"), resolve).find((d) => d.message.startsWith("Overfull"));
    expect(warning).toMatchObject({ severity: "warning", file: "thesis/chapters/chapter-1.tex", line: 1441 });
    expect(warning?.line).toBeGreaterThan(1);
  });
});

it("recognises citation and reference warnings without a prefix", () => {
  expect(parseLatexLog("Citation 'key' on page 2 undefined\nReference 'sec:missing' on page 3 undefined", resolve)
    .map((d) => [d.severity, d.file, d.line])).toEqual([["warning", null, null], ["warning", null, null]]);
});

it("does not attribute an unknown input's warning to its parent", () => {
  expect(parseLatexLog("(./chapters/a.tex (./unknown.tex\nLaTeX Warning: Missing on input line 4.\n))", resolve)[0].file).toBeNull();
});
