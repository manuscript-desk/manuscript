import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { SourceError } from "@/lib/latex/sources";
import { saveTitle } from "@/lib/title/service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const schema = z
  .object({ title: z.string().max(1000).optional(), subtitle: z.string().max(1000).optional() })
  .refine((body) => body.title !== undefined || body.subtitle !== undefined, "Change the title or the subtitle.");

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, schema);
  if ("response" in parsed) return parsed.response;
  try {
    return Response.json(await saveTitle(workspaceStorage(), parsed.data));
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : "Could not save the title.");
  }
}
