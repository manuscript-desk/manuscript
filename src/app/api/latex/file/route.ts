import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { SourceError } from "@/lib/latex/sources";
import { latexWorkspace } from "@/lib/latex/workspace";
import type { SaveRequest, SourcePath } from "@/lib/latex/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const pathString = z.string().min(1).max(512);
const query = z.object({ path: pathString });
const saveBody = z.object({ path: pathString, base: z.string().max(2_000_000), text: z.string().max(2_000_000), onConflict: z.enum(["refuse", "mine"]).default("refuse") });

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = query.safeParse(Object.fromEntries(new URL(request.url).searchParams));
  if (!parsed.success) return jsonError(400, "A source path is required.");
  try {
    return Response.json(await latexWorkspace(workspaceStorage()).read(parsed.data.path as SourcePath));
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : String(error));
  }
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, saveBody);
  if ("response" in parsed) return parsed.response;
  try {
    return Response.json(await latexWorkspace(workspaceStorage()).save(parsed.data as SaveRequest));
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : String(error));
  }
}
