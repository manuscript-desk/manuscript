import "server-only";

import { access } from "node:fs/promises";
import path from "node:path";
import { cache } from "react";

import { latexToText, loadThesis } from "@/lib/thesis";
import { hasMarkup } from "@/lib/thesis/metadata";
import { outline, type OutlineChapter } from "@/lib/state";
import type { TitleView } from "@/lib/title/types";
import type { Thesis } from "@/lib/types";
import { workspaceStorage, WorkspaceUnavailable, type Storage } from "@/lib/workspace";

export type Loaded =
  | { ok: true; root: string; storage: Storage; thesis: Thesis; chapters: OutlineChapter[]; title: string; subtitle: string | null; edit: { title: TitleView | null; subtitle: TitleView | null } }
  | { ok: false; root: string; error: string };

function view(raw: string | null): TitleView | null {
  return raw === null ? null : { text: latexToText(raw), markup: hasMarkup(raw) };
}

export const getThesis = cache(async (): Promise<Loaded> => {
  let root = "";
  try {
    const storage = workspaceStorage();
    root = storage.root;
    await access(path.join(root, "thesis", "main.tex"));
    const thesis = await loadThesis(root);
    return {
      ok: true,
      root,
      storage,
      thesis,
      chapters: outline(thesis, latexToText),
      title: thesis.title ? latexToText(thesis.title) : "Untitled thesis",
      subtitle: thesis.subtitle ? latexToText(thesis.subtitle) : null,
      edit: { title: view(thesis.title), subtitle: view(thesis.subtitle) },
    };
  } catch (error) {
    if (error instanceof WorkspaceUnavailable) return { ok: false, root: error.status.root ?? "", error: error.message };
    return { ok: false, root, error: error instanceof Error ? error.message : String(error) };
  }
});
