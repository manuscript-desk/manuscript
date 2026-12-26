import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as engine from "@/lib/browser/engine";
import { claimLease } from "@/lib/browser/lifecycle";
import * as service from "@/lib/browser/oxford-session-service";
import { oxfordSessionViewSchema } from "@/lib/browser/oxford-session-types";
import { recordSignInCompleted, recordSignInRequested } from "@/lib/browser/oxford-session";
import { DELETE, GET, PATCH } from "./route";

vi.mock("@/lib/repo", () => ({ repoRoot: () => root }));

let folder: string;
let root: string;
let profile: string;
const url = "http://localhost:3278/api/research/oxford-session";
const request = (method: string, body?: string, extra?: Record<string, string>) => new Request(url, {
  method, body, headers: { host: "localhost:3278", "content-type": "application/json", ...extra },
});
const update = (body: unknown) => PATCH(request("PATCH", JSON.stringify(body)));
const forget = () => DELETE(request("DELETE", '{"confirm":"forget"}'));
const status = async (response: Response, code: number) => {
  expect(response.status).toBe(code);
  expect(response.headers.get("cache-control")).toBe("no-store");
  return response.json();
};

beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "oxford-route-test-")));
  root = path.join(folder, "repo");
  profile = path.join(folder, "profile");
  await fs.mkdir(root);
  vi.stubEnv("MANUSCRIPT_RESEARCH_PROFILE", profile);
  vi.stubEnv("MANUSCRIPT_LIBRARY_PROXY", "proxy.library.test");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await fs.rm(folder, { recursive: true, force: true });
});

it("rejects non-local requests before inspecting the profile or parsing a mutation", async () => {
  const nonLocal: Record<string, string>[] = [{ host: "remote.test" }, { origin: "http://remote.test" }, { "sec-fetch-site": "cross-site" }];
  for (const [method, handler] of [["GET", GET], ["PATCH", PATCH], ["DELETE", DELETE]] as const) {
    for (const headers of nonLocal) {
      await status(await handler(request(method, method === "GET" ? undefined : "invalid", headers)), 403);
    }
    if (method !== "GET") await status(await handler(request(method, "invalid", { "content-type": "text/plain" })), 403);
  }
  await expect(fs.stat(profile)).rejects.toHaveProperty("code", "ENOENT");
});

it("reports configured: false when MANUSCRIPT_LIBRARY_PROXY is unset", async () => {
  vi.stubEnv("MANUSCRIPT_LIBRARY_PROXY", "");
  const view = await status(await GET(request("GET")), 200);
  expect(oxfordSessionViewSchema.parse(view)).toEqual({ configured: false, session: { kind: "none" }, maxAgeDays: 7, timeMachine: "unknown", busy: false });
});

it("returns a strict view, saves the limit and forgets locally without creating an engine", async () => {
  const first = await status(await GET(request("GET")), 200);
  expect(oxfordSessionViewSchema.parse(first)).toEqual({ configured: true, session: { kind: "none" }, maxAgeDays: 7, timeMachine: "unknown", busy: false });
  await expect(fs.stat(profile)).rejects.toHaveProperty("code", "ENOENT");
  expect(await status(await update({ maxAgeDays: 5 }), 200)).toMatchObject({ maxAgeDays: 5, timeMachine: process.platform === "darwin" ? "excluded" : "unknown" });
  const now = new Date().toISOString();
  await recordSignInRequested(profile, now);
  await recordSignInCompleted(profile, now);
  await fs.writeFile(path.join(profile, "Default/Cookies"), "fixture");
  expect(await status(await GET(request("GET")), 200)).toMatchObject({ session: { kind: "recorded", signedInAt: now } });
  expect(await status(await forget(), 200)).toMatchObject({ session: { kind: "none" }, maxAgeDays: 5 });
  expect(await status(await forget(), 200)).toMatchObject({ session: { kind: "none" }, maxAgeDays: 5 });
  await expect(fs.stat(path.join(profile, "Default/Cookies"))).rejects.toHaveProperty("code", "ENOENT");
  expect(engine.existingResearchBrowser(root)).toBeUndefined();
});

it("exposes a corrupt limit, returns success after Forget and accepts a repair to seven days", async () => {
  await status(await update({ maxAgeDays: 3 }), 200);
  const now = new Date().toISOString();
  await recordSignInRequested(profile, now);
  await recordSignInCompleted(profile, now);
  const cookies = path.join(profile, "Default/Cookies");
  await fs.writeFile(cookies, "fixture");
  const policy = path.join(profile, ".manuscript-oxford-policy.json");
  await fs.writeFile(policy, "{");
  expect(oxfordSessionViewSchema.parse(await status(await GET(request("GET")), 200)))
    .toMatchObject({ session: { kind: "unrecorded" }, maxAgeDays: null });
  expect(await status(await forget(), 200)).toMatchObject({ session: { kind: "none" }, maxAgeDays: null });
  await expect(fs.lstat(cookies)).rejects.toHaveProperty("code", "ENOENT");
  expect(await fs.readFile(policy, "utf8")).toBe("{");
  expect(await status(await update({ maxAgeDays: 7 }), 200)).toMatchObject({ session: { kind: "none" }, maxAgeDays: 7 });
});

it("reports busy during cold Forget without creating an engine", async () => {
  await status(await update({ maxAgeDays: 7 }), 200);
  const cookies = path.join(profile, "Default/Cookies");
  await fs.writeFile(cookies, "fixture");
  const rm = fs.rm.bind(fs);
  const entered = Promise.withResolvers<void>();
  const resume = Promise.withResolvers<void>();
  vi.spyOn(fs, "rm").mockImplementation(async (file, options) => {
    if (file === cookies) {
      entered.resolve();
      await resume.promise;
    }
    return rm(file, options);
  });
  const pending = forget();
  try {
    await Promise.race([entered.promise, pending.then(() => { throw new Error("Forget finished before it reached the cookie file."); })]);
    expect(await status(await GET(request("GET")), 200)).toMatchObject({ busy: true, session: { kind: "forgetting" } });
    expect(engine.existingResearchBrowser(root)).toBeUndefined();
  } finally {
    resume.resolve();
    expect(await status(await pending, 200)).toMatchObject({ busy: false, session: { kind: "none" } });
  }
});

it("rejects malformed, oversized or unexpected mutation fields without reflecting them", async () => {
  for (const body of [{ maxAgeDays: 0 }, { maxAgeDays: 91 }, { maxAgeDays: 2.5 }, { maxAgeDays: "7" }, { maxAgeDays: 3, untrusted: 0 }]) {
    expect(JSON.stringify(await status(await update(body), 400))).not.toContain("untrusted");
  }
  for (const body of ["", "{}", '{"confirm":"other"}', '{"confirm":"forget","extra":true}']) await status(await DELETE(request("DELETE", body)), 400);
  await status(await PATCH(request("PATCH", " ".repeat(1025))), 413);
  await status(await DELETE(request("DELETE", " ".repeat(257))), 413);
  await expect(fs.stat(profile)).rejects.toHaveProperty("code", "ENOENT");
});

it("returns a conflict for busy engines and leaves a foreign owner's cookie files alone", async () => {
  await status(await update({ maxAgeDays: 7 }), 200);
  const busy = vi.spyOn(service, "forgetOxfordSession").mockResolvedValueOnce({ ok: false, code: "busy", message: "Finish the current hand-over." });
  expect(await status(await forget(), 409)).toEqual({ code: "busy", error: "Finish the current hand-over." });
  busy.mockRestore();
  const cookie = path.join(profile, "Default/Cookies");
  await fs.writeFile(cookie, "fixture");
  const lease = await claimLease(profile, randomUUID());
  try {
    expect(await status(await forget(), 409)).toMatchObject({ code: "profile-in-use" });
    expect(await fs.readFile(cookie, "utf8")).toBe("fixture");
  } finally { await lease.release(); }
});

it("returns a fixed no-store error for an unsafe profile without disclosing its path", async () => {
  vi.stubEnv("MANUSCRIPT_RESEARCH_PROFILE", root);
  for (const response of [await GET(request("GET")), await update({ maxAgeDays: 7 }), await forget()]) {
    expect(JSON.stringify(await status(response, 503))).not.toContain(root);
  }
});
