import path from "node:path";
import { serveFigure } from "@/experiment-map/server/figures";
import { operationError } from "@/lib/http";
import { repoRoot } from "@/lib/repo";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ path: string[] }> }): Promise<Response> {
  const { path: segments } = await context.params;
  try { return await serveFigure(request, () => path.join(repoRoot(), "figures"), segments); }
  catch (error) { return operationError(error, request); }
}
