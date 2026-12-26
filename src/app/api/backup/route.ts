import { localOnly, operationError, parseBody } from "@/lib/http";
import { backup, BACKUP_ACTION } from "@/lib/backup";
import { workspace } from "@/lib/workspace";

const noStore = { headers: { "Cache-Control": "no-store" } };

export function GET(request: Request): Response {
  const refused = localOnly(request);
  if (refused) return refused;
  try {
    return Response.json(backup(workspace()).status(), noStore);
  } catch (error) { return operationError(error, request); }
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, BACKUP_ACTION, 1024);
  if ("response" in parsed) return parsed.response;
  try {
    return Response.json(await backup(workspace()).act(parsed.data), noStore);
  } catch (error) { return operationError(error, request); }
}
