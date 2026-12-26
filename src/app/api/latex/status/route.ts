import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, workspaceError } from "@/lib/http";
import { SourceError } from "@/lib/latex/sources";
import { latexWorkspace } from "@/lib/latex/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({});

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = schema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return jsonError(400, "Invalid query.");
  try {
    return Response.json(await latexWorkspace(workspaceStorage()).status());
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : String(error));
  }
}
