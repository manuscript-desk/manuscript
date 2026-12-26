import { workspaceStorage } from "@/lib/workspace";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import { NATURE_STYLE, presetStyle } from "@/lib/figure-style/schema";
import { STYLE_JSON_REL, STYLE_MPL_REL } from "@/lib/figure-style/service";
import { GET, PUT } from "./route";

const roots: string[] = [];
const previousRoot = process.env.MANUSCRIPT_ROOT;

async function setupRoot(): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-fig-route-"));
  roots.push(dir);
  await fs.mkdir(path.join(dir, "figures"), { recursive: true });
  process.env.MANUSCRIPT_ROOT = dir;
  return dir;
}

afterEach(async () => {
  if (previousRoot === undefined) delete process.env.MANUSCRIPT_ROOT;
  else process.env.MANUSCRIPT_ROOT = previousRoot;
  while (roots.length) {
    await fs.rm(roots.pop()!, { recursive: true, force: true });
  }
});

function makeRequest(method: "GET" | "PUT", body?: string, headers?: Record<string, string>): Request {
  const merged: Record<string, string> = {
    host: "127.0.0.1:3000",
    ...(method === "PUT" ? { "content-type": "application/json" } : {}),
    ...headers,
  };
  return new Request("http://127.0.0.1:3000/api/figure-style", {
    method,
    headers: merged,
    ...(body !== undefined ? { body } : {}),
  });
}

describe("/api/figure-style route", () => {
  it("refuses foreign Host on GET and foreign Host, Origin, cross-site sec-fetch-site and text/plain on PUT without writing", async () => {
    const root = await setupRoot();
    const payload = JSON.stringify({ spec: presetStyle("academic-thesis") });

    const foreignGet = await GET(makeRequest("GET", undefined, { host: "evil.example:3000" }));
    expect(foreignGet.status).toBe(403);

    const cases: Array<[string, Request]> = [
      ["foreign host", makeRequest("PUT", payload, { host: "evil.example:3000" })],
      ["foreign origin", makeRequest("PUT", payload, { origin: "https://evil.example" })],
      ["cross-site", makeRequest("PUT", payload, { "sec-fetch-site": "cross-site" })],
      ["text/plain", makeRequest("PUT", payload, { "content-type": "text/plain" })],
    ];

    for (const [, req] of cases) {
      const res = await PUT(req);
      expect(res.status).toBe(403);
    }

    await expect(fs.stat(path.join(root, STYLE_JSON_REL))).rejects.toThrow();
  });

  it("returns 413 on oversized bodies and 400 on invalid JSON, injected names or bare specs without writing", async () => {
    const root = await setupRoot();

    const tooBig = await PUT(makeRequest("PUT", "x".repeat(70_000)));
    expect(tooBig.status).toBe(413);

    const badJson = await PUT(makeRequest("PUT", "{not-json"));
    expect(badJson.status).toBe(400);

    const injectedName = await PUT(
      makeRequest(
        "PUT",
        JSON.stringify({ spec: { ...presetStyle("nature"), name: "Nature\u2028text.usetex: True" } }),
      ),
    );
    expect(injectedName.status).toBe(400);

    const bareSpec = await PUT(makeRequest("PUT", JSON.stringify(presetStyle("academic-thesis"))));
    expect(bareSpec.status).toBe(400);

    const extraKey = await PUT(
      makeRequest("PUT", JSON.stringify({ spec: presetStyle("academic-thesis"), extra: true })),
    );
    expect(extraKey.status).toBe(400);

    await expect(fs.stat(path.join(root, STYLE_JSON_REL))).rejects.toThrow();
    await expect(fs.stat(path.join(root, STYLE_MPL_REL))).rejects.toThrow();
  });

  it("ignores any If-Match header and uses only the JSON body base field", async () => {
    await setupRoot();

    const firstPut = await PUT(makeRequest("PUT", JSON.stringify({ spec: presetStyle("nature") })));
    expect(firstPut.status).toBe(200);

    const withStaleIfMatch = await PUT(
      makeRequest("PUT", JSON.stringify({ spec: presetStyle("academic-thesis") }), { "if-match": "stale-etag" }),
    );
    expect(withStaleIfMatch.status).toBe(200);
    const body = (await withStaleIfMatch.json()) as { spec: { preset: string } };
    expect(body.spec.preset).toBe("academic-thesis");
  });

  it("saves via PUT, reads via GET and returns 409 on stale base revision", async () => {
    await setupRoot();

    const initial = await GET(makeRequest("GET"));
    expect(initial.status).toBe(200);
    const initialBody = (await initial.json()) as { seeded: boolean; spec: { preset: string } };
    expect(initialBody.seeded).toBe(true);
    expect(initialBody.spec.preset).toBe("nature");

    const firstPut = await PUT(makeRequest("PUT", JSON.stringify({ spec: presetStyle("nature") })));
    expect(firstPut.status).toBe(200);
    const firstBody = (await firstPut.json()) as { revision: string; seeded: boolean };
    expect(firstBody.seeded).toBe(false);

    const secondPut = await PUT(
      makeRequest("PUT", JSON.stringify({ spec: presetStyle("academic-thesis"), base: firstBody.revision })),
    );
    expect(secondPut.status).toBe(200);
    const secondBody = (await secondPut.json()) as { revision: string };

    const stalePut = await PUT(
      makeRequest("PUT", JSON.stringify({ spec: presetStyle("nature-npg"), base: firstBody.revision })),
    );
    expect(stalePut.status).toBe(409);
    const conflictBody = (await stalePut.json()) as {
      error: string;
      conflict?: boolean;
      current?: { revision: string; spec: { preset: string } };
    };
    expect(conflictBody.conflict).toBe(true);
    expect(conflictBody.current?.revision).toBe(secondBody.revision);
    expect(conflictBody.current?.spec.preset).toBe("academic-thesis");
  });

  it("returns 409 when an agent run lock holds the workspace", async () => {
    const root = await setupRoot();
    await acquireLock(workspaceStorage(), { runId: "run-route-held-test", sectionId: "sec:held" });
    try {
      const res = await PUT(makeRequest("PUT", JSON.stringify({ spec: NATURE_STYLE })));
      expect(res.status).toBe(409);
      const body = (await res.json()) as { held?: boolean; sectionId?: string };
      expect(body.held).toBe(true);
      expect(body.sectionId).toBe("sec:held");
      await expect(fs.stat(path.join(root, STYLE_JSON_REL))).rejects.toThrow();
    } finally {
      await releaseLock(root, "run-route-held-test");
    }
  });
});
