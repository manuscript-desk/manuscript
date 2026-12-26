import { experimentMap } from "@/experiment-map/server/store";
import { jsonError, localOnly, readBoundedText } from "@/lib/http";
import { REQUEST_LIMIT_BYTES } from "@/lib/figures/names";
import { parseRequest, rpcError, type JsonRpcResponse } from "@/lib/mcp/jsonrpc";
import { handleMcpRequest } from "@/lib/mcp/server";
import { workspaceUnavailableData } from "@/lib/workspace/http";
import { openStorage, workspace, WorkspaceUnavailable } from "@/lib/workspace";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const MAX_MCP_BODY_BYTES = REQUEST_LIMIT_BYTES;

function mcpContext() {
  const ws = workspace();
  return { root: ws.root, storage: openStorage(ws), experiments: experimentMap(ws) };
}

export async function GET(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;
  return Response.json(
    { error: "Use POST for Manuscript MCP JSON-RPC requests." },
    { status: 405, headers: { Allow: "POST", "Cache-Control": "no-store" } },
  );
}

export async function POST(request: Request): Promise<Response> {
  const refused = localOnly(request);
  if (refused) return refused;

  if (!request.body) return Response.json(rpcError(null, -32700, "Parse error: invalid JSON."), { status: 400 });
  const raw = await readBoundedText(request, MAX_MCP_BODY_BYTES, {
    tooLarge: "MCP request body is too large.",
    unreadable: "Could not read MCP request body.",
  });
  if (!raw.ok) return jsonError(raw.status, raw.message);

  let body: unknown;
  try {
    body = JSON.parse(raw.text);
  } catch {
    return Response.json(rpcError(null, -32700, "Parse error: invalid JSON."), { status: 400 });
  }

  const headers = { "Cache-Control": "no-store" };
  const batch = Array.isArray(body) ? body : null;
  if (batch?.length === 0) {
    return Response.json(rpcError(null, -32600, "Empty JSON-RPC batch."), { status: 400, headers });
  }
  const requests = (batch ?? [body]).map(parseRequest);
  const replies: JsonRpcResponse[] = [];
  let context: ReturnType<typeof mcpContext> | undefined;
  let unavailable = false;
  for (const item of requests) {
    if ("reply" in item) {
      replies.push(item.reply);
      continue;
    }
    const { id } = item.request;
    try {
      const reply = await handleMcpRequest(context ??= mcpContext(), item.request);
      if (reply !== null) replies.push(reply);
    } catch (error) {
      if (id === undefined) continue;
      if (error instanceof WorkspaceUnavailable) {
        unavailable = true;
        const data = workspaceUnavailableData(error);
        replies.push(rpcError(id, -32001, data.detail, data));
      } else {
        replies.push(rpcError(id, -32603, error instanceof Error ? error.message : "Internal MCP error."));
      }
    }
  }
  if (replies.length === 0) return new Response(null, { status: 202, headers });
  return Response.json(batch ? replies : replies[0], { status: unavailable ? 503 : 200, headers });
}
