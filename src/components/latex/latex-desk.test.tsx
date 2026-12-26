// @vitest-environment jsdom
import "@/test/dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Buffer, Sync } from "@/lib/latex/buffer";
import type { BuildRecord, Diagnostic, SourcePath, Version } from "@/lib/latex/types";
import type { useWorkspace } from "./use-workspace";
import type { CodePaneProps } from "./code-pane";
import type { PdfPaneProps } from "./pdf-pane";

const state = vi.hoisted(() => ({ workspace: null as unknown as ReturnType<typeof useWorkspace>, mobile: false, code: null as CodePaneProps | null, pdf: null as PdfPaneProps | null }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh() {} }) }));
vi.mock("./use-workspace", () => ({ useWorkspace: () => state.workspace }));
vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => state.mobile }));
vi.mock("./code-pane", () => ({ CodePane: (props: CodePaneProps) => { state.code = props; return <div>Source editor</div>; } }));
vi.mock("./pdf-pane", () => ({ PdfPane: (props: PdfPaneProps) => { state.pdf = props; return <div>PDF viewer</div>; } }));
import { LatexDesk } from "./latex-desk";
import { getDeskAgent } from "@/lib/desk-agent";

const path = "thesis/a.tex" as SourcePath;
const at = { path, line: 4 };
const diagnostic = (severity: Diagnostic["severity"], message: string): Diagnostic => ({ severity, message, origin: "latex", file: path, line: 4, context: null });
const record: BuildRecord = { id: "1760000000000-1" as BuildRecord["id"], startedAt: "2026-11-25", durationMs: 20, sources: {}, outcome: { kind: "built", pages: 1, bytes: 100, diagnostics: [], citations: null, floats: null } };

beforeEach(() => {
  state.mobile = false;
  state.code = null;
  const active: Buffer = { path, text: "text", agreed: { text: "text", version: "version" as Version }, editable: true, sync: { kind: "idle" } };
  state.workspace = { run: { working: false }, files: [{ path, role: "main" }], buffers: new Map([[path, active]]), active, build: { last: record, shown: record, running: null, queued: false }, error: null, open: vi.fn(async () => {}), dispatch: vi.fn(), recompile: vi.fn(async () => {}), sync: vi.fn(async () => ({ to: "nothing" as const, reason: "No position." })) };
});

describe("LaTeX toolbar", () => {
  it("offers History and Save copy, protecting unsaved editor text", () => {
    const view = render(<LatexDesk at={at} />);
    expect((screen.getByRole("button", { name: "Save copy" }) as HTMLButtonElement).disabled).toBe(false);
    expect(screen.getByRole("button", { name: "History" })).toBeTruthy();
    state.workspace.active!.text = "draft in the editor";
    view.rerender(<LatexDesk at={at} />);
    expect((screen.getByRole("button", { name: "Save copy" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("opens in section view, locks the picker and keeps the toggle while the desk is open", async () => {
    state.workspace.active!.text = "\\section{First}\\label{sec:first}\ninside\n\\section{Next}";
    const view = render(<LatexDesk at={{ path, line: 1 }} scope={{ label: "sec:first" }} />);
    expect((screen.getByRole("combobox", { name: "Source file" }) as HTMLButtonElement).disabled).toBe(true);
    expect(state.code?.sectionLabel).toBe("sec:first");
    fireEvent.click(screen.getByRole("button", { name: "Show the whole thesis" }));
    expect(state.code?.sectionLabel).toBeNull();
    expect((screen.getByRole("combobox", { name: "Source file" }) as HTMLButtonElement).disabled).toBe(false);
    view.rerender(<LatexDesk at={{ path, line: 2 }} scope={{ label: "sec:first" }} visible={false} />);
    expect(screen.getByRole("button", { name: "Show this section" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Show this section" }));
    await waitFor(() => expect(state.code?.sectionLabel).toBe("sec:first"));
    expect(state.workspace.open).toHaveBeenLastCalledWith(path);
  });
  it("keeps all problems and switches to the whole view before opening an outside line", async () => {
    state.workspace.active!.text = "\\section{First}\\label{sec:first}\ninside\n\\section{Next}\noutside";
    state.workspace.build.last = { ...record, outcome: { kind: "built", pages: 1, bytes: 100, diagnostics: [diagnostic("error", "Outside error")], citations: null, floats: null } };
    render(<LatexDesk at={{ path, line: 1 }} scope={{ label: "sec:first" }} />);
    fireEvent.click(screen.getByRole("button", { name: "1 error" }));
    fireEvent.click(screen.getByRole("button", { name: `${path}:4` }));
    await waitFor(() => expect(state.code?.reveal?.line).toBe(4));
    expect(state.code?.sectionLabel).toBeNull();
    expect(screen.getByRole("button", { name: "Show this section" })).toBeTruthy();
  });
  it("shows a missing-label notice and treats a null scope as a whole file", () => {
    const view = render(<LatexDesk at={at} scope={{ label: "sec:missing" }} />);
    expect(screen.getByText(/label is missing/)).toBeTruthy();
    view.rerender(<LatexDesk at={at} scope={{ label: null }} />);
    expect(screen.queryByText(/label is missing/)).toBeNull();
    expect(screen.queryByRole("button", { name: "Show the whole thesis" })).toBeNull();
  });
  it("finds the subset from both boundary lines again after each shown build", async () => {
    state.workspace.active!.text = "outside\n\\section{First}\\label{sec:first}\ninside\n\\section{Next}";
    state.workspace.build.shown = { ...record, outcome: { kind: "built", pages: 8, bytes: 100, diagnostics: [], citations: null, floats: null } };
    state.workspace.sync = vi.fn<ReturnType<typeof useWorkspace>["sync"]>(async (input) => ({ to: "pdf" as const, boxes: [{ page: input.to === "pdf" && input.line === 3 ? 5 : 4, left: 0, top: 0, width: 1, height: 1 }], stale: false }));
    const view = render(<LatexDesk at={{ path, line: 2 }} scope={{ label: "sec:first" }} />);
    await waitFor(() => expect(state.pdf?.pages).toEqual({ build: record.id, first: 4, last: 5 }));
    expect(state.workspace.sync).toHaveBeenCalledWith({ to: "pdf", build: record.id, path, line: 3, column: 0 });
    const id = "1760000000000-2" as BuildRecord["id"];
    state.workspace.build.shown = { ...state.workspace.build.shown!, id };
    view.rerender(<LatexDesk at={{ path, line: 2 }} scope={{ label: "sec:first" }} />);
    await waitFor(() => expect(state.pdf?.pages?.build).toBe(id));
    expect(state.workspace.sync).toHaveBeenCalledWith({ to: "pdf", build: id, path, line: 2, column: 0 });
    expect(state.workspace.sync).toHaveBeenCalledWith({ to: "pdf", build: id, path, line: 3, column: 0 });
  });
  it("shows the whole PDF with a notice when SyncTeX cannot locate the section", async () => {
    state.workspace.active!.text = "\\section{First}\\label{sec:first}\ninside\n\\section{Next}";
    render(<LatexDesk at={{ path, line: 1 }} scope={{ label: "sec:first" }} />);
    await screen.findByText("This section has no PDF position yet. Showing the whole thesis.");
    expect(state.pdf?.pages).toBeUndefined();
    expect(state.pdf?.finding).toBe(false);
    const agent = getDeskAgent()!;
    expect(agent.snapshot().filter((item) => ["Show the whole thesis", "Show this section"].includes(item.label ?? ""))).toEqual([]);
    fireEvent.click(screen.getByRole("button", { name: "Show the whole thesis" }));
    expect(agent.snapshot().filter((item) => ["Show the whole thesis", "Show this section"].includes(item.label ?? ""))).toEqual([]);
  });
  it("retains the last subset through line changes, rebuilds and a return from whole view", async () => {
    state.workspace.active!.text = "\\section{First}\\label{sec:first}\ninside\n\\section{Next}";
    state.workspace.build.shown = { ...record, outcome: { kind: "built", pages: 8, bytes: 100, diagnostics: [], citations: null, floats: null } };
    state.workspace.sync = vi.fn<ReturnType<typeof useWorkspace>["sync"]>(async () => ({ to: "pdf", boxes: [{ page: 4, left: 0, top: 0, width: 1, height: 1 }], stale: false }));
    const at = { path, line: 1 };
    const view = render(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
    await waitFor(() => expect(state.pdf?.pages?.first).toBe(4));
    const previous = state.pdf!.pages;
    state.workspace.sync = vi.fn<ReturnType<typeof useWorkspace>["sync"]>(() => new Promise(() => {}));
    state.workspace.active!.text = state.workspace.active!.text.replace("inside", "inside\nmore");
    view.rerender(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
    expect(state.pdf?.pages).toEqual(previous);
    expect(state.pdf?.finding).toBe(true);
    state.workspace.build.shown = { ...state.workspace.build.shown!, id: "1760000000000-2" as BuildRecord["id"] };
    view.rerender(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
    expect(state.pdf?.pages).toEqual(previous);
    fireEvent.click(screen.getByRole("button", { name: "Show the whole thesis" }));
    expect(state.pdf?.pages).toBeUndefined();
    fireEvent.click(screen.getByRole("button", { name: "Show this section" }));
    expect(state.pdf?.pages).toEqual(previous);
    expect(state.pdf?.finding).toBe(true);
  });
  it("ignores keystrokes within a line and debounces changed boundary lines", async () => {
    state.workspace.active!.text = "\\section{First}\\label{sec:first}\ninside\n\n% comment\n\\clearpage\n\\section{Next}";
    const at = { path, line: 1 };
    const view = render(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
    await waitFor(() => expect(state.pdf?.finding).toBe(false));
    const sync = state.workspace.sync;
    vi.mocked(sync).mockClear();
    state.workspace.active!.text = state.workspace.active!.text.replace("inside", "inside typed");
    view.rerender(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
    expect(sync).not.toHaveBeenCalled();
    vi.useFakeTimers();
    try {
      state.workspace.active!.text = state.workspace.active!.text.replace("inside", "one\ninside");
      view.rerender(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      state.workspace.active!.text = state.workspace.active!.text.replace("inside", "two\ninside");
      view.rerender(<LatexDesk at={at} scope={{ label: "sec:first" }} />);
      await act(async () => { await vi.advanceTimersByTimeAsync(150); });
      expect(sync).not.toHaveBeenCalled();
      await act(async () => { await vi.advanceTimersByTimeAsync(200); });
      expect(sync).toHaveBeenCalledTimes(2);
      expect(sync).toHaveBeenCalledWith({ to: "pdf", build: record.id, path, line: 4, column: 0 });
      expect(sync).not.toHaveBeenCalledWith(expect.objectContaining({ line: 7 }));
    } finally { vi.useRealTimers(); }
  });
  it.each<[Sync, string]>([[{ kind: "idle" }, "Saved"], [{ kind: "sending", sent: "text" }, "Saving"], [{ kind: "held", sectionId: "intro" }, "Waits for the agent"], [{ kind: "failed", message: "Offline", attempts: 1 }, "Not saved"], [{ kind: "gone" }, "Deleted on disk"]])("shows the %s save state", (sync, label) => {
    state.workspace.active = { ...state.workspace.active!, sync };
    render(<LatexDesk at={at} />);
    expect(screen.getByRole("status").textContent).toBe(label);
  });
  it("keeps conflict resolution with the author and shows an expandable diff preview", () => {
    state.workspace.active = { ...state.workspace.active!, text: "line one\nmine line\nline three", sync: { kind: "conflict", disk: { path, text: "line one\ndisk line\nline three", version: "disk" as Version, editable: true } } };
    render(<LatexDesk at={at} />);
    expect(screen.getByRole("status").textContent).toBe("Changed on disk too");
    expect(screen.getByText("You and the file changed the same lines.")).toBeTruthy();
    expect(screen.queryByLabelText("Conflict comparison")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Compare changes" }));
    const comparison = screen.getByLabelText("Conflict comparison");
    expect(comparison.textContent).toContain("− disk line");
    expect(comparison.textContent).toContain("+ mine line");
    fireEvent.click(screen.getByRole("button", { name: "Keep mine" }));
    fireEvent.click(screen.getByRole("button", { name: "Take the file's" }));
    expect(state.workspace.dispatch).toHaveBeenNthCalledWith(1, path, { type: "resolve", keep: "mine" });
    expect(state.workspace.dispatch).toHaveBeenNthCalledWith(2, path, { type: "resolve", keep: "disk" });
  });
  it("deduplicates blocked build copy across the top alert, Problems panel and PDF pane", () => {
    state.workspace.build = {
      running: null,
      queued: false,
      shown: null,
      last: { ...record, outcome: { kind: "crashed", message: "spawn latexmk ENOENT" } },
    };
    const { container } = render(<LatexDesk at={at} />);
    expect(screen.queryByRole("button", { name: "No problems" })).toBeNull();
    const trigger = screen.getByRole("button", { name: "Build blocked" });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Build blocked: latexmk is not installed");
    expect(alert.textContent).not.toContain("MacTeX or TeX Live");
    expect(state.pdf?.blockedMessage).toBe("Preview unavailable until latexmk is installed. Your LaTeX edits are still saved on disk.");
    expect(state.pdf?.onOpenProblems).toBeTypeOf("function");

    fireEvent.click(trigger);
    const panel = screen.getByLabelText("Build problems");
    expect(panel.textContent).not.toContain("Build blocked: latexmk is not installed");
    expect(container.textContent?.match(/Build blocked: latexmk is not installed/g)).toHaveLength(1);
    expect(panel.textContent).toContain("MacTeX or TeX Live");
    expect(panel.textContent).toContain("PDF is unverified");
    expect(panel.textContent).not.toContain("No problems in the last build");
    const details = panel.querySelector("details");
    expect(details?.open).toBe(false);
    expect(details?.querySelector("summary")?.textContent).toBe("Show process output");
    expect(panel.querySelector("pre")?.textContent).toBe("spawn latexmk ENOENT");
  });
  it("counts errors first, hides zero counts and opens a problem at its source line", async () => {
    state.workspace.build.last = { ...record, outcome: { kind: "failed", diagnostics: [diagnostic("warning", "A warning"), diagnostic("error", "Undefined command")], logTail: "" } };
    const view = render(<LatexDesk at={at} />);
    const count = screen.getByRole("button", { name: "1 error, 1 warning" });
    fireEvent.click(count);
    const list = screen.getByRole("list");
    expect(list.textContent!.indexOf("Undefined command")).toBeLessThan(list.textContent!.indexOf("A warning"));
    fireEvent.click(screen.getAllByRole("button", { name: `${path}:4` })[0]);
    await waitFor(() => expect(state.workspace.open).toHaveBeenCalledWith(path));
    state.workspace.build.last = { ...record, outcome: { kind: "built", pages: 1, bytes: 100, diagnostics: [diagnostic("warning", "A warning")], citations: null, floats: null } };
    view.rerender(<LatexDesk at={at} />);
    expect(screen.getByRole("button", { name: "1 warning" })).toBeTruthy();
    expect(screen.queryByText("0 errors")).toBeNull();
  });
  it("asks for ordinary and fresh builds and shows an active build", async () => {
    state.workspace.build.running = { id: record.id, startedAt: record.startedAt };
    render(<LatexDesk at={at} />);
    fireEvent.click(screen.getByRole("button", { name: "Recompiling…" }));
    expect(state.workspace.recompile).toHaveBeenCalledWith();
    fireEvent.click(screen.getByRole("button", { name: "Recompile options" }));
    fireEvent.click(await screen.findByRole("menuitem", { name: "Recompile from scratch" }));
    expect(state.workspace.recompile).toHaveBeenCalledWith(true);
  });
  it("disables source-to-PDF navigation until a PDF exists", () => {
    state.workspace.build = { last: null, shown: null, queued: false, running: null };
    render(<LatexDesk at={at} />);
    expect((screen.getByRole("button", { name: "Show in PDF" }) as HTMLButtonElement).disabled).toBe(true);
  });
  it("reveals only the first open and explicit requests when the section position changes", async () => {
    const view = render(<LatexDesk at={at} />);
    await waitFor(() => expect(state.code?.reveal?.line).toBe(4));
    expect(state.code?.reveal?.focus).toBe(false);
    const first = state.code?.reveal;
    view.rerender(<LatexDesk at={{ ...at, line: 9 }} />);
    await waitFor(() => expect(state.workspace.open).toHaveBeenCalledTimes(1));
    expect(state.code?.reveal).toBe(first);
    view.rerender(<LatexDesk at={{ ...at, line: 9 }} request={{ ...at, line: 9, sequence: 1 }} />);
    await waitFor(() => expect(state.code?.reveal?.line).toBe(9));
    expect(state.code?.reveal?.focus).toBe(true);
  });
  it("switches picker files without issuing a reveal", async () => {
    const other = "thesis/b.tex" as SourcePath;
    state.workspace.files.push({ path: other, role: "chapter" });
    render(<LatexDesk at={at} />);
    await waitFor(() => expect(state.code?.reveal).not.toBeNull());
    const first = state.code?.reveal;
    fireEvent.click(screen.getByRole("combobox", { name: "Source file" }));
    const option = await screen.findByRole("option", { name: other });
    fireEvent.pointerDown(option, { pointerType: "mouse" });
    fireEvent.click(option);
    await waitFor(() => expect(state.workspace.open).toHaveBeenLastCalledWith(other));
    expect(state.code?.reveal).toBe(first);
  });
  it("switches to the mobile PDF tab for source-to-PDF navigation", () => {
    state.mobile = true;
    render(<LatexDesk at={at} />);
    fireEvent.click(screen.getByRole("button", { name: "Show in PDF" }));
    expect(screen.getByRole("tab", { name: "PDF" }).getAttribute("aria-selected")).toBe("true");
    expect(state.workspace.sync).toHaveBeenCalledWith({ to: "pdf", build: record.id, path, line: 4, column: 0 });
  });
});
