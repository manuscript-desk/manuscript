import { latexToText } from "@/lib/thesis/latex";
import type { SourceText } from "@/lib/latex/types";
import type { PlanItem, ProseBlock } from "@/lib/types";
import type { CiteTarget, LineAnchor } from "@/lib/bibliography/types";

export interface CiteUnit {
  title: string;
  file: string;
  proseLocation?: { file: string } | null;
  items: PlanItem[];
  prose: ProseBlock[];
  children: CiteUnit[];
}

export function targetId(anchor: LineAnchor): string { return `${anchor.path}:${anchor.line}`; }

export function proseTargets(path: string, block: ProseBlock, sources: SourceText[], heading: string): CiteTarget[] {
  const source = sources.find((source) => source.path === path && source.editable);
  if (!source) return [];
  const lines = source.text.split("\n");
  const candidates = lines.slice(block.line - 1, block.endLine).map((text, index) => ({ text, line: block.line + index })).filter((line) => latexToText(line.text));
  if (!candidates.length) return [];
  if (latexToText(candidates.map((line) => line.text).join(" ")) !== block.text) {
    const last = candidates.at(-1)!;
    return [{ kind: "sentence", anchor: { path: source.path, ...last }, text: block.text, heading }];
  }
  return candidates.map((line) => ({ kind: "sentence", anchor: { path: source.path, ...line }, text: latexToText(line.text), heading }));
}

export function itemTarget(path: string, item: PlanItem, sources: SourceText[], heading: string): CiteTarget | null {
  const source = sources.find((source) => source.path === path && source.editable);
  if (!source) return null;
  const lines = source.text.split("\n");
  let line = item.endLine;
  while (line >= item.line && !lines[line - 1]?.trim()) line--;
  if (line < item.line) return null;
  return { kind: "item", anchor: { path: source.path, line, text: lines[line - 1] }, text: item.text, heading };
}

export function citeTargets(unit: CiteUnit, sources: SourceText[]): CiteTarget[] {
  const own = [...unit.prose.flatMap((block) => proseTargets(unit.proseLocation?.file ?? unit.file, block, sources, unit.title)),
    ...unit.items.flatMap((item) => { const target = itemTarget(unit.file, item, sources, unit.title); return target ? [target] : []; })];
  return [...own, ...unit.children.flatMap((child) => citeTargets({ ...child, prose: [] }, sources))];
}
