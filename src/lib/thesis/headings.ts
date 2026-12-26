import type { Chapter, Section, Thesis } from "../types";
import { searchFold } from "./latex";

export interface HeadingChoice {
  id: string; title: string; label: string | null; depth: 0 | 1 | 2 | 3; trail: string[];
}

export function headingNodes(thesis: Thesis) {
  const result: { choice: HeadingChoice; node: Chapter | Section }[] = [];
  const visit = (node: Chapter | Section, trail: string[]) => {
    const { title } = node;
    result.push({ choice: { id: node.id, label: node.label, title, depth: "level" in node ? node.level : 0, trail }, node });
    for (const child of "sections" in node ? node.sections : node.children) visit(child, [...trail, title]);
  };
  thesis.chapters.forEach((chapter) => visit(chapter, []));
  return result;
}

export function filterSectionIndex(index: readonly HeadingChoice[], query: string, tagged: readonly HeadingChoice[] = []) {
  const terms = searchFold(query).replace(/\p{M}/gu, "").trim().split(/\s+/u);
  return index.filter((entry) => {
    const text = searchFold([entry.title, ...entry.trail, entry.id, entry.label].join(" ")).replace(/\p{M}/gu, "");
    return !tagged.some(({ id }) => id === entry.id) && terms.every((term) => text.includes(term));
  });
}
