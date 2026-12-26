import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { POST as mcpPost } from "../route";
import { GET as statusGet } from "./route";
import { resetMcpActivity } from "@/lib/mcp/activity";
import { resetWorkspaceCache } from "@/lib/workspace";

let root: string;

beforeEach(async () => {
  resetMcpActivity();
  resetWorkspaceCache();
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "mcp-status-test-")));
  await fs.mkdir(path.join(root, "thesis/plans"), { recursive: true });
  await fs.mkdir(path.join(root, "thesis/prose"), { recursive: true });
  await fs.writeFile(path.join(root, "thesis/main.tex"), "\\pagenumbering{arabic}\n\\include{prose/one}\n");
  await fs.writeFile(path.join(root, "thesis/plans/one.tex"), "\\chapter{One}\\label{chap:one}\n");
  await fs.writeFile(path.join(root, "thesis/prose/one.tex"), "\\chapter{One}\\label{chap:one}\n");
  vi.stubEnv("MANUSCRIPT_ROOT", root);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  resetWorkspaceCache();
  resetMcpActivity();
  await fs.rm(root, { recursive: true, force: true });
});

it("refuses cross-site or non-loopback requests", async () => {
  const crossSite = await statusGet(
    new Request("http://127.0.0.1:3000/api/mcp/status", {
      headers: { host: "127.0.0.1:3000", "sec-fetch-site": "cross-site" },
    }),
  );
  expect(crossSite.status).toBe(403);

  const remoteHost = await statusGet(
    new Request("http://evil.example/api/mcp/status", {
      headers: { host: "evil.example" },
    }),
  );
  expect(remoteHost.status).toBe(403);
});

it("returns server info, dynamic origin client configs, counts and live MCP activity", async () => {
  const initReply = await mcpPost(
    new Request("http://127.0.0.1:4123/api/mcp", {
      method: "POST",
      headers: { host: "127.0.0.1:4123", "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-11-25",
          clientInfo: { name: "Claude Code", version: "2.0.0" },
        },
      }),
    }),
  );
  expect(initReply.status).toBe(200);

  const callReply = await mcpPost(
    new Request("http://127.0.0.1:4123/api/mcp", {
      method: "POST",
      headers: { host: "127.0.0.1:4123", "content-type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/call",
        params: { name: "thesis_get_map", arguments: {} },
      }),
    }),
  );
  expect(callReply.status).toBe(200);

  const statusReply = await statusGet(
    new Request("http://127.0.0.1:4123/api/mcp/status", {
      headers: { host: "127.0.0.1:4123" },
    }),
  );
  expect(statusReply.status).toBe(200);
  expect(statusReply.headers.get("cache-control")).toBe("no-store");

  const body = await statusReply.json();
  expect(body).toMatchObject({
    ok: true,
    server: { name: "manuscript", version: "0.1.0" },
    endpoint: "http://127.0.0.1:4123/api/mcp",
    workspace: { status: "open", root },
    counts: { tools: 27, resources: 6, prompts: 4, skills: 5 },
  });
  expect(body.clients.map((client: { id: string }) => client.id)).toEqual(["claude-code", "codex", "cursor"]);
  expect(body.clients[0].snippets[0].content).toContain("http://127.0.0.1:4123/api/mcp");
  expect(body.activity.connectedClients).toEqual([
    expect.objectContaining({ name: "Claude Code", version: "2.0.0", protocolVersion: "2025-11-25", requests: 1 }),
  ]);
  expect(body.activity.recentCalls.map((call: { method: string; toolName: string | null }) => [call.method, call.toolName])).toEqual([
    ["tools/call", "thesis_get_map"],
    ["initialize", null],
  ]);
  expect(body.activity.recentCalls[0].ok).toBe(true);
});

it("reports unavailable workspace gracefully without failing with HTTP 500", async () => {
  vi.stubEnv("MANUSCRIPT_ROOT", path.join(root, "does-not-exist"));
  resetWorkspaceCache();
  const statusReply = await statusGet(
    new Request("http://127.0.0.1:3000/api/mcp/status", {
      headers: { host: "127.0.0.1:3000" },
    }),
  );
  expect(statusReply.status).toBe(200);
  const body = await statusReply.json();
  expect(body.ok).toBe(true);
  expect(body.workspace.status).toBe("unavailable");
  expect(body.counts.tools).toBe(27);
  expect(body.clients).toHaveLength(3);
});
