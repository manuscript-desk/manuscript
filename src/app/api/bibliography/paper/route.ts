import { workspaceStorage } from "@/lib/workspace";
import { createReadStream } from "node:fs";
import { Readable } from "node:stream";
import { jsonError, localOnly, workspaceError } from "@/lib/http";
import { citeKey } from "@/lib/bibliography/cites";
import { bibliography } from "@/lib/bibliography/service";
import { SourceError } from "@/lib/latex/sources";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  const key = citeKey(new URL(request.url).searchParams.get("key") ?? "");
  if (!key) return jsonError(400, "Use a valid citation key.");
  try {
    const paper = await bibliography(workspaceStorage()).paper(key);
    if (!paper) return jsonError(404, "This paper is not in the library or is not saved locally.");
    return new Response(Readable.toWeb(createReadStream(paper.file)) as ReadableStream<Uint8Array>, {
      headers: { "Content-Type": "application/pdf", "Content-Length": String(paper.bytes), "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff", "Content-Security-Policy": "sandbox" },
    });
  } catch (error) { return workspaceError(error, request) ?? jsonError(error instanceof SourceError ? error.status : 500, error instanceof Error ? error.message : "Could not open the paper."); }
}
