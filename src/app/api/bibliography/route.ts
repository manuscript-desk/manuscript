import { workspaceStorage } from "@/lib/workspace";
import { z } from "zod";
import { jsonError, localOnly, parseBody, workspaceError } from "@/lib/http";
import { citeKey } from "@/lib/bibliography/cites";
import { bibliography } from "@/lib/bibliography/service";
import type { BibCommand, Revision } from "@/lib/bibliography/types";
import { SourceError } from "@/lib/latex/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const key = z.string().refine((value) => citeKey(value) !== null, "Use a valid citation key.");
const anchor = z.object({ path: z.string().min(1).max(512), line: z.number().int().min(1).max(1_000_000), text: z.string().max(100_000) });
const commands = z.discriminatedUnion("type", [
  z.object({ type: z.literal("cite"), key, at: anchor }),
  z.object({ type: z.literal("uncite"), key, at: anchor.extend({ column: z.number().int().min(0).max(100_000) }) }),
  z.object({ type: z.literal("add"), doi: z.string().min(1).max(512) }),
  z.object({ type: z.literal("remove"), key }),
  z.object({ type: z.literal("undo"), token: z.uuid() }),
]);

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const known = new URL(request.url).searchParams.get("known");
  if (known !== null && !/^[\da-f]{64}$/.test(known)) return jsonError(400, "Use a valid bibliography revision.");
  try { return Response.json(await bibliography(workspaceStorage()).read(known as Revision | null), { headers: { "Cache-Control": "no-store" } }); }
  catch (error) { return workspaceError(error, request) ?? jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : "Could not read the references."); }
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = await parseBody(request, commands);
  if ("response" in parsed) return parsed.response;
  try { return Response.json(await bibliography(workspaceStorage()).run(parsed.data as BibCommand)); }
  catch (error) { return workspaceError(error, request) ?? jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : "Could not change the references."); }
}
