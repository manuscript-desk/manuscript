import { WorkspaceUnavailable } from "@/lib/workspace";
import { randomBytes } from "node:crypto";
import { z } from "zod";
import { parseOps } from "@/experiment-map/canvas/model.ts";
import {
  ID_PATTERN,
  nodeId,
  RECORDED_VERDICTS,
  RUN_OUTCOMES,
  TINTS,
  VERDICTS,
  type Op,
} from "@/experiment-map/canvas/types.ts";
import { loadChapter } from "@/experiment-map/chapter/source.ts";
import { CanvasError } from "@/experiment-map/server/store.ts";
import { defineTool, fail, ok, type AnyToolDef, type McpContext } from "../tool";

const SPEC_INPUT = z.strictObject({
  repo: z.string().min(1),
  step: z.string().min(1),
  args: z.array(z.string()),
  view: z.string().min(1),
  feature: z.string().min(1),
  arm: z.string().min(1),
  seeds: z.array(z.number().int().min(0)).min(1),
  gpu: z.string().min(1),
  timeout_s: z.number().int().min(1).max(86400),
  cost_estimate_usd: z.number().min(0),
  kill_rule: z.string().min(1),
  protocol_sha: z.string().regex(/^[0-9a-f]{7,40}$/),
});

const RUN_INPUT = z.strictObject({
  sha: z.string().min(1),
  app_id: z.string().min(1),
  spec_hash: z.string().regex(/^[0-9a-f]{64}$/),
  started: z.string().min(1),
  finished: z.string().nullable(),
  outcome: z.enum(RUN_OUTCOMES),
  results_path: z.string().min(1),
  metrics: z.record(z.string(), z.number().finite()),
  counts: z.record(z.string(), z.number().finite()),
});

const EXTERNAL_EVIDENCE_INPUT = z.strictObject({
  repo: z.string().min(1).max(128),
  sha: z.string().regex(/^[0-9a-f]{7,40}$/).nullable(),
  results_path: z.string().min(1),
  metrics: z.record(z.string(), z.number().finite()),
  counts: z.record(z.string(), z.number().int()),
});

export async function readExperimentsBoard(ctx: McpContext) {
  const [canvas, chapter] = await Promise.all([ctx.experiments.read(), loadChapter(ctx.root)]);
  return {
    snapshot: canvas,
    chapterRev: chapter.rev,
    chapterLanes: chapter.lanes,
    chapterExperimentsCount: chapter.experiments.length,
    chapterExperiments: chapter.experiments.map((x) => ({
      id: x.id,
      title: x.title,
      lane: x.lane,
      status: x.status,
      datasets: x.datasets,
      models: x.models,
    })),
  };
}

function afterEdges(cardId: string, after?: string[]): Op[] {
  return [...new Set(after ?? [])].map((source) => ({
    op: "add-edge",
    edge: {
      id: `xy-edge__${source}-${nodeId.card(cardId)}`,
      source,
      target: nodeId.card(cardId),
      sourceHandle: null,
      targetHandle: null,
      label: "",
    },
  }));
}

async function runCanvasOps(ctx: McpContext, ops: Op[], cardId?: string) {
  const parsed = parseOps(ops);
  if (!parsed.ok) return fail(parsed.errors.join("\n"), { errors: parsed.errors });
  try {
    const res = await ctx.experiments.commit(parsed.ops, "agent");
    if (!res.ok) return fail(res.errors.join("\n"), { errors: res.errors, code: res.code });
    const card = cardId ? res.canvas.cards.find((c) => c.id === cardId) : undefined;
    return ok(card ?? { rev: res.snapshot.rev, cards: res.canvas.cards.length, lanes: res.canvas.board.lanes.length });
  } catch (error) {
    if (error instanceof CanvasError) return fail(error.errors.join("\n"), { errors: error.errors });
    throw error;
  }
}

export function experimentTools(): AnyToolDef[] {
  return [
    defineTool({
      name: "experiments_get_board",
      description:
        "Read the full Experiment Map (live chapter experiments and lanes, extra lanes, planned and recorded cards, edges and stickies) or inspect a single card by id.",
      inputSchema: z.strictObject({
        cardId: z.string().min(1).optional(),
      }),
      annotations: { readOnlyHint: true },
      async run(args, ctx) {
        try {
          if (args.cardId) {
            const canvas = await ctx.experiments.read();
            const card = canvas.cards.find((c) => c.id === args.cardId);
            if (!card) return fail(`Card '${args.cardId}' does not exist.`);
            return ok(card);
          }
          return ok(await readExperimentsBoard(ctx));
        } catch (error) {
          if (error instanceof CanvasError) return fail(error.errors.join("\n"), { errors: error.errors });
          throw error;
        }
      },
    }),
    defineTool({
      name: "experiments_add_card",
      description:
        "Add a planned experiment card to the Experiment Map and optionally link it after existing node ids (exp:<id> or card:<id>). Enforces privacy rules (counts >= 5, no subject/session IDs).",
      inputSchema: z.strictObject({
        id: z.string().min(1),
        title: z.string().min(1),
        lane: z.string().min(1),
        question: z.string().optional(),
        dataset: z.string().optional(),
        model: z.string().optional(),
        after: z.array(z.string().min(1)).optional(),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        const ops: Op[] = [
          {
            op: "add-card",
            card: {
              id: args.id,
              title: args.title,
              lane: args.lane,
              ...(args.question !== undefined ? { question: args.question } : {}),
              ...(args.dataset !== undefined ? { dataset: args.dataset } : {}),
              ...(args.model !== undefined ? { model: args.model } : {}),
            },
          },
          ...afterEdges(args.id, args.after),
        ];
        return runCanvasOps(ctx, ops, args.id);
      },
    }),
    defineTool({
      name: "experiments_record_external",
      description:
        "Record an already-completed external experiment (such as an external audit or completed screening run) as a RecordedCard on the Experiment Map. Its recorded fields and evidence are immutable (append-only log notes can still be attached via experiments_add_note). Distinct from runnable planned cards: it carries no spec, approval or runs, never bypasses author approval, refuses collisions with chapter experiments or planned cards, enforces all privacy rules (counts >= 5, no subject/session IDs or clinical text, safe relative results_path) and is idempotent on identical replay.",
      inputSchema: z.strictObject({
        id: z.string().regex(ID_PATTERN),
        title: z.string().min(1).max(120),
        lane: z.string().regex(ID_PATTERN),
        status: z.enum(RECORDED_VERDICTS),
        completedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
        summary: z.string().min(1).max(2000),
        evidence: EXTERNAL_EVIDENCE_INPUT,
        question: z.string().max(2000).optional(),
        dataset: z.string().max(2000).optional(),
        model: z.string().max(2000).optional(),
        after: z.array(z.string().min(1)).optional(),
      }),
      annotations: { readOnlyHint: false, idempotentHint: true },
      async run(args, ctx) {
        const after = args.after?.length ? [...new Set(args.after)] : undefined;
        return runCanvasOps(
          ctx,
          [
            {
              op: "record-external",
              card: {
                id: args.id,
                title: args.title,
                lane: args.lane,
                status: args.status,
                completedOn: args.completedOn,
                summary: args.summary,
                evidence: args.evidence,
                ...(args.question !== undefined ? { question: args.question } : {}),
                ...(args.dataset !== undefined ? { dataset: args.dataset } : {}),
                ...(args.model !== undefined ? { model: args.model } : {}),
              },
              ...(after ? { after } : {}),
            },
          ],
          args.id,
        );
      },
    }),
    defineTool({
      name: "experiments_edit_card",
      description: "Update metadata fields (title, lane, question, dataset, model) on a planned Experiment Map card.",
      inputSchema: z.strictObject({
        id: z.string().min(1),
        title: z.string().optional(),
        lane: z.string().optional(),
        question: z.string().optional(),
        dataset: z.string().optional(),
        model: z.string().optional(),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        const { id, ...fields } = args;
        if (Object.keys(fields).length === 0) return fail("Provide at least one field to update.");
        return runCanvasOps(ctx, [{ op: "edit-card", id, fields }], id);
      },
    }),
    defineTool({
      name: "experiments_set_spec",
      description:
        "Attach a runnable experiment spec to a planned card. Clears any prior approval so the author must approve the new spec hash on /experiments before any run starts.",
      inputSchema: z.strictObject({
        id: z.string().min(1),
        spec: SPEC_INPUT,
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return runCanvasOps(ctx, [{ op: "set-spec", id: args.id, spec: args.spec }], args.id);
      },
    }),
    defineTool({
      name: "experiments_link_run",
      description:
        "Record a launched or completed run on an approved planned card. Refuses any run whose spec_hash does not match the author's approval or whose counts are below 5.",
      inputSchema: z.strictObject({
        id: z.string().min(1),
        run: RUN_INPUT,
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return runCanvasOps(ctx, [{ op: "link-run", id: args.id, run: args.run }], args.id);
      },
    }),
    defineTool({
      name: "experiments_set_status",
      description:
        "Record a verdict status on a planned Experiment Map card (open, pass, fail, killed, void, not-run). Approvals remain author-only in the UI.",
      inputSchema: z.strictObject({
        id: z.string().min(1),
        status: z.enum(VERDICTS),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return runCanvasOps(ctx, [{ op: "set-status", id: args.id, status: args.status }], args.id);
      },
    }),
    defineTool({
      name: "experiments_add_note",
      description:
        "Append a short log note to a card (when cardId is set) or create a sticky note on the Experiment Map board. Enforces privacy rules.",
      inputSchema: z.strictObject({
        text: z.string().min(1).max(2000),
        cardId: z.string().min(1).optional(),
        tint: z.enum(TINTS).optional(),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        if (args.cardId) {
          return runCanvasOps(ctx, [{ op: "log", id: args.cardId, text: args.text }], args.cardId);
        }
        const id = `n-${randomBytes(4).toString("hex")}`;
        return runCanvasOps(ctx, [{ op: "add-sticky", id, text: args.text, tint: args.tint ?? "yellow" }]);
      },
    }),
    defineTool({
      name: "experiments_add_lane",
      description: "Add an extra swimlane to the Experiment Map board.",
      inputSchema: z.strictObject({
        id: z.string().min(1),
        label: z.string().min(1).max(60),
        summary: z.string().max(300).optional(),
      }),
      annotations: { readOnlyHint: false },
      async run(args, ctx) {
        return runCanvasOps(ctx, [
          { op: "add-lane", lane: { id: args.id, label: args.label, summary: args.summary ?? "" } },
        ]);
      },
    }),
    defineTool({
      name: "experiments_check",
      description: "Validate the Experiment Map for schema, integrity and privacy compliance.",
      inputSchema: z.strictObject({}),
      annotations: { readOnlyHint: true },
      async run(_args, ctx) {
        try {
          await ctx.experiments.read();
          return ok({ ok: true, message: "canvas ok" });
        } catch (error) {
          if (error instanceof WorkspaceUnavailable) throw error;
          const errors = error instanceof CanvasError ? error.errors : [(error as Error).message];
          return fail(errors.join("\n"), { ok: false, errors });
        }
      },
    }),
  ];
}
