import http from "node:http";
import https from "node:https";
import readline from "node:readline";
import { isJsonRpcResponse, isWorkspaceUnavailableReply, parseRequest, type RequestId } from "../src/lib/mcp/jsonrpc.ts";

const endpoint = (process.env.MANUSCRIPT_MCP_URL ?? "http://127.0.0.1:3000/api/mcp").replace(/\/+$/, "");
const MAX_ERROR_DETAIL = 200;
const CONTROL_STRIP_RE = /[\p{C}\p{Zl}\p{Zp}\p{Default_Ignorable_Code_Point}]/gu;

class ConnectionClosedError extends Error {}

function forward(payload: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const target = new URL(endpoint);
    const transport = target.protocol === "https:" ? https : http;
    const bytes = Buffer.from(payload, "utf8");
    let connected = false;
    let receivedResponse = false;
    const req = transport.request(
      {
        hostname: target.hostname,
        port: target.port || (target.protocol === "https:" ? 443 : 80),
        path: `${target.pathname}${target.search}`,
        method: "POST",
        headers: {
          "content-type": "application/json",
          accept: "application/json",
          "content-length": bytes.length,
        },
      },
      (res) => {
        receivedResponse = true;
        const status = res.statusCode ?? 0;
        const chunks: Buffer[] = [];
        const finish = () => resolve({ status, body: Buffer.concat(chunks).toString("utf8") });
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.once("end", finish);
        res.on("error", () => {});
        res.once("close", () => {
          if (res.complete) return;
          if (status < 200 || status >= 300) finish();
          else reject(new ConnectionClosedError("Connection closed while reading the Manuscript MCP response."));
        });
      },
    );
    req.on("socket", (socket) => {
      if (!socket.connecting) connected = true;
      else socket.once("connect", () => { connected = true; });
    });
    // A socket write error can arrive while the HTTP response is still being read.
    req.on("error", () => {});
    req.once("close", () => {
      if (receivedResponse) return;
      if (connected) reject(new ConnectionClosedError("Connection closed while sending request to Manuscript MCP endpoint."));
      else reject(new Error("No connection to the Manuscript MCP endpoint."));
    });
    req.end(bytes);
  });
}

function writeLine(obj: unknown): void {
  process.stdout.write(`${JSON.stringify(obj)}\n`);
}

function sameIdMultiset(expected: readonly RequestId[], actual: readonly RequestId[]): boolean {
  if (expected.length !== actual.length) return false;
  const counts = new Map<string, number>();
  const keyOf = (id: RequestId) => `${typeof id}:${String(id)}`;
  for (const id of expected) counts.set(keyOf(id), (counts.get(keyOf(id)) ?? 0) + 1);
  for (const id of actual) {
    const k = keyOf(id);
    const next = (counts.get(k) ?? 0) - 1;
    if (next < 0) return false;
    counts.set(k, next);
  }
  return true;
}

function replyMatchesRequest(decoded: unknown, isBatch: boolean, expectedIds: readonly RequestId[]): boolean {
  if (isBatch) {
    if (!Array.isArray(decoded) || decoded.length === 0 || !decoded.every(isJsonRpcResponse)) return false;
    return sameIdMultiset(expectedIds, decoded.map((item) => item.id));
  }
  if (!isJsonRpcResponse(decoded)) return false;
  return expectedIds.length === 1 && decoded.id === expectedIds[0];
}

function cleanDetail(raw: string): string | null {
  const cleaned = raw.replace(CONTROL_STRIP_RE, " ").replace(/\s+/g, " ").trim();
  if (!cleaned) return null;
  return cleaned.length > MAX_ERROR_DETAIL ? `${cleaned.slice(0, MAX_ERROR_DETAIL)}...` : cleaned;
}

function extractHttpErrorDetail(body: string): string | null {
  try {
    const parsed = JSON.parse(body) as { error?: unknown };
    if (typeof parsed?.error === "string") return cleanDetail(parsed.error);
    if (
      parsed?.error &&
      typeof parsed.error === "object" &&
      !Array.isArray(parsed.error) &&
      typeof (parsed.error as { message?: unknown }).message === "string"
    ) {
      return cleanDetail((parsed.error as { message: string }).message);
    }
  } catch {
    return null;
  }
  return null;
}

function inspectPayload(parsed: unknown) {
  const isBatch = Array.isArray(parsed);
  const messages = (isBatch ? parsed : [parsed]).map(parseRequest);
  const expectedIds = messages.flatMap(item => "reply" in item ? [item.reply.id]
    : item.request.id === undefined ? [] : [item.request.id]);
  return { isBatch, notification: messages.length > 0 && expectedIds.length === 0, expectedIds };
}

function isWorkspaceUnavailableResponse(decoded: unknown): boolean {
  return (Array.isArray(decoded) ? decoded : [decoded]).some(reply =>
    isJsonRpcResponse(reply) && isWorkspaceUnavailableReply(reply));
}

function emitError(isBatch: boolean, expectedIds: readonly RequestId[], code: number, message: string): void {
  if (isBatch && expectedIds.length > 0) {
    writeLine(expectedIds.map((id) => ({ jsonrpc: "2.0", id, error: { code, message } })));
    return;
  }
  writeLine({ jsonrpc: "2.0", id: expectedIds[0] ?? null, error: { code, message } });
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    writeLine({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error: invalid JSON." } });
    return;
  }
  const { isBatch, notification, expectedIds } = inspectPayload(parsed);

  void forward(trimmed).then(
    ({ status, body }) => {
      if (notification || status === 202) return;
      const trimmedBody = body.trim();
      if (((status >= 200 && status < 300) || status === 503) && trimmedBody) {
        try {
          const decoded = JSON.parse(trimmedBody) as unknown;
          if (replyMatchesRequest(decoded, isBatch, expectedIds) &&
              (status !== 503 || isWorkspaceUnavailableResponse(decoded))) {
            writeLine(decoded);
            return;
          }
        } catch {
        }
      }
      const detail = extractHttpErrorDetail(trimmedBody);
      emitError(
        isBatch,
        expectedIds,
        -32603,
        detail
          ? `Manuscript MCP endpoint returned status ${status}: ${detail}`
          : `Manuscript MCP endpoint returned status ${status}.`,
      );
    },
    (error: unknown) => {
      if (notification) return;
      if (error instanceof ConnectionClosedError) {
        emitError(isBatch, expectedIds, -32603, error.message);
        return;
      }
      emitError(
        isBatch,
        expectedIds,
        -32000,
        `Manuscript is not reachable at ${endpoint}. Open Manuscript or run npm run dev.`,
      );
    },
  );
});
