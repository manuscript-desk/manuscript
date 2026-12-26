import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { workspaceStorage } from "../workspace/index.ts";
import { latexWorkspace, type LatexWorkspace } from "./workspace";
import type { BuildId, BuildRecord } from "./types";

// A stand-in latexmk on PATH, so the builder runs a real child process with no TeX installed.
// It reads what to do from `.fake-latexmk` in the repo root and records its arguments in `.fake-latexmk-calls`.
const FAKE = `#!/bin/sh
echo "$*" >> ../.fake-latexmk-calls
mkdir -p "$THESIS_OUT"
cp ../.fixture.bbl "$THESIS_OUT/main.bbl"
printf 'Input:1:%s/main.tex\\n' "$PWD" | gzip > "$THESIS_OUT/main.synctex.gz"
: > "$THESIS_OUT/main.aux"
case "$(cat ../.fake-latexmk 2>/dev/null)" in
  error)
    printf '%%PDF-1.4 error' > "$THESIS_OUT/main.pdf"
    printf './main.tex:3: Undefined control sequence.\\nl.3 First \\\\foo\\nOutput written on main.pdf (1 page, 14 bytes).\\n' > "$THESIS_OUT/main.log"
    exit 12 ;;
  stale)
    seq 1 100 | sed 's/^/log line /' > "$THESIS_OUT/main.log"
    exit 12 ;;
  quiet)
    exit 0 ;;
  *)
    printf '%%PDF-1.4 fine' > "$THESIS_OUT/main.pdf"
    printf 'Output written on main.pdf (3 pages, 13 bytes).\\n' > "$THESIS_OUT/main.log"
    exit 0 ;;
esac
`;

let root: string;
let bin: string;
let workspace: LatexWorkspace;

async function scenario(name: "fine" | "error" | "stale" | "quiet") {
  await fs.writeFile(path.join(root, ".fake-latexmk"), name);
}
async function calls(): Promise<string[]> {
  return (await fs.readFile(path.join(root, ".fake-latexmk-calls"), "utf8").catch(() => "")).split("\n").filter(Boolean);
}
async function settled(previous?: BuildId): Promise<BuildRecord> {
  for (let i = 0; i < 400; i += 1) {
    const { build } = await workspace.status();
    if (!build.running && !build.queued && build.last && build.last.id !== previous) return build.last;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("The build did not settle.");
}

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "latex-builds-"));
  bin = await fs.mkdtemp(path.join(os.tmpdir(), "latex-builds-bin-"));
  await fs.writeFile(path.join(bin, "latexmk"), FAKE, { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.writeFile(path.join(root, ".gitignore"), ".fake-latexmk*\n");
  await fs.copyFile(path.join(import.meta.dirname, "../bibliography/fixtures/thesis.bbl"), path.join(root, ".fixture.bbl"));
  await fs.mkdir(path.join(root, "thesis"));
  await fs.writeFile(path.join(root, "thesis/main.tex"), "\\documentclass{article}\n\\begin{document}\nFirst.\n\\end{document}\n");
  execFileSync("git", ["add", "."], { cwd: root });
  await scenario("fine");
  workspace = latexWorkspace(root);
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await workspace.started();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(bin, { recursive: true, force: true });
});

describe("the builder follows the disk", () => {
  it("builds once for the first poll, not again while nothing changes, and again after a change", async () => {
    const first = await settled();
    expect(first.outcome).toMatchObject({ kind: "built", pages: 3 });
    expect(first.outcome.kind === "built" && first.outcome.citations).toEqual({ numbers: { rashid2018eeg: 1, song2023eeg: 2 }, inputs: ["thesis/main.tex"] });
    const saved = JSON.parse(await fs.readFile(path.join(root, ".manuscript/latex/builds", first.id, "record.json"), "utf8"));
    expect(saved.outcome.citations).toEqual(first.outcome.kind === "built" && first.outcome.citations);
    await workspace.status();
    await workspace.status();
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await calls()).toHaveLength(1);
    await fs.writeFile(path.join(root, "thesis/main.tex"), "\\documentclass{article}\n\\begin{document}\nChanged.\n\\end{document}\n");
    await settled(first.id);
    expect(await calls()).toHaveLength(2);
  });

  it("passes -gg only for a build from scratch", async () => {
    const first = await settled();
    workspace.build({ fresh: true });
    await settled(first.id);
    expect((await calls()).map((line) => line.includes("-gg"))).toEqual([false, true]);
  });

  it("shows a PDF that a build with errors rewrote, with its errors", async () => {
    await scenario("error");
    const record = await settled();
    expect(record.outcome).toMatchObject({ kind: "built", pages: 1 });
    expect(record.outcome.kind === "built" && record.outcome.diagnostics).toEqual([
      expect.objectContaining({ severity: "error", file: "thesis/main.tex", line: 3, message: "Undefined control sequence." }),
    ]);
  });

  it("keeps the last good PDF when a later build fails, and keeps only the last 60 log lines", async () => {
    const good = await settled();
    await scenario("stale");
    workspace.build({ fresh: false });
    const failed = await settled(good.id);
    expect(failed.outcome.kind).toBe("failed");
    const tail = failed.outcome.kind === "failed" ? failed.outcome.logTail.split("\n") : [];
    expect(tail).toHaveLength(60);
    expect(tail.at(-1)).toBe("log line 100");
    expect((await workspace.status()).build.shown?.id).toBe(good.id);
  });

  it("counts a run with nothing to do as built, because the PDF on disk is current", async () => {
    const good = await settled();
    await scenario("quiet");
    workspace.build({ fresh: false });
    expect((await settled(good.id)).outcome.kind).toBe("built");
  });

  it("reports a build that cannot start as crashed", async () => {
    const gitOnly = await fs.mkdtemp(path.join(os.tmpdir(), "latex-builds-git-"));
    await fs.symlink(execFileSync("which", ["git"], { encoding: "utf8" }).trim(), path.join(gitOnly, "git"));
    vi.stubEnv("PATH", gitOnly);
    try {
      expect((await settled()).outcome.kind).toBe("crashed");
    } finally {
      await fs.rm(gitOnly, { recursive: true, force: true });
    }
  });

  it("loads an older retained PDF with no citation facts", async () => {
    const restored = await fs.mkdtemp(path.join(os.tmpdir(), "latex-old-record-"));
    try {
      execFileSync("git", ["init", "-q"], { cwd: restored });
      const id = "1760000000000-1";
      const folder = path.join(restored, ".manuscript/latex/builds", id);
      await fs.mkdir(folder, { recursive: true });
      await fs.writeFile(path.join(folder, "main.pdf"), "%PDF-old");
      await fs.writeFile(path.join(folder, "record.json"), JSON.stringify({ id, startedAt: "2026-11-24", durationMs: 1, sources: {}, outcome: { kind: "built", pages: 1, bytes: 8, diagnostics: [] } }));
      const old = latexWorkspace(restored);
      const status = await old.status();
      expect(status.build.shown?.outcome).toMatchObject({ kind: "built", citations: null });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect((await old.status()).build.running).toBeNull();
    } finally { await fs.rm(restored, { recursive: true, force: true }); }
  });
});

describe("the build, sync and pdf routes", () => {
  const post = (url: string, body: unknown, site = "same-origin") => new Request(`http://localhost:3200${url}`, {
    method: "POST", headers: { host: "localhost:3200", "content-type": "application/json", "sec-fetch-site": site }, body: JSON.stringify(body),
  });

  it("validates bodies, refuses other sites and serves a retained PDF", async () => {
    vi.stubEnv("MANUSCRIPT_ROOT", root);
    workspace = latexWorkspace(workspaceStorage());
    const [build, sync, pdf] = await Promise.all([
      import("../../app/api/latex/build/route"), import("../../app/api/latex/sync/route"), import("../../app/api/latex/pdf/[build]/route"),
    ]);
    const record = await settled();

    expect((await build.POST(post("/api/latex/build", { fresh: "yes" }))).status).toBe(400);
    expect((await build.POST(post("/api/latex/build", {}, "cross-site"))).status).toBe(403);
    expect((await build.POST(post("/api/latex/build", {}))).status).toBe(200);
    await settled(record.id);

    expect((await sync.POST(post("/api/latex/sync", { to: "pdf", build: "nope", path: "thesis/main.tex", line: 1, column: 0 }))).status).toBe(400);
    expect((await sync.POST(post("/api/latex/sync", { to: "source", build: record.id, page: 1, x: 1, y: 1 }, "cross-site"))).status).toBe(403);
    const missing = await sync.POST(post("/api/latex/sync", { to: "pdf", build: "1234567890123-1", path: "thesis/main.tex", line: 1, column: 0 }));
    expect(await missing.json()).toMatchObject({ to: "nothing" });

    const get = (id: string) => pdf.GET(new Request(`http://localhost:3200/api/latex/pdf/${id}`, { headers: { host: "localhost:3200", "sec-fetch-site": "same-origin" } }), { params: Promise.resolve({ build: id }) });
    const served = await get(record.id);
    expect(served.status).toBe(200);
    expect(served.headers.get("content-type")).toBe("application/pdf");
    expect(served.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await served.text()).toBe("%PDF-1.4 fine");
    expect((await get("1234567890123-1")).status).toBe(404);
  });
});
