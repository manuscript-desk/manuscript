import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Readable, Writable } from "node:stream";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { parseLibrary } from "@/lib/bibliography/library";
import { alive } from "../browser/chrome-process.mjs";
import { chromeExecutable, createResearchBrowser, type ResearchBrowser } from "../browser/engine";
import { PROFILE_MARKER } from "../browser/profile";
import { recordForPdf } from "./check";
import { getPdf, openCopyRung, type PdfContext, type PdfRung } from "./pdf";
import { formatAdd } from "./server";
import { researchFixture } from "../../../scripts/research-fixture.mjs";
import { FIXTURE_LIBRARY_BIB, PAPER_A_DOI, PAPER_A_KEY, paperAPdf, paperBPdf } from "./test-fixtures";

const exampleRoot = path.join(appRoot(), "examples/minimal-thesis");
const site = "https://fixture.test";
const key = PAPER_A_KEY;
const ref = { kind: "doi" as const, doi: PAPER_A_DOI };
const live = it.skipIf(!chromeExecutable());
const onMac = it.skipIf(!chromeExecutable() || process.platform !== "darwin");
const noHttp: PdfRung = { id: "open-http", async attempt() { return { kind: "none", reason: "No open copy found." }; } };
let folder: string;
let browser: ResearchBrowser | undefined;
let fixture: Awaited<ReturnType<typeof researchFixture>> | undefined;
let chrome: ChildProcess | undefined;
let root: string;
let context: PdfContext;
let abort: AbortController;
let record: ReturnType<typeof recordForPdf>;

beforeAll(async () => {
  if (!chromeExecutable()) return;
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-open-copy-test-")));
  const pdfs = { paper: paperAPdf(), other: paperBPdf() };
  fixture = await researchFixture(folder, { popups: false, pdfs });
  browser = createResearchBrowser(exampleRoot, {
    ...fixture.options, env: { ...fixture.options.env, MANUSCRIPT_WEB_HOSTS: "fixture.test,second.test" }, idleMs: 300_000,
    spawn: (command, args, options) => (chrome = spawn(command, args, options)),
  });
}, 60_000);
afterAll(async () => {
  const pids = [browser?.pid(), browser?.watcherPid()].filter((pid): pid is number => pid !== undefined);
  await browser?.close();
  await fixture?.close();
  if (folder) await fs.rm(folder, { recursive: true, force: true });
  for (const pid of pids) expect(await alive(pid)).toBe(false);
}, 60_000);

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "open-copy-acquisition-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "references"));
  await fs.writeFile(path.join(root, "references/library.bib"), FIXTURE_LIBRARY_BIB);
  record = recordForPdf(parseLibrary(FIXTURE_LIBRARY_BIB).entries.find((entry) => entry.key === key)!);
  await acquireLock(root, { runId: "copy-run", sectionId: "intro" });
  abort = new AbortController();
  context = { root, runId: "copy-run", signal: abort.signal, quarantineRoot: path.join(folder, "quarantines"), onWrite: vi.fn() };
  await fs.mkdir(context.quarantineRoot!, { recursive: true });
});
afterEach(async () => {
  await releaseLock(root, "copy-run");
  await fs.rm(root, { recursive: true, force: true });
});

const quarantines: string[] = [];
const rung = (copies: string[]) => openCopyRung(async (_doi, quarantine) => { quarantines.push(quarantine); return copies; }, async () => browser!);
const acquire = (copies: string[]) => getPdf(ref, key, record, context, [noHttp, rung(copies)]);
const saved = path.join("sources/papers", `${key}.pdf`);
async function nothingSaved() {
  await expect(fs.stat(path.join(root, saved))).rejects.toHaveProperty("code", "ENOENT");
  expect(context.onWrite).not.toHaveBeenCalled();
  for (const quarantine of quarantines.splice(0)) await expect(fs.stat(quarantine)).rejects.toHaveProperty("code", "ENOENT");
}
async function files(dir: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    if (entry.name === "profile") continue;
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...await files(file)); else found.push(file);
  }
  return found;
}

// The author's first window: the page that Chrome opens at launch, in the profile's default context, which holds the saved sign-ins and which no browser context of the engine owns.
// A second CDP session on the engine's pipe, with methods that the engine's own closed list refuses, stands for the author's hands there.
async function firstWindow(child: ChildProcess, served: Awaited<ReturnType<typeof researchFixture>>) {
  const [, , , input, output] = child.stdio as [unknown, unknown, unknown, Writable, Readable];
  let sequence = 900_000;
  let buffer = Buffer.alloc(0);
  const pending = new Map<number, (data: { result?: Record<string, unknown>; error?: { message: string } }) => void>();
  const receive = (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end; (end = buffer.indexOf(0)) >= 0;) {
      const data = JSON.parse(buffer.subarray(0, end).toString("utf8"));
      buffer = buffer.subarray(end + 1);
      pending.get(data.id)?.(data);
      pending.delete(data.id);
    }
  };
  output.on("data", receive);
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, (data) => { if (data.error) reject(new Error(data.error.message)); else resolve(data.result ?? {}); });
    input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
  });
  const { browserContextIds } = await send("Target.getBrowserContexts") as { browserContextIds: string[] };
  const { targetInfos } = await send("Target.getTargets") as { targetInfos: { targetId: string; type: string; browserContextId?: string }[] };
  const first = targetInfos.find((target) => target.type === "page" && !browserContextIds.includes(target.browserContextId ?? ""));
  if (!first) { output.off("data", receive); throw new Error(`No first window in ${JSON.stringify(targetInfos)}`); }
  const { sessionId } = await send("Target.attachToTarget", { targetId: first.targetId, flatten: true }) as { sessionId: string };
  return {
    // Loads a fixture page there and returns the fixture's record of the request for `landing`, where the page ends.
    async load(page: string, landing = page) {
      const since = served.requests.length;
      await send("Page.navigate", { url: `${site}${page}` }, sessionId);
      for (const end = Date.now() + 15_000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 100))) {
        const request = served.requests.slice(since).find((item) => item.path === landing);
        if (request) return request;
      }
      throw new Error(`The first window did not reach ${landing}`);
    },
    async close() { await send("Target.detachFromTarget", { sessionId }).catch(() => {}); output.off("data", receive); },
  };
}

onMac("saves a PDF link from a signed-out context, with no saved sign-in of the first window or cookie of the browse tab, through the same validation and write path", async () => {
  expect((await browser!.openPage(`${site}/browse/set-cookie`)).kind).toBe("view");
  expect(fixture!.requests.filter((request) => request.path === "/browse/library-home").at(-1)?.cookie).toBe(true);
  const author = await firstWindow(chrome!, fixture!);
  try {
    expect(await author.load("/browse/set-cookie", "/browse/library-home")).toMatchObject({ cookie: true });
    const before = fixture!.copies.length;
    const outcome = await acquire([`${site}/copy/paper.pdf`]);
    expect(outcome).toMatchObject({ status: "saved", via: "open-copy", path: saved, identity: { state: "same-paper" } });
    expect(context.onWrite).toHaveBeenCalledExactlyOnceWith(saved);
    expect(await fs.readFile(path.join(root, saved))).toEqual(paperAPdf());
    expect(fixture!.copies.slice(before)).toEqual([{ path: "/copy/paper.pdf", cookie: false }]);
    expect(await author.load("/browse/library-home")).toMatchObject({ cookie: true });
    expect(formatAdd({ status: "added", key: key as never }, outcome)).toContain(`\nPDF: saved at ${saved} (open copy through the research browser); same-paper.`);
    for (const quarantine of quarantines.splice(0)) await expect(fs.stat(quarantine)).rejects.toHaveProperty("code", "ENOENT");
    expect(browser!.state().kind).toBe("ready");
  } finally { await author.close(); }
}, 120_000);

onMac.each([["a landing page with citation_pdf_url", "/copy/landing"], ["a script interstitial that reloads into the PDF", "/copy/interstitial"]])("saves the PDF behind %s", async (_name, page) => {
  const before = fixture!.copies.length;
  expect(await acquire([`${site}${page}`])).toMatchObject({ status: "saved", via: "open-copy", identity: { state: "same-paper" } });
  expect(fixture!.copies.slice(before).map((copy) => copy.path)).toEqual([page, "/copy/paper.pdf"]);
}, 120_000);

// The call's tab never hears of these frames, so a download from one counts only because the call asks Chrome where its frame is.
onMac.each([
  ["a same-site frame inside a cross-site frame", "/copy/nested-same-site-frame", "/copy/same-site-frame"],
  ["a cross-site frame inside a cross-site frame", "/copy/nested-cross-site-frame", "/copy/fixture-frame"],
])("saves the PDF that %s downloads, through the same validation and write path", async (_from, page, inner) => {
  const before = fixture!.copies.length;
  expect(await acquire([`${site}${page}`])).toMatchObject({ status: "saved", via: "open-copy", path: saved, identity: { state: "same-paper" } });
  expect(await fs.readFile(path.join(root, saved))).toEqual(paperAPdf());
  expect(fixture!.copies.slice(before)).toEqual([page, inner, "/copy/frame-download", "/copy/paper.pdf"].map((copy) => ({ path: copy, cookie: false })));
  for (const quarantine of quarantines.splice(0)) await expect(fs.stat(quarantine)).rejects.toHaveProperty("code", "ENOENT");
  expect(browser!.state().kind).toBe("ready");
}, 120_000);

// A profile in which the author allowed pop-ups lets a page open a tab in the call's context, and that tab's download lands in the call's download folder.
let popUps: { own: string; served: Awaited<ReturnType<typeof researchFixture>>; browser: ResearchBrowser } | undefined;
async function allowingPopUps() {
  if (popUps) return popUps;
  const own = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-open-copy-pop-ups-")));
  const served = await researchFixture(own, { popups: true, pdfs: { paper: paperAPdf() } });
  popUps = { own, served, browser: createResearchBrowser(exampleRoot, { ...served.options, env: { ...served.options.env, MANUSCRIPT_WEB_HOSTS: "fixture.test" }, idleMs: 300_000 }) };
  return popUps;
}
afterAll(async () => {
  if (!popUps) return;
  const pids = [popUps.browser.pid(), popUps.browser.watcherPid()].filter((pid): pid is number => pid !== undefined);
  await popUps.browser.close();
  await popUps.served.close();
  await fs.rm(popUps.own, { recursive: true, force: true });
  for (const pid of pids) expect(await alive(pid)).toBe(false);
}, 60_000);
onMac.each([
  ["a pop-up", "/copy/pop-up"],
  ["a target=_blank link", "/copy/blank-link"],
  ["a target=_blank form", "/copy/blank-form"],
])("saves the PDF that a tab opened by %s of the call's tab downloads, through the same validation and write path", async (_from, page) => {
  const { served, browser: popUpBrowser } = await allowingPopUps();
  const before = served.copies.length;
  const outcome = await getPdf(ref, key, record, context, [noHttp, openCopyRung(async () => [`${site}${page}`], async () => popUpBrowser)]);
  expect(outcome).toMatchObject({ status: "saved", via: "open-copy", path: saved, identity: { state: "same-paper" } });
  expect(await fs.readFile(path.join(root, saved))).toEqual(paperAPdf());
  expect(served.copies.slice(before)).toEqual([{ path: page, cookie: false }, { path: "/copy/paper.pdf", cookie: false }]);
  expect(popUpBrowser.state().kind).toBe("ready");
  expect(execFileSync("ps", ["-ww", "-o", "command=", "-p", String(popUpBrowser.pid())], { encoding: "utf8" })).toContain(" --use-mock-keychain ");
}, 120_000);

onMac("ends the route at the plain client's file, so a refused copy never starts the research browser", async () => {
  const wrong: PdfRung = { id: "open-http", async attempt(_ref, quarantine) {
    const file = path.join(quarantine, "download.pdf");
    await fs.writeFile(file, paperBPdf());
    return { kind: "file", file };
  } };
  const list = vi.fn(async () => [`${site}/copy/paper.pdf`]);
  expect(await getPdf(ref, key, record, context, [wrong, openCopyRung(list, async () => browser!)])).toMatchObject({ status: "refused", reason: expect.stringContaining("first author") });
  expect(list).not.toHaveBeenCalled();
  await nothingSaved();
}, 120_000);

onMac("refuses a different paper's PDF by identity and downloads no second copy", async () => {
  const before = fixture!.copies.length;
  expect(await acquire([`${site}/copy/other.pdf`, `${site}/copy/paper.pdf`])).toMatchObject({ status: "refused", reason: expect.stringContaining("first author") });
  expect(fixture!.copies.slice(before).map((copy) => copy.path)).toEqual(["/copy/other.pdf"]);
  await nothingSaved();
}, 120_000);

onMac("refuses an HTML page served as application/pdf", async () => {
  expect(await acquire([`${site}/copy/html-as-pdf`])).toMatchObject({ status: "refused", reason: expect.stringContaining("no %PDF- header") });
  await nothingSaved();
}, 120_000);

live("stops a download whose declared size is over the cap before its body arrives", async () => {
  const started = Date.now();
  expect(await acquire([`${site}/copy/large.pdf`])).toMatchObject({ status: "refused", reason: expect.stringContaining(`larger than ${100 * 1024 * 1024} bytes`) });
  expect(Date.now() - started).toBeLessThan(30_000);
  await nothingSaved();
}, 120_000);

live("stops a download that grows past the cap while it runs", async () => {
  const quarantine = await fs.mkdtemp(path.join(folder, "quarantine-"));
  expect(await browser!.downloadPdf([`${site}/copy/stream.pdf`], { quarantine, maxBytes: 1024 * 1024 })).toEqual({ kind: "refused", reason: `The PDF is larger than ${1024 * 1024} bytes, so its download was stopped.` });
  expect(await fs.readdir(quarantine)).toEqual([]);
}, 120_000);

live("refuses a download that names itself with a folder path and writes nothing outside the quarantine", async () => {
  const outside = await files(folder);
  expect(await acquire([`${site}/copy/escape.pdf`])).toMatchObject({ status: "refused", reason: expect.stringContaining("folder path") });
  await nothingSaved();
  expect((await files(folder)).filter((file) => !outside.includes(file))).toEqual([]);
  expect(await fs.readdir(context.quarantineRoot!)).toEqual([]);
}, 120_000);

live("refuses a page that starts a second download", async () => {
  expect(await acquire([`${site}/copy/two`])).toMatchObject({ status: "refused", reason: expect.stringContaining("second download") });
  await nothingSaved();
}, 120_000);

live("ends at the time limit with the download stopped", async () => {
  const quarantine = await fs.mkdtemp(path.join(folder, "quarantine-"));
  expect(await browser!.downloadPdf([`${site}/copy/slow.pdf`], { quarantine, timeoutMs: 3000 })).toEqual({ kind: "refused", reason: "The download did not finish within 3 seconds, so it was stopped." });
  expect(await fs.readdir(quarantine)).toEqual([]);
  expect(browser!.state().kind).toBe("ready");
}, 120_000);

// Chrome announced none of these downloads (measured 2026-12-01 with Chrome 158), so the call learns of them only from the names its folder held.
live.each([
  ["a same-site frame, and the download still runs at the clean-up", "/copy/gone-frame", "/copy/late-slow.pdf"],
  ["a cross-site frame, and the download has finished", "/copy/gone-cross-site-frame", "/copy/late.pdf"],
  ["a same-site frame, and the publisher cuts the reply before the clean-up", "/copy/gone-frame-cut", "/copy/late-cut.pdf"],
])("stops Chrome when the frame that started a download is removed before the reply arrives: %s", async (_from, page, pdf) => {
  const quarantine = await fs.mkdtemp(path.join(folder, "quarantine-"));
  const outside = await files(folder);
  const before = fixture!.copies.length;
  const pending = browser!.downloadPdf([`${site}${page}`], { quarantine, startMs: 3000 });
  await expect.poll(() => fixture!.copies.slice(before).map((copy) => copy.path), { timeout: 30_000 }).toContain(pdf);
  const pid = browser!.pid();
  expect(await pending).toEqual({ kind: "none", reason: "fixture.test showed a page with no PDF." });
  expect(browser!.state().kind).toBe("stopped");
  expect(await alive(pid!)).toBe(false);
  expect(await fs.readdir(quarantine)).toEqual([]);
  expect((await files(folder)).filter((file) => !outside.includes(file))).toEqual([]);
  expect(await fs.readdir(fixture!.downloadFolder).catch(() => [])).toEqual([]);
}, 120_000);

// A reply head a few milliseconds before the dispose wrote its file after the dispose was answered and re-created a removed download folder (measured 2026-12-01 with Chrome 158).
live("leaves nothing behind when the late file's reply lands as the context is disposed", async () => {
  try {
    for (const ms of [2850, 2925, 3000]) {
      fixture!.lateAfter(ms);
      const quarantine = await fs.mkdtemp(path.join(folder, "quarantine-"));
      const outside = await files(folder);
      await browser!.downloadPdf([`${site}/copy/gone-frame`], { quarantine, startMs: 3000 });
      await new Promise((resolve) => setTimeout(resolve, 1000));
      expect(await fs.readdir(quarantine)).toEqual([]);
      expect((await files(folder)).filter((file) => !outside.includes(file))).toEqual([]);
      expect(["ready", "stopped"]).toContain(browser!.state().kind);
    }
  } finally { fixture!.lateAfter(); }
}, 120_000);

live("stops at once when the run is stopped mid-download and saves nothing", async () => {
  const pending = acquire([`${site}/copy/slow.pdf`]);
  const partial = async () => (await files(context.quarantineRoot!)).filter((file) => path.basename(path.dirname(file)).startsWith("downloads-"));
  await expect.poll(partial, { timeout: 30_000 }).not.toEqual([]);
  abort.abort();
  expect(await pending).toEqual({ status: "refused", reason: "The agent run is no longer working." });
  await nothingSaved();
  expect(browser!.state().kind).toBe("ready");
}, 120_000);

live("says why no copy came without quoting the page: a page without a PDF, a bot check, an off-list PDF link, and no listed copy", async () => {
  expect(await acquire([`${site}/copy/no-pdf`, `${site}/copy/off-list`])).toEqual({ status: "none", reason:
    "Open copy over plain HTTP: No open copy found. Open copy through the research browser: fixture.test showed a page with no PDF." });
  expect(await acquire([`${site}/copy/check`])).toEqual({ status: "none", reason:
    "Open copy over plain HTTP: No open copy found. Open copy through the research browser: fixture.test showed a Cloudflare check with no PDF." });
  expect(await acquire([`${site}/copy/to-check`])).toEqual({ status: "none", reason:
    "Open copy over plain HTTP: No open copy found. Open copy through the research browser: fixture.test led to second.test, which showed a Cloudflare check with no PDF." });
  expect(await acquire([`${site}/copy/off-list`])).toEqual({ status: "none", reason:
    "Open copy over plain HTTP: No open copy found. Open copy through the research browser: fixture.test showed a page with its PDF on a host outside the allowed research hosts." });
  expect(await acquire(["https://blocked.test/witness/copy/refused.pdf", "http://fixture.test/copy/paper.pdf"])).toEqual({ status: "none", reason:
    "Open copy over plain HTTP: No open copy found. Open copy through the research browser: No listed open copy is on an allowed research host." });
  expect(await acquire([])).toEqual({ status: "none", reason: "Open copy over plain HTTP: No open copy found. Open copy through the research browser: OpenAlex and Europe PMC list no open copy." });
  expect(fixture!.deliveries()).toEqual([]);
  await nothingSaved();
}, 120_000);

live("never sent the first window's saved sign-in or the browse tab's cookie with any open-copy request", () => {
  expect(fixture!.copies.length).toBeGreaterThan(10);
  expect(fixture!.copies.filter((copy) => copy.cookie)).toEqual([]);
});

live("runs the fake sign-in pages through the open-copy route with a scratch profile in its own temporary folder and stops Chrome by pid", async () => {
  const own = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-open-copy-sign-in-")));
  const signIn = await researchFixture(own, { popups: false, pdfs: { paper: paperAPdf() } });
  let child: ChildProcess | undefined;
  const scratch = createResearchBrowser(exampleRoot, {
    ...signIn.options, env: { ...signIn.options.env, MANUSCRIPT_WEB_HOSTS: "fixture.test,second.test" }, idleMs: 300_000,
    spawn: (command, args, options) => (child = spawn(command, args, options)),
  });
  let pid: number | undefined, watcher: number | undefined;
  let author: Awaited<ReturnType<typeof firstWindow>> | undefined;
  try {
    const quarantine = await fs.mkdtemp(path.join(own, "quarantine-"));
    expect(await scratch.downloadPdf(["https://login.fixture.test/start"], { quarantine })).toEqual({ kind: "none", reason: "No listed open copy is on an allowed research host." });
    expect(scratch.pid()).toBeUndefined();
    expect((await scratch.openPage(`${site}/browse/set-cookie`)).kind).toBe("view");
    expect(signIn.requests.filter((request) => request.path === "/browse/library-home").at(-1)?.cookie).toBe(true);
    author = await firstWindow(child!, signIn);
    expect(await author.load("/browse/set-cookie", "/browse/library-home")).toMatchObject({ cookie: true });
    expect(await scratch.downloadPdf([`${site}/copy/to-sign-in`], { quarantine })).toEqual({ kind: "none", reason: "fixture.test asked for a sign-in." });
    expect(signIn.copies).toEqual([{ path: "/copy/to-sign-in", cookie: false }]);
    expect(await scratch.downloadPdf([`${site}/copy/sign-in`, `${site}/copy/paper.pdf?action=logout`], { quarantine }))
      .toEqual({ kind: "none", reason: "Every listed open copy on an allowed host is an account, profile, settings or sign-out page, so none was opened." });
    expect(await scratch.downloadPdf([`${site}/copy/members`], { quarantine })).toEqual({ kind: "none", reason: "fixture.test showed a page with no PDF." });
    expect(await scratch.downloadPdf([`${site}/copy/paper.pdf`], { quarantine })).toMatchObject({ kind: "file", host: "fixture.test" });
    pid = scratch.pid(); watcher = scratch.watcherPid();
    expect(pid).toBeTypeOf("number"); expect(watcher).toBeTypeOf("number");
    const profile = signIn.options.env.MANUSCRIPT_RESEARCH_PROFILE;
    expect(path.dirname(profile)).toBe(own);
    expect((await fs.lstat(path.join(profile, PROFILE_MARKER))).isFile()).toBe(true);
    const command = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    expect(command).toContain(`--user-data-dir=${profile} `);
    expect(command).toContain(" --use-mock-keychain ");
    expect(signIn.copies.map((copy) => copy.path)).toEqual(["/copy/to-sign-in", "/copy/members", "/copy/paper.pdf"]);
    expect(signIn.copies.filter((copy) => copy.cookie)).toEqual([]);
    expect(await author.load("/browse/library-home")).toMatchObject({ cookie: true });
    expect(signIn.requests.filter((request) => request.method === "POST")).toEqual([]);
    // Without the Fetch domain the engine sees a redirect only after Chrome loads it, so the sign-in page gets one cookie-less GET and is never read.
    expect(signIn.requests.filter((request) => request.path === "/start")).toEqual([{ path: "/start", query: "", method: "GET", cookie: false }]);
  } finally {
    await author?.close();
    await scratch.close();
    await signIn.close();
    await fs.rm(own, { recursive: true, force: true });
  }
  for (const owned of [pid, watcher]) expect(await alive(owned!)).toBe(false);
}, 120_000);

// Chrome sends download events for every context on the pipe, and the browse tab and the first window deny downloads, so their downloads end cancelled at once.
live("counts only the call's own download while the browse tab and the author's first window start downloads of their own", async () => {
  const own = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-open-copy-contexts-")));
  const served = await researchFixture(own, { popups: false, pdfs: { paper: paperAPdf(), other: paperBPdf() } });
  let child: ChildProcess | undefined;
  const scratch = createResearchBrowser(exampleRoot, {
    ...served.options, env: { ...served.options.env, MANUSCRIPT_WEB_HOSTS: "fixture.test" }, idleMs: 300_000,
    spawn: (command, args, options) => (child = spawn(command, args, options)),
  });
  const signals = () => served.requests.filter((request) => request.path === "/browse/late-signal").length;
  const paths = (since: number) => served.copies.slice(since).map((copy) => copy.path);
  // The other tab's page starts its download when the fixture answers its held request, which the test does only once the copy call has reached the fixture.
  const during = async (call: () => Promise<unknown>, ready: () => boolean) => {
    const pending = call();
    await expect.poll(ready, { timeout: 30_000 }).toBe(true);
    served.armLate();
    return pending;
  };
  let pids: (number | undefined)[] = [];
  let author: Awaited<ReturnType<typeof firstWindow>> | undefined;
  try {
    const quarantine = () => fs.mkdtemp(path.join(own, "quarantine-"));
    expect((await scratch.openPage(`${site}/copy/download-on-signal`)).kind).toBe("view");
    pids = [scratch.pid(), scratch.watcherPid()];
    await expect.poll(signals, { timeout: 15_000 }).toBe(1);
    let since = served.copies.length;
    expect(await during(async () => scratch.downloadPdf([`${site}/copy/after-signal`], { quarantine: await quarantine() }), () => signals() === 2))
      .toMatchObject({ kind: "file", host: "fixture.test" });
    expect(paths(since)).toEqual(["/copy/after-signal", "/copy/other.pdf", "/copy/paper.pdf"]);
    author = await firstWindow(child!, served);
    await author.load("/copy/download-on-signal");
    await expect.poll(signals, { timeout: 15_000 }).toBe(3);
    since = served.copies.length;
    expect(await during(async () => scratch.downloadPdf([`${site}/copy/after-signal`], { quarantine: await quarantine() }), () => signals() === 4))
      .toMatchObject({ kind: "file", host: "fixture.test" });
    expect(paths(since)).toEqual(["/copy/after-signal", "/copy/other.pdf", "/copy/paper.pdf"]);
    expect((await scratch.openPage(`${site}/copy/download-on-signal`)).kind).toBe("view");
    await expect.poll(signals, { timeout: 15_000 }).toBe(5);
    since = served.copies.length;
    const slow = await quarantine();
    expect(await during(() => scratch.downloadPdf([`${site}/copy/slow.pdf`], { quarantine: slow, timeoutMs: 6000 }), () => paths(since).includes("/copy/slow.pdf")))
      .toEqual({ kind: "refused", reason: "The download did not finish within 6 seconds, so it was stopped." });
    expect(paths(since)).toEqual(["/copy/slow.pdf", "/copy/other.pdf"]);
    expect(await fs.readdir(slow)).toEqual([]);
    expect(scratch.state().kind).toBe("ready");
    expect([scratch.pid(), scratch.watcherPid()]).toEqual(pids);
  } finally {
    await author?.close();
    await scratch.close();
    await served.close();
    await fs.rm(own, { recursive: true, force: true });
  }
  for (const owned of pids) expect(await alive(owned!)).toBe(false);
}, 120_000);
