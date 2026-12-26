import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { pdfThumbDir, pdfThumbSourceHash } from "../../../mac/pdfthumb";
import { pdfThumbHelperEnv, pdfThumbJailProfile, PDF_PREVIEW_LIMITS, type PdfPreviewService } from "./preview";
import { png, previewFixture } from "./preview-test-helpers";

let fixture: Awaited<ReturnType<typeof previewFixture>>;
const file = "plot.PDF";
beforeEach(async () => {
  fixture = await previewFixture();
  await fixture.write(file);
});
afterEach(async () => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  await fixture.cleanup();
});

async function firstRender(service = fixture.service()) {
  const result = service.get(file);
  const probe = await fixture.at(0);
  expect((await probe.input).toString()).toMatch(/^%PDF-/);
  probe.close();
  const child = await fixture.at(1);
  return { child, result, service };
}

it("pins the limits, empty environment and jailed helper arguments", async () => {
  expect(PDF_PREVIEW_LIMITS).toEqual({
    inputBytes: 16777216, capMB: 384, wallS: 12, parentKillMs: 15000, parentRssBytes: 536870912, stdoutBytes: 4194304, px: 1536, queue: 64,
  });
  const { child, result } = await firstRender();
  const helper = await fs.realpath(fixture.helperPath);
  const env = pdfThumbHelperEnv();
  expect(env.OS_ACTIVITY_MODE).toBe("disable");
  expect(env.__CF_USER_TEXT_ENCODING).toMatch(/^0x[0-9a-f]+:0x08000100:0$/);
  expect(Object.keys(env).sort()).toEqual(["OS_ACTIVITY_MODE", "__CF_USER_TEXT_ENCODING"]);
  expect(fixture.spawner.mock.calls).toEqual(Array.from({ length: 2 }, () => [
    "/usr/bin/sandbox-exec", ["-p", pdfThumbJailProfile(helper), helper, "1536", "384", "12"],
    { env, cwd: "/", stdio: ["pipe", "pipe", "ignore"], detached: false },
  ]));
  expect((await child.input).toString()).toBe(file);
  child.close();
  const etag = createHash("sha256").update(file + "\0test-version").digest("hex");
  await expect(result).resolves.toEqual({ status: "ok", png, etag });
  expect(await fixture.entries()).toEqual([`${etag}.png`]);
});

it("pins the static deny-by-default policy with literal ancestor metadata paths", () => {
  const profile = pdfThumbJailProfile('/private/cache/helper "name"/pdfthumb');
  expect(profile).toMatchInlineSnapshot(`
    "(version 1)
    (deny default (with no-report))
    (import "dyld-support.sb")
    (allow process-exec (literal "/private/cache/helper \\"name\\"/pdfthumb"))
    (allow file-read* (literal "/private/cache/helper \\"name\\"/pdfthumb") (subpath "/System/Library") (subpath "/usr/lib"))
    (allow file-read-metadata (literal "/private/cache/helper \\"name\\"") (literal "/private/cache") (literal "/private") (literal "/"))
    (allow sysctl-read)
    (deny network*)"
  `);
  expect(profile).not.toMatch(/mach-lookup|file-write/);

  const tmpProfile = pdfThumbJailProfile("/private/tmp/verify-manuscript/cache/pdfthumb");
  expect(tmpProfile).toContain(
    '(allow file-read-metadata (literal "/private/tmp/verify-manuscript/cache") (literal "/private/tmp/verify-manuscript") (literal "/private/tmp") (literal "/private") (literal "/"))',
  );
  expect(tmpProfile).not.toContain('(subpath "/private/tmp")');
});

async function expectFailure(result: ReturnType<PdfPreviewService["get"]>, reason: string) {
  await expect(result).resolves.toEqual({ status: "failed", reason });
  const entries = await fixture.entries();
  expect(entries).toEqual([expect.stringMatching(/^[a-f0-9]{64}\.fail$/)]);
  expect(await fs.readFile(path.join(fixture.cache, entries[0]), "utf8")).toBe(reason);
}

it.each([
  [11, "unreadable"], [12, "encrypted"], [13, "no-page"], [14, "bad-box"], [15, "render"], [16, "render"], [17, "render"],
  [72, "memory"], [73, "timeout"],
])("records permanent exit %s as %s", async (code, reason) => {
  const { child, result } = await firstRender();
  child.close(code);
  await expectFailure(result, reason);
});

it.each(["SIGSEGV", "SIGBUS", "SIGABRT", "SIGXCPU", "SIGKILL"] as const)("records a helper killed by %s", async (signal) => {
  const { child, result } = await firstRender();
  child.close(null, signal);
  await expectFailure(result, "signal");
});

it.each([
  ["wrong signature", (bytes: Buffer) => { bytes[0] = 0; }],
  ["wrong IHDR length", (bytes: Buffer) => bytes.writeUInt32BE(12, 8)],
  ["wrong first chunk", (bytes: Buffer) => bytes.write("IDAT", 12)],
  ["oversized dimensions", (bytes: Buffer) => { bytes.writeUInt32BE(30000, 16); bytes.writeUInt32BE(30000, 20); }],
  ["zero height", (bytes: Buffer) => bytes.writeUInt32BE(0, 20)],
  ["truncated header", (bytes: Buffer) => bytes.subarray(0, 32)],
])("refuses PNG output with %s", async (_, corrupt) => {
  const { child, result } = await firstRender();
  const bytes = Buffer.from(png);
  const shortened = corrupt(bytes);
  child.close(0, null, Buffer.isBuffer(shortened) ? shortened : bytes);
  await expectFailure(result, "bad-png");
});

it("kills a helper that writes more than 4 MiB across chunks", async () => {
  const { child, result } = await firstRender();
  child.stdout.write(Buffer.alloc(PDF_PREVIEW_LIMITS.stdoutBytes));
  expect(child.kill).not.toHaveBeenCalled();
  child.stdout.write(Buffer.from([0]));
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  await expectFailure(result, "stdout-overflow");
});

it("refuses an oversized regular file without starting the helper or self-test", async () => {
  await fs.truncate(path.join(fixture.figures, file), PDF_PREVIEW_LIMITS.inputBytes + 1);
  await expectFailure(fixture.service().get(file), "too-large");
  expect(fixture.spawner).not.toHaveBeenCalled();
});

it.each([10, 64, 65, 66, 67, 68, 69, 70, 71, 74, 75, 76, 77, 78, "ENOENT"])("starts a cooldown without caching a transient failure (%s)", async (code) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { child, result, service } = await firstRender();
  if (typeof code === "number") child.close(code);
  else child.emit("error", Object.assign(new Error("spawn failed"), { code }));
  await expect(result).resolves.toEqual({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 60 });
  expect(warn).toHaveBeenCalledWith("[figures/preview] pdfthumb render unavailable", {
    exitCode: typeof code === "number" ? code : null,
    signal: null,
  });
  expect(await fixture.entries()).toEqual([]);
  vi.setSystemTime(Date.now() + 59_999);
  await expect(service.get(file)).resolves.toEqual({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 1 });
  expect(fixture.spawner).toHaveBeenCalledTimes(2);
  vi.setSystemTime(Date.now() + 1);
  const retry = service.get(file);
  const newProbe = await fixture.at(2);
  expect((await newProbe.input).toString()).toMatch(/^%PDF-/);
  newProbe.close();
  (await fixture.at(3)).close();
  await expect(retry).resolves.toMatchObject({ status: "ok" });
});

it("requires a successful self-test before sending document bytes and logs structured warning", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const service = fixture.service();
  const result = service.get(file);
  (await fixture.at(0)).close(0, null, Buffer.from("invalid"));
  await expect(result).resolves.toEqual({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 60 });
  expect(warn).toHaveBeenCalledWith("[figures/preview] pdfthumb self-test failed", {
    outcome: "failed",
    reason: "bad-png",
    exitCode: 0,
    signal: null,
  });
  await expect(service.get(file)).resolves.toEqual({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 60 });
  expect(await fixture.entries()).toEqual([]);
  expect(fixture.spawner).toHaveBeenCalledTimes(1);
  vi.setSystemTime(Date.now() + 60_000);
  const retry = service.get(file);
  (await fixture.at(1)).close();
  (await fixture.at(2)).close();
  await expect(retry).resolves.toMatchObject({ status: "ok" });
});

it("clears an active cooldown immediately when the helper binary is replaced", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const service = fixture.service();
  const first = service.get(file);
  (await fixture.at(0)).close(0, null, Buffer.from("invalid"));
  await expect(first).resolves.toEqual({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 60 });
  await expect(service.get(file)).resolves.toEqual({ status: "unavailable", reason: "cooldown", retryAfterSeconds: 60 });

  await fs.unlink(fixture.helperPath);
  await fs.writeFile(fixture.helperPath, "reinstalled-helper-binary");
  await fs.chmod(fixture.helperPath, 0o500);

  const retry = service.get(file);
  (await fixture.at(1)).close();
  (await fixture.at(2)).close();
  await expect(retry).resolves.toMatchObject({ status: "ok" });
});

it("reuses a permanent failure after three asks and a restart, then retries changed bytes or version", async () => {
  const { child, result, service } = await firstRender();
  child.close(11);
  await expectFailure(result, "unreadable");
  for (const caller of [service, service, fixture.service()]) {
    await expect(caller.get(file)).resolves.toEqual({ status: "failed", reason: "unreadable" });
  }
  expect(fixture.spawner).toHaveBeenCalledTimes(2);
  await fixture.write(file, "replacement bytes");
  const changed = service.get(file);
  (await fixture.at(2)).close(11);
  await expect(changed).resolves.toMatchObject({ status: "failed" });
  expect(fixture.spawner).toHaveBeenCalledTimes(3);
  const upgraded = fixture.service({ previewVersion: "new-version" }).get(file);
  (await fixture.at(3)).close();
  (await fixture.at(4)).close(11);
  await expect(upgraded).resolves.toMatchObject({ status: "failed" });
  expect(fixture.spawner).toHaveBeenCalledTimes(5);
  expect(await fixture.entries()).toHaveLength(3);
});

it("deduplicates overlapping requests even when two filenames share the same content", async () => {
  await fixture.write("copy.pdf", file);
  const service = fixture.service();
  const other = service.get("copy.pdf");
  const { child, result } = await firstRender(service);
  child.close();
  const [a, b] = await Promise.all([result, other]);
  expect(a).toMatchObject({ status: "ok" });
  expect(a).toEqual(b);
  expect(fixture.spawner).toHaveBeenCalledTimes(2);
});

it("allows 64 waiting jobs, drops an abandoned queued job and never cancels the active render", async () => {
  const service = fixture.service();
  const activeAbort = new AbortController();
  const active = service.get(file, activeAbort.signal);
  (await fixture.at(0)).close();
  const child = await fixture.at(1);
  const aborts = Array.from({ length: 65 }, () => new AbortController());
  await Promise.all(Array.from({ length: 66 }, (_, i) => fixture.write(`${i}.pdf`)));

  const overflow = Promise.withResolvers<number>();
  const asks = Array.from({ length: 65 }, (_, i) => {
    const name = `${i}.pdf`;
    return service.get(name, aborts[i].signal).then((result) => {
      if (result.status === "busy") overflow.resolve(i);
      return result;
    });
  });
  const refused = await overflow.promise;
  expect(await asks[refused]).toEqual({ status: "busy" });
  expect(await fixture.entries()).toEqual([]);
  expect(fixture.spawner).toHaveBeenCalledTimes(2);

  activeAbort.abort();
  expect(child.kill).not.toHaveBeenCalled();
  const dropped = refused === 0 ? 1 : 0;
  aborts[dropped].abort();
  await expect(asks[dropped]).resolves.toEqual({ status: "unavailable" });
  const replacement = service.get("65.pdf");
  child.close();
  await expect(active).resolves.toMatchObject({ status: "ok" });

  for (let i = 2; i < 66; i++) {
    const next = await fixture.at(i);
    expect(fixture.spawner).toHaveBeenCalledTimes(i + 1);
    expect((await next.input).toString()).not.toBe(`${dropped}.pdf`);
    next.close();
  }
  const outcomes = await Promise.all([...asks, replacement]);
  expect(outcomes.filter((outcome) => outcome.status === "ok")).toHaveLength(64);
  expect(await fixture.entries()).toHaveLength(65);
});

it("leaves a queued render in place when another waiter still wants it", async () => {
  await fixture.write("second.pdf");
  const { child, result, service } = await firstRender();
  const one = new AbortController();
  const left = service.get("second.pdf", one.signal);
  const kept = service.get("second.pdf");
  one.abort();
  await expect(left).resolves.toEqual({ status: "unavailable" });
  child.close();
  const second = await fixture.at(2);
  expect((await second.input).toString()).toBe("second.pdf");
  second.close();
  await expect(result).resolves.toMatchObject({ status: "ok" });
  await expect(kept).resolves.toMatchObject({ status: "ok" });
});

it("kills the render at exactly 15,000 ms", async () => {
  vi.useFakeTimers();
  const { child, result } = await firstRender();
  await vi.advanceTimersByTimeAsync(14_999);
  expect(child.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  await expectFailure(result, "timeout");
});

it("allows exactly 512 MiB RSS and kills on the first over-limit sample", async () => {
  vi.useFakeTimers();
  const readRss = vi.fn().mockResolvedValueOnce(536870912).mockResolvedValueOnce(536870913);
  const { child, result } = await firstRender(fixture.service({ readRss }));
  await vi.advanceTimersByTimeAsync(99);
  expect(readRss).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(100);
  expect(readRss).toHaveBeenCalledExactlyOnceWith(child.pid);
  expect(child.kill).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  await expectFailure(result, "memory");
});

it("kills an active child on shutdown without poisoning the cache", async () => {
  const { service, child, result } = await firstRender();
  service.shutdown();
  expect(child.kill).toHaveBeenCalledExactlyOnceWith("SIGKILL");
  await expect(result).resolves.toEqual({ status: "unavailable" });
  expect(await fixture.entries()).toEqual([]);
  await expect(service.get(file)).resolves.toEqual({ status: "unavailable" });
});

it.each(["public folder", "writable binary", "non-executable binary", "extra entry", "linked binary", "linked folder"])("rejects a helper installation with a %s before spawning", async (kind) => {
  if (kind === "public folder") await fs.chmod(fixture.folder, 0o755);
  if (kind === "writable binary") await fs.chmod(fixture.helperPath, 0o522);
  if (kind === "non-executable binary") await fs.chmod(fixture.helperPath, 0o400);
  if (kind === "extra entry") await fs.writeFile(path.join(fixture.folder, "unrelated"), "");
  if (kind === "linked binary" || kind === "linked folder") {
    const original = kind === "linked folder" ? fixture.folder : fixture.helperPath;
    const moved = path.join(fixture.root, "moved");
    await fs.rename(original, moved);
    await fs.symlink(moved, original);
  }
  await expect(fixture.service().get(file)).resolves.toEqual({ status: "unavailable" });
  expect(fixture.spawner).not.toHaveBeenCalled();
});

it("uses the source hash and OS build in its cache version and will not run a stale helper", async () => {
  const main = path.join(fixture.root, "mac/Sources/pdfthumb/main.swift");
  await fs.mkdir(path.dirname(main), { recursive: true });
  await fs.writeFile(main, "first source");
  await fs.writeFile(path.join(fixture.root, "mac/Package.swift"), "package");
  const hash = pdfThumbSourceHash(fixture.root);
  const folder = pdfThumbDir(fixture.root, hash);
  await fs.mkdir(folder, { recursive: true, mode: 0o700 });
  await fs.rename(fixture.helperPath, path.join(folder, "pdfthumb"));
  const { child, result, service } = await firstRender(fixture.service({ appDir: fixture.root, helperPath: undefined, previewVersion: undefined, macOsBuildString: "test-build" }));
  child.close();
  const version = createHash("sha256").update(hash + JSON.stringify(PDF_PREVIEW_LIMITS) + "test-build").digest("hex");
  await expect(result).resolves.toMatchObject({ status: "ok", etag: createHash("sha256").update(file + "\0" + version).digest("hex") });
  await fs.writeFile(main, "changed source");
  await expect(service.get(file)).resolves.toEqual({ status: "unavailable" });
  expect(fixture.spawner).toHaveBeenCalledTimes(2);
});

it("prunes expired entries and evicts the oldest entries first under the size budget", async () => {
  await fs.mkdir(fixture.cache, { recursive: true });
  const entries = ["a", "b", "c", "d"].map((letter) => path.join(fixture.cache, letter.repeat(64) + ".png"));
  for (const [i, file] of entries.entries()) {
    await fs.writeFile(file, "");
    await fs.truncate(file, 120 * 1024 * 1024);
    const lastUsed = new Date(Date.now() - [31, 10, 2, 1][i] * 86_400_000);
    await fs.utimes(file, lastUsed, lastUsed);
  }
  await fixture.service().prune();
  expect((await fixture.entries()).sort()).toEqual(entries.slice(2).map((file) => path.basename(file)));
  expect(fixture.spawner).not.toHaveBeenCalled();
});
