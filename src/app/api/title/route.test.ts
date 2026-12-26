import { workspaceStorage } from "@/lib/workspace";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import { latexWorkspace } from "@/lib/latex/workspace";
import { POST } from "./route";

let root: string;
let bin: string;
const headers = { host: "localhost:3278", "content-type": "application/json" };
const post = (body: unknown, extra: Record<string, string> = {}) =>
  POST(new Request("http://localhost:3278/api/title", { method: "POST", headers: { ...headers, ...extra }, body: JSON.stringify(body) }));
const metadata = "\\newcommand{\\thesistitle}{Thesis Title}\n\\newcommand{\\thesissubtitle}{}\n";

describe("POST /api/title", () => {
  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "title-route-"));
    bin = fs.mkdtempSync(path.join(os.tmpdir(), "title-route-bin-"));
    execFileSync("git", ["init", "-q"], { cwd: root });
    fs.mkdirSync(path.join(root, "thesis"));
    fs.writeFileSync(path.join(root, "thesis/metadata.tex"), metadata);
    fs.writeFileSync(path.join(bin, "latexmk"), '#!/bin/sh\nmkdir -p "$THESIS_OUT"\nprintf "%%PDF-1.4 fake" > "$THESIS_OUT/main.pdf"\n', { mode: 0o755 });
    execFileSync("git", ["add", "."], { cwd: root });
    vi.stubEnv("MANUSCRIPT_ROOT", root);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  });
  afterEach(async () => {
    await releaseLock(root, "test-run");
    for (let i = 0; i < 100; i++) {
      const status = await latexWorkspace(workspaceStorage()).status();
      if (!status.build.running && !status.build.queued) break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    vi.unstubAllEnvs();
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(bin, { recursive: true, force: true });
  });

  it("refuses other sites, other origins and other content types", async () => {
    expect((await post({ title: "T" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await post({ title: "T" }, { origin: "http://other.example" })).status).toBe(403);
    expect((await post({ title: "T" }, { "content-type": "text/plain" })).status).toBe(403);
    expect(fs.readFileSync(path.join(root, "thesis/metadata.tex"), "utf8")).toBe(metadata);
  });

  it("answers 400 for an empty body and a wrong type", async () => {
    expect((await post({})).status).toBe(400);
    expect((await post({ title: 3 })).status).toBe(400);
    expect((await post({ title: "x".repeat(1001) })).status).toBe(400);
    expect((await post({ subtitle: "x".repeat(1001) })).status).toBe(400);
    expect(fs.readFileSync(path.join(root, "thesis/metadata.tex"), "utf8")).toBe(metadata);
  });

  it("saves and the bytes on disk change", async () => {
    const response = await post({ title: "My title", subtitle: "A sub" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "saved" });
    expect(fs.readFileSync(path.join(root, "thesis/metadata.tex"), "utf8")).toBe("\\newcommand{\\thesistitle}{My title}\n\\newcommand{\\thesissubtitle}{A sub}\n");
  });

  it("answers held for a live lock and writes nothing", async () => {
    await acquireLock(workspaceStorage(), { runId: "test-run", sectionId: "intro" });
    const response = await post({ title: "My title" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "held", sectionId: "intro" });
    expect(fs.readFileSync(path.join(root, "thesis/metadata.tex"), "utf8")).toBe(metadata);
  });
});
