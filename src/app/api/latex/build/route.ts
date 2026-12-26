import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { SourceError } from "@/lib/latex/sources";
import { latexWorkspace } from "@/lib/latex/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z.object({ fresh: z.boolean().default(false) });

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, schema);
  if ("response" in parsed) return parsed.response;
  try {
    return Response.json(latexWorkspace(workspaceStorage()).build(parsed.data));
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : String(error));
  }
}
