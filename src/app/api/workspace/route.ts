import { z } from "zod";
import { localOnly, parseBody } from "@/lib/http";
import { chooseWorkspace, workspaceStatus } from "@/lib/workspace";

const choice = z.strictObject({ root: z.string().min(1) });
const headers = { "Cache-Control": "no-store" };

export function GET(request: Request): Response {
  return localOnly(request) ?? Response.json(workspaceStatus(), { headers });
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, choice, 16 * 1024);
  if ("response" in parsed) return parsed.response;
  const result = chooseWorkspace(parsed.data.root);
  return Response.json(result, { status: result.ok ? 200 : 400, headers });
}
