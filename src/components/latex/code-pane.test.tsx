// @vitest-environment jsdom
import "@/test/dom";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StrictMode, useEffect, useRef } from "react";
import { EditorView } from "@codemirror/view";
import { describe, expect, it, vi } from "vitest";
import type { Buffer } from "@/lib/latex/buffer";
import type { SourcePath, Version } from "@/lib/latex/types";
import { CodePane, type CodePaneHandle, type CodePaneProps } from "./code-pane";
import { latexSurfaces } from "./latex-theme";
import { useWorkspace } from "./use-workspace";

Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
Range.prototype.getBoundingClientRect = () => new DOMRect();
const path = "thesis/a.tex" as SourcePath;
const buffer = (path: SourcePath, text: string): Buffer => ({ path, text, agreed: { text, version: "base" as Version }, editable: true, sync: { kind: "idle" } });
function props(): CodePaneProps {
  return { buffer: buffer(path, "first\nsecond"), diagnostics: [], reveal: null, onTyped: vi.fn(), onSave: vi.fn(), onBuild: vi.fn(), onShowPdf: vi.fn(), onCursor: vi.fn() };
}

describe("CodeMirror binding", () => {
  it("hides other sections while typing and undoing against the whole document", () => {
    const input = props();
    const text = "outside\n\\section{First}\\label{sec:first}\ninside\n\\section{Next}\noutside";
    const view = render(<CodePane {...input} buffer={buffer(path, text)} sectionLabel="sec:first" />);
    const editor = screen.getByLabelText("LaTeX source editor");
    expect(editor.textContent).toBe("\\section{First}\\label{sec:first}inside");
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 2, column: 0 });
    expect(document.querySelector(".cm-activeLine")?.textContent).toBe("\\section{First}\\label{sec:first}");
    fireEvent.keyDown(editor, { key: "Backspace", code: "Backspace" });
    expect(input.onTyped).not.toHaveBeenCalled();
    fireEvent.paste(editor, { clipboardData: { getData: () => "mine ", files: [] } });
    expect(input.onTyped).toHaveBeenLastCalledWith(path, text.replace("\\section{First}", "mine \\section{First}"));
    fireEvent.keyDown(editor, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(input.onTyped).toHaveBeenLastCalledWith(path, text);
    view.rerender(<CodePane {...input} buffer={buffer(path, text)} sectionLabel={null} />);
    expect(editor.textContent).toBe("outside\\section{First}\\label{sec:first}inside\\section{Next}outside");
  });
  it("keeps select-all and search inside the section, including replace-all", async () => {
    const input = props();
    const text = "needle outside\n\\section{First}\\label{sec:first}\nneedle inside\n\\section{Next}\nneedle outside";
    render(<CodePane {...input} buffer={buffer(path, text)} sectionLabel="sec:first" />);
    const editor = screen.getByLabelText("LaTeX source editor");
    fireEvent.keyDown(editor, { key: "f", code: "KeyF", ctrlKey: true });
    const search = await screen.findByPlaceholderText("Find");
    fireEvent.change(search, { target: { value: "needle" } });
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 3, column: 6 });
    fireEvent.click(screen.getByRole("button", { name: "next" }));
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 3, column: 6 });
    fireEvent.change(screen.getByPlaceholderText("Replace"), { target: { value: "thread" } });
    fireEvent.click(screen.getByRole("button", { name: "replace all" }));
    expect(input.onTyped).toHaveBeenLastCalledWith(path, text.replace("needle inside", "thread inside"));
    fireEvent.keyDown(editor, { key: "a", code: "KeyA", ctrlKey: true });
    const view = EditorView.findFromDOM(editor)!;
    act(() => view.dispatch({ ...view.state.replaceSelection("replacement"), userEvent: "input.type" }));
    expect(input.onTyped).toHaveBeenLastCalledWith(path, "needle outside\nreplacement\n\\section{Next}\nneedle outside");
  });
  it("recomputes hidden lines immediately when a heading arrives through an external edit", () => {
    const input = props();
    const text = "\\section{First}\\label{sec:first}\ninside\n";
    const view = render(<CodePane {...input} buffer={buffer(path, text)} sectionLabel="sec:first" />);
    view.rerender(<CodePane {...input} buffer={buffer(path, text + "\\section{Next}\nhidden")} sectionLabel="sec:first" />);
    expect(screen.getByLabelText("LaTeX source editor").textContent).toBe("\\section{First}\\label{sec:first}inside");
    expect(input.onTyped).not.toHaveBeenCalled();
  });
  it.each(["ArrowUp", "ArrowDown"])("keeps %s inside the section at both edges", (key) => {
    const input = props();
    const text = "outside\n\\subsection{First}\\label{sec:first}\ninside\n\\subsection{Next}\noutside";
    render(<CodePane {...input} buffer={buffer(path, text)} sectionLabel="sec:first" />);
    const content = screen.getByLabelText("LaTeX source editor");
    const editor = EditorView.findFromDOM(content)!;
    for (const line of [2, 3]) {
      act(() => editor.dispatch({ selection: { anchor: editor.state.doc.line(line).from } }));
      const before = editor.state.doc.toString();
      fireEvent.keyDown(content, { key, code: key, altKey: true });
      if (line === 2 && key === "ArrowUp" || line === 3 && key === "ArrowDown") expect(editor.state.doc.toString()).toBe(before);
      else {
        expect(editor.state.doc.toString()).toBe("outside\ninside\n\\subsection{First}\\label{sec:first}\n\\subsection{Next}\noutside");
        fireEvent.keyDown(content, { key: "z", code: "KeyZ", ctrlKey: true });
      }
    }
  });
  it.each(["subsection", "section"])("keeps a new %s and the selection head visible while typing", (command) => {
    const input = props();
    const text = "outside\n\\subsection{First}\\label{sec:first}\ninside\n\nlast visible\n\\subsection{Next}\noutside";
    render(<StrictMode><CodePane {...input} buffer={buffer(path, text)} sectionLabel="sec:first" reveal={{ path, line: 4, sequence: 1 }} /></StrictMode>);
    const content = screen.getByLabelText("LaTeX source editor");
    const editor = EditorView.findFromDOM(content)!;
    fireEvent.paste(content, { clipboardData: { getData: () => `\\${command}{`, files: [] } });
    expect(content.textContent).toContain(`\\${command}{`);
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 4, column: command.length + 2 });
    fireEvent.paste(content, { clipboardData: { getData: () => "New}", files: [] } });
    expect(content.textContent).toContain(`\\${command}{New}`);
    expect(editor.state.doc.toString()).toBe(text.replace("\n\n", `\n\\${command}{New}\n`));
    fireEvent.keyDown(content, { key: "ArrowDown", code: "ArrowDown" });
    expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(5);
    act(() => editor.dispatch({ selection: { anchor: editor.state.doc.line(5).to }, userEvent: "select.pointer" }));
    fireEvent.keyDown(content, { key: "Enter", code: "Enter" });
    expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(6);
    expect(content.textContent).toContain(`\\${command}{New}`);
    fireEvent.keyDown(content, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(editor.state.doc.lineAt(editor.state.selection.main.head).number).toBe(5);
    expect(content.textContent).toContain(`\\${command}{New}`);
    act(() => editor.dispatch({ selection: { anchor: editor.state.doc.line(3).from } }));
    expect(content.textContent).toContain(`\\${command}{New}`);
  });
  it("renders styled headings and distinct command, math, number and comment tokens", () => {
    render(<CodePane {...props()} buffer={buffer(path, "\\section{A}% c\n\\begin{x}\n$a$\n3")} />);
    const heading = document.querySelector<HTMLElement>(".cm-latex-heading")!;
    expect(heading.textContent).toBe("\\section{A}% c");
    expect(getComputedStyle(heading).fontWeight).toBe("650");
    const tokens = ["\\begin", "a", "3", "% c"].map((text) => [...document.querySelectorAll(".cm-content span")].find((span) => span.textContent === text)!);
    expect(tokens.every(Boolean)).toBe(true);
    expect(new Set(tokens.map((token) => token.className)).size).toBe(4);
  });
  it.each(["light", "dark"] as const)("uses its selection background even while focused in %s mode", (mode) => {
    document.documentElement.classList.toggle("dark", mode === "dark");
    document.documentElement.style.setProperty("--muted", mode === "light" ? "#f4f4f5" : "#191919");
    render(<CodePane {...props()} />);
    const content = screen.getByLabelText("LaTeX source editor");
    const editor = EditorView.findFromDOM(content)!;
    act(() => { editor.focus(); editor.dispatch({ selection: { anchor: 0, head: 3 } }); });
    const selection = document.createElement("div");
    selection.className = "cm-selectionBackground";
    document.querySelector(".cm-selectionLayer")!.append(selection);
    const rgb = (hex: string) => `rgb(${hex.slice(1).match(/../g)!.map((value) => parseInt(value, 16)).join(", ")})`;
    expect(getComputedStyle(selection).backgroundColor).toBe(rgb(latexSurfaces[mode].selection));
    expect(getComputedStyle(editor.dom).getPropertyValue("--latex-selection")).toBe(latexSurfaces[mode].selection);
    const active = getComputedStyle(document.querySelector(".cm-activeLine")!).backgroundColor;
    expect(active).toMatch(/^rgba\(/);
    expect(Number(active.match(/, ([\d.]+)\)$/)![1])).toBeLessThan(1);
    expect(document.querySelector(".cm-activeLineGutter")).not.toBeNull();
    expect(getComputedStyle(document.querySelector(".cm-activeLineGutter")!).color).toBe(rgb(latexSurfaces[mode].gutter));
    document.documentElement.classList.remove("dark");
    document.documentElement.style.removeProperty("--muted");
  });
  it("types against fetched text in the same tick before React renders the buffer", async () => {
    const fetcher = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => Response.json(String(url).includes("/file?")
      ? { path, text: "base", version: "base", editable: true }
      : String(url).includes("/status") ? { versions: { [path]: "base" }, run: { working: false }, build: { running: null, queued: false, last: null, shown: null } }
        : { files: [] }));
    let workspace!: ReturnType<typeof useWorkspace>;
    function BoundEditor() {
      const ref = useRef<CodePaneHandle>(null);
      workspace = useWorkspace(true, (path, text) => ref.current?.replace(path, text));
      useEffect(() => { void workspace.open(path); }, []);
      return workspace.active && <CodePane {...props()} ref={ref} buffer={workspace.active} onTyped={(path, text) => workspace.dispatch(path, { type: "typed", text })} />;
    }
    const view = render(<BoundEditor />);
    const editor = await screen.findByLabelText("LaTeX source editor");
    act(() => {
      workspace.dispatch(path, { type: "fetched", disk: { path, text: "external", version: "external" as Version, editable: true } });
      fireEvent.paste(editor, { clipboardData: { getData: () => "mine", files: [] } });
    });
    await waitFor(() => expect(workspace.active?.text).toBe("mineexternal"));
    expect(editor.textContent).toBe("mineexternal");
    view.unmount();
    fetcher.mockRestore();
  });
  it.each(["\r\n", "\r"])("round-trips %j endings after a keystroke and a file switch", (ending) => {
    const input = props();
    const source = buffer(path, `first${ending}second${ending}`);
    const view = render(<CodePane {...input} buffer={source} />);
    fireEvent.paste(screen.getByLabelText("LaTeX source editor"), { clipboardData: { getData: () => "mine", files: [] } });
    expect(input.onTyped).toHaveBeenLastCalledWith(path, `minefirst${ending}second${ending}`);
    view.rerender(<CodePane {...input} buffer={buffer("thesis/b.tex" as SourcePath, "other")} />);
    view.rerender(<CodePane {...input} buffer={{ ...source, text: `minefirst${ending}second${ending}` }} />);
    fireEvent.keyDown(screen.getByLabelText("LaTeX source editor"), { key: "z", code: "KeyZ", ctrlKey: true });
    expect(input.onTyped).toHaveBeenLastCalledWith(path, source.text);
  });
  it("does not repeat a reveal when returning to a file and preserves its cursor", () => {
    const input = props();
    const reveal = { path, line: 2, sequence: 1 };
    const view = render(<CodePane {...input} reveal={reveal} />);
    const editor = screen.getByLabelText("LaTeX source editor");
    fireEvent.keyDown(editor, { key: "ArrowRight", code: "ArrowRight" });
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 2, column: 1 });
    view.rerender(<CodePane {...input} reveal={reveal} buffer={buffer("thesis/b.tex" as SourcePath, "other")} />);
    view.rerender(<CodePane {...input} reveal={reveal} />);
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 2, column: 1 });
  });
  it("keeps a reveal that arrives with the first mount under StrictMode, as next dev renders it", () => {
    const input = props();
    render(<StrictMode><CodePane {...input} reveal={{ path, line: 2, sequence: 1, focus: false }} /></StrictMode>);
    expect(document.querySelector(".cm-activeLine")?.textContent).toBe("second");
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 2, column: 0 });
  });
  it("reveals an initial line without taking focus from another control", () => {
    const input = props();
    const view = render(<><button>Author control</button><CodePane {...input} /></>);
    screen.getByRole("button", { name: "Author control" }).focus();
    view.rerender(<><button>Author control</button><CodePane {...input} reveal={{ path, line: 2, sequence: 1, focus: false }} /></>);
    expect(document.activeElement).toBe(screen.getByRole("button", { name: "Author control" }));
  });
  it("applies external text without echoing an author edit and keeps the editor mounted", () => {
    const input = props();
    const rendered = render(<CodePane {...input} />);
    const editor = screen.getByLabelText("LaTeX source editor");
    rendered.rerender(<CodePane {...input} buffer={{ ...input.buffer, text: "first\nchanged" }} />);
    expect(screen.getByLabelText("LaTeX source editor")).toBe(editor);
    expect(editor.textContent).toBe("firstchanged");
    expect(input.onTyped).not.toHaveBeenCalled();
  });
  it("keeps undo history per file and reports actual pasted text", () => {
    const input = props();
    const rendered = render(<CodePane {...input} />);
    const editor = screen.getByLabelText("LaTeX source editor");
    fireEvent.paste(editor, { clipboardData: { getData: () => "mine", files: [] } });
    expect(input.onTyped).toHaveBeenCalledWith(path, "minefirst\nsecond");
    const edited = { ...input.buffer, text: "minefirst\nsecond" };
    rendered.rerender(<CodePane {...input} buffer={buffer("thesis/b.tex" as SourcePath, "other")} />);
    expect(editor.textContent).toBe("other");
    rendered.rerender(<CodePane {...input} buffer={edited} />);
    fireEvent.keyDown(editor, { key: "z", code: "KeyZ", ctrlKey: true });
    expect(editor.textContent).toBe("firstsecond");
    expect(input.onTyped).toHaveBeenLastCalledWith(path, "first\nsecond");
  });
  it("runs save, build and forward navigation shortcuts", () => {
    const input = props();
    render(<CodePane {...input} />);
    const editor = screen.getByLabelText("LaTeX source editor");
    fireEvent.keyDown(editor, { key: "s", code: "KeyS", ctrlKey: true });
    fireEvent.keyDown(editor, { key: "Enter", code: "Enter", ctrlKey: true });
    fireEvent.keyDown(editor, { key: "j", code: "KeyJ", ctrlKey: true });
    expect(input.onSave).toHaveBeenCalledTimes(1);
    expect(input.onBuild).toHaveBeenCalledTimes(1);
    expect(input.onShowPdf).toHaveBeenCalledTimes(1);
  });
  it("reveals a requested line and underlines both errors and warnings in the open file", () => {
    const input = props();
    render(<CodePane {...input} reveal={{ path, line: 2, sequence: 1 }} diagnostics={[
      { file: path, line: 2, severity: "error", origin: "latex", message: "Undefined command", context: null },
      { file: path, line: 1, severity: "warning", origin: "latex", message: "Citation missing", context: null },
    ]} />);
    expect(input.onCursor).toHaveBeenLastCalledWith({ line: 2, column: 0 });
    expect(document.querySelectorAll(".cm-lintRange-error")).toHaveLength(1);
    expect(document.querySelectorAll(".cm-lintRange-warning")).toHaveLength(1);
  });
  it.each([false, true])("makes an unavailable source read-only, deleted=%s", (deleted) => {
    const input = props();
    const source: Buffer = { ...input.buffer, editable: deleted, sync: deleted ? { kind: "gone" } : { kind: "idle" } };
    render(<CodePane {...input} buffer={source} />);
    expect(screen.getByLabelText("LaTeX source editor").getAttribute("contenteditable")).toBe("false");
    expect(screen.getByText(deleted ? /deleted on disk/ : /size or encoding/)).toBeTruthy();
  });
});
