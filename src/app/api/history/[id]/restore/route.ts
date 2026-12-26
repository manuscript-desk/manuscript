import { z } from "zod";
import { jsonError, localOnly, operationError, parseBody, workspaceError } from "@/lib/http";
import { RunLockedError } from "@/lib/lock";
import { restore } from "@/lib/history";
import { workspaceStorage } from "@/lib/workspace";

const replace = z.strictObject({ paths: z.array(z.string().min(1).max(4096)).min(1).max(200).optional() });

export async function POST(request: Request, context: RouteContext<"/api/history/[id]/restore">): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const { id } = await context.params;
  const body = await parseBody(request, replace, 128 * 1024);
  if ("response" in body) return body.response;
  try {
    return Response.json(await restore(workspaceStorage(), id, body.data.paths));
  } catch (error) {
    return workspaceError(error, request) ?? (error instanceof RunLockedError ? jsonError(409, error.message) : operationError(error));
  }
}
