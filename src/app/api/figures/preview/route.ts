import { workspaceStorage } from "@/lib/workspace";
import { operationError } from "@/lib/http";
import { crossSite, guardPasses, listenPort } from "@/experiment-map/server/guards";
import { isPdfPreviewPath, pdfPreviews, type PdfPreviewService } from "@/lib/figures/preview";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

export async function serveFigurePreview(request: Request, service: Pick<PdfPreviewService, "get">): Promise<Response> {
  if (!guardPasses("GET", request.headers, listenPort()) || crossSite(request.headers)) return new Response(null, { status: 403 });
  const file = new URL(request.url).searchParams.get("path");
  if (!file || !isPdfPreviewPath(file)) return new Response(null, { status: 404 });
  const result = await service.get(file, request.signal);
  switch (result.status) {
    case "not-found": return new Response(null, { status: 404 });
    case "failed": return new Response(null, { status: 422, headers: { "cache-control": "no-cache" } });
    case "busy":
      return new Response(null, { status: 503, headers: { "cache-control": "no-store", "x-preview-reason": "busy" } });
    case "unavailable": {
      const headers: Record<string, string> = {
        "cache-control": "no-store",
        "x-preview-reason": result.reason === "cooldown" ? "cooldown" : "unavailable",
      };
      if (result.reason === "cooldown" && result.retryAfterSeconds !== undefined) {
        headers["retry-after"] = String(result.retryAfterSeconds);
      }
      return new Response(null, { status: 503, headers });
    }
    case "ok": {
      const etag = `"${result.etag}"`;
      const headers = { etag, "cache-control": "no-cache", "x-content-type-options": "nosniff" };
      const matches = request.headers.get("if-none-match")?.split(",").some((part) => {
        const tag = part.trim().replace(/^W\//, "");
        return tag === etag || tag === result.etag || tag === "*";
      });
      if (matches) return new Response(null, { status: 304, headers });
      return new Response(new Uint8Array(result.png), { headers: { ...headers, "content-type": "image/png" } });
    }
  }
}

export async function GET(request: Request): Promise<Response> {
  try { return await serveFigurePreview(request, { get: (file, signal) => pdfPreviews(workspaceStorage()).get(file, signal) }); }
  catch (error) { return operationError(error, request); }
}
