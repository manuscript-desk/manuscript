import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import { cleanupFallbackTmpDirs } from "../tmp-dir";
import { mergeText } from "./merge";

const git = spawnSync("git", ["--version"]).status === 0;
describe.skipIf(!git)("real git merge-file (requires git on PATH)", () => {
  const base = "one\ntwo\nthree\nfour\nfive\n";
  it("combines non-overlapping changes", async () => {
    expect(await mergeText(base, base.replace("one", "ours"), base.replace("five", "theirs"), "refuse"))
      .toEqual({ clean: true, text: "ours\ntwo\nthree\nfour\ntheirs\n" });
  });
  it("refuses overlapping changes", async () => {
    expect(await mergeText(base, base.replace("one", "ours"), base.replace("one", "theirs"), "refuse")).toEqual({ clean: false });
  });
  it("keeps ours only at the conflict and preserves other disk edits", async () => {
    expect(await mergeText(base, base.replace("one", "ours"), base.replace("one", "theirs").replace("five", "disk"), "mine"))
      .toEqual({ clean: true, text: "ours\ntwo\nthree\nfour\ndisk\n" });
  });
  it("merges edits to neighbouring lines, which plain git merge-file calls a conflict", async () => {
    expect(await mergeText("a\nb\nc\n", "a\nB\nc\n", "a\nb\nC\n", "refuse")).toEqual({ clean: true, text: "a\nB\nC\n" });
  });
  it("keeps the other side's neighbouring line when the author keeps their own", async () => {
    expect(await mergeText("a\nb\nc\n", "A2\nB\nc\n", "A1\nb\nC\n", "mine")).toEqual({ clean: true, text: "A2\nB\nC\n" });
    expect(await mergeText("a\nb\nc\n", "A2\nB\nc\n", "A1\nb\nC\n", "refuse")).toEqual({ clean: false });
  });
  it("round-trips text without a final newline, an empty text and carriage returns", async () => {
    expect(await mergeText("x", "x y", "x", "refuse")).toEqual({ clean: true, text: "x y" });
    expect(await mergeText("", "new\n", "", "refuse")).toEqual({ clean: true, text: "new\n" });
    expect(await mergeText("a\r\nb\r\n", "A\r\nb\r\n", "a\r\nB\r\n", "refuse")).toEqual({ clean: true, text: "A\r\nB\r\n" });
  });
  it("passes a live TMPDIR to git merge-file when process TMPDIR was deleted", async () => {
    const baseTmp = os.tmpdir();
    const realGit = execFileSync("which", ["git"], { encoding: "utf8" }).trim();
    const bin = fs.mkdtempSync(path.join(baseTmp, "manuscript-merge-bin-"));
    const marker = path.join(bin, "seen-tmpdir");
    fs.writeFileSync(
      path.join(bin, "git"),
      `#!/bin/sh\nprintf '%s' "$TMPDIR" > ${JSON.stringify(marker)}\nexec ${JSON.stringify(realGit)} "$@"\n`,
      { mode: 0o755 },
    );
    const vanished = fs.mkdtempSync(path.join(baseTmp, "manuscript-merge-gone-"));
    fs.rmSync(vanished, { recursive: true, force: true });
    vi.stubEnv("TMPDIR", vanished);
    vi.stubEnv("PATH", `${bin}:${process.env.PATH ?? ""}`);
    try {
      expect(await mergeText(base, base.replace("one", "ours"), base.replace("five", "theirs"), "refuse"))
        .toEqual({ clean: true, text: "ours\ntwo\nthree\nfour\ntheirs\n" });
      const seen = fs.readFileSync(marker, "utf8");
      expect(seen).not.toBe("");
      expect(seen).not.toBe(vanished);
      expect(fs.statSync(seen).isDirectory()).toBe(true);
      expect(fs.existsSync(vanished)).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      cleanupFallbackTmpDirs();
      fs.rmSync(bin, { recursive: true, force: true });
    }
  });
});
