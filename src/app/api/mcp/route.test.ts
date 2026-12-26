import { closeExperimentMaps } from "@/experiment-map/server/store";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardHub, resetBoardHub } from "@/experiment-map/server/hub.ts";
import { DRAIN_LIMIT_BYTES } from "@/lib/http";
import { STYLE_JSON_REL } from "@/lib/figure-style/service";
import { GET, MAX_MCP_BODY_BYTES, POST } from "./route";

const dirs: string[] = [];
const prevRoot = process.env.MANUSCRIPT_ROOT;

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

beforeEach(async () => { process.env.MANUSCRIPT_ROOT = await makeTempDir("manuscript-mcp-route-"); });

afterEach(async () => {
  closeExperimentMaps();
  await resetBoardHub();
  if (prevRoot === undefined) delete process.env.MANUSCRIPT_ROOT;
  else process.env.MANUSCRIPT_ROOT = prevRoot;
  while (dirs.length) {
    await fs.rm(dirs.pop()!, { recursive: true, force: true });
  }
});

function mcpRequest(method: "GET" | "POST", body?: string, headers?: Record<string, string>): Request {
  const merged: Record<string, string> = {
    host: "127.0.0.1:4317",
    ...(method === "POST" ? { "content-type": "application/json" } : {}),
    ...headers,
  };
  return new Request("http://127.0.0.1:4317/api/mcp", {
    method,
    headers: merged,
    ...(body !== undefined ? { body } : {}),
  });
}

function streamRequest(body: ReadableStream<Uint8Array>): Request {
  return new Request("http://127.0.0.1:4317/api/mcp", {
    method: "POST", headers: mcpRequest("POST").headers, body, duplex: "half",
  } as RequestInit);
}

describe("/api/mcp route", () => {
  it("answers GET with 405 and Allow: POST for Streamable HTTP compliance", async () => {
    const res = await GET(mcpRequest("GET"));
    expect(res.status).toBe(405);
    expect(res.headers.get("allow")).toBe("POST");

    const foreign = await GET(mcpRequest("GET", undefined, { host: "evil.example:4317" }));
    expect(foreign.status).toBe(403);
  });

  it("refuses foreign Host, foreign Origin, cross-site sec-fetch-site and text/plain without writing", async () => {
    const root = await makeTempDir("manuscript-mcp-route-");
    await fs.mkdir(path.join(root, "figures"), { recursive: true });
    process.env.MANUSCRIPT_ROOT = root;
    const payload = JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "figures_update_style", arguments: { preset: "academic-thesis" } },
    });

    const cases: Request[] = [
      mcpRequest("POST", payload, { host: "evil.example:4317" }),
      mcpRequest("POST", payload, { origin: "https://evil.example" }),
      mcpRequest("POST", payload, { "sec-fetch-site": "cross-site" }),
      mcpRequest("POST", payload, { "content-type": "text/plain" }),
    ];

    for (const req of cases) {
      const res = await POST(req);
      expect(res.status).toBe(403);
    }

    await expect(fs.stat(path.join(root, STYLE_JSON_REL))).rejects.toThrow();
  });

  it("returns 413 on oversized bodies, -32700 on invalid JSON, -32600 on empty batch and 202 on notifications", async () => {
    expect(MAX_MCP_BODY_BYTES).toBe(12_000_000);
    const tooBig = await POST(mcpRequest("POST", "a".repeat(12_000_001)));
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: "MCP request body is too large." });

    const parseErr = await POST(mcpRequest("POST", "{not-json"));
    expect(parseErr.status).toBe(400);
    const parseBody = (await parseErr.json()) as { error: { code: number } };
    expect(parseBody.error.code).toBe(-32700);

    const emptyBatch = await POST(mcpRequest("POST", "[]"));
    expect(emptyBatch.status).toBe(400);
    const emptyBody = (await emptyBatch.json()) as { error: { code: number } };
    expect(emptyBody.error.code).toBe(-32600);

    const notif = await POST(mcpRequest("POST", JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })));
    expect(notif.status).toBe(202);

    const notifBatch = await POST(
      mcpRequest("POST", JSON.stringify([{ jsonrpc: "2.0", method: "notifications/initialized" }])),
    );
    expect(notifBatch.status).toBe(202);
  });

  it.each([2_100_000, 8_000_000])("accepts a JSON-RPC body containing %i bytes encoded as base64", async (bytes) => {
    const id = "café";
    const payload = Buffer.from(JSON.stringify({ jsonrpc: "2.0", method: "ping", id, params: { data: Buffer.alloc(bytes).toString("base64") } }));
    const split = payload.indexOf(Buffer.from("é")) + 1;
    const res = await POST(streamRequest(new ReadableStream({ start(controller) {
      controller.enqueue(payload.subarray(0, split));
      controller.enqueue(payload.subarray(split));
      controller.close();
    } })));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ jsonrpc: "2.0", id, result: {} });
  });

  it("cancels an oversized stream after draining to 32 MB", async () => {
    const chunk = new Uint8Array(1_000_000);
    const cancel = vi.fn();
    let bytesRead = 0;
    const res = await POST(streamRequest(new ReadableStream({ pull(controller) {
      bytesRead += chunk.byteLength;
      if (bytesRead <= 33_000_000) controller.enqueue(chunk);
      else controller.close();
    }, cancel }, { highWaterMark: 0 })));
    expect(res.status).toBe(413);
    expect(DRAIN_LIMIT_BYTES).toBe(32_000_000);
    expect(bytesRead).toBe(32_000_000);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it("cancels a stalled oversized stream after two seconds without waiting for cancellation to finish", async () => {
    vi.useFakeTimers();
    try {
      const cancel = vi.fn(() => new Promise<void>(() => {}));
      const response = POST(streamRequest(new ReadableStream({ start(controller) {
        controller.enqueue(new Uint8Array(12_000_001));
      }, cancel })));
      await vi.advanceTimersByTimeAsync(1_999);
      expect(cancel).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect((await response).status).toBe(413);
      expect(cancel).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it("distinguishes a failed read from an oversized body with a failed drain", async () => {
    for (const [size, status, error] of [
      [1, 400, "Could not read MCP request body."],
      [12_000_001, 413, "MCP request body is too large."],
    ] as const) {
      let first = true;
      const res = await POST(streamRequest(new ReadableStream({ pull(controller) {
        if (first) { first = false; controller.enqueue(new Uint8Array(size)); }
        else controller.error(new Error("Read failed."));
      } }, { highWaterMark: 0 })));
      expect(res.status).toBe(status);
      expect(await res.json()).toEqual({ error });
    }
  });

  it("shares the same canvas directory as boardHub when MANUSCRIPT_ROOT points elsewhere", async () => {
    const foreignRoot = await fs.realpath(await makeTempDir("manuscript-mcp-root-"));
    const appDir = await fs.realpath(await makeTempDir("manuscript-mcp-cwd-"));
    process.env.MANUSCRIPT_ROOT = foreignRoot;

    const prevCwd = process.cwd();
    process.chdir(appDir);
    try {
      await resetBoardHub();
      const hub = boardHub();
      await hub.ready;
      expect(hub.workspace.root).toBe(foreignRoot);

      const res = await POST(
        mcpRequest(
          "POST",
          JSON.stringify({
            jsonrpc: "2.0",
            id: 7,
            method: "tools/call",
            params: {
              name: "experiments_add_card",
              arguments: { id: "parity-card", title: "Canvas parity card", lane: "other" },
            },
          }),
        ),
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { result: { isError?: boolean } };
      expect(body.result.isError).toBeUndefined();

      expect((await hub.map.read()).cards.map(c => c.id)).toEqual(["parity-card"]);
      expect(await fs.readdir(appDir)).toEqual([]);
      await expect(fs.stat(path.join(foreignRoot, "manuscript", "canvas", "cards", "parity-card.json"))).rejects.toThrow();
    } finally {
      await resetBoardHub();
      process.chdir(prevCwd);
    }
  });
});
