import type { StorageInput } from "@/lib/workspace";
import { SourceError } from "@/lib/latex/sources";
import type { SourcePath, SourceText } from "@/lib/latex/types";
import { latexWorkspace } from "@/lib/latex/workspace";
import { applyTitle, characterName, encodePlain, normalisePlain, PLACEHOLDERS, unprintable } from "@/lib/thesis/metadata";
import { SUBTITLE_MAX, TITLE_MAX, type TitleEdit, type TitleField, type TitleResult } from "./types";

const FILE = "thesis/metadata.tex" as SourcePath;

export function unreadableMessage(field: TitleField): string {
  return `This page cannot change the ${field === "title" ? "title" : "subtitle"} because thesis/metadata.tex defines it in a form it cannot read. Edit it in the LaTeX tab.`;
}

export function unprintableMessage(field: TitleField, stray: string): string {
  return `The ${field} holds ${characterName(stray)}, which the thesis PDF cannot print. Write it another way.`;
}

export function checkField(field: TitleField, raw: string): { ok: true; latex: string } | { ok: false; message: string } {
  const text = normalisePlain(raw);
  if (field === "title") {
    if (text === "") return { ok: false, message: "Give the thesis a title." };
    if (text.length > TITLE_MAX) return { ok: false, message: `Keep the title to ${TITLE_MAX} characters or fewer.` };
    if (PLACEHOLDERS.has(text)) return { ok: false, message: "Choose a title other than the template's placeholder." };
  } else if (text.length > SUBTITLE_MAX) {
    return { ok: false, message: `Keep the subtitle to ${SUBTITLE_MAX} characters or fewer.` };
  }
  const stray = unprintable(text);
  if (stray !== null) {
    return { ok: false, message: unprintableMessage(field, stray) };
  }
  return { ok: true, latex: encodePlain(text) };
}

export async function saveTitle(inputStorage: StorageInput, edit: TitleEdit): Promise<TitleResult> {
  const next: { title?: string; subtitle?: string } = {};
  for (const field of ["title", "subtitle"] as const) {
    const raw = edit[field];
    if (raw === undefined) continue;
    const checked = checkField(field, raw);
    if (!checked.ok) return { status: "refused", field, message: checked.message };
    next[field] = checked.latex;
  }
  const workspace = latexWorkspace(inputStorage);
  for (let pass = 0; pass < 3; pass++) {
    let disk: SourceText;
    try {
      disk = await workspace.read(FILE);
    } catch (error) {
      if (error instanceof SourceError && error.status === 404) return { status: "moved" };
      throw error;
    }
    const applied = applyTitle(disk.text, next);
    if (applied.status === "unchanged") return { status: "unchanged" };
    if (applied.status === "unreadable") {
      return { status: "refused", field: applied.field, message: unreadableMessage(applied.field) };
    }
    const saved = await workspace.save({ path: FILE, base: disk.text, text: applied.text, onConflict: "refuse" });
    if (saved.status === "saved") {
      workspace.build({ fresh: false });
      return { status: "saved" };
    }
    if (saved.status === "held") return saved;
    if (saved.status === "gone") return { status: "moved" };
  }
  return { status: "moved" };
}
