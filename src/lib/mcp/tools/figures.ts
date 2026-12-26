import { z } from "zod";
import {
  FigureStyleSchema,
  PRESET_IDS,
  renderAgentSummary,
  renderMplStyle,
  renderPythonHelper,
  type PresetId,
} from "@/lib/figure-style/schema";
import { applyFigurePreset, readFigureStyle, saveFigureStyle } from "@/lib/figure-style/service";
import {
  FIGURE_COMMAND_FIELDS,
  McpFigureAddInputSchema,
  toFigureCommand,
} from "@/lib/figures/commands";
import { INCLUDABLE_TEXT, REQUEST_LIMIT_BYTES, UPLOAD_LIMIT_TEXT } from "@/lib/figures/names";
import { figures } from "@/lib/figures/service";
import type { FigureCommand, FigureResult } from "@/lib/figures/types";
import { defineTool, fail, ok, type AnyToolDef, type ToolOutcome } from "../tool";

const FIGURE_WRITE_TOOLS = {
  add: "figures_add",
  place: "figures_place",
  move: "figures_move",
  caption: "figures_caption",
  undo: "figures_undo",
} as const satisfies Record<FigureCommand["type"], string>;

function formatFigureResult(result: FigureResult): ToolOutcome {
  switch (result.status) {
    case "written":
    case "unchanged":
    case "undone":
      return ok(result);
    case "held":
      return fail(`Another write is in progress (${result.sectionId}). Try again.`, result);
    case "moved":
      return fail("The target figure or source changed concurrently. Re-read figures_get_library and try again.", result);
    case "refused":
      return fail(result.message, result);
    default: {
      const exhaustive: never = result;
      throw new Error(`Unhandled FigureResult status: ${JSON.stringify(exhaustive)}`);
    }
  }
}

export function figureTools(): AnyToolDef[] {
  return [
    defineTool({
      name: "figures_get_library",
      description:
        "Inspect the thesis Figures library: placed figures and tables, unplaced files in figures/, wanted plan bullets and figure problems.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
      async run(_args, ctx) {
        return ok(await figures(ctx.storage).read(null));
      },
    }),
    defineTool({
      name: FIGURE_WRITE_TOOLS.add,
      description:
        `Upload a figure file (${INCLUDABLE_TEXT}, up to ${UPLOAD_LIMIT_TEXT} decoded inside a ${REQUEST_LIMIT_BYTES / 1_000_000} MB MCP request) into figures/ (optionally inside a subfolder). Verifies magic bytes, rejects collisions with different bytes, is idempotent on identical bytes and returns an undo token when written.`,
      inputSchema: McpFigureAddInputSchema,
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        const command = toFigureCommand({
          type: "add",
          folder: args.folder ?? "",
          name: args.name,
          data: args.data,
        });
        return formatFigureResult(await figures(ctx.storage).run(command));
      },
    }),
    defineTool({
      name: FIGURE_WRITE_TOOLS.place,
      description:
        "Place an existing figures/ file under a thesis heading in thesis/plans/ or thesis/prose/ with a fig: or tab: label and caption. Passes latexindent, chktex and cspell, refuses cspell directives in captions, triggers a LaTeX rebuild and returns an undo token.",
      inputSchema: z.strictObject(FIGURE_COMMAND_FIELDS.place),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return formatFigureResult(await figures(ctx.storage).run(toFigureCommand({ type: "place", ...args })));
      },
    }),
    defineTool({
      name: FIGURE_WRITE_TOOLS.move,
      description:
        "Move a placed figure or table from thesis/plans/ into the matching heading in thesis/prose/, gated by latexindent, chktex and cspell, and return an undo token.",
      inputSchema: z.strictObject(FIGURE_COMMAND_FIELDS.move),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return formatFigureResult(await figures(ctx.storage).run(toFigureCommand({ type: "move", ...args })));
      },
    }),
    defineTool({
      name: FIGURE_WRITE_TOOLS.caption,
      description:
        "Replace the caption of an existing placed figure or table by its fig: or tab: label. Passes latexindent, chktex and cspell, refuses cspell directives, triggers a LaTeX rebuild and returns an undo token.",
      inputSchema: z.strictObject(FIGURE_COMMAND_FIELDS.caption),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return formatFigureResult(await figures(ctx.storage).run(toFigureCommand({ type: "caption", ...args })));
      },
    }),
    defineTool({
      name: FIGURE_WRITE_TOOLS.undo,
      description:
        "Reverse a prior figures_add, figures_place, figures_move or figures_caption operation using the UUID undo token it returned.",
      inputSchema: z.strictObject(FIGURE_COMMAND_FIELDS.undo),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return formatFigureResult(await figures(ctx.storage).run(toFigureCommand({ type: "undo", ...args })));
      },
    }),
    defineTool({
      name: "figures_get_style",
      description:
        "Read the thesis Figure Style specification (seeded from Nature Portfolio guidelines) in JSON, matplotlib .mplstyle, Python helper or concise summary form.",
      inputSchema: z.strictObject({
        format: z.enum(["json", "mplstyle", "python", "summary"]).optional(),
      }),
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        const stored = await readFigureStyle(ctx.root);
        const fmt = args.format ?? "json";
        if (fmt === "mplstyle") {
          const text = renderMplStyle(stored.spec);
          return { text, structured: { text, revision: stored.revision } };
        }
        if (fmt === "python") {
          const text = renderPythonHelper(stored.spec);
          return { text, structured: { text, revision: stored.revision } };
        }
        if (fmt === "summary") {
          const text = renderAgentSummary(stored.spec);
          return { text, structured: { text, revision: stored.revision } };
        }
        return ok({
          ...stored,
          mplstyle: renderMplStyle(stored.spec),
          pythonHelper: renderPythonHelper(stored.spec),
        });
      },
    }),
    defineTool({
      name: "figures_update_style",
      description:
        "Update the thesis Figure Style specification by applying a built-in preset (nature, nature-npg, academic-thesis) or saving a complete validated FigureStyleSpec. Pass base (the revision from figures_get_style) to fail with a conflict instead of overwriting concurrent changes. Regenerates figures/style.json and figures/style.mplstyle.",
      inputSchema: z.strictObject({
        preset: z.enum(PRESET_IDS.filter((p) => p !== "custom") as [PresetId, ...PresetId[]]).optional(),
        spec: FigureStyleSchema.optional(),
        base: z.string().min(1).optional(),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        if (!args.preset && !args.spec) {
          return fail("Provide either preset ('nature', 'nature-npg', 'academic-thesis') or a full spec object.");
        }
        const options = args.base ? { base: args.base } : undefined;
        const outcome = args.spec
          ? await saveFigureStyle(ctx.storage, args.spec, options)
          : await applyFigurePreset(ctx.storage, args.preset!, options);
        if (outcome.status === "held") {
          return fail(`Another write is in progress (${outcome.sectionId}). Try again.`, outcome);
        }
        if (outcome.status === "conflict") {
          return fail(
            "figures/style.json changed on disk since the supplied base revision. Re-read figures_get_style first.",
            { conflict: true, current: outcome.current },
          );
        }
        const { spec, revision, seeded, paths } = outcome;
        return ok({
          spec,
          revision,
          seeded,
          paths,
          mplstyle: renderMplStyle(spec),
        });
      },
    }),
  ];
}
