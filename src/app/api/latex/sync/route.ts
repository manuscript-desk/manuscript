import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { SourceError } from "@/lib/latex/sources";
import { latexWorkspace } from "@/lib/latex/workspace";
import type { SyncRequest } from "@/lib/latex/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pathString = z.string().min(1).max(512);
const buildParam = z.string().regex(/^\d{13}-\d{1,9}$/);
const schema = z.discriminatedUnion("to", [
  z.object({ to: z.literal("pdf"), build: buildParam, path: pathString, line: z.number().int().min(1), column: z.number().int().min(0) }),
  z.object({ to: z.literal("source"), build: buildParam, page: z.number().int().min(1), x: z.number().finite().min(0), y: z.number().finite().min(0) }),
]);

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, schema);
  if ("response" in parsed) return parsed.response;
  try {
    return Response.json(await latexWorkspace(workspaceStorage()).sync(parsed.data as SyncRequest));
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : String(error));
  }
}
