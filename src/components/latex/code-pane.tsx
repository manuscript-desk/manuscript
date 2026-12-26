"use client";

import { useEffect, useImperativeHandle, useLayoutEffect, useRef, type Ref } from "react";
import { Compartment, EditorState, Transaction, type StateEffect } from "@codemirror/state";
import { drawSelection, EditorView, highlightActiveLine, highlightActiveLineGutter, keymap, lineNumbers } from "@codemirror/view";
import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching } from "@codemirror/language";
import { searchKeymap } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { lintGutter, setDiagnostics } from "@codemirror/lint";
import { minimalChange, type Buffer } from "@/lib/latex/buffer";
import type { Diagnostic, SourceAt, SourcePath } from "@/lib/latex/types";
import { external, sectionEditor, setSection } from "./section-editor";
import { latexTheme } from "./latex-theme";

const editable = new Compartment();

export interface CodePaneHandle { replace: (path: SourcePath, text: string) => void }
export interface CodePaneProps {
  ref?: Ref<CodePaneHandle>;
  buffer: Buffer;
  sectionLabel?: string | null;
  diagnostics: Diagnostic[];
  reveal: (SourceAt & { sequence: number; focus?: boolean }) | null;
  onTyped: (path: SourcePath, text: string) => void;
  onSave: () => void;
  onBuild: () => void;
  onShowPdf: () => void;
  onCursor: (at: { line: number; column: number }) => void;
}

export function CodePane({ ref: editorRef, ...props }: CodePaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const states = useRef(new Map<SourcePath, { state: EditorState; scroll: StateEffect<unknown> }>());
  const currentPath = useRef<SourcePath | null>(null);
  const lastReveal = useRef<number | null>(null);
  const callbacks = useRef(props);
  useLayoutEffect(() => { callbacks.current = props; });

  useImperativeHandle(editorRef, () => ({ replace(path, text) {
    const editor = view.current;
    const saved = states.current.get(path);
    const state = currentPath.current === path ? editor?.state : saved?.state;
    if (!state) return;
    const change = minimalChange(state.doc.toString(), text);
    if (!change) return;
    const transaction = state.update({ changes: change, annotations: [external.of(true), Transaction.addToHistory.of(false)] });
    if (currentPath.current === path) editor!.dispatch(transaction);
    else states.current.set(path, { state: transaction.state, scroll: saved!.scroll.map(transaction.changes)! });
  } }), []);

  useLayoutEffect(() => {
    const editor = new EditorView({ parent: host.current!, state: EditorState.create({ extensions: [EditorState.lineSeparator.of("\n")] }) });
    view.current = editor;
    const savedStates = states.current;
    return () => { editor.destroy(); view.current = null; savedStates.clear(); currentPath.current = null; lastReveal.current = null; };
  }, []);

  useLayoutEffect(() => {
    const editor = view.current!;
    const buffer = props.buffer;
    if (currentPath.current !== buffer.path) {
      if (currentPath.current) states.current.set(currentPath.current, { state: editor.state, scroll: editor.scrollSnapshot() });
      const saved = states.current.get(buffer.path);
      let state = saved?.state;
      if (!state) state = EditorState.create({ doc: buffer.text, extensions: [
        EditorState.lineSeparator.of("\n"),
        lineNumbers(), EditorView.lineWrapping, history(), drawSelection(), bracketMatching(), closeBrackets(), highlightActiveLine(), highlightActiveLineGutter(), lintGutter(),
        latexTheme, sectionEditor,
        EditorView.contentAttributes.of({ "aria-label": "LaTeX source editor" }),
        editable.of([EditorState.readOnly.of(!buffer.editable || buffer.sync.kind === "gone"), EditorView.editable.of(buffer.editable && buffer.sync.kind !== "gone")]),
        keymap.of([
          { key: "Mod-s", run: () => { callbacks.current.onSave(); return true; } },
          { key: "Mod-Enter", run: () => { callbacks.current.onBuild(); return true; } },
          { key: "Mod-j", run: () => { callbacks.current.onShowPdf(); return true; } },
          ...closeBracketsKeymap, ...defaultKeymap, ...historyKeymap, ...searchKeymap,
        ]),
        EditorView.updateListener.of((update) => {
          if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(external))) {
            callbacks.current.onTyped(buffer.path, update.state.doc.toString());
          }
          if (update.selectionSet || update.docChanged) {
            const head = update.state.selection.main.head;
            const line = update.state.doc.lineAt(head);
            callbacks.current.onCursor({ line: line.number, column: head - line.from });
          }
        }),
      ] });
      currentPath.current = buffer.path;
      editor.setState(state);
      if (saved) editor.dispatch({ effects: saved.scroll });
      const line = state.doc.lineAt(state.selection.main.head);
      callbacks.current.onCursor({ line: line.number, column: state.selection.main.head - line.from });
    }
    const change = minimalChange(editor.state.doc.toString(), buffer.text);
    if (change) editor.dispatch({ changes: change, annotations: [external.of(true), Transaction.addToHistory.of(false)] });
    const canEdit = buffer.editable && buffer.sync.kind !== "gone";
    editor.dispatch({ effects: [editable.reconfigure([EditorState.readOnly.of(!canEdit), EditorView.editable.of(canEdit)]), setSection.of(props.sectionLabel ?? null)] });
  }, [props.buffer, props.sectionLabel]);

  useEffect(() => {
    const editor = view.current!;
    editor.dispatch(setDiagnostics(editor.state, props.diagnostics.filter((item) => item.file === props.buffer.path && item.line).map((item) => {
      const line = editor.state.doc.line(Math.min(Math.max(item.line!, 1), editor.state.doc.lines));
      return { from: line.from, to: line.to, severity: item.severity, message: item.message };
    })));
  }, [props.diagnostics, props.buffer.path]);

  useEffect(() => {
    const editor = view.current!;
    if (props.reveal?.path !== props.buffer.path || props.reveal.sequence === lastReveal.current) return;
    lastReveal.current = props.reveal.sequence;
    const line = editor.state.doc.line(Math.min(Math.max(props.reveal.line, 1), editor.state.doc.lines));
    editor.dispatch({ selection: { anchor: line.from }, effects: EditorView.scrollIntoView(line.from, { y: "center" }) });
    if (props.reveal.focus) editor.focus();
    callbacks.current.onCursor({ line: line.number, column: 0 });
  }, [props.reveal, props.buffer.path]);

  return <div className="flex h-full min-h-0 flex-col">
    {(!props.buffer.editable || props.buffer.sync.kind === "gone") && <p className="border-b px-3 py-2 text-xs text-muted-foreground">{props.buffer.sync.kind === "gone" ? "This file was deleted on disk. Your text stays here." : "This file cannot be edited here because of its size or encoding."}</p>}
    <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
  </div>;
}
