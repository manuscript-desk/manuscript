import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { FigureStyleSchema, renderMplStyle, renderPythonHelper } from "@/lib/figure-style/schema";
import { readFigureStyle, saveFigureStyle } from "@/lib/figure-style/service";
import { repoRoot } from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const PutBodySchema = z.strictObject({
  spec: FigureStyleSchema,
  base: z.string().min(1).optional(),
});

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  try {
    const stored = await readFigureStyle(repoRoot());
    return Response.json(
      {
        ...stored,
        mplstyle: renderMplStyle(stored.spec),
        pythonHelper: renderPythonHelper(stored.spec),
      },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(500, error instanceof Error ? error.message : "Could not read the figure style.");
  }
}

export async function PUT(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, PutBodySchema, 64_000);
  if ("response" in parsed) return parsed.response;
  const { spec, base } = parsed.data;
  try {
    const outcome = await saveFigureStyle(workspaceStorage(), spec, base ? { base } : undefined);
    if (outcome.status === "held") {
      return Response.json(
        {
          error: `Another write is in progress (${outcome.sectionId}). Try again.`,
          held: true,
          sectionId: outcome.sectionId,
        },
        { status: 409 },
      );
    }
    if (outcome.status === "conflict") {
      return Response.json(
        {
          error: "figures/style.json changed on disk since this page loaded. Reload or overwrite.",
          conflict: true,
          current: outcome.current,
        },
        { status: 409 },
      );
    }
    const { spec: savedSpec, revision, seeded, paths } = outcome;
    return Response.json({
      spec: savedSpec,
      revision,
      seeded,
      paths,
      mplstyle: renderMplStyle(savedSpec),
      pythonHelper: renderPythonHelper(savedSpec),
    });
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(500, error instanceof Error ? error.message : "Could not save the figure style.");
  }
}
