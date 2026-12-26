import { beforeEach, expect, it, vi } from "vitest";
const service = vi.hoisted(() => ({ read: vi.fn(), run: vi.fn() }));
vi.mock("@/lib/figures/service", () => ({ figures: () => service }));
vi.mock("@/lib/workspace", async (original) => {
  const surface = await original<typeof import("@/lib/workspace")>();
  return { ...surface, workspaceStorage: () => surface.adHocStorage("/fixture") };
});
import { GET, POST } from "./route";

const headers = { host: "localhost:4317", origin: "http://localhost:4317", "content-type": "application/json" };
const request = (body: unknown, extra = {}) => new Request("http://localhost:4317/api/figures", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) });
beforeEach(() => { vi.clearAllMocks(); service.run.mockResolvedValue({ status: "unchanged", subject: "one.png" }); service.read.mockResolvedValue({ unchanged: "a".repeat(64) }); });

it("validates revisions and marks reads uncached", async () => {
  expect((await GET(new Request("http://localhost:4317/api/figures?known=bad", { headers }))).status).toBe(400);
  const response = await GET(new Request("http://localhost:4317/api/figures?known=" + "a".repeat(64), { headers }));
  expect(response.status).toBe(200); expect(response.headers.get("cache-control")).toBe("no-store");
});
it.each([{ type: "add", name: "BAD.PNG", folder: "", data: "aaaa" }, { type: "add", name: "one.png", folder: "../outside", data: "aaaa" }, { type: "move", label: "fig:one", from: {} }, { type: "caption", label: "bad", caption: "Text." }, { type: "undo", token: "bad" }])("refuses invalid commands", async (command) => {
  expect((await POST(request(command))).status).toBe(400); expect(service.run).not.toHaveBeenCalled();
});
it.each([
  { type: "add", name: "one.png", folder: "", data: "aaaa" },
  { type: "place", file: "one.png", heading: "sec:one", into: "prose", kind: "figure", caption: "Text.", label: "fig:one" },
  { type: "move", label: "fig:one", heading: "sec:one" },
  { type: "caption", label: "fig:one", caption: "Text." },
  { type: "undo", token: "6cf5c210-0777-4af6-a022-fb5526a6c487" },
])("rejects unknown fields on $type before dispatch", async (command) => {
  const response = await POST(request({ ...command, extra: true }));
  expect(response.status).toBe(400);
  expect(await response.json()).toMatchObject({ error: expect.stringContaining('"extra"') });
  expect(service.run).not.toHaveBeenCalled();
});
it("refuses non-JSON and cross-site writes before reading their bodies", async () => {
  expect((await POST(request({}, { "content-type": "multipart/form-data" }))).status).toBe(403);
  expect((await POST(request({}, { "sec-fetch-site": "cross-site" }))).status).toBe(403);
  expect(service.run).not.toHaveBeenCalled();
});
it("counts streamed bytes and rejects oversized bodies despite a false content length", async () => {
  const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(6_000_001)); controller.enqueue(new Uint8Array(6_000_000)); controller.close(); } });
  const req = new Request("http://localhost:4317/api/figures", { method: "POST", headers: { ...headers, "content-length": "2" }, body, duplex: "half" } as RequestInit);
  expect((await POST(req)).status).toBe(413); expect(service.run).not.toHaveBeenCalled();
});
it("accepts exactly 12,000,000 streamed bytes without a content length", async () => {
  const command = { type: "caption", label: "fig:one", caption: "New caption." };
  const bytes = new TextEncoder().encode(JSON.stringify(command).padEnd(12_000_000, " "));
  const body = new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(bytes.subarray(0, 6_000_000));
    controller.enqueue(bytes.subarray(6_000_000));
    controller.close();
  } });
  const req = new Request("http://localhost:4317/api/figures", { method: "POST", headers, body, duplex: "half" } as RequestInit);
  expect((await POST(req)).status).toBe(200);
  expect(service.run).toHaveBeenCalledWith(command);
});
it("refuses malformed JSON through the shared body parser", async () => {
  const req = new Request("http://localhost:4317/api/figures", { method: "POST", headers, body: "{" });
  const response = await POST(req);
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "The request body is not valid JSON." });
  expect(service.run).not.toHaveBeenCalled();
});
it("accepts a valid command without content length and dispatches label-based edits", async () => {
  expect((await POST(request({ type: "caption", label: "fig:one", caption: "New caption." }))).status).toBe(200);
  expect(service.run).toHaveBeenCalledWith({ type: "caption", label: "fig:one", caption: "New caption." });
});
it.each([[8_000_000, 200], [8_000_003, 400]])("checks the base64 cap of an add with %i bytes", async (bytes, status) => {
  const data = Buffer.alloc(bytes, 1).toString("base64");
  const response = await POST(request({ type: "add", folder: "", name: "one.png", data }));
  expect(response.status).toBe(status);
  expect(service.run).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
});
