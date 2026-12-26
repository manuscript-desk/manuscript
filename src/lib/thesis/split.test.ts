import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import { findSection, loadThesis } from "./load";
import { sectionsIn } from "./parse";
import { sectionRange } from "@/components/latex/section-range";

const REPO = path.join(appRoot(), "examples/minimal-thesis");
const scratch: string[] = [];

afterEach(async () => {
  await Promise.all(scratch.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture(plan: string | null, prose: string) {
  const root = await mkdtemp(path.join(os.tmpdir(), "thesis-split-"));
  scratch.push(root);
  await mkdir(path.join(root, "thesis/prose"), { recursive: true });
  await mkdir(path.join(root, "thesis/plans"), { recursive: true });
  await writeFile(path.join(root, "thesis/main.tex"), "\\pagenumbering{arabic}\n\\include{prose/a}\n");
  await writeFile(path.join(root, "thesis/prose/a.tex"), prose);
  if (plan !== null) await writeFile(path.join(root, "thesis/plans/a.tex"), plan);
  return loadThesis(root);
}

describe("separate plan and prose sources", () => {
  it("starts every real prose location at the section editor's matching heading", async () => {
    const thesis = await loadThesis(REPO);
    for (const chapter of thesis.chapters) {
      for (const node of [chapter, ...sectionsIn(chapter.sections)]) {
        const location = node.proseLocation;
        if (!location) continue;
        const source = await readFile(path.join(REPO, location.file), "utf8");
        expect(sectionRange(source, node.label)?.firstLine, node.id).toBe(location.line);
      }
    }
  });

  it("joins by label despite a new title or order and reads prose lists as thesis text", async () => {
    const thesis = await fixture([
      "\\chapter{Plan title}\\label{chap:a}",
      "Plan text must not count.",
      "\\section{First}\\label{sec:first}",
      "\\begin{itemize}",
      "\\item \\textbf{Have:} A source.",
      "\\item \\textbf{To do:} Cite it.",
      "\\end{itemize}",
      "\\section{Second}\\label{sec:second}",
    ].join("\n"), [
      "\\chapter{Prose title}\\label{chap:a}",
      "Chapter prose.",
      "\\section{Second renamed}\\label{sec:second}",
      "Second paragraph.",
      "\\section{First renamed}\\label{sec:first}",
      "First paragraph.",
      "\\begin{itemize}",
      "\\item A written point.",
      "\\end{itemize}",
      "\\begin{figure}",
      "\\caption{Not prose}",
      "\\end{figure}",
    ].join("\n"));
    const chapter = thesis.chapters[0];
    const first = findSection(thesis, "first")!.section!;
    expect(chapter.title).toBe("Plan title");
    expect(chapter.sections.map((section) => section.id)).toEqual(["first", "second"]);
    expect(chapter.prose.map((block) => block.text)).toEqual(["Chapter prose."]);
    expect(chapter.proseLocation).toEqual({ file: "thesis/prose/a.tex", line: 1, endLine: 12 });
    expect(first).toMatchObject({
      file: "thesis/plans/a.tex", line: 3, endLine: 7,
      planLocation: { file: "thesis/plans/a.tex", line: 3, endLine: 7 },
      proseLocation: { file: "thesis/prose/a.tex", line: 5, endLine: 12 },
      counts: { have: 1, todo: 1, words: 5 },
    });
    expect(first.prose.map((block) => block.text)).toEqual(["First paragraph.", "A written point."]);
    expect(thesis.counts).toEqual({ have: 1, todo: 1, figure: 0, note: 0, words: 9 });
  });

  it("keeps missing prose headings null and adds prose-only headings without plan items", async () => {
    const thesis = await fixture(
      "\\chapter{A}\\label{chap:a}\n\\section{Missing}\\label{sec:missing}\n\\section{Existing}\\label{sec:existing}\n",
      "\\chapter{A}\\label{chap:a}\n\\section{Existing}\\label{sec:existing}\n\\subsection{New}\\label{sec:new}\n\\begin{enumerate}\n\\item \\textbf{To do:} Thesis text.\n\\end{enumerate}\n",
    );
    expect(findSection(thesis, "missing")!.section!.proseLocation).toBeNull();
    const added = findSection(thesis, "new")!.section!;
    expect(added.planLocation).toBeNull();
    expect(added.items).toEqual([]);
    expect(added.prose[0].text).toBe("To do: Thesis text.");
    expect(added.proseLocation).toEqual({ file: "thesis/prose/a.tex", line: 3, endLine: 6 });
    expect(findSection(thesis, "existing")!.section!.children.map((node) => node.id)).toEqual(["new"]);
    expect(thesis.counts.todo).toBe(0);
  });

  it("uses the prose outline when there is no plan file", async () => {
    const thesis = await fixture(null, "\\chapter{A}\\label{chap:a}\n\\section{Only}\\label{sec:only}\nSome prose.\n\\begin{itemize}\n\\item A written point.\n\\end{itemize}\n");
    expect(thesis.chapters[0].planLocation).toBeNull();
    expect(findSection(thesis, "only")!.section!.planLocation).toBeNull();
    expect(thesis.chapters[0].file).toBe("thesis/prose/a.tex");
    expect(findSection(thesis, "only")!.section!.proseLocation).toEqual({ file: "thesis/prose/a.tex", line: 2, endLine: 6 });
    expect(thesis.counts).toEqual({ have: 0, todo: 0, figure: 0, note: 0, words: 5 });
  });
});
