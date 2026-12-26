import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanupFallbackTmpDirs, envWithWritableTmpDir, writableTmpDir } from "./tmp-dir";

function stubVanishedTmpDir(): string {
  const baseTmp = os.tmpdir();
  const vanished = fs.mkdtempSync(path.join(baseTmp, "manuscript-tmpdir-gone-"));
  fs.rmSync(vanished, { recursive: true, force: true });
  vi.stubEnv("TMPDIR", vanished);
  return vanished;
}

describe("writableTmpDir", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    cleanupFallbackTmpDirs();
  });

  it("returns os.tmpdir() when it exists and is writable", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-tmpdir-ok-"));
    vi.stubEnv("TMPDIR", dir);
    try {
      expect(await writableTmpDir()).toBe(path.resolve(dir));
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("falls back to one shared private 0700 directory for parallel calls, deleted TMPDIR and read-only TMPDIR", async () => {
    const baseTmp = os.tmpdir();
    const vanished = stubVanishedTmpDir();

    const parallel = await Promise.all([writableTmpDir(), writableTmpDir(), writableTmpDir(), writableTmpDir()]);
    expect(new Set(parallel).size).toBe(1);
    const resolved = parallel[0];
    expect(resolved).not.toBe(path.resolve(vanished));
    expect(["/tmp", "/private/tmp"]).toContain(path.dirname(resolved));
    const stat = fs.lstatSync(resolved);
    expect(stat.isDirectory()).toBe(true);
    expect(stat.mode & 0o777).toBe(0o700);
    expect(fs.existsSync(vanished)).toBe(false);
    expect(await writableTmpDir()).toBe(resolved);

    const readOnly = fs.mkdtempSync(path.join(baseTmp, "manuscript-tmpdir-ro-"));
    fs.chmodSync(readOnly, 0o500);
    vi.stubEnv("TMPDIR", readOnly);
    try {
      const fromReadOnly = await writableTmpDir();
      expect(fromReadOnly).toBe(resolved);
    } finally {
      fs.chmodSync(readOnly, 0o700);
      fs.rmSync(readOnly, { recursive: true, force: true });
    }
  });

  it("replaces a cached fallback directory when it is removed", async () => {
    stubVanishedTmpDir();
    const first = await writableTmpDir();
    fs.rmSync(first, { recursive: true, force: true });

    const next = await writableTmpDir();
    expect(next).not.toBe(first);
    expect(fs.lstatSync(next).mode & 0o777).toBe(0o700);
  });

  it("replaces a cached fallback directory when its mode opens to other users", async () => {
    stubVanishedTmpDir();
    const first = await writableTmpDir();
    fs.chmodSync(first, 0o755);

    const next = await writableTmpDir();
    expect(next).not.toBe(first);
    expect(fs.lstatSync(next).mode & 0o777).toBe(0o700);
  });

  it("replaces a cached fallback directory when its permissions remove owner access", async () => {
    stubVanishedTmpDir();
    const first = await writableTmpDir();
    fs.chmodSync(first, 0o000);
    try {
      const next = await writableTmpDir();
      expect(next).not.toBe(first);
      expect(fs.lstatSync(next).mode & 0o777).toBe(0o700);
    } finally {
      fs.chmodSync(first, 0o700);
    }
  });

  it("replaces a cached fallback directory when swapped for a symlink", async () => {
    const symlinkTarget = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-tmpdir-link-"));
    stubVanishedTmpDir();
    try {
      const first = await writableTmpDir();
      fs.rmSync(first, { recursive: true, force: true });
      fs.symlinkSync(symlinkTarget, first);

      const next = await writableTmpDir();
      expect(next).not.toBe(first);
      expect(fs.lstatSync(next).isSymbolicLink()).toBe(false);
      expect(fs.lstatSync(next).mode & 0o777).toBe(0o700);
    } finally {
      fs.rmSync(symlinkTarget, { recursive: true, force: true });
    }
  });

  it("replaces a cached fallback directory when owned by another uid", async () => {
    stubVanishedTmpDir();
    const first = await writableTmpDir();
    const realLstat = fsp.lstat.bind(fsp);
    const realStat = fs.lstatSync(first);
    vi.spyOn(fsp, "lstat").mockImplementation(async (target) => {
      if (String(target) === first) {
        return {
          ...realStat,
          isDirectory: () => true,
          isSymbolicLink: () => false,
          uid: (typeof process.getuid === "function" ? process.getuid() : 0) + 1,
          mode: 0o40700,
        } as Awaited<ReturnType<typeof fsp.lstat>>;
      }
      return realLstat(target);
    });

    const next = await writableTmpDir();
    expect(next).not.toBe(first);
    expect(fs.lstatSync(next).mode & 0o777).toBe(0o700);
  });

  it("joins a concurrent replacement instead of creating two folders when a cached fallback vanishes", async () => {
    stubVanishedTmpDir();
    const first = await writableTmpDir();
    fs.rmSync(first, { recursive: true, force: true });

    const realLstat = fsp.lstat.bind(fsp);
    const realMkdtemp = fsp.mkdtemp.bind(fsp);
    let releaseSecond!: () => void;
    const secondBlocked = new Promise<void>((resolve) => {
      releaseSecond = resolve;
    });
    let firstSawGone = 0;
    let mkdtempCalls = 0;

    vi.spyOn(fsp, "lstat").mockImplementation(async (target) => {
      if (String(target) === first) {
        firstSawGone += 1;
        if (firstSawGone === 2) await secondBlocked;
      }
      return realLstat(target);
    });
    vi.spyOn(fsp, "mkdtemp").mockImplementation(async (prefix) => {
      mkdtempCalls += 1;
      const created = await realMkdtemp(prefix);
      releaseSecond();
      return created;
    });

    const [a, b] = await Promise.all([writableTmpDir(), writableTmpDir()]);
    expect(a).not.toBe(first);
    expect(b).toBe(a);
    expect(mkdtempCalls).toBe(1);
  });

  it("evicts a rejected mkdtemp promise from the cache so the next call succeeds", async () => {
    stubVanishedTmpDir();
    const realMkdtemp = fsp.mkdtemp.bind(fsp);
    vi.spyOn(fsp, "mkdtemp")
      .mockRejectedValueOnce(new Error("transient mkdtemp failure"))
      .mockImplementation((prefix) => realMkdtemp(prefix));

    await expect(writableTmpDir()).rejects.toThrow("transient mkdtemp failure");
    const recovered = await writableTmpDir();
    expect(fs.lstatSync(recovered).mode & 0o777).toBe(0o700);
  });

  it("removes only fallback folders created by this process during cleanupFallbackTmpDirs", async () => {
    stubVanishedTmpDir();
    const own = await writableTmpDir();
    const foreign = fs.mkdtempSync(path.join(path.dirname(own), "manuscript-tmp-foreign-"));
    try {
      cleanupFallbackTmpDirs();
      expect(fs.existsSync(own)).toBe(false);
      expect(fs.existsSync(foreign)).toBe(true);
    } finally {
      fs.rmSync(foreign, { recursive: true, force: true });
    }
  });

  it("handles an empty TMPDIR string and throws when no candidate is writable", async () => {
    vi.spyOn(os, "tmpdir").mockReturnValue("");
    const fallback = await writableTmpDir();
    expect(["/tmp", "/private/tmp"]).toContain(path.dirname(fallback));

    vi.spyOn(fsp, "stat").mockRejectedValue(Object.assign(new Error("gone"), { code: "ENOENT" }));
    await expect(writableTmpDir()).rejects.toThrow("No writable temporary directory is available.");
  });

  it("repairs a stale or relative TMPDIR in child process environments without touching a valid absolute one", async () => {
    const valid = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-tmpdir-env-"));
    const vanished = fs.mkdtempSync(path.join(os.tmpdir(), "manuscript-tmpdir-stale-"));
    fs.rmSync(vanished, { recursive: true, force: true });
    try {
      const kept = await envWithWritableTmpDir(undefined, { PATH: "/usr/bin", TMPDIR: valid });
      expect(kept.TMPDIR).toBe(path.resolve(valid));
      const repaired = await envWithWritableTmpDir(undefined, { PATH: "/usr/bin", TMPDIR: vanished });
      expect(repaired.TMPDIR).toBeTruthy();
      expect(repaired.TMPDIR).not.toBe(vanished);
      expect(fs.statSync(repaired.TMPDIR!).isDirectory()).toBe(true);
      const relative = path.relative(process.cwd(), valid) || ".";
      const resolved = await envWithWritableTmpDir(undefined, { PATH: "/usr/bin", TMPDIR: relative });
      expect(resolved.TMPDIR).toBe(path.resolve(valid));
    } finally {
      fs.rmSync(valid, { recursive: true, force: true });
    }
  });
});
