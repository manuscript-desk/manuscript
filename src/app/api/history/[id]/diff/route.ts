import { jsonError, localOnly, operationError, workspaceError } from "@/lib/http";
import { diff } from "@/lib/history";
import { workspaceStorage } from "@/lib/workspace";

export async function GET(request: Request, context: RouteContext<"/api/history/[id]/diff">): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const { id } = await context.params;
  const path = new URL(request.url).searchParams.get("path");
  if (path !== null && (!path || path.length > 4096)) return jsonError(400, "Invalid history path.");
  try {
    return Response.json({ files: await diff(workspaceStorage(), id, "working", path === null ? undefined : [path]) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return workspaceError(error, request) ?? operationError(error);
  }
}
