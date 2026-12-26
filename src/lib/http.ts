import type { z } from "zod";
import { WorkspaceUnavailable } from "./workspace/index.ts";
import { workspaceUnavailableResponse } from "./workspace/http.ts";

export function jsonError(status: number, message: string): Response {
  return Response.json({ error: message }, { status });
}

const LOCAL_HOST = /^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

export function localOnly(request: Request): Response | null {
  const host = request.headers.get("host");
  if (!host || !LOCAL_HOST.test(host)) return jsonError(403, "This app answers only on localhost.");
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin" && site !== "none") return jsonError(403, "This request comes from another site.");
  const origin = request.headers.get("origin");
  if (origin !== null && origin.toLowerCase() !== `http://${host.toLowerCase()}`) {
    return jsonError(403, "This request comes from another origin.");
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    const type = request.headers.get("content-type")?.split(";")[0].trim().toLowerCase();
    if (type !== "application/json") return jsonError(403, "Send the request as application/json.");
  }
  return null;
}

export const DRAIN_LIMIT_BYTES = 32_000_000;
const DRAIN_TIMEOUT_MS = 2_000;

type DrainOutcome = "ended" | "errored" | "capped";

async function drain(reader: ReadableStreamDefaultReader<Uint8Array>, size: number): Promise<void> {
  const stopAt = performance.now() + DRAIN_TIMEOUT_MS;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<DrainOutcome>((resolve) => { timer = setTimeout(() => resolve("capped"), DRAIN_TIMEOUT_MS); });
  const discard: Promise<DrainOutcome> = (async () => {
    try {
      while (size < DRAIN_LIMIT_BYTES && performance.now() < stopAt) {
        const { value, done } = await reader.read();
        if (done) return "ended";
        size += value.byteLength;
      }
      return "capped";
    } catch {
      return "errored";
    }
  })();
  try {
    if (await Promise.race([discard, deadline]) === "capped") void reader.cancel().catch(() => undefined);
  } finally {
    clearTimeout(timer);
  }
}

export async function readBoundedText(
  request: Request,
  byteLimit: number,
  { tooLarge = "This request is too large.", unreadable = "The request body is not valid JSON." } = {},
): Promise<{ ok: true; text: string } | { ok: false; status: 400 | 413; message: string }> {
  try {
    const reader = request.body?.getReader();
    if (!reader) return { ok: false, status: 400, message: unreadable };
    try {
      const chunks: Uint8Array[] = [];
      let size = 0;
      for (;;) {
        const { value, done } = await reader.read();
        if (done) return { ok: true, text: Buffer.concat(chunks, size).toString("utf8") };
        size += value.byteLength;
        if (size > byteLimit) {
          chunks.length = 0;
          await drain(reader, size);
          return { ok: false, status: 413, message: tooLarge };
        }
        chunks.push(value);
      }
    } finally {
      reader.releaseLock();
    }
  } catch {
    return { ok: false, status: 400, message: unreadable };
  }
}

export async function parseBody<T extends z.ZodType>(
  request: Request,
  schema: T,
  byteLimit?: number,
): Promise<{ data: z.infer<T> } | { response: Response }> {
  let body: unknown;
  try {
    if (byteLimit === undefined) body = await request.json();
    else {
      const bounded = await readBoundedText(request, byteLimit);
      if (!bounded.ok) return { response: jsonError(bounded.status, bounded.message) };
      body = JSON.parse(bounded.text);
    }
  } catch {
    return { response: jsonError(400, "The request body is not valid JSON.") };
  }
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return { response: jsonError(400, parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; ")) };
  }
  return { data: parsed.data };
}

export function workspaceError(error: unknown, request: Request): Response | null {
  return error instanceof WorkspaceUnavailable ? workspaceUnavailableResponse(error, request.method) : null;
}

export function operationError(error: unknown, request?: Request) {
  if (error instanceof WorkspaceUnavailable) return workspaceUnavailableResponse(error, request?.method);
  const status = error instanceof Error && "status" in error && typeof error.status === "number" &&
    Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500;
  return jsonError(status, error instanceof Error ? error.message : "The request failed.");
}
