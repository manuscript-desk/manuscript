import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { readFileSync, readdirSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import type { PlanItem, Section } from "../types";
import { findSection, loadThesis } from ".";

const REPO = path.join(appRoot(), "examples/minimal-thesis");
const ORDER = ["introduction", "chapter-1"];

function allSections(sections: Section[]): Section[] {
  return sections.flatMap((s) => [s, ...allSections(s.children)]);
}

function countOf(re: RegExp): number {
  const dir = path.join(REPO, "thesis/plans");
  let n = 0;
  for (const f of readdirSync(dir).filter((f) => f.endsWith(".tex"))) {
    n += (readFileSync(path.join(dir, f), "utf8").match(re) ?? []).length;
  }
  return n;
}

describe("loadThesis on the bundled example thesis", async () => {
  const thesis = await loadThesis(REPO);

  it("returns chapters in main.tex order", () => {
    expect(thesis.chapters.map((c) => path.basename(c.file, ".tex"))).toEqual(ORDER);
    expect(thesis.chapters.map((c) => c.order)).toEqual([1, 2]);
    expect(thesis.chapters[1].id).toBe("chapter-1");
    expect(thesis.chapters[1].file).toBe("thesis/plans/chapter-1.tex");
    expect(thesis.title).toBe("Thermal Stability of Halide Perovskite Solar Cells");
    expect(thesis.subtitle).toBe("Accelerated Ageing Protocols and Encapsulation Barriers");
    expect(thesis.author).toBe("Alex Morgan");
  });

  it("gives every chapter sections", () => {
    for (const c of thesis.chapters) expect(c.sections.length).toBeGreaterThan(0);
  });

  it("has unique ids", () => {
    const ids: string[] = [];
    for (const c of thesis.chapters) {
      ids.push(c.id, ...c.items.map((i) => i.id));
      for (const s of allSections(c.sections)) ids.push(s.id, ...s.items.map((i) => i.id));
    }
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("finds sections by label id and by fallback path", () => {
    expect(findSection(thesis, "chapter-1")?.section).toBeNull();
    expect(findSection(thesis, "chapter-1-thermal")?.section?.title).toBe("Thermal Degradation Mechanisms");
  });

  it("finds Thermal Degradation Mechanisms with have and todo items", () => {
    const found = findSection(thesis, "chapter-1-thermal");
    expect(found?.chapter.id).toBe("chapter-1");
    const s = found!.section!;
    expect(s.title).toBe("Thermal Degradation Mechanisms");
    expect(s.level).toBe(1);
    expect(s.label).toBe("sec:chapter-1-thermal");
    expect(s.counts.have).toBe(2);
    expect(s.counts.todo).toBe(2);
    expect(s.counts.figure).toBe(0);
  });

  it("matches grep counts across the thesis", () => {
    expect(thesis.counts.have).toBe(countOf(/\\textbf\{Have:\}/g));
    expect(thesis.counts.figure).toBe(countOf(/\\textbf\{Figure:\}/g));
    expect(thesis.counts.todo).toBe(countOf(/\\textbf\{To do:\}/g));
  });

  it("reports line numbers that match the files", () => {
    const chapter = readFileSync(path.join(REPO, "thesis/plans/chapter-1.tex"), "utf8").split("\n");
    const thermal = findSection(thesis, "chapter-1-thermal")!.section!;
    expect(chapter[thermal.line - 1]).toContain("\\section{Thermal Degradation Mechanisms}");
    expect(chapter[thermal.endLine - 1].trim()).toBe("\\end{itemize}");
    expect(chapter[thermal.endLine + 1]).toContain("\\section{Experiment Map}");

    const checked: PlanItem[] = [];
    for (const c of thesis.chapters) {
      const lines = readFileSync(path.join(REPO, c.file), "utf8").split("\n");
      expect(lines[c.line - 1]).toContain("\\chapter{");
      for (const s of allSections(c.sections)) {
        expect(lines[s.line - 1]).toMatch(/\\(sub)*section\{/);
        for (const i of s.items) {
          expect(lines[i.line - 1]).toContain("\\item");
          if (i.label) expect(lines.slice(i.line - 1, i.endLine).join("\n")).toContain(`\\textbf{${i.label}:}`);
          if (checked.length < 2000) checked.push(i);
        }
      }
    }
    const first = thermal.items.find((i) => i.kind === "have")!;
    expect(chapter[first.line - 1]).toContain("\\item");
    expect(first.text).toContain("Unencapsulated films lose over 35%");
    expect(first.text).toContain("85°C");
    expect(first.endLine).toBeGreaterThan(first.line);
    expect(first.depth).toBe(0);
  });
});

describe("loadThesis on a figure and SI-unit plan fixture", () => {
  it("parses figure items alongside SI units and float blocks", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "thesis-figure-plan-"));
    try {
      await mkdir(path.join(root, "thesis/plans"), { recursive: true });
      await mkdir(path.join(root, "thesis/prose"), { recursive: true });
      await writeFile(path.join(root, "thesis/main.tex"), "\\pagenumbering{arabic}\n\\include{prose/ch1}\n");
      await writeFile(path.join(root, "thesis/prose/ch1.tex"), "\\chapter{Benchmarks}\\label{chap:ch1}\n\\section{Signals}\\label{sec:signals}\n");
      await writeFile(
        path.join(root, "thesis/plans/ch1.tex"),
        [
          "\\chapter{Benchmarks}\\label{chap:ch1}",
          "\\section{Signals}\\label{sec:signals}",
          "\\begin{itemize}",
          "  \\item \\textbf{Have:}",
          "        Measured noise stays between \\SI{100}{\\micro\\volt} and \\SI{10}{\\milli\\volt}.",
          "  \\item \\textbf{Figure:}",
          "        Figure [overview] shows thermal retention across barriers.",
          "        \\begin{figure}[htbp]",
          "          \\centering",
          "          \\includegraphics{overview.pdf}",
          "          \\caption{Thermal retention across barriers.}\\label{fig:overview}",
          "        \\end{figure}",
          "\\end{itemize}",
          "",
        ].join("\n"),
      );
      const t = await loadThesis(root);
      const section = findSection(t, "signals")!.section!;
      expect(section.counts.figure).toBe(1);
      const si = section.items.find((i) => i.kind === "have");
      expect(si?.text).toContain("100 µV");
      expect(si?.text).toContain("10 mV");
      const fig = section.items.find((i) => i.kind === "figure")!;
      expect(fig.text).toBe("Figure [overview] shows thermal retention across barriers.");
      const lines = readFileSync(path.join(root, "thesis/plans/ch1.tex"), "utf8").split("\n");
      expect(lines[fig.endLine]).toContain("\\begin{figure}");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("loadThesis on a fixture", () => {
  it("reads order, metadata and prose including a list when there is no plan", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "thesis-"));
    try {
      await mkdir(path.join(root, "thesis/prose"), { recursive: true });
      await writeFile(
        path.join(root, "thesis/main.tex"),
        [
          "\\begin{document}",
          "\\input{frontmatter/abstract}",
          "\\pagenumbering{arabic}",
          "\\include{prose/b}",
          "% \\include{prose/skipped}",
          "\\include{prose/a.tex}",
          "\\include{prose/missing}",
        ].join("\n"),
      );
      await writeFile(
        path.join(root, "thesis/metadata.tex"),
        "\\newcommand{\\thesistitle}{My \\emph{Nested} Title}\n\\newcommand{\\thesissubtitle}{A subtitle}\n\\newcommand{\\thesisauthor}{Author Name}\n",
      );
      await writeFile(
        path.join(root, "thesis/prose/a.tex"),
        "\\chapter{Alpha}\n\\section{One}\nSome prose here.\n\\begin{itemize}\n\\item \\textbf{To do:} x\n\\end{itemize}\n",
      );
      await writeFile(path.join(root, "thesis/prose/b.tex"), "\\chapter{Beta}\n");
      const t = await loadThesis(root);
      expect(t.title).toBe("My \\emph{Nested} Title");
      expect(t.subtitle).toBe("A subtitle");
      expect(t.author).toBeNull();
      expect(t.chapters.map((c) => c.id)).toEqual(["beta", "alpha"]);
      expect(t.counts).toEqual({ have: 0, todo: 0, figure: 0, note: 0, words: 6 });
      expect(findSection(t, "alpha/one")?.section?.prose[0].text).toBe("Some prose here.");
      expect(findSection(t, "alpha")?.section).toBeNull();
      expect(findSection(t, "nope")).toBeNull();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("returns an empty thesis for a folder without main.tex", async () => {
    const root = await mkdtemp(path.join(os.tmpdir(), "thesis-"));
    try {
      const t = await loadThesis(root);
      expect(t.chapters).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
