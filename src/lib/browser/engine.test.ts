import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { promisify } from "node:util";
import { afterAll, afterEach, beforeEach, expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import { alive, processStart } from "./chrome-process.mjs";
import { chromeArgs, chromeExecutable, createResearchBrowser, type ResearchBrowser, type SpawnChrome } from "./engine";
import { clearStaleLease, PID_FILE } from "./lifecycle";
import { PASSWORD_STORE, researchProfileDir } from "./profile";
import { extractPdfText } from "../research/pdf-jail";
import { recordedPids, running, stopPids } from "../../../scripts/lifecycle-pids.mjs";
import { researchFixture } from "../../../scripts/research-fixture.mjs";

const root = path.join(appRoot(), "examples/minimal-thesis");
let folder: string;
let browser: ResearchBrowser | undefined;
let fixture: Awaited<ReturnType<typeof researchFixture>> | undefined;
beforeEach(async () => { folder = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-engine-test-"))); });
// A close waits up to 10 s for Chrome's own exit and then signals it, which can outlast vitest's 10 s hook limit on a loaded machine.
afterEach(async () => { await browser?.close(); await fixture?.close(); await fs.rm(folder, { recursive: true, force: true }); browser = undefined; fixture = undefined; }, 30_000);
const print = async (url: string) => browser!.printPage(url, { quarantine: await fs.mkdtemp(path.join(folder, "quarantine-")) });
const proofPids = new Set<number>();
let stoppedByTest: number[] = [];
// A leak fails the file, and the leaked processes are still stopped by PID.
afterAll(async () => {
  const left = [...proofPids].filter(running);
  await stopPids(left);
  expect(left, "processes that a lifecycle proof started still ran after its cleanup").toEqual([]);
}, 30_000);
// The proof records every server, Chrome and parent watch it starts, so they are stopped by PID also when the proof fails or is killed before its own cleanup.
// Its execFile limit ends a hung proof before vitest's limit, so this cleanup runs inside the test.
async function lifecycleProof(env: Record<string, string> = {}) {
  const file = path.join(folder, "lifecycle-pids");
  try {
    return await promisify(execFile)(process.execPath, [path.join(appRoot(), "scripts/check-research-lifecycle.mjs")], { timeout: 140_000, env: { ...process.env, ...env, RESEARCH_LIFECYCLE_PIDS: file } });
  } finally {
    const open = await recordedPids(file);
    for (const pid of open) proofPids.add(pid);
    stoppedByTest = open.filter(running);
    if (stoppedByTest.length > 0) console.log(`measured: the lifecycle proof left ${stoppedByTest.join(", ")} running, stopped now by PID`);
    await stopPids(stoppedByTest);
  }
}

it("uses the measured flags and opens no window in a headless instance", () => {
  const flags = chromeArgs("/tmp/profile", 12345, { MANUSCRIPT_RESEARCH_HEADLESS: "1" });
  for (const flag of ["--remote-debugging-pipe", "--user-data-dir=/tmp/profile", "--proxy-server=http://127.0.0.1:12345", "--proxy-bypass-list=<-loopback>", "--webrtc-ip-handling-policy=disable_non_proxied_udp", "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-extensions", "--no-first-run", "--no-default-browser-check", "--window-size=1280,800", "--hide-crash-restore-bubble", "--headless=new"]) expect(flags).toContain(flag);
  expect(chromeArgs("/tmp/profile", 12345, { MANUSCRIPT_RESEARCH_HEADLESS: "0" })).toContain("--hide-crash-restore-bubble");
  for (const env of [{}, { MANUSCRIPT_RESEARCH_HEADLESS: "0" }, { MANUSCRIPT_RESEARCH_HEADLESS: "1" }]) {
    const args = chromeArgs("/tmp/profile", 12345, env);
    expect(args.slice(-2)).toEqual(["--restore-last-session", "about:blank"]);
  }
  expect(flags.some((flag) => flag.includes("--remote-debugging-port") || flag.includes("--force-webrtc"))).toBe(false);
  expect(chromeArgs("/tmp/profile", 12345, {})).not.toContain("--headless=new");
  expect(() => chromeArgs("/tmp/profile", 12345, { MANUSCRIPT_RESEARCH_HEADLESS: "true" })).toThrow("0 or 1");
});

// Measured in the author proof on 6a93504: after a pipe-close stop, the research profile's `Default/Preferences` held `profile.exit_type` "Crashed".
it("hides the crash-restore window and keeps the login Keychain away together in the author's headed Chrome on the default research profile", () => {
  const profile = path.join(os.homedir(), "Library/Application Support/Manuscript/research-browser");
  for (const env of [{}, { MANUSCRIPT_RESEARCH_HEADLESS: "0" }]) {
    const flags = chromeArgs(profile, 12345, env);
    expect(flags).toContain(`--user-data-dir=${profile}`);
    expect(flags).not.toContain("--headless=new");
    for (const flag of ["--hide-crash-restore-bubble", "--use-mock-keychain"]) {
      expect(flags, flag).toContain(flag);
      expect(flags.indexOf(flag), flag).toBeLessThan(flags.indexOf("about:blank"));
    }
  }
});

it("pins every research Chrome to the Default profile, the only one whose saving the engine turns off", () => {
  for (const env of [{}, { MANUSCRIPT_RESEARCH_HEADLESS: "0" }, { MANUSCRIPT_RESEARCH_HEADLESS: "1" }]) {
    const flags = chromeArgs("/tmp/research-profile", 12345, env);
    expect(flags.filter((flag) => flag.startsWith("--profile-directory"))).toEqual(["--profile-directory=Default"]);
    expect(flags.indexOf("--profile-directory=Default")).toBeLessThan(flags.indexOf("about:blank"));
  }
});

it("keeps every research Chrome, the default profile's included, off the login Keychain", () => {
  const named = "/tmp/research-profile";
  const fallback = path.join(os.homedir(), "Library/Application Support/Manuscript/research-browser");
  for (const profile of [named, fallback]) {
    for (const env of [{}, { MANUSCRIPT_RESEARCH_HEADLESS: "0" }, { MANUSCRIPT_RESEARCH_HEADLESS: "1" }]) {
      const flags = chromeArgs(profile, 12345, env);
      expect(flags, profile).toContain("--use-mock-keychain");
      expect(flags.indexOf("--use-mock-keychain"), profile).toBeLessThan(flags.indexOf("about:blank"));
      expect(flags).toContain(`--user-data-dir=${profile}`);
    }
  }
});

it.skipIf(!chromeExecutable())("prints behind the wall, serialises prints, refuses a redirect and closes at idle", async () => {
  fixture = await researchFixture(folder);
  browser = createResearchBrowser(root, { ...fixture.options, idleMs: 100 });
  const files = await Promise.all([print("https://fixture.test/"), print("https://fixture.test/")]);
  for (const file of files) expect((await fs.readFile(file)).subarray(0, 5).toString()).toBe("%PDF-");
  const pid = browser.pid()!, watcher = browser.watcherPid()!;
  expect(await alive(pid)).toBe(true); expect(fixture.control()).toBeGreaterThan(0);
  expect(await fs.readdir(fixture.options.env.MANUSCRIPT_RESEARCH_PROFILE)).not.toContain("DevToolsActivePort");
  await expect(print("https://fixture.test/redirect")).rejects.toHaveProperty("message", "The research browser could not load the page.");
  expect(fixture.deliveries()).toHaveLength(0);
  await expect.poll(() => browser!.state().kind, { timeout: 30_000 }).toBe("stopped");
  expect(await alive(pid)).toBe(false); expect(await alive(watcher)).toBe(false);
}, 120_000);

it.skipIf(!chromeExecutable())("prints every page from a fresh cookie-less context and refuses sign-in pages", async () => {
  fixture = await researchFixture(folder);
  browser = createResearchBrowser(root, { ...fixture.options, idleMs: 120_000 });
  const files = [await print("https://fixture.test/account"), await print("https://fixture.test/account")];
  expect(fixture.accounts).toEqual([{ cookie: false }, { cookie: false }]);
  for (const [page, reason] of [["/signed-in", "signed-in account"], ["/login", "password"], ["/otp", "one-time-code"], ["/username", "sign-in form"],
    ["/sso-form", "sign-in form"], ["/shadow", "password"], ["/frame", "password"]] as const) {
    await expect(print(`https://fixture.test${page}`), page).rejects.toThrow(reason);
  }
  files.push(await print("https://fixture.test/public"));
  const profile = fixture.options.env.MANUSCRIPT_RESEARCH_PROFILE;
  expect(path.dirname(profile)).toBe(folder);
  const pid = browser.pid()!, watcher = browser.watcherPid()!;
  await browser.close();
  browser = undefined;
  expect(await alive(pid)).toBe(false); expect(await alive(watcher)).toBe(false);
  if (process.platform === "darwin") {
    for (const file of files) {
      const output = await fs.mkdtemp(path.join(folder, "text-"));
      const text = (await extractPdfText(root, file, output)).pages.join(" ");
      expect(text).toContain("Around 50 million people worldwide have photonic");
      expect(text).not.toContain("Test Person");
    }
  }
}, 180_000);

async function filesHolding(top: string, marker: string): Promise<string[]> {
  const found: string[] = [];
  for (const entry of await fs.readdir(top, { recursive: true, withFileTypes: true })) {
    const file = path.join(entry.parentPath, entry.name);
    if (entry.name.includes(marker) || (entry.isFile() && (await fs.readFile(file)).includes(marker))) found.push(path.relative(top, file));
  }
  return found;
}

it.skipIf(!chromeExecutable())("refuses an attachment and a direct PDF, prints a page that starts a download, and no download lands in the test folder or its profile", async () => {
  fixture = await researchFixture(folder);
  browser = createResearchBrowser(root, { ...fixture.options, idleMs: 120_000 });
  for (const page of ["/download-attachment", "/download-pdf"]) {
    await expect(print(`https://fixture.test${page}`), page).rejects.toHaveProperty("message", "The research browser could not load the page.");
  }
  expect((await fs.readFile(await print("https://fixture.test/download-from-page"))).subarray(0, 5).toString()).toBe("%PDF-");
  expect(fixture.downloads()).toBe(3);
  await browser.close();
  browser = undefined;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(await fs.readdir(fixture.downloadFolder).catch(() => [])).toEqual([]);
  expect(await filesHolding(folder, fixture.downloadMarker)).toEqual([]);
}, 120_000);

it.skipIf(!chromeExecutable())("re-reads the host policy between prints, so the proxy and the URL check agree", async () => {
  fixture = await researchFixture(folder);
  const env = { ...fixture.options.env, MANUSCRIPT_WEB_HOSTS: "fixture.test" };
  browser = createResearchBrowser(root, { ...fixture.options, env, idleMs: 120_000 });
  await print("https://fixture.test/");
  await expect(print("https://second.test/")).rejects.toThrow("allowed HTTPS host");
  env.MANUSCRIPT_WEB_HOSTS = "fixture.test,second.test";
  expect((await fs.readFile(await print("https://second.test/"))).subarray(0, 5).toString()).toBe("%PDF-");
  const pid = browser.pid();
  env.MANUSCRIPT_WEB_HOSTS = "second.test";
  await expect(print("https://fixture.test/")).rejects.toThrow("allowed HTTPS host");
  const since = new Date().toISOString();
  await print("https://second.test/channel/fetch/allowed");
  expect(fixture.controls("fetch")).toHaveLength(0);
  expect(browser.log().filter((entry) => entry.at >= since && entry.host === "fixture.test").map((entry) => entry.verdict)).toContain("host");
  expect(browser.tunnels()).not.toContain("fixture.test");
  expect(browser.pid()).toBe(pid);
}, 120_000);

it.skipIf(!chromeExecutable())("turns the password store off before each start of a real Chrome, which keeps those preferences, and leaves no store file after each close", async () => {
  fixture = await researchFixture(folder);
  const defaults = path.join(fixture.options.env.MANUSCRIPT_RESEARCH_PROFILE, "Default"), prefs = path.join(defaults, "Preferences");
  const store = () => readdirSync(defaults).filter((name) => name.startsWith("Login Data")).sort();
  const atSpawn: { saving: unknown; store: string[] }[] = [];
  browser = createResearchBrowser(root, { ...fixture.options, spawn: (command, args, options) => {
    atSpawn.push({ saving: JSON.parse(readFileSync(prefs, "utf8")).credentials_enable_service, store: store() });
    return spawn(command, args, options);
  } });
  const made: string[][] = [];
  for (let start = 0; start < 2; start++) {
    await print("https://fixture.test/");
    made.push(store());
    await browser.close();
    expect(made[start].filter((name) => !PASSWORD_STORE.includes(name)), `start ${start}`).toEqual([]);
    expect(store(), `start ${start}`).toEqual([]);
    expect(JSON.parse(await fs.readFile(prefs, "utf8")), `start ${start}`).toMatchObject({ credentials_enable_service: false, credentials_enable_autosignin: false });
    await fs.writeFile(prefs, JSON.stringify({ ...JSON.parse(await fs.readFile(prefs, "utf8")), credentials_enable_service: true }));
  }
  expect(atSpawn).toEqual([{ saving: false, store: [] }, { saving: false, store: [] }]);
  console.log(`measured: while it ran, Chrome had made ${JSON.stringify(made)}, kept credentials_enable_service false, and no store file was left after each close`);
}, 120_000);

// A test-only DevTools port stands in for the author's hands in the research window, because the engine's own pipe never types into a page.
async function authorHands(profile: string) {
  const [port, target] = (await fs.readFile(path.join(profile, "DevToolsActivePort"), "utf8")).split("\n");
  const socket = new WebSocket(`ws://127.0.0.1:${port}${target}`);
  await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject; });
  const waiting = new Map<number, { resolve: (value: Record<string, unknown>) => void; reject: (error: Error) => void }>();
  let next = 0;
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data));
    const pending = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error) pending?.reject(new Error(message.error.message)); else pending?.resolve(message.result);
  };
  const send = (method: string, params: object = {}, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    waiting.set(++next, { resolve, reject });
    socket.send(JSON.stringify({ id: next, method, params, sessionId }));
  });
  const { targetId } = await send("Target.createTarget", { url: "about:blank" });
  const { sessionId } = await send("Target.attachToTarget", { targetId, flatten: true }) as { sessionId: string };
  const where = async () => ((await send("Runtime.evaluate", { expression: "location.pathname + ' ' + document.readyState", returnByValue: true }, sessionId)).result as { value: string }).value;
  const key = (params: object) => send("Input.dispatchKeyEvent", params, sessionId);
  return {
    async submit(url: string, selector: string, text: string, landing: string) {
      await send("Page.navigate", { url }, sessionId);
      await expect.poll(where, { timeout: 10_000 }).toBe(`${new URL(url).pathname} complete`);
      await send("Runtime.evaluate", { expression: `document.querySelector(${JSON.stringify(selector)}).focus()` }, sessionId);
      for (const char of text) { await key({ type: "keyDown", key: char, text: char }); await key({ type: "keyUp", key: char }); }
      await key({ type: "keyDown", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13, text: "\r" }); await key({ type: "keyUp", key: "Enter", code: "Enter", windowsVirtualKeyCode: 13 });
      await expect.poll(where, { timeout: 10_000 }).toBe(`${landing} complete`);
    },
    close: () => socket.close(),
  };
}

const devtoolsPort: SpawnChrome = (command, args, options) => spawn(command, [...args.slice(0, -1), "--remote-debugging-port=0", ...args.slice(-1)], options);

it.skipIf(!chromeExecutable())("keeps no value that the author types into a user name, email or one-time-code field in Chrome's autocomplete", async () => {
  fixture = await researchFixture(folder);
  const profile = fixture.options.env.MANUSCRIPT_RESEARCH_PROFILE;
  browser = createResearchBrowser(root, { ...fixture.options, spawn: devtoolsPort });
  await print("https://fixture.test/");
  const hands = await authorHands(profile);
  const typed = { "/login": ["input[name=user]", "fixture.user@example.org", "/session"], "/username": ["input[name=identifier]", "fixture.identifier", "/next"],
    "/otp": ["input[name=code]", "482913", "/verify"], "/public": ["input[name=email]", "control.reader@example.org", "/newsletter"] } as const;
  for (const [page, [selector, text, landing]] of Object.entries(typed)) await hands.submit(`https://fixture.test${page}`, selector, text, landing);
  hands.close();
  await browser.close();
  for (const name of ["Sessions", "Sessions_Encrypted"]) {
    await expect(fs.lstat(path.join(profile, "Default", name))).rejects.toHaveProperty("code", "ENOENT");
  }
  expect(fixture.requests.filter((request) => request.method === "POST").map((request) => request.path).sort()).toEqual(["/newsletter", "/next", "/session", "/verify"]);
  // Chrome 158 has both tables in Web Data and kept the rows in autofill (measured).
  const database = new DatabaseSync(path.join(profile, "Default/Web Data"), { readOnly: true });
  const kept = ["autofill", "autocomplete"].flatMap((table) => database.prepare(`SELECT name, value FROM ${table}`).all() as { name: string; value: string }[]);
  database.close();
  console.log(`measured: Chrome's autocomplete kept ${JSON.stringify(kept)}`);
  expect(kept.filter((row) => Object.values(typed).some(([, text]) => row.value === text))).toEqual([]);
  const rests: Record<string, string[]> = {};
  for (const entry of await fs.readdir(profile, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || PASSWORD_STORE.includes(entry.name)) continue;
    const file = path.join(entry.parentPath, entry.name), bytes = await fs.readFile(file);
    for (const [, text] of Object.values(typed)) if (bytes.includes(text) || bytes.includes(Buffer.from(text, "utf16le"))) (rests[text] ??= []).push(path.relative(profile, file));
  }
  console.log(`measured: the typed values rest in ${JSON.stringify(rests)}`);
  expect(rests).toEqual({});
}, 120_000);

it.skipIf(!chromeExecutable())("starts Chrome on the Default profile even when Local State last used another profile", async () => {
  fixture = await researchFixture(folder);
  const profile = await researchProfileDir(root, fixture.options.env);
  await fs.writeFile(path.join(profile, "Local State"), JSON.stringify({ profile: { last_used: "Profile 1" } }));
  browser = createResearchBrowser(root, fixture.options);
  await print("https://fixture.test/");
  await browser.close();
  const made = (await fs.readdir(profile)).filter((name) => name.startsWith("Profile"));
  console.log(`measured: the profile folder held ${JSON.stringify((await fs.readdir(profile)).sort())}`);
  expect(made).toEqual([]);
  expect(JSON.parse(await fs.readFile(path.join(profile, "Default/Preferences"), "utf8"))).toMatchObject({ credentials_enable_service: false });
}, 120_000);

it.skipIf(!chromeExecutable())("stops a stale Chrome only when the lease, start time and profile lock agree", async () => {
  const profile = await researchProfileDir(root, { MANUSCRIPT_RESEARCH_PROFILE: path.join(folder, "stale") });
  const child = spawn(chromeExecutable()!, chromeArgs(profile, 9, { MANUSCRIPT_RESEARCH_HEADLESS: "1" }), { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  await new Promise<void>((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  try {
    const chrome = { pid: child.pid!, started: (await processStart(child.pid!))! };
    const lease = { engine: randomUUID(), profile, owner: { pid: 1, started: "Mon Jan 1 00:00:00 2001" }, chrome };
    await expect.poll(async () => fs.readlink(path.join(profile, "SingletonLock")).catch(() => ""), { timeout: 20_000 }).toMatch(new RegExp(`-${child.pid}$`));
    await fs.writeFile(path.join(profile, PID_FILE), JSON.stringify({ ...lease, chrome: { ...chrome, started: "Mon Jan 1 00:00:00 2001" } }));
    await clearStaleLease(profile, randomUUID(), { cleanExitMs: 200 });
    expect(await alive(child.pid!)).toBe(true);
    await expect(fs.stat(path.join(profile, PID_FILE))).rejects.toHaveProperty("code", "ENOENT");
    await fs.writeFile(path.join(profile, PID_FILE), JSON.stringify(lease));
    await clearStaleLease(profile, randomUUID(), { cleanExitMs: 200 });
    expect(await alive(child.pid!)).toBe(false);
    console.log(`measured: stale Chrome ${child.pid} gone`);
  } finally { child.kill("SIGKILL"); }
}, 60_000);

it.skipIf(!chromeExecutable() || process.platform !== "darwin")("lets Chrome exit cleanly when its server's process group is stopped, starts it again on that profile, also at once after a stop, and stops it when its server is killed with SIGKILL on macOS", async () => {
  const { stdout } = await lifecycleProof();
  for (const line of ["PASS group stop", "PASS next start on the same profile printed a page", "PASS restart at once printed a page", "PASS parent SIGKILL"]) expect(stdout).toContain(line);
  expect(stoppedByTest, "a passing proof stops everything it started by itself").toEqual([]);
  console.log(stdout.trim());
}, 160_000);

it.skipIf(!chromeExecutable() || process.platform !== "darwin")("stops by PID the server, Chrome and parent watch of a lifecycle proof that is killed before its own cleanup", async () => {
  await expect(lifecycleProof({ RESEARCH_LIFECYCLE_KILL_AFTER_START: "1" })).rejects.toMatchObject({ signal: "SIGKILL" });
  expect(stoppedByTest).toHaveLength(3);
  expect(stoppedByTest.filter(running)).toEqual([]);
  expect(await recordedPids(path.join(folder, "lifecycle-pids"))).toEqual(stoppedByTest);
}, 160_000);
