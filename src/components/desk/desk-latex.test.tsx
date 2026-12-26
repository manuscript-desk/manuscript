// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { type ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";
import type { SourceAt } from "@/lib/latex/types";

vi.mock("@/components/bibliography/provider", () => ({ BibliographyProvider: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock("@/components/bibliography/cited", () => ({ CitedItem: ({ text }: { text: string }) => <>{text}</>, CitedBlock: ({ block }: { block: { text: string } }) => <p>{block.text}</p> }));
vi.mock("@/components/writing/window", () => ({ useWritingActions: () => ({ show: vi.fn() }) }));
vi.mock("@/components/writing/split", () => ({ SectionTools: () => null, PaneSurface: () => null }));
vi.mock("next/dynamic", () => ({ default: () => function LoadedLatex({ at, scope }: { at: SourceAt; scope: { label: string | null } }) { return <div aria-label="Loaded LaTeX"><span>{at.path}:{at.line}</span><span>{scope.label}</span><input aria-label="Source draft" /></div>; } }));
import { Desk, editorHref, type DeskUnit } from "./desk";
import { parseChapterSource } from "@/lib/thesis/parse";

const unit: DeskUnit = { id: "sec", kind: "section", title: "Background", label: "sec:background", file: "thesis/plans/a.tex", absFile: "/repo/thesis/plans/a.tex", line: 4, endLine: 9, planLocation: { file: "thesis/plans/a.tex", absFile: "/repo/thesis/plans/a.tex", line: 4, endLine: 9 }, proseLocation: { file: "thesis/prose/a.tex", absFile: "/repo/thesis/prose/a.tex", line: 2, endLine: 5 }, items: [], prose: [], counts: { have: 0, todo: 0, figure: 0, note: 0, words: 0 }, children: [], sources: [] };

it("encodes every path segment of an editor link", () => {
  expect(editorHref("/workspace/a b/#thesis?/c.tex", 3)).toBe("vscode://file/workspace/a%20b/%23thesis%3F/c.tex:3");
});

describe("Document tabs", () => {
  it("shows a one-line plan or prose range as one number", () => {
    render(<Desk unit={{ ...unit, line: 4, endLine: 4, planLocation: { file: unit.file, absFile: unit.absFile, line: 4, endLine: 4 }, proseLocation: { ...unit.proseLocation!, line: 7, endLine: 7 } }} />);
    expect(screen.getByRole("link", { name: "Plan thesis/plans/a.tex:4" })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Prose thesis/prose/a.tex:7" })).toBeTruthy();
  });

  it("shows no plan link for a prose-only section", () => {
    render(<Desk unit={{ ...unit, planLocation: null }} />);
    expect(screen.getByText("No plan yet")).toBeTruthy();
    expect(screen.queryByTitle("Open plan in your editor")).toBeNull();
    expect(screen.getByTitle("Open prose in your editor")).toBeTruthy();
  });

  it("keeps the real drug availability percentage in the Section tab", () => {
    const parsed = parseChapterSource(String.raw`\chapter{A}
\begin{itemize}
\item \textbf{Have:} Over 50\% of public-sector patients lack access to ASMs, even though generics exist (TR, Drug Availability, p.~4).
\end{itemize}`, unit.file, 1, "A", () => "a");
    render(<Desk unit={{ ...unit, items: parsed.items }} />);
    expect(screen.getByText("Over 50% of public-sector patients lack access to ASMs, even though generics exist (TR, Drug Availability, p. 4).")).toBeTruthy();
  });

  it("opens a chapter at its prose heading with its chapter label", () => {
    render(<Desk unit={{ ...unit, kind: "chapter", label: "chap:a", proseLocation: { ...unit.proseLocation!, line: 1 } }} />);
    fireEvent.click(screen.getByRole("tab", { name: "LaTeX" }));
    expect(screen.getByLabelText("Loaded LaTeX").textContent).toContain("thesis/prose/a.tex:1");
    expect(screen.getByLabelText("Loaded LaTeX").textContent).toContain("chap:a");
  });

  it("keeps the plan visible when its prose heading is absent", () => {
    render(<Desk unit={{ ...unit, proseLocation: null }} />);
    expect(screen.getByText("No matching prose heading.")).toBeTruthy();
    const edit = screen.getByRole("button", { name: "Edit here" }) as HTMLButtonElement;
    const latex = screen.getByRole("tab", { name: "LaTeX" });
    expect(edit.disabled).toBe(true);
    expect(edit.parentElement?.title).toContain("No matching prose heading");
    expect(latex.getAttribute("aria-disabled")).toBe("true");
    expect(latex.getAttribute("title")).toContain("No matching prose heading");
    expect(screen.getByRole("heading", { name: "Plan" })).toBeTruthy();
  });

  it("loads LaTeX on first open and preserves its buffer across switches", () => {
    render(<Desk unit={unit} />);
    expect(screen.getByRole("tablist", { name: "Document" })).toBeTruthy();
    expect(screen.queryByLabelText("Loaded LaTeX")).toBeNull();
    fireEvent.click(screen.getByRole("tab", { name: "LaTeX" }));
    fireEvent.change(screen.getByLabelText("Source draft"), { target: { value: "Unsaved" } });
    fireEvent.click(screen.getByRole("tab", { name: "Section" }));
    fireEvent.click(screen.getByRole("tab", { name: "LaTeX" }));
    expect((screen.getByLabelText("Source draft") as HTMLInputElement).value).toBe("Unsaved");
    for (const panel of document.querySelectorAll('[role="tabpanel"]')) {
      expect(panel.className).toContain("hidden");
      expect(panel.className).toContain("[&[hidden]]:hidden");
      expect(panel.className).toContain("data-[selected]:block");
    }
  });
  it("links both sources and opens Edit here at the prose heading with the full label", () => {
    render(<Desk unit={unit} />);
    expect(screen.getByTitle("Open plan in your editor").getAttribute("href")).toBe("vscode://file/repo/thesis/plans/a.tex:4");
    expect(screen.getByTitle("Open prose in your editor").getAttribute("href")).toBe("vscode://file/repo/thesis/prose/a.tex:2");
    fireEvent.click(screen.getByRole("button", { name: "Edit here" }));
    expect(screen.getByRole("tab", { name: "LaTeX" }).getAttribute("aria-selected")).toBe("true");
    expect(screen.getByLabelText("Loaded LaTeX").textContent).toContain("thesis/prose/a.tex:2");
    expect(screen.getByLabelText("Loaded LaTeX").textContent).toContain("sec:background");
  });
});
