import { workspaceStorage } from "@/lib/workspace";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import type { BuildId } from "@/lib/latex/types";
import { z } from "zod";
import { jsonError, localOnly, workspaceError } from "@/lib/http";
import { SourceError } from "@/lib/latex/sources";
import { latexWorkspace } from "@/lib/latex/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const buildParam = z.string().regex(/^\d{13}-\d{1,9}$/);
const query = z.object({});

export async function GET(request: Request, context: { params: Promise<{ build: string }> }): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const parsed = buildParam.safeParse((await context.params).build);
  if (!parsed.success || !query.safeParse(Object.fromEntries(new URL(request.url).searchParams)).success) return jsonError(400, "A valid build is required.");
  try {
    const pdf = await latexWorkspace(workspaceStorage()).pdf(parsed.data as BuildId);
    if (!pdf) return jsonError(404, "This build is no longer available.");
    return new Response(Readable.toWeb(createReadStream(pdf.file)) as ReadableStream<Uint8Array>, {
      headers: { "Content-Type": "application/pdf", "Content-Length": String(pdf.bytes), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
    });
  } catch (error) {
    const unavailable = workspaceError(error, request);
    if (unavailable) return unavailable;
    return jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : String(error));
  }
}
