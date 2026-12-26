import dns from "node:dns/promises";
import https from "node:https";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { researchHttp } from "./http";

vi.mock("node:dns/promises", () => ({ default: { lookup: vi.fn() } }));
vi.mock("node:https", () => ({ default: { request: vi.fn() } }));
beforeEach(() => { vi.mocked(dns.lookup).mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never); });
afterEach(() => { vi.resetAllMocks(); });

const page = new URL("https://www.who.int/news-room/fact-sheets/detail/photonic");

function reply(body: string, statusCode = 200, headers = {}) {
  vi.mocked(https.request).mockImplementationOnce(((_url: URL, _options: unknown, callback: (response: unknown) => void) =>
    Object.assign(new EventEmitter(), { end() {
      const response = Object.assign(new EventEmitter(), { statusCode, headers, destroy: vi.fn() });
      callback(response);
      response.emit("data", Buffer.from(body));
      response.emit("end");
    } })) as never);
}

it("returns the body as text through the same checks as getJson", async () => {
  reply("<p>Photonic</p>");
  await expect(researchHttp({ signal: new AbortController().signal }).getText(page)).resolves.toBe("<p>Photonic</p>");
  expect(vi.mocked(https.request).mock.calls[0][1]).toMatchObject({ headers: { Accept: "text/plain" } });
});

it("follows a checked redirect and refuses a non-public address", async () => {
  reply("", 302, { location: "https://www.who.int/elsewhere" });
  reply("moved");
  await expect(researchHttp({ signal: new AbortController().signal }).getText(page)).resolves.toBe("moved");
  vi.mocked(dns.lookup).mockResolvedValue([{ address: "10.0.0.1", family: 4 }] as never);
  await expect(researchHttp({ signal: new AbortController().signal }).getText(page)).rejects.toThrow("non-public");
});
