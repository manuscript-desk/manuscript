import { execFileSync, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { callResearchTool, newLane } from "../research/host";
import { acquireLock, releaseLock } from "../lock";
import { researchTools } from "../research/host";
import { libraryRung } from "../research/pdf";
import { sameProcess } from "./chrome-process.mjs";
import { createResearchBrowser, LIBRARY_COMMAND_FAILED, LIBRARY_NOT_CONFIGURED, RUN_STOPPED, type ResearchBrowser } from "./engine";
import { recordSignInCompleted, recordSignInRequested } from "./oxford-session";
import { researchProfileDir } from "./profile";

// Each command the engine asks of its pipe client, before cdp.ts checks it, so a test sees an engine fallback that cdp.ts would refuse at the pipe.
const asked = vi.hoisted(() => [] as { method: string; params: Record<string, unknown> }[]);
vi.mock("./cdp", async (importOriginal) => {
  const real = await importOriginal<typeof import("./cdp")>();
  return {
    ...real,
    pipeClient: (...args: Parameters<typeof real.pipeClient>) => {
      const client = real.pipeClient(...args);
      const send: typeof client.send = (method, params = {}, sessionId, signal) => { asked.push({ method, params }); return client.send(method, params, sessionId, signal); };
      return { ...client, send };
    },
  };
});


const fake = path.join(import.meta.dirname, "fixtures/fake-chrome.mjs");
let folder: string;
let root: string;
let profile: string;
let engines: ResearchBrowser[];
let extra: ChildProcess[];
let strays: { pid: number; started: string }[];
beforeEach(async () => {
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-engine-lifecycle-")));
  root = path.join(folder, "repo"); await fs.mkdir(root);
  profile = path.join(folder, "profile");
  engines = []; extra = []; strays = [];
});
afterEach(async () => {
  await fs.chmod(profile, 0o700).catch(() => {});
  for (const engine of engines) await engine.close().catch(() => {});
  for (const child of extra) child.kill("SIGKILL");
  for (const { pid, started } of strays) if (await sameProcess(pid, started)) process.kill(pid, "SIGKILL");
  await fs.rm(folder, { recursive: true, force: true });
});

const env = () => ({ MANUSCRIPT_RESEARCH_CHROME: fake, MANUSCRIPT_RESEARCH_PROFILE: profile, MANUSCRIPT_RESEARCH_HEADLESS: "1", MANUSCRIPT_WEB_HOSTS: "fixture.test" });
const engine = (options: Parameters<typeof createResearchBrowser>[1] = {}) => {
  const created = createResearchBrowser(root, { env: env(), ...options });
  engines.push(created);
  return created;
};
const behave = async (rule: object) => { await researchProfileDir(root, env()); await fs.writeFile(path.join(profile, "fake-chrome.json"), JSON.stringify(rule)); };
const calls = () => fs.readFile(path.join(profile, "fake-chrome.log"), "utf8").catch(() => "");
const sent = async () => (await fs.readFile(path.join(profile, "fake-chrome.jsonl"), "utf8").catch(() => "")).split("\n").filter(Boolean)
  .map((line) => JSON.parse(line) as { method: string; params: Record<string, unknown>; sessionId?: string });
const quarantine = async () => fs.mkdtemp(path.join(folder, "quarantine-"));
const print = async (browser: ResearchBrowser, signal?: AbortSignal) => {
  const folder = await quarantine();
  const file = await browser.printPage("https://fixture.test/page", { quarantine: folder, signal });
  expect(file).toBe(path.join(folder, "page.pdf"));
  return file;
};


const linked = { kind: "view", host: "fixture.test", path: "/page", title: "Page", text: "Words", textTotal: 5, textCut: false, main: false, links: [{ ref: "1:l1", label: "Next", host: "fixture.test" }], buttons: [], searchFields: [], stopped: false };

const libraryEnv = () => ({
  ...env(),
  MANUSCRIPT_WEB_HOSTS: "fixture.test",
  MANUSCRIPT_LIBRARY_PROXY: "proxy.library.test",
  MANUSCRIPT_LIBRARY_IDP: "idp.signin.test",
});
// With no session, EZproxy answers on its own host with a page whose form posts to the identity provider (measured 2026-11-26), so a landing commits that page before the wall refuses the sign-in host.
const proxyPage = "https://proxy.library.test/login?url=https://fixture.test/article/paper";
const refusedAt = (url: string, ms = 50) => ({ ms, frame: { url: "chrome-error://chromewebdata/", unreachableUrl: url } });
const refusedSignIn = { connect: ["idp.signin.test"], frame: { url: proxyPage }, later: [refusedAt("https://idp.signin.test/idp/sso")] };
const downloadCalls = async () => (await fs.readFile(path.join(profile, "fake-chrome-downloads.log"), "utf8").catch(() => "")).split("\n").filter(Boolean).map((line) => JSON.parse(line) as Record<string, unknown>);
const library = (browser: ResearchBrowser, signal?: AbortSignal, runId?: string) => quarantine().then((folder) => browser.libraryPdf("https://fixture.test/article/paper", { quarantine: folder, signal, runId }));

it("returns LIBRARY_NOT_CONFIGURED without starting Chrome when MANUSCRIPT_LIBRARY_PROXY is unset", async () => {
  const browser = engine();
  expect(await library(browser)).toEqual({ kind: "none", reason: LIBRARY_NOT_CONFIGURED });
  expect(browser.pid()).toBeUndefined();
  expect(browser.state()).toEqual({ kind: "stopped" });
}, 30_000);

it("ends a sign-in hand-over as a closed window when the author closes the library tab, and reads nothing from the page during it", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, deskMs: 50 } });
  await behave({ library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" }, later: [{ ms: 400, detach: true }] }] });
  const result = await library(browser);
  expect(result).toEqual({ kind: "none", reason: "The research window closed before the library sign-in finished." });
  expect(await fs.readFile(path.join(profile, "fake-chrome-tunnels.log"), "utf8")).toContain("403 Forbidden");
  const log = (await calls()).split("\n");
  expect(log.filter((method) => method === "Page.navigate")).toHaveLength(2);
  expect(log.some((method) => method === "Runtime.evaluate" || method === "Page.createIsolatedWorld")).toBe(false);
  expect(log).toContain("Page.bringToFront");
  expect(browser.state().kind).toBe("stopped");
  expect(browser.session()).toEqual({ state: "idle" });
  expect((await sent()).filter((call) => call.method === "Browser.setDownloadBehavior" && call.params.browserContextId === undefined).map((call) => call.params.behavior)).toEqual(["deny", "allowAndName"]);
}, 30_000);

it("opens the library tab as the one tab in the default context during a library call, and keeps the browse tab in its own context before and after it", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50 } });
  await behave({ check: linked });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view" });
  const hold = { library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" } }] };
  await behave(hold);
  const pending = library(browser);
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  const view = browser.session();
  expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
  expect(await pending).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
  await behave({ check: linked });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view" });
  const log = await sent();
  const steps = log.filter((call) => call.method === "Target.createTarget" || (call.method === "Browser.setDownloadBehavior" && call.params.browserContextId === undefined));
  expect(steps.map((call) => call.method === "Target.createTarget" ? `tab ${call.params.browserContextId === undefined ? "default" : "own"}` : `default ${call.params.behavior}`))
    .toEqual(["default deny", "tab own", "tab default", "default allowAndName", "default deny"]);
  expect(log.filter((call) => call.method === "Target.attachToTarget")).toHaveLength(2);
  const navigations = log.filter((call) => call.method === "Page.navigate").map((call) => ({ url: String(call.params.url), session: call.sessionId }));
  const browseSessions = navigations.filter((step) => step.url === "https://fixture.test/page").map((step) => step.session);
  const librarySessions = navigations.filter((step) => step.url.startsWith("https://proxy.library.test/")).map((step) => step.session);
  expect(browseSessions).toHaveLength(2);
  expect(new Set(browseSessions).size).toBe(1);
  expect(librarySessions.length).toBeGreaterThan(0);
  expect(librarySessions.every((session) => session !== browseSessions[0])).toBe(true);
}, 30_000);

it("opens the default context's downloads only for the library call and denies them again after it, also after a failure", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50 } });
  await behave({ library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" }, later: [{ ms: 200, detach: true }] }] });
  await library(browser);
  await behave({ fail: ["Page.navigate"] });
  await expect(library(browser)).rejects.toThrow(LIBRARY_COMMAND_FAILED);
  const downloads = await downloadCalls();
  const defaults = downloads.filter((params) => params.browserContextId === undefined);
  expect(defaults.map((params) => params.behavior)).toEqual(["deny", "allowAndName", "deny", "allowAndName", "deny"]);
  for (const params of defaults.filter((params) => params.behavior === "allowAndName")) {
    expect(params).toMatchObject({ eventsEnabled: true, downloadPath: expect.stringMatching(/\/quarantine-[^/]+\/downloads-[^/]+$/) });
  }
  expect(browser.state()).toEqual({ kind: "ready", pid: browser.pid() });
}, 30_000);

describe("a headed Chrome that refuses default-context downloads while no window is open", () => {
  const headedEnv = () => ({ ...libraryEnv(), MANUSCRIPT_RESEARCH_HEADLESS: "0" });
  const headed = () => engine({ env: headedEnv(), library: { quietMs: 50, gapMs: 0 } });
  const windowless = () => fs.readFile(path.join(profile, "fake-chrome-windowless.log"), "utf8").catch(() => null);
  const skipped = async (browser: ResearchBrowser) => {
    const pending = library(browser);
    await expect.poll(() => browser.session(), { timeout: 10_000 }).toMatchObject({ state: "waiting", handover: { reason: "pick-pdf" } });
    const view = browser.session();
    expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
    return pending;
  };
  const defaultSteps = async () => (await sent())
    .filter((call) => call.method === "Target.closeTarget" || (call.method === "Target.createTarget" && call.params.browserContextId === undefined) || (call.method === "Browser.setDownloadBehavior" && call.params.browserContextId === undefined))
    .map((call) => call.method === "Browser.setDownloadBehavior" ? `default ${call.params.behavior}` : call.method === "Target.createTarget" ? "createTarget default" : "closeTarget");
  afterEach(async () => { expect(await windowless()).toBeNull(); });

  it.each([undefined, "default-context"])("keeps one blank default tab (%s) and closes restored pages before it is ready", async (startupContextId) => {
    await behave({
      startupContextId,
      targets: [
        { targetId: "restored", type: "page", url: "https://fixture.test/old", browserContextId: startupContextId },
        { targetId: "extra-blank", type: "page", url: "about:blank", browserContextId: startupContextId },
        { targetId: "worker", type: "service_worker", url: "https://fixture.test/worker" },
      ],
      delay: { "Target.closeTarget": 1000 },
    });
    const browser = headed();
    const pending = print(browser);
    await expect.poll(calls, { timeout: 5000 }).toContain("Target.closeTarget");
    expect(browser.state().kind).toBe("starting");
    await pending;
    expect(browser.state().kind).toBe("ready");
    const closed = (await fs.readFile(path.join(profile, "fake-chrome-closed.log"), "utf8")).trim().split("\n");
    expect(closed.sort()).toEqual(["extra-blank", "restored"]);
  }, 30_000);

  it("runs a second library call on a headed Chrome whose last window the first call closed", async () => {
    const browser = headed();
    const paper = { library: [{ frame: { url: "https://fixture-test.proxy.library.test/article/paper" } }], check: { title: "Paper", pdf: null } };
    await behave(paper);
    const signedIn = new Date().toISOString();
    await recordSignInRequested(profile, signedIn);
    await recordSignInCompleted(profile, signedIn);
    const skip = { kind: "none", reason: expect.stringContaining("The author skipped picking the PDF in the research window.") };
    expect(await skipped(browser)).toMatchObject(skip);
    const pid = browser.pid();
    await behave({ ...paper, round: 2 });
    expect(await skipped(browser)).toMatchObject(skip);
    expect(browser.state()).toEqual({ kind: "ready", pid });
    const steps = await defaultSteps();
    expect(steps[0]).toBe("default deny");
    expect(steps.slice(steps.indexOf("createTarget default"))).toEqual(Array(2).fill(["createTarget default", "default allowAndName", "default deny", "closeTarget"]).flat());
  }, 60_000);

  it("sends no default-context command after the author closes the library window, and stops Chrome", async () => {
    const browser = headed();
    await behave({ library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" }, later: [{ ms: 400, detach: true }] }] });
    expect(await library(browser)).toEqual({ kind: "none", reason: "The research window closed before the library sign-in finished." });
    expect(browser.state().kind).toBe("stopped");
    expect((await sent()).filter((call) => call.method === "Browser.setDownloadBehavior" && call.params.browserContextId === undefined).map((call) => call.params.behavior)).toEqual(["deny", "allowAndName"]);
  }, 30_000);

  it("gives a fixed reason when Chrome refuses a library step", async () => {
    const browser = headed();
    await behave({ fail: ["Page.navigate"] });
    const error = await library(browser).then(() => null, (thrown: unknown) => thrown);
    expect(error).toMatchObject({ message: LIBRARY_COMMAND_FAILED });
    expect(LIBRARY_COMMAND_FAILED).not.toMatch(/\d|\b[a-z0-9-]+\.[a-z]{2,}\b/i);
    vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "fixture.test");
    vi.stubEnv("MANUSCRIPT_LIBRARY_PROXY", "proxy.library.test");
    vi.stubEnv("MANUSCRIPT_LIBRARY_IDP", "idp.signin.test");
    try {
      const rung = libraryRung(async () => "https://fixture.test/article/paper", async () => browser);
      const signal = new AbortController().signal;
      expect(await rung.attempt({ kind: "doi", doi: "10.1000/open" }, await quarantine(), { root, runId: "run", signal, onWrite: () => {} })).toEqual({ kind: "none", reason: LIBRARY_COMMAND_FAILED });
    } finally { vi.unstubAllEnvs(); }
  }, 30_000);

  it("sends no default deny when the library tab could not be created", async () => {
    const browser = headed();
    await behave({ fail: ["Target.createTarget"] });
    await expect(library(browser)).rejects.toMatchObject({ message: LIBRARY_COMMAND_FAILED });
    expect((await downloadCalls()).map((params) => params.behavior)).toEqual(["deny"]);
    expect(browser.state()).toEqual({ kind: "ready", pid: browser.pid() });
  }, 30_000);
});

it("ends a hand-over at once on a stopped run, on Skip and at the backstop, and refuses Skip and Show for another id", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  const hold = { library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" } }] };
  await behave(hold);
  const abort = new AbortController();
  const stopped = library(browser, abort.signal);
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  expect(browser.skipHandover("other")).toBe(false);
  expect(await browser.showWindow("other")).toBeNull();
  abort.abort();
  await expect(stopped).rejects.toThrow(RUN_STOPPED);
  await behave({ ...hold, round: 2 });
  const skipped = library(browser);
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  const view = browser.session();
  const id = view.state === "waiting" ? view.handover.id : "";
  expect(await browser.showWindow(id)).toEqual({ side: null });
  expect(browser.skipHandover(id)).toBe(true);
  expect(await skipped).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
  await behave({ ...hold, round: 3 });
  const started = Date.now();
  expect(await library(browser)).toEqual({ kind: "none", reason: "The library sign-in did not finish within 10 minutes." });
  expect(Date.now() - started).toBeGreaterThanOrEqual(1500);
  expect(browser.state()).toEqual({ kind: "ready", pid: browser.pid() });
}, 60_000);

const desk = { window: { left: 100, top: 60, width: 1400, height: 900 }, screen: { left: 0, top: 25, width: 2560, height: 1390 } };
const windowSteps = async () => (await sent()).filter((call) => ["Browser.getWindowForTarget", "Browser.setWindowBounds", "Page.bringToFront"].includes(call.method))
  .map((call) => call.method === "Page.bringToFront" ? `front ${call.sessionId}` : call.method === "Browser.getWindowForTarget" ? `find ${call.params.targetId}` : `move ${JSON.stringify(call.params)}`);

it("places the research window beside the desk and brings it forward when the desk shows the hand-over, and brings it forward in place when no desk does", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, deskMs: 300, backstopMs: 10_000 } });
  const hold = { library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" } }] };
  // The library tab comes forward once as it opens, before any hand-over, so each hand-over's steps are counted from its own start.
  let base = 0;
  const open = async () => {
    await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
    base = (await windowSteps()).length;
    const view = browser.session();
    return view.state === "waiting" ? view.handover.id : "";
  };
  const steps = async () => (await windowSteps()).slice(base);
  const libraryTab = async () => (await sent()).filter((call) => call.method === "Target.attachToTarget").at(-1)?.params.targetId;
  const moveTo = `move ${JSON.stringify({ windowId: 7, bounds: { left: 1500, top: 60, width: 720, height: 900 } })}`;
  await behave(hold);
  const first = library(browser);
  const id = await open();
  const tab = await libraryTab();
  expect(await browser.showWindow(id, desk)).toEqual({ side: "right" });
  expect(await steps()).toEqual([`find ${tab}`, moveTo, `front session-${tab}`]);
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await steps()).toHaveLength(3);
  expect(await browser.showWindow(id)).toEqual({ side: null });
  expect(await steps()).toEqual([`find ${tab}`, moveTo, `front session-${tab}`, `front session-${tab}`]);
  expect(browser.skipHandover(id)).toBe(true);
  await first;
  expect(await browser.showWindow(id, desk)).toBeNull();
  expect(await steps()).toHaveLength(4);

  await behave({ ...hold, round: 2 });
  const second = library(browser);
  const unseen = await open();
  const quiet = await libraryTab();
  await expect.poll(steps, { timeout: 5000 }).toEqual([`front session-${quiet}`]);
  expect(browser.skipHandover(unseen)).toBe(true);
  await second;

  await behave({ ...hold, round: 3, windowState: "minimized" });
  const third = library(browser);
  const minimised = await open();
  const restored = await libraryTab();
  expect(await browser.showWindow(minimised, desk)).toEqual({ side: "right" });
  expect(await steps()).toEqual([`find ${restored}`, moveTo, `find ${restored}`, moveTo, `front session-${restored}`]);
  expect(browser.skipHandover(minimised)).toBe(true);
  await third;
  expect(browser.state()).toEqual({ kind: "ready", pid: browser.pid() });
}, 60_000);

it("still brings the research window forward when Chrome refuses to place it", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, deskMs: 10_000, backstopMs: 10_000 } });
  await behave({ library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" } }], fail: ["Browser.setWindowBounds"] });
  const pending = library(browser);
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  const base = (await windowSteps()).length;
  const view = browser.session();
  const id = view.state === "waiting" ? view.handover.id : "";
  expect(await browser.showWindow(id, desk)).toEqual({ side: null });
  expect((await windowSteps()).slice(base).map((step) => step.split(" ")[0])).toEqual(["find", "move", "front"]);
  expect(browser.skipHandover(id)).toBe(true);
  expect(await pending).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
}, 30_000);

it("opens no new hand-over in a run whose author pressed Skip, and tells the agent the author skipped", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  const hold = { library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" } }] };
  await behave(hold);
  const first = library(browser, new AbortController().signal, "skipped-run");
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  const view = browser.session();
  expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
  expect(await first).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
  await behave({ ...hold, round: 2 });
  expect(await library(browser, new AbortController().signal, "skipped-run")).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
  expect(browser.session()).toEqual({ state: "idle" });
  await behave({ ...hold, round: 3 });
  const another = library(browser, new AbortController().signal, "another-run");
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  const next = browser.session();
  expect(browser.skipHandover(next.state === "waiting" ? next.handover.id : "")).toBe(true);
  await another;
}, 60_000);

it("keeps the skip for the whole run when each add_source call through the host tools brings its own stop signal", async () => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "fixture.test");
  vi.stubEnv("MANUSCRIPT_LIBRARY_PROXY", "proxy.library.test");
  vi.stubEnv("MANUSCRIPT_LIBRARY_IDP", "idp.signin.test");
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  const hold = { library: [refusedSignIn, { frame: { url: "https://idp.signin.test/idp/sso" } }] };
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "references"));
  await fs.writeFile(path.join(root, "references/library.bib"), "@article{song2023eeg,\n  author = {Song, Yonghao},\n  title = {EEG Conformer},\n  year = {2023},\n  doi = {10.1109/tnsre.2022.3230250},\n}\n");
  const quarantineRoot = await quarantine();
  const tools = researchTools({ scripts: { run: vi.fn() }, quarantineRoot, pdfRungs: [libraryRung(async () => "https://fixture.test/article/paper", async () => browser)] });
  const add = (runId: string, signal: AbortSignal) => callResearchTool({ tools, ctx: { root, runId, signal, images: false }, onWrite: () => {}, lane: newLane(), running: new Set() },
    "mcp__research__add_source", { ref: "10.1109/tnsre.2022.3230250", expect: { title: "EEG Conformer", author: "Song" } }, new AbortController().signal);
  const text = (outcome: Awaited<ReturnType<typeof add>>) => outcome.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  const skip = async () => {
    await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
    const view = browser.session();
    expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
  };
  const skipped = "The author skipped the library sign-in.";
  try {
    await behave(hold);
    const run = new AbortController();
    await acquireLock(root, { runId: "skip-run", sectionId: "intro" });
    const first = add("skip-run", run.signal);
    await skip();
    expect(text(await first)).toContain(skipped);
    await behave({ ...hold, round: 2 });
    const states = new Set<string>();
    const watch = setInterval(() => states.add(browser.session().state), 10);
    const again = await add("skip-run", run.signal).finally(() => clearInterval(watch));
    expect(text(again)).toContain(skipped);
    expect(states.has("waiting")).toBe(false);
    await releaseLock(root, "skip-run");
    await behave({ ...hold, round: 3 });
    await acquireLock(root, { runId: "next-run", sectionId: "intro" });
    const next = add("next-run", new AbortController().signal);
    await skip();
    expect(text(await next)).toContain(skipped);
    await releaseLock(root, "next-run");
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);

it("refuses a page-declared PDF link on the proxy's own host, whatever its path, and never opens it in the signed-in tab", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  const proxy = "proxy.library.test";
  await behave({ library: [{ frame: { url: `https://fixture-test.${proxy}/article/paper` } }], check: { title: "Paper", pdf: `https://${proxy}/logout` } });
  const result = await library(browser);
  expect(result).toMatchObject({ kind: "none", reason: expect.stringContaining("outside the library and research hosts") });
  const navigations = (await calls()).split("\n").filter((call) => call === "Page.navigate");
  expect(navigations).toHaveLength(1);
}, 30_000);

// The wall and the host policy read a host in any case and with one trailing dot as the same host, so the proxy's own host is that host in every such form.
it.each([
  ["with a trailing dot", "https://proxy.library.test./menu"],
  ["in upper case", "https://PROXY.Library.TEST/menu"],
  ["in upper case with a trailing dot", "https://PROXY.LIBRARY.TEST./menu"],
])("refuses a page-declared PDF link on the proxy's own host written %s, and never opens it in the signed-in tab", async (_form, pdf) => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  await behave({ library: [{ frame: { url: "https://fixture-test.proxy.library.test/article/paper" } }], check: { title: "Paper", pdf } });
  expect(await library(browser)).toEqual({ kind: "none", reason: "a subdomain of proxy.library.test showed a page with its PDF on a host outside the library and research hosts. No PDF was picked in the research window within 10 minutes." });
  expect((await sent()).filter((call) => call.method === "Page.navigate").map((call) => call.params.url)).toEqual(["https://proxy.library.test/login?url=https://fixture.test/article/paper"]);
}, 30_000);

it("refuses a landing or a page-declared PDF link on an account, profile, settings or sign-out path, and never opens it in the signed-in tab", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  const content = "https://fixture-test.proxy.library.test";
  await behave({ library: [{ frame: { url: `${content}/en-gb/Sign_Out` } }], check: { title: "Paper", pdf: null } });
  const landing = await quarantine().then((folder) => browser.libraryPdf("https://fixture.test/en-gb/Sign_Out", { quarantine: folder }));
  expect(landing).toEqual({ kind: "none", reason: "The paper's landing page is an account, profile, settings or sign-out page, so the library was not asked." });
  expect((await calls()).split("\n").filter((call) => call === "Page.navigate")).toHaveLength(0);
  for (const [round, pdf] of [`${content}/logout`, `${content}/user/settings`, "https://fixture.test/my-account/papers.pdf"].entries()) {
    await behave({ round: round + 1, library: [{ frame: { url: `${content}/article/paper` } }], check: { title: "Paper", pdf } });
    const before = (await calls()).split("\n").filter((call) => call === "Page.navigate").length;
    expect(await library(browser)).toMatchObject({ kind: "none", reason: expect.stringContaining("with its PDF link on an account, profile, settings or sign-out page, so it was not opened.") });
    expect((await calls()).split("\n").filter((call) => call === "Page.navigate").length - before).toBe(1);
  }
}, 60_000);

it("refuses a landing or a page-declared PDF link that names an account or sign-out page by a parameter, and still wraps an ordinary query in the library login", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 1500 } });
  const content = "https://fixture-test.proxy.library.test";
  const login = "https://proxy.library.test/login?url=";
  const navigations = async () => (await sent()).filter((call) => call.method === "Page.navigate").map((call) => call.params.url);
  for (const landing of ["https://fixture.test/index.php?action=logout", "https://fixture.test/article/paper?route=account/logout", "https://fixture.test/index.php/r=signout",
    "https://fixture.test/article/paper?next=x;action=logout", "https://fixture.test/article/paper?next=/x?action=logout"]) {
    expect(await quarantine().then((folder) => browser.libraryPdf(landing, { quarantine: folder })), landing)
      .toEqual({ kind: "none", reason: "The paper's landing page is an account, profile, settings or sign-out page, so the library was not asked." });
  }
  expect(await navigations()).toEqual([]);
  for (const [round, pdf] of [`${content}/paper.pdf?action=logout`, `${content}/index.php?r=signout`, "https://fixture.test/paper.pdf?route=account/logout"].entries()) {
    await behave({ round: round + 1, library: [{ frame: { url: `${content}/article/paper` } }], check: { title: "Paper", pdf } });
    const before = (await navigations()).length;
    expect(await library(browser), pdf).toMatchObject({ kind: "none", reason: expect.stringContaining("with its PDF link on an account, profile, settings or sign-out page, so it was not opened.") });
    expect((await navigations()).slice(before)).toEqual([`${login}https://fixture.test/article/paper`]);
  }
  await behave({ round: 4, library: [{ frame: { url: `${content}/article/paper` } }], check: { title: "Paper", pdf: null } });
  const before = (await navigations()).length;
  const ordinary = "https://fixture.test/article/paper?q=account+of+seizures";
  expect(await quarantine().then((folder) => browser.libraryPdf(ordinary, { quarantine: folder }))).toMatchObject({ kind: "none", reason: expect.stringContaining("with no PDF link.") });
  expect((await navigations()).slice(before)).toEqual([`${login}${ordinary}`]);
}, 60_000);

const steered = { frame: { url: "chrome-error://chromewebdata/", unreachableUrl: "https://steered.test/x" } };
const oxfordIdp = "https://idp.signin.test/idp/profile/SAML2/POST/SSO";
const microsoftLogin = "https://login.microsoftonline.com/common/saml2";
const slowPublisher = (ms: number) => ({ ms, noLoad: true, frame: { loaderId: "slow-publisher", url: "https://fixture-test.proxy.library.test/article/steers" } });
const oxfordSignIn = { connect: ["idp.signin.test"], frame: { url: proxyPage }, later: [refusedAt(oxfordIdp)] };
const signInThen = (...later: object[]) => ({ library: [oxfordSignIn, { frame: { url: oxfordIdp }, later }] });

it.each([
  ["straight from the library's redirect, with no page of the library proxy", { connect: ["login.microsoftonline.com"], frame: { url: "chrome-error://chromewebdata/", unreachableUrl: microsoftLogin } }],
  ["from a proxied publisher page", { connect: ["login.microsoftonline.com"], later: [slowPublisher(0), refusedAt(microsoftLogin, 100)] }],
  ["at the identity provider, from a proxied publisher page", { connect: ["idp.signin.test"], later: [slowPublisher(0), refusedAt(oxfordIdp, 100)] }],
  ["from the library proxy's page after a proxied publisher page", { connect: ["idp.signin.test"], later: [slowPublisher(0), { ms: 50, frame: { url: proxyPage } }, refusedAt(oxfordIdp, 100)] }],
])("opens no sign-in hand-over when the library tab reached a sign-in host %s, and ends the call with a fixed reason", async (_, landing) => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 3000 } });
  await behave({ library: [landing] });
  expect(await library(browser)).toEqual({ kind: "none", reason: "The library tab reached a sign-in host other than through the configured library proxy or identity provider, so no sign-in was handed over." });
  expect((await sent()).filter((call) => call.method === "Page.navigate")).toHaveLength(1);
  expect(browser.session()).toEqual({ state: "idle" });
}, 30_000);

it.each([
  ["the identity provider", "idp.signin.test", oxfordIdp],
  ["Microsoft's sign-in page", "login.microsoftonline.com", microsoftLogin],
])("opens the sign-in hand-over when the library proxy's own page sent the library tab to %s", async (_, host, url) => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 10_000 } });
  await behave({ library: [{ connect: [host], frame: { url: proxyPage }, later: [refusedAt(url)] }] });
  const pending = library(browser);
  await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
  const view = browser.session();
  expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
  expect(await pending).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
}, 30_000);

it("names a refused host that the library proxy's or the identity provider's page sent the tab to, but none that Microsoft's page or a proxied publisher page sent it to", async () => {
  const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 10_000 } });
  const sessionAfter = async (rule: object) => {
    await behave(rule);
    const pending = library(browser);
    await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
    await new Promise((resolve) => setTimeout(resolve, 700));
    const view = browser.session();
    expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
    await pending;
    return view.state === "waiting" ? view.refused : null;
  };
  expect(await sessionAfter(signInThen({ ms: 100, ...steered }))).toEqual(["steered.test"]);
  expect(await sessionAfter(signInThen({ ms: 100, frame: { url: proxyPage } }, { ms: 300, ...steered }))).toEqual(["steered.test"]);
  expect(await sessionAfter(signInThen({ ms: 100, frame: { url: microsoftLogin } }, { ms: 300, ...steered }))).toEqual([]);
  expect(await sessionAfter(signInThen(slowPublisher(100), { ms: 300, ...steered }))).toEqual([]);
  const backToSignIn = { ms: 250, frame: { url: oxfordIdp } };
  expect(await sessionAfter(signInThen(slowPublisher(100), backToSignIn, { ms: 400, ...steered }))).toEqual([]);
}, 60_000);

it("reaches the built-in Microsoft sign-in hosts only in the author's library sign-in hand-over, never from the browse tools or as a landing, and names no further host that Microsoft's page sends the tab to", async () => {
  const microsoft = ["login.microsoftonline.com", "aadcdn.msauth.net", "aadcdn.msftauth.net", "logincdn.msauth.net"];
  const held = new Set<net.Socket>();
  const witness = net.createServer((socket) => { held.add(socket); socket.on("error", () => {}); });
  await new Promise<void>((resolve) => witness.listen(0, "127.0.0.1", resolve));
  const port = (witness.address() as net.AddressInfo).port;
  const dialled: string[] = [];
  try {
    const browser = engine({ env: libraryEnv(), library: { quietMs: 50, backstopMs: 10_000 }, egress: {
      lookup: async () => [{ address: "93.184.215.14", family: 4 }],
      dial: (address) => { dialled.push(address); return net.connect(port, "127.0.0.1"); },
    } });
    for (const host of microsoft) {
      expect(await browser.openPage(`https://${host}/common/login`), host).toMatchObject({ kind: "refused" });
      expect(await quarantine().then((folder) => browser.libraryPdf(`https://${host}/common/login`, { quarantine: folder })), host)
        .toEqual({ kind: "none", reason: "The paper's landing page is not an https page on an allowed research host, so the library was not asked." });
    }
    expect(browser.state().kind).toBe("stopped");
    await behave({ library: [
      { connect: ["idp.signin.test", ...microsoft], frame: { url: proxyPage }, later: [refusedAt(oxfordIdp)] },
      { connect: microsoft, frame: { url: oxfordIdp }, later: [{ ms: 100, frame: { url: microsoftLogin } }, refusedAt("https://further.signin.test/x", 200)] },
    ] });
    const pending = library(browser);
    await expect.poll(() => browser.session().state, { timeout: 10_000 }).toBe("waiting");
    await new Promise((resolve) => setTimeout(resolve, 700));
    const view = browser.session();
    expect(view).toMatchObject({ state: "waiting", handover: { reason: "sign-in" }, refused: [] });
    expect(browser.skipHandover(view.state === "waiting" ? view.handover.id : "")).toBe(true);
    expect(await pending).toEqual({ kind: "none", reason: "The author skipped the library sign-in." });
    const tunnels = (await fs.readFile(path.join(profile, "fake-chrome-tunnels.log"), "utf8")).split("\n").filter(Boolean);
    expect(tunnels).toEqual([...Array(5).fill("HTTP/1.1 403 Forbidden"), ...Array(4).fill("HTTP/1.1 200 Connection Established")]);
    expect(dialled).toEqual(Array(4).fill("93.184.215.14"));
  } finally {
    for (const socket of held) socket.destroy();
    await new Promise((resolve) => witness.close(resolve));
  }
}, 30_000);

