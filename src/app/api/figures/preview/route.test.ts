import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { previewFixture, png } from "@/lib/figures/preview-test-helpers";
import { serveFigurePreview } from "./route";

let fixture: Awaited<ReturnType<typeof previewFixture>>;
const figure = "space and #.PDF";
beforeEach(async () => {
  fixture = await previewFixture();
  await fixture.write(figure);
});
afterEach(async () => { await fixture.cleanup(); });

const request = (file: string | null = figure, headers: Record<string, string> = {}) => new Request(
  `http://localhost/api/figures/preview${file === null ? "" : "?path=" + encodeURIComponent(file)}`,
  { headers: { host: "localhost", "sec-fetch-site": "same-origin", ...headers } },
);

it.each([{ host: "outside.example" }, { "sec-fetch-site": "cross-site" }] as Record<string, string>[])("refuses a forbidden request before calling the service", async (headers) => {
  const get = vi.fn();
  expect((await serveFigurePreview(request(figure, headers), { get })).status).toBe(403);
  expect(get).not.toHaveBeenCalled();
});

it.each([null, "", "../escape.pdf", "/absolute.pdf", "C:/absolute.pdf", "a/./x.pdf", "a//x.pdf", "a\\x.pdf", "a\0b.pdf", "x.png"])(
  "refuses the invalid query path %s before calling the service", async (file) => {
    const get = vi.fn();
    expect((await serveFigurePreview(request(file), { get })).status).toBe(404);
    expect(get).not.toHaveBeenCalled();
  },
);

it("returns 404 for missing, symbolic and non-regular files and symbolic directories", async () => {
  const service = fixture.service();
  await fs.symlink(figure, path.join(fixture.figures, "linked.pdf"));
  await fs.mkdir(path.join(fixture.figures, "dir.pdf"));
  await fs.mkdir(path.join(fixture.figures, "sub"));
  await fixture.write("sub/deep.pdf");
  await fs.symlink("sub", path.join(fixture.figures, "alias"));
  for (const file of ["missing.pdf", "linked.pdf", "dir.pdf", "alias/deep.pdf"]) {
    expect((await serveFigurePreview(request(file), service)).status).toBe(404);
  }
  expect(fixture.spawner).not.toHaveBeenCalled();
});

it("serves a PNG with revalidation headers and supports strong, weak and unquoted tags", async () => {
  const service = fixture.service();
  const pending = serveFigurePreview(request(), service);
  (await fixture.at(0)).close();
  (await fixture.at(1)).close();
  const response = await pending;
  const etag = response.headers.get("etag")!;
  expect(response.status).toBe(200);
  expect(etag).toMatch(/^"[a-f0-9]{64}"$/);
  expect(response.headers.get("content-type")).toBe("image/png");
  expect(response.headers.get("cache-control")).toBe("no-cache");
  expect(response.headers.get("x-content-type-options")).toBe("nosniff");
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png);
  for (const candidate of [etag, `"different", W/${etag}`, etag.slice(1, -1)]) {
    const notModified = await serveFigurePreview(request(figure, { "if-none-match": candidate }), service);
    expect(notModified.status).toBe(304);
    expect(notModified.headers.get("etag")).toBe(etag);
    expect(notModified.headers.get("cache-control")).toBe("no-cache");
    expect(notModified.headers.get("x-content-type-options")).toBe("nosniff");
    expect(notModified.body).toBeNull();
  }
  expect((await serveFigurePreview(request(figure, { "if-none-match": '"different"' }), service)).status).toBe(200);
  expect(fixture.spawner).toHaveBeenCalledTimes(2);
});

it("returns a revalidating 422 for a permanent failure", async () => {
  const pending = serveFigurePreview(request(), fixture.service());
  (await fixture.at(0)).close();
  (await fixture.at(1)).close(11);
  const response = await pending;
  expect(response.status).toBe(422);
  expect(response.headers.get("cache-control")).toBe("no-cache");
  expect(await response.text()).toBe("");
});

it.each(["linux", "missing"] as const)("answers 503 without spawning when the helper is %s", async (kind) => {
  if (kind === "missing") await fs.unlink(fixture.helperPath);
  const response = await serveFigurePreview(request(), fixture.service({ platform: kind === "linux" ? "linux" : "darwin" }));
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-preview-reason")).toBe("unavailable");
  expect(response.headers.get("retry-after")).toBeNull();
  expect(fixture.spawner).not.toHaveBeenCalled();
});

it("returns a non-cacheable 503 for a full queue", async () => {
  const response = await serveFigurePreview(request(), { get: async () => ({ status: "busy" }) });
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-preview-reason")).toBe("busy");
});

it("returns cooldown headers on 503 during a helper cooldown", async () => {
  const response = await serveFigurePreview(request(), {
    get: async () => ({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 42 }),
  });
  expect(response.status).toBe(503);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(response.headers.get("x-preview-reason")).toBe("cooldown");
  expect(response.headers.get("retry-after")).toBe("42");
});
