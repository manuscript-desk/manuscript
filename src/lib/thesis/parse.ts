import type { Chapter, Counts, ItemKind, PlanItem, ProseBlock, Section } from "../types";
import { latexToText, stripCommentsForParsing } from "./latex";

const HEADING = /^\s*\\(chapter|section|subsection|subsubsection)\*?\s*(?:\[[^\]]*\])?\s*\{/;
const LEVELS = { chapter: 0, section: 1, subsection: 2, subsubsection: 3 } as const;
const LIST_ENVS = new Set(["itemize", "enumerate", "description"]);
const TOKEN = /(\\item(?![a-zA-Z])|\\begin\{[^}]*\}|\\end\{[^}]*\})/;
const LABEL = /^\\textbf\{\s*([^}]*?)\s*:\s*\}|^\\textbf\{\s*([^}]*?)\s*\}\s*:/;
const NON_PROSE_COMMAND = /\\(?:label|clearpage|newpage|FloatBarrier|noindent|input|include)(?:\{[^}]*\})?/g;

export function emptyCounts(): Counts {
  return { have: 0, todo: 0, figure: 0, note: 0, words: 0 };
}

export function addCounts(a: Counts, b: Counts): Counts {
  return {
    have: a.have + b.have,
    todo: a.todo + b.todo,
    figure: a.figure + b.figure,
    note: a.note + b.note,
    words: a.words + b.words,
  };
}

export function slugify(title: string): string {
  const slug = latexToText(title)
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return slug === "" ? "untitled" : slug;
}

export const KIND_BY_LABEL: Readonly<Record<string, ItemKind>> = {
  Have: "have",
  "To do": "todo",
  Figure: "figure",
};

const normaliseLabel = (label: string): string => label.toLowerCase().replace(/[\s-]+/g, "");

function kindOf(label: string | null): ItemKind {
  if (label === null) return "note";
  const key = normaliseLabel(label);
  for (const [name, kind] of Object.entries(KIND_BY_LABEL)) {
    if (normaliseLabel(name) === key) return kind;
  }
  return "note";
}

const INLINE_TODO = /\\textbf\{To do:\}/g;

export function idFromLabel(label: string | null): string | null {
  if (label === null) return null;
  const id = label.slice(label.indexOf(":") + 1).trim();
  return id === "" ? null : id;
}

interface Heading {
  level: number;
  title: string;
  label: string | null;
}

function readHeading(line: string): Heading | null {
  const m = HEADING.exec(line);
  if (!m) return null;
  const open = m[0].length - 1;
  let depth = 0;
  let close = line.length;
  for (let i = open; i < line.length; i++) {
    const c = line[i];
    if (c === "\\") i++;
    else if (c === "{") depth++;
    else if (c === "}" && --depth === 0) {
      close = i;
      break;
    }
  }
  const label = /\\label\{([^}]*)\}/.exec(line.slice(close));
  return {
    level: LEVELS[m[1] as keyof typeof LEVELS],
    title: latexToText(line.slice(open + 1, close)),
    label: label ? label[1].trim() : null,
  };
}

interface OpenItem {
  line: number;
  endLine: number;
  depth: number;
  raw: string[];
}

interface Owner {
  id: string;
  items: PlanItem[];
  prose: ProseBlock[];
}

export function parseChapterSource(
  source: string,
  file: string,
  order: number,
  fallbackTitle: string,
  claimChapterId: (title: string, label: string | null) => string,
  takenIds: Set<string> = new Set(),
  mode: "plan" | "prose" = "plan",
): Chapter {
  const rawLines = source.split(/\r?\n/);
  const lines = rawLines.map(stripCommentsForParsing);
  const headings = lines.map(readHeading);
  for (const [index, heading] of headings.entries()) {
    if (!heading || heading.label !== null) continue;
    let next = index + 1;
    while (next < lines.length && lines[next].trim() === "") next++;
    heading.label = /^\s*\\label\{([^}]+)\}\s*$/.exec(lines[next] ?? "")?.[1].trim() ?? null;
  }
  const firstChapter = headings.findIndex((h) => h?.level === 0);
  const head = firstChapter >= 0 ? headings[firstChapter]! : null;

  const chapter: Chapter = {
    id: claimChapterId(head?.title || fallbackTitle, head?.label ?? null),
    order,
    title: head?.title || fallbackTitle,
    label: head?.label ?? null,
    file,
    line: firstChapter >= 0 ? firstChapter + 1 : 1,
    endLine: 1,
    planLocation: null,
    proseLocation: null,
    items: [],
    prose: [],
    sections: [],
    counts: emptyCounts(),
  };

  const stack: Section[] = [];
  let owner: Owner = chapter;
  const itemCounts = new Map<string, number>();
  const slugsUsed = new Map<string, Set<string>>();
  const envs: string[] = [];
  let openItem: OpenItem | null = null;
  let para: { line: number; endLine: number; parts: string[] } | null = null;

  const lastContentLine = (before: number): number => {
    let n = Math.min(before, lines.length);
    while (n > 1 && lines[n - 1].trim() === "") n--;
    return Math.max(n, 1);
  };

  const closeItem = () => {
    if (!openItem) return;
    const raw = openItem.raw.join(" ").replace(/\s+/g, " ").trim();
    const m = LABEL.exec(raw);
    const label = m ? (m[1] ?? m[2]).trim() || null : null;
    const rest = m ? raw.slice(m[0].length) : raw;
    const index = (itemCounts.get(owner.id) ?? 0) + 1;
    itemCounts.set(owner.id, index);
    owner.items.push({
      id: `${owner.id}#${index}`,
      kind: kindOf(label),
      label,
      text: latexToText(rest),
      line: openItem.line,
      endLine: openItem.endLine,
      depth: openItem.depth,
      inlineTodos: (rest.match(INLINE_TODO) ?? []).length,
    });
    openItem = null;
  };

  const closePara = () => {
    if (!para) return;
    const text = latexToText(para.parts.join(" "));
    if (text !== "") {
      owner.prose.push({
        line: para.line,
        endLine: para.endLine,
        text,
        words: text.split(/\s+/).length,
      });
    }
    para = null;
  };

  const closeSections = (level: number, endLine: number) => {
    while (stack.length > 0 && stack[stack.length - 1].level >= level) {
      stack.pop()!.endLine = endLine;
    }
  };

  const addText = (text: string, lineNo: number) => {
    if (text.trim() === "") return;
    if (openItem) {
      openItem.raw.push(text);
      openItem.endLine = lineNo;
    } else if (envs.length === 0 || (mode === "prose" && envs.every((env) => LIST_ENVS.has(env)))) {
      text = text.replace(NON_PROSE_COMMAND, " ");
      if (text.trim() === "") return;
      if (!para) para = { line: lineNo, endLine: lineNo, parts: [] };
      para.parts.push(text);
      para.endLine = lineNo;
    }
  };

  const claimSectionId = (parentId: string, title: string, label: string | null): string => {
    const byLabel = idFromLabel(label);
    if (byLabel !== null && !takenIds.has(byLabel)) {
      takenIds.add(byLabel);
      return byLabel;
    }
    const used = slugsUsed.get(parentId) ?? new Set<string>();
    slugsUsed.set(parentId, used);
    const base = slugify(title);
    let slug = base;
    for (let n = 2; used.has(slug) || takenIds.has(`${parentId}/${slug}`); n++) slug = `${base}-${n}`;
    used.add(slug);
    takenIds.add(`${parentId}/${slug}`);
    return `${parentId}/${slug}`;
  };

  lines.forEach((line, idx) => {
    const lineNo = idx + 1;
    const heading = headings[idx];
    if (heading) {
      closeItem();
      closePara();
      envs.length = 0;
      if (heading.level === 0) return;
      const level = heading.level as 1 | 2 | 3;
      closeSections(level, lastContentLine(lineNo - 1));
      const parent = stack.length > 0 ? stack[stack.length - 1] : null;
      const section: Section = {
        id: claimSectionId(parent ? parent.id : chapter.id, heading.title, heading.label),
        level,
        title: heading.title,
        label: heading.label,
        file,
        line: lineNo,
        endLine: lineNo,
        planLocation: null,
        proseLocation: null,
        items: [],
        prose: [],
        children: [],
        counts: emptyCounts(),
      };
      (parent ? parent.children : chapter.sections).push(section);
      stack.push(section);
      owner = section;
      return;
    }

    if (line.trim() === "") {
      // A line that holds only a comment does not end a paragraph in LaTeX.
      if (rawLines[idx].trim() === "") closePara();
      return;
    }

    const parts = line.split(TOKEN);
    for (let p = 0; p < parts.length; p++) {
      const part = parts[p];
      if (p % 2 === 0) {
        addText(part, lineNo);
        continue;
      }
      closeItem();
      closePara();
      if (part.startsWith("\\item")) {
        if (mode === "plan") {
          const lists = envs.filter((e) => LIST_ENVS.has(e)).length;
          openItem = { line: lineNo, endLine: lineNo, depth: Math.max(0, lists - 1), raw: [] };
        }
      } else if (part.startsWith("\\begin")) {
        envs.push(part.slice(7, -1));
      } else {
        const at = envs.lastIndexOf(part.slice(5, -1));
        if (at >= 0) envs.length = at;
      }
    }
  });

  closeItem();
  closePara();
  const end = lastContentLine(lines.length);
  closeSections(0, end);
  chapter.endLine = end;
  if (mode === "plan") {
    chapter.planLocation = { file, line: chapter.line, endLine: end };
    for (const section of sectionsIn(chapter.sections)) {
      section.planLocation = { file, line: section.line, endLine: section.endLine };
    }
  } else {
    chapter.proseLocation = firstChapter >= 0 ? { file, line: chapter.line, endLine: end } : null;
    for (const section of sectionsIn(chapter.sections)) {
      section.proseLocation = { file, line: section.line, endLine: section.endLine };
    }
  }
  return chapter;
}

export function* sectionsIn(sections: Section[]): Generator<Section> {
  for (const section of sections) {
    yield section;
    yield* sectionsIn(section.children);
  }
}

function sumSection(section: Section): Counts {
  let counts = emptyCounts();
  for (const item of section.items) {
    counts[item.kind]++;
    counts.todo += item.inlineTodos;
  }
  counts.words += section.prose.reduce((n, p) => n + p.words, 0);
  for (const child of section.children) counts = addCounts(counts, sumSection(child));
  section.counts = counts;
  return counts;
}

export function computeCounts(chapter: Chapter): Counts {
  let counts = emptyCounts();
  for (const item of chapter.items) {
    counts[item.kind]++;
    counts.todo += item.inlineTodos;
  }
  counts.words += chapter.prose.reduce((n, p) => n + p.words, 0);
  for (const section of chapter.sections) counts = addCounts(counts, sumSection(section));
  chapter.counts = counts;
  return counts;
}
