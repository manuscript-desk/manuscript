import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Chapter, Section, Thesis } from "../types";
import { stripCommentsForParsing } from "./latex";
import { addCounts, computeCounts, emptyCounts, idFromLabel, parseChapterSource, sectionsIn, slugify } from "./parse";
import { metadataValue } from "./metadata";
import { mergePlanAndProse } from "./sources";

async function readOrNull(file: string): Promise<string | null> {
  try {
    return await readFile(file, "utf8");
  } catch {
    return null;
  }
}

function chapterPaths(main: string): string[] {
  const lines = main.split(/\r?\n/).map(stripCommentsForParsing);
  const start = lines.findIndex((l) => l.includes("\\pagenumbering{arabic}"));
  const paths: string[] = [];
  for (const line of lines.slice(start + 1)) {
    const m = /^\s*\\(?:include|input)\{([^}]+)\}/.exec(line);
    if (m) paths.push(m[1].trim());
  }
  return paths;
}

export async function loadThesis(root: string, read = (file: string) => readOrNull(path.join(root, file))): Promise<Thesis> {
  const main = (await read("thesis/main.tex")) ?? "";
  const metadata = await read("thesis/metadata.tex");

  const chapters: Chapter[] = [];
  const usedIds = new Set<string>();
  const claimChapterId = (title: string, label: string | null): string => {
    const byLabel = idFromLabel(label);
    if (byLabel !== null && !usedIds.has(byLabel)) {
      usedIds.add(byLabel);
      return byLabel;
    }
    const base = slugify(title);
    let id = base;
    for (let n = 2; usedIds.has(id); n++) id = `${base}-${n}`;
    usedIds.add(id);
    return id;
  };

  const proseSources: { source: string; file: string; hasPlan: boolean }[] = [];
  for (const name of chapterPaths(main)) {
    const rel = path.posix.join("thesis", name.endsWith(".tex") ? name : `${name}.tex`);
    const source = await read(rel);
    if (source === null) continue;
    const planFile = path.posix.join("thesis/plans", path.posix.basename(rel));
    const plan = await read(planFile);
    const chapter = parseChapterSource(
      plan ?? source,
      plan !== null ? planFile : rel,
      chapters.length + 1,
      path.posix.basename(rel, ".tex"),
      claimChapterId,
      usedIds,
      plan !== null ? "plan" : "prose",
    );
    chapters.push(chapter);
    proseSources.push({ source, file: rel, hasPlan: plan !== null });
  }

  for (const [index, chapter] of chapters.entries()) {
    const { source, file, hasPlan } = proseSources[index];
    if (hasPlan) {
      const prose = parseChapterSource(source, file, chapter.order, chapter.title, () => chapter.id, new Set([chapter.id]), "prose");
      mergePlanAndProse(chapter, prose, usedIds);
    }
    computeCounts(chapter);
  }

  return {
    title: metadataValue(metadata, "thesistitle"),
    subtitle: metadataValue(metadata, "thesissubtitle"),
    author: metadataValue(metadata, "thesisauthor"),
    chapters,
    counts: chapters.reduce((sum, c) => addCounts(sum, c.counts), emptyCounts()),
  };
}

export function findSection(
  thesis: Thesis,
  id: string,
): { chapter: Chapter; section: Section | null } | null {
  for (const chapter of thesis.chapters) {
    if (chapter.id === id) return { chapter, section: null };
    for (const section of sectionsIn(chapter.sections)) {
      if (section.id === id) return { chapter, section };
    }
  }
  return null;
}
