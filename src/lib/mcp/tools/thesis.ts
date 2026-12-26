import { z } from "zod";
import { WorkspaceUnavailable } from "@/lib/workspace";
import {
  AddProjectWordsInputSchema,
  addProjectWords,
  readProjectDictionary,
} from "@/lib/latex/dictionary";
import {
  addThesisPlanItem,
  editThesisSource,
  getThesisMap,
  getThesisSection,
  readThesisSource,
} from "../thesis-ops";
import { defineTool, fail, ok, type AnyToolDef } from "../tool";

export function thesisTools(): AnyToolDef[] {
  return [
    defineTool({
      name: "thesis_get_map",
      description:
        "Return the complete Thesis Map in thesis/main.tex order, with every chapter, section, state, Have/To do/Figure counts, prose word counts and source line ranges.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
      async run(_args, ctx) {
        return ok(await getThesisMap(ctx.root));
      },
    }),
    defineTool({
      name: "thesis_get_section",
      description:
        "Read one chapter or section from the Thesis Map by its id (the heading label without prefix, such as 'intro-background'), including plan items, prose blocks and optional raw LaTeX.",
      inputSchema: z.strictObject({
        sectionId: z.string().min(1),
        includeRawLatex: z.boolean().optional(),
      }),
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        const found = await getThesisSection(ctx.storage, args.sectionId, args.includeRawLatex ?? false);
        if (!found) return fail(`Section '${args.sectionId}' was not found in the Thesis Map.`);
        return ok(found);
      },
    }),
    defineTool({
      name: "thesis_read_source",
      description:
        "Read an editable thesis source file (under thesis/**/*.tex or references/library.bib) with its content hash version.",
      inputSchema: z.strictObject({
        path: z.string().min(1),
      }),
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        try {
          return ok(await readThesisSource(ctx.storage, args.path));
        } catch (error) {
          if (error instanceof WorkspaceUnavailable) throw error;
          return fail(error instanceof Error ? error.message : "Could not read source.");
        }
      },
    }),
    defineTool({
      name: "thesis_edit_source",
      description:
        "Apply a targeted replacement to a thesis plan, prose or frontmatter .tex file. Every write passes latexindent, chktex and cspell before saving, refuses affected lines containing cspell/LocalWords directive tokens (including tokens like spell: in prose), and triggers a LaTeX rebuild. Write British English, one sentence per line.",
      inputSchema: z.strictObject({
        path: z.string().min(1),
        oldText: z.string().min(1),
        newText: z.string(),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        const result = await editThesisSource(ctx.storage, args);
        return result.ok ? ok(result) : fail(result.message, result);
      },
    }),
    defineTool({
      name: "thesis_add_plan_item",
      description:
        "Append a new Have, To do, Figure or Note bullet to a section's plan file under thesis/plans/. Gated by latexindent, chktex and cspell, and refuses cspell/LocalWords directive tokens (including tokens like spell: in prose).",
      inputSchema: z.strictObject({
        sectionId: z.string().min(1),
        kind: z.enum(["have", "todo", "figure", "note"]),
        text: z.string().min(1).max(2000),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        const result = await addThesisPlanItem(ctx.storage, args);
        return result.ok ? ok(result) : fail(result.message, result);
      },
    }),
    defineTool({
      name: "thesis_get_dictionary",
      description:
        "Read the project spell-check dictionary (project-words.txt), returning its accepted domain terms, count and SHA-256 content version.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
      async run(_args, ctx) {
        try {
          return ok(await readProjectDictionary(ctx.root));
        } catch (error) {
          if (error instanceof WorkspaceUnavailable) throw error;
          return fail(error instanceof Error ? error.message : "Could not read project dictionary.");
        }
      },
    }),
    defineTool({
      name: "thesis_add_dictionary_words",
      description:
        "Append 1 to 50 validated domain-specific single-token words (letters, digits and internal hyphens, length 2 to 64, at least one letter, no whitespace, punctuation or cspell directives) to project-words.txt so subsequent cspell checks accept them. Preserves existing lines, deduplicates exact-case entries and serialises writes behind the LaTeX workspace lock.",
      inputSchema: AddProjectWordsInputSchema,
      annotations: { readOnlyHint: false, idempotentHint: true },
      async run(args, ctx) {
        try {
          const outcome = await addProjectWords(ctx.storage, args.words);
          if (outcome.status === "held") {
            return fail(`Another write is in progress (${outcome.sectionId}). Try again.`, outcome);
          }
          return ok(outcome);
        } catch (error) {
          if (error instanceof WorkspaceUnavailable) throw error;
          return fail(error instanceof Error ? error.message : "Could not update project dictionary.");
        }
      },
    }),
  ];
}
