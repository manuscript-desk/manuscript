import { z } from "zod";
import { jsonError, localOnly, operationError, parseBody } from "../../../../lib/http";
import { existingResearchBrowser } from "../../../../lib/browser/engine";
import { deskPlace } from "../../../../lib/browser/window-place";
import { repoRoot } from "../../../../lib/repo";

// The author's two buttons; neither widens the wall or ends a hand-over as reached, so nothing here grants the agent a privilege.
// Show window may bring the desk's own window and screen, so the engine can place the research window beside the desk.
const bodySchema = z.discriminatedUnion("action", [
  z.object({ id: z.uuid(), action: z.literal("skip") }).strict(),
  z.object({ id: z.uuid(), action: z.literal("show"), desk: deskPlace.optional() }).strict(),
]);

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const body = await parseBody(request, bodySchema);
  if ("response" in body) return body.response;
  try {
    const engine = existingResearchBrowser(repoRoot());
    if (body.data.action === "skip") {
      if (!engine?.skipHandover(body.data.id)) return jsonError(404, "No hand-over with that id is open.");
      return Response.json({ ok: true });
    }
    const shown = await engine?.showWindow(body.data.id, body.data.desk);
    if (!shown) return jsonError(404, "No hand-over with that id is open.");
    return Response.json({ ok: true, side: shown.side });
  } catch (error) { return operationError(error, request); }
}
