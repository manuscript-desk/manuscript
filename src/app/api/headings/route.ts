import { createHash } from "node:crypto";
import { localOnly, operationError } from "@/lib/http";
import { repoRoot } from "@/lib/repo";
import { headingNodes } from "@/lib/thesis/headings";
import { loadThesis } from "@/lib/thesis/load";

export async function GET(request: Request) {
  const refused = localOnly(request);
  if (refused) return refused;
  try {
    const choices = headingNodes(await loadThesis(repoRoot())).map(({ choice }) => choice);
    const body = JSON.stringify(choices);
    const etag = '"' + createHash("sha256").update(body).digest("hex") + '"';
    const headers = { etag, "cache-control": "private, no-cache", "content-type": "application/json" };
    if (request.headers.get("if-none-match") === etag) return new Response(null, { status: 304, headers });
    return new Response(body, { headers });
  } catch (error) { return operationError(error, request); }
}
