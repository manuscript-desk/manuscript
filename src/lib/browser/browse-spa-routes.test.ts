import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { afterAll, beforeAll, expect, it, onTestFinished } from "vitest";
import { appRoot } from "@/lib/app-root";
import { alive } from "./chrome-process.mjs";
import { chromeExecutable, createResearchBrowser, type BrowseResult, type ResearchBrowser } from "./engine";
import { OWN_ACCOUNT_PAGE, OWN_ACCOUNT_URL, type PageView } from "./page-view";
import { researchFixture, SPA_ANCHORS, SPA_DECODED_ANCHORS, SPA_DECODED_ROUTES, SPA_DOT_ROUTES, SPA_ROUTES } from "../../../scripts/research-fixture.mjs";

const root = path.join(appRoot(), "examples/minimal-thesis");
const site = "https://fixture.test";
let folder: string;
let browser: ResearchBrowser | undefined;
let fixture: Awaited<ReturnType<typeof researchFixture>> | undefined;
let pids: number[] = [];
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

const outcome = (result: BrowseResult) => `${result.kind === "refused" ? result.message : result.kind}${/Recovery|4821|Jane/.test(JSON.stringify(result)) ? " with the account page" : ""}`;
const each = async (hashes: string[], run: (hash: string, index: number) => Promise<BrowseResult>) => {
  const seen: Record<string, string> = {};
  for (const [index, hash] of hashes.entries()) seen[hash] = outcome(await run(hash, index));
  return seen;
};
const all = (hashes: string[], value: string) => Object.fromEntries(hashes.map((hash) => [hash, value]));

live("refuses a bare fragment route such as #logout or #!account/settings before it loads, while ordinary anchors open", async () => {
  const before = fixture!.requests.length;
  expect(await each(SPA_ROUTES, (hash) => open(`/browse/spa${hash}`))).toEqual(all(SPA_ROUTES, OWN_ACCOUNT_URL));
  expect(fixture!.requests.slice(before)).toEqual([]);
  expect(await each(SPA_ANCHORS, (hash) => open(`/browse/spa${hash}`))).toEqual(all(SPA_ANCHORS, "view"));
  expect(view(await open("/browse/spa#references")).text).toContain("Home view of the reader app.");
}, 120_000);

// With holdSameDocument the engine has not seen the in-page change, so only the page's own copy of the rule can refuse the view.
for (const held of [false, true]) {
  live(`refuses the view after a script sets a bare fragment route, and keeps it after an ordinary anchor, ${held ? "by the page's own check before the engine has seen the change" : "by the engine's check of the new address"}`, async () => {
    holdSameDocument = held;
    onTestFinished(() => { holdSameDocument = false; });
    expect(await each(SPA_ROUTES, async (hash, index) => browser!.click(ref(view(await open("/browse/spa")).buttons, `Route ${index + 1}`)))).toEqual(all(SPA_ROUTES, OWN_ACCOUNT_PAGE));
    let page = view(await open("/browse/spa"));
    expect(await each(SPA_ANCHORS, async (hash, index) => {
      const pressed = await browser!.click(ref(page.buttons, `Anchor ${index + 1}`));
      if (pressed.kind === "view") page = pressed.view;
      return pressed;
    })).toEqual(all(SPA_ANCHORS, "view"));
    expect(page.text).toContain("Home view of the reader app.");
  }, 180_000);
}

// The decoding reader app's routes, and its dot-segment routes on a page of their own with the same router, each with the escaped anchors.
for (const [app, routes, kind, example] of [
  ["/browse/spa-decode", SPA_DECODED_ROUTES, "a decoded fragment route", "#%21logout, #logout%20 or #logout%3Fx"],
  ["/browse/spa-dot", SPA_DOT_ROUTES, "a dot-segment fragment route", "#account/.., #logout/%2e%2e or #!/logout/../"],
] as const) {
  live(`refuses ${kind} such as ${example} before it loads, while escaped anchors open`, async () => {
    const before = fixture!.requests.length;
    expect(await each(routes, (hash) => open(`${app}${hash}`))).toEqual(all(routes, OWN_ACCOUNT_URL));
    expect(fixture!.requests.slice(before)).toEqual([]);
    expect(await each(SPA_DECODED_ANCHORS, (hash) => open(`${app}${hash}`))).toEqual(all(SPA_DECODED_ANCHORS, "view"));
  }, 120_000);

  for (const held of [false, true]) {
    live(`refuses the view after a script sets ${kind}, and keeps it after an escaped anchor, ${held ? "by the page's own check before the engine has seen the change" : "by the engine's check of the new address"}`, async () => {
      holdSameDocument = held;
      onTestFinished(() => { holdSameDocument = false; });
      expect(await each(routes, async (hash, index) => browser!.click(ref(view(await open(app)).buttons, `Route ${index + 1}`)))).toEqual(all(routes, OWN_ACCOUNT_PAGE));
      let page = view(await open(app));
      expect(await each(SPA_DECODED_ANCHORS, async (hash, index) => {
        const pressed = await browser!.click(ref(page.buttons, `Anchor ${index + 1}`));
        if (pressed.kind === "view") page = pressed.view;
        return pressed;
      })).toEqual(all(SPA_DECODED_ANCHORS, "view"));
      expect(page.text).toContain("Home view of the decoding reader app.");
    }, 180_000);
  }
}

// A page script can set a route of up to 2 MB, which the rule would take seconds to read, so a route that makes the address longer than the rule reads is refused unread.
for (const held of [false, true]) {
  live(`refuses the view after a script sets a fragment route of 2,000,000 characters, ${held ? "by the page's own check before the engine has seen the change" : "by the engine's check of the new address"}`, async () => {
    holdSameDocument = held;
    onTestFinished(() => { holdSameDocument = false; });
    const page = view(await open("/browse/spa-dot"));
    expect(await browser!.click(ref(page.buttons, "Long route"))).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
  }, 60_000);
}
