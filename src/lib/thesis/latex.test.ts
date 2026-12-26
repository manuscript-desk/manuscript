import { describe, expect, it } from "vitest";
import { latexToText } from "./latex";

describe("latexToText", () => {
  it("writes the letters LaTeX spells as commands", () => {
    expect(latexToText("S{\\o}rensen, {\\O}stergaard, Wei{\\ss}, {\\L}ukasz, {\\l}{\\'o}d{\\'z}, {\\AA}ngstr{\\\"o}m, \\aa se, {\\ae}ther, {\\OE}uvre, na{\\\"\\i}ve")).toBe("Sørensen, Østergaard, Weiß, Łukasz, łodz, Ångstrom, åse, æther, Œuvre, naive");
  });

  it("renders SI quantities", () => {
    expect(latexToText("\\SI{100}{\\micro\\volt}")).toBe("100 µV");
    expect(latexToText("\\SI{10}{\\milli\\volt}")).toBe("10 mV");
    expect(latexToText("\\SI{1}{\\kilo\\ohm}")).toBe("1 kΩ");
    expect(latexToText("\\SI{50}{\\hertz}")).toBe("50 Hz");
    expect(latexToText("\\SI{5}{\\second}")).toBe("5 s");
    expect(latexToText("\\SI{95}{\\percent}")).toBe("95%");
    expect(latexToText("\\SI{1}{\\volt}")).toBe("1 V");
    expect(latexToText("\\SI{0.1}{\\micro\\volt\\per\\minute}")).toBe("0.1 µV/min");
    expect(latexToText("\\SI{-110}{\\decibel}")).toBe("-110 dB");
  });

  it("handles symbols, spacing and dashes", () => {
    expect(latexToText("(Supp \\S2.1, p.~34)")).toBe("(Supp §2.1, p. 34)");
    expect(latexToText("0.5--100 Hz")).toBe("0.5–100 Hz");
    expect(latexToText("a---b")).toBe("a—b");
    expect(latexToText("50\\% \\& 3\\_x")).toBe("50% & 3_x");
    expect(latexToText("a \\textbraceleft{}M\\textbraceright{} b \\textbackslash{}x")).toBe("a {M} b \\x");
  });

  it("keeps the argument of styling and unknown commands", () => {
    expect(latexToText("\\textbf{a} \\emph{b} \\textit{c} \\texttt{d} \\unknown{e} \\other")).toBe("a b c d e");
  });

  it("renders references and citations", () => {
    expect(latexToText("Figure~\\ref{fig:tr-artefacts}")).toBe("Figure [tr-artefacts]");
    expect(latexToText("Equation~\\eqref{eq:supp-19}")).toBe("Equation [supp-19]");
    expect(latexToText("see \\cite{a,b} and \\cite[p.~3]{c}")).toBe("see [a, b] and [c]");
  });

  it("handles line breaks and brace groups", () => {
    expect(latexToText("docs/\\allowbreak{}research/\\allowbreak{}x")).toBe("docs/research/x");
    expect(latexToText("2026{-}09{-}09 and 1{,}000")).toBe("2026-09-09 and 1,000");
  });

  it("keeps maths content and drops dollars", () => {
    expect(latexToText("$E_{se}$ and $\\mathit{Precision}$")).toBe("E_se and Precision");
    expect(latexToText("$\\frac{TP}{TP + TN}$")).toBe("TP/(TP + TN)");
    expect(latexToText("$\\omega \\pm 3$")).toBe("ω ± 3");
  });

  it("renders math names as unicode-math does, and the math groups and sub- and superscripts that bib.py writes", () => {
    expect(latexToText("APOE \\ensuremath{\\varepsilon}4, $\\epsilon \\phi \\varphi \\mu \\cdot \\kappa \\Gamma \\in \\sim \\ll$")).toBe("APOE ε4, ϵ ϕ φ μ ⋅ κ Γ ∈ ∼ ≪");
    expect(latexToText("3\\ensuremath{-}2, x\\ensuremath{\\prime}\\ensuremath{\\prime\\prime}\\ensuremath{\\prime\\prime\\prime}, $a-b$")).toBe("3−2, x′″‴, a-b");
    expect(latexToText("10\\textsuperscript{\\ensuremath{-}}\\textsuperscript{4} H\\textsubscript{2}O m\\textsuperscript{(n)} 1\\textsuperscript{st} \\textsubscript{x2}")).toBe("10⁻⁴ H₂O m⁽ⁿ⁾ 1st x2");
    expect(latexToText("\\ensuremath{constructor} \\textsubscript{constructor} \\ensuremath \\textsuperscript")).toBe("constructor constructor");
  });

  it("reads a command named like an Object member as an unknown command", () => {
    expect(latexToText("a\\constructor b \\toString x \\hasOwnProperty{y} \\valueOf")).toBe("a b x y");
    expect(latexToText("\\SI{5}{\\valueOf} and \\si{\\kilo\\toString} and \\SI{2}{\\constructor\\per\\second}")).toBe("5 valueOf and ktoString and 2 constructor/s");
  });

  it("drops comments and never throws on odd input", () => {
    expect(latexToText("a % hidden\nb")).toBe("a b");
    expect(latexToText("100\\% sure % c")).toBe("100% sure");
    for (const odd of ["\\", "{", "}}}", "\\textbf{", "\\SI{1", "\\ref", "\\cite[", "$", "\\begin", "\\frac{a}", "\\SI{1}{\\", ""]) {
      expect(() => latexToText(odd)).not.toThrow();
    }
  });
});
