import { localOnly } from "@/lib/http";
import { getMcpActivity } from "@/lib/mcp/activity";
import { buildMcpClientConfigs, buildMcpEndpoint } from "@/lib/mcp/client-configs";
import { MCP_SERVER_INFO, mcpCatalogCounts } from "@/lib/mcp/server";
import { workspaceStatus } from "@/lib/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const headers = { "Cache-Control": "no-store" };

function requestOrigin(request: Request): string {
  try {
    const parsed = new URL(request.url);
    const host = request.headers.get("host")?.trim();
    if (host) return `${parsed.protocol}//${host}`;
    return parsed.origin;
  } catch {
    return "http://127.0.0.1:3000";
  }
}

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;

  const origin = requestOrigin(request);
  const endpoint = buildMcpEndpoint(origin);
  const ws = workspaceStatus();
  const counts = await mcpCatalogCounts(ws.kind === "open" ? ws.root : undefined);
  const activity = getMcpActivity(20);
  const clients = buildMcpClientConfigs({ origin });

  return Response.json(
    {
      ok: true,
      server: MCP_SERVER_INFO,
      endpoint,
      stdioCommand: "npm run mcp",
      workspace:
        ws.kind === "open"
          ? { status: "open" as const, name: ws.name, root: ws.root, branch: ws.branch }
          : { status: "unavailable" as const, name: null, root: null, reason: ws.reason, detail: ws.detail },
      counts,
      activity,
      clients,
    },
    { headers },
  );
}
