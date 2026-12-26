import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import { existsSync } from "node:fs";
import net, { type Socket } from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { LIBRARY, SIGN_IN, researchFixture } from "../../../scripts/research-fixture.mjs";
import { BrowserRefusal } from "./refusal";
import { contractDigest, SignerClient, SignerError, type SignerGeneration } from "./signer-client";
import { createResearchBrowser, type ResearchBrowser } from "./engine";
import { alive, processStart } from "./chrome-process.mjs";
import * as cdp from "./cdp";
import { forgetOxfordSession } from "./oxford-session-service";
import { researchProfileDir } from "./profile";

const mac = process.platform === "darwin";
const real = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";
let helper: string;
beforeAll(() => {
  if (!mac) return;
  const build = ["build", "--package-path", path.resolve(import.meta.dirname, "../../../mac"), "--product", "ManuscriptSignerTestHost"];
  execFileSync("swift", build);
  helper = path.join(execFileSync("swift", [...build, "--show-bin-path"], { encoding: "utf8" }).trim(), "ManuscriptSignerTestHost");
}, 120_000);
const fake = path.join(import.meta.dirname, "fixtures/signer-chrome.mjs");
const key = Symbol.for("manuscript.signer.client");
const magic = Buffer.from([77, 83, 66, 82, 2]);
let scratch: string, repo: string, profile: string, custody: string;
let browser: ResearchBrowser | undefined;
let clean: Array<() => Promise<void>>;
beforeEach(async () => {
  scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "signer-wire-")));
  repo = path.join(scratch, "repo"); await fs.mkdir(repo);
  profile = path.join(scratch, "profile");
  custody = path.join("/private/tmp", "ms-" + process.getuid?.(), createHash("sha256").update(profile).digest("hex").slice(0, 12));
  clean = [];
});
afterEach(async () => {
  try { await browser?.close().catch(() => {}); } finally {
    browser = undefined;
    Reflect.deleteProperty(globalThis, key);
    for (const stop of clean.reverse()) await stop();
    vi.restoreAllMocks();
    await fs.rm(scratch, { recursive: true, force: true });
    if (mac && existsSync(custody)) {
      expect(await fs.readFile(path.join(custody, ".profile"), "utf8")).toBe(profile);
      await fs.rm(custody, { recursive: true });
    }
  }
});

const env = () => ({ MANUSCRIPT_RESEARCH_PROFILE: profile, MANUSCRIPT_DESKTOP_SIGNER: "1", MANUSCRIPT_WEB_HOSTS: "fixture.test" });
const print = async () => browser!.printPage("https://fixture.test/public", { quarantine: await fs.mkdtemp(path.join(scratch, "pdf-")) });
const watchGone = async (pid: number) => { await expect.poll(() => alive(pid), { timeout: 12_000 }).toBe(false); };

async function broker(binary: string, ...args: string[]) {
  const start = await processStart(process.pid);
  const proc = spawn(helper, ["--test-chrome", binary, "--watcher", path.join(import.meta.dirname, "watch-parent.mjs"), ...args, "--app-fd", "3", "--node-fd", "4"], {
    stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"],
  });
  const ended = once(proc, "exit");
  await once(proc, "spawn");
  const app = proc.stdio[3] as Socket;
  app.resume();
  app.write(JSON.stringify({ op: "configure", approvedProfile: profile, quarantineBase: path.join(custody, "q"), repoRoot: repo,
    serverPid: process.pid, serverStarted: start }) + "\n");
  const client = new SignerClient(proc.stdio[4] as Socket);
  Reflect.set(globalThis, key, client);
  clean.push(async () => {
    app.destroy();
    client.disconnect();
    const timer = setTimeout(() => proc.kill("SIGKILL"), 17_000);
    try { await ended; } finally { clearTimeout(timer); }
    expect(await alive(proc.pid!)).toBe(false);
  });
  await client.ready();
  return { client, proc, app, ended };
}

it("recognises a refusal constructed by another module graph", () => {
  const error = Object.assign(new Error("refused"), { [Symbol.for("manuscript.research-browser.refusal")]: true });
  expect(error).toBeInstanceOf(BrowserRefusal);
  expect(new Error("refused")).not.toBeInstanceOf(BrowserRefusal);
});

it.each(["missing", "path", "spawn"] as const)("desktop refuses %s before profile creation", async (mode) => {
  const launch = vi.fn();
  browser = createResearchBrowser(repo, { env: { ...env(), ...(mode === "path" ? { MANUSCRIPT_RESEARCH_CHROME: fake } : {}) },
    ...(mode === "spawn" ? { spawn: launch } : {}) });
  await expect(print()).rejects.toHaveProperty("code", mode === "missing" ? "SIGNER_GONE" : "SIGNER_REFUSED");
  expect(launch).not.toHaveBeenCalled();
  expect(existsSync(profile)).toBe(false);
});

function record(kind: number, gen: number, body: Buffer) {
  const h = Buffer.alloc(16);
  h[0] = kind; h[1] = 2; h.writeBigUInt64BE(BigInt(gen), 4); h.writeUInt32BE(body.length, 12);
  return Buffer.concat([h, body]);
}
const reply = (gen: number, obj: object) => record(1, gen, Buffer.from(JSON.stringify(obj)));

async function wire() {
  const server = net.createServer();
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const connected = once(server, "connection");
  const socket = net.connect((server.address() as net.AddressInfo).port, "127.0.0.1");
  const [peer] = await connected as [Socket];
  const client = new SignerClient(socket);
  peer.on("error", () => {});
  clean.push(async () => { peer.destroy(); client.disconnect(); await new Promise<void>((r) => server.close(() => r())); });
  return { client, peer };
}
it("refuses incompatible preambles and preserves SIGNER_OLD on later calls", async () => {
  const { peer, client } = await wire();
  for (const byte of [77, 83, 66, 82, 1]) peer.write(Buffer.from([byte]));
  await expect(client.ready()).rejects.toHaveProperty("code", "SIGNER_OLD");
  await expect(client.reserve()).rejects.toHaveProperty("code", "SIGNER_OLD");
});

it("refuses a v2 peer with a different contract before it can reserve", async () => {
  const { peer, client } = await wire();
  peer.write(Buffer.concat([magic, reply(0, { op: "helloAck", rid: 1, contractDigest: "0".repeat(64), quarantineBase: "/fixture/q" })]));
  await expect(client.ready()).rejects.toHaveProperty("code", "SIGNER_OLD");
  await expect(client.reserve()).rejects.toHaveProperty("code", "SIGNER_OLD");
});

it("reads the app contract when the module lives outside the source tree", async () => {
  const relative = "mac/Sources/ManuscriptSignerCore/contract.json";
  const contract = path.join(scratch, relative);
  const relocated = path.join(scratch, ".next/server/chunks/ssr");
  await fs.mkdir(relocated, { recursive: true });
  await fs.mkdir(path.dirname(contract), { recursive: true });
  await fs.copyFile(path.resolve(import.meta.dirname, "../../..", relative), contract);
  for (const name of ["signer-client.ts", "refusal.ts"]) {
    await fs.copyFile(path.join(import.meta.dirname, name), path.join(relocated, name));
  }
  const probe = 'import { contractDigest } from "./.next/server/chunks/ssr/signer-client.ts"; process.stdout.write(contractDigest());';
  expect(execFileSync(process.execPath, ["--input-type=module", "-e", probe], { cwd: scratch, encoding: "utf8" })).toBe(contractDigest());
});

it("rejects invalid magic as a lost signer", async () => {
  const { peer, client } = await wire();
  peer.write(Buffer.from("NOPE\x01"));
  await expect(client.ready()).rejects.toHaveProperty("code", "SIGNER_GONE");
});

it("rejects a finish notice for generation zero after a reservation", async () => {
  const { peer, client } = await wire();
  peer.write(Buffer.concat([magic, reply(0, { op: "helloAck", rid: 1, contractDigest: contractDigest(), quarantineBase: "/witness/q" })]));
  await client.ready();
  const reserved = client.reserve();
  peer.write(reply(1, { op: "reserved", rid: 2, generation: 1 }));
  const gen = await reserved;
  peer.write(reply(0, { op: "finished", exitKind: "closed" }));
  await expect(gen.finished.promise).rejects.toHaveProperty("code", "SIGNER_GONE");
});

it("pauses a stalled CDP reader and rejects a future generation", async () => {
  const { peer, client } = await wire();
  peer.resume();
  peer.write(Buffer.concat([magic, reply(0, { op: "helloAck", rid: 1, contractDigest: contractDigest(), quarantineBase: "/witness/q" })]));
  await client.ready();
  const reserved = client.reserve();
  peer.write(reply(1, { op: "reserved", rid: 2, generation: 1 }));
  const gen = await reserved;
  const chunk = Buffer.alloc(65536, 65);
  const packet = record(2, 1, chunk);
  let sent = 0, received = 0;
  const send = (async () => {
    for (; sent < 256; sent++) if (!peer.write(packet)) await once(peer, "drain");
  })();
  await new Promise((r) => setTimeout(r, 150));
  expect(sent).toBeLessThan(256);
  gen.output.on("data", (b: Buffer) => { received += b.length; });
  await send;
  await expect.poll(() => received).toBe(256 * 65536);
  peer.write(record(2, 2, Buffer.from([0])));
  await expect(gen.finished.promise).rejects.toHaveProperty("code", "SIGNER_GONE");
});

it("rejects an oversized frame before its body arrives", async () => {
  const { peer, client } = await wire();
  const header = record(2, 1, Buffer.from([0])).subarray(0, 16);
  header.writeUInt32BE(65537, 12);
  peer.write(Buffer.concat([magic, header]));
  await expect(client.ready()).rejects.toHaveProperty("code", "SIGNER_GONE");
});

it.runIf(mac)("reaps the suspended PID and leaves the profile untouched when the app disappears before activation", async () => {
  await researchProfileDir(repo, env());
  const before = await fs.readdir(profile);
  const { client, app, ended } = await broker(process.execPath, "--fixture", fake);
  const generation = await client.reserve();
  const proc = await generation.prepare(profile, 3555);
  expect(proc.lstart).toBe(execFileSync("/bin/ps", ["-o", "lstart=", "-p", String(proc.pid)], {
    encoding: "utf8", env: { ...process.env, LC_ALL: "C", TZ: "UTC" },
  }).trim().replace(/\s+/g, " "));
  await expect(generation.activate()).rejects.toHaveProperty("code", "SIGNER_REFUSED");
  await expect(generation.registerWatch({ pid: process.pid, lstart: (await processStart(process.pid))! })).rejects.toHaveProperty("code", "SIGNER_REFUSED");
  app.destroy();
  expect((await ended)[0]).toBe(0);
  await watchGone(proc.pid);
  expect(await fs.readdir(profile)).toEqual(before);
  expect(await fs.readdir(path.join(custody, "t"))).toEqual([]);
}, 30_000);

it.runIf(mac)("records both lease identities before Chrome runs, refuses a slow Forget and recovers from a crashed Chrome", async () => {
  await broker(process.execPath, "--fixture", fake);
  await researchProfileDir(repo, env());
  await fs.writeFile(path.join(profile, "fake-chrome.json"), JSON.stringify({ ignoreEof: true }));
  browser = createResearchBrowser(repo, { env: env(), cleanExitMs: 150 });
  await print();
  const pid = browser.pid()!, watcher = browser.watcherPid()!;
  const atExec = JSON.parse(await fs.readFile(path.join(profile, "lease-at-exec.json"), "utf8"));
  expect(atExec.chrome).toEqual({ pid, started: await processStart(pid) });
  expect(atExec.watcher).toEqual({ pid: watcher, started: await processStart(watcher) });
  // CoreFoundation may add this process-local setting after execve.
  expect(atExec.env.filter((name: string) => name !== "__CF_USER_TEXT_ENCODING")).toEqual(["HOME", "LOGNAME", "MAC_CHROMIUM_TMPDIR", "PATH", "TMPDIR", "USER"]);
  expect(await forgetOxfordSession(repo, { env: env() }, browser)).toMatchObject({ ok: false, code: "profile-in-use" });
  expect(await alive(pid)).toBe(true);
  process.kill(pid, "SIGKILL");
  await watchGone(pid);
  await expect.poll(() => browser!.isIdle(), { timeout: 12_000 }).toBe(true);
  await watchGone(watcher);
  await fs.writeFile(path.join(profile, "fake-chrome.json"), "{}");
  await print();
  const next = browser.pid()!;
  expect(next).not.toBe(pid);
  await browser.close();
  await watchGone(next);
  expect(await fs.readdir(path.join(custody, "t"))).toEqual([]);
}, 45_000);

it.runIf(mac)("prints in real Chrome and retains a local witness session cookie across a clean restart", async () => {
  const fixture = await researchFixture(scratch, { sessionCookies: true });
  clean.push(() => fixture.close());
  await broker(real, "--spki", fixture.options.certificateSpki);
  const makePipe = cdp.pipeClient;
  let client: cdp.PipeClient;
  vi.spyOn(cdp, "pipeClient").mockImplementation((...args) => client = makePipe(...args));
  browser = createResearchBrowser(repo, { env: env(), egress: fixture.options.egress });
  for (const route of ["/browse/library-hop", "/browse/library-home"]) {
    expect((await fs.readFile(await print())).subarray(0, 5).toString()).toBe("%PDF-");
    const pid = browser.pid()!, watcher = browser.watcherPid()!;
    expect(await fs.readlink(path.join(profile, "SingletonSocket"))).toMatch(new RegExp("^" + path.join(custody, "t") + "/"));
    const revoke = await client!.acquire("libraryTab");
    const { targetId } = await client!.send("Target.createTarget", { url: "about:blank" });
    const { sessionId } = await client!.send("Target.attachToTarget", { targetId, flatten: true });
    const before = fixture.requests.length;
    await client!.send("Page.navigate", { url: "https://fixture.test" + route }, String(sessionId));
    await expect.poll(() => fixture.requests.slice(before).some((r: { path: string; cookie: boolean }) => r.path === "/browse/library-home" && r.cookie)).toBe(true);
    await client!.send("Target.closeTarget", { targetId });
    await revoke();
    await browser.close();
    await watchGone(pid); await watchGone(watcher);
    await expect.poll(() => {
      try { process.kill(-pid, 0); return false; } catch (err) { return (err as NodeJS.ErrnoException).code === "ESRCH"; }
    }, { timeout: 5000 }).toBe(true);
    expect(await fs.readdir(path.join(custody, "t"))).toEqual([]);
  }
}, 90_000);

it.runIf(mac)("browses, prints, captures an open copy and a library PDF, then forgets the fixture session", async () => {
  const paper = await fs.readFile(path.resolve(import.meta.dirname, "../research/fixtures/header-paged.pdf"));
  const fixture = await researchFixture(scratch, { popups: false, pdfs: { paper } });
  clean.push(() => fixture.close());
  const { client } = await broker(real, "--spki", fixture.options.certificateSpki);
  const config = { ...env(), MANUSCRIPT_WEB_HOSTS: "fixture.test", MANUSCRIPT_LIBRARY_PROXY: LIBRARY, MANUSCRIPT_LIBRARY_IDP: SIGN_IN };
  browser = createResearchBrowser(repo, { env: config, egress: fixture.options.egress, library: { gapMs: 1, backstopMs: 20_000 } });
  expect(await browser.openPage("https://fixture.test/browse/page-2")).toMatchObject({ kind: "view" });
  expect((await fs.readFile(await print())).subarray(0, 5).toString()).toBe("%PDF-");
  const quarantine = await fs.mkdtemp(path.join(client.quarantineBase!, "manuscript-pdf-"));
  await fs.writeFile(path.join(quarantine, ".manuscript-owner"), String(process.pid) + "\n", { mode: 0o600 });
  const copy = await browser.downloadPdf(["https://fixture.test/copy/landing"], { quarantine });
  expect(copy).toMatchObject({ kind: "file" });
  if (copy.kind === "file") expect(await fs.readFile(copy.file)).toEqual(paper);
  const abort = new AbortController();
  const library = browser.libraryPdf("https://fixture.test/article/paper", { quarantine, signal: abort.signal });
  try {
    await expect.poll(() => fixture.waitingSignIns(), { timeout: 25_000 }).toBeGreaterThan(0);
    fixture.approveSignIn();
    const result = await library;
    expect(result).toMatchObject({ kind: "file" });
    if (result.kind === "file") expect(await fs.readFile(result.file)).toEqual(paper);
  } finally { abort.abort(); await library.catch(() => {}); }
  const pid = browser.pid()!, watcher = browser.watcherPid()!;
  expect(await forgetOxfordSession(repo, { env: config }, browser)).toMatchObject({ ok: true });
  await watchGone(pid); await watchGone(watcher);
}, 90_000);

it("accepts a 145 MiB message but never delivers the terminator of the next, oversized message", async () => {
  const { client, peer } = await wire();
  peer.resume();
  peer.write(Buffer.concat([magic, reply(0, { op: "helloAck", rid: 1, contractDigest: contractDigest(), quarantineBase: "/witness/q" })]));
  await client.ready();
  const reserved = client.reserve();
  peer.write(reply(1, { op: "reserved", rid: 2, generation: 1 }));
  const gen = await reserved;
  let count = 0;
  const lengths: number[] = [];
  gen.output.on("data", (data: Buffer) => {
    const end = data.indexOf(0);
    if (end < 0) count += data.length; else { lengths.push(count + end); count = data.length - end - 1; }
  });
  const chunk = record(2, 1, Buffer.alloc(65536, 65));
  for (const tail of [[0], [65, 0]]) {
    for (let i = 0; i < 145 * 16; i++) if (!peer.write(chunk)) await once(peer, "drain");
    peer.write(record(2, 1, Buffer.from(tail)));
  }
  await expect(gen.finished.promise).rejects.toHaveProperty("code", "SIGNER_GONE");
  expect(lengths).toEqual([145 * 1_048_576]);
}, 30_000);

it.runIf(mac)("closes real Chrome and releases its lease after sudden signer death", async () => {
  const fixture = await researchFixture(scratch);
  clean.push(() => fixture.close());
  const { proc, ended } = await broker(real, "--spki", fixture.options.certificateSpki);
  browser = createResearchBrowser(repo, { env: env(), egress: fixture.options.egress });
  expect((await fs.readFile(await print())).subarray(0, 5).toString()).toBe("%PDF-");
  expect((await fs.lstat(path.join(profile, "SingletonLock"))).isSymbolicLink()).toBe(true);
  const pid = browser.pid()!, watcher = browser.watcherPid()!;
  proc.kill("SIGKILL");
  await ended;
  await browser.close();
  await watchGone(pid);
  await watchGone(watcher);
  expect(browser.state().kind).toBe("stopped");
  await expect(fs.lstat(path.join(profile, "SingletonLock"))).rejects.toHaveProperty("code", "ENOENT");
  expect(existsSync(path.join(profile, ".manuscript-browser.json"))).toBe(false);
}, 45_000);

it.runIf(mac)("cleans the library attempt and stops Chrome if a grant cannot be revoked", async () => {
  const { client } = await broker(process.execPath, "--fixture", fake);
  browser = createResearchBrowser(repo, { env: { ...env(), MANUSCRIPT_LIBRARY_PROXY: LIBRARY, MANUSCRIPT_LIBRARY_IDP: SIGN_IN } });
  const folder = await fs.mkdtemp(path.join(scratch, "attempt-"));
  const request = client.request.bind(client);
  let refused = 0;
  vi.spyOn(client, "request").mockImplementation((generation, op, expected, fields) => {
    if (op === "revoke" && !refused++) return Promise.reject(new SignerError("SIGNER_REFUSED"));
    return request(generation, op, expected, fields);
  });
  await expect(browser.libraryPdf("https://fixture.test/article/paper", { quarantine: folder })).rejects.toHaveProperty("code","SIGNER_REFUSED");
  expect(refused).toBe(1);
  expect(browser.state().kind).toBe("stopped");
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it.runIf(mac)("retries a refused release on the next close", async () => {
  const { client } = await broker(process.execPath, "--fixture", fake);
  browser = createResearchBrowser(repo, { env: env() });
  await print();
  const request = client.request.bind(client);
  let releases = 0;
  vi.spyOn(client, "request").mockImplementation((gen, op, expected, fields) => {
    if (op === "release" && ++releases === 1) return Promise.reject(new SignerError("SIGNER_REFUSED"));
    return request(gen, op, expected, fields);
  });
  await expect(browser.close()).rejects.toHaveProperty("code", "SIGNER_REFUSED");
  expect(browser.state().kind).toBe("closing");
  await browser.close();
  expect(releases).toBe(2);
  expect(browser.state().kind).toBe("stopped");
  await (await client.reserve()).release();
}, 30_000);

it.runIf(mac)("reconciles a recorded browser after signer and watcher loss before sweeping its temp directory", async () => {
  const first = await broker(process.execPath, "--fixture", fake);
  await researchProfileDir(repo, env());
  await fs.writeFile(path.join(profile, "fake-chrome.json"), JSON.stringify({ ignoreEof: true }));
  browser = createResearchBrowser(repo, { env: env(), cleanExitMs: 150 });
  await print();
  const pid = browser.pid()!, watcher = browser.watcherPid()!;
  const marker = path.join(custody, "t", "still-owned");
  await fs.writeFile(marker, "");
  const started = await processStart(pid);
  clean.push(async () => { if (await processStart(pid) === started) process.kill(pid, "SIGKILL"); });
  first.proc.kill("SIGKILL");
  await first.ended;
  expect(await alive(pid)).toBe(true);
  expect(existsSync(marker)).toBe(true);
  process.kill(watcher, "SIGKILL");
  await watchGone(watcher);
  const second = await broker(process.execPath, "--fixture", fake);
  const gen = await second.client.reserve();
  await watchGone(pid);
  expect(await fs.readdir(path.join(custody, "t"))).toEqual([]);
  await gen.release();
}, 40_000);

it("bounds queued writes when the receiver stops reading", async () => {
  const { client, peer } = await wire();
  peer.write(Buffer.concat([magic, reply(0, { op: "helloAck", rid: 1, contractDigest: contractDigest(), quarantineBase: "/witness/q" })]));
  await client.ready();
  const reserved = client.reserve();
  peer.write(reply(1, { op: "reserved", rid: 2, generation: 1 }));
  const gen = await reserved;
  const block = Buffer.alloc(65536, 65);
  for (let i = 0; i < 20 && !gen.input.destroyed; i++) gen.input.write(block);
  await expect(gen.finished.promise).rejects.toHaveProperty("code", "SIGNER_GONE");
  expect(gen.input.writableLength).toBeLessThanOrEqual(1_048_576);
});

async function withGuard(fixture: string, run: (gen: SignerGeneration, pid: number) => Promise<void>) {
  const { claimLease, watchParent } = await import("./lifecycle");
  const { randomUUID } = await import("node:crypto");
  const { client } = await broker(process.execPath, "--fixture", fixture);
  const gen = await client.reserve();
  await researchProfileDir(repo, env());
  const lease = await claimLease(profile, randomUUID());
  const child = await gen.prepare(profile, 3556);
  const chrome = { pid: child.pid, started: child.lstart, profile };
  const watcher = await watchParent(chrome, lease.file, 100);
  const exited = once(watcher, "exit");
  try {
    const watched = { pid: watcher.pid!, started: (await processStart(watcher.pid!))! };
    await lease.watch(watched);
    await lease.attach(chrome);
    await gen.registerWatch({ pid: watched.pid, lstart: watched.started });
    await gen.activate();
    await run(gen, chrome.pid);
    if (!gen.settled) { await gen.endPipe(); await gen.finished.promise; }
  } finally {
    watcher.stdin?.end();
    await exited;
    await lease.release();
  }
  await gen.release();
  const again = await client.reserve();
  expect(again.generation).toBeGreaterThan(gen.generation);
  await again.release();
}

it.runIf(mac)("ignores abandon after endPipe and keeps the signer available", async () => {
  await withGuard(fake, async (gen) => {
    const ending = gen.endPipe();
    await gen.abandon(1);
    await expect(gen.acquire("libraryTab")).rejects.toHaveProperty("code", "SIGNER_REFUSED");
    await ending;
    await expect(gen.finished.promise).resolves.toBe("closed");
    await gen.abandon(1);
  });
});

it.runIf(mac)("refuses an invalid abandon and reports the generation fault", async () => {
  await withGuard(fake, async (gen) => {
    await expect(gen.abandon(1)).rejects.toHaveProperty("code", "SIGNER_REFUSED");
    await expect(gen.finished.promise).resolves.toBe("fault");
  });
});

it.runIf(mac)("revokes a grant after Chrome dies with a stalled CDP write", async () => {
  await withGuard(fake, async (gen, pid) => {
    const grant = await gen.acquire("libraryTab");
    const stalled = Promise.withResolvers<void>(), resume = Promise.withResolvers<void>();
    const write = gen.client.write.bind(gen.client);
    const spy = vi.spyOn(gen.client, "write").mockImplementation(async (data) => {
      if (data[0] === 2) { stalled.resolve(); await resume.promise; return; }
      await write(data);
    });
    try {
      gen.input.write('{"id":1,"method":"Target.getTargets","params":{}}\0');
      await stalled.promise;
      const revoked = gen.revoke(grant);
      process.kill(pid, "SIGKILL");
      await expect(gen.finished.promise).resolves.toBe("killed");
      await expect(revoked).resolves.toBeUndefined();
    } finally { resume.resolve(); spy.mockRestore(); }
  });
});

it.runIf(mac)("orders a revoke between earlier buffered and later CDP writes", async () => {
  await withGuard(fake, async (gen) => {
    const grant = await gen.acquire("libraryTab");
    const order: (number | string)[] = [];
    const write = gen.client.write.bind(gen.client);
    const spy = vi.spyOn(gen.client, "write").mockImplementation(async (data) => {
      if (data[0] === 2) order.push(JSON.parse(data.toString("utf8", 16, data.length - 1)).id);
      else order.push(JSON.parse(data.toString("utf8", 16)).op);
      await write(data);
    });
    const send = (id: number) => new Promise<void>((resolve, reject) => {
      gen.input.write(JSON.stringify({ id, method: "Target.getTargets", params: {} }) + "\0", (error) => error ? reject(error) : resolve());
    });
    try {
      await Promise.all([send(1), send(2), gen.revoke(grant), send(3)]);
      expect(order).toEqual([1, 2, "revoke", 3]);
    } finally { spy.mockRestore(); }
  });
});

it.runIf(mac).each(["confirmed", "closed-tab"])("enforces a physical revoke over the signer wire (%s)", async (outcome) => {
  await withGuard(fake, async (gen, pid) => {
    let id = 0, data = "";
    const delivered: { id: number; error?: { code: number; message: string }; result?: Record<string, unknown> }[] = [];
    gen.output.on("data", (b: Buffer) => {
      data += b;
      for (let end; (end = data.indexOf("\0")) >= 0;) {
        delivered.push(JSON.parse(data.slice(0,end))); data = data.slice(end+1);
      }
    });
    const raw = async (method: string, params: object, sessionId?: string) => {
      const call = ++id;
      gen.input.write(JSON.stringify({ id: call, method, params, sessionId }) + "\0");
      await expect.poll(() => delivered.some(r => r.id === call)).toBe(true);
      return delivered.find(r => r.id === call)!;
    };
    for (const method of ["Storage.getCookies","Page.captureScreenshot","Network.getAllCookies"]) {
      expect((await raw(method, {})).error).toEqual({ code: -32602, message: "Research browser command failed." });
    }
    expect((await raw("Target.createTarget", { url: "about:blank" })).error).toBeDefined();
    const tab = await gen.acquire("libraryTab");
    const { targetId } = (await raw("Target.createTarget", { url: "about:blank" })).result!;
    const { sessionId } = (await raw("Target.attachToTarget", { targetId, flatten: true })).result!;
    expect((await raw("Page.printToPDF", { printBackground: true, preferCSSPageSize: true }, String(sessionId))).error).toBeDefined();
    expect((await raw("Target.attachToTarget", { targetId, flatten: true })).error).toBeDefined();
    const attempt = await fs.mkdtemp(path.join(custody,"q/attempt-"));
    await fs.writeFile(path.join(attempt,".manuscript-owner"), String(process.pid) + "\n", { mode: 0o600 });
    const folder = await fs.mkdtemp(path.join(attempt,"downloads-"));
    await expect(gen.acquire("libraryDownloads", tab, scratch)).rejects.toHaveProperty("code","SIGNER_REFUSED");
    const downloads = await gen.acquire("libraryDownloads", tab, folder);
    expect((await raw("Browser.setDownloadBehavior", { behavior: "allowAndName", eventsEnabled: true, downloadPath: folder })).result).toEqual({});
    if (outcome === "closed-tab") {
      await raw("Target.closeTarget", { targetId });
      await gen.revoke(tab);
      expect(await alive(pid)).toBe(false);
      expect(await gen.finished.promise).toBe("fault");
      await gen.revoke(downloads);
    } else {
      await fs.writeFile(path.join(profile,"fake-chrome.json"), JSON.stringify({ holdSignerDeny: true }));
      let revoked = false;
      const barrier = gen.revoke(downloads).then(() => { revoked = true; });
      await expect.poll(() => existsSync(path.join(profile,"waiting-deny.json"))).toBe(true);
      expect(JSON.parse(await fs.readFile(path.join(profile,"waiting-deny.json"),"utf8"))).toEqual({
        id: 2 ** 30, method: "Browser.setDownloadBehavior", params: { behavior: "deny" },
      });
      expect(revoked).toBe(false);
      await fs.writeFile(path.join(profile,"answer-deny"),"");
      await barrier;
      expect((await raw("Target.getTargets",{})).result).toBeDefined();
      expect(delivered.some(r => r.id >= 2 ** 30)).toBe(false);
      const trace = await fs.readFile(path.join(profile,"fake-chrome.log"),"utf8");
      for (const forbidden of ["Storage.getCookies","Page.captureScreenshot","Network.getAllCookies","Page.printToPDF"]) expect(trace).not.toContain(forbidden);
      await gen.revoke(tab);
    }
  });
}, 40_000);

it.runIf(mac)("projects an inclusive 145 MiB PDF and reaps Chrome without emitting any of an oversized reply", async () => {
  await withGuard(path.join(import.meta.dirname, "fixtures/signer-message-limit.mjs"), async (gen, pid) => {
    const setup = cdp.pipeClient(gen.input, gen.output);
    await setup.send("Target.createBrowserContext", { disposeOnDetach: false });
    await setup.send("Target.createTarget", { browserContextId: "context", url: "about:blank" });
    await setup.send("Target.attachToTarget", { targetId: "target", flatten: true });
    setup.close();
    let count = 0;
    const sizes: number[] = [];
    const first = Promise.withResolvers<void>();
    gen.output.on("data", (b: Buffer) => {
      const end = b.indexOf(0);
      if (end < 0) count += b.length;
      else { sizes.push(count + end); count = b.length - end - 1; first.resolve(); }
    });
    const print = (id: number) => gen.input.write(JSON.stringify({ id, method: "Page.printToPDF", sessionId: "ssss",
      params: { printBackground: true, preferCSSPageSize: true } }) + "\0");
    await fs.writeFile(path.join(custody, "t/proof"), "");
    print(4);
    await first.promise;
    print(5);
    expect(await gen.finished.promise).toBe("fault");
    expect(sizes).toEqual([145 * 1_048_576]);
    expect(count).toBe(0);
    expect(await alive(pid)).toBe(false);
    expect(await fs.readdir(path.join(custody, "t"))).toEqual([]);
  });
}, 40_000);
