import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { forgetOxfordSession, getOxfordSessionView, updateOxfordAgeLimit } from "@/lib/browser/oxford-session-service";
import { deleteOxfordSessionSchema, patchOxfordSessionSchema } from "@/lib/browser/oxford-session-types";
import { repoRoot } from "@/lib/repo";

function noStore(response: Response): Response {
  response.headers.set("Cache-Control", "no-store");
  return response;
}

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return noStore(refused);
  try { return noStore(Response.json(await getOxfordSessionView(repoRoot()))); }
  catch (error) { return workspaceError(error, request) ?? noStore(jsonError(503, "The library session status is unavailable.")); }
}

export async function PATCH(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return noStore(refused);
  const body = await parseBody(request, patchOxfordSessionSchema, 1024);
  if ("response" in body) return noStore(jsonError(body.response.status, "Send an age limit from 1 to 90 whole days as JSON."));
  try {
    return noStore(Response.json(await updateOxfordAgeLimit(repoRoot(), body.data.maxAgeDays)));
  } catch (error) { return workspaceError(error, request) ?? noStore(jsonError(503, "Could not save the library session age limit.")); }
}

export async function DELETE(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return noStore(refused);
  const body = await parseBody(request, deleteOxfordSessionSchema, 256);
  if ("response" in body) return noStore(jsonError(body.response.status, "Confirm that you want to forget the library session."));
  try {
    const root = repoRoot();
    const result = await forgetOxfordSession(root);
    if (!result.ok) return noStore(Response.json({ error: result.message, code: result.code }, { status: 409 }));
    return noStore(Response.json(await getOxfordSessionView(root)));
  } catch (error) { return workspaceError(error, request) ?? noStore(jsonError(503, "Could not forget the library session. Try again.")); }
}
