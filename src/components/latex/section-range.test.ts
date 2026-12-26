import { describe, expect, it } from "vitest";
import { sectionEndLine, sectionRange } from "./section-range";

describe("section range", () => {
  it.each(["chapter", "section", "subsection", "subsubsection"])("opens a %s from its heading to its next peer", (command) => {
    const source = `outside\n\\${command}{First}\\label{sec:first}\ninside\n\\${command}{Next}\\label{sec:next}\noutside`;
    const range = sectionRange(source, "sec:first")!;
    expect([range.firstLine, range.lastLine]).toEqual([2, 3]);
    expect(source.slice(range.from, range.to)).toBe(`\\${command}{First}\\label{sec:first}\ninside`);
  });
  it("includes children and stops at a higher heading", () => {
    const source = "\\chapter{Chapter}\n\\section{First}\\label{sec:first}\n\\subsection{Child}\n\\subsubsection{Grandchild}\ninside\n\\chapter{Next}";
    expect(sectionRange(source, "sec:first")).toMatchObject({ firstLine: 2, lastLine: 5 });
  });
  it.each([null, "sec:missing"])("shows the whole file without a matching heading for %s", (label) => {
    expect(sectionRange("\\section{First}\\label{sec:first}", label)).toBeNull();
  });
  it("finds a label after the heading, ignores comments and accepts starred headings", () => {
    const source = "% \\section{Comment}\\label{sec:first}\n\\section*[Short]{First}\n\\label{sec:first} % \\section{Comment}\nEscaped \\% text\n\\subsection{Child}\n\\section{Next}";
    expect(sectionRange(source, "sec:first")).toMatchObject({ firstLine: 2, lastLine: 5 });
  });
  it("recomputes when a new heading is typed at the end", () => {
    const source = "\\section{First}\\label{sec:first}\ninside\n";
    expect(sectionRange(source, "sec:first")).toMatchObject({ firstLine: 1, lastLine: 3 });
    expect(sectionRange(source + "\\section{Next}", "sec:first")).toMatchObject({ firstLine: 1, lastLine: 2 });
  });
  it("extends the final section to the end of a file with a document footer", () => {
    const source = "\\begin{document}\n\\section{First}\\label{sec:first}\ninside\n\\end{document}\n";
    expect(sectionRange(source, "sec:first")).toMatchObject({ firstLine: 2, lastLine: 5, to: source.length });
  });
  it("uses the last content line before blank, comment and layout lines for PDF lookup", () => {
    const source = "\\section{First}\\label{sec:first}\nWords.\n\n% comment\n\\clearpage % layout\n\\newpage\n\\pagebreak[4]\n\\section{Next}";
    expect(sectionEndLine(source, sectionRange(source, "sec:first")!)).toBe(2);
    const heading = "\\section{First}\\label{sec:first}\n\n% no prose";
    expect(sectionEndLine(heading, sectionRange(heading, "sec:first")!)).toBe(1);
  });
  it("keeps exact offsets for CRLF files", () => {
    const source = "outside\r\n\\section{First}\\label{sec:first}\r\ninside\r\n\\section{Next}\r\n";
    const range = sectionRange(source, "sec:first")!;
    expect(source.slice(range.from, range.to)).toBe("\\section{First}\\label{sec:first}\r\ninside\r");
  });
});
