import { Annotation, EditorSelection, EditorState, RangeSet, StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView, GutterMarker, gutterLineClass, type DecorationSet } from "@codemirror/view";
import { search, SearchQuery, setSearchQuery } from "@codemirror/search";
import { sectionRange, type SectionRange } from "./section-range";

export const external = Annotation.define<boolean>();
export const setSection = StateEffect.define<string | null>();

interface SectionView {
  label: string | null;
  range: SectionRange | null;
  hidden: DecorationSet;
  boundaries: RangeSet<GutterMarker>;
}

const boundary = new class extends GutterMarker { elementClass = "cm-scope-boundary"; }();

function sectionView(state: EditorState, label: string | null, retainedEnd?: number): SectionView {
  let range = sectionRange(state.doc, label);
  if (range && retainedEnd !== undefined && retainedEnd > range.to) {
    const end = state.doc.lineAt(retainedEnd);
    range = { ...range, to: end.to, lastLine: end.number };
  }
  const hidden = [];
  const boundaries = [];
  for (const position of range ? [range.from ? range.from - 1 : -1, range.to + 1 < state.doc.length ? range.to + 1 : -1] : []) {
    if (position < 0) continue;
    const from = state.doc.lineAt(position).from;
    hidden.push(Decoration.line({ class: "cm-scope-boundary" }).range(from));
    boundaries.push(boundary.range(from));
  }
  if (range && range.from > 1) hidden.push(Decoration.replace({ block: true, inclusiveStart: true, inclusiveEnd: false }).range(0, range.from - 1));
  if (range && range.to + 1 < state.doc.length) hidden.push(Decoration.replace({ block: true, inclusiveStart: false, inclusiveEnd: true }).range(range.to + 1, state.doc.length));
  return { label, range, hidden: Decoration.set(hidden, true), boundaries: RangeSet.of(boundaries) };
}

export const sectionField = StateField.define<SectionView>({
  create: (state) => sectionView(state, null),
  update(value, transaction) {
    const effect = transaction.effects.find((effect) => effect.is(setSection));
    const label = effect ? effect.value : value.label;
    if (!transaction.docChanged && !transaction.selection && label === value.label) return value;
    const retainedEnd = label === value.label && !transaction.annotation(external) && value.range
      ? transaction.changes.mapPos(value.range.to, 1) : undefined;
    return sectionView(transaction.state, label, retainedEnd);
  },
  provide: (field) => [
    EditorView.decorations.from(field, (value) => value.hidden),
    EditorView.atomicRanges.of((view) => view.state.field(field).hidden),
    gutterLineClass.from(field, (value) => value.boundaries),
  ],
});

const searchInsideSection = (_match: string, state: EditorState, from: number, to: number) => {
  const range = state.field(sectionField).range;
  return !range || from >= range.from && to <= range.to;
};

export const sectionEditor = [
  EditorView.baseTheme({ ".cm-scope-boundary": { height: "0", lineHeight: "0", padding: "0", fontSize: "0", overflow: "hidden" } }),
  sectionField,
  search(),
  EditorState.transactionExtender.of((transaction) => {
    const query = transaction.effects.find((effect) => effect.is(setSearchQuery))?.value;
    return query && query.test !== searchInsideSection ? { effects: setSearchQuery.of(new SearchQuery({ ...query, test: searchInsideSection })) } : null;
  }),
  EditorState.changeFilter.of((transaction) => {
    const range = transaction.startState.field(sectionField).range;
    if (!range || transaction.annotation(external)) return true;
    let inside = true;
    transaction.changes.iterChangedRanges((from, to) => {
      if (from < range.from || to > range.to) inside = false;
    });
    return inside;
  }),
  EditorState.transactionFilter.of((transaction) => {
    const range = transaction.state.field(sectionField).range;
    if (!range) return transaction;
    const clamp = (position: number) => Math.max(range.from, Math.min(position, range.to));
    const selection = EditorSelection.create(transaction.newSelection.ranges.map((item) => EditorSelection.range(clamp(item.anchor), clamp(item.head))), transaction.newSelection.mainIndex);
    return selection.eq(transaction.newSelection) ? transaction : [transaction, { selection, sequential: true }];
  }),
];
