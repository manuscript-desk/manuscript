// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { outline } from "@/lib/state";
import { latexToText } from "@/lib/thesis/latex";
import { emptyCounts, parseChapterSource } from "@/lib/thesis/parse";

const router = vi.hoisted(() => ({ push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));
import { SectionSearch, SectionSearchProvider } from "./section-search";

const chapter = parseChapterSource(String.raw`\chapter{Results}\label{chap:results}
\section{CO\textsubscript{2} uptake}\label{sec:gas-exchange}
\section{Fit quality R\textsuperscript{2}}\label{sec:fit}`, "thesis/plans/results.tex", 1, "Results", () => "results");
const chapters = outline({ title: null, subtitle: null, author: null, chapters: [chapter], counts: emptyCounts() }, latexToText);

it("finds a labelled title with raised or lowered characters by its plain form", async () => {
  expect(chapters[0].sections.map(({ id, title }) => [id, title])).toEqual([["gas-exchange", "CO₂ uptake"], ["fit", "Fit quality R²"]]);
  render(<SectionSearch chapters={chapters} />);
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  // cmdk labels the input by its own empty label, which jsdom reads before aria-label.
  const input = within(await screen.findByRole("dialog", { name: "Go to section" })).getByRole("combobox");
  for (const value of ["co2", "CO₂", "co₂ up"]) {
    fireEvent.change(input, { target: { value } });
    expect(await screen.findByRole("option", { name: "CO₂ uptake" })).toBeTruthy();
    expect(screen.queryByRole("option", { name: "Fit quality R²" })).toBeNull();
  }
  for (const value of ["r2", "quality R²"]) {
    fireEvent.change(input, { target: { value } });
    expect(await screen.findByRole("option", { name: "Fit quality R²" })).toBeTruthy();
  }
  fireEvent.change(input, { target: { value: "co3" } });
  expect(await screen.findByText("No section has that title.")).toBeTruthy();
  fireEvent.change(input, { target: { value: "co2" } });
  fireEvent.click(await screen.findByRole("option", { name: "CO₂ uptake" }));
  expect(router.push).toHaveBeenCalledWith("/s/gas-exchange");
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Go to section" })).toBeNull());
});

it("keeps breadcrumbs when a depth is missing and indents the deepest heading further", async () => {
  const entry = chapters[0].sections[0];
  render(<SectionSearch chapters={[{ ...chapters[0], sections: [
    { ...entry, id: "parent", title: "Measurements", level: 2 },
    { ...entry, id: "leaf", title: "Threshold", level: 3 },
  ] }]} />);
  fireEvent.keyDown(window, { key: "k", metaKey: true });
  expect((await screen.findByRole("option", { name: "Measurements" })).classList.contains("pl-7")).toBe(true);
  expect(screen.getByRole("option", { name: "Threshold" }).classList.contains("pl-11")).toBe(true);
  const input = within(screen.getByRole("dialog", { name: "Go to section" })).getByRole("combobox");
  fireEvent.change(input, { target: { value: "results measurements threshold" } });
  expect(screen.getAllByRole("option").map((item) => item.textContent)).toEqual(["Threshold"]);
});

it("opens with uppercase Cmd+K globally through SectionSearchProvider and restores focus on Escape", async () => {
  render(
    <SectionSearchProvider chapters={chapters}>
      <button type="button">Outside trigger</button>
    </SectionSearchProvider>,
  );
  const invoker = screen.getByRole("button", { name: "Outside trigger" });
  invoker.focus();
  expect(document.activeElement).toBe(invoker);

  fireEvent.keyDown(window, { key: "K", metaKey: true });
  const dialog = await screen.findByRole("dialog", { name: "Go to section" });
  expect(dialog).toBeTruthy();

  fireEvent.keyDown(dialog, { key: "Escape" });
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Go to section" })).toBeNull());
  await waitFor(() => expect(document.activeElement).toBe(invoker));
});
