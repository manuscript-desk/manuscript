import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetWorkspaceCache } from "@/lib/workspace";

const engine = vi.hoisted(() => ({
  current: undefined as undefined | { session: () => unknown; skipHandover: (id: string) => boolean; showWindow: (id: string, desk?: unknown) => Promise<{ side: "right" | "left" | null } | null> },
}));
vi.mock("../../../../lib/browser/engine", () => ({ existingResearchBrowser: () => engine.current }));

import { GET } from "./route";
import { POST } from "../handover/route";

const id = "5b0c8f8e-6a3c-4a51-9d0f-2f5f8f6d3a11";
const headers = { host: "localhost:3278", "content-type": "application/json" };
const press = (body: unknown, extra: Record<string, string> = {}) =>
  POST(new Request("http://localhost:3278/api/research/handover", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) }));

let root: string;
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "research-session-route-"));
  vi.stubEnv("MANUSCRIPT_ROOT", root);
  engine.current = undefined;
});
afterEach(() => {
  resetWorkspaceCache();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

it("reports no hand-over without starting a research browser, and the engine's view when one runs", async () => {
  const idle = await GET(new Request("http://localhost:3278/api/research/session", { headers: { host: "localhost:3278" } }));
  expect(await idle.json()).toEqual({ state: "idle" });
  expect(idle.headers.get("cache-control")).toBe("no-store");
  const view = { state: "waiting", handover: { id, reason: "sign-in", since: "2026-11-26T12:00:00.000Z" }, refused: [] };
  engine.current = { session: () => view, skipHandover: () => false, showWindow: async () => null };
  expect(await (await GET(new Request("http://localhost:3278/api/research/session", { headers: { host: "127.0.0.1:3278" } }))).json()).toEqual(view);
  expect((await GET(new Request("http://evil.example/api/research/session", { headers: { host: "evil.example" } }))).status).toBe(403);
});

it("takes only Skip and Show window for an open hand-over, from this app's page", async () => {
  const skip = vi.fn((asked: string) => asked === id);
  const show = vi.fn(async (asked: string, desk?: unknown) => asked === id ? { side: desk ? "right" as const : null } : null);
  engine.current = { session: () => ({ state: "idle" }), skipHandover: skip, showWindow: show };
  expect((await press({ id, action: "skip" })).status).toBe(200);
  expect(skip).toHaveBeenCalledExactlyOnceWith(id);
  const shown = await press({ id, action: "show" });
  expect(shown.status).toBe(200);
  expect(await shown.json()).toEqual({ ok: true, side: null });
  expect(show).toHaveBeenCalledExactlyOnceWith(id, undefined);
  expect((await press({ id: "9d6f1d6e-0d0a-4b8e-8f43-5d9f3c1b2a00", action: "skip" })).status).toBe(404);
  for (const body of [{ id, action: "reached" }, { id, action: "approve" }, { id: "not-an-id", action: "skip" }, { id, action: "skip", host: "login.example" }, { action: "skip" }]) {
    expect((await press(body)).status, JSON.stringify(body)).toBe(400);
  }
  expect((await press({ id, action: "skip" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await press({ id, action: "skip" }, { "content-type": "text/plain" })).status).toBe(403);
  expect(skip).toHaveBeenCalledTimes(2);
  engine.current = undefined;
  expect((await press({ id, action: "skip" })).status).toBe(404);
});

it("passes the desk's own window and screen with Show window, and refuses any other shape", async () => {
  const show = vi.fn(async (asked: string, desk?: unknown) => asked === id ? { side: desk ? "right" as const : null } : null);
  engine.current = { session: () => ({ state: "idle" }), skipHandover: () => true, showWindow: show };
  const desk = { window: { left: 100, top: 60, width: 1400, height: 900 }, screen: { left: 0, top: 25, width: 2560, height: 1390 } };
  const placed = await press({ id, action: "show", desk });
  expect(await placed.json()).toEqual({ ok: true, side: "right" });
  expect(show).toHaveBeenCalledExactlyOnceWith(id, desk);
  expect((await press({ id: "9d6f1d6e-0d0a-4b8e-8f43-5d9f3c1b2a00", action: "show", desk })).status).toBe(404);
  for (const body of [
    { id, action: "skip", desk },
    { id, action: "show", desk: { ...desk, window: { ...desk.window, left: 0.5 } } },
    { id, action: "show", desk: { ...desk, screen: { ...desk.screen, width: 0 } } },
    { id, action: "show", desk: { ...desk, windowId: 7 } },
    { id, action: "show", desk: { window: desk.window } },
    { id, action: "show", desk: { ...desk, window: { ...desk.window, windowState: "fullscreen" } } },
  ]) expect((await press(body)).status, JSON.stringify(body)).toBe(400);
  expect(show).toHaveBeenCalledTimes(2);
});
