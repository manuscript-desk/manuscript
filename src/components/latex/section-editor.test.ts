import { EditorState, Transaction } from "@codemirror/state";
import { describe, expect, it } from "vitest";
import { external, sectionEditor, sectionField, setSection } from "./section-editor";
import { history, insertNewline, undo } from "@codemirror/commands";

const source = "hidden before\n\\section{First}\\label{sec:first}\nvisible\n\\section{Next}\nhidden after";
const scoped = () => EditorState.create({ doc: source, extensions: sectionEditor }).update({ effects: setSection.of("sec:first") }).state;

describe("section edit boundaries", () => {
  it.each(["subsection", "section"])("retains a typed %s through moves below it, Enter and undo until the scope is reopened", (command) => {
    const text = "outside\n\\subsection{First}\\label{sec:first}\ninside\n\nlast visible\n\\subsection{Next}\noutside";
    let state = EditorState.create({ doc: text, extensions: [sectionEditor, history()] }).update({ effects: setSection.of("sec:first") }).state;
    const dispatch = (transaction: Transaction) => { state = transaction.state; };
    const at = state.doc.line(4).from;
    state = state.update({ selection: { anchor: at } }).state;
    state = state.update({ changes: { from: at, insert: `\\${command}{New}` }, selection: { anchor: at + command.length + 6 }, userEvent: "input.type" }).state;
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 5 });
    for (const event of ["select", "select.pointer"]) {
      const head = state.doc.line(5).from;
      state = state.update({ selection: { anchor: head }, userEvent: event }).state;
      expect(state.selection.main.head).toBe(head);
      expect(state.field(sectionField).range).toMatchObject({ lastLine: 5 });
    }
    expect(insertNewline({ state, dispatch })).toBe(true);
    expect(state.doc.lineAt(state.selection.main.head).number).toBe(6);
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 6 });
    expect(undo({ state, dispatch })).toBe(true);
    expect(state.doc.lineAt(state.selection.main.head).number).toBe(5);
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 5 });
    state = state.update({ selection: { anchor: state.doc.line(3).from } }).state;
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 5 });
    state = state.update({ selection: { anchor: state.doc.length } }).state;
    expect(state.selection.main.head).toBe(state.doc.line(5).to);
    state = state.update({ effects: setSection.of(null) }).state;
    state = state.update({ effects: setSection.of("sec:first") }).state;
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 3 });
  });
  it("resets the retained boundary on an external reload", () => {
    let state = scoped();
    const at = state.doc.line(3).from;
    state = state.update({ changes: { from: at, insert: "\\section{New}\n" }, selection: { anchor: at + 13 } }).state;
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 4 });
    state = state.update({ changes: { from: state.doc.line(4).from, insert: "external " }, annotations: external.of(true) }).state;
    expect(state.field(sectionField).range).toMatchObject({ lastLine: 2 });
  });
  it.each(["input", "undo", "redo"])("rejects a mixed %s transaction as a whole when one change touches hidden text", (event) => {
    const state = scoped();
    const range = state.field(sectionField).range!;
    expect(state.update({ changes: [{ from: 0, to: 3, insert: "bad" }, { from: range.to, insert: "allowed" }], annotations: Transaction.userEvent.of(event) }).newDoc.toString()).toBe(source);
    expect(state.update({ changes: { from: range.from - 1, to: range.from + 3, insert: "bad" } }).newDoc.toString()).toBe(source);
    expect(state.update({ changes: { from: range.to - 3, to: range.to + 1, insert: "bad" } }).newDoc.toString()).toBe(source);
  });
  it.each(["from", "to"] as const)("allows a pure paste exactly at the %s edge", (edge) => {
    const state = scoped();
    const position = state.field(sectionField).range![edge];
    expect(state.update({ changes: { from: position, insert: "pasted" } }).newDoc.toString()).toBe(source.slice(0, position) + "pasted" + source.slice(position));
  });
});
