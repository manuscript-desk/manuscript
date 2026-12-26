import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { latexToText } from "@/lib/thesis/latex";
import { fontWarnings } from "./import";

import { bundledReadPaperFile } from "@/lib/research/read-paper-path";

const BIB = bundledReadPaperFile("scripts/bib.py");
const LOAD = 'import importlib.util, json, sys\nspec = importlib.util.spec_from_file_location("bib", sys.argv[1])\nbib = importlib.util.module_from_spec(spec)\nspec.loader.exec_module(bib)\n';

// The real bib.py runs here, so a change to its macro table or its warning sentence fails this file and not only the Python tests.
function withBib(code: string): { stdout: string; stderr: string } {
  const result = spawnSync("python3", ["-I", "-B", "-c", LOAD + code, BIB], { encoding: "utf8", timeout: 30_000 });
  expect(result.status, result.stderr).toBe(0);
  return { stdout: result.stdout, stderr: result.stderr };
}

it("reads every macro that bib.py writes for a character back as that character", () => {
  const font: Record<string, string> = JSON.parse(withBib("print(json.dumps(bib.FONT))").stdout);
  expect(Object.keys(font)).toHaveLength(91);
  expect(Object.entries(font).filter(([char, macro]) => latexToText(`a${macro}b`) !== `a${char}b`)).toEqual([]);
  const { stdout } = withBib('print(bib.tex("APOE ε4 allele, 10⁻³ M, H₂O, x″ and 3−2"))');
  expect(latexToText(stdout)).toBe("APOE ε4 allele, 10⁻³ M, H₂O, x″ and 3−2");
});

it("passes on each warning that the real bib.py writes, in order and at most eight", () => {
  const record = { type: "book", DOI: "10.1/x", author: [{ family: "中" }], editor: [{ literal: "Ж" }], title: "a 中 α", "collection-title": "中",
    edition: "中", publisher: "中", "publisher-place": "中", volume: "中", issue: "中", page: "中", ISBN: "中", ISSN: "中" };
  const { stderr } = withBib(`bib.bibtex(json.loads(${JSON.stringify(JSON.stringify(record))}), "10.1/x", "k")`);
  const lines = stderr.trimEnd().split("\n");
  expect(lines.map((line) => line.match(/ in the (\w+) field/)?.[1])).toEqual(["author", "editor", "title", "series", "edition", "publisher", "address", "volume", "number", "pages", "isbn", "issn"]);
  expect(fontWarnings(stderr)).toEqual(lines.slice(0, 8).map((line) => line.slice("bib.py: warning: ".length)));
  const many = withBib('bib.bibtex({"type": "book", "title": "".join(chr(0x4e00 + n) for n in range(25))}, "10.1/x", "k")').stderr;
  expect(many).toMatch(/U\+4E13 and 5 more in the title field/);
  expect(fontWarnings(many)).toEqual([many.trimEnd().slice("bib.py: warning: ".length)]);
});
