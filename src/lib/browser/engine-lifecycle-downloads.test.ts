import { type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alive, sameProcess } from "./chrome-process.mjs";
import { createResearchBrowser, NO_BROWSE_CONTEXT, NO_BROWSE_TAB, RUN_STOPPED, type ResearchBrowser } from "./engine";
import { PID_FILE } from "./lifecycle";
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
const lease = () => fs.readFile(path.join(profile, PID_FILE), "utf8").catch(() => null);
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

it("opens an address with an upper-case scheme at its parsed form", async () => {
  const browser = engine();
  await behave({ check: linked });
  expect(await browser.openPage("HTTPS://fixture.test/page")).toMatchObject({ kind: "view", view: { path: "/page" } });
  expect((await sent()).filter((call) => call.method === "Page.navigate").map((call) => call.params.url)).toEqual(["https://fixture.test/page"]);
}, 30_000);

it("refuses a page that Chrome could not load with the host only, never the error text or the path", async () => {
  const browser = engine();
  for (const rule of [{ navigateError: "net::ERR_NAME_NOT_RESOLVED", noFrame: true, noLoad: true }, { navigateError: "net::ERR_CONNECTION_REFUSED", errorFrame: true }]) {
    await behave({ ...rule, check: linked });
    const result = await browser.openPage("https://fixture.test/secret-path/page");
    expect(result, JSON.stringify(rule)).toEqual({ kind: "refused", message: "The research browser could not load fixture.test." });
    expect(JSON.stringify(result)).not.toMatch(/net::|ERR_|secret-path/);
  }
  await behave({ check: linked });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view" });
}, 30_000);

it("disposes the browse context as the last command before it closes the pipe, so Chrome exits by itself and writes its cookie store", async () => {
  const browser = engine();
  await behave({ check: linked });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view" });
  await browser.close();
  const log = await sent();
  const context = log.find((call) => call.method === "Target.createTarget")?.params.browserContextId;
  expect(context).toEqual(expect.any(String));
  expect(log.at(-1)).toEqual({ method: "Target.disposeBrowserContext", params: { browserContextId: context } });
  expect(browser.state()).toEqual({ kind: "stopped" });
}, 30_000);

it("refuses an act after Chrome died without starting a new Chrome", async () => {
  const browser = engine();
  await behave({ check: linked });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { epoch: 1 } });
  process.kill(browser.pid()!, "SIGKILL");
  await expect.poll(() => browser.state().kind, { timeout: 10_000 }).toBe("crashed");
  expect(await browser.follow("1:l1")).toEqual({ kind: "refused", message: NO_BROWSE_TAB });
  expect(browser.state().kind).toBe("crashed");
  expect(browser.pid()).toBeUndefined();
}, 30_000);

// The fake Chrome starts its id counter again at each launch, so both contexts are called context-1 and only the number of calls shows a new one.
// Every relaunch goes through stop(), which forgets the context, and signedOutContext also checks the client, so the two guards are redundant: either alone passes this test, and it fails only without both.
it("opens the browse tab of a relaunched Chrome in a new signed-out context of that Chrome", async () => {
  const browser = engine();
  await behave({ check: linked });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { epoch: 1 } });
  const first = browser.pid()!;
  process.kill(first, "SIGKILL");
  await expect.poll(() => browser.state().kind, { timeout: 10_000 }).toBe("crashed");
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { epoch: 2 } });
  expect(browser.pid()).not.toBe(first);
  const log = (await calls()).split("\n");
  expect(log.filter((method) => method === "Target.createBrowserContext")).toHaveLength(2);
  expect(log.filter((method) => method === "Target.createTarget")).toHaveLength(2);
}, 30_000);

it("closes only a tab that the browse tab opened during the step, also when the step fails, and every such tab when the first list failed", async () => {
  const browser = engine();
  const closed = async () => (await fs.readFile(path.join(profile, "fake-chrome-closed.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
  await behave({ check: linked, targets: [] });
  expect(await browser.openPage("https://fixture.test/page")).not.toHaveProperty("note");
  const author = { targetId: "author-tab", type: "page", openerId: "$target" };
  await behave({ check: linked, targetCalls: [[author], [author, { targetId: "stray-1", type: "page", openerId: "$target" }, { targetId: "other-window", type: "page" }]] });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", note: "The page opened 1 new tab during this step, and it was closed." });
  expect(await closed()).toEqual(["stray-1"]);
  await behave({ check: linked, fail: ["Page.navigate"], targetCalls: [[author], [author, { targetId: "stray-2", type: "page", openerId: "$target" }]] });
  await expect(browser.openPage("https://fixture.test/page")).rejects.toThrow("Research browser command failed");
  expect(await closed()).toEqual(["stray-1", "stray-2"]);
  await behave({ check: linked, targetCalls: ["fail", [author, { targetId: "stray-3", type: "page", openerId: "$target" }]] });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", note: "The page opened 2 new tabs during this step, and they were closed." });
  expect(await closed()).toEqual(["stray-1", "stray-2", "author-tab", "stray-3"]);
}, 30_000);

it("closes a crashed browse tab before it opens a new one", async () => {
  const browser = engine();
  await behave({ check: linked, emitAfterTargets: [{ method: "Inspector.targetCrashed", sessionId: "$session", params: {} }] });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view" });
  await behave({ check: linked });
  expect(await browser.follow("1:l1")).toEqual({ kind: "refused", message: NO_BROWSE_TAB });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view" });
  const log = (await calls()).split("\n");
  expect(log.filter((method) => method === "Target.createTarget")).toHaveLength(2);
  expect(log.filter((method) => method === "Target.closeTarget")).toHaveLength(1);
  const written = await sent();
  const contexts = written.filter((call) => call.method === "Target.createBrowserContext");
  expect(contexts).toHaveLength(1);
  expect(written.filter((call) => call.method === "Target.createTarget").map((call) => call.params.browserContextId)).toEqual(["context-1", "context-1"]);
}, 30_000);

it("opens the browse tab only in its own context, after denying downloads there, and refuses the step without any tab when a context call fails", async () => {
  const browser = engine();
  const view = { kind: "view", host: "fixture.test", path: "/page", title: "Page", text: "Words", textTotal: 5, textCut: false, main: false, links: [], buttons: [], searchFields: [], stopped: false };
  const since = async (from: number) => (await sent()).slice(from);
  const denied = (step: { method: string; params: Record<string, unknown> }[]) => step.find((call) => call.method === "Browser.setDownloadBehavior" && call.params.browserContextId)?.params.browserContextId;
  for (const failing of ["Target.createBrowserContext", "Browser.setDownloadBehavior", "Target.createTarget"]) {
    await behave({ fail: [failing], check: view });
    const from = (await sent()).length;
    const askedFrom = asked.length;
    await expect(browser.openPage("https://fixture.test/page"), failing).rejects.toHaveProperty("message", NO_BROWSE_CONTEXT);
    const step = await since(from);
    expect(step.filter((call) => call.method === "Target.createBrowserContext"), failing).toHaveLength(1);
    const context = denied(step);
    expect(context === undefined, failing).toBe(failing === "Target.createBrowserContext");
    expect(step.filter((call) => call.method === "Target.createTarget").map((call) => call.params), failing).toEqual(failing === "Target.createTarget" ? [{ url: "about:blank", browserContextId: context }] : []);
    expect(asked.slice(askedFrom).filter((call) => call.method === "Target.createTarget").map((call) => call.params), failing).toEqual(failing === "Target.createTarget" ? [{ url: "about:blank", browserContextId: context }] : []);
    expect(step.filter((call) => call.method === "Target.disposeBrowserContext").map((call) => call.params.browserContextId), failing).toEqual(context ? [context] : []);
    expect(step.map((call) => call.method), failing).not.toContain("Target.attachToTarget");
  }
  await behave({ check: view });
  const from = (await sent()).length;
  const askedFrom = asked.length;
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { path: "/page" } });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { path: "/page" } });
  const step = await since(from);
  const context = denied(step);
  expect(context).toMatch(/^context-\d+$/);
  expect(asked.slice(askedFrom).filter((call) => call.method === "Target.createTarget").map((call) => call.params)).toEqual([{ url: "about:blank", browserContextId: context }]);
  expect(step.filter((call) => /^Target\.(?:create|attach|dispose)|^Browser\./.test(call.method)).map((call) => [call.method, call.params])).toEqual([
    ["Target.createBrowserContext", { disposeOnDetach: false }],
    ["Browser.setDownloadBehavior", { behavior: "deny", browserContextId: context }],
    ["Target.createTarget", { url: "about:blank", browserContextId: context }],
    ["Target.attachToTarget", { targetId: expect.any(String), flatten: true }],
  ]);
}, 30_000);

it("stops at once while Chrome is still creating the browse tab, and closes that tab when Chrome returns it", async () => {
  const browser = engine();
  const view = { kind: "view", host: "fixture.test", path: "/page", title: "Page", text: "Words", textTotal: 5, textCut: false, main: false, links: [], buttons: [], searchFields: [], stopped: false };
  const count = async (name: string) => (await calls()).split("\n").filter((method) => method === name).length;
  await behave({ hang: ["Target.createTarget"] });
  const hung = new AbortController();
  const hanging = browser.openPage("https://fixture.test/page", { signal: hung.signal });
  await expect.poll(() => count("Target.createTarget")).toBe(1);
  const asked = Date.now();
  hung.abort();
  await expect(hanging).rejects.toThrow(RUN_STOPPED);
  expect(Date.now() - asked).toBeLessThan(2000);
  await behave({ delay: { "Target.createTarget": 1500 } });
  const slow = new AbortController();
  const creating = browser.openPage("https://fixture.test/page", { signal: slow.signal });
  await expect.poll(() => count("Target.createTarget")).toBe(2);
  slow.abort();
  await expect(creating).rejects.toThrow(RUN_STOPPED);
  expect(await count("Target.closeTarget")).toBe(0);
  await expect.poll(() => count("Target.closeTarget"), { timeout: 5000 }).toBe(1);
  await behave({ check: view });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { path: "/page", text: "Words" } });
  expect(await count("Target.attachToTarget")).toBe(1);
}, 30_000);

const guid = (n: number) => `00000000-0000-4000-8000-00000000000${n}`;
const begin = (n: number, name = "paper.pdf") => ({ method: "Browser.downloadWillBegin", params: { frameId: "$target", guid: guid(n), url: "https://fixture.test/paper.pdf", suggestedFilename: name } });
const progress = (n: number, state: string, filePath?: string) => ({ method: "Browser.downloadProgress", params: { guid: guid(n), totalBytes: 13, receivedBytes: state === "completed" ? 13 : 0, state, ...(filePath ? { filePath } : {}) } });
const canceled = [progress(1, "canceled"), progress(2, "canceled")];
const behaviours = async () => (await fs.readFile(path.join(profile, "fake-chrome-downloads.log"), "utf8")).trim().split("\n").map((line) => JSON.parse(line));

it("reports a navigation that Chrome calls a download when no download begins", async () => {
  await behave({ download: { events: [] } });
  const browser = engine();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: await quarantine() })).toEqual({ kind: "none", reason: "fixture.test answered with a download that never began." });
  expect(await calls()).not.toContain("Page.createIsolatedWorld");
}, 30_000);

it("waits for a refused download's first progress event before it disposes the context", async () => {
  await behave({ download: { events: [begin(1, "_.._escape.pdf")] }, afterDispose: canceled });
  const browser = engine();
  const started = Date.now();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: await quarantine() })).toMatchObject({ kind: "refused" });
  expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
  expect(browser.state().kind).toBe("ready");
}, 30_000);

it("takes one completed download from a context it created and moves it out of the download folder", async () => {
  await behave({ download: { files: [{ name: guid(1), text: "%PDF-1.4 fake" }], events: [begin(1), progress(1, "completed", `$downloads/${guid(1)}`)] } });
  const browser = engine();
  const folder = await quarantine();
  const result = await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder });
  if (result.kind !== "file") throw new Error(JSON.stringify(result));
  expect(result.host).toBe("fixture.test");
  expect(path.dirname(result.file)).toBe(folder);
  expect(await fs.readFile(result.file, "utf8")).toBe("%PDF-1.4 fake");
  expect(await fs.readdir(folder)).toEqual([path.basename(result.file)]);
  const set = await behaviours();
  expect(set[0]).toEqual({ behavior: "deny" });
  expect(set.filter((params) => params.behavior !== "deny")).toEqual([{ behavior: "allowAndName", browserContextId: expect.stringMatching(/^context-/), downloadPath: expect.stringMatching(new RegExp(`^${folder}/downloads-`)), eventsEnabled: true }]);
  expect(await calls()).toContain("Target.disposeBrowserContext");
  expect(browser.state().kind).toBe("ready");
}, 30_000);

it.each([
  ["a second download", { events: [begin(1), begin(2), progress(1, "inProgress"), progress(2, "inProgress")] }, "second download"],
  ["a name with a folder path", { events: [begin(1, "_.._escape.pdf"), progress(1, "inProgress")] }, "folder path"],
  ["a file saved outside the download folder", { files: [{ name: guid(1), text: "%PDF-1.4 fake" }], events: [begin(1), progress(1, "completed", "/tmp/elsewhere.pdf")] }, "outside its quarantine"],
])("refuses %s, disposes the context and leaves the quarantine empty", async (_name, download, reason) => {
  await behave({ download, afterDispose: canceled });
  const browser = engine();
  const folder = await quarantine();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder })).toEqual({ kind: "refused", reason: expect.stringContaining(reason) });
  expect(await fs.readdir(folder)).toEqual([]);
  expect(await calls()).toContain("Target.disposeBrowserContext");
  expect(browser.state().kind).toBe("ready");
}, 30_000);

it("tries the next listed copy after one copy's download was cancelled, and counts only that copy's own download", async () => {
  await behave({ downloads: [
    { events: [begin(1), progress(1, "canceled")] },
    { files: [{ name: guid(2), text: "%PDF-1.4 second" }], events: [begin(2), progress(2, "completed")] },
  ] });
  const browser = engine({ env: { ...env(), MANUSCRIPT_WEB_HOSTS: "fixture.test,second.test" } });
  const folder = await quarantine();
  const result = await browser.downloadPdf(["https://fixture.test/a.pdf", "https://second.test/b.pdf"], { quarantine: folder });
  if (result.kind !== "file") throw new Error(JSON.stringify(result));
  expect(await fs.readFile(result.file, "utf8")).toBe("%PDF-1.4 second");
  expect((await calls()).split("\n").filter((call) => call === "Page.navigate")).toHaveLength(2);
}, 30_000);

// Chrome sends download events for every context on the pipe, so a denied download in the browse tab or the author's first window reaches the call too.
// Chrome lists the tab, and an out-of-process frame, with the browser context that holds it (measured 2026-11-30 with a real Chrome).
const elsewhere = (n: number, frameId: string) => ({ method: "Browser.downloadWillBegin", params: { frameId, guid: guid(n), url: "https://second.test/other.pdf", suggestedFilename: "other.pdf" } });
const listed = (targetId: string, browserContextId: string, type = "page", openerId?: string) => ({ targetId, type, browserContextId, url: "https://fixture.test/x", ...(openerId ? { openerId } : {}) });
const otherTabs = [listed("BROWSE-TAB-FRAME", "BROWSE-CONTEXT"), listed("FIRST-WINDOW-FRAME", "DEFAULT-CONTEXT"), listed("BROWSE-TAB-CROSS-SITE-FRAME", "BROWSE-CONTEXT", "iframe")];
it.each([
  ["before the copy's own download begins", [elsewhere(1, "BROWSE-TAB-FRAME"), progress(1, "canceled"), begin(2), progress(2, "inProgress"), progress(2, "completed")]],
  ["while the copy's own download runs", [begin(2), progress(2, "inProgress"), elsewhere(1, "FIRST-WINDOW-FRAME"), progress(1, "canceled"), progress(2, "completed")]],
  ["with no progress event of its own", [begin(2), progress(2, "inProgress"), elsewhere(1, "FIRST-WINDOW-FRAME"), progress(2, "completed")]],
  ["from an out-of-process frame there", [begin(2), progress(2, "inProgress"), elsewhere(1, "BROWSE-TAB-CROSS-SITE-FRAME"), progress(1, "canceled"), progress(2, "completed")]],
])("ignores a download that a frame of another tab starts %s, and saves the copy's own", async (_when, events) => {
  await behave({ download: { files: [{ name: guid(2), text: "%PDF-1.4 own" }], events }, targets: otherTabs });
  const browser = engine();
  const folder = await quarantine();
  const started = Date.now();
  const result = await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder });
  if (result.kind !== "file") throw new Error(JSON.stringify(result));
  expect(await fs.readFile(result.file, "utf8")).toBe("%PDF-1.4 own");
  expect(Date.now() - started).toBeLessThan(4000);
  expect(browser.state().kind).toBe("ready");
}, 30_000);

it("counts a download that a child frame of the call's own tab starts as the copy's own", async () => {
  const child = { method: "Page.frameAttached", sessionId: "$session", params: { frameId: "CHILD-FRAME", parentFrameId: "$target" } };
  const own = { method: "Browser.downloadWillBegin", params: { frameId: "CHILD-FRAME", guid: guid(1), url: "https://fixture.test/paper.pdf", suggestedFilename: "paper.pdf" } };
  await behave({ download: { events: [child, own, progress(1, "inProgress"), begin(2), progress(2, "inProgress")] }, afterDispose: canceled });
  const browser = engine();
  const folder = await quarantine();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder })).toEqual({ kind: "refused", reason: expect.stringContaining("second download") });
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

// The call's session hears of neither a frame inside an out-of-process frame nor a tab that the page opened, and Chrome lists the tab and an out-of-process frame, but not a frame in the same process (measured 2026-11-30 with a real Chrome).
const fromFrame = (frameId: string) => ({ method: "Browser.downloadWillBegin", params: { frameId, guid: guid(1), url: "https://fixture.test/paper.pdf", suggestedFilename: "paper.pdf" } });
it.each([
  ["a same-site frame inside a cross-site frame, which Chrome does not list", "NESTED-FRAME", []],
  ["a cross-site frame inside a cross-site frame, which Chrome lists in the call's context", "NESTED-CROSS-SITE-FRAME", [listed("NESTED-CROSS-SITE-FRAME", "$context", "iframe")]],
  ["a pop-up", "POP-UP-TAB", [listed("POP-UP-TAB", "$context", "page", "$target")]],
  ["a target=_blank link", "BLANK-LINK-TAB", [listed("BLANK-LINK-TAB", "$context", "page", "$target")]],
])("waits for a download from %s and takes its file through the quarantine", async (_from, frameId, targets) => {
  await behave({ download: { page: true, files: [{ name: guid(1), text: "%PDF-1.4 framed" }], events: [fromFrame(frameId), progress(1, "inProgress"), progress(1, "completed", `$downloads/${guid(1)}`)] }, targets: [...otherTabs, ...targets] });
  const browser = engine();
  const folder = await quarantine();
  const result = await browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, startMs: 3000 });
  if (result.kind !== "file") throw new Error(JSON.stringify(result));
  expect(path.dirname(result.file)).toBe(folder);
  expect(await fs.readFile(result.file, "utf8")).toBe("%PDF-1.4 framed");
  expect(await fs.readdir(folder)).toEqual([path.basename(result.file)]);
  expect(browser.state().kind).toBe("ready");
}, 30_000);

it.each([
  ["Chrome lists no tab or frame of that id", "UNLISTED-FRAME", {}],
  ["the lookup fails", "FIRST-WINDOW-FRAME", { fail: ["Target.getTargets"] }],
  ["the lookup gets a reply it cannot read", "FIRST-WINDOW-FRAME", { malformed: ["Target.getTargets"] }],
])("counts a download as the call's own when %s", async (_when, frameId, rule) => {
  const browser = engine();
  if ("fail" in rule || "malformed" in rule) await print(browser);
  const events = [begin(1), progress(1, "inProgress"), elsewhere(2, frameId), progress(2, "inProgress"), progress(1, "completed")];
  await behave({ download: { files: [{ name: guid(1), text: "%PDF-1.4 fake" }], events }, afterDispose: canceled, targets: otherTabs, ...rule });
  const folder = await quarantine();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder })).toEqual({ kind: "refused", reason: "The page started a second download, so both were stopped; one call takes one PDF." });
  expect(await fs.readdir(folder)).toEqual([]);
  expect(browser.state().kind).toBe("ready");
}, 30_000);

it.each([
  ["ends when the context is disposed", [progress(1, "canceled")], "ready"],
  ["is still running after the context is disposed", [], "stopped"],
])("waits at clean-up for a pop-up's download that %s, and stops Chrome when it does not end", async (_end, afterDispose, kind) => {
  await behave({ download: { page: true, events: [fromFrame("POP-UP-TAB"), progress(1, "inProgress")] }, targets: [listed("POP-UP-TAB", "$context", "page", "$target")], afterDispose });
  const browser = engine();
  const folder = await quarantine();
  const pending = browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, timeoutMs: 1500 });
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.navigate");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  expect(await pending).toEqual({ kind: "refused", reason: "The download did not finish within 2 seconds, so it was stopped." });
  expect(browser.state().kind).toBe(kind);
  expect(await alive(chrome)).toBe(kind === "ready");
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it.each([
  ["ends when the context is disposed", [progress(1, "canceled")], "ready"],
  ["is still running after the context is disposed", [], "stopped"],
])("waits at clean-up for the owner lookup of a download that begins just before the dispose and %s", async (_end, afterDispose, kind) => {
  const browser = engine();
  await print(browser);
  await behave({ download: { page: true, events: [] }, beforeDispose: [fromFrame("LATE-FRAME")], afterDispose, delay: { "Target.getTargets": 1000 } });
  const folder = await quarantine();
  expect(await browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, startMs: 300 })).toEqual({ kind: "none", reason: "fixture.test showed a page with no PDF." });
  expect(browser.state().kind).toBe(kind);
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it("waits at the time limit for a download's owner lookup and then for its first progress event before it disposes the context", async () => {
  const browser = engine();
  await print(browser);
  await behave({ download: { events: [begin(1)] }, delay: { "Target.getTargets": 1000 }, afterDispose: [progress(1, "canceled")] });
  const started = Date.now();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: await quarantine(), timeoutMs: 500 })).toMatchObject({ kind: "refused" });
  expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
  expect(browser.state().kind).toBe("ready");
}, 30_000);

// Chrome announces no download whose frame or tab is gone before the reply arrives, and the download still writes into the call's folder (measured 2026-12-01 with a real Chrome).
it.each([
  ["a page with no PDF", { page: true, files: [{ name: `${guid(3)}.crdownload`, text: "%PDF-1.4 partial" }], events: [] }, { kind: "none", reason: "fixture.test showed a page with no PDF." }],
  ["the copy's own download", { files: [{ name: guid(1), text: "%PDF-1.4 own" }, { name: guid(3), text: "%PDF-1.4 silent" }], events: [begin(1), progress(1, "completed")] }, { kind: "refused", reason: "The download folder held more than the one PDF, so it was refused." }],
])("stops Chrome when its download folder holds a file that no announced download explains, beside %s", async (_beside, download, result) => {
  await behave({ download, afterDispose: canceled });
  const browser = engine();
  const folder = await quarantine();
  const pending = browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, startMs: 300 });
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.navigate");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  expect(await pending).toEqual(result);
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(chrome)).toBe(false);
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it("stops Chrome when a file that no announced download explains appears in the open copy's folder as its context is disposed", async () => {
  await behave({ download: { page: true, events: [] }, onDispose: [{ name: `${guid(3)}.crdownload`, text: "%PDF-1.4 silent" }] });
  const browser = engine();
  const folder = await quarantine();
  const pending = browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, startMs: 300 });
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.navigate");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  expect(await pending).toEqual({ kind: "none", reason: "fixture.test showed a page with no PDF." });
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(chrome)).toBe(false);
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it("stops Chrome when an unannounced file was in the open copy's folder and is gone before the clean-up", async () => {
  await behave({ download: { page: true, events: [], files: [{ name: `${guid(3)}.crdownload`, text: "%PDF-1.4 gone", goneMs: 600 }] }, afterDispose: canceled });
  const browser = engine();
  const folder = await quarantine();
  const pending = browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, startMs: 1500 });
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.navigate");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  expect(await pending).toEqual({ kind: "none", reason: "fixture.test showed a page with no PDF." });
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(chrome)).toBe(false);
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it("stops Chrome when the late file arrives after the context's dispose is answered", async () => {
  await behave({ download: { page: true, events: [] }, onDispose: [{ name: `${guid(3)}.crdownload`, text: "%PDF-1.4 late", afterMs: 15, goneMs: 5 }] });
  const browser = engine();
  const folder = await quarantine();
  const pending = browser.downloadPdf(["https://fixture.test/landing"], { quarantine: folder, startMs: 300 });
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.navigate");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  expect(await pending).toEqual({ kind: "none", reason: "fixture.test showed a page with no PDF." });
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(chrome)).toBe(false);
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it("keeps Chrome when the only name its folder ever held belongs to a download that Chrome announced and cancelled", async () => {
  await behave({ download: { files: [{ name: `${guid(1)}.crdownload`, text: "x", goneMs: 300 }], events: [begin(1), progress(1, "canceled")] } });
  const browser = engine();
  const folder = await quarantine();
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder })).toEqual({ kind: "none", reason: "The download from fixture.test was cancelled." });
  expect(browser.state().kind).toBe("ready");
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it("stops Chrome when a download it cannot account for has not ended after the context is disposed", async () => {
  await behave({ download: { events: [begin(1), { method: "Browser.downloadWillBegin", params: { guid: "../escape", url: "https://fixture.test/x.pdf", suggestedFilename: "x.pdf" } }, progress(1, "inProgress")] }, afterDispose: [progress(1, "canceled")] });
  const browser = engine();
  const folder = await quarantine();
  const pid = (await browser.openPage("https://fixture.test/page"), browser.pid())!;
  expect(await browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder })).toEqual({ kind: "refused", reason: expect.stringContaining("second download") });
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(pid)).toBe(false);
  expect(await fs.readdir(folder)).toEqual([]);
}, 30_000);

it.each([
  ["a run stop", true],
  ["the time limit", false],
])("stops Chrome within 10 seconds of %s when Chrome does not answer the download context's dispose, before the 45-second command timer", async (_end, stopRun) => {
  await behave({ download: { files: [{ name: guid(1), text: "%PDF-1.4 partial" }], events: [begin(1), progress(1, "inProgress")] }, hang: ["Target.disposeBrowserContext"] });
  const browser = engine();
  const folder = await quarantine();
  const run = new AbortController();
  let ended = Date.now() + 1500;
  const pending = browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder, signal: run.signal, ...(stopRun ? {} : { timeoutMs: 1500 }) })
    .then((result) => ({ result }), (error: Error) => ({ error: error.message }));
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.navigate");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  if (stopRun) {
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(browser.state().kind).toBe("busy");
    ended = Date.now();
    run.abort();
  }
  expect(await pending).toEqual(stopRun ? { error: RUN_STOPPED } : { result: { kind: "refused", reason: "The download did not finish within 2 seconds, so it was stopped." } });
  expect(Date.now() - ended).toBeLessThan(10_000);
  expect(await calls()).toContain("Target.disposeBrowserContext");
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(chrome)).toBe(false);
  expect(await lease()).toBeNull();
  expect(await fs.readdir(folder)).toEqual([]);
}, 60_000);

it("refuses before Chrome starts when no listed copy is on an allowed host, and stops at once on an aborted run", async () => {
  const browser = engine();
  const folder = await quarantine();
  expect(await browser.downloadPdf(["https://blocked.test/paper.pdf", "http://fixture.test/paper.pdf", "https://user@fixture.test/x.pdf", "https://login.fixture.test/x.pdf"], { quarantine: folder }))
    .toEqual({ kind: "none", reason: "No listed open copy is on an allowed research host." });
  expect(browser.state().kind).toBe("stopped");
  await expect(browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: folder, signal: AbortSignal.abort() })).rejects.toThrow(RUN_STOPPED);
  await expect(browser.downloadPdf(["https://fixture.test/paper.pdf"], { quarantine: root })).rejects.toThrow("outside the repository");
  expect(browser.state().kind).toBe("stopped");
}, 30_000);

it("opens no listed copy or PDF link that names an account or sign-out page by its path or parameters, and opens an ordinary query", async () => {
  const browser = engine();
  const folder = await quarantine();
  const listed = ["https://fixture.test/index.php?action=logout", "https://fixture.test/paper.pdf?route=account/logout", "https://fixture.test/account/paper.pdf", "https://fixture.test/index.php/r=signout"];
  expect(await browser.downloadPdf(listed, { quarantine: folder }))
    .toEqual({ kind: "none", reason: "Every listed open copy on an allowed host is an account, profile, settings or sign-out page, so none was opened." });
  expect(browser.state().kind).toBe("stopped");
  await behave({ check: { title: "Paper landing", pdf: "https://fixture.test/paper.pdf?r=signout" } });
  expect(await browser.downloadPdf([...listed, "https://fixture.test/landing?q=account+of+seizures"], { quarantine: folder }))
    .toEqual({ kind: "none", reason: "fixture.test showed a page with its PDF link on an account, profile, settings or sign-out page, so it was not opened." });
  expect((await sent()).filter((call) => call.method === "Page.navigate").map((call) => call.params.url)).toEqual(["https://fixture.test/landing?q=account+of+seizures"]);
}, 30_000);

