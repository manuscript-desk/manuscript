import { StateField, type Range } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";
import { HighlightStyle, StreamLanguage, syntaxHighlighting } from "@codemirror/language";
import { stex } from "@codemirror/legacy-modes/mode/stex";
import { tags } from "@lezer/highlight";
import { headingLevel, uncomment } from "./section-range";

export const latexPalette = {
  light: { command: "#2447e8", argument: "#0f6b4e", brace: "#7e22ce", math: "#a21caf", number: "#9a5200", comment: "#545963" },
  dark: { command: "#8eb0ff", argument: "#6ee7b7", brace: "#c084fc", math: "#e9a1ee", number: "#fcd34d", comment: "#9ea8bc" },
};

export const latexSurfaces = {
  light: { selection: "#eef2ff", active: "#00000008", gutter: "#545963" },
  dark: { selection: "#1b2642", active: "#ffffff0a", gutter: "#9ea8bc" },
};

const theme = EditorView.theme({
  "&": { height: "100%", color: "var(--e2-ink)", backgroundColor: "var(--e2-page)", fontSize: "0.75rem", ...variables({ ...latexPalette.light, ...latexSurfaces.light }) },
  ".dark &": variables({ ...latexPalette.dark, ...latexSurfaces.dark }),
  ".cm-scroller": { fontFamily: "var(--e2-font-mono)", fontVariantNumeric: "tabular-nums", lineHeight: "1.55" },
  ".cm-content": { padding: "12px 0" },
  ".cm-gutters": { backgroundColor: "var(--e2-page)", color: "var(--latex-gutter)", borderColor: "var(--e2-hairline)" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "var(--latex-active)" },
  "&.cm-editor.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "var(--latex-selection)" },
  ".cm-cursor": { borderLeftColor: "var(--e2-ink)" },
  ".cm-tooltip, .cm-panels": { backgroundColor: "var(--e2-surface-raised)", color: "var(--e2-ink)", borderColor: "var(--e2-border-control)" },
  ".cm-latex-heading": { fontWeight: "650", fontSize: "1.08em" },
  ".cm-latex-heading span": { fontWeight: "inherit" },
  ".cm-latex-argument": { color: "var(--latex-argument)" },
});

function variables(palette: Record<string, string>) {
  return Object.fromEntries(Object.entries(palette).map(([name, value]) => [`--latex-${name}`, value]));
}

const highlighting = HighlightStyle.define([
  { tag: tags.comment, color: "var(--latex-comment)", fontStyle: "italic" },
  { tag: [tags.tagName, tags.keyword], color: "var(--latex-command)", fontWeight: "500" },
  { tag: [tags.atom, tags.string], color: "var(--latex-argument)" },
  { tag: [tags.bracket, tags.punctuation], color: "var(--latex-brace)" },
  { tag: tags.special(tags.variableName), color: "var(--latex-math)" },
  { tag: tags.number, color: "var(--latex-number)" },
]);

const structure = StateField.define({
  create: (state) => decorate(state.doc.toString()),
  update: (value, transaction) => transaction.docChanged ? decorate(transaction.newDoc.toString()) : value,
  provide: (field) => EditorView.decorations.from(field),
});

function decorate(source: string) {
  const marks: Range<Decoration>[] = [];
  let from = 0;
  for (const line of source.split("\n")) {
    const text = uncomment(line);
    if (headingLevel(text) !== null) marks.push(Decoration.line({ class: "cm-latex-heading" }).range(from));
    for (const match of text.matchAll(/(?<!\\)\{([^{}\\$]*)\}/g)) {
      if (match[1]) marks.push(Decoration.mark({ class: "cm-latex-argument" }).range(from + match.index + 1, from + match.index + match[0].length - 1));
    }
    from += line.length + 1;
  }
  return Decoration.set(marks, true);
}

export const latexTheme = [
  StreamLanguage.define({ ...stex, token(stream, state) {
    const style = stex.token(stream, state);
    return style === "atom" && /^\d/.test(stream.current()) ? "number" : style;
  } }),
  syntaxHighlighting(highlighting), theme, structure,
];
