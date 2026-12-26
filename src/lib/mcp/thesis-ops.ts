import { asStorage, type StorageInput } from "@/lib/workspace";
import { passesLint } from "@/lib/figures/lint";
import { findCspellDirective, formatDirectiveRefusal } from "@/lib/latex/dictionary";
import { latexWorkspace } from "@/lib/latex/workspace";
import type { SourcePath } from "@/lib/latex/types";
import { sectionState } from "@/lib/state";
import { findSection, loadThesis } from "@/lib/thesis";
import { stripCommentsForParsing } from "@/lib/thesis/latex";
import { parseChapterSource, sectionsIn } from "@/lib/thesis/parse";
import type { Chapter, PlanItem, Section } from "@/lib/types";

const ALLOWED_MCP_EDIT_PREFIXES = ["thesis/plans/", "thesis/prose/", "thesis/frontmatter/"];

function isWritableThesisPath(file: string): boolean {
  if (!file.endsWith(".tex")) return false;
  if (file.includes("..") || file.includes("\\") || file.includes("\0")) return false;
  return ALLOWED_MCP_EDIT_PREFIXES.some((prefix) => file.startsWith(prefix));
}

function affectedLines(text: string, startOffset: number, insertedLength: number): string {
  const lineStart = text.lastIndexOf("\n", Math.max(0, startOffset - 1)) + 1;
  const endOffset = startOffset + insertedLength;
  const nextNewline = text.indexOf("\n", endOffset);
  const lineEnd = nextNewline === -1 ? text.length : nextNewline;
  return text.slice(lineStart, lineEnd);
}

function summarizeSection(section: Section): Record<string, unknown> {
  return {
    id: section.id,
    title: section.title,
    label: section.label,
    level: section.level,
    state: sectionState(section.counts),
    counts: section.counts,
    planLocation: section.planLocation,
    proseLocation: section.proseLocation,
    children: section.children.map(summarizeSection),
  };
}

function summarizeChapter(chapter: Chapter): Record<string, unknown> {
  return {
    id: chapter.id,
    order: chapter.order,
    title: chapter.title,
    label: chapter.label,
    state: sectionState(chapter.counts),
    counts: chapter.counts,
    planLocation: chapter.planLocation,
    proseLocation: chapter.proseLocation,
    sections: chapter.sections.map(summarizeSection),
  };
}

export async function getThesisMap(root: string): Promise<Record<string, unknown>> {
  const thesis = await loadThesis(root);
  return {
    title: thesis.title,
    subtitle: thesis.subtitle,
    author: thesis.author,
    counts: thesis.counts,
    chapters: thesis.chapters.map(summarizeChapter),
  };
}

export async function getThesisSection(
  storage: StorageInput,
  sectionId: string,
  includeRawLatex = false,
): Promise<Record<string, unknown> | null> {
  const thesis = await loadThesis(asStorage(storage).root);
  const found = findSection(thesis, sectionId);
  if (!found) return null;
  const target = found.section ?? found.chapter;

  let rawPlan: string | null = null;
  let rawProse: string | null = null;
  if (includeRawLatex) {
    const workspace = latexWorkspace(storage);
    if (target.planLocation) {
      const source = await workspace.read(target.planLocation.file as SourcePath);
      rawPlan = source.text
        .split("\n")
        .slice(target.planLocation.line - 1, target.planLocation.endLine)
        .join("\n");
    }
    if (target.proseLocation) {
      const source = await workspace.read(target.proseLocation.file as SourcePath);
      rawProse = source.text
        .split("\n")
        .slice(target.proseLocation.line - 1, target.proseLocation.endLine)
        .join("\n");
    }
  }

  return {
    chapterId: found.chapter.id,
    chapterTitle: found.chapter.title,
    kind: found.section ? "section" : "chapter",
    id: target.id,
    title: target.title,
    label: target.label,
    counts: target.counts,
    planLocation: target.planLocation,
    proseLocation: target.proseLocation,
    items: target.items,
    prose: target.prose,
    children: (found.section ? found.section.children : found.chapter.sections).map((child) => ({
      id: child.id,
      title: child.title,
      label: child.label,
      level: child.level,
      counts: child.counts,
    })),
    ...(includeRawLatex ? { rawPlan, rawProse } : {}),
  };
}

export async function readThesisSource(storage: StorageInput, file: string): Promise<{ path: string; text: string; version: string }> {
  const workspace = latexWorkspace(storage);
  const source = await workspace.read(file as SourcePath);
  return { path: source.path, text: source.text, version: source.version };
}

export interface EditSourceResult {
  ok: boolean;
  changed: boolean;
  path: string;
  message: string;
  version?: string;
}

export async function editThesisSource(
  storage: StorageInput,
  input: { path: string; oldText: string; newText: string },
): Promise<EditSourceResult> {
  if (!isWritableThesisPath(input.path)) {
    return {
      ok: false,
      changed: false,
      path: input.path,
      message: "MCP edits are allowed only under thesis/plans/, thesis/prose/ and thesis/frontmatter/ (.tex files).",
    };
  }
  const normalizedOld = input.oldText.normalize("NFC");
  const normalizedNew = input.newText.normalize("NFC");
  if (!normalizedOld) {
    return { ok: false, changed: false, path: input.path, message: "oldText must be non-empty." };
  }

  const workspace = latexWorkspace(storage);
  const outcome = await workspace.authorWrite("an MCP thesis edit", async (tx) => {
    const current = await tx.read(input.path as SourcePath);
    const first = current.text.indexOf(normalizedOld);
    if (first === -1) {
      return { ok: false as const, changed: false, path: input.path, message: "oldText was not found in the file." };
    }
    if (current.text.indexOf(normalizedOld, first + 1) !== -1) {
      return {
        ok: false as const,
        changed: false,
        path: input.path,
        message: "oldText matched more than once; include more surrounding context.",
      };
    }
    const updated = current.text.slice(0, first) + normalizedNew + current.text.slice(first + normalizedOld.length);
    if (updated === current.text) {
      return { ok: true as const, changed: false, path: input.path, message: "No change needed.", version: current.version };
    }

    const spellSlice = affectedLines(updated, first, normalizedNew.length);
    const matchedDirective = findCspellDirective(spellSlice);
    if (matchedDirective) {
      const existingOnLine = findCspellDirective(normalizedNew) === null;
      return {
        ok: false as const,
        changed: false,
        path: input.path,
        message: formatDirectiveRefusal(matchedDirective, existingOnLine),
      };
    }

    const lint = await passesLint(storage, {
      file: input.path,
      before: current.text,
      after: updated,
      spell: spellSlice,
    });
    if (!lint.ok) {
      return { ok: false as const, changed: false, path: input.path, message: lint.message };
    }

    const saved = await tx.save({ path: current.path, base: current.text, text: updated, onConflict: "refuse" });
    if (saved.status !== "saved") {
      return { ok: false as const, changed: false, path: input.path, message: `Could not save ${input.path} (${saved.status}).` };
    }
    return { ok: true as const, changed: true, path: input.path, message: `Updated ${input.path}.`, version: saved.version };
  });

  if ("status" in outcome) {
    return { ok: false, changed: false, path: input.path, message: `Another write is in progress (${outcome.sectionId}). Try again.` };
  }
  if (outcome.ok && outcome.changed) {
    workspace.build({ fresh: false });
  }
  return outcome;
}

const PLAN_LABEL_BY_KIND: Readonly<Record<PlanItem["kind"], string>> = {
  have: "Have:",
  todo: "To do:",
  figure: "Figure:",
  note: "Note:",
};

export async function addThesisPlanItem(
  storage: StorageInput,
  input: { sectionId: string; kind: PlanItem["kind"]; text: string },
): Promise<EditSourceResult> {
  const thesis = await loadThesis(asStorage(storage).root);
  const found = findSection(thesis, input.sectionId);
  if (!found) {
    return { ok: false, changed: false, path: "", message: `Section ${input.sectionId} was not found in the thesis map.` };
  }
  const target = found.section ?? found.chapter;
  if (!target.planLocation) {
    return { ok: false, changed: false, path: target.file, message: `Section ${input.sectionId} has no plan file yet.` };
  }

  const planPath = target.planLocation.file;
  const cleanText = input.text.normalize("NFC").trim().replace(/\s+/g, " ");
  if (!cleanText) {
    return { ok: false, changed: false, path: planPath, message: "Plan item text must be non-empty." };
  }
  const label = PLAN_LABEL_BY_KIND[input.kind];

  const workspace = latexWorkspace(storage);
  const outcome = await workspace.authorWrite("an MCP plan addition", async (tx) => {
    const current = await tx.read(planPath as SourcePath);
    const liveChapter = parseChapterSource(
      current.text,
      planPath,
      found.chapter.order,
      found.chapter.title,
      () => found.chapter.id,
      new Set([found.chapter.id]),
      "plan",
    );

    let liveTarget: Chapter | Section | null = null;
    let firstChild: Section | null = null;
    if (!found.section) {
      liveTarget = liveChapter;
      firstChild = liveChapter.sections[0] ?? null;
    } else {
      for (const candidate of sectionsIn(liveChapter.sections)) {
        if (candidate.id === found.section.id || (found.section.label !== null && candidate.label === found.section.label)) {
          liveTarget = candidate;
          firstChild = candidate.children[0] ?? null;
          break;
        }
      }
    }
    if (!liveTarget) {
      return {
        ok: false as const,
        changed: false,
        path: planPath,
        message: `Section ${input.sectionId} was no longer found in ${planPath}.`,
      };
    }

    const lines = current.text.split("\n");
    const startIdx = Math.max(0, liveTarget.line - 1);
    const ownEndIdx = firstChild
      ? Math.max(startIdx + 1, firstChild.line - 1)
      : Math.min(lines.length, liveTarget.endLine);

    let insertAt = -1;
    let depth = 0;
    for (let i = startIdx; i < ownEndIdx; i += 1) {
      const stripped = stripCommentsForParsing(lines[i]);
      if (/\\begin\{itemize\}/.test(stripped)) depth += 1;
      if (/\\end\{itemize\}/.test(stripped)) {
        depth -= 1;
        if (depth === 0) insertAt = i;
      }
    }

    const listIndent = insertAt !== -1 ? (lines[insertAt].match(/^(\s*)/)?.[1] ?? "") : "";
    const bulletLines = [
      `${listIndent}  \\item \\textbf{${label}}`,
      `${listIndent}        ${cleanText}`,
    ];

    const nextLines = [...lines];
    if (insertAt !== -1) {
      nextLines.splice(insertAt, 0, ...bulletLines);
    } else {
      let afterHeading = startIdx + 1;
      while (afterHeading < ownEndIdx && /^\s*\\label\{/.test(stripCommentsForParsing(lines[afterHeading]))) {
        afterHeading += 1;
      }
      const needsTrailingBlank = afterHeading < nextLines.length && nextLines[afterHeading].trim() !== "";
      const block = ["", "\\begin{itemize}", ...bulletLines, "\\end{itemize}", ...(needsTrailingBlank ? [""] : [])];
      nextLines.splice(afterHeading, 0, ...block);
    }

    const updated = nextLines.join("\n");
    const spellSlice = bulletLines.join("\n");
    const matchedDirective = findCspellDirective(spellSlice);
    if (matchedDirective) {
      return {
        ok: false as const,
        changed: false,
        path: planPath,
        message: formatDirectiveRefusal(matchedDirective),
      };
    }
    const lint = await passesLint(storage, {
      file: planPath,
      before: current.text,
      after: updated,
      spell: spellSlice,
    });
    if (!lint.ok) {
      return { ok: false as const, changed: false, path: planPath, message: lint.message };
    }

    const saved = await tx.save({ path: current.path, base: current.text, text: updated, onConflict: "refuse" });
    if (saved.status !== "saved") {
      return { ok: false as const, changed: false, path: planPath, message: `Could not save ${planPath} (${saved.status}).` };
    }
    return {
      ok: true as const,
      changed: true,
      path: planPath,
      message: `Added ${input.kind} item to ${input.sectionId} in ${planPath}.`,
      version: saved.version,
    };
  });

  if ("status" in outcome) {
    return { ok: false, changed: false, path: planPath, message: `Another write is in progress (${outcome.sectionId}). Try again.` };
  }
  if (outcome.ok && outcome.changed) {
    workspace.build({ fresh: false });
  }
  return outcome;
}
