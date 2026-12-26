import type { Chapter, Counts, Section, Thesis } from "@/lib/types";

export type SectionState = "empty" | "planned" | "drafting" | "written";

export const stateLabel: Record<SectionState, string> = {
  empty: "Empty",
  planned: "Planned",
  drafting: "In draft",
  written: "Written",
};

export function sectionState(counts: Counts): SectionState {
  const planned = counts.have + counts.todo + counts.figure + counts.note > 0;
  if (counts.words >= 120 && counts.todo === 0) return "written";
  if (counts.words > 0) return "drafting";
  return planned ? "planned" : "empty";
}

export interface OutlineSection {
  id: string;
  title: string;
  label?: string | null;
  level: number;
  state: SectionState;
  todo: number;
  words: number;
}

export interface OutlineChapter {
  id: string;
  title: string;
  label?: string | null;
  state: SectionState;
  todo: number;
  words: number;
  sections: OutlineSection[];
}

export function walk(sections: Section[], depth = 3): Section[] {
  return sections.flatMap((s) => (s.level <= depth ? [s, ...walk(s.children, depth)] : []));
}

export function outline(thesis: Thesis, render: (tex: string) => string): OutlineChapter[] {
  return thesis.chapters.map((chapter: Chapter) => ({
    id: chapter.id, label: chapter.label,
    title: render(chapter.title),
    state: sectionState(chapter.counts),
    todo: chapter.counts.todo,
    words: chapter.counts.words,
    sections: walk(chapter.sections).map((s) => ({
      id: s.id, label: s.label,
      title: render(s.title),
      level: s.level,
      state: sectionState(s.counts),
      todo: s.counts.todo,
      words: s.counts.words,
    })),
  }));
}

export function plural(n: number, one: string, many = `${one}s`): string {
  return `${n.toLocaleString("en-GB")} ${n === 1 ? one : many}`;
}

export function summary(chapters: OutlineChapter[]): string {
  const sections = chapters.flatMap((c) => c.sections.filter((s) => s.level === 1));
  const written = sections.filter((s) => s.state === "written").length;
  const drafting = sections.filter((s) => s.state === "drafting").length;
  const todo = chapters.reduce((n, c) => n + c.todo, 0);
  const words = chapters.reduce((n, c) => n + c.words, 0);
  const progress =
    written + drafting === 0
      ? "Nothing is written yet"
      : `${plural(written, "section")} written and ${drafting} in draft`;
  const prose = words > 0 ? `, ${plural(words, "word")} of prose` : "";
  return `${plural(chapters.length, "chapter")} and ${plural(sections.length, "section")}. ${progress}${prose}. ${plural(todo, "to-do")} still open.`;
}
