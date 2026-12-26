import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GET, POST } from "./route";

const host = "127.0.0.1:3999";
const url = `http://${host}/api/backup`;
const request = (method: string, headers: HeadersInit = {}, body?: string) =>
  new Request(url, { method, headers: { host, "content-type": "application/json", ...headers }, body });

let tmp: string;
let root: string;
beforeEach(async () => {
  tmp = await fs.mkdtemp(path.join(os.tmpdir(), "backup-api-"));
  root = path.join(tmp, "fixture");
  await fs.mkdir(path.join(root, "thesis"), { recursive: true });
  await fs.writeFile(path.join(root, "thesis", "main.tex"), "version one");
  vi.stubEnv("MANUSCRIPT_ROOT", root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await fs.rm(tmp, { recursive: true, force: true });
});

it("rejects a foreign host, site, origin and non-JSON writes", async () => {
  expect(GET(request("GET", { host: "evil.example" })).status).toBe(403);
  expect(GET(request("GET", { "sec-fetch-site": "cross-site" })).status).toBe(403);
  expect((await POST(request("POST", { origin: "http://evil.example" }, '{"kind":"now"}'))).status).toBe(403);
  expect((await POST(request("POST", { "content-type": "text/plain" }, '{"kind":"now"}'))).status).toBe(403);
  expect(await fs.readdir(root)).toEqual(["thesis"]);
});

it("returns an uncached off status and rejects malformed actions or a path supplied to Reveal", async () => {
  const response = GET(request("GET"));
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual({ kind: "off", reason: "disabled", lastCopy: null });
  for (const body of ['{"kind":"missing"}', '{"kind":"reveal","path":"/etc"}', '{"kind":"now","acknowledge":"other"}', "{"]) {
    expect((await POST(request("POST", {}, body))).status).toBe(400);
  }
  expect((await POST(request("POST", {}, '{"kind":"now","acknowledge":"mass-deletion"}'))).status).toBe(200);
  expect(await fs.readdir(root)).toEqual(["thesis"]);
});

it("writes a copy through the local POST and returns the same copy facts from GET without absolute paths", async () => {
  const parent = path.join(tmp, "copies");
  vi.stubEnv("MANUSCRIPT_BACKUP_DIR", parent);
  const response = await POST(request("POST", {}, '{"kind":"now"}'));
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  const status = await response.json();
  expect(status).toMatchObject({
    kind: "ready",
    lastCopy: { folderInDrive: expect.stringMatching(/^Backup folder › fixture-[a-f0-9]{8}$/), fileCount: 2 },
  });
  expect(JSON.stringify(status)).not.toContain(tmp);
  expect(await GET(request("GET")).json()).toEqual(status);
  const [folder] = await fs.readdir(parent);
  expect(await fs.readFile(path.join(parent, folder, "Latest", "thesis", "main.tex"), "utf8")).toBe("version one");
});
