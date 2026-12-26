import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdTreeForRun } from "@/lib/lock";
import type { RestoreResult, Snapshot } from "@/lib/history/types";
import { workspaceStorage } from "@/lib/workspace";
import { GET, POST } from "./route";
import { GET as compare } from "./[id]/diff/route";
import { POST as restore } from "./[id]/restore/route";

let scratch: string, root: string;
const manuscript = () => path.join(root, "thesis/main.tex");
const get = (url = "/api/history", headers?: Record<string, string>) =>
  new Request(`http://localhost:3000${url}`, { headers: { host: "localhost:3000", ...headers } });
const post = (url: string, body: unknown, headers?: Record<string, string>) =>
  new Request(`http://localhost:3000${url}`, { method: "POST", headers: { host: "localhost:3000", "content-type": "application/json", ...headers },
    body: JSON.stringify(body) });
const context = (id: string) => ({ params: Promise.resolve({ id }) });
const save = async (label?: string): Promise<Snapshot> => {
  const res = await POST(post("/api/history", label ? { label } : {}));
  expect(res.status).toBe(201);
  return (await res.json()).snapshot;
};

beforeEach(async () => {
  scratch = await fs.mkdtemp(path.join(os.tmpdir(), "history-api-"));
  root = path.join(scratch, "draft");
  await fs.mkdir(path.join(root, "thesis"), { recursive: true });
  await fs.writeFile(manuscript(), "First draft.\n");
  vi.stubEnv("MANUSCRIPT_ROOT", root);
  vi.stubEnv("MANUSCRIPT_DATA_DIR", path.join(scratch, "data"));
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(scratch, { recursive: true, force: true }); });

it("saves and filters named copies, compares one file, then saves a safety copy and restores the original", async () => {
  expect(await (await GET(get())).json()).toEqual({ snapshots: [] });
  const first = await save("  First copy  ");
  expect(first.label).toBe("First copy");
  const defaultCopy = await save();
  expect(defaultCopy).toMatchObject({ label: "Saved copy", kind: "manual", changedPaths: [] });
  await fs.writeFile(manuscript(), "Latest draft.\n");
  const latest = await save("Latest");
  const list = await GET(get("/api/history?kind=manual&path=thesis%2Fmain.tex&limit=1"));
  expect(await list.json()).toEqual({ snapshots: [latest] });

  const res = await compare(get(`/api/history/${first.id}/diff?path=thesis%2Fmain.tex`), context(first.id));
  expect(res.status).toBe(200);
  expect(await res.json()).toMatchObject({ files: [{ path: "thesis/main.tex", hunks: [{ lines: [{ type: "del", text: "First draft." }, { type: "add", text: "Latest draft." }] }] }] });

  const replaced = await restore(post(`/api/history/${first.id}/restore`, { paths: ["thesis/main.tex"] }), context(first.id));
  expect(replaced.status).toBe(200);
  const result: RestoreResult = await replaced.json();
  expect(result).toMatchObject({ restoredPaths: ["thesis/main.tex"], removedPaths: [], safetySnapshot: { kind: "before-restore", tree: latest.tree } });
  expect(await fs.readFile(manuscript(), "utf8")).toBe("First draft.\n");
  const safe = result.safetySnapshot!;
  expect((await restore(post(`/api/history/${safe.id}/restore`, {}), context(safe.id))).status).toBe(200);
  expect(await fs.readFile(manuscript(), "utf8")).toBe("Latest draft.\n");
});

it("rejects non-local requests before reading or changing history", async () => {
  const id = "a".repeat(40);
  const sources: Record<string, string>[] = [{ host: "other.example" }, { origin: "http://other.example" }, { "sec-fetch-site": "cross-site" }];
  for (const headers of sources) {
    expect((await GET(get("/api/history", headers))).status).toBe(403);
    expect((await POST(post("/api/history", {}, headers))).status).toBe(403);
    expect((await compare(get(`/api/history/${id}/diff`, headers), context(id))).status).toBe(403);
    expect((await restore(post(`/api/history/${id}/restore`, {}, headers), context(id))).status).toBe(403);
  }
  expect((await POST(post("/api/history", {}, { "content-type": "text/plain" }))).status).toBe(403);
  await expect(fs.stat(workspaceStorage().state.dir("history.git"))).rejects.toHaveProperty("code", "ENOENT");
});

it("rejects invalid filters, names and restore paths and returns 404 for unknown versions", async () => {
  const copy = await save();
  for (const query of ["limit=0", "kind=unknown", "path=../outside", "path=thesis/build/main.pdf"]) {
    expect((await GET(get(`/api/history?${query}`))).status).toBe(400);
  }
  expect((await POST(post("/api/history", { label: "x".repeat(121) }))).status).toBe(400);
  for (const paths of [[], ["thesis"], ["notes/../outside"], [".git/config"]]) {
    expect((await restore(post(`/api/history/${copy.id}/restore`, { paths }), context(copy.id))).status).toBe(400);
  }
  const absent = "a".repeat(40);
  expect((await compare(get(`/api/history/${absent}/diff`), context(absent))).status).toBe(404);
  expect((await restore(post(`/api/history/${absent}/restore`, {}), context(absent))).status).toBe(404);
  expect(await fs.readFile(manuscript(), "utf8")).toBe("First draft.\n");
});

it("lets the author read history while an active run blocks manual saves and restores", async () => {
  const first = await save();
  const hold = await holdTreeForRun(workspaceStorage(), "working", "conversation", "Introduction");
  try {
    expect((await GET(get())).status).toBe(200);
    expect((await POST(post("/api/history", { label: "Wait" }))).status).toBe(409);
    expect((await restore(post(`/api/history/${first.id}/restore`, {}), context(first.id))).status).toBe(409);
  } finally { await hold.release(); }
  expect(await (await GET(get())).json()).toEqual({ snapshots: [first] });
});
