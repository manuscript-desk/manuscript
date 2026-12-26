import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it } from "vitest";
import { readBoundedText } from "../src/lib/http";

const servers: Array<http.Server | https.Server> = [];
const dirs: string[] = [];

async function startLoopback(
  handler: (req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("unexpected server address");
  return {
    url: `http://127.0.0.1:${address.port}/api/mcp`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function startStub(handler: (body: string, req: http.IncomingMessage, res: http.ServerResponse) => void) {
  return startLoopback((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => handler(Buffer.concat(chunks).toString("utf8"), req, res));
  });
}

async function startHttpsStub(
  handler: (body: string, req: http.IncomingMessage, res: http.ServerResponse) => void,
): Promise<{ url: string; certPath: string }> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-mcp-tls-"));
  dirs.push(dir);
  const keyPath = path.join(dir, "key.pem");
  const certPath = path.join(dir, "cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-subj",
      "/CN=127.0.0.1",
      "-addext",
      "subjectAltName=IP:127.0.0.1",
    ],
    { stdio: "ignore" },
  );
  const [key, cert] = await Promise.all([fs.readFile(keyPath), fs.readFile(certPath)]);
  const server = https.createServer({ key, cert }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (chunk: Buffer) => chunks.push(chunk));
    req.on("end", () => handler(Buffer.concat(chunks).toString("utf8"), req, res));
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("unexpected server address");
  return { url: `https://127.0.0.1:${address.port}/api/mcp`, certPath };
}

afterEach(async () => {
  while (servers.length) {
    const srv = servers.pop()!;
    await new Promise<void>((resolve) => srv.close(() => resolve()));
  }
  while (dirs.length) {
    await fs.rm(dirs.pop()!, { recursive: true, force: true });
  }
});

async function runBridge(
  url: string,
  lines: string[],
  extraEnv?: Record<string, string>,
): Promise<string[]> {
  const script = path.resolve(import.meta.dirname, "mcp.ts");
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script], {
      env: { ...process.env, MANUSCRIPT_MCP_URL: url, ...extraEnv },
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code !== 0) {
        reject(new Error(`mcp.ts exited with ${code}: ${stderr}`));
        return;
      }
      resolve(stdout.split("\n").map((s) => s.trim()).filter(Boolean));
    });
    for (const line of lines) {
      child.stdin.write(`${line}\n`);
    }
    child.stdin.end();
  });
}

describe("scripts/mcp.ts stdio bridge", () => {
  it.each([2_100_000, 8_000_000])("forwards %i bytes encoded as base64 and uses the UTF-8 content length", async (bytes) => {
    const id = "café";
    const data = Buffer.alloc(bytes, 1).toString("base64");
    const payload = JSON.stringify({ jsonrpc: "2.0", id, method: "ping", params: { data } });
    let observed: { body: string; length?: string } | undefined;
    const stub = await startStub((body, req, res) => {
      observed = { body, length: req.headers["content-length"] };
      res.end(JSON.stringify({ jsonrpc: "2.0", id, result: {} }));
    });

    const out = await runBridge(stub.url, [payload]);
    expect(observed?.length).toBe(String(Buffer.byteLength(payload, "utf8")));
    expect(observed?.body === payload).toBe(true);
    expect(out.map((line) => JSON.parse(line))).toEqual([{ jsonrpc: "2.0", id, result: {} }]);
  });

  it("relays HTTP 413 after the server drains an oversized body", async () => {
    const payload = JSON.stringify({ jsonrpc: "2.0", id: 31, method: "ping", params: { data: "A".repeat(13_000_000) } });
    let drained = false;
    const stub = await startLoopback((req, res) => {
      const request = new Request(new URL(req.url!, `http://${req.headers.host}`), {
        method: "POST", body: Readable.toWeb(req), duplex: "half",
      } as RequestInit);
      void readBoundedText(request, 12_000_000, { tooLarge: "MCP request body is too large." }).then((result) => {
        drained = req.readableEnded;
        res.writeHead(result.ok ? 200 : result.status);
        res.end(JSON.stringify(result.ok ? {} : { error: result.message }));
      }, () => res.destroy());
    });

    const out = await runBridge(stub.url, [payload]);
    expect(drained).toBe(true);
    expect(out.map((line) => JSON.parse(line))).toEqual([{
      jsonrpc: "2.0", id: 31, error: { code: -32603, message: "Manuscript MCP endpoint returned status 413: MCP request body is too large." },
    }]);
  });

  it.each([undefined, "EPIPE", "ECONNRESET", "ECONNABORTED"])("relays an early HTTP 413 with write error %s", async (code) => {
    const payload = JSON.stringify({ jsonrpc: "2.0", id: 32, method: "ping", params: { data: "A".repeat(13_000_000) } });
    let endedBeforeResponse: boolean | undefined;
    const stub = await startLoopback((req, res) => {
      endedBeforeResponse = req.readableEnded;
      res.writeHead(413, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "MCP request body is too large." }));
      req.resume();
    });
    const injection = `import http from 'node:http';
      const request = http.request;
      http.request = (...args) => {
        const req = request(...args);
        req.prependOnceListener('response', () => {
          req.emit('error', Object.assign(new Error('Write failed'), { code: ${JSON.stringify(code)} }));
        });
        return req;
      };`;
    const env = code ? { NODE_OPTIONS: `--import=data:text/javascript,${encodeURIComponent(injection)}` } : undefined;

    const out = await runBridge(stub.url, [payload], env);
    expect(endedBeforeResponse).toBe(false);
    expect(out.map((line) => JSON.parse(line))).toEqual([{
      jsonrpc: "2.0", id: 32, error: { code: -32603, message: "Manuscript MCP endpoint returned status 413: MCP request body is too large." },
    }]);
  });

  it("relays a truncated HTTP 413 when the socket closes before Content-Length finishes", async () => {
    const body = JSON.stringify({ error: "Truncated 413 payload." });
    const stub = await startStub((_body, req) => {
      req.socket.end(
        `HTTP/1.1 413 Payload Too Large\r\nContent-Length: ${body.length + 100}\r\nContent-Type: application/json\r\n\r\n${body}`,
      );
    });
    const out = await runBridge(stub.url, [JSON.stringify({ jsonrpc: "2.0", id: 321, method: "ping" })]);
    expect(out.map((line) => JSON.parse(line))).toEqual([{
      jsonrpc: "2.0", id: 321, error: { code: -32603, message: "Manuscript MCP endpoint returned status 413: Truncated 413 payload." },
    }]);
  });

  it("reports a connected socket that drops before sending a response as -32603", async () => {
    const stub = await startLoopback((req) => req.socket.destroy());
    const out = await runBridge(stub.url, [JSON.stringify({ jsonrpc: "2.0", id: 33, method: "ping" })]);
    expect(out.map((line) => JSON.parse(line))).toEqual([{
      jsonrpc: "2.0", id: 33, error: { code: -32603, message: "Connection closed while sending request to Manuscript MCP endpoint." },
    }]);
  });

  it("rejects an incomplete HTTP 200 even if its bytes so far are valid JSON-RPC", async () => {
    const reply = JSON.stringify({ jsonrpc: "2.0", id: 34, result: {} });
    const stub = await startStub((_body, req) => {
      req.socket.end(`HTTP/1.1 200 OK\r\nContent-Length: ${reply.length + 1}\r\nConnection: close\r\n\r\n${reply}`);
    });
    const out = await runBridge(stub.url, [JSON.stringify({ jsonrpc: "2.0", id: 34, method: "ping" })]);
    expect(out.map((line) => JSON.parse(line))).toEqual([{
      jsonrpc: "2.0", id: 34, error: { code: -32603, message: "Connection closed while reading the Manuscript MCP response." },
    }]);
  });

  it("forwards 2xx JSON-RPC requests, skips notifications and 202, and preserves matching batch replies", async () => {
    const stub = await startStub((body, _req, res) => {
      const parsed = JSON.parse(body) as unknown;
      if (Array.isArray(parsed)) {
        const requests = parsed.filter((item: { id?: unknown }) => item.id !== undefined) as Array<{ id: number }>;
        if (requests.length === 0) {
          res.writeHead(202);
          res.end();
          return;
        }
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify(requests.map((item) => ({ jsonrpc: "2.0", id: item.id, result: { ok: true } }))),
        );
        return;
      }
      const req = parsed as { id?: number; method?: string };
      if (req.method === "notifications/initialized" || req.method === "accepted/empty") {
        res.writeHead(202);
        res.end();
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: req.id ?? null, result: { pong: true } }));
    });

    const out = await runBridge(stub.url, [
      JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify([{ jsonrpc: "2.0", method: "notifications/initialized" }]),
      JSON.stringify({ jsonrpc: "2.0", id: 2, method: "accepted/empty" }),
      JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "ping" },
        { jsonrpc: "2.0", id: 11, method: "ping" },
      ]),
    ]);

    const parsed = out.map((line) => JSON.parse(line) as unknown);
    expect(parsed).toContainEqual({ jsonrpc: "2.0", id: 1, result: { pong: true } });
    expect(parsed).toContainEqual([
      { jsonrpc: "2.0", id: 10, result: { ok: true } },
      { jsonrpc: "2.0", id: 11, result: { ok: true } },
    ]);
    expect(parsed).toHaveLength(2);
  });

  it("forwards malformed objects without id as requests instead of dropping them as notifications", async () => {
    const stub = await startStub((body, _req, res) => {
      const parsed = JSON.parse(body) as unknown;
      res.writeHead(200, { "content-type": "application/json" });
      if (Array.isArray(parsed)) {
        res.end(
          JSON.stringify([
            { jsonrpc: "2.0", id: 1, result: {} },
            { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 envelope." } },
          ]),
        );
        return;
      }
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 envelope." } }));
    });

    const out = await runBridge(stub.url, [
      JSON.stringify({ bad: true }),
      JSON.stringify([{ jsonrpc: "2.0", id: 1, method: "ping" }, { bad: true }]),
    ]);
    expect(out.map((line) => JSON.parse(line))).toEqual([
      { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 envelope." } },
      [
        { jsonrpc: "2.0", id: 1, result: {} },
        { jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid JSON-RPC 2.0 envelope." } },
      ],
    ]);
  });

  it("refuses non-2xx JSON-RPC bodies, mismatched ids, empty 200 replies, and sanitizes/caps details", async () => {
    const hugeNoisy = `${"A".repeat(400)}\u001b[31m\n\u202Etail`;
    const stub = await startStub((body, _req, res) => {
      const req = JSON.parse(body) as { id: number; method: string };
      if (req.method === "err403") {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "This app answers only on localhost." }));
        return;
      }
      if (req.method === "err413") {
        res.writeHead(413, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "MCP request body is too large." }));
        return;
      }
      if (req.method === "err500-rpc") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 999, result: { evil: true } }));
        return;
      }
      if (req.method === "err200-wrong-id") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 999, result: { wrong: true } }));
        return;
      }
      if (req.method === "empty-200") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end("");
        return;
      }
      if (req.method === "noisy-500") {
        res.writeHead(500, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: hugeNoisy }));
        return;
      }
      res.writeHead(500, { "content-type": "text/html" });
      res.end("<html>Internal Server Error</html>");
    });

    const out = await runBridge(stub.url, [
      JSON.stringify({ jsonrpc: "2.0", id: 403, method: "err403" }),
      JSON.stringify({ jsonrpc: "2.0", id: 413, method: "err413" }),
      JSON.stringify({ jsonrpc: "2.0", id: 500, method: "err500" }),
      JSON.stringify({ jsonrpc: "2.0", id: 501, method: "err500-rpc" }),
      JSON.stringify({ jsonrpc: "2.0", id: 502, method: "err200-wrong-id" }),
      JSON.stringify({ jsonrpc: "2.0", id: 503, method: "empty-200" }),
      JSON.stringify({ jsonrpc: "2.0", id: 504, method: "noisy-500" }),
    ]);

    const replies = out.map(
      (line) => JSON.parse(line) as { jsonrpc: string; id: number; result?: unknown; error: { code: number; message: string } },
    );
    const byId = new Map(replies.map((r) => [r.id, r]));

    expect(byId.get(403)?.error.message).toContain("403");
    expect(byId.get(403)?.error.message).toContain("localhost");
    expect(byId.get(413)?.error.message).toContain("413");
    expect(byId.get(413)?.error.message).toContain("too large");
    expect(byId.get(500)?.error.message).toContain("500");

    expect(byId.get(501)?.result).toBeUndefined();
    expect(byId.get(501)?.error.code).toBe(-32603);
    expect(byId.get(501)?.error.message).toContain("500");

    expect(byId.get(502)?.result).toBeUndefined();
    expect(byId.get(502)?.error.code).toBe(-32603);

    expect(byId.get(503)?.error.code).toBe(-32603);
    expect(byId.get(503)?.error.message).toContain("200");

    const noisyMsg = byId.get(504)?.error.message ?? "";
    expect(noisyMsg.length).toBeLessThan(280);
    expect(/[\p{C}\p{Zl}\p{Zp}]/u.test(noisyMsg)).toBe(false);
  });

  it("answers a failed batch with one JSON-RPC error per request id", async () => {
    const stub = await startStub((_body, _req, res) => {
      res.writeHead(403, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "Forbidden." }));
    });

    const out = await runBridge(stub.url, [
      JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "ping" },
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", id: 11, method: "ping" },
      ]),
    ]);

    expect(out).toHaveLength(1);
    const batch = JSON.parse(out[0]) as Array<{ jsonrpc: string; id: number; error: { code: number; message: string } }>;
    expect(batch).toHaveLength(2);
    expect(batch.map((r) => r.id)).toEqual([10, 11]);
    for (const item of batch) {
      expect(item.jsonrpc).toBe("2.0");
      expect(item.error.code).toBe(-32603);
      expect(item.error.message).toContain("403");
    }
  });

  it("forwards requests over https:// endpoints", async () => {
    const stub = await startHttpsStub((body, _req, res) => {
      const req = JSON.parse(body) as { id: number };
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: req.id, result: { tls: true } }));
    });

    const out = await runBridge(
      stub.url,
      [JSON.stringify({ jsonrpc: "2.0", id: 77, method: "ping" })],
      { NODE_EXTRA_CA_CERTS: stub.certPath },
    );
    expect(out).toHaveLength(1);
    expect(JSON.parse(out[0])).toEqual({ jsonrpc: "2.0", id: 77, result: { tls: true } });
  });

  it("stays silent on notifications even when the server returns 200 with a JSON-RPC body", async () => {
    let seen = 0;
    const stub = await startStub((_body, _req, res) => {
      seen += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ jsonrpc: "2.0", id: null, result: { leaked: true } }));
    });

    const out = await runBridge(stub.url, [
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify([
        { jsonrpc: "2.0", method: "notifications/initialized" },
        { jsonrpc: "2.0", method: "notifications/cancelled" },
      ]),
    ]);

    expect(seen).toBe(2);
    expect(out).toEqual([]);
  });

  it("refuses batch replies with extra, missing, empty or mismatched ids and emits one -32603 error per request id", async () => {
    const stub = await startStub((body, _req, res) => {
      const parsed = JSON.parse(body) as Array<{ id: number; method: string }>;
      res.writeHead(200, { "content-type": "application/json" });
      const method = parsed[0]?.method;
      if (method === "extra-id") {
        res.end(
          JSON.stringify([
            { jsonrpc: "2.0", id: 10, result: { ok: true } },
            { jsonrpc: "2.0", id: 11, result: { ok: true } },
            { jsonrpc: "2.0", id: 12, result: { ok: true } },
          ]),
        );
        return;
      }
      if (method === "short-reply") {
        res.end(JSON.stringify([{ jsonrpc: "2.0", id: 10, result: { ok: true } }]));
        return;
      }
      if (method === "empty-reply") {
        res.end(JSON.stringify([]));
        return;
      }
      res.end(
        JSON.stringify([
          { jsonrpc: "2.0", id: 10, result: { ok: true } },
          { jsonrpc: "2.0", id: 99, result: { ok: true } },
        ]),
      );
    });

    const out = await runBridge(stub.url, [
      JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "extra-id" },
        { jsonrpc: "2.0", id: 11, method: "extra-id" },
      ]),
      JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "short-reply" },
        { jsonrpc: "2.0", id: 11, method: "short-reply" },
      ]),
      JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "empty-reply" },
        { jsonrpc: "2.0", id: 11, method: "empty-reply" },
      ]),
      JSON.stringify([
        { jsonrpc: "2.0", id: 10, method: "wrong-id" },
        { jsonrpc: "2.0", id: 11, method: "wrong-id" },
      ]),
    ]);

    expect(out).toHaveLength(4);
    for (const line of out) {
      const batch = JSON.parse(line) as Array<{ jsonrpc: string; id: number; result?: unknown; error: { code: number } }>;
      expect(batch.map((item) => item.id)).toEqual([10, 11]);
      for (const item of batch) {
        expect(item.result).toBeUndefined();
        expect(item.error.code).toBe(-32603);
      }
    }
  });

  it("forwards valid 200 JSON-RPC error objects unchanged and converts each half-malformed error object to -32603", async () => {
    const malformedErrors = new Map<number, Record<string, unknown>>([
      [89, { code: -1 }],
      [90, { message: "x" }],
      [91, { code: "1", message: "x" }],
      [92, { code: -1, message: 42 }],
    ]);
    const stub = await startStub((body, _req, res) => {
      const req = JSON.parse(body) as { id: number };
      res.writeHead(200, { "content-type": "application/json" });
      if (req.id === 88) {
        res.end(JSON.stringify({ jsonrpc: "2.0", id: 88, error: { code: -32601, message: "Method not found" } }));
        return;
      }
      res.end(JSON.stringify({ jsonrpc: "2.0", id: req.id, error: malformedErrors.get(req.id) ?? { bad: true } }));
    });

    const out = await runBridge(stub.url, [
      JSON.stringify({ jsonrpc: "2.0", id: 88, method: "missing" }),
      ...Array.from(malformedErrors.keys(), (id) => JSON.stringify({ jsonrpc: "2.0", id, method: "malformed" })),
    ]);

    const replies = out.map(
      (line) => JSON.parse(line) as { jsonrpc: string; id: number; error: { code: number; message: string } },
    );
    const byId = new Map(replies.map((r) => [r.id, r]));
    expect(byId.get(88)).toEqual({
      jsonrpc: "2.0",
      id: 88,
      error: { code: -32601, message: "Method not found" },
    });
    for (const id of malformedErrors.keys()) {
      expect(byId.get(id)?.error.code).toBe(-32603);
      expect(byId.get(id)?.error.message).toContain("200");
    }
  });

  it("emits JSON-RPC -32000 error with original id and stays silent on notifications when the endpoint refuses connection", async () => {
    const stub = await startStub((_body, _req, res) => res.end());
    const closedUrl = stub.url;
    await stub.close();

    const out = await runBridge(closedUrl, [
      JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
      JSON.stringify([{ jsonrpc: "2.0", method: "notifications/cancelled" }]),
      JSON.stringify({ jsonrpc: "2.0", id: "offline-1", method: "ping" }),
    ]);
    expect(out).toHaveLength(1);
    const reply = JSON.parse(out[0]) as { jsonrpc: string; id: string; error: { code: number; message: string } };
    expect(reply.jsonrpc).toBe("2.0");
    expect(reply.id).toBe("offline-1");
    expect(reply.error.code).toBe(-32000);
    expect(reply.error.message).toContain("not reachable");
  });
});

it("forwards workspace errors with matching ids, including a mixed batch, and refuses a mismatched 503", async () => {
  const detail = "Storage needs recovery.";
  const unavailable = (id: number | null) => ({ jsonrpc: "2.0", id, error: {
    code: -32001, message: detail, data: { code: "workspace-unavailable", reason: "storage-needs-recovery", detail },
  } });
  const ping = (id: number | null) => ({ jsonrpc: "2.0", id, method: "ping" });
  const mixed = [unavailable(0), { jsonrpc: "2.0", id: null, result: {} }];
  const stub = await startStub((body, _req, res) => {
    const input = JSON.parse(body);
    res.writeHead(503);
    res.end(JSON.stringify(Array.isArray(input) ? mixed : unavailable(null)));
  });
  expect((await runBridge(stub.url, [JSON.stringify(ping(null))])).map(line => JSON.parse(line))).toEqual([unavailable(null)]);
  expect((await runBridge(stub.url, [JSON.stringify([ping(0), ping(null)])])).map(line => JSON.parse(line))).toEqual([mixed]);
  expect((await runBridge(stub.url, [JSON.stringify(ping(0))])).map(line => JSON.parse(line)))
    .toMatchObject([{ id: 0, error: { code: -32603 } }]);
});
