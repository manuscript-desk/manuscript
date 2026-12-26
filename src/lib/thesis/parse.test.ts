import { describe, expect, it } from "vitest";
import { computeCounts, parseChapterSource } from "./parse";

function parse(source: string) {
  const ids = new Set<string>();
  const chapter = parseChapterSource(source, "thesis/plans/x.tex", 1, "x", (t) => {
    const id = t.toLowerCase().replace(/[^a-z0-9]+/g, "-");
    ids.add(id);
    return id;
  });
  computeCounts(chapter);
  return chapter;
}

describe("parseChapterSource", () => {
  it("reads a heading label on its own following line", () => {
    const chapter = parse("\\chapter{T}\n\\label{chap:t}\n\\section{S}\n% a note\n\\label{sec:s}\nText.\n");
    expect(chapter.label).toBe("chap:t");
    expect(chapter.sections[0].label).toBe("sec:s");
    expect(chapter.sections[0].id).toBe("s");
  });

  it("reads headings, labels and nesting", () => {
    const c = parse(
      [
        "\\chapter{Intro}\\label{chap:intro}",
        "",
        "\\section{A}\\label{sec:a}",
        "\\subsection{B}",
        "\\subsubsection{C}",
        "\\section{A}",
        "",
      ].join("\n"),
    );
    expect(c.id).toBe("intro");
    expect(c.label).toBe("chap:intro");
    expect(c.sections.map((s) => s.id)).toEqual(["a", "intro/a"]);
    expect(c.sections[0].label).toBe("sec:a");
    expect(c.sections[0].children[0].id).toBe("a/b");
    expect(c.sections[0].children[0].children[0].id).toBe("a/b/c");
    expect(c.sections[0].children[0].children[0].level).toBe(3);
    expect(c.sections[0].line).toBe(3);
    expect(c.sections[0].endLine).toBe(5);
  });

  it("takes ids from labels and falls back to slugs when a label repeats", () => {
    const c = parse(
      [
        "\\chapter{Intro}\\label{chap:intro}",
        "\\section{First}\\label{sec:dup}",
        "\\section{Second}\\label{sec:dup}",
        "\\section{Third}\\label{plain}",
        "",
      ].join("\n"),
    );
    expect(c.sections.map((s) => s.id)).toEqual(["dup", "intro/second", "plain"]);
  });

  it("counts inline to-dos after the leading label", () => {
    const c = parse(
      [
        "\\chapter{T}",
        "\\section{S}",
        "\\begin{itemize}",
        "\\item \\textbf{Have:} found it, and \\textbf{To do:} locate the weights, \\textbf{To do:} cite",
        "\\item \\textbf{To do:} own, plus \\textbf{To do:} inline",
        "\\end{itemize}",
        "",
      ].join("\n"),
    );
    const items = c.sections[0].items;
    expect(items.map((i) => i.inlineTodos)).toEqual([2, 1]);
    expect(items[0].depth).toBe(0);
    expect(c.counts.todo).toBe(2 + 1 + 1);
    expect(c.counts.have).toBe(1);
  });

  it("parses items with the label alone on the item line", () => {
    const c = parse(
      [
        "\\chapter{T}",
        "\\section{S}",
        "\\begin{itemize}",
        "  \\item Group",
        "        \\begin{itemize}",
        "          \\item \\textbf{Have:}",
        "                First line of text",
        "                second line with \\SI{5}{\\hertz}.",
        "          \\item \\textbf{To do:} Fix it.",
        "          \\item Plain note",
        "          \\item \\textbf{Assessor ask:} Why?",
        "        \\end{itemize}",
        "\\end{itemize}",
      ].join("\n"),
    );
    const items = c.sections[0].items;
    expect(items.map((i) => i.kind)).toEqual(["note", "have", "todo", "note", "note"]);
    expect(items[0]).toMatchObject({ label: null, text: "Group", line: 4, endLine: 4, depth: 0 });
    expect(items[1]).toMatchObject({
      label: "Have",
      text: "First line of text second line with 5 Hz.",
      line: 6,
      endLine: 8,
      depth: 1,
    });
    expect(items[2]).toMatchObject({ label: "To do", text: "Fix it.", line: 9, endLine: 9 });
    expect(items[4].label).toBe("Assessor ask");
    expect(c.sections[0].counts).toEqual({ have: 1, todo: 1, figure: 0, note: 3, words: 0 });
    expect(new Set(items.map((i) => i.id)).size).toBe(items.length);
  });

  it("reads a bold phrase without a colon as plain text", () => {
    const c = parse("\\chapter{T}\n\\begin{itemize}\n\\item \\textbf{Name} (built 2023).\n\\item \\textbf{Have}: x\n\\end{itemize}\n");
    expect(c.items.map((i) => [i.kind, i.label])).toEqual([["note", null], ["have", "Have"]]);
    expect(c.items[0].text).toBe("Name (built 2023).");
  });

  it("keeps figures and equations out of item text and prose", () => {
    const c = parse(
      [
        "\\chapter{T}",
        "\\begin{itemize}",
        "  \\item \\textbf{Figure:}",
        "        Figure~\\ref{fig:a} shows it.",
        "        \\begin{figure}[htbp]",
        "          \\centering",
        "          \\caption{A caption.}\\label{fig:a}",
        "        \\end{figure}",
        "  \\item \\textbf{Have:} Maths",
        "        \\begin{equation}",
        "          Z = \\frac{V}{I}",
        "        \\end{equation}",
        "\\end{itemize}",
      ].join("\n"),
    );
    expect(c.items).toHaveLength(2);
    expect(c.items[0]).toMatchObject({ kind: "figure", text: "Figure [a] shows it.", endLine: 4 });
    expect(c.items[1].text).toBe("Maths");
    expect(c.prose).toEqual([]);
    expect(c.counts.words).toBe(0);
  });

  it("counts prose paragraphs outside lists, figures and equations", () => {
    const c = parse(
      [
        "\\chapter{T}",
        "\\section{S}",
        "First paragraph has",
        "five words.",
        "",
        "Second one.",
        "\\label{sec:x}",
        "\\begin{figure}",
        "  \\caption{Not prose}",
        "\\end{figure}",
        "\\begin{itemize}",
        "  \\item \\textbf{Have:} not prose",
        "\\end{itemize}",
        "Trailing $x$ words here.",
        "% a comment",
      ].join("\n"),
    );
    const s = c.sections[0];
    expect(s.prose.map((p) => [p.text, p.words, p.line, p.endLine])).toEqual([
      ["First paragraph has five words.", 5, 3, 4],
      ["Second one.", 2, 6, 6],
      ["Trailing x words here.", 4, 14, 14],
    ]);
    expect(s.counts.words).toBe(11);
    expect(s.counts.have).toBe(1);
    expect(c.counts.words).toBe(11);
  });

  it("keeps a paragraph open across a line that holds only a comment", () => {
    const c = parse(
      [
        "\\chapter{T}",
        "\\section{S}",
        "One sentence.",
        "% TODO(source): a note for the author.",
        "Another sentence.",
        "",
        "  % an indented comment",
        "",
        "New paragraph.",
      ].join("\n"),
    );
    expect(c.sections[0].prose.map((p) => [p.text, p.line, p.endLine])).toEqual([
      ["One sentence. Another sentence.", 3, 5],
      ["New paragraph.", 9, 9],
    ]);
  });

  it("falls back when there is no chapter heading", () => {
    const c = parse("\\section{Only}\n\\begin{itemize}\n\\item \\textbf{Have:} x\n\\end{itemize}\n");
    expect(c.title).toBe("x");
    expect(c.id).toBe("x");
    expect(c.sections[0].id).toBe("x/only");
    expect(c.sections[0].items).toHaveLength(1);
  });

  it("never throws on odd input", () => {
    for (const src of ["", "\\item", "\\end{itemize}\\item \\item", "\\section{", "\\begin{", "}}}{{{", "\\textbf{Have:"]) {
      expect(() => parse(src)).not.toThrow();
    }
  });
});
