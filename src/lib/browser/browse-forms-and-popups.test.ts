import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { afterAll, beforeAll, expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import { alive } from "./chrome-process.mjs";
import { chromeExecutable, createResearchBrowser, type BrowseResult, type ResearchBrowser } from "./engine";
import { formatPageView, type PageView } from "./page-view";
import { researchFixture } from "../../../scripts/research-fixture.mjs";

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

// A second CDP session on an engine's pipe, with the methods that the engine's own closed list refuses, standing for the author's hands.

// The author's own mouse on the browse tab.

// The author's first window: the page that Chrome opens at launch, in the profile's default context, which holds the saved sign-ins and which no browser context of the engine owns.


live("classifies search fields by the accept and refuse lists, without returning any input value", async () => {
  const accepted = view(await open("/browse/fields-accept"));
  expect(accepted.searchFields.map((field) => field.label)).toEqual(["accept search type", "accept searchbox role", "accept combobox role", "accept search form text", "accept search element", "accept prefilled search"]);
  expect(formatPageView(accepted)).not.toContain("prefilled-secret");
  const named = view(await open("/browse/fields-named"));
  expect(named.searchFields.map((field) => field.label)).toEqual(["accept named q", "accept named query", "accept named search", "accept named term",
    "accept ordinary words: passages, cardiology, telemetry, pinned notes"]);
  const refused = view(await open("/browse/fields-refuse"));
  expect(refused.searchFields).toEqual([]);
  expect(formatPageView(refused)).not.toContain("secret-hidden");
}, 60_000);

live("refuses a ref from an older epoch and a ref of the wrong kind", async () => {
  const first = view(await open("/browse/article"));
  const second = view(await open("/browse/article"));
  expect(second.epoch).toBeGreaterThan(first.epoch);
  const old = ref(first.buttons, "Show more");
  expect(await browser!.click(old)).toEqual({ kind: "refused", message: `Ref ${old} is from view ${first.epoch}, but the latest view is ${second.epoch}. Use a ref from view ${second.epoch}.` });
  expect(await browser!.follow(ref(second.buttons, "Show more"))).toMatchObject({ kind: "refused" });
  expect(await browser!.typeSearch(ref(second.links, "Read page two"), "photonic", false)).toMatchObject({ kind: "refused" });
  expect(await browser!.click(`${second.epoch}:b99`)).toEqual({ kind: "refused", message: `View ${second.epoch} has no ref ${second.epoch}:b99.` });
}, 60_000);

live("refuses a link that leaves the allowed hosts, a download and a PDF link, and a non-search form submit, without a request", async () => {
  const page = view(await open("/browse/article"));
  const before = fixture!.requests.length;
  expect(await browser!.follow(ref(page.links, "Off-list source"))).toEqual({ kind: "refused", message: "That link goes to blocked.test outside the allowed research hosts, so it was not opened." });
  expect(await browser!.click(ref(page.links, "Off-list source"))).toMatchObject({ kind: "refused", message: expect.stringContaining("blocked.test") });
  for (const label of ["Download the paper", "Paper as PDF"]) {
    expect(await browser!.follow(ref(page.links, label))).toEqual({ kind: "refused", message: "That link is a download. PDFs enter only through add_source." });
    expect(await browser!.click(ref(page.links, label))).toEqual({ kind: "refused", message: "That link is a download. PDFs enter only through add_source." });
  }
  expect(await browser!.click(ref(page.links, "Page two in a new tab"))).toMatchObject({ kind: "refused", message: expect.stringContaining("new tab") });
  expect(await browser!.click(ref(page.buttons, "Subscribe"))).toEqual({ kind: "refused", message: "That button submits a form that is not a search form, so it was not pressed." });
  expect(fixture!.requests.slice(before).filter((request) => request.path !== "/favicon.ico")).toEqual([]);
  expect(fixture!.deliveries()).toHaveLength(0);
}, 60_000);

live("refuses every press that would submit a form that is not a search form, including hidden-only forms, labels and nested controls", async () => {
  const page = view(await open("/browse/forms"));
  const before = fixture!.requests.length;
  const refusal = { kind: "refused", message: "That button submits a form that is not a search form, so it was not pressed." };
  expect(page.buttons.map((button) => button.label)).not.toContain("Log out now");
  for (const label of ["Add to basket", "Like this paper", "Vote by label", "Rate inside a button"]) expect(await browser!.click(ref(page.buttons, label)), label).toEqual(refusal);
  expect(await browser!.click(ref(page.links, "Link inside a form"))).toEqual({ kind: "refused", message: "That link sits in a form that is not a search form; use follow with the same ref to open it." });
  const remote = await browser!.click(ref(page.buttons, "Remote submit"));
  expect(remote).toMatchObject({ kind: "view", note: "Clicked ‘Remote submit’; the page tried to submit a form that is not a search form, and that was stopped.", view: { path: "/browse/forms" } });
  const clobbered = await browser!.click(ref(view(remote).buttons, "Clobbered submit"));
  expect(clobbered).toMatchObject({ kind: "view", note: "Clicked ‘Clobbered submit’; the page tried to submit a form that is not a search form, and that was stopped.", view: { path: "/browse/forms" } });
  expect(fixture!.requests.slice(before).filter((request) => request.method === "POST")).toEqual([]);
}, 60_000);

live("refuses to submit a search form that also holds a personal filter or a hidden personal field", async () => {
  const page = view(await open("/browse/filter-forms"));
  const before = fixture!.requests.length;
  for (const label of ["Search form one", "Search form two", "Search form three"]) {
    expect(await browser!.typeSearch(ref(page.searchFields, label), "photonic", true), label).toEqual({ kind: "refused", message: "That field sits in a form that is not a search form, so nothing was typed or submitted." });
  }
  expect(fixture!.requests.slice(before).map((request) => request.path)).not.toContain("/browse/results");
}, 60_000);

live("keeps a real search form with filters and ordinary words usable, and stops a non-search submit fired by typing", async () => {
  const page = view(await open("/browse/real-search"));
  expect(page.searchFields.map((field) => field.label)).toEqual(["Search all passages and cardiology papers", "Search and save"]);
  const found = await browser!.typeSearch(ref(page.searchFields, "Search all passages and cardiology papers"), "photonic", true);
  expect(found).toMatchObject({ kind: "view", view: { path: "/browse/results" } });
  expect(fixture!.requests.filter((request) => request.path === "/browse/results").at(-1)?.query).toBe("?q=photonic&from=2000&until=&token=t6");
  const again = view(await open("/browse/real-search"));
  const before = fixture!.requests.length;
  expect(await browser!.typeSearch(ref(again.searchFields, "Search and save"), "photonic", false)).toEqual({ kind: "refused", message: "The search tried to submit a form that is not a search form, so that was stopped." });
  expect(fixture!.requests.slice(before).filter((request) => request.method === "POST")).toEqual([]);
}, 60_000);

live("refuses a link or search form that would open a new tab through a base target, a form target or a button's formtarget", async () => {
  const based = view(await open("/browse/base-target"));
  const before = fixture!.requests.length;
  expect(await browser!.click(ref(based.links, "Read page two from a base target"))).toEqual({ kind: "refused", message: "That link opens a new tab; use follow with the same ref to open it in the browse tab." });
  const targeted = view(await open("/browse/form-target"));
  const tab = { kind: "refused", message: "That search opens a new tab, so it was not submitted." };
  expect(await browser!.typeSearch(ref(targeted.searchFields, "Search into a new tab"), "photonic", true)).toEqual(tab);
  expect(await browser!.typeSearch(ref(targeted.searchFields, "Search with a new-tab button"), "photonic", true)).toEqual(tab);
  expect(await browser!.click(ref(targeted.buttons, "Find in a new tab"))).toEqual({ kind: "refused", message: "That button opens a new tab, so it was not pressed." });
  expect(fixture!.requests.slice(before).map((request) => request.path)).not.toContain("/browse/results");
  const padded = view(await open("/browse/padded-targets"));
  for (const label of ["Empty target", "Padded self", "Self after a space"]) {
    expect(await browser!.click(ref(padded.links, label)), label).toEqual({ kind: "refused", message: "That link opens a new tab; use follow with the same ref to open it in the browse tab." });
  }
  expect(await browser!.typeSearch(ref(padded.searchFields, "Search with an empty target"), "photonic", true)).toEqual(tab);
  expect(await browser!.typeSearch(ref(padded.searchFields, "Search with an empty formtarget"), "photonic", true)).toEqual(tab);
  expect(await browser!.click(ref(padded.buttons, "Find with an empty formtarget"))).toEqual({ kind: "refused", message: "That button opens a new tab, so it was not pressed." });
  expect(fixture!.requests.slice(before).map((request) => request.path)).not.toContain("/browse/page-2");
  const here = view(await open("/browse/base-target"));
  expect(await browser!.click(ref(here.links, "Read page two here"))).toMatchObject({ kind: "view", view: { path: "/browse/page-2" } });
}, 60_000);

live("never submits a form that posts, even one marked as a search form", async () => {
  const page = view(await open("/browse/post-forms"));
  const before = fixture!.requests.length;
  const refusal = { kind: "refused", message: "That field sits in a form that is not a search form, so nothing was typed or submitted." };
  expect(await browser!.typeSearch(ref(page.searchFields, "Type the word to confirm"), "delete", true)).toEqual(refusal);
  expect(await browser!.typeSearch(ref(page.searchFields, "Search posted by its button"), "photonic", true)).toEqual(refusal);
  expect(await browser!.typeSearch(ref(page.searchFields, "Search by post"), "photonic", true)).toEqual(refusal);
  expect(await browser!.click(ref(page.buttons, "Find"))).toEqual({ kind: "refused", message: "That button submits a form that is not a search form, so it was not pressed." });
  expect(fixture!.requests.slice(before).filter((request) => request.method === "POST")).toEqual([]);
}, 60_000);

live("refuses a sign-in host before loading it, and a PDF link with a path parameter", async () => {
  const before = fixture!.requests.length;
  expect(await browser!.openPage("https://login.fixture.test/start")).toEqual({ kind: "refused", message: "login.fixture.test is a sign-in host; the author signs in later." });
  const page = view(await open("/browse/sign-in-link"));
  expect(await browser!.follow(ref(page.links, "Institutional access"))).toEqual({ kind: "refused", message: "That link goes to login.fixture.test, a sign-in host; the author signs in later." });
  expect(await browser!.click(ref(page.links, "Institutional access"))).toEqual({ kind: "refused", message: "That link goes to login.fixture.test, a sign-in host; the author signs in later." });
  expect(await browser!.follow(ref(page.links, "PDF with a session"))).toEqual({ kind: "refused", message: "That link is a download. PDFs enter only through add_source." });
  expect(fixture!.requests.slice(before).map((request) => request.path).filter((path) => path !== "/favicon.ico")).toEqual(["/browse/sign-in-link"]);
}, 60_000);

live("reads a page whose load event never fires, and says it was still loading", async () => {
  const started = Date.now();
  const result = await open("/browse/slow");
  expect(result).toMatchObject({ kind: "view", note: "The page was still loading, so the view may be incomplete.", view: { path: "/browse/slow" } });
  expect(view(result).text).toContain("The words arrive before the picture.");
  expect(Date.now() - started).toBeLessThan(30_000);
  const before = view(await open("/browse/to-slow"));
  expect(await browser!.click(ref(before.links, "Go slow"))).toMatchObject({ kind: "view", note: "Clicked ‘Go slow’. The page was still loading, so the view may be incomplete.", view: { path: "/browse/slow" } });
}, 120_000);

live("closes a tab the page opens when the profile allows pop-ups, and keeps the browse tab", async () => {
  const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-browse-popups-")));
  const open = await researchFixture(scratch, { popups: true });
  const loose = createResearchBrowser(root, { ...open.options, idleMs: 300_000 });
  try {
    const page = view(await loose.openPage(`${site}/browse/article`));
    const clicked = await loose.click(ref(page.buttons, "Open a window"));
    expect(clicked).toMatchObject({ kind: "view", note: "Clicked ‘Open a window’. The page opened 1 new tab during this step, and it was closed.", view: { path: "/browse/article" } });
    expect(open.requests.map((request) => request.path)).toContain("/browse/popup");
    const again = await loose.click(ref(view(clicked).buttons, "Show more"));
    expect(again).toMatchObject({ kind: "view", note: "Clicked ‘Show more’." });
  } finally {
    const owned = [loose.pid(), loose.watcherPid()].filter((pid): pid is number => pid !== undefined);
    await loose.close();
    await open.close();
    await fs.rm(scratch, { recursive: true, force: true });
    for (const pid of owned) expect(await alive(pid)).toBe(false);
  }
}, 90_000);

