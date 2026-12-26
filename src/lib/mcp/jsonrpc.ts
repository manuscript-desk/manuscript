export type RequestId = string | number | null;

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: RequestId;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: RequestId;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export const isRequestId = (id: unknown): id is RequestId =>
  id === null || typeof id === "string" || (typeof id === "number" && Number.isFinite(id));

export function rpcError(id: RequestId, code: number, message: string, data?: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, error: { code, message, ...(data !== undefined ? { data } : {}) } };
}

export function parseRequest(message: unknown): { request: JsonRpcRequest } | { reply: JsonRpcResponse } {
  if (!message || typeof message !== "object" || Array.isArray(message)) {
    return { reply: rpcError(null, -32600, "Invalid JSON-RPC request.") };
  }
  const req = message as Record<string, unknown>;
  if (req.jsonrpc !== "2.0" || typeof req.method !== "string" ||
      ("id" in req && !isRequestId(req.id)) ||
      ("params" in req && (!req.params || typeof req.params !== "object"))) {
    return { reply: rpcError(isRequestId(req.id) ? req.id : null, -32600, "Invalid JSON-RPC 2.0 envelope.") };
  }
  return { request: req as unknown as JsonRpcRequest };
}

export function isJsonRpcResponse(value: unknown): value is JsonRpcResponse {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  if (record.jsonrpc !== "2.0" || !isRequestId(record.id)) return false;
  if ("result" in record) return !("error" in record);
  if (!record.error || typeof record.error !== "object" || Array.isArray(record.error)) return false;
  const err = record.error as Record<string, unknown>;
  return Number.isInteger(err.code) && typeof err.message === "string";
}

export function isWorkspaceUnavailableReply(reply: JsonRpcResponse): boolean {
  const err = reply.error;
  if (err?.code !== -32001 || !err.data || typeof err.data !== "object" || Array.isArray(err.data)) return false;
  const data = err.data as Record<string, unknown>;
  return data.code === "workspace-unavailable" && typeof data.reason === "string" && data.detail === err.message;
}
