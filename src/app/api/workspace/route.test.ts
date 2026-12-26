import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { resetWorkspaceCache } from "@/lib/workspace";
import { GET, POST } from "./route";

const host = "127.0.0.1:3100";
const url = `http://${host}/api/workspace`;
const get = (headers: Record<string, string> = {}) => GET(new Request(url, { headers: { host, ...headers } }));
const post = (body: unknown, headers: Record<string, string> = {}) => POST(new Request(url, {
  method: "POST",
  headers: { host, origin: `http://${host}`, "content-type": "application/json", ...headers },
  body: JSON.stringify(body),
}));

let dir: string, data: string, current: string, next: string;

beforeEach(() => {
  dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "workspace-route-")));
  data = path.join(dir, "data");
  current = path.join(dir, "first thesis");
  next = path.join(dir, "next thesis");
  for (const root of [current, next]) {
    fs.mkdirSync(path.join(root, "thesis"), { recursive: true });
    fs.writeFileSync(path.join(root, "thesis/main.tex"), "");
  }
  fs.mkdirSync(path.join(current, ".git"));
  fs.writeFileSync(path.join(current, ".git/HEAD"), "ref: refs/heads/thesis-review\n");
  vi.stubEnv("CANVAS_DIR", undefined);
  vi.stubEnv("MANUSCRIPT_ROOT", undefined);
  vi.stubEnv("MANUSCRIPT_DATA_DIR", data);
});

afterEach(() => {
  resetWorkspaceCache();
  vi.unstubAllEnvs();
  fs.rmSync(dir, { recursive: true, force: true });
});

it("returns the active folder and branch without changing the running workspace when a new folder is saved", async () => {
  expect(await (await post({ root: current })).json()).toEqual({ ok: true, root: current, opens: "now" });
  const response = get();
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toMatchObject({
    kind: "open", name: "first thesis", root: current, branch: "thesis-review", code: { root: expect.any(String) }, next: null,
  });

  expect(await (await post({ root: next })).json()).toEqual({ ok: true, root: next, opens: "at-next-start" });
  expect(await get().json()).toMatchObject({ root: current, next });
  resetWorkspaceCache();
  expect(await get().json()).toMatchObject({ root: next, next: null });
});

it("allows a new choice after a failed workspace open", async () => {
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, "workspace.json"), "{");
  expect(await get().json()).toMatchObject({ kind: "unavailable", reason: "registry-damaged", canChoose: true });
  expect(await (await post({ root: next })).json()).toEqual({ ok: true, opens: "now", root: next });
  expect(await get().json()).toMatchObject({ kind: "open", root: next });
});

it("refuses other origins and malformed or oversized choices without saving a folder", async () => {
  expect(get({ host: "other.test" }).status).toBe(403);
  expect(get({ "sec-fetch-site": "cross-site" }).status).toBe(403);
  expect((await post({ root: next }, { origin: "http://other.test" })).status).toBe(403);
  expect((await post({ root: next }, { "content-type": "text/plain" })).status).toBe(403);
  expect((await post({ root: next, extra: true })).status).toBe(400);
  expect((await post({ root: "/" + "a".repeat(16 * 1024) })).status).toBe(413);
  const relative = await post({ root: "relative" });
  expect(relative.status).toBe(400);
  expect(await relative.json()).toMatchObject({ ok: false, detail: "Enter an absolute folder path." });
  expect((await post({ root: dir })).status).toBe(400);
  expect(fs.existsSync(data)).toBe(false);
});

it("refuses selection when the workspace is set by an environment override", async () => {
  vi.stubEnv("MANUSCRIPT_ROOT", current);
  expect(await get().json()).toMatchObject({ kind: "open", root: current, canChoose: false });
  expect((await post({ root: next })).status).toBe(400);
  expect(fs.existsSync(data)).toBe(false);
});
