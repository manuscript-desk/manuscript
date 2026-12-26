import { localOnly, operationError } from "../../../../lib/http";
import { existingResearchBrowser } from "../../../../lib/browser/engine";
import type { SessionView } from "../../../../lib/browser/session";
import { repoRoot } from "../../../../lib/repo";

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  try {
    const view: SessionView = existingResearchBrowser(repoRoot())?.session() ?? { state: "idle" };
    return Response.json(view, { headers: { "Cache-Control": "no-store" } });
  } catch (error) { return operationError(error, request); }
}
