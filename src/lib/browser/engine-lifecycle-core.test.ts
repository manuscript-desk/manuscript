import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import lockfile from "proper-lockfile";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { alive, processStart, sameProcess } from "./chrome-process.mjs";
import { createResearchBrowser, existingResearchBrowser, researchBrowser, RUN_STOPPED, type ResearchBrowser, type SpawnChrome } from "./engine";
import { clearStaleLease, PID_FILE } from "./lifecycle";
import { forgetOxfordSession } from "./oxford-session-service";
import { PASSWORD_STORE, researchProfileDir } from "./profile";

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
const events = async () => (await fs.readFile(path.join(profile, "fake-chrome-events.log"), "utf8").catch(() => "")).split("\n").filter(Boolean);
const quarantine = async () => fs.mkdtemp(path.join(folder, "quarantine-"));
const print = async (browser: ResearchBrowser, signal?: AbortSignal) => {
  const folder = await quarantine();
  const file = await browser.printPage("https://fixture.test/page", { quarantine: folder, signal });
  expect(file).toBe(path.join(folder, "page.pdf"));
  return file;
};


it("refuses Forget as soon as work is queued and never runs that refused operation later", async () => {
  await behave({});
  const browser = engine();
  const cookie = path.join(profile, "Default", "Cookies");
  await fs.writeFile(cookie, "keep");
  const printing = browser.printPage("https://fixture.test/page", { quarantine: await quarantine() });
  expect(await forgetOxfordSession(root, { env: env() }, browser)).toMatchObject({ ok: false, code: "busy" });
  await printing;
  expect(browser.state().kind).toBe("ready");
  expect(await fs.readFile(cookie, "utf8")).toBe("keep");
}, 30_000);

it("does not signal an unclosed Chrome or scrub its files when Forget cannot confirm a clean exit", async () => {
  const browser = engine({ cleanExitMs: 200 });
  await behave({ ignoreEof: true });
  await print(browser);
  const pid = browser.pid()!;
  const watcher = browser.watcherPid()!;
  const cookie = path.join(profile, "Default", "Cookies");
  await fs.writeFile(cookie, "keep");
  const before = await lease();
  expect(await forgetOxfordSession(root, { env: env() }, browser)).toMatchObject({ ok: false, code: "profile-in-use" });
  expect(await alive(pid)).toBe(true);
  expect(await alive(watcher)).toBe(true);
  expect(await lease()).toBe(before);
  expect(await fs.readFile(cookie, "utf8")).toBe("keep");
}, 30_000);

it("allows another Forget once a slow Chrome finishes its clean shutdown", async () => {
  const browser = engine({ cleanExitMs: 100 });
  await behave({ exitDelayMs: 1500 });
  await print(browser);
  const cookie = path.join(profile, "Default", "Cookies");
  await fs.writeFile(cookie, "keep");
  expect(await forgetOxfordSession(root, { env: env() }, browser)).toMatchObject({ ok: false, code: "profile-in-use" });
  expect(await fs.readFile(cookie, "utf8")).toBe("keep");
  await expect.poll(() => browser.isIdle(), { timeout: 10_000 }).toBe(true);
  expect(await forgetOxfordSession(root, { env: env() }, browser)).toEqual({ ok: true });
  await expect(fs.stat(cookie)).rejects.toHaveProperty("code", "ENOENT");
}, 30_000);

it("recovers from a watcher timeout once the watcher exits without signalling it during Forget", async () => {
  const browser = engine();
  await print(browser);
  const watcher = browser.watcherPid()!;
  process.kill(watcher, "SIGSTOP");
  try {
    expect(await forgetOxfordSession(root, { env: env() }, browser))
      .toMatchObject({ ok: false, code: "profile-in-use", message: "The research browser parent watch is still closing." });
    expect(await alive(watcher)).toBe(true);
    expect(browser.isIdle()).toBe(false);
  } finally { if (await alive(watcher)) process.kill(watcher, "SIGCONT"); }
  await expect.poll(() => browser.isIdle(), { timeout: 5000 }).toBe(true);
  expect(await forgetOxfordSession(root, { env: env() }, browser)).toEqual({ ok: true });
}, 30_000);

it.each(["Chrome", "watcher", "only a SingletonLock"] as const)("refuses cold Forget while a live Chrome has %s as lease evidence", async (evidence) => {
  const browser = engine();
  await behave({});
  await print(browser);
  const held = JSON.parse((await lease())!);
  const withDeadOwner = {
    ...held, owner: { pid: process.pid, started: "Thu Jan 1 00:00:00 1970" },
    chrome: evidence === "Chrome" ? held.chrome : null, watcher: evidence === "watcher" ? held.watcher : null,
  };
  const text = evidence === "only a SingletonLock" ? "{" : JSON.stringify(withDeadOwner);
  const file = path.join(profile, PID_FILE);
  const cookie = path.join(profile, "Default", "Cookies");
  await fs.writeFile(cookie, "keep");
  await fs.writeFile(file, text);
  try {
    expect(await forgetOxfordSession(root, { env: env() })).toMatchObject({ ok: false, code: "profile-in-use" });
    expect(existingResearchBrowser(root)).toBeUndefined();
    expect(await alive(held.chrome.pid)).toBe(true);
    expect(await alive(held.watcher.pid)).toBe(true);
    expect(await lease()).toBe(text);
    expect(await fs.readFile(cookie, "utf8")).toBe("keep");
  } finally { await fs.writeFile(file, JSON.stringify(held)); }
}, 30_000);

it("marks a dead Chrome as crashed, never reports its PID and relaunches", async () => {
  const browser = engine();
  await print(browser);
  const first = browser.pid()!;
  process.kill(first, "SIGKILL");
  await expect.poll(() => browser.state().kind, { timeout: 10_000 }).toBe("crashed");
  expect(browser.pid()).toBeUndefined();
  expect(await fs.readFile(await print(browser), "latin1")).toMatch(/^%PDF-/);
  expect(browser.pid()).not.toBe(first);
  expect(browser.state()).toEqual({ kind: "ready", pid: browser.pid() });
}, 30_000);

it.each([
  [{ fail: ["Target.getTargets"] }, "Research browser command failed"],
  [{ malformed: ["Target.getTargets"] }, "The research browser could not list its startup tabs."],
  [{ targets: [{ targetId: "restored", type: "page", url: "https://fixture.test/old" }], fail: ["Target.closeTarget"] }, "Research browser command failed"],
  [{ targets: [{ targetId: "restored", type: "page", url: "https://fixture.test/old" }], malformed: ["Target.closeTarget"] }, "The research browser could not close a restored tab."],
])("stops startup and releases the profile when startup tabs cannot be enumerated or closed (%j)", async (rule, reason) => {
  await behave(rule);
  const browser = engine();
  await expect(print(browser)).rejects.toThrow(reason);
  expect(browser.state()).toEqual({ kind: "stopped" });
  expect(browser.pid()).toBeUndefined();
  expect(await lease()).toBeNull();
  expect(await calls()).not.toContain("Page.navigate");
}, 30_000);

it("keeps a late exit of the old Chrome from closing the new pipe", async () => {
  const held: (() => void)[] = [];
  let hold = true;
  const holding: SpawnChrome = (command, args, options) => {
    const child = spawn(command, args, options);
    if (hold) {
      hold = false;
      const once = child.once.bind(child);
      child.once = ((event: string, listener: (...values: unknown[]) => void) => {
        if (event !== "exit") return once(event, listener);
        held.push(() => listener(0, null));
        return child;
      }) as typeof child.once;
    }
    return child;
  };
  const browser = engine({ spawn: holding });
  await print(browser);
  await browser.close();
  await print(browser);
  const current = browser.pid();
  for (const exit of held) exit();
  await print(browser);
  expect(browser.state()).toEqual({ kind: "ready", pid: current });
}, 30_000);

it("reports an abort during printing as the run no longer working and stays usable", async () => {
  const browser = engine();
  await behave({ hang: ["Page.printToPDF"] });
  const abort = new AbortController();
  const pending = print(browser, abort.signal);
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.printToPDF");
  abort.abort();
  await expect(pending).rejects.toThrow(RUN_STOPPED);
  expect(browser.state().kind).toBe("ready");
  await behave({});
  await expect(print(browser)).resolves.toMatch(/page\.pdf$/);
}, 30_000);

it("waits for the print context's dispose after an abort during printing, until Chrome answers or its pipe closes", async () => {
  const browser = engine();
  await behave({ hang: ["Page.printToPDF", "Target.disposeBrowserContext"] });
  const abort = new AbortController();
  let settled = false;
  const pending = print(browser, abort.signal).finally(() => { settled = true; });
  await expect.poll(calls, { timeout: 10_000 }).toContain("Page.printToPDF");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  abort.abort();
  await expect.poll(calls, { timeout: 10_000 }).toContain("Target.disposeBrowserContext");
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(settled).toBe(false);
  process.kill(chrome, "SIGKILL");
  await expect(pending).rejects.toThrow(RUN_STOPPED);
  expect(browser.state().kind).toBe("stopped");
}, 30_000);

it("watches the abort signal during launch and reports it only after the half-started Chrome has exited", async () => {
  const browser = engine();
  await behave({ hang: ["Browser.setDownloadBehavior"], exitDelayMs: 1500 });
  const abort = new AbortController();
  const pending = print(browser, abort.signal);
  await expect.poll(calls, { timeout: 10_000 }).toContain("Browser.setDownloadBehavior");
  const chrome = JSON.parse((await lease())!).chrome.pid;
  abort.abort();
  await expect(pending).rejects.toThrow(RUN_STOPPED);
  expect(browser.state().kind).toBe("stopped");
  expect(await alive(chrome)).toBe(false);
  expect(await lease()).toBeNull();
}, 30_000);

it("handles a failing idle close without an unhandled rejection", async () => {
  const unhandled = vi.fn();
  process.on("unhandledRejection", unhandled);
  try {
    const browser = engine({ idleMs: 50 });
    await print(browser);
    await fs.chmod(profile, 0o500);
    await expect.poll(() => browser.state().kind, { timeout: 10_000 }).toBe("stopped");
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(unhandled).not.toHaveBeenCalled();
  } finally { process.off("unhandledRejection", unhandled); }
}, 30_000);

it("never lets a cleanup failure mask the print error or leave the session busy", async () => {
  const browser = engine();
  await behave({ fail: ["Page.printToPDF", "Target.disposeBrowserContext"] });
  await expect(print(browser)).rejects.toThrow("Research browser command failed (-32000).");
  expect(browser.state().kind).not.toBe("busy");
  await behave({ malformed: ["Target.disposeBrowserContext"], fail: ["Runtime.evaluate"] });
  await expect(print(browser)).rejects.toThrow("Research browser command failed (-32000).");
  expect(browser.state().kind).not.toBe("busy");
  await behave({});
  await expect(print(browser)).resolves.toMatch(/page\.pdf$/);
}, 30_000);

it("refuses a page that the print check flags before or after printing", async () => {
  const browser = engine();
  const clean = { credentialField: false, signInForm: false, signedIn: false, formHosts: [] };
  for (const [check, reason] of [
    [{ credentialField: true }, "password or one-time-code"],
    [{ signInForm: true }, "sign-in form"],
    [{ formHosts: ["login.example.org"] }, "sign-in form"],
    [{ signedIn: true }, "signed-in account"],
  ] as const) {
    await behave({ check: { ...clean, ...check } });
    await expect(print(browser)).rejects.toThrow(reason);
  }
  await behave({ check: { ...clean, formHosts: ["fixture.test"], page: "text" } });
  await expect(print(browser)).rejects.toThrow("could not be checked");
  await behave({ checks: [clean, { ...clean, signedIn: true }] });
  await expect(print(browser)).rejects.toThrow("signed-in account");
  expect((await calls()).split("\n").filter((call) => call === "Page.printToPDF")).toHaveLength(1);
  await behave({ check: { ...clean, formHosts: ["fixture.test"] } });
  await expect(print(browser)).resolves.toMatch(/page\.pdf$/);
}, 30_000);

it("refuses to print a page whose form posts to a sign-in host written with a trailing dot or in upper case", async () => {
  const browser = engine({ env: { ...env(), MANUSCRIPT_WEB_HOSTS: "fixture.test,sign-in:portal.signin.test" } });
  const clean = { credentialField: false, signInForm: false, signedIn: false, formHosts: [] };
  for (const host of ["portal.signin.test.", "PORTAL.SignIn.test", "sub.portal.signin.test."]) {
    await behave({ check: { ...clean, formHosts: [host] } });
    await expect(print(browser), host).rejects.toThrow("The page shows a sign-in form, so it was not printed.");
  }
  expect((await calls()).split("\n").filter((call) => call === "Page.printToPDF")).toHaveLength(0);
}, 30_000);

it("keeps every test away from the author's research profile and screen", () => {
  expect(process.env.MANUSCRIPT_RESEARCH_PROFILE).toBe(path.join(os.tmpdir(), `manuscript-test-research-profile-${process.pid}`));
  expect(process.env.MANUSCRIPT_RESEARCH_HEADLESS).toBe("1");
});

it("keys the shared engine by repository root", () => {
  const other = path.join(folder, "other");
  expect(researchBrowser(root)).toBe(researchBrowser(path.join(root, ".")));
  expect(researchBrowser(other)).not.toBe(researchBrowser(root));
});

it("refuses a profile while another live engine owns it and never deletes that engine's lease", async () => {
  const owner = engine();
  await print(owner);
  process.kill(owner.pid()!, "SIGKILL");
  await expect.poll(() => owner.state().kind, { timeout: 10_000 }).toBe("crashed");
  const held = await lease();
  const intruder = engine();
  await expect(print(intruder)).rejects.toThrow("Another server owns the research browser profile.");
  await intruder.close();
  expect(await lease()).toBe(held);
  await expect(print(owner)).resolves.toMatch(/page\.pdf$/);
}, 30_000);

it("turns Chrome's password store off at each start, under the lease and before Chrome starts, also in a profile that it seeded before", async () => {
  const defaults = path.join(profile, "Default"), prefs = path.join(defaults, "Preferences");
  const seen: { lease: string; prefs: unknown; store: string[] }[] = [];
  const looking: SpawnChrome = (command, args, options) => {
    seen.push({ lease: readFileSync(path.join(profile, PID_FILE), "utf8"), prefs: JSON.parse(readFileSync(prefs, "utf8")), store: readdirSync(defaults).filter((name) => name.startsWith("Login Data")) });
    return spawn(command, args, options);
  };
  const browser = engine({ spawn: looking });
  await print(browser);
  await browser.close();
  await fs.writeFile(prefs, JSON.stringify({ ...JSON.parse(await fs.readFile(prefs, "utf8")), credentials_enable_service: true, credentials_enable_autosignin: true, author: "kept" }));
  for (const name of ["Login Data", "Login Data-journal", "Login Data For Account", "Login Data For Account-journal"]) await fs.writeFile(path.join(defaults, name), "x");
  await print(browser);
  expect(seen).toHaveLength(2);
  for (const [start, view] of seen.entries()) {
    expect(JSON.parse(view.lease), `start ${start}`).toMatchObject({ owner: { pid: process.pid }, chrome: null });
    expect(view.prefs, `start ${start}`).toMatchObject({ credentials_enable_service: false, credentials_enable_autosignin: false, profile: { password_manager_enabled: false } });
    expect(view.store, `start ${start}`).toEqual([]);
  }
  expect(seen[1].prefs).toMatchObject({ author: "kept", plugins: { always_open_pdf_externally: true } });
}, 30_000);

it("removes Chrome's password store and tab restore files after exit while it still holds the lease, and keeps cookies", async () => {
  await behave({ exitDelayMs: 300 });
  const defaults = path.join(profile, "Default"), store = path.join(defaults, "Login Data"), sessions = path.join(defaults, "Sessions");
  const seen: { file: string; chrome: unknown; exited: boolean }[] = [];
  const rm = fs.rm;
  const spy = vi.spyOn(fs, "rm").mockImplementation(async (file, options) => {
    if (file === store || file === sessions) {
      const chrome = JSON.parse(readFileSync(path.join(profile, PID_FILE), "utf8")).chrome;
      seen.push({ file: path.basename(String(file)), chrome: chrome?.pid ?? null, exited: chrome ? (await events()).includes(`clean exit ${chrome.pid}`) : false });
    }
    return rm(file, options);
  });
  try {
    const browser = engine();
    for (let start = 0; start < 2; start++) {
      await print(browser);
      for (const name of PASSWORD_STORE) await fs.writeFile(path.join(defaults, name), "x", { mode: 0o000 });
      await fs.mkdir(path.join(defaults, "Sessions"));
      await fs.writeFile(path.join(defaults, "Sessions", "Session_1"), "tab state");
      await fs.writeFile(path.join(defaults, "Cookies"), "session");
      const pid = browser.pid()!;
      await browser.close();
      expect(seen.splice(0), `start ${start}`).toEqual([
        { file: "Login Data", chrome: null, exited: false },
        { file: "Sessions", chrome: null, exited: false },
        { file: "Login Data", chrome: pid, exited: true },
        { file: "Sessions", chrome: pid, exited: true },
      ]);
      expect((await fs.readdir(defaults)).filter((name) => name.startsWith("Login Data")), `start ${start}`).toEqual([]);
      await expect(fs.lstat(path.join(defaults, "Sessions"))).rejects.toHaveProperty("code", "ENOENT");
      expect(await fs.readFile(path.join(defaults, "Cookies"), "utf8")).toBe("session");
    }
  } finally { spy.mockRestore(); }
}, 30_000);

it("leaves the preferences and the password store alone when another engine holds the profile", async () => {
  const owner = engine();
  await print(owner);
  const defaults = path.join(profile, "Default"), prefs = path.join(defaults, "Preferences");
  const text = JSON.stringify({ credentials_enable_service: true });
  await fs.writeFile(prefs, text); await fs.writeFile(path.join(defaults, "Login Data"), "x");
  const intruder = engine();
  await expect(print(intruder)).rejects.toThrow("Another server owns the research browser profile.");
  await intruder.close();
  expect(await fs.readFile(prefs, "utf8")).toBe(text);
  expect(await fs.readdir(defaults)).toContain("Login Data");
}, 30_000);

it("treats a lease of a reused or dead process as stale without stopping that process", async () => {
  const sleeper = spawn("/bin/sleep", ["30"]);
  extra.push(sleeper);
  await new Promise((resolve) => sleeper.once("spawn", resolve));
  const started = (await processStart(sleeper.pid!))!;
  await researchProfileDir(root, env());
  const write = (record: object) => fs.writeFile(path.join(profile, PID_FILE), JSON.stringify({ engine: randomUUID(), profile, chrome: null, ...record }));
  await write({ owner: { pid: 1, started: "Mon Jan 1 00:00:00 2001" }, chrome: { pid: sleeper.pid, started } });
  const browser = engine();
  await print(browser);
  expect(await alive(sleeper.pid!)).toBe(true);
  await browser.close();
  await write({ owner: { pid: sleeper.pid, started } });
  await expect(print(browser)).rejects.toThrow("Another server owns");
  expect(JSON.parse((await lease())!).owner.pid).toBe(sleeper.pid);
  sleeper.kill("SIGKILL");
  await expect.poll(() => alive(sleeper.pid!)).toBe(false);
  await expect(print(browser)).resolves.toMatch(/page\.pdf$/);
}, 30_000);

it("stops a stale fake Chrome only when the profile lock agrees", async () => {
  await researchProfileDir(root, env());
  const chrome = spawn(fake, ["--remote-debugging-pipe", `--user-data-dir=${profile}`], { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"] });
  extra.push(chrome);
  await new Promise((resolve) => chrome.once("spawn", resolve));
  const lockFile = path.join(profile, "SingletonLock");
  await expect.poll(() => fs.readlink(lockFile).catch(() => ""), { timeout: 10_000 }).toBe(`fake-host-${chrome.pid}`);
  const started = (await processStart(chrome.pid!))!;
  await fs.writeFile(path.join(profile, PID_FILE), JSON.stringify({ engine: randomUUID(), profile, owner: { pid: 1, started: "Mon Jan 1 00:00:00 2001" }, chrome: { pid: chrome.pid, started } }));
  await fs.rm(lockFile); await fs.symlink("fake-host-1", lockFile);
  await expect(clearStaleLease(profile, randomUUID(), { cleanExitMs: 200 })).rejects.toThrow("do not agree");
  expect(await alive(chrome.pid!)).toBe(true);
  await fs.rm(lockFile); await fs.symlink(`fake-host-${chrome.pid}`, lockFile);
  await clearStaleLease(profile, randomUUID(), { cleanExitMs: 200 });
  expect(await alive(chrome.pid!)).toBe(false);
  expect(await lease()).toBeNull();
}, 30_000);

it("recovers its own lease after a close that could not remove it", async () => {
  const browser = engine();
  await print(browser);
  await fs.chmod(profile, 0o500);
  await expect(browser.close()).rejects.toThrow();
  await fs.chmod(profile, 0o700);
  expect(JSON.parse((await lease())!).owner.pid).toBe(process.pid);
  await expect(print(browser)).resolves.toMatch(/page\.pdf$/);
}, 30_000);

it.each(["", "{", "{\"engine\":1}"])("treats an empty or unreadable lease %j as stale", async (text) => {
  await researchProfileDir(root, env());
  await fs.writeFile(path.join(profile, PID_FILE), text);
  const browser = engine();
  await expect(print(browser)).resolves.toMatch(/page\.pdf$/);
  expect(JSON.parse((await lease())!)).toMatchObject({ owner: { pid: process.pid }, chrome: { pid: browser.pid() } });
}, 30_000);

it("ignores a lease that vanishes while acquiring the recovery lock", async () => {
  await researchProfileDir(root, env());
  const file = path.join(profile, PID_FILE);
  await fs.writeFile(file, "{");
  const lock = vi.spyOn(lockfile, "lock").mockImplementationOnce(async () => {
    await fs.unlink(file);
    throw Object.assign(new Error("Lease disappeared"), { code: "ENOENT" });
  });
  try {
    await expect(clearStaleLease(profile, randomUUID())).resolves.toBeUndefined();
    expect(await lease()).toBeNull();
  } finally { lock.mockRestore(); }
});

it("preserves the lease if the recovery lock is compromised and unlock also fails", async () => {
  await researchProfileDir(root, env());
  await fs.writeFile(path.join(profile, PID_FILE), "{");
  const lock = vi.spyOn(lockfile, "lock").mockImplementationOnce(async (_file, options) => {
    options?.onCompromised?.(new Error("Lost lock"));
    return async () => { throw new Error("Already unlocked"); };
  });
  try {
    await expect(clearStaleLease(profile, randomUUID())).rejects.toThrow("profile lease lock was lost");
    expect(await lease()).toBe("{");
  } finally { lock.mockRestore(); }
});

it("removes its lease and stops Chrome when the server exits normally", async () => {
  const { stdout } = await promisify(execFile)(process.execPath, [path.join(import.meta.dirname, "fixtures/exit-normally.mjs"), root, profile, fake], { timeout: 30_000 });
  const { chrome } = JSON.parse(stdout);
  await expect.poll(() => alive(chrome), { timeout: 10_000 }).toBe(false);
  await expect.poll(lease, { timeout: 5000 }).toBeNull();
  expect(await events()).toEqual([`start ${chrome} found-lock none`, `clean exit ${chrome}`]);
}, 35_000);

it("never reuses a browse tab whose setup failed or was stopped, and closes it", async () => {
  const browser = engine();
  const view = { kind: "view", host: "fixture.test", path: "/page", title: "Page", text: "Words", textTotal: 5, textCut: false, main: false, links: [], buttons: [], searchFields: [], stopped: false };
  await behave({ fail: ["Page.setLifecycleEventsEnabled"] });
  await expect(browser.openPage("https://fixture.test/page")).rejects.toThrow("Research browser command failed");
  await behave({ hang: ["Page.enable"] });
  const abort = new AbortController();
  const stopped = browser.openPage("https://fixture.test/page", { signal: abort.signal });
  setTimeout(() => abort.abort(), 300);
  await expect(stopped).rejects.toThrow(RUN_STOPPED);
  await behave({ check: view });
  expect(await browser.openPage("https://fixture.test/page")).toMatchObject({ kind: "view", view: { path: "/page", text: "Words" } });
  const log = (await calls()).split("\n");
  expect(log.filter((method) => method === "Target.createTarget")).toHaveLength(3);
  expect(log.filter((method) => method === "Target.closeTarget")).toHaveLength(2);
  expect(log.filter((method) => method === "Page.navigate")).toHaveLength(1);
}, 30_000);

