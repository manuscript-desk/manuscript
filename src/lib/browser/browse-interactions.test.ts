import { execFileSync, spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { afterAll, beforeAll, expect, it, onTestFinished, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { alive } from "./chrome-process.mjs";
import { chromeExecutable, createResearchBrowser, type BrowseResult, type ResearchBrowser } from "./engine";
import { formatPageView, SIGN_IN_MESSAGE, type PageView } from "./page-view";
import { PROFILE_MARKER } from "./profile";
import { callResearchTool, newLane, STOPPED } from "../research/host";
import { researchTools } from "../research/host";
import { researchFixture, SEND_CHANNELS } from "../../../scripts/research-fixture.mjs";

const root = path.join(appRoot(), "examples/minimal-thesis");
const site = "https://fixture.test";
let folder: string;
let browser: ResearchBrowser | undefined;
let fixture: Awaited<ReturnType<typeof researchFixture>> | undefined;
let pids: number[] = [];
const holdSameDocument = false;

// While a test sets holdSameDocument, the engine's end of Chrome's pipe drops Page.navigatedWithinDocument, as when the engine has not seen that event yet.
function holdable(child: ChildProcess) {
  const real = child.stdio[4] as Readable;
  const held = new PassThrough();
  let buffer = Buffer.alloc(0);
  real.on("data", (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end; (end = buffer.indexOf(0)) >= 0;) {
      const message = buffer.subarray(0, end + 1);
      buffer = buffer.subarray(end + 1);
      if (!holdSameDocument || !message.includes('"method":"Page.navigatedWithinDocument"')) held.write(message);
    }
  });
  real.on("end", () => held.end());
  real.on("error", (error) => held.destroy(error));
  (child.stdio as unknown[])[4] = held;
  return child;
}

beforeAll(async () => {
  if (!chromeExecutable()) return;
  folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-browse-test-")));
  fixture = await researchFixture(folder, { popups: false });
  browser = createResearchBrowser(root, { ...fixture.options, idleMs: 300_000, spawn: (command, args, options) => holdable(spawn(command, args, options)) });
}, 60_000);
afterAll(async () => {
  pids = [browser?.pid(), browser?.watcherPid()].filter((pid): pid is number => pid !== undefined);
  await browser?.close();
  await fixture?.close();
  if (folder) await fs.rm(folder, { recursive: true, force: true });
  for (const pid of pids) expect(await alive(pid)).toBe(false);
}, 60_000);

const view = (result: BrowseResult): PageView => {
  if (result.kind !== "view") throw new Error(`Expected a view, got ${JSON.stringify(result)}`);
  return result.view;
};
const open = async (page: string) => browser!.openPage(`${site}${page}`);
const ref = (items: { ref: string; label: string }[], label: string) => {
  const found = items.find((item) => item.label === label);
  if (!found) throw new Error(`No ref labelled ${label} in ${JSON.stringify(items)}`);
  return found.ref;
};
const live = it.skipIf(!chromeExecutable());
const reached = async (since: number, path: string, wait: number) => {
  const sent = () => fixture!.requests.slice(since).find((request) => request.path === path);
  for (const end = Date.now() + wait; Date.now() < end && !sent();) await new Promise((resolve) => setTimeout(resolve, 100));
  return sent();
};

// A second CDP session on an engine's pipe, with the methods that the engine's own closed list refuses, standing for the author's hands.
function rawPipe(child: ChildProcess) {
  const [, , , input, output] = child.stdio as [unknown, unknown, unknown, Writable, Readable];
  let sequence = 900_000;
  let buffer = Buffer.alloc(0);
  const pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void }>();
  const events = new Set<(event: { method: string; sessionId?: string; params: Record<string, unknown> }) => void>();
  const receive = (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    for (let end; (end = buffer.indexOf(0)) >= 0;) {
      const data = JSON.parse(buffer.subarray(0, end).toString("utf8"));
      buffer = buffer.subarray(end + 1);
      if (data.method) { for (const listener of events) listener(data); continue; }
      const call = pending.get(data.id);
      if (!call) continue;
      pending.delete(data.id);
      if (data.error) call.reject(new Error(data.error.message)); else call.resolve(data.result);
    }
  };
  output.on("data", receive);
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = ++sequence;
    pending.set(id, { resolve, reject });
    input.write(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0");
  });
  const event = (method: string, sessionId: string, ms = 15_000) => new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => { events.delete(listener); reject(new Error(`No ${method} within ${ms} ms`)); }, ms);
    const listener = (data: { method: string; sessionId?: string }) => { if (data.method === method && data.sessionId === sessionId) { clearTimeout(timer); events.delete(listener); resolve(); } };
    events.add(listener);
  });
  return { send, event, close() { output.off("data", receive); } };
}

// The author's own mouse on the browse tab.

// The author's first window: the page that Chrome opens at launch, in the profile's default context, which holds the saved sign-ins and which no browser context of the engine owns.
async function firstWindow(child: ChildProcess) {
  const pipe = rawPipe(child);
  const { browserContextIds } = await pipe.send("Target.getBrowserContexts") as { browserContextIds: string[] };
  const { targetInfos } = await pipe.send("Target.getTargets") as { targetInfos: { targetId: string; type: string; browserContextId?: string }[] };
  const first = targetInfos.find((target) => target.type === "page" && !browserContextIds.includes(target.browserContextId ?? ""));
  if (!first) { pipe.close(); throw new Error(`No first window in ${JSON.stringify(targetInfos)}`); }
  const { sessionId } = await pipe.send("Target.attachToTarget", { targetId: first.targetId, flatten: true }) as { sessionId: string };
  await pipe.send("Page.enable", {}, sessionId);
  return {
    async load(url: string) {
      const loaded = pipe.event("Page.loadEventFired", sessionId);
      await pipe.send("Page.navigate", { url }, sessionId);
      await loaded;
    },
    async run(expression: string) { await pipe.send("Runtime.evaluate", { expression }, sessionId); },
    async close() { await pipe.send("Target.detachFromTarget", { sessionId }).catch(() => {}); pipe.close(); },
  };
}


const CHANGED_LINK = "That link changed since the view, so it was not used. Ask for a fresh view with open_page.";

live("follows and clicks a link of 4,097 or 8,193 characters, leaves a link longer than 16,384 characters out of the view, and refuses a link that grew past that since the view", async () => {
  const page = view(await open("/browse/long-links"));
  expect(page.links.map((link) => link.label)).toEqual(["Link of 4097", "Link of 8193", "Link of 16384", "Link that grows"]);
  expect(view(await browser!.follow(ref(page.links, "Link of 4097")))).toMatchObject({ path: "/browse/article" });
  const again = view(await open("/browse/long-links"));
  expect(view(await browser!.click(ref(again.links, "Link of 4097")))).toMatchObject({ path: "/browse/article" });
  const third = view(await open("/browse/long-links"));
  expect(view(await browser!.follow(ref(third.links, "Link of 8193")))).toMatchObject({ path: "/browse/article" });
  const fourth = view(await open("/browse/long-links"));
  expect(view(await browser!.click(ref(fourth.links, "Link of 8193")))).toMatchObject({ path: "/browse/article" });
  const grown = view(await open("/browse/long-links"));
  const arming = fixture!.requests.length;
  fixture!.armLate();
  expect(await reached(arming, "/browse/grown", 8000)).toBeDefined();
  expect(await browser!.follow(ref(grown.links, "Link that grows"))).toEqual({ kind: "refused", message: CHANGED_LINK });
  expect(await browser!.click(ref(grown.links, "Link that grows"))).toEqual({ kind: "refused", message: CHANGED_LINK });
}, 90_000);

live("refuses a link whose address changed to a sign-out or script address since the view, lists no script or mail link, and refuses a plain http link", async () => {
  const before = fixture!.requests.length;
  for (const act of ["follow", "click"] as const) {
    const page = view(await open("/browse/link-kinds"));
    expect(page.links.map((link) => link.label)).toEqual(["Read page two", "Read the notes", "Plain article"]);
    expect(await browser![act](ref(page.links, "Plain article")), act).toEqual({ kind: "refused", message: "That link is not https, so it was not opened." });
    const arming = fixture!.requests.length;
    fixture!.armLate();
    expect(await reached(arming, "/browse/swapped", 8000), act).toBeDefined();
    for (const label of ["Read page two", "Read the notes"]) expect(await browser![act](ref(page.links, label)), `${act} ${label}`).toEqual({ kind: "refused", message: CHANGED_LINK });
  }
  expect(fixture!.requests.slice(before).map((request) => request.path).filter((path) => ["/logout", "/browse/article", "/browse/page-2"].includes(path))).toEqual([]);
}, 60_000);

live("follows and clicks inside the browse tab, opens no new tab, and reads a redirect off the list as refused", async () => {
  let page = view(await open("/browse/article"));
  const followed = await browser!.follow(ref(page.links, "Read page two"));
  expect(followed).toMatchObject({ kind: "view", note: "Followed ‘Read page two’.", view: { path: "/browse/page-2", title: "Page two" } });
  page = view(await open("/browse/article"));
  const more = await browser!.click(ref(page.buttons, "Show more"));
  expect(view(more).text).toContain("More text appeared after the click.");
  page = view(more);
  const next = await browser!.click(ref(page.buttons, "Next page"));
  expect(next).toMatchObject({ kind: "view", note: "Clicked ‘Next page’.", view: { path: "/browse/page-2" } });
  page = view(await open("/browse/article"));
  const before = fixture!.requests.length;
  expect(view(await browser!.click(ref(page.buttons, "Open a window"))).path).toBe("/browse/article");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(fixture!.requests.slice(before).map((request) => request.path)).not.toContain("/browse/popup");
  expect(await open("/browse/redirect-out")).toEqual({ kind: "refused", message: "The page went to blocked.test outside the allowed research hosts, so the wall refused it." });
  expect(fixture!.deliveries()).toHaveLength(0);
}, 90_000);

live("types into a search field, submits a search form and a formless search box, and opens no popup from typing", async () => {
  let page = view(await open("/browse/article"));
  const searched = await browser!.typeSearch(ref(page.searchFields, "Search the fixture"), "photonic incidence low income", true);
  expect(searched).toMatchObject({ kind: "view", view: { path: "/browse/results" } });
  expect(view(searched).text).toContain("29 characters searched.");
  expect(fixture!.requests.filter((request) => request.path === "/browse/results").at(-1)?.query).toBe("?q=photonic+incidence+low+income");
  expect(formatPageView(view(searched))).not.toContain("?q=");
  page = view(await open("/browse/spa-search"));
  expect(view(await browser!.typeSearch(ref(page.searchFields, "Search the app"), "seizure", true)).text).toContain("Result for seizure");
  page = view(await open("/browse/popup-search"));
  const before = fixture!.requests.length;
  view(await browser!.typeSearch(ref(page.searchFields, "Search with a popup"), "open", false));
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(fixture!.requests.slice(before).map((request) => request.path)).not.toContain("/browse/popup-input");
  page = view(await open("/browse/mixed-form"));
  expect(await browser!.typeSearch(ref(page.searchFields, "Search inside a mixed form"), "photonic", true)).toEqual({ kind: "refused", message: "That field sits in a form that is not a search form, so nothing was typed or submitted." });
  expect(await browser!.typeSearch(ref(page.searchFields, "Search inside a mixed form"), "x".repeat(201), false)).toMatchObject({ kind: "refused", message: expect.stringContaining("200") });
}, 90_000);

live("reads open shadow roots and slotted text", async () => {
  const page = view(await open("/browse/shadow-text"));
  expect(page.text).toContain("Shadow words about photonic.");
  expect(page.text).toContain("Slotted words about seizures.");
  expect(page.links.map((link) => link.label)).toContain("Shadow link");
}, 60_000);

live("drives the real browse host tools through the guard and the public factory", async () => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", fixture!.options.env.MANUSCRIPT_WEB_HOSTS);
  onTestFinished(() => { vi.unstubAllEnvs(); });
  const stop = new AbortController();
  const ctx = { root, runId: "browse-test", signal: stop.signal, images: false };
  const tools = new Map(researchTools({ browser }).map((tool) => [tool.name, tool]));
  const call = (name: string, input: unknown) => callResearchTool({ tools: [...tools.values()], ctx, onWrite: () => {}, lane: newLane(), running: new Set() }, name, input);
  const textOf = (outcome: { content: readonly { type: string; text?: string }[] }) => outcome.content.map((part) => part.text ?? "").join("");
  const opened = await call("mcp__research__open_page", { url: `${site}/browse/article` });
  expect(opened.status).toBe("ok");
  expect(textOf(opened)).toMatch(/^View \d+ of fixture\.test\/browse\/article/);
  expect(textOf(opened).length).toBeLessThan(4000);
  const linkRef = /\[(\d+:l\d+)\] Read page two \(fixture\.test\)/.exec(textOf(opened))![1];
  expect(textOf(await call("mcp__research__follow", { ref: linkRef }))).toContain("Followed ‘Read page two’.");
  expect(await call("mcp__research__click", { ref: linkRef })).toMatchObject({ status: "failed" });
  const search = await call("mcp__research__open_page", { url: `${site}/browse/article` });
  const fieldRef = /\[(\d+:s\d+)\] Search the fixture/.exec(textOf(search))![1];
  expect(textOf(await call("mcp__research__type_search", { ref: fieldRef, text: "photonic", submit: true }))).toContain("Typed ‘photonic’ into ‘Search the fixture’ and submitted the search.");
  expect(await call("mcp__research__open_page", { url: `${site}/browse/library-access` })).toEqual({ status: "ok", content: [{ type: "text", text: SIGN_IN_MESSAGE }] });
  expect(await call("mcp__research__open_page", { url: "https://blocked.test/x" })).toMatchObject({ status: "refused", content: [{ text: expect.stringContaining("not an allowed research host") }] });
  expect(await call("mcp__research__open_page", { url: `${site}/browse/article?q=${"x".repeat(201)}` })).toMatchObject({ status: "refused", content: [{ text: expect.stringContaining("200") }] });
  stop.abort();
  expect(await call("mcp__research__open_page", { url: `${site}/browse/article` })).toEqual({ status: "failed", content: [{ type: "text", text: STOPPED }] });
}, 90_000);

live("runs the fake sign-in pages with a scratch profile in its own temporary folder and stops Chrome by pid", async () => {
  const own = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-browse-sign-in-")));
  const signIn = await researchFixture(own, { popups: false });
  const scratch = createResearchBrowser(root, { ...signIn.options, idleMs: 300_000 });
  let pid: number | undefined, watcher: number | undefined;
  try {
    expect(await scratch.openPage(`${site}/browse/library-access`)).toEqual({ kind: "sign-in" });
    expect(await scratch.openPage(`${site}/browse/frame`)).toEqual({ kind: "sign-in" });
    expect(await scratch.openPage("https://login.fixture.test/start")).toEqual({ kind: "refused", message: "login.fixture.test is a sign-in host; the author signs in later." });
    pid = scratch.pid(); watcher = scratch.watcherPid();
    expect(pid).toBeTypeOf("number"); expect(watcher).toBeTypeOf("number");
    const profile = signIn.options.env.MANUSCRIPT_RESEARCH_PROFILE;
    expect(path.dirname(profile)).toBe(own);
    expect((await fs.lstat(path.join(profile, PROFILE_MARKER))).isFile()).toBe(true);
    const command = execFileSync("ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" });
    expect(command).toContain(`--user-data-dir=${profile} `);
    expect(command).toContain(" --use-mock-keychain ");
    expect(signIn.requests.filter((request) => request.method === "POST")).toEqual([]);
  } finally {
    await scratch.close();
    await signIn.close();
    await fs.rm(own, { recursive: true, force: true });
  }
  for (const owned of [pid, watcher]) expect(await alive(owned!)).toBe(false);
}, 90_000);

// The signed-out browse context, measured on an engine of its own whose browse tab never held the fake sign-in, with pop-ups allowed by the profile and second.test as a second read host.
// The author signs in to the fixture in the first window, which is in the profile's default context, and each channel's request from the browse tab must reach the fixture without that sign-in while the first window still sends it.
let signedOut: { folder: string; fixture: Awaited<ReturnType<typeof researchFixture>>; browser: ResearchBrowser; chrome: () => ChildProcess } | undefined;
async function signedOutEngine() {
  if (signedOut) return signedOut;
  const own = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-browse-signed-out-")));
  const served = await researchFixture(own, { popups: true });
  let child: ChildProcess | undefined;
  const engine = createResearchBrowser(root, {
    ...served.options, env: { ...served.options.env, MANUSCRIPT_WEB_HOSTS: `${served.options.env.MANUSCRIPT_WEB_HOSTS},second.test` }, idleMs: 300_000,
    spawn: (command, args, options) => (child = spawn(command, args, options)),
  });
  signedOut = { folder: own, fixture: served, browser: engine, chrome: () => child! };
  return signedOut;
}
afterAll(async () => {
  if (!signedOut) return;
  const owned = [signedOut.browser.pid(), signedOut.browser.watcherPid()].filter((pid): pid is number => pid !== undefined);
  await signedOut.browser.close();
  await signedOut.fixture.close();
  await fs.rm(signedOut.folder, { recursive: true, force: true });
  for (const pid of owned) expect(await alive(pid)).toBe(false);
}, 60_000);
const sentTo = async (served: Awaited<ReturnType<typeof researchFixture>>, since: number, path: string, wait = 8000) => {
  const sent = () => served.requests.slice(since).find((request) => request.path === path);
  for (const end = Date.now() + wait; Date.now() < end && !sent();) await new Promise((resolve) => setTimeout(resolve, 100));
  return sent();
};
// Chrome fetches the first window's favicon after that window loads, sometimes after the next browse step has begun, so a favicon request is not counted as the browse tab's.
const signedIn = (request: { path: string; cookie: boolean }) => request.cookie && request.path !== "/favicon.ico";
// The author signs in to fixture.test, and to second.test with a cookie that a cross-site frame may send, in the first window.
async function signInFirstWindow(engine: NonNullable<typeof signedOut>) {
  if (engine.browser.pid() === undefined) view(await engine.browser.openPage(`${site}/browse/page-2`));
  const author = await firstWindow(engine.chrome());
  await author.load(`${site}/browse/set-cookie`);
  await author.load("https://second.test/browse/set-cookie-none");
  return author;
}

live("signed-out browse tab: keeps the saved sign-in of the first window out of it, so the account page loads signed out there and signed in in the first window", async () => {
  const engine = await signedOutEngine();
  const author = await signInFirstWindow(engine);
  try {
    expect(engine.fixture.accounts.at(-1)).toEqual({ cookie: true });
    const before = engine.fixture.requests.length;
    const page = view(await engine.browser.openPage(`${site}/browse/library-home`));
    expect(engine.fixture.accounts.at(-1)).toEqual({ cookie: false });
    expect(formatPageView(page)).not.toMatch(/Jane|Signed in as/);
    expect(page.links.map((link) => link.label)).toContain("Sign in");
    expect(engine.fixture.requests.slice(before).filter(signedIn)).toEqual([]);
    await author.load(`${site}/browse/library-home`);
    expect(engine.fixture.accounts.at(-1)).toEqual({ cookie: true });
  } finally { await author.close(); }
}, 90_000);

for (const channel of SEND_CHANNELS) {
  live(`signed-out channel ${channel}: the request from the browse tab carries no saved sign-in, while the author's first window still sends it`, async () => {
    const engine = await signedOutEngine();
    const author = await signInFirstWindow(engine);
    const sent = `/browse/sent/${channel}`;
    try {
      const before = engine.fixture.requests.length;
      const page = view(await engine.browser.openPage(`${site}/browse/send/${channel}`));
      const pressed = await engine.browser.click(ref(page.buttons, "Save to library"));
      expect(pressed.kind, JSON.stringify(pressed)).toBe("view");
      expect(await sentTo(engine.fixture, before, sent), channel).toMatchObject({ cookie: false });
      await new Promise((resolve) => setTimeout(resolve, 500));
      expect(engine.fixture.requests.slice(before).filter(signedIn), channel).toEqual([]);
      const control = engine.fixture.requests.length;
      await author.load(`${site}/browse/send/${channel}`);
      await author.run(`document.getElementById("send").click()`);
      expect(await sentTo(engine.fixture, control, sent), channel).toMatchObject({ cookie: true });
    } finally { await author.close(); }
  }, 90_000);
}

live("signed-out channel get-search-form: the allowed GET search form still works with type_search and sends no saved sign-in, while the author's first window still sends it", async () => {
  const engine = await signedOutEngine();
  const author = await signInFirstWindow(engine);
  try {
    const before = engine.fixture.requests.length;
    const page = view(await engine.browser.openPage(`${site}/browse/article`));
    const found = await engine.browser.typeSearch(ref(page.searchFields, "Search the fixture"), "photonic", true);
    expect(found).toMatchObject({ kind: "view", view: { path: "/browse/results", text: expect.stringContaining("8 characters searched.") } });
    expect(engine.fixture.requests.slice(before).find((request) => request.path === "/browse/results")).toMatchObject({ method: "GET", query: "?q=photonic", cookie: false });
    const control = engine.fixture.requests.length;
    await author.load(`${site}/browse/results?q=photonic`);
    expect(await sentTo(engine.fixture, control, "/browse/results")).toMatchObject({ method: "GET", query: "?q=photonic", cookie: true });
  } finally { await author.close(); }
}, 90_000);

live("reads a page that loads its results by a fetch POST in the signed-out browse tab, while the author's first window still sends its sign-in", async () => {
  const engine = await signedOutEngine();
  const author = await signInFirstWindow(engine);
  try {
    const before = engine.fixture.requests.length;
    const page = view(await engine.browser.openPage(`${site}/browse/post-results`));
    expect(page.text).toContain("Photonic incidence in low-income countries, loaded by POST");
    expect(await sentTo(engine.fixture, before, "/browse/search-api")).toMatchObject({ method: "POST", cookie: false });
    const control = engine.fixture.requests.length;
    await author.load(`${site}/browse/post-results`);
    expect(await sentTo(engine.fixture, control, "/browse/search-api")).toMatchObject({ method: "POST", cookie: true });
  } finally { await author.close(); }
}, 90_000);
