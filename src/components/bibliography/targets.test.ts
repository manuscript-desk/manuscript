import { expect, it } from "vitest";
import type { SourceText } from "@/lib/latex/types";
import type { PlanItem } from "@/lib/types";
import { citeTargets, proseTargets } from "./targets";

const sources = [
  { path: "thesis/plans/a.tex", text: "\\item \\textbf{Have:} A plan.\nA continuation.\n\n", editable: true },
  { path: "thesis/prose/a.tex", text: "A sentence.\nAnother sentence.\n", editable: true },
] as SourceText[];
const item: PlanItem = { id: "a", kind: "have", label: "Have", text: "A plan. A continuation.", line: 1, endLine: 3, depth: 0, inlineTodos: 0 };

it("gives each sentence its own prose path and anchors a plan on its last non-blank line", () => {
  const unit = { title: "Background", file: sources[0].path, proseLocation: { file: sources[1].path }, prose: [{ line: 1, endLine: 2, text: "A sentence. Another sentence.", words: 4 }], items: [item], children: [] };
  expect(citeTargets(unit, sources).map((target) => target.anchor)).toEqual([
    { path: sources[1].path, line: 1, text: "A sentence." }, { path: sources[1].path, line: 2, text: "Another sentence." },
    { path: sources[0].path, line: 2, text: "A continuation." },
  ]);
});

it("keeps a differently rendered block together with one target on its last source line", () => {
  expect(proseTargets(sources[1].path, { line: 1, endLine: 2, text: "Different rendered text.", words: 3 }, sources, "Background")).toEqual([
    { kind: "sentence", anchor: { path: sources[1].path, line: 2, text: "Another sentence." }, text: "Different rendered text.", heading: "Background" },
  ]);
});

it("offers the rendered child plan but excludes child prose from this desk's picker", () => {
  const child = { title: "Child section", file: sources[0].path, items: [item], prose: [{ line: 1, endLine: 1, text: "Child prose belongs to another section.", words: 6 }], children: [] };
  const unit = { title: "Chapter", file: sources[0].path, items: [], prose: [], children: [child] };
  expect(citeTargets(unit, sources).map((target) => [target.kind, target.text, target.anchor.path])).toEqual([["item", "A plan. A continuation.", sources[0].path]]);
});
