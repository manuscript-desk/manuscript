import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { PassThrough, type Readable } from "node:stream";
import { afterAll, beforeAll, expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import { alive } from "./chrome-process.mjs";
import { chromeExecutable, createResearchBrowser, NO_BROWSE_TAB, type BrowseResult, type ResearchBrowser } from "./engine";
import { formatPageView, OWN_ACCOUNT_LINK, OWN_ACCOUNT_PAGE, OWN_ACCOUNT_STOPPED, OWN_ACCOUNT_URL, type PageView } from "./page-view";
import { JOINED_EMAILS, researchFixture } from "../../../scripts/research-fixture.mjs";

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


live("reads a page in the signed-out browse context: text, link, button and search refs bound to one epoch", async () => {
  const page = view(await open("/browse/article"));
  expect(page).toMatchObject({ host: "fixture.test", path: "/browse/article", title: "Photonic article" });
  expect(page.text).toContain("Around 50 million people worldwide have photonic.");
  expect(page.text).not.toContain("Home");
  expect(page.text).toContain("[email hidden]");
  expect(page.text).not.toContain("editors@example.org");
  expect(page.links.map((link) => link.label)).toEqual(expect.arrayContaining(["Read page two", "Off-list source", "Download the paper", "Paper as PDF", "Home"]));
  expect(page.links.find((link) => link.label === "Off-list source")?.host).toBe("blocked.test");
  expect(page.links.some((link) => link.label === "Jump to a section")).toBe(false);
  expect(page.buttons.map((button) => button.label)).toEqual(expect.arrayContaining(["Next page", "Show more", "Subscribe", "Search"]));
  expect(page.searchFields.map((field) => field.label)).toEqual(["Search the fixture"]);
  for (const item of [...page.links, ...page.buttons, ...page.searchFields]) expect(item.ref.startsWith(`${page.epoch}:`)).toBe(true);
  const text = formatPageView(page);
  expect(text.length).toBeLessThan(4000);
  expect(text).not.toMatch(/\?ref=|#frag|#section/);
}, 60_000);

live("caps the text and says it was cut", async () => {
  const page = view(await open("/browse/article"));
  expect(page.textCut).toBe(true);
  expect(page.text.length).toBeLessThanOrEqual(2400);
  expect(page.textTotal).toBeGreaterThan(4000);
  const text = formatPageView(page);
  expect(text).toContain(`Text (the first ${page.text.length} of ${page.textTotal} characters; the rest was cut):`);
  expect(text.length).toBeLessThan(4000);
}, 60_000);

live.each([
  ["/browse/library-access", "a password field"], ["/browse/hidden-secret-field", "a hidden password field"], ["/browse/otp", "a one-time-code field"],
  ["/browse/new-secret-field", "a new-password field"], ["/browse/sso-form", "a form posting to a sign-in host"], ["/browse/frame", "an iframe with a password field"],
  ["/browse/sign-in-frame", "a frame from a sign-in host"], ["/browse/shadow", "a shadow-root password field"],
])("returns no view for %s (%s)", async (page) => {
  expect(await open(page)).toEqual({ kind: "sign-in" });
}, 60_000);

live("refuses an act and the next view once a script adds a password field after load", async () => {
  const page = view(await open("/browse/late"));
  fixture!.armLate();
  await new Promise((resolve) => setTimeout(resolve, 500));
  expect(await browser!.click(ref(page.buttons, "Press me"))).toEqual({ kind: "sign-in" });
  expect(await browser!.follow(ref(page.links, "Read page two"))).toEqual({ kind: "refused", message: NO_BROWSE_TAB });
  const reveal = view(await open("/browse/reveal"));
  expect(await browser!.click(ref(reveal.buttons, "Sign in to read"))).toEqual({ kind: "sign-in" });
  expect(await browser!.click(ref(reveal.buttons, "Sign in to read"))).toEqual({ kind: "refused", message: NO_BROWSE_TAB });
}, 90_000);

live("redacts the signed-in account from a page that shows it only with a cookie, also in a menu with a sign-out word in German or an account-closing button, and where a joiner splits a word or an address or joins an affix to a name", async () => {
  const before = view(await open("/browse/library-home"));
  expect(before.text).toContain("Around 50 million people worldwide have photonic.");
  const signedIn = view(await open("/browse/set-cookie"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
  expect(signedIn.path).toBe("/browse/library-home");
  const shown = formatPageView(signedIn);
  expect(shown).toContain("Around 50 million people worldwide have photonic.");
  for (const secret of ["Jane", "Fixture", "jane.fixture", "example.ac.uk", "Signed in as", "Welcome", "Logged in as", "Greta", "Beispiel", "Rosa", "Probst", "Abmelden", "Remove account", "Hugo", "Joiner", "hugo.joiner", "ned in as", "Konto"]) {
    expect(shown, secret).not.toContain(secret);
  }
  expect(signedIn.buttons.map((button) => button.label)).not.toContain("R. Probst");
  expect(shown).toContain("Hi, [name hidden]");
  for (const secret of ["Борис", "Смирнов", "فاطمه"]) expect(shown.replace(/[\u200c\u200d]/gu, ""), secret).not.toContain(secret);
  for (const kept of ["Привет, [name hidden]у", "Привет, д[name hidden]", "[name hidden]ی عزیز، خوش آمدید", "نامه\u200cهای [name hidden]ها", "نام نر\u200cگس احمدیان"]) expect(shown).toContain(kept);
  for (const address of Object.values(JOINED_EMAILS)) for (const letter of address.match(/[\p{L}\p{M}]/gu)!) expect(shown, `${letter} of ${address}`).not.toContain(letter);
  expect(shown).toContain("Help desk: [email hidden]");
  expect(shown).toContain("Data requests: [email hidden]");
  const again = view(await open("/browse/library-home"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
  expect(formatPageView(again)).not.toContain("Jane");
}, 60_000);

live("prints from its own cookie-less context while the browse tab holds a session cookie", async () => {
  view(await open("/browse/set-cookie"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
  const file = await browser!.printPage(`${site}/account`, { quarantine: await fs.mkdtemp(path.join(folder, "quarantine-")) });
  expect((await fs.readFile(file)).subarray(0, 5).toString()).toBe("%PDF-");
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: false });
  view(await open("/browse/library-home"));
  expect(fixture!.accounts.at(-1)).toEqual({ cookie: true });
}, 60_000);

live("refuses the author's own account pages before they load, stops a click that would go to one, and drops the view when a redirect lands on one", async () => {
  const before = fixture!.requests.length;
  for (const page of ["/account/settings", "/Account;jsessionid=1/settings", "/%61ccount/settings", "//me", "/my-account", "/logout", "/sign-out",
    "/en-gb/account", "/user/settings", "/users/me", "/profile", "/my_account", "/logoff", "/signoff", "/settings/profile", "/browse/users/me%40example.org/library"]) {
    expect(await open(page), page).toEqual({ kind: "refused", message: OWN_ACCOUNT_URL });
  }
  expect(fixture!.requests.slice(before)).toEqual([]);
  for (const page of ["/article/settings-of-eeg", "/doi/10.1000/account-of", "/browse/my-story-of-photonic", "/me-cfs/users-guide"]) {
    expect(await open(page), page).toMatchObject({ kind: "view", view: { path: page } });
  }
  expect(fixture!.requests.slice(before).map((request) => request.path).filter((path) => path !== "/favicon.ico" && path !== "/control")).toEqual(
    ["/article/settings-of-eeg", "/doi/10.1000/account-of", "/browse/my-story-of-photonic", "/me-cfs/users-guide"]);
  const opened = fixture!.requests.length;
  const page = view(await open("/browse/account-link"));
  expect(page.links.map((link) => link.label)).not.toContain("Account settings");
  expect(await browser!.follow(ref(page.links, "Read on the second host"))).toEqual({ kind: "refused", message: OWN_ACCOUNT_LINK });
  expect(fixture!.requests.slice(opened).map((request) => request.path).filter((path) => path !== "/favicon.ico")).toEqual(["/browse/account-link"]);
  const pressed = fixture!.requests.length;
  const results = [await browser!.click(ref(page.buttons, "Continue"))];
  expect(results[0]).toMatchObject({ kind: "view", note: `Clicked ‘Continue’. ${OWN_ACCOUNT_STOPPED}`, view: { path: "/browse/account-link" } });
  expect(fixture!.requests.slice(pressed).map((request) => request.path)).not.toContain("/account/settings");
  expect(await browser!.follow(ref(view(results[0]).links, "Read on the second host"))).toEqual({ kind: "refused", message: OWN_ACCOUNT_LINK });
  results.push(await open("/browse/to-account"));
  expect(results[1]).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
  expect(await browser!.follow(ref(view(results[0]).links, "Read on the second host"))).toEqual({ kind: "refused", message: NO_BROWSE_TAB });
  expect(fixture!.requests.slice(pressed).map((request) => request.path)).toEqual(expect.arrayContaining(["/account/settings", "/browse/to-account"]));
  expect(JSON.stringify(results)).not.toMatch(/Recovery|4821|Jane|Fixture College/);
}, 60_000);

live("leaves a same-origin frame on an own-account address out of the view, and still shows an ordinary frame", async () => {
  expect(formatPageView(view(await open("/browse/framed-article")))).toContain("Framed figure caption about seizures.");
  for (const page of ["/browse/framed-account", "/browse/framed-twice", "/browse/framed-redirect"]) {
    const before = fixture!.requests.length;
    const shown = formatPageView(view(await open(page)));
    expect(shown, page).toContain("Article text about photonic.");
    expect(shown, page).not.toMatch(/Recovery|4821|7712|Jane|Fixture College|Your account|Institution/);
    expect(fixture!.requests.slice(before).map((request) => request.path), page).toContain("/account/settings");
  }
}, 60_000);

live("refuses a fragment route to an own-account page in a single-page app, before load and after an in-page change", async () => {
  expect(view(await open("/browse/spa")).text).toContain("Home view of the reader app.");
  expect(view(await open("/browse/spa#/article")).text).toContain("Article view about photonic.");
  const before = fixture!.requests.length;
  for (const page of ["/browse/spa#/account/settings", "/browse/spa#!/account", "/browse/spa#/x?action=logout"]) {
    expect(await open(page), page).toEqual({ kind: "refused", message: OWN_ACCOUNT_URL });
  }
  expect(fixture!.requests.slice(before)).toEqual([]);
  const home = view(await open("/browse/spa"));
  const pressed = await browser!.click(ref(home.buttons, "Open my settings"));
  expect(pressed).toEqual({ kind: "refused", message: OWN_ACCOUNT_PAGE });
  expect(JSON.stringify(pressed)).not.toMatch(/Recovery|4821|Jane/);
}, 60_000);

// Each fragment's outcome, so a failure names every fragment that got through, and whether its view showed the account page.
