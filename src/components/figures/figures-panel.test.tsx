// @vitest-environment jsdom
import "@/test/dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SourceText } from "@/lib/latex/types";
import type { FigureLibrary, FigurePath } from "@/lib/figures/types";
const context = vi.hoisted(() => ({ openSource: vi.fn(), agentWorking: false, sources: [] as SourceText[], refresh: vi.fn(), toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));
vi.mock("@/components/bibliography/provider", () => ({ useBibliography: () => context }));
vi.mock("next/navigation", () => ({ useRouter: () => context }));
vi.mock("sonner", () => ({ toast: context.toast }));
import { FiguresPanel } from "./figures-panel";
import { latexToText } from "@/lib/thesis/latex";
import { library, placement } from "./test-data";
let model: FigureLibrary;
beforeEach(() => { vi.clearAllMocks(); model = structuredClone(library); context.agentWorking = false; vi.stubGlobal("fetch", vi.fn(async () => Response.json(model))); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });

it("groups labelled rows and filters files and wanted items", async () => {
  render(<FiguresPanel visible />);
  expect(await screen.findByRole("list", { name: "Planned" })).toBeTruthy();
  expect(screen.getByRole("listitem", { name: "fig:one, A bold caption." })).toBeTruthy();
  expect(screen.getByRole("listitem", { name: "unused.png, not placed" })).toBeTruthy();
  expect(screen.getByRole("listitem", { name: "Wanted, A wanted diagram." })).toBeTruthy();
  fireEvent.change(screen.getByRole("textbox", { name: "Filter figures" }), { target: { value: "unmatched" } });
  expect(screen.getByText("No figures match.")).toBeTruthy();
});
it("finds a caption or wanted item with raised or lowered characters by their plain form", async () => {
  model.placements = [{ ...placement, caption: latexToText("H\\textsubscript{2}O uptake") }];
  model.wanted = [{ ...model.wanted[0], text: latexToText("\\textsuperscript{14}C dating") }];
  render(<FiguresPanel visible />);
  const caption = { name: "fig:one, H₂O uptake" }, wanted = { name: "Wanted, ¹⁴C dating" };
  expect(await screen.findByRole("listitem", caption)).toBeTruthy();
  const filter = screen.getByRole("textbox", { name: "Filter figures" });
  for (const value of ["h2o", "H₂O"]) {
    fireEvent.change(filter, { target: { value } });
    expect(screen.getByRole("listitem", caption)).toBeTruthy();
    expect(screen.queryByRole("listitem", wanted)).toBeNull();
  }
  fireEvent.change(filter, { target: { value: "14c" } });
  expect(screen.getByRole("listitem", wanted)).toBeTruthy();
  expect(screen.queryByRole("listitem", caption)).toBeNull();
});
it("finds an unplaced file whose origin note or copied-in name has raised or lowered characters by their plain form", async () => {
  const noted = { ...model.files[0], path: "flux.png" as FigurePath, origin: "CO₂ flux at the field station." }, named = { ...model.files[0], path: "fit-r².png" as FigurePath, origin: null };
  model.files = [noted, named]; model.unplaced = [noted.path, named.path];
  render(<FiguresPanel visible />);
  const flux = { name: "flux.png, not placed" }, fit = { name: "fit-r².png, not placed" };
  expect(await screen.findByRole("listitem", flux)).toBeTruthy();
  const filter = screen.getByRole("textbox", { name: "Filter figures" });
  for (const [value, shown, hidden] of [["co2 flux", flux, fit], ["CO₂", flux, fit], ["r2.png", fit, flux], ["R²", fit, flux]] as const) {
    fireEvent.change(filter, { target: { value } });
    expect(screen.getByRole("listitem", shown)).toBeTruthy();
    expect(screen.queryByRole("listitem", hidden)).toBeNull();
  }
});
it("shows each build group and opens exact source lines from details and problems", async () => {
  model.placements = [{ ...placement, use: { kind: "inPdf", number: "2.3", page: "iv" } }, { ...placement, id: "waiting", label: null, use: { kind: "waiting" } }];
  model.problems = [{ kind: "missingFile", raw: "missing.png", at: placement.at }];
  render(<FiguresPanel visible />);
  expect(await screen.findByRole("list", { name: "In the PDF" })).toBeTruthy();
  expect(screen.getByRole("list", { name: "Waiting for the next build" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Missing file missing.png in thesis/plans/one.tex line 4" }));
  expect(context.openSource).toHaveBeenCalledWith({ path: placement.at.path, line: 4 });
  fireEvent.click(screen.getByRole("button", { name: "Details for Figure 2.3" }));
  expect(screen.getByRole("list", { name: "Placed in" })).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Go to thesis/plans/one.tex line 4" }));
  expect(context.openSource).toHaveBeenCalledTimes(2);
});
it("holds write controls and keeps unlabelled edits disabled with an explanation", async () => {
  model.agentWorking = true; model.placements[0].label = null;
  render(<FiguresPanel visible />);
  await screen.findByText("The agent is working. You can change figures when it finishes.");
  expect((screen.getByRole("button", { name: "Add figure" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "More for placed.png" }));
  const item = await screen.findByRole("menuitem", { name: "Move into prose…" });
  expect(item.getAttribute("aria-disabled")).toBe("true");
  expect(item.getAttribute("title")).toBe("Give this figure a label in the LaTeX tab first.");
});
it("prefills the caption's LaTeX source and sends one label-based command", async () => {
  vi.mocked(fetch).mockImplementation(async (_url, init) => init?.method === "POST" ? Response.json({ status: "written", subject: "Changed the caption of fig:one.", undo: "f6448cd8-a2c3-4710-9b76-acf243808fe4" }) : Response.json(model));
  render(<FiguresPanel visible />);
  fireEvent.click(await screen.findByRole("button", { name: "More for fig:one" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit caption…" }));
  const caption = await screen.findByRole("textbox", { name: "Caption" });
  expect((caption as HTMLTextAreaElement).value).toBe("A \\textbf{bold} caption.");
  fireEvent.change(caption, { target: { value: "New caption." } }); fireEvent.click(screen.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([, init]) => init?.method === "POST").map(([, init]) => JSON.parse(String(init?.body)))).toEqual([{ type: "caption", label: "fig:one", caption: "New caption." }]));
  await waitFor(() => expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for fig:one" })));
  expect(context.refresh).toHaveBeenCalled();
  expect(context.toast.success).toHaveBeenCalledWith("Changed the caption of fig:one.", expect.objectContaining({ action: expect.objectContaining({ label: "Undo" }) }));
});
it("opens Add figure after a file drop", async () => {
  render(<FiguresPanel visible />); await screen.findByRole("list", { name: "Planned" });
  const file = new File([new Uint8Array([1])], "Dropped Figure.PNG", { type: "image/png" });
  fireEvent.drop(screen.getByLabelText("Figures panel"), { dataTransfer: { files: [file], types: ["Files"] } });
  expect(await screen.findByRole("dialog", { name: "Add figure" })).toBeTruthy();
  expect((screen.getByRole("textbox", { name: "File name" }) as HTMLInputElement).value).toBe("dropped-figure.png");
});
it("reports loading, empty and recoverable error states", async () => {
  model.placements = []; model.files = []; model.unplaced = []; model.wanted = [];
  const view = render(<FiguresPanel visible />);
  expect(screen.getByText("Loading figures…")).toBeTruthy();
  expect(await screen.findByText("No figures yet. Add a figure file to start.")).toBeTruthy(); view.unmount();
  vi.mocked(fetch).mockRejectedValue(new Error("Offline")); render(<FiguresPanel visible />);
  expect(await screen.findByText("Could not read the figures. Trying again.")).toBeTruthy();
});
it("polls only while visible and uses revisions", async () => {
  vi.useFakeTimers(); vi.mocked(fetch).mockImplementation(async () => Response.json(model));
  const view = render(<FiguresPanel visible={false} />);
  await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(fetch).not.toHaveBeenCalled();
  view.rerender(<FiguresPanel visible />); await act(async () => { await vi.advanceTimersByTimeAsync(0); }); expect(fetch).toHaveBeenCalledTimes(1);
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); }); expect(vi.mocked(fetch).mock.calls[1][0]).toBe(`/api/figures?known=${model.revision}`);
  view.rerender(<FiguresPanel visible={false} />); await act(async () => { await vi.advanceTimersByTimeAsync(10_000); }); expect(fetch).toHaveBeenCalledTimes(2);
});
it("polls every second behind and every ten seconds when the document is hidden", async () => {
  vi.useFakeTimers(); model.numbering = { state: "behind", build: "1760000000000-1" as never };
  render(<FiguresPanel visible />); await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); expect(fetch).toHaveBeenCalledTimes(2);
  vi.spyOn(document, "hidden", "get").mockReturnValue(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(1000); }); expect(fetch).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(9999); }); expect(fetch).toHaveBeenCalledTimes(3);
  await act(async () => { await vi.advanceTimersByTimeAsync(1); }); expect(fetch).toHaveBeenCalledTimes(4);
});
it("keeps focus on More when the figure moves to another group", async () => {
  vi.useFakeTimers(); render(<FiguresPanel visible />);
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  screen.getByRole("button", { name: "More for fig:one" }).focus();
  model = { ...model, revision: "b".repeat(64) as FigureLibrary["revision"], placements: [{ ...placement, use: { kind: "waiting" } }] };
  await act(async () => { await vi.advanceTimersByTimeAsync(2000); });
  expect(document.activeElement).toBe(screen.getByRole("button", { name: "More for fig:one" }));
});
it("counts references in words and offers Move and caption edits only where they can work", async () => {
  model.placements = [{ ...placement, refs: [placement.at] }, { ...placement, id: "two", label: "fig:two" as typeof placement.label, captionSource: "\\label{fig:two} Inner.", at: { ...placement.at, path: "thesis/prose/one.tex" as typeof placement.at.path } }];
  render(<FiguresPanel visible />);
  expect(await screen.findByText("1 reference")).toBeTruthy();
  expect(screen.getByText("No reference yet")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "More for fig:two" }));
  const caption = await screen.findByRole("menuitem", { name: "Edit caption…" });
  expect(caption.getAttribute("aria-disabled")).toBe("true");
  expect(caption.getAttribute("title")).toBe("Edit this caption in the LaTeX tab, because its label sits inside the caption.");
  expect(screen.queryByRole("menuitem", { name: "Move into prose…" })).toBeNull();
});
it("keeps the last change's Undo in the panel after the toast has gone", async () => {
  const token = "f6448cd8-a2c3-4710-9b76-acf243808fe4";
  const posts: unknown[] = [];
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    if (init?.method !== "POST") return Response.json(model);
    const command = JSON.parse(String(init.body)) as { type: string };
    posts.push(command);
    return Response.json(command.type === "undo" ? { status: "undone", subject: "Undid the change." } : { status: "written", subject: "Changed the caption of fig:one.", undo: token });
  });
  render(<FiguresPanel visible />);
  fireEvent.click(await screen.findByRole("button", { name: "More for fig:one" }));
  fireEvent.click(await screen.findByRole("menuitem", { name: "Edit caption…" }));
  fireEvent.change(screen.getByRole("textbox", { name: "Caption" }), { target: { value: "New caption." } });
  fireEvent.click(screen.getByRole("button", { name: "Save" }));
  const undo = await screen.findByRole("button", { name: "Undo the last change" });
  expect(screen.getByText("Changed the caption of fig:one.")).toBeTruthy();
  fireEvent.click(undo);
  await waitFor(() => expect(posts.at(-1)).toEqual({ type: "undo", token }));
  await waitFor(() => expect(screen.queryByRole("button", { name: "Undo the last change" })).toBeNull());
});
describe("the panel's Undo for the last change", () => {
  const tokens = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  let posts: { type: string; token?: string }[];
  let undo: "undone" | "refused";
  beforeEach(() => {
    posts = []; undo = "undone";
    vi.mocked(fetch).mockImplementation(async (_url, init) => {
      if (init?.method !== "POST") return Response.json(model);
      const command = JSON.parse(String(init.body)) as { type: string; token?: string };
      posts.push(command);
      if (command.type === "undo") return Response.json(undo === "undone" ? { status: "undone", subject: "Undid the change." } : { status: "refused", message: "This caption changed since it was edited." });
      const written = posts.filter((post) => post.type !== "undo").length;
      return Response.json({ status: "written", subject: `Changed the caption, change ${written}.`, undo: tokens[written - 1] });
    });
  });
  async function editCaption(text: string) {
    fireEvent.click(await screen.findByRole("button", { name: "More for fig:one" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Edit caption…" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Caption" }), { target: { value: text } });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "Edit caption" })).toBeNull());
  }
  it("keeps the button when the Undo is refused", async () => {
    undo = "refused";
    render(<FiguresPanel visible />);
    await editCaption("First caption.");
    fireEvent.click(await screen.findByRole("button", { name: "Undo the last change" }));
    await waitFor(() => expect(posts.at(-1)).toEqual({ type: "undo", token: tokens[0] }));
    await waitFor(() => expect(context.toast.error).toHaveBeenCalledWith("This caption changed since it was edited."));
    expect(screen.getByRole("button", { name: "Undo the last change" })).toBeTruthy();
  });
  it("offers the second change's token after two writes", async () => {
    render(<FiguresPanel visible />);
    await editCaption("First caption.");
    await editCaption("Second caption.");
    expect(screen.getByText("Changed the caption, change 2.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo the last change" }));
    await waitFor(() => expect(posts.at(-1)).toEqual({ type: "undo", token: tokens[1] }));
  });
  it("keeps the second change's Undo after the toast undoes the first change", async () => {
    render(<FiguresPanel visible />);
    await editCaption("First caption.");
    await editCaption("Second caption.");
    const first = vi.mocked(context.toast.success).mock.calls.find(([subject]) => subject === "Changed the caption, change 1.");
    act(() => { (first?.[1] as { action: { onClick(): void } }).action.onClick(); });
    await waitFor(() => expect(posts.at(-1)).toEqual({ type: "undo", token: tokens[0] }));
    await waitFor(() => expect(context.toast.success).toHaveBeenCalledWith("Undid the change."));
    expect(screen.getByText("Changed the caption, change 2.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo the last change" }));
    await waitFor(() => expect(posts.at(-1)).toEqual({ type: "undo", token: tokens[1] }));
  });
});
