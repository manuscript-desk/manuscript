import { describe, expect, it } from "vitest";
import { z } from "zod";
import { localOnly, operationError, parseBody } from "./http";

const get = (headers: Record<string, string>) => new Request("http://localhost:3000/api/x", { headers });
const post = (headers: Record<string, string>) =>
  new Request("http://localhost:3000/api/x", { method: "POST", body: "{}", headers });
const json = { "content-type": "application/json" };

it.each([[1, 500], [128, 500], [409.5, 500], [600, 500], [409, 409]])("maps operation status %d to HTTP %d", (status, expected) => {
  expect(operationError(Object.assign(new Error("Operation failed."), { status })).status).toBe(expected);
});

describe("localOnly", () => {
  it.each(["localhost", "localhost:3000", "127.0.0.1", "127.0.0.1:8080", "[::1]", "[::1]:3000", "LOCALHOST:3000"])(
    "accepts host %s",
    (host) => {
      expect(localOnly(get({ host }))).toBeNull();
    },
  );

  it.each(["evil.example", "localhost.evil.example", "127.0.0.1.evil.example", "localhost:abc", "0.0.0.0:3000", "[::2]", "", "localhost:3000@evil.example"])(
    "refuses host %s",
    async (host) => {
      const response = localOnly(get({ host }));
      expect(response?.status).toBe(403);
    },
  );

  it("refuses a request with no host", () => {
    expect(localOnly(get({}))?.status).toBe(403);
  });

  it("accepts an origin that matches the host and refuses any other", () => {
    expect(localOnly(get({ host: "localhost:3000", origin: "http://localhost:3000" }))).toBeNull();
    expect(localOnly(get({ host: "127.0.0.1:3000", origin: "http://127.0.0.1:3000" }))).toBeNull();
    for (const origin of [
      "http://evil.example",
      "https://localhost:3000",
      "http://localhost:4000",
      "http://127.0.0.1:3000",
      "null",
    ]) {
      expect(localOnly(get({ host: "localhost:3000", origin }))?.status).toBe(403);
    }
  });

  it("refuses a cross-site or same-site request on every method and accepts the page's own", () => {
    for (const site of ["cross-site", "same-site"]) {
      expect(localOnly(get({ host: "localhost:3000", "sec-fetch-site": site }))?.status).toBe(403);
      expect(localOnly(post({ host: "localhost:3000", "sec-fetch-site": site, ...json }))?.status).toBe(403);
    }
    for (const site of ["same-origin", "none"]) {
      expect(localOnly(get({ host: "localhost:3000", "sec-fetch-site": site }))).toBeNull();
      expect(localOnly(post({ host: "localhost:3000", "sec-fetch-site": site, ...json }))).toBeNull();
    }
  });

  it("requires application/json on every POST", () => {
    expect(localOnly(post({ host: "localhost:3000", ...json }))).toBeNull();
    expect(localOnly(post({ host: "localhost:3000", "content-type": "application/json; charset=utf-8" }))).toBeNull();
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      expect(localOnly(post({ host: "localhost:3000", "content-type": type }))?.status).toBe(403);
    }
    expect(localOnly(post({ host: "localhost:3000" }))?.status).toBe(403);
  });
});

describe("parseBody", () => {
  const schema = z.object({ text: z.string().transform((text) => text.trim()) });
  const bodyRequest = (body: string | ReadableStream<Uint8Array>, headers = {}) => new Request("http://localhost/api/x", {
    method: "POST", body, headers, duplex: "half",
  } as RequestInit);

  it("keeps parsing and schema transforms without a byte limit", async () => {
    const text = "x".repeat(12_000_001);
    expect(await parseBody(bodyRequest(JSON.stringify({ text: ` ${text} ` })), schema)).toEqual({ data: { text } });
  });
  it.each([undefined, 100])("keeps invalid JSON and schema responses with limit %s", async (limit) => {
    for (const [body, message] of [["{", "The request body is not valid JSON."], ['{"text":42}', "text:"]] as const) {
      const result = await parseBody(bodyRequest(body), schema, limit);
      expect(result).toHaveProperty("response");
      if (!("response" in result)) throw new Error("Expected a refusal.");
      expect(result.response.status).toBe(400);
      expect((await result.response.json()).error).toContain(message);
    }
    const result = await parseBody(new Request("http://localhost/api/x", { method: "POST" }), schema, limit);
    expect(result).toHaveProperty("response.status", 400);
  });
  it("accepts exactly the byte limit with a Unicode character split across chunks", async () => {
    const bytes = new TextEncoder().encode('{"text":"é"}');
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.subarray(0, 10));
      controller.enqueue(bytes.subarray(10));
      controller.close();
    } });
    expect(await parseBody(bodyRequest(body), schema, bytes.length)).toEqual({ data: { text: "é" } });
  });
  it.each([{}, { "content-length": "1" }])("counts streamed bytes and cancels over the limit with headers %j", async (headers) => {
    const bytes = new TextEncoder().encode('{"text":"é"}');
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(bytes.subarray(0, 10));
      controller.enqueue(bytes.subarray(10));
    }, cancel() { cancelled = true; } });
    const result = await parseBody(bodyRequest(body, headers), schema, bytes.length - 1);
    expect(result).toHaveProperty("response.status", 413);
    if (!("response" in result)) throw new Error("Expected a refusal.");
    expect(await result.response.json()).toEqual({ error: "This request is too large." });
    expect(cancelled).toBe(true);
    expect(body.locked).toBe(false);
  });
  it("keeps the 413 response when cancelling an oversized body fails", async () => {
    const body = new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(new Uint8Array(2)); }, cancel() { throw new Error("Disconnected."); } });
    expect(await parseBody(bodyRequest(body), schema, 1)).toHaveProperty("response.status", 413);
    expect(body.locked).toBe(false);
  });
});
