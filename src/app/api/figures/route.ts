import { workspaceStorage } from "@/lib/workspace";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { FigureCommandSchema, toFigureCommand } from "@/lib/figures/commands";
import { figures } from "@/lib/figures/service";
import { REQUEST_LIMIT_BYTES } from "@/lib/figures/names";
import type { FigureRevision } from "@/lib/figures/types";
import { SourceError } from "@/lib/latex/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request); if (refused) return refused;
  const known = new URL(request.url).searchParams.get("known");
  if (known !== null && !/^[\da-f]{64}$/.test(known)) return jsonError(400, "Use a valid figure revision.");
  try { return Response.json(await figures(workspaceStorage()).read(known as FigureRevision | null), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return workspaceError(error, request) ?? jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : "Could not read the figures."); }
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request); if (refused) return refused;
  const parsed = await parseBody(request, FigureCommandSchema, REQUEST_LIMIT_BYTES);
  if ("response" in parsed) return parsed.response;
  try { return Response.json(await figures(workspaceStorage()).run(toFigureCommand(parsed.data))); }
  catch (error) { return workspaceError(error, request) ?? jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : "Could not change the figures."); }
}
