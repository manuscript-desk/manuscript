// @vitest-environment jsdom
import "@/test/dom";
import { createRef } from "react";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { PlaceFigure } from "./place-figure";
import { file, library, placement } from "./test-data";
import type { FiguresState } from "./use-figures";
let state: FiguresState;
beforeEach(() => { state = { library, error: null, agentWorking: false, last: null, run: vi.fn().mockResolvedValue({ status: "written", subject: "Placed.", undo: "undo" }) }; });
it("places in the chosen source and keeps kind and label prefix together", async () => {
  const close = vi.fn(); render(<PlaceFigure subject={{ mode: "place", file }} heading="sec:one" opener={createRef()} state={state} onClose={close} />);
  expect((screen.getByRole("combobox", { name: "Section" }) as HTMLSelectElement).value).toBe("sec:one");
  fireEvent.click(screen.getByRole("radio", { name: "Plan" })); fireEvent.click(screen.getByRole("radio", { name: "Table" }));
  expect((screen.getByRole("textbox", { name: "Label" }) as HTMLInputElement).value).toBe("tab:unused");
  fireEvent.change(screen.getByRole("textbox", { name: "Caption" }), { target: { value: "A table caption." } }); fireEvent.click(screen.getByRole("button", { name: "Place" }));
  await waitFor(() => expect(state.run).toHaveBeenCalledWith({ type: "place", file: "unused.png", heading: "sec:one", into: "plan", kind: "table", label: "tab:unused", caption: "A table caption." }));
  expect(close).toHaveBeenCalled();
});
it("moves by label and shows a refusal without closing", async () => {
  const close = vi.fn(); vi.mocked(state.run).mockResolvedValue({ status: "refused", message: "Fix the caption first." });
  render(<PlaceFigure subject={{ mode: "move", placement }} heading="sec:one" opener={createRef()} state={state} onClose={close} />);
  expect(screen.queryByRole("textbox", { name: "Caption" })).toBeNull(); fireEvent.click(screen.getByRole("button", { name: "Move" }));
  await waitFor(() => expect(state.run).toHaveBeenCalledWith({ type: "move", label: "fig:one", heading: "sec:one" }));
  expect(screen.getByRole("alert").textContent).toBe("Fix the caption first."); expect(close).not.toHaveBeenCalled();
});
it("defaults a move to the figure's own section and groups sections by chapter", () => {
  state.library = { ...library, headings: [...library.headings, { label: "sec:other", title: "Other", chapter: "Second chapter", level: 1, plan: null, prose: "thesis/prose/two.tex" as typeof placement.at.path }] };
  render(<PlaceFigure subject={{ mode: "move", placement }} heading="sec:other" opener={createRef()} state={state} onClose={vi.fn()} />);
  const section = screen.getByRole("combobox", { name: "Section" }) as HTMLSelectElement;
  expect(section.value).toBe("sec:one");
  expect([...section.querySelectorAll("optgroup")].map((group) => group.label)).toEqual(["Chapter", "Second chapter"]);
});
it("resets the chosen section when toggling between prose and plan if the current heading lacks that target", () => {
  state.library = {
    ...library,
    headings: [
      { label: "sec:prose-only", title: "Prose only", chapter: "Chapter", level: 1, plan: null, prose: "thesis/prose/one.tex" as typeof placement.at.path },
      { label: "sec:plan-only", title: "Plan only", chapter: "Chapter", level: 1, plan: "thesis/plans/one.tex" as typeof placement.at.path, prose: null },
    ],
  };
  render(<PlaceFigure subject={{ mode: "place", file }} heading="sec:prose-only" opener={createRef()} state={state} onClose={vi.fn()} />);
  const section = screen.getByRole("combobox", { name: "Section" }) as HTMLSelectElement;
  expect(section.value).toBe("sec:prose-only");
  fireEvent.click(screen.getByRole("radio", { name: "Plan" }));
  expect(section.value).toBe("sec:plan-only");
});
