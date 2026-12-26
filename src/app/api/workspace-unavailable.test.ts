import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { handleBoardApi } from "@/experiment-map/server/api";
import { resetBoardHub } from "@/experiment-map/server/hub";
import { closeExperimentMaps, experimentMap } from "@/experiment-map/server/store";
import * as dictionary from "@/lib/latex/dictionary";
import { resetWorkspaceCache, workspace, WorkspaceUnavailable } from "@/lib/workspace";
import { GET as backupGet, POST as backupPost } from "./backup/route";
import { GET as headings } from "./headings/route";
import { GET as history, POST as saveCopy } from "./history/route";
import { GET as compareVersion } from "./history/[id]/diff/route";
import { POST as restoreVersion } from "./history/[id]/restore/route";
import { POST as mcp } from "./mcp/route";

let fixture: string;
const host = "127.0.0.1:4317";
const detail = "Storage is busy. Try again.";
const rpc = (method: string, id?: number | null) => ({ jsonrpc: "2.0", method, id });
const req = (url: string, method = "GET", payload?: unknown, headers?: HeadersInit) =>
  new Request(`http://${host}${url}`, { method, headers: { host, "content-type": "application/json", ...headers },
    body: payload === undefined ? undefined : JSON.stringify(payload) });
const sendRpc = (payload: unknown) => mcp(req("/api/mcp", "POST", payload));

beforeEach(async () => {
  fixture = await fs.mkdtemp(path.join(os.tmpdir(), "workspace-unavailable-"));
  vi.stubEnv("MANUSCRIPT_ROOT", path.join(fixture, "missing"));
  vi.stubEnv("PORT", "4317");
});
afterEach(async () => {
  await resetBoardHub();
  closeExperimentMaps();
  resetWorkspaceCache();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(fixture, { recursive: true, force: true });
});

it("returns the same structured no-store 503 from backup, history and headings", async () => {
  const id = "a".repeat(40);
  const context = { params: Promise.resolve({ id }) };
  for (const res of [
    backupGet(req("/api/backup")),
    await backupPost(req("/api/backup", "POST", { kind: "now" })),
    await headings(req("/api/headings")),
    await history(req("/api/history")),
    await saveCopy(req("/api/history", "POST", {})),
    await compareVersion(req(`/api/history/${id}/diff`), context),
    await restoreVersion(req(`/api/history/${id}/restore`, "POST", {}), context),
  ]) {
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(await res.json()).toEqual({
      code: "workspace-unavailable", reason: "folder-missing",
      detail: "The selected thesis folder is unavailable. Choose its current location.",
      error: "The selected thesis folder is unavailable. Choose its current location.",
    });
  }
  const head = backupGet(req("/api/backup", "HEAD"));
  expect(head.status).toBe(503);
  expect(await head.text()).toBe("");
  expect(await fs.readdir(fixture)).toEqual([]);
});

it("keeps canvas locality and token checks and returns a bodyless HEAD", async () => {
  expect((await handleBoardApi(req("/api/canvas", "GET", undefined, { host: "elsewhere.example" }))).status).toBe(403);
  expect((await handleBoardApi(req("/api/canvas/ops", "POST", {}, { origin: `http://${host}` }))).status).toBe(403);
  expect((await handleBoardApi(req("/api/canvas/ops", "POST", {}, { origin: `http://${host}`, "x-board-token": "bogus" }))).status).toBe(403);
  const res = await handleBoardApi(req("/api/canvas"));
  expect(res.status).toBe(503);
  expect(res.headers.get("cache-control")).toBe("no-store");
  expect(await res.json()).toMatchObject({
    code: "workspace-unavailable", reason: "folder-missing",
    errors: ["The selected thesis folder is unavailable. Choose its current location."],
  });
  const head = await handleBoardApi(req("/api/canvas", "HEAD"));
  expect(head.status).toBe(503);
  expect(head.headers.get("cache-control")).toBe("no-store");
  expect(await head.text()).toBe("");
});

it("validates JSON-RPC before opening storage and preserves response ids in mixed batches", async () => {
  const malformed = await mcp(new Request(`http://${host}/api/mcp`, {
    method: "POST", headers: { host, "content-type": "application/json" }, body: "{",
  }));
  expect(malformed.status).toBe(400);
  expect(await malformed.json()).toMatchObject({ error: { code: -32700 } });
  const empty = await sendRpc([]);
  expect(empty.status).toBe(400);
  expect(await empty.json()).toMatchObject({ error: { code: -32600 } });
  const invalid = await sendRpc({ ...rpc("ping"), id: {} });
  expect(await invalid.json()).toMatchObject({ id: null, error: { code: -32600 } });
  const notification = await sendRpc([rpc("ping"), rpc("tools/list")]);
  expect(notification.status).toBe(202);
  expect(await notification.text()).toBe("");
  const mixed = await sendRpc([rpc("ping", 0), rpc("ping"), null, rpc("ping", null), { id: "invalid" }]);
  expect(mixed.status).toBe(503);
  expect(mixed.headers.get("cache-control")).toBe("no-store");
  const unavailable = { code: -32001, data: { code: "workspace-unavailable", reason: "folder-missing" } };
  expect(await mixed.json()).toMatchObject([
    { id: 0, error: unavailable }, { id: null, error: { code: -32600 } },
    { id: null, error: unavailable }, { id: "invalid", error: { code: -32600 } },
  ]);
});

it("translates awaited storage errors from canvas readiness and MCP tools", async () => {
  vi.stubEnv("MANUSCRIPT_ROOT", fixture);
  const failure = new WorkspaceUnavailable({ kind: "unavailable", reason: "storage-busy", detail, root: null });
  vi.spyOn(experimentMap(workspace()), "read").mockRejectedValue(failure);
  const canvas = await handleBoardApi(req("/api/canvas"));
  expect(canvas.status).toBe(503);
  expect(await canvas.json()).toEqual({ error: detail, code: "workspace-unavailable", reason: "storage-busy", detail, errors: [detail] });
  const result = await sendRpc([
    rpc("ping", 0),
    { ...rpc("tools/call", null), params: { name: "experiments_check" } },
  ]);
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual([
    { jsonrpc: "2.0", id: 0, result: {} },
    { jsonrpc: "2.0", id: null, error: { code: -32001, message: detail,
      data: { code: "workspace-unavailable", reason: "storage-busy", detail } } },
  ]);
  vi.spyOn(dictionary, "addProjectWords").mockRejectedValue(failure);
  const dictRes = await sendRpc({ ...rpc("tools/call", 7), params: { name: "thesis_add_dictionary_words", arguments: { words: ["chronobiology"] } } });
  expect(dictRes.status).toBe(503);
  expect(dictRes.headers.get("cache-control")).toBe("no-store");
  expect(await dictRes.json()).toEqual({
    jsonrpc: "2.0", id: 7,
    error: { code: -32001, message: detail, data: { code: "workspace-unavailable", reason: "storage-busy", detail } },
  });
});
