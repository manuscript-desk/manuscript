import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, type Readable, type Writable } from "node:stream";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { appRoot } from "@/lib/app-root";
import { alive } from "./chrome-process.mjs";
import { chromeExecutable, createResearchBrowser, NO_BROWSE_TAB, type BrowseResult, type ResearchBrowser } from "./engine";
import { OWN_ACCOUNT_LINK, OWN_ACCOUNT_PAGE, OWN_ACCOUNT_STOPPED, OWN_ACCOUNT_URL, ownAccountPage, type PageView } from "./page-view";
import { researchFixture } from "../../../scripts/research-fixture.mjs";

const root = path.join(appRoot(), "examples/minimal-thesis");
const site = "https://fixture.test";
let folder: string;
let browser: ResearchBrowser | undefined;
let fixture: Awaited<ReturnType<typeof researchFixture>> | undefined;
let pids: number[] = [];
let chrome: ChildProcess | undefined;
let holdSameDocument = false;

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
  browser = createResearchBrowser(root, { ...fixture.options, idleMs: 300_000, spawn: (command, args, options) => (chrome = holdable(spawn(command, args, options))) });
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
async function authorMouse(page: string) {
  const { send, close } = rawPipe(chrome!);
  const { targetInfos } = await send("Target.getTargets") as { targetInfos: { targetId: string; type: string; url: string }[] };
  const tab = targetInfos.find((target) => target.type === "page" && target.url === `${site}${page}`);
  if (!tab) { close(); throw new Error(`No browse tab on ${page}`); }
  const { sessionId } = await send("Target.attachToTarget", { targetId: tab.targetId, flatten: true }) as { sessionId: string };
  return {
    async click(id: string) {
      const { result } = await send("Runtime.evaluate", { expression: `JSON.stringify(document.getElementById(${JSON.stringify(id)}).getBoundingClientRect())`, returnByValue: true }, sessionId) as { result: { value: string } };
      const box = JSON.parse(result.value) as { x: number; y: number; width: number; height: number };
      const at = { x: box.x + box.width / 2, y: box.y + box.height / 2, button: "left", clickCount: 1 };
      await send("Input.dispatchMouseEvent", { type: "mousePressed", ...at }, sessionId);
      await send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at }, sessionId);
    },
    async close() { await send("Target.detachFromTarget", { sessionId }).catch(() => {}); close(); },
  };
}

live("stops a page script's navigation to a sign-out or account path before the request, and the fake sign-in stays", async () => {
  view(await open("/browse/set-cookie"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
  const before = fixture!.requests.length;
  const results: BrowseResult[] = [];
  let page = view(await open("/browse/out-button"));
  for (const label of ["Continue reading", "Next part", "Read on", "Go on"]) {
    results.push(await browser!.click(ref(page.buttons, label)));
    expect(results.at(-1), label).toMatchObject({ kind: "view", note: `Clicked ‘${label}’. ${OWN_ACCOUNT_STOPPED}`, view: { path: "/browse/out-button" } });
    page = view(results.at(-1)!);
  }
  const tampered = view(await open("/browse/out-tamper"));
  results.push(await browser!.click(ref(tampered.buttons, "Continue reading")));
  expect(results.at(-1)).toMatchObject({ kind: "view", note: `Clicked ‘Continue reading’. ${OWN_ACCOUNT_STOPPED}`, view: { path: "/browse/out-tamper" } });
  for (const timed of ["/browse/out-timer", "/browse/out-meta"]) {
    const opening = fixture!.requests.length;
    const waiting = view(await open(timed));
    expect(await reached(opening, "/browse/late-signal", 8000), timed).toBeDefined();
    const arming = fixture!.requests.length;
    fixture!.armLate();
    expect(await reached(arming, "/browse/out-tried", 8000), timed).toMatchObject({ query: "?stopped=true" });
    results.push(await browser!.click(ref(waiting.buttons, "Show more")));
    expect(results.at(-1), timed).toMatchObject({ kind: "view", note: `Clicked ‘Show more’. ${OWN_ACCOUNT_STOPPED}`, view: { path: timed, text: expect.stringContaining("More text.") } });
  }
  const search = view(await open("/browse/out-search"));
  results.push(await browser!.typeSearch(ref(search.searchFields, "Search the saved papers"), "photonic", true));
  expect(results.at(-1)).toMatchObject({ kind: "view", note: `Typed ‘photonic’ into ‘Search the saved papers’ and submitted the search. ${OWN_ACCOUNT_STOPPED}`, view: { path: "/browse/out-search" } });
  const paths = fixture!.requests.slice(before).map((request) => request.path);
  expect(paths.filter((path) => ownAccountPage(`${site}${path}`))).toEqual([]);
  expect(JSON.stringify(results)).not.toMatch(/logout|sign[-_]?out|my-account|Signed out|Goodbye|Jane|4821/i);
  view(await open("/browse/library-home"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
}, 120_000);

live("refuses a sign-out named by a query or a key=value path part before the request, stops a script's navigation to one, and drops the view when a redirect lands on one", async () => {
  view(await open("/browse/set-cookie"));
  const before = fixture!.requests.length;
  for (const page of ["/index.php?action=logout", "/index.php?route=account/logout", "/index.php?r=signout", "/index.php/r=signout"]) {
    expect(await open(page), page).toEqual({ kind: "refused", message: OWN_ACCOUNT_URL });
  }
  expect(fixture!.requests.slice(before)).toEqual([]);
  expect(await open("/browse/results?q=account+of+seizures")).toMatchObject({ kind: "view", view: { path: "/browse/results", text: expect.stringContaining("19 characters searched.") } });
  const page = view(await open("/browse/out-query"));
  const next = ref(page.links, "Read the next part");
  expect(await browser!.follow(next)).toEqual({ kind: "refused", message: OWN_ACCOUNT_LINK });
  expect(await browser!.click(next)).toEqual({ kind: "refused", message: OWN_ACCOUNT_LINK });
  const pressed = await browser!.click(ref(page.buttons, "Continue reading"));
  expect(pressed).toMatchObject({ kind: "view", note: `Clicked ‘Continue reading’. ${OWN_ACCOUNT_STOPPED}`, view: { path: "/browse/out-query" } });
  expect(fixture!.requests.slice(before).map((request) => request.path)).not.toContain("/index.php");
  view(await open("/browse/library-home"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
  const redirected = await open("/browse/bounce-query");
  expect(redirected).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
  expect(fixture!.requests.slice(before).filter((request) => request.path === "/index.php").map((request) => request.query)).toEqual(["?route=account/logout"]);
  view(await open("/browse/library-home"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: false });
  expect(JSON.stringify([pressed, redirected])).not.toMatch(/Signed out|Goodbye|Jane|4821/);
}, 90_000);

live("lets a page script navigate to an ordinary path, and counts no same-document change as stopped", async () => {
  for (const [label, path] of [["Read the article", "/browse/article"], ["EEG settings", "/article/settings-of-eeg"], ["Account of the trial", "/doi/10.1000/account-of"]]) {
    const page = view(await open("/browse/out-ordinary"));
    expect(await browser!.click(ref(page.buttons, label)), label).toMatchObject({ kind: "view", note: `Clicked ‘${label}’.`, view: { path } });
  }
  const before = fixture!.requests.length;
  const same = view(await open("/browse/out-same"));
  const hashed = await browser!.click(ref(same.buttons, "Jump to the notes"));
  expect(hashed).toMatchObject({ kind: "view", note: "Clicked ‘Jump to the notes’.", view: { path: "/browse/out-same" } });
  expect(await browser!.click(ref(view(hashed).buttons, "Show as signed out"))).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
  expect(fixture!.requests.slice(before).map((request) => request.path).filter((path) => path !== "/favicon.ico")).toEqual(["/browse/out-same"]);
}, 90_000);

live("refuses a view whose own address names a sign-out by its query before the engine has seen the in-page navigation", async () => {
  holdSameDocument = true;
  onTestFinished(() => { holdSameDocument = false; });
  const page = view(await open("/browse/out-same"));
  const hashed = await browser!.click(ref(page.buttons, "Jump to the notes"));
  expect(hashed).toMatchObject({ kind: "view", note: "Clicked ‘Jump to the notes’.", view: { path: "/browse/out-same" } });
  expect(await browser!.click(ref(view(hashed).buttons, "Show the last step"))).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
}, 60_000);

live("still sends the request when a redirect, a script during load or a page listener registered first takes the tab to a sign-out path, and shows nothing of that page", async () => {
  const results: BrowseResult[] = [];
  for (const [page, press] of [["/browse/bounce"], ["/browse/out-early"], ["/browse/out-first", "Continue reading"]]) {
    view(await open("/browse/set-cookie"));
    expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
    const before = fixture!.requests.length;
    results.push(press ? await browser!.click(ref(view(await open(page)).buttons, press)) : await open(page));
    expect(results.at(-1), page).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
    expect(await browser!.follow("1:l1"), page).toEqual({ kind: "refused", message: NO_BROWSE_TAB });
    expect(fixture!.requests.slice(before).map((request) => request.path), page).toContain("/logout");
    view(await open("/browse/library-home"));
    expect(fixture!.accounts.at(-1), page).toEqual({ cookie: false });
  }
  expect(JSON.stringify(results)).not.toMatch(/Signed out|Goodbye|Jane|4821/);
}, 90_000);

live("still sends the request when a history traversal, a service worker or a later page the engine never read takes the tab to a sign-out path, and shows nothing of that page", async () => {
  const results: BrowseResult[] = [];
  for (const [page, press] of [["/browse/out-back", "Next article"], ["/browse/out-worker"], ["/browse/out-hop"]]) {
    view(await open("/browse/set-cookie"));
    const before = fixture!.requests.length;
    let shown = view(await open(page));
    if (press) {
      results.push(await browser!.click(ref(shown.buttons, press)));
      expect(results.at(-1), page).toMatchObject({ kind: "view", note: `Clicked ‘${press}’.`, view: { path: "/browse/out-back-2" } });
      shown = view(results.at(-1)!);
    }
    expect(await reached(before, "/logout", 8000), page).toMatchObject({ method: "GET", cookie: true });
    results.push(await browser!.click(ref(shown.buttons, "Show more")));
    expect(results.at(-1), page).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
    view(await open("/browse/library-home"));
    expect(fixture!.accounts.at(-1), page).toEqual({ cookie: false });
  }
  expect(JSON.stringify(results)).not.toMatch(/Signed out|Goodbye|Jane|4821/);
}, 120_000);

live("lets the author's own clicks on a sign-in or sign-out link and a sign-in form reach the site, and still stops a page script in the author's click", async () => {
  const outcome: string[] = [];
  for (const [id, path, method] of [["author-login", "/login", "GET"], ["author-sso", "/Shibboleth.sso/Login", "GET"], ["author-submit", "/users/sign_in", "POST"],
    ["author-script", "/logout", "GET"], ["author-swap", "/logout", "GET"], ["author-logout", "/logout", "GET"]]) {
    view(await open("/browse/set-cookie"));
    expect(await open("/browse/author-sign-in"), id).toEqual({ kind: "sign-in" });
    const before = fixture!.requests.length;
    const mouse = await authorMouse("/browse/author-sign-in");
    try { await mouse.click(id); } finally { await mouse.close(); }
    const sent = await reached(before, path, 3000);
    outcome.push(`${id} ${sent ? `${sent.method} ${sent.cookie ? "with" : "without"} the cookie` : "stopped"}`);
    expect(sent?.method ?? method, id).toBe(method);
  }
  expect(outcome).toEqual(["author-login GET with the cookie", "author-sso GET with the cookie", "author-submit POST with the cookie", "author-script stopped",
    "author-swap GET with the cookie", "author-logout GET with the cookie"]);
  view(await open("/browse/library-home"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: false });
}, 120_000);
