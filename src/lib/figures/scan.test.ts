import fs from "node:fs/promises";
import { describe, expect, it } from "vitest";
import type { SourcePath } from "@/lib/latex/types";
import { maskText, scanSource } from "./scan";
import { slug } from "./names";

const file = "thesis/plans/chapter-3.tex" as SourcePath;
const scan = (text: string) => scanSource(file, text);
const float = String.raw`\begin{figure}[htbp]
  \includegraphics[width=0.85\linewidth]{folder/name.png}
  \caption{First {nested} sentence.}
  \label{fig:name}
\end{figure}`;

describe("figure scanning", () => {
  it.each([`% ${float.replaceAll("\n", "\n% ")}`, String.raw`\begin{verbatim}` + float + String.raw`\end{verbatim}`, String.raw`\begin{lstlisting}` + float + String.raw`\end{lstlisting}`, String.raw`\begin{minted}{tex}` + float + String.raw`\end{minted}`, String.raw`\begin{comment}` + float + String.raw`\end{comment}`, String.raw`\iffalse` + float + String.raw`\fi`, String.raw`\end{document}` + float])("ignores inactive text without changing offsets", (text) => {
    expect(scan(text).floats).toEqual([]);
    expect(maskText(text).length).toBe(text.length);
    expect(maskText(text).split("\n").length).toBe(text.split("\n").length);
  });
  it("reads nested, escaped and multiline groups and options", () => {
    const result = scan(float.replace("folder/name.png}", "folder/name.png\n}").replace("First {nested}", String.raw`First 10\% {nested}`).replace("[width=0.85\\linewidth]", "[width={0.85\\linewidth},\n height=2cm]"));
    expect(result.floats).toHaveLength(1);
    expect(result.includes[0].raw).toBe("folder/name.png");
    expect(result.floats[0].captions[0].source).toBe(String.raw`First 10\% {nested} sentence.`);
    expect(result.floats[0].labels[0].label).toBe("fig:name");
    expect(result.floats[0].closed).toBe(true);
  });
  it("distinguishes short captions and part labels at nested depths", () => {
    const text = float.replace("figure}", "figure*}").replace("  \\caption", String.raw`  \begin{subfigure}{.5\linewidth}
    \caption{Part.}\label{fig:part}
  \end{subfigure}
  \caption[Short]`);
    const result = scan(text).floats[0];
    expect(result.env).toBe("figure*");
    expect(result.captions).toHaveLength(1);
    expect(result.captions[0].short).toBe(true);
    expect(result.labels.map((label) => [label.label, label.depth])).toEqual([["fig:part", 2], ["fig:name", 1]]);
  });
  it("keeps image tables with captions above the image and ignores ordinary tables", () => {
    const result = scan(String.raw`\begin{table}
\caption{Image.}\label{tab:image}
\includegraphics{image.pdf}
\end{table}
\begin{table}\caption{Data.}\begin{tabular}{c}1\end{tabular}\end{table}`);
    expect(result.floats).toHaveLength(1);
    expect(result.floats[0].kind).toBe("table");
    expect(result.floats[0].labels[0].label).toBe("tab:image");
  });
  it("retains label order and stops an unclosed float at a heading or another float", () => {
    const result = scan(String.raw`\begin{figure}
\label{fig:early}\caption{Late.}
\section{Next}\label{sec:next}
` + float);
    expect(result.floats).toHaveLength(2);
    expect(result.floats[0].closed).toBe(false);
    expect(result.floats[0].endLine).toBe(2);
    expect(result.floats[0].labels[0].from).toBeLessThan(result.floats[0].captions[0].from);
    expect(result.floats[1].heading).toBe("sec:next");
  });
  it("reads all reference forms, graphic paths, wanted items and includes outside floats", () => {
    const result = scan(String.raw`\graphicspath{{../figures/}{../other/}}
\section{Next}\label{sec:next}
\includegraphics{\macro}
\begin{itemize}
\item \textbf{Figure:} A missing diagram.
\item \textbf{Figure:} Figure~\cref{fig:a,tab:b}.
\end{itemize}
\Cref{fig:a}\autoref{fig:a}\pageref{fig:a}\vref{fig:a}\ref{eq:ignored}`);
    expect(result.graphics).toEqual(["../figures/", "../other/"]);
    expect(result.includes[0].raw).toBe(String.raw`\macro`);
    expect(result.refs.map((ref) => ref.label)).toEqual(["fig:a", "tab:b", "fig:a", "fig:a", "fig:a", "fig:a"]);
    expect(result.wanted).toMatchObject([{ text: "A missing diagram.", heading: "sec:next", line: 5 }]);
    expect(result.floats).toEqual([]);
  });
  it("reads a fixture cut from a synthetic chapter plan", async () => {
    const result = scan(await fs.readFile(new URL("./fixtures/plan.txt", import.meta.url), "utf8"));
    expect(result.floats).toHaveLength(1);
    expect(result.floats[0].includes[0].raw).toBe("supplement/perovskite-stack.png");
    expect(result.floats[0].labels[0].label).toBe("fig:supp-perovskite-stack");
    expect(result.floats[0].captions[0].source).toContain("Barrier layers suppress moisture ingress");
  });
  it("counts a reference inside a caption as a source reference", () => {
    const result = scan(float.replace("First {nested} sentence.", String.raw`Related to Figure~\ref{fig:other}.`));
    expect(result.refs).toMatchObject([{ label: "fig:other", line: 3 }]);
    expect(result.floats[0].captions[0].source).toContain(String.raw`\ref{fig:other}`);
  });
  it("suggests a bounded portable filename", () => {
    expect(slug("My Énergy Figure.PNG")).toBe("my-energy-figure");
    expect(slug("!!!.pdf")).toBe("figure");
    expect(slug("a".repeat(100))).toHaveLength(64);
  });
});
