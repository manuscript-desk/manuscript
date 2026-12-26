import { z } from "zod";
import { jsonError, localOnly, operationError, parseBody, workspaceError } from "@/lib/http";
import { RunLockedError } from "@/lib/lock";
import { capture, list, snapshotKinds } from "@/lib/history";
import { workspaceStorage } from "@/lib/workspace";

const filters = z.object({
  path: z.string().min(1).max(4096).optional(),
  kind: z.enum(snapshotKinds).optional(),
  limit: z.coerce.number().int().min(1).max(10_000).optional(),
});
const save = z.strictObject({ label: z.string().trim().max(120).optional() });

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const params = filters.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!params.success) return jsonError(400, "Invalid history filter.");
  try {
    return Response.json({ snapshots: await list(workspaceStorage(), params.data) }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    return workspaceError(error, request) ?? operationError(error);
  }
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const body = await parseBody(request, save, 4096);
  if ("response" in body) return body.response;
  try {
    const snapshot = await capture(workspaceStorage(), { kind: "manual", label: body.data.label || "Saved copy", force: true });
    return Response.json({ snapshot }, { status: 201 });
  } catch (error) {
    return workspaceError(error, request) ?? (error instanceof RunLockedError ? jsonError(409, error.message) : operationError(error));
  }
}
