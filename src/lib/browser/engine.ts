import { type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { watch as watchFolder, type FSWatcher } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { abortable, reserveChromeHost, type ChromeHost, type SpawnChrome } from "./chrome-host";
export { chromeArgs, chromeExecutable, type SpawnChrome } from "./chrome-host";
import { z } from "zod";
import { canonicalHost, hostPolicy, parseLibraryProxy, type LibraryProxyConfig } from "../net/host-policy";
import { CdpCommandError, pipeClient, type PipeClient } from "./cdp";
import { CLEAN_EXIT_MS, processStart, type ChromeRecord } from "./chrome-process.mjs";
import { startEgressProxy, type EgressLog, type EgressOptions, type EgressProxy } from "./egress";
import { claimLease, clearStaleSingleton, ProfileInUse, watchParent, type Lease } from "./lifecycle";
import { DOWNLOAD_LIMITS, downloadBegin, downloadProgress, namedWithPath, openCopyUrls, pageKind, PDF_LINK, PDF_LINK_WORLD, pdfLinkResult, type DownloadBegin, type DownloadProgress } from "./open-copy";
import { actReply, BROWSE_WORLD, browseExpression, browseUrlError, OWN_ACCOUNT_LINK, OWN_ACCOUNT_PAGE, OWN_ACCOUNT_STOPPED, ownAccountPage, REF_PATTERN, searchTextError, toPageView, viewReply, type BrowseRequest, type PageView } from "./page-view";
import { oxfordScrubReason, recordSignInCompleted, recordSignInRequested, scrubOxfordSession, waitColdForget } from "./oxford-session";
import { PRINT_CHECK, PRINT_CHECK_WORLD, printCheckResult, printRefusal, SIGN_IN_HOST } from "./print-check";
import { cleanProfileFiles } from "./password-store.mjs";
import { inside, keepSavingOff, researchProfileDir } from "./profile";
import { signerGone } from "./signer-client";
import { BrowserRefusal } from "./refusal";
import { channelOf, hostLabel, livePid, transition, viewOf, type Handover, type HandoverOutcome, type SessionEvent, type SessionState, type SessionView } from "./session";
import { besideDesk, type DeskPlace, type WindowSide } from "./window-place";

export const IDLE_CLOSE_MS = 30 * 60_000;
export const RUN_STOPPED = "The agent run is no longer working.";
export const LIBRARY_NOT_CONFIGURED = "No institutional library proxy is configured. Set MANUSCRIPT_LIBRARY_PROXY to enable library downloads.";
export const LIBRARY_COMMAND_FAILED = "The research browser refused a step of the library attempt, so the library gave no PDF.";
const SIGN_IN_ELSEWHERE = "The library tab reached a sign-in host other than through the configured library proxy or identity provider, so no sign-in was handed over.";
export const NO_BROWSE_TAB = "Open a page with open_page first; the browse tab has no current view.";
export const NO_BROWSE_CONTEXT = "The research browser could not open its signed-out browse tab.";
export const LOAD_WAIT_MS = 10_000;
// Chrome wrote an unannounced download's file up to 23 ms after the reply head, so a head just before the dispose wrote it 13 to 14 ms after the dispose reply (measured 2026-12-01, Chrome 158).
const FILE_SETTLE_MS = 400;
const STILL_LOADING = "The page was still loading, so the view may be incomplete.";
const DOWNLOAD = "That link is a download. PDFs enter only through add_source.";
const SEARCH_TAB = "That search opens a new tab, so it was not submitted.";
const SKIPPED_RUNS_KEPT = 100;
// settleMs: a publisher's landing page may redirect after it loads (Elsevier's linkinghub waits 2 seconds), so a page counts only once it is quiet.
// deskMs: the desk places the window beside itself when its line appears, so the window comes forward where it is only when no desk has shown it by then.
export const HANDOVER_LIMITS = { backstopMs: 10 * 60_000, quietMs: 2000, deskMs: 2000, gapMs: 15_000, settleMs: 3000 } as const;
// A minimised window was normal again after one 100 ms wait, and a full-screen one at once (measured on Chrome 158).
const WINDOW_RESTORE_TRIES = 20;
export type WindowShown = { side: WindowSide | null };
// EZproxy reads everything after url= as the target, so the landing goes last and unencoded.
export function libraryUrl(target: string, env: Record<string, string | undefined> = process.env): string {
  const proxy = parseLibraryProxy(env.MANUSCRIPT_LIBRARY_PROXY);
  if (!proxy) throw new BrowserRefusal(LIBRARY_NOT_CONFIGURED);
  return `${proxy.loginPrefix}${target}`;
}
export const SIGN_OUT_CONTROL = "That button or link signs out or deletes or closes an account, so it was not used.";
export const NO_SEARCH_BOX = "That field has no search form and is not a search box, so nothing was typed or submitted.";
const stopNote = (note: string | undefined, stopped: boolean) => !stopped || note?.includes(OWN_ACCOUNT_STOPPED) ? note : note ? `${note} ${OWN_ACCOUNT_STOPPED}` : OWN_ACCOUNT_STOPPED;

const targetReply = z.object({ targetId: z.string().min(1) });
const sessionReply = z.object({ sessionId: z.string().min(1) });
const contextReply = z.object({ browserContextId: z.string().min(1) });
const navigateReply = z.object({ loaderId: z.string().optional(), errorText: z.string().optional(), isDownload: z.boolean().optional() });
const worldReply = z.object({ executionContextId: z.number().int().positive() });
const evaluateReply = z.union([
  z.object({ result: z.object({ value: z.unknown().optional() }), exceptionDetails: z.unknown().optional() }),
  z.object({ exceptionDetails: z.object({ text: z.literal("Evaluation failed.") }) })
    .transform(({ exceptionDetails }) => ({ exceptionDetails, result: { value: undefined } })),
]);
const pdfReply = z.object({ data: z.string().min(1).max(140 * 1024 * 1024).regex(/^[A-Za-z0-9+/]*={0,2}$/) });
const frameEvent = z.object({ id: z.string().min(1), parentId: z.string().optional(), url: z.string(), unreachableUrl: z.string().optional() });
const libraryFrame = frameEvent.extend({ loaderId: z.string().optional() });
const windowReply = z.object({ windowId: z.number().int().positive(), bounds: z.object({ windowState: z.enum(["normal", "minimized", "maximized", "fullscreen"]).optional() }) });
const targetsReply = z.object({ targetInfos: z.array(z.object({ targetId: z.string().min(1), type: z.string(), openerId: z.string().optional(), browserContextId: z.string().optional() })) });
const startupTargetsReply = z.object({
  targetInfos: z.array(z.object({ targetId: z.string().min(1), type: z.string(), url: z.string().optional() })
    .transform(({ targetId, type, url }) => ({ targetId, type, blank: url === "about:blank" }))),
});

async function closeRestoredTabs(client: PipeClient, signal?: AbortSignal): Promise<void> {
  const listed = startupTargetsReply.safeParse(await client.send("Target.getTargets", {}, undefined, signal));
  if (!listed.success) throw new BrowserRefusal("The research browser could not list its startup tabs.");
  const pages = listed.data.targetInfos.filter((info) => info.type === "page");
  // No isolated browser context exists yet at startup, so every startup page belongs to the default context even when Chrome 158 assigns it a browserContextId.
  const keep = pages.find((info) => info.blank);
  for (const info of pages) {
    if (info === keep) continue;
    const result = await client.send("Target.closeTarget", { targetId: info.targetId }, undefined, signal);
    if (result.success !== true) throw new BrowserRefusal("The research browser could not close a restored tab.");
  }
}

export interface BrowserOptions {
  env?: Record<string, string | undefined>;
  egress?: Pick<EgressOptions, "lookup" | "dial">;
  certificateSpki?: string;
  idleMs?: number;
  cleanExitMs?: number;
  now?: () => number;
  spawn?: SpawnChrome;
  library?: Partial<Record<keyof typeof HANDOVER_LIMITS, number>>;
}
export interface PrintOptions { quarantine: string; signal?: AbortSignal }
export interface DownloadOptions { quarantine: string; signal?: AbortSignal; maxBytes?: number; timeoutMs?: number; startMs?: number }
export interface LibraryOptions extends DownloadOptions { runId?: string }
export type DownloadResult = { kind: "file"; file: string; host: string } | { kind: "none" | "refused"; reason: string };
export interface BrowseOptions { signal?: AbortSignal }
export type BrowseResult =
  | { kind: "view"; view: PageView; note?: string }
  | { kind: "sign-in"; note?: string }
  | { kind: "refused"; message: string; view?: PageView };

interface BrowseTab {
  client: PipeClient; targetId: string; sessionId: string;
  main: { id: string; url: string; unreachable?: string };
  loading: boolean; loaded: Set<string>; loader?: string; navigations: number; closed: boolean; view?: PageView;
  notify(): void; unsubscribe(): void;
}

interface LibraryTab {
  client: PipeClient; targetId: string; sessionId: string;
  main: { id: string; url: string; unreachable?: string; loader?: string; from?: string };
  frames: Set<string>; loaded: Set<string>; navigations: number; closed: boolean; contentSince?: number;
  notify(): void;
}
type DownloadLimits = Required<Omit<DownloadOptions, "quarantine" | "signal">>;

interface Launch { host?: ChromeHost; hostStopped?: boolean; client?: PipeClient; watcher?: ChildProcess; proxy?: EgressProxy; lease?: Lease; chrome?: ChromeRecord }
type Running = Launch & { chrome: ChromeRecord; client: PipeClient; proxy: EgressProxy };

const running = (child: ChildProcess) => child.exitCode === null && child.signalCode === null;

function exited(child: ChildProcess, ms: number): Promise<void> {
  return new Promise((resolve) => {
    if (!running(child)) return resolve();
    const timer = setTimeout(done, ms);
    function done() {
      child.removeListener("exit", done);
      clearTimeout(timer);
      resolve();
    }
    child.once("exit", done);
  });
}

export function createResearchBrowser(root: string, options: BrowserOptions = {}) {
  const env = options.env ?? process.env;
  const now = options.now ?? Date.now;
  const policy = () => hostPolicy(env);
  const engineId = randomUUID();
  let state: SessionState = { kind: "stopped" };
  let launch: Launch | undefined;
  let idle: ReturnType<typeof setTimeout> | undefined;
  let queue: Promise<unknown> = Promise.resolve();
  let inFlight = 0;
  let browse: BrowseTab | undefined;
  // The browse tab lives in one cookie-less context for each Chrome launch, so no request it or its pages make carries a saved sign-in of the profile's default context.
  // The context is kept when the tab closes or crashes, so a site's anonymous cookie, such as a bot-check clearance, lasts for the launch.
  let browseContext: { client: PipeClient; id: string } | undefined;
  let views = 0;
  const library = { ...HANDOVER_LIMITS, ...options.library };
  let lastLibraryDownload = Number.NEGATIVE_INFINITY;
  // A run whose author pressed Skip gets no further hand-over, so the model cannot ask again.
  // The run is known by its id, because every host tool call brings its own stop signal; a run never tells the engine that it ended, so only the latest ids are kept.
  const skippedRuns = new Set<string>();
  let waiter: { id: string; settle(outcome: HandoverOutcome): void; show(desk?: DeskPlace): Promise<WindowShown | null> } | undefined;
  let refusedHosts: string[] = [];
  const refusals = new Set<(entry: EgressLog) => void>();
  const cleanExitMs = options.cleanExitMs ?? CLEAN_EXIT_MS;
  // Every change of channel refreshes the proxy at once, so a narrowing destroys every tunnel before the next step.
  const dispatch = (event: SessionEvent) => {
    const before = channelOf(state);
    state = transition(state, event);
    if (channelOf(state) !== before) launch?.proxy?.refresh();
  };
  const allowedPage = (url: string) => {
    try { return new URL(url).protocol === "https:" && policy().allowsUrl(url, "browser-agent") !== null; } catch { return false; }
  };
  // The plain-link rule is for the address the agent supplies; where a page ends up, and a link the page holds, need only https, the default port, no user name or password and an allowed host.
  const allowedEnd = (url: string) => {
    try {
      const end = new URL(url);
      return end.protocol === "https:" && end.port === "" && !end.username && !end.password && policy().allowsHost(end.hostname, "browser-agent") !== null;
    } catch { return false; }
  };
  const signInHost = (raw: string) => {
    const host = canonicalHost(raw);
    return policy().rules.some((rule) => rule.roles.includes("signIn") && (host === rule.host || host.endsWith(`.${rule.host}`)));
  };

  function finishCloseWhenExited(proc: ChildProcess, current: Launch): void {
    const finish = () => {
      if (launch === current && state.kind === "closing") void api.close().catch(() => {});
    };
    if (running(proc)) proc.once("exit", finish);
    else queueMicrotask(finish);
  }

  async function stop(cleanOnly = false) {
    clearTimeout(idle);
    if (state.kind === "stopped") return;
    if (state.kind !== "closing") dispatch({ type: "close" });
    const current = launch;
    launch = undefined;
    browse?.unsubscribe();
    browse = undefined;
    // The browse context is disposed first, so its tab is closed before the pipe closes; cdp.ts says why no context keeps Chrome open after the pipe closes.
    const context = browseContext;
    browseContext = undefined;
    if (context && context.client === current?.client && !context.client.isClosed()) {
      await context.client.send("Target.disposeBrowserContext", { browserContextId: context.id }, undefined, AbortSignal.timeout(5000)).catch(() => {});
    }
    current?.client?.close();
    try {
      if (current?.host && !current.hostStopped) {
        await current.host.stop(current.chrome, cleanOnly, cleanExitMs);
        current.hostStopped = true;
      }
    } catch (error) {
      // A Chrome that survives keeps its lease and parent watch, so the watch still stops it if the server exits, and the next close or start tries again.
      await current?.proxy?.close().catch(() => {});
      launch = current;
      if (cleanOnly && current?.host) void current.host.finished.then(() => {
        if (launch === current && state.kind === "closing") void api.close().catch(() => {});
      }, () => {});
      throw error;
    }
    const errors: unknown[] = [];
    if (current?.chrome) {
      const cleaned = current.chrome;
      current.chrome = undefined;
      await cleanProfileFiles(cleaned.profile).catch((error: unknown) => { errors.push(error); });
    }
    if (current?.watcher) {
      current.watcher.stdin?.end();
      await exited(current.watcher, 10_000);
      if (!cleanOnly && running(current.watcher)) {
        current.watcher.kill("SIGKILL");
        await exited(current.watcher, 5000);
      }
      if (running(current.watcher)) {
        launch = current;
        await current.proxy?.close().catch(() => {});
        finishCloseWhenExited(current.watcher, current);
        throw new ProfileInUse("The research browser parent watch is still closing.");
      }
    }
    await current?.proxy?.close().catch((error: unknown) => { errors.push(error); });
    await current?.lease?.release().catch((error: unknown) => { errors.push(error); });
    try { await current?.host?.release(); } catch (error) {
      if (!signerGone(error)) { launch = current; throw error; }
    }
    dispatch({ type: "closed" });
    if (errors.length) throw errors[0];
  }

  async function start(signal?: AbortSignal, purpose: "ordinary" | "library" = "ordinary"): Promise<Running> {
    clearTimeout(idle);
    const libraryStart = purpose === "library";
    if (state.kind === "ready" && launch?.client && !launch.client.isClosed() && launch.proxy && launch.chrome) {
      const { client, proxy, chrome } = launch;
      try {
        const reason = libraryStart ? await oxfordScrubReason(chrome.profile, now()) : null;
        if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
        if (!reason) return { ...launch, client, proxy, chrome };
      } catch (error) {
        scheduleIdle();
        throw error;
      }
    }
    if (state.kind !== "stopped") await stop(libraryStart);
    dispatch({ type: "start" });
    const current: Launch = {};
    launch = current;
    try {
      const host = current.host = await reserveChromeHost(env, options);
      void host.finished.then(() => {
        current.client?.close();
        if (launch === current && livePid(state) !== undefined) dispatch({ type: "crash" });
      }, () => {
        current.client?.close();
        if (launch === current && livePid(state) !== undefined) dispatch({ type: "crash" });
      });
      const profile = await researchProfileDir(root, env);
      await waitColdForget(profile);
      current.lease = await claimLease(profile, engineId, { cleanExitMs });
      await clearStaleSingleton(profile);
      if (libraryStart) {
        const reason = await oxfordScrubReason(profile, now());
        if (reason) await scrubOxfordSession(profile, reason);
      }
      await keepSavingOff(profile);
      signal?.throwIfAborted();
      const proxy = current.proxy = await startEgressProxy({ ...options.egress, policy, channel: () => channelOf(state),
        onRefuse: (entry) => { for (const listener of refusals) listener(entry); } });
      const chrome = current.chrome = await host.prepare(profile, proxy.port, signal);
      if (!host.gated) await current.lease.attach(chrome);
      const watcher = current.watcher = await watchParent(chrome, current.lease.file, cleanExitMs, signal);
      const watcherStarted = watcher.pid ? await processStart(watcher.pid) : null;
      if (!watcher.pid || !watcherStarted) throw new BrowserRefusal("The research browser parent watch exited.");
      const watched = { pid: watcher.pid, started: watcherStarted };
      await current.lease.watch(watched);
      if (host.gated) await current.lease.attach(chrome);
      signal?.throwIfAborted();
      const { input, output } = await host.activate(chrome, watched);
      const client = current.client = pipeClient(input, output, host.grants);
      await client.send("Browser.setDownloadBehavior", { behavior: "deny" }, undefined, signal);
      await closeRestoredTabs(client, signal);
      if (client.isClosed() || !host.live()) throw new BrowserRefusal("The research browser exited during start.");
      dispatch({ type: "launched", pid: chrome.pid });
      return { ...current, client, proxy, chrome };
    } catch (error) {
      await stop().catch(() => {});
      throw signal?.aborted ? new BrowserRefusal(RUN_STOPPED) : error;
    }
  }

  function scheduleIdle() {
    clearTimeout(idle);
    if (state.kind !== "ready") return;
    idle = setTimeout(() => { api.close().catch(() => {}); }, options.idleMs ?? IDLE_CLOSE_MS);
    idle.unref();
  }

  async function snapshot(url: string, folder: string, current: Running, signal?: AbortSignal): Promise<{ file?: string; contextId?: string; error?: unknown }> {
    const { client } = current;
    let contextId: string | undefined;
    let unsubscribe = () => {};
    try {
      contextId = contextReply.parse(await client.send("Target.createBrowserContext", { disposeOnDetach: false }, undefined, signal)).browserContextId;
      await client.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: contextId }, undefined, signal);
      const { targetId } = targetReply.parse(await client.send("Target.createTarget", { url: "about:blank", browserContextId: contextId }, undefined, signal));
      const { sessionId } = sessionReply.parse(await client.send("Target.attachToTarget", { targetId, flatten: true }, undefined, signal));
      const loaded = new Set<string>();
      let main = { id: targetId, url: "about:blank" };
      let navigations = 0;
      let notify = () => {};
      unsubscribe = client.on((event) => {
        if (event.sessionId !== sessionId) return;
        if (event.method === "Page.lifecycleEvent" && event.params.name === "load" && typeof event.params.loaderId === "string") {
          loaded.add(event.params.loaderId); notify();
        }
        if (event.method === "Page.frameNavigated") {
          const frame = frameEvent.safeParse(event.params.frame);
          if (frame.success && !frame.data.parentId) { main = { id: frame.data.id, url: frame.data.url }; navigations++; notify(); }
        }
      });
      await client.send("Page.enable", {}, sessionId, signal);
      await client.send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId, signal);
      await client.send("Page.bringToFront", {}, sessionId, signal);
      const nav = navigateReply.parse(await client.send("Page.navigate", { url }, sessionId, signal));
      const loaderId = nav.loaderId;
      if (nav.errorText || nav.isDownload || !loaderId) throw new BrowserRefusal("The research browser could not load the page.");
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => finish(new BrowserRefusal("The research page did not finish loading.")), 45_000);
        const aborted = () => finish(new BrowserRefusal(RUN_STOPPED));
        function finish(error?: Error) {
          clearTimeout(timer); signal?.removeEventListener("abort", aborted); notify = () => {};
          if (error) reject(error); else resolve();
        }
        notify = () => {
          if (main.url !== "about:blank" && !allowedEnd(main.url)) finish(new BrowserRefusal("The page ended on a refused host."));
          else if (loaded.has(loaderId)) finish();
        };
        void client.closed.then(() => finish(new BrowserRefusal("The research browser closed during the page load.")));
        signal?.addEventListener("abort", aborted, { once: true });
        if (signal?.aborted) aborted(); else notify();
      });
      if (!allowedEnd(main.url)) throw new BrowserRefusal("The page ended on a refused host.");
      const settled = { navigations, url: main.url };
      const check = async () => {
        const { executionContextId } = worldReply.parse(await client.send("Page.createIsolatedWorld", { frameId: main.id, worldName: PRINT_CHECK_WORLD }, sessionId, signal));
        const reply = evaluateReply.parse(await client.send("Runtime.evaluate", { expression: PRINT_CHECK, contextId: executionContextId, returnByValue: true }, sessionId, signal));
        const result = printCheckResult.safeParse(reply.result.value);
        if (reply.exceptionDetails !== undefined || !result.success) throw new BrowserRefusal("The page could not be checked for sign-in details, so it was not printed.");
        const refusal = printRefusal(result.data, signInHost);
        if (refusal) throw new BrowserRefusal(refusal);
      };
      await check();
      const pdf = pdfReply.parse(await client.send("Page.printToPDF", { printBackground: true, preferCSSPageSize: true }, sessionId, signal));
      await check();
      if (navigations !== settled.navigations || main.url !== settled.url) throw new BrowserRefusal("The page changed while it was printed.");
      if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
      const file = path.join(folder, "page.pdf");
      await fs.writeFile(file, Buffer.from(pdf.data, "base64"), { flag: "wx", mode: 0o600 });
      return { file, contextId };
    } catch (error) {
      return { contextId, error };
    } finally { unsubscribe(); }
  }

  async function print(url: string, { quarantine, signal }: PrintOptions): Promise<string> {
    let parsed: URL;
    try { parsed = new URL(url); } catch { throw new BrowserRefusal("Page snapshots need an allowed HTTPS host on port 443."); }
    if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password || !allowedPage(url)) {
      throw new BrowserRefusal("Page snapshots need an allowed HTTPS host on port 443.");
    }
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    const folder = await fs.realpath(quarantine);
    if (inside(await fs.realpath(root), folder) || !(await fs.stat(folder)).isDirectory()) throw new BrowserRefusal("Page quarantine must be a folder outside the repository.");
    const current = await start(signal);
    current.proxy.refresh();
    if (livePid(state) === undefined) throw new BrowserRefusal("The research browser exited before the page could load.");
    dispatch({ type: "work", host: parsed.hostname });
    const result = await snapshot(url, folder, current, signal);
    let cleaned = true;
    if (result.contextId) await current.client.send("Target.disposeBrowserContext", { browserContextId: result.contextId }).catch(() => { cleaned = false; });
    if (state.kind === "busy") dispatch({ type: "finish" });
    if (state.kind === "crashed" || (state.kind === "ready" && (!cleaned || current.client.isClosed()))) await stop().catch(() => {});
    scheduleIdle();
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    if (!result.file) throw result.error;
    return result.file;
  }

  const signInHosts = () => policy().rules.filter((rule) => rule.roles.some((role) => role === "signIn" || role === "library")).map((rule) => rule.host);
  // Every comparison of a URL's host with a rule's host, a listed host or a logged host uses this form, as the host policy and the wall do.
  const hostOf = (url: string) => { try { return canonicalHost(new URL(url).hostname); } catch { return ""; } };
  const pdfLink = (href: string) => { try { return /\.pdf$/i.test(new URL(href).pathname.replace(/;[^/]*/g, "")); } catch { return false; } };
  const signInPlace = (href: string) => { const host = hostOf(href); return host !== "" && (SIGN_IN_HOST.test(host) || signInHost(host)); };

  // Watches Browser download events and the folder's size for one call, so the open-copy and library routes share one capture and one cleanup.
  // With `elsewhere`, the call ignores a download whose frame it says is another browser context's; it keeps progress only for a download it kept or is still looking up.
  function watchDownloads(client: PipeClient, downloads: string, folder: string, limits: DownloadLimits, halt: AbortSignal, signal: AbortSignal | undefined, late: string, elsewhere?: (frameId: string) => Promise<boolean>, name: (url: string) => string = hostOf) {
    const begun: DownloadBegin[] = [];
    const progress = new Map<string, DownloadProgress>();
    // A download's owner is looked up one download at a time in event order, and the call neither takes a file nor reports its clean-up while a lookup runs.
    const looking = new Set<string>();
    let lookups = Promise.resolve();
    let pending = 0;
    let onDisk = 0;
    let notify = () => {};
    const seen = new Set<string>();
    let blind = false;
    const own = path.basename(downloads);
    let folderWatch: FSWatcher | undefined;
    try {
      folderWatch = watchFolder(downloads, (_event, entry) => { if (typeof entry === "string" && entry !== "" && entry !== own) seen.add(entry); });
      folderWatch.on("error", () => { blind = true; });
    } catch { blind = true; }
    const unsubscribe = client.on((event) => {
      if (event.sessionId !== undefined) return;
      if (event.method === "Browser.downloadWillBegin") {
        const parsed = downloadBegin.safeParse(event.params);
        const item = parsed.success ? parsed.data : { frameId: "", guid: "malformed", url: "", suggestedFilename: "" };
        if (!elsewhere) begun.push(item);
        else {
          looking.add(item.guid);
          pending++;
          lookups = lookups.then(async () => {
            if (item.frameId && await elsewhere(item.frameId).catch(() => false)) progress.delete(item.guid); else begun.push(item);
            looking.delete(item.guid);
            pending--;
            notify();
          });
        }
      } else if (event.method === "Browser.downloadProgress") {
        const parsed = downloadProgress.safeParse(event.params);
        if (!parsed.success || !(looking.has(parsed.data.guid) || begun.some((item) => item.guid === parsed.data.guid))) return;
        progress.set(parsed.data.guid, parsed.data);
      } else return;
      notify();
    });
    const sampler = setInterval(() => {
      void fs.readdir(downloads).then((names) => { for (const name of names) seen.add(name); return Promise.all(names.map((name) => fs.lstat(path.join(downloads, name)).then((stat) => stat.size, () => 0))); })
        .then((sizes) => { onDisk = sizes.reduce((sum, size) => sum + size, 0); notify(); }, () => {});
    }, 200);
    const wait = (done: () => boolean, ms: number, stop: AbortSignal = halt) => new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(() => finish(undefined, false), ms);
      const stopped = () => finish(new BrowserRefusal(signal?.aborted ? RUN_STOPPED : late));
      function finish(error?: Error, met = true) {
        clearTimeout(timeout); stop.removeEventListener("abort", stopped); notify = () => {};
        if (error) reject(error); else resolve(met);
      }
      notify = () => { if (done()) finish(); };
      void client.closed.then(() => finish(new BrowserRefusal("The research browser closed during the download.")));
      stop.addEventListener("abort", stopped, { once: true });
      if (stop.aborted) stopped(); else notify();
    });
    const tooLarge = (first: DownloadBegin) => {
      const state = progress.get(first.guid);
      return onDisk > limits.maxBytes || (state !== undefined && (state.totalBytes > limits.maxBytes || state.receivedBytes > limits.maxBytes));
    };
    // The call's download after `base` has ended once it completed or was cancelled, broke the cap, a second one began, or Chrome could not describe it.
    const ended = (base: number) => {
      const first = begun[base];
      if (first === undefined) return false;
      if (first.guid === "malformed" || namedWithPath(first.suggestedFilename) || begun.length > base + 1 || tooLarge(first)) return true;
      return (progress.get(first.guid)?.state ?? "inProgress") !== "inProgress";
    };
    // A call's own download is the first one after `base`; an earlier attempt's download has already ended, cancelled.
    const finish = async (base: number, refuse: (first: DownloadBegin) => Promise<string | null> = async () => null, stop: AbortSignal = halt): Promise<DownloadResult> => {
      const first = begun[base];
      if (first.guid === "malformed") return { kind: "refused", reason: "Chrome reported a download it could not describe, so it was stopped." };
      if (namedWithPath(first.suggestedFilename)) return { kind: "refused", reason: "The download named itself with a folder path, so it was stopped; the PDF is always saved as sources/papers/<key>.pdf." };
      const refusal = await refuse(first);
      if (refusal) return { kind: "refused", reason: refusal };
      await wait(() => pending === 0 && ended(base), limits.timeoutMs, stop);
      if (begun.length > base + 1) return { kind: "refused", reason: "The page started a second download, so both were stopped; one call takes one PDF." };
      if (tooLarge(first)) return { kind: "refused", reason: `The PDF is larger than ${limits.maxBytes} bytes, so its download was stopped.` };
      const done = progress.get(first.guid);
      if (done?.state !== "completed") return { kind: "none", reason: `The download from ${name(first.url)} was cancelled.` };
      const file = path.join(downloads, first.guid);
      if (done.filePath !== undefined && done.filePath !== file) return { kind: "refused", reason: "Chrome saved the download outside its quarantine folder, so it was refused." };
      const names = await fs.readdir(downloads);
      if (names.length !== 1 || names[0] !== first.guid) return { kind: "refused", reason: "The download folder held more than the one PDF, so it was refused." };
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.size > limits.maxBytes) return { kind: "refused", reason: `The download is not a regular file of at most ${limits.maxBytes} bytes.` };
      const target = path.join(folder, `open-copy-${randomUUID()}.pdf`);
      await fs.link(file, target);
      await fs.rm(file, { force: true });
      return { kind: "file", file: target, host: hostOf(first.url) };
    };
    // Chrome creates a download's folder after announcing it and before its first progress event, so the engine waits for that event before cancelling.
    // Cancelling then ends the downloads, and the engine waits until Chrome reports each one ended, so no announced download arrives after the folder is removed.
    const settle = async (cancel: () => Promise<boolean>): Promise<boolean> => {
      const until = (done: () => boolean) => new Promise<boolean>((resolve) => {
        const timeout = setTimeout(() => { notify = () => {}; resolve(false); }, 5000);
        notify = () => { if (done()) { clearTimeout(timeout); notify = () => {}; resolve(true); } };
        void client.closed.then(() => { clearTimeout(timeout); resolve(false); });
        notify();
      });
      await until(() => pending === 0 && begun.every((item) => item.guid === "malformed" || progress.has(item.guid)));
      if (!await cancel()) return false;
      return until(() => pending === 0 && begun.every((item) => item.guid !== "malformed" && ["completed", "canceled"].includes(progress.get(item.guid)?.state ?? "")));
    };
    // Chrome announces no download whose frame or tab is gone before its reply, yet that download still writes into the call's folder.
    // Such a file can be gone again before the last listing (Chrome deletes it when the dispose cancels it or the server cuts the reply), so every name the folder ever held counts.
    const explained = async (settleMs = 0) => {
      if (settleMs > 0) await new Promise((resolve) => setTimeout(resolve, settleMs));
      const names = await fs.readdir(downloads).catch(() => null);
      if (names === null || blind || pending > 0) return false;
      if (begun.some((item) => !["completed", "canceled"].includes(progress.get(item.guid)?.state ?? ""))) return false;
      const announced = new Set(begun.flatMap((item) => [item.guid, `${item.guid}.crdownload`]));
      return [...names, ...seen].every((name) => announced.has(name));
    };
    return { begun, progress, pending: () => pending, wait, ended, finish, settle, explained, poke: () => notify(), stop: () => { clearInterval(sampler); folderWatch?.close(); unsubscribe(); } };
  }

  async function downloadAttempt(copies: readonly string[], folder: string, downloads: string, current: Running, limits: DownloadLimits, signal?: AbortSignal): Promise<{ cleaned: boolean; result?: DownloadResult; error?: unknown }> {
    const { client } = current;
    let contextId: string | undefined;
    let unsubscribe = () => {};
    const deadline = new AbortController();
    const timer = setTimeout(() => deadline.abort(), limits.timeoutMs);
    const halt = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
    // A host that the listing, a page, a redirect or a download chose can spell words, so a reason names a host only when the host list names it.
    const named = (url: string) => {
      const found = hostOf(url);
      const rule = allowedEnd(url) ? policy().allowsHost(found, "browser-agent") : null;
      if (rule?.host === found) return found;
      return rule ? `a subdomain of ${rule.host}` : "a host outside the allowed research hosts";
    };
    // Chrome sends download events for every context on the pipe and names no context in them, and the call's session never hears of a frame inside an out-of-process frame or of a tab that the page opened.
    // So a download is another context's only when Chrome lists its frame as a tab or an out-of-process frame of that context; every other download is the call's own, also when Chrome lists no such frame or the lookup fails.
    let context: string | undefined;
    const elsewhere = async (frameId: string) => {
      const reply = targetsReply.safeParse(await client.send("Target.getTargets", {}, undefined, AbortSignal.timeout(5000)).catch(() => null));
      const found = reply.success ? reply.data.targetInfos.find((info) => info.targetId === frameId) : undefined;
      return found?.browserContextId !== undefined && found.browserContextId !== context;
    };
    const watch = watchDownloads(client, downloads, folder, limits, halt, signal, "The open copy did not arrive within the time limit.", elsewhere, named);
    const { begun, wait } = watch;
    const seconds = Math.round(limits.timeoutMs / 1000);
    // Disposing the context cancels its downloads.
    // The dispose has its own 5-second limit, because without it a Chrome that stops answering keeps the session busy until cdp.ts's 45-second command timer.
    const dispose = async () => {
      const ended = await watch.settle(async () => {
        if (!contextId) return true;
        const id = contextId;
        contextId = undefined;
        return client.send("Target.disposeBrowserContext", { browserContextId: id }, undefined, AbortSignal.timeout(5000)).then(() => true, () => false);
      });
      return ended && await watch.explained(FILE_SETTLE_MS);
    };
    try {
      contextId = context = contextReply.parse(await client.send("Target.createBrowserContext", { disposeOnDetach: false }, undefined, halt)).browserContextId;
      await client.send("Browser.setDownloadBehavior", { behavior: "allowAndName", browserContextId: contextId, downloadPath: downloads, eventsEnabled: true }, undefined, halt);
      const { targetId } = targetReply.parse(await client.send("Target.createTarget", { url: "about:blank", browserContextId: contextId }, undefined, halt));
      const { sessionId } = sessionReply.parse(await client.send("Target.attachToTarget", { targetId, flatten: true }, undefined, halt));
      const tab = { main: { id: targetId, url: "about:blank" } as { id: string; url: string; unreachable?: string }, loaded: new Set<string>(), navigations: 0 };
      unsubscribe = client.on((event) => {
        if (event.sessionId !== sessionId) return;
        if (event.method === "Page.lifecycleEvent" && event.params.name === "load" && typeof event.params.loaderId === "string") tab.loaded.add(event.params.loaderId);
        if (event.method === "Page.frameNavigated") {
          const frame = frameEvent.safeParse(event.params.frame);
          if (frame.success && !frame.data.parentId) { tab.main = { id: frame.data.id, url: frame.data.url, unreachable: frame.data.unreachableUrl }; tab.navigations++; }
        }
        watch.poke();
      });
      await client.send("Page.enable", {}, sessionId, halt);
      await client.send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId, halt);
      await client.send("Page.bringToFront", {}, sessionId, halt);
      const offList = (before: number) => tab.navigations > before && (Boolean(tab.main.unreachable) || !allowedEnd(tab.main.url));
      const reached = new Set<string>();
      const fetchCopy = async (url: string, hop: number): Promise<DownloadResult> => {
        const host = hostOf(url);
        const name = named(url);
        reached.add(host);
        tab.loaded.clear();
        const before = tab.navigations;
        const base = begun.length;
        const started = () => begun.length > base;
        const nav = navigateReply.parse(await client.send("Page.navigate", { url }, sessionId, halt));
        if (nav.isDownload) {
          if (!await wait(started, 5000)) return { kind: "none", reason: `${name} answered with a download that never began.` };
        } else if (nav.errorText) return { kind: "none", reason: `${name} did not load (${nav.errorText.slice(0, 60)}).` };
        else {
          const loaderId = nav.loaderId;
          await wait(() => started() || offList(before) || (loaderId !== undefined && tab.loaded.has(loaderId)), LOAD_WAIT_MS);
          if (!started() && !offList(before)) await wait(() => started() || offList(before), limits.startMs);
        }
        if (started()) return watch.finish(base);
        const end = tab.main.unreachable ?? tab.main.url;
        const landed = hostOf(end);
        if (landed) reached.add(landed);
        if (offList(before)) return { kind: "none", reason: `${name} sent the browser to a host outside the allowed research hosts.` };
        if (signInPlace(tab.main.url)) return { kind: "none", reason: `${name} asked for a sign-in.` };
        const { executionContextId } = worldReply.parse(await client.send("Page.createIsolatedWorld", { frameId: tab.main.id, worldName: PDF_LINK_WORLD }, sessionId, halt));
        const reply = evaluateReply.parse(await client.send("Runtime.evaluate", { expression: PDF_LINK, contextId: executionContextId, returnByValue: true }, sessionId, halt));
        if (started()) return watch.finish(base);
        const page = pdfLinkResult.safeParse(reply.result.value);
        const shown = pageKind(page.success ? page.data.title : "");
        const at = landed && landed !== host ? `${name} led to ${named(end)}, which` : name;
        const link = page.success ? page.data.pdf : null;
        if (hop === 0 && link && link !== url) {
          if (!openCopyUrls([link], allowedEnd).length || signInPlace(link)) return { kind: "none", reason: `${at} showed ${shown} with its PDF on a host outside the allowed research hosts.` };
          if (ownAccountPage(link)) return { kind: "none", reason: `${at} showed ${shown} with its PDF link on an account, profile, settings or sign-out page, so it was not opened.` };
          return fetchCopy(link, 1);
        }
        return { kind: "none", reason: `${at} showed ${shown} with no PDF.` };
      };
      const notes: string[] = [];
      let attempts = 0;
      for (const url of copies) {
        if (attempts >= DOWNLOAD_LIMITS.copies) break;
        if (reached.has(hostOf(url))) continue;
        attempts++;
        const outcome = await fetchCopy(url, 0);
        if (outcome.kind !== "none") return { cleaned: await dispose(), result: outcome };
        notes.push(outcome.reason);
      }
      return { cleaned: await dispose(), result: { kind: "none", reason: notes.join(" ") } };
    } catch (error) {
      const cleaned = await dispose();
      if (signal?.aborted || !deadline.signal.aborted) return { cleaned, error };
      return { cleaned, result: begun.length || watch.pending()
        ? { kind: "refused", reason: `The download did not finish within ${seconds} seconds, so it was stopped.` }
        : { kind: "none", reason: `No PDF arrived within ${seconds} seconds.` } };
    } finally { clearTimeout(timer); watch.stop(); unsubscribe(); }
  }

  async function download(urls: readonly string[], options: DownloadOptions): Promise<DownloadResult> {
    const { quarantine, signal } = options;
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    const listed = (url: string) => allowedEnd(url) && !signInPlace(url);
    // The context is cookie-less, but the rung still sends no request it chose to an address that the browse tab's own-account rule refuses.
    const copies = openCopyUrls(urls, (url) => listed(url) && !ownAccountPage(url));
    if (!copies.length) {
      if (openCopyUrls(urls, listed).length) return { kind: "none", reason: "Every listed open copy on an allowed host is an account, profile, settings or sign-out page, so none was opened." };
      return { kind: "none", reason: "No listed open copy is on an allowed research host." };
    }
    const folder = await fs.realpath(quarantine);
    if (inside(await fs.realpath(root), folder) || !(await fs.stat(folder)).isDirectory()) throw new BrowserRefusal("PDF quarantine must be a folder outside the repository.");
    const limits = { maxBytes: options.maxBytes ?? DOWNLOAD_LIMITS.bytes, timeoutMs: options.timeoutMs ?? DOWNLOAD_LIMITS.totalMs, startMs: options.startMs ?? DOWNLOAD_LIMITS.startMs };
    const downloads = await fs.mkdtemp(path.join(folder, "downloads-"));
    let attempt: Awaited<ReturnType<typeof downloadAttempt>>;
    try {
      const current = await start(signal);
      current.proxy.refresh();
      if (livePid(state) === undefined) throw new BrowserRefusal("The research browser exited before the page could load.");
      dispatch({ type: "work", host: hostOf(copies[0]) });
      try {
        attempt = await downloadAttempt(copies, folder, downloads, current, limits, signal);
      } finally {
        if (state.kind === "busy") dispatch({ type: "finish" });
      }
      if (state.kind === "crashed" || (state.kind === "ready" && (!attempt.cleaned || current.client.isClosed()))) await stop().catch(() => {});
      scheduleIdle();
    } finally { await fs.rm(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    if (attempt.error) throw attempt.error;
    return attempt.result!;
  }

  const roleOf = (host: string) => policy().roleOf(host);
  const libraryPlace = (href: string) => {
    try {
      const url = new URL(href);
      return url.protocol === "https:" && !url.port && !url.username && !url.password && policy().allowsHost(url.hostname, "browser-library") !== null && !signInPlace(href);
    } catch { return false; }
  };
  // Library content is a publisher page: a proxied host under the library proxy, or a read host, but never the proxy's own login host or a sign-in host.
  const contentPlace = (href: string) => libraryPlace(href) && !policy().rules.some((rule) => rule.roles.includes("library") && rule.host === hostOf(href));
  // Chrome reports each address the tab commits, but no redirect, so the tab came to a host from the institution's own sign-in only when the page it last committed was on the proxy's own host or a configured identity provider.
  const signInSource = (href: string | undefined) => {
    try {
      const { libraryProxy, libraryIdpHosts } = policy();
      if (!libraryProxy) return false;
      const url = new URL(href ?? "");
      return url.protocol === "https:" && !url.port && !url.username && !url.password && [libraryProxy.host, ...libraryIdpHosts].includes(canonicalHost(url.hostname));
    } catch { return false; }
  };
  const contentLoaded = (tab: LibraryTab) => {
    if (tab.main.unreachable || !contentPlace(tab.main.url)) { tab.contentSince = undefined; return false; }
    tab.contentSince ??= Date.now();
    return (tab.main.loader !== undefined && tab.loaded.has(tab.main.loader)) || Date.now() - tab.contentSince >= LOAD_WAIT_MS;
  };
  const libraryTarget = (raw: string): string | null => {
    const url = policy().allowsUrl(raw, "fetch");
    if (!url || url.protocol !== "https:" || url.port || signInPlace(url.href)) return null;
    url.hash = "";
    return url.href;
  };
  const outcomeReason: Readonly<Record<Handover["reason"], Readonly<Record<Exclude<HandoverOutcome, "reached" | "downloaded" | "stopped">, string>>>> = {
    "sign-in": {
      skipped: "The author skipped the library sign-in.",
      "window-closed": "The research window closed before the library sign-in finished.",
      backstop: "The library sign-in did not finish within 10 minutes.",
    },
    "pick-pdf": {
      skipped: "The author skipped picking the PDF in the research window.",
      "window-closed": "The research window closed before a PDF was picked.",
      backstop: "No PDF was picked in the research window within 10 minutes.",
    },
  };

  // The proxy channel is one for the whole browser, so every other tab closes before the library or author channel serves the library tab.
  async function closeOthers(current: Running, keep: string | null): Promise<boolean> {
    const list = await targetList(current);
    if (!list) return false;
    for (const info of list) {
      if (info.type === "page" && info.targetId !== keep) await current.client.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
    }
    return true;
  }

  // A minimised, maximised or full-screen window only returns to normal on the first bounds call and keeps its earlier bounds, so the bounds go again once it is normal (measured on Chrome 158).
  async function placeWindow(tab: LibraryTab, desk: DeskPlace): Promise<WindowSide | null> {
    const { side, bounds } = besideDesk(desk);
    const find = async () => windowReply.parse(await tab.client.send("Browser.getWindowForTarget", { targetId: tab.targetId }));
    try {
      const found = await find();
      await tab.client.send("Browser.setWindowBounds", { windowId: found.windowId, bounds });
      if ((found.bounds.windowState ?? "normal") === "normal") return side;
      for (let tries = 0; tries < WINDOW_RESTORE_TRIES; tries++) {
        const now = await find();
        if ((now.bounds.windowState ?? "normal") === "normal") {
          await tab.client.send("Browser.setWindowBounds", { windowId: now.windowId, bounds });
          return side;
        }
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      return null;
    } catch { return null; }
  }

  // The engine alone opens a hand-over, and only from the library route; it reads nothing from the page while the author holds the window.
  async function handOver(tab: LibraryTab, handover: Handover, signal: AbortSignal | undefined, runId: string | undefined, begin: () => Promise<void>, goal: () => boolean, profile: string): Promise<HandoverOutcome> {
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    if (runId !== undefined && skippedRuns.has(runId)) return "skipped";
    if (tab.closed || tab.client.isClosed()) return "window-closed";
    if (handover.reason === "sign-in") {
      await recordSignInRequested(profile, new Date(now()).toISOString());
      if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
      if (tab.closed || tab.client.isClosed()) return "window-closed";
    }
    const met: HandoverOutcome = handover.reason === "sign-in" ? "reached" : "downloaded";
    let settle: (outcome: HandoverOutcome) => boolean = () => false;
    const ended = new Promise<HandoverOutcome>((resolve) => { let done = false; settle = (outcome) => { if (done) return false; done = true; resolve(outcome); return true; }; });
    const stopped = () => settle("stopped");
    let failure: { error: unknown } | undefined;
    refusedHosts = [];
    let fronted = false;
    const show = async (desk?: DeskPlace): Promise<WindowShown | null> => {
      const side = desk ? await placeWindow(tab, desk) : null;
      try { await tab.client.send("Page.bringToFront", {}, tab.sessionId); } catch { return null; }
      fronted = true;
      return { side };
    };
    const revokeWindow = await tab.client.acquire("libraryWindow");
    dispatch({ type: "handover-open", handover });
    waiter = { id: handover.id, settle: (outcome) => { settle(outcome); }, show };
    tab.notify = () => { if (tab.closed) settle("window-closed"); else if (goal()) settle(met); };
    const backstop = setTimeout(() => settle("backstop"), library.backstopMs);
    const isOpen = () => state.kind === "author" && state.handover.id === handover.id;
    const quiet = setTimeout(() => { if (isOpen()) dispatch({ type: "handover-shown", id: handover.id }); }, library.quietMs);
    const forward = setTimeout(() => { if (isOpen() && !fronted) void show(); }, library.quietMs + library.deskMs);
    const tick = setInterval(() => tab.notify(), 1000);
    let outcome: HandoverOutcome = "window-closed";
    try {
      signal?.addEventListener("abort", stopped, { once: true });
      void tab.client.closed.then(() => settle("window-closed"));
      // The wait does not hang on the reload, so Skip, a stop or a closed window ends it while the page still loads.
      void begin().then(() => tab.notify(), (error: unknown) => { if (settle(signal?.aborted ? "stopped" : "window-closed")) failure = { error }; });
      outcome = await ended;
      if (failure && outcome !== "stopped") throw failure.error;
      if (outcome === "skipped" && runId !== undefined) {
        skippedRuns.add(runId);
        if (skippedRuns.size > SKIPPED_RUNS_KEPT) skippedRuns.delete(skippedRuns.values().next().value!);
      }
      return outcome;
    } finally {
      clearTimeout(backstop); clearTimeout(quiet); clearTimeout(forward); clearInterval(tick);
      signal?.removeEventListener("abort", stopped);
      tab.notify = () => {};
      waiter = undefined;
      try { await revokeWindow(); } finally {
        if (state.kind === "author" && state.handover.id === handover.id) dispatch({ type: "handover-close", id: handover.id, outcome });
      }
    }
  }

  async function libraryAttempt(proxy: LibraryProxyConfig, target: string, folder: string, downloads: string, current: Running, limits: DownloadLimits, signal?: AbortSignal, runId?: string): Promise<{ cleaned: boolean; result?: DownloadResult; error?: unknown }> {
    const { client } = current;
    const run = signal ?? new AbortController().signal;
    let revoke = () => {};
    let revokeTab = () => {};
    // A host that the DOI registrant, a page, a redirect or a download chose can spell words, so a library reason names a host only when the host list names it.
    const named = (host: string) => {
      const rule = host ? policy().allowsHost(host, "browser-library") : null;
      if (rule?.host === host) return host;
      return rule ? `a subdomain of ${rule.host}` : "a host outside the allowed library and research hosts";
    };
    const watch = watchDownloads(client, downloads, folder, limits, run, signal, "The library PDF did not arrive within the time limit.", undefined, (url) => named(hostOf(url)));
    // Each return awaits done(), because the finally block below stops the download watch that clean() waits on.
    const done = async (result: DownloadResult) => ({ cleaned: await clean(), result });
    const deadline = () => { const limit = AbortSignal.timeout(limits.timeoutMs); return signal ? AbortSignal.any([signal, limit]) : limit; };
    const libraryLate = `The library PDF did not finish within ${Math.round(limits.timeoutMs / 1000)} seconds, so it was stopped.`;
    const signInRefused = new Set<string>();
    const listen = (entry: EgressLog) => { if (entry.verdict === "host" && entry.host && entry.channel === "browser-library" && roleOf(entry.host) === "signIn") signInRefused.add(entry.host); };
    refusals.add(listen);
    let unsubscribe = () => {};
    let created: string | undefined;
    let tab: LibraryTab | undefined;
    let allowed = false;
    // Chrome 158 refuses a default-context command while no window is open, so one goes out only while the library tab is.
    const viaTab = (method: "Browser.setDownloadBehavior" | "Browser.cancelDownload", params: Record<string, unknown>, stop?: AbortSignal) =>
      tab && !tab.closed ? client.send(method, params, undefined, stop) : Promise.reject(new BrowserRefusal("The library tab is closed."));
    let signInChain = false;
    let publisherLoaded = false;
    const handover = (reason: Handover["reason"], host: string): Handover => reason === "sign-in"
      ? { id: randomUUID(), reason, goal: { kind: "reach-library-content" }, host, openedAt: new Date().toISOString(), shown: false }
      : { id: randomUUID(), reason, goal: { kind: "download-pdf" }, host, openedAt: new Date().toISOString(), shown: false };
    try {
      // The library tab is the one tab in the default context, where the saved sign-in lives; the grant allows it and its one attach for this call only.
      revokeTab = await client.acquire("libraryTab");
      // No stop signal here, so a tab Chrome creates is always known and closed again.
      const { targetId } = targetReply.parse(await client.send("Target.createTarget", { url: "about:blank" }));
      created = targetId;
      const { sessionId } = sessionReply.parse(await client.send("Target.attachToTarget", { targetId, flatten: true }));
      const opened: LibraryTab = tab = { client, targetId, sessionId, main: { id: targetId, url: "about:blank" }, frames: new Set([targetId]), loaded: new Set(), navigations: 0, closed: false, notify: () => {} };
      unsubscribe = client.on((event) => {
        if (event.sessionId === undefined) {
          if (event.method === "Target.detachedFromTarget" && event.params.sessionId === sessionId) opened.closed = true;
          else if (!event.method.startsWith("Browser.download")) return;
        } else if (event.sessionId !== sessionId) return;
        else if (event.method === "Page.lifecycleEvent" && event.params.name === "load" && typeof event.params.loaderId === "string") opened.loaded.add(event.params.loaderId);
        else if (event.method === "Page.frameNavigated") {
          const frame = libraryFrame.safeParse(event.params.frame);
          if (frame.success) {
            opened.frames.add(frame.data.id);
            if (!frame.data.parentId) {
              const from = opened.main.url;
              opened.main = { id: frame.data.id, url: frame.data.url, unreachable: frame.data.unreachableUrl, loader: frame.data.loaderId, from };
              opened.navigations++;
              // Only a host that the institution's own sign-in sent the tab to is named to the author, never one that Microsoft's page or a publisher page sent it to:
              // the tab came from the proxy's own host or a configured identity provider, and no publisher page has loaded since the sign-in began.
              if (!frame.data.unreachableUrl && contentPlace(frame.data.url)) { signInChain = false; publisherLoaded = true; }
              const host = hostOf(frame.data.unreachableUrl ?? "");
              if (state.kind === "author" && state.handover.reason === "sign-in" && signInChain && signInSource(from) && hostLabel(host) && policy().allowsHost(host, "browser-author") === null && !refusedHosts.includes(host) && refusedHosts.length < 5) refusedHosts.push(host);
            }
          }
        } else if (event.method === "Inspector.detached" || event.method === "Inspector.targetCrashed") opened.closed = true;
        opened.notify();
        watch.poke();
      });
      signal?.throwIfAborted();
      revoke = await client.acquire("libraryDownloads", downloads);
      allowed = true;
      await viaTab("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: downloads, eventsEnabled: true }, signal);
      await client.send("Page.enable", {}, sessionId, signal);
      await client.send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId, signal);
      await client.send("Page.bringToFront", {}, sessionId, signal);
      const fromTab = async (first: DownloadBegin): Promise<string | null> => {
        if (first.frameId && opened.frames.has(first.frameId)) return null;
        const list = first.frameId ? await targetList(current) : null;
        return list?.some((info) => info.targetId === first.frameId && info.openerId === targetId) ? null : "A download began outside the library tab, so it was stopped.";
      };
      const started = (base: number) => () => watch.begun.length > base;
      const left = (before: number) => opened.closed || (opened.navigations > before && Boolean(opened.main.unreachable));
      // Content counts only once the tab has stayed on it for settleMs, so a landing page that redirects is followed to its end.
      const settle = async (base: number) => {
        for (let round = 0; round < 4; round++) {
          const seen = opened.navigations;
          await watch.wait(() => started(base)() || opened.closed || opened.navigations !== seen, library.settleMs);
          if (started(base)() || opened.closed || opened.navigations === seen) return;
          await watch.wait(() => started(base)() || left(seen) || contentLoaded(opened), 45_000);
        }
      };

      // Landing: the proxy either passes a live sign-in straight to the publisher, or refuses the sign-in host it redirects to.
      const base = watch.begun.length;
      const before = opened.navigations;
      const proxiedUrl = (href: string) => `${proxy.loginPrefix}${href}`;
      const nav = navigateReply.parse(await client.send("Page.navigate", { url: proxiedUrl(target) }, sessionId, signal));
      const signInWanted = () => {
        const host = hostOf(opened.main.unreachable ?? "");
        return opened.navigations > before && host !== "" && signInRefused.has(host) ? host : null;
      };
      if (nav.isDownload) await watch.wait(started(base), 5000);
      else await watch.wait(() => started(base)() || left(before) || (!nav.errorText && contentLoaded(opened)), nav.errorText ? 3000 : 45_000);
      if (started(base)()) return await done(await watch.finish(base, fromTab, deadline()));
      const wanted = signInWanted();
      // A publisher page or a redirect it chose can send the tab to a sign-in host too, so a sign-in opens only when the tab came there from the proxy's own page and no publisher page has loaded since the engine's own navigation.
      if (wanted && (publisherLoaded || !signInSource(opened.main.from))) return await done({ kind: "none", reason: SIGN_IN_ELSEWHERE });
      if (wanted) {
        if (!await closeOthers(current, targetId)) return await done({ kind: "none", reason: "The research window's other tabs could not be listed, so the sign-in was not handed over." });
        // A publisher may answer the signed-in tab with the PDF itself: that download keeps the wide channel until it ends, under the route's cap, one-file rule and time limit.
        // A download that breaks a rule is cancelled before the hand-over ends, because narrowing the channel cuts its tunnel and Chrome then never reports it ended.
        const signInBase = watch.begun.length;
        let began: number | undefined;
        let cancelled: number | undefined;
        let late = false;
        const live = () => watch.begun.filter((item) => item.guid !== "malformed" && (watch.progress.get(item.guid)?.state ?? "inProgress") === "inProgress");
        const downloadEnded = () => {
          began ??= Date.now();
          if (cancelled === undefined) {
            if (!watch.ended(signInBase)) {
              if (Date.now() - began < limits.timeoutMs) return false;
              late = true;
            }
            const running = live();
            if (!running.length) return true;
            cancelled = Date.now();
            for (const item of running) void viaTab("Browser.cancelDownload", { guid: item.guid }).catch(() => {});
          }
          return !live().length || Date.now() - cancelled >= 5000;
        };
        signInChain = true;
        const outcome = await handOver(opened, handover("sign-in", wanted), signal, runId, async () => {
          await client.send("Page.navigate", { url: proxiedUrl(target) }, sessionId, signal);
        }, () => started(signInBase)() ? downloadEnded() : contentLoaded(opened), current.chrome.profile);
        if (outcome === "stopped") throw new BrowserRefusal(RUN_STOPPED);
        if (outcome !== "reached") return await done({ kind: "none", reason: outcomeReason["sign-in"][outcome as keyof typeof outcomeReason["sign-in"]] });
        if (started(signInBase)()) {
          if (late) return await done({ kind: "refused", reason: libraryLate });
          const result = await watch.finish(signInBase, fromTab, deadline());
          if (result.kind === "file" && contentPlace(watch.begun[signInBase].url)) {
            try { await completeSignIn(); }
            catch (error) {
              await fs.rm(result.file, { force: true });
              throw error;
            }
          }
          return await done(result);
        }
        await completeSignIn();
      } else if (opened.closed) {
        return await done({ kind: "none", reason: "The library tab closed before the publisher's page loaded." });
      } else if (opened.main.unreachable || nav.errorText) {
        const at = hostOf(opened.main.unreachable ?? "") || proxy.host;
        return await done({ kind: "none", reason: policy().allowsHost(at, "browser-library") ? `The research browser could not load ${named(at)}.` : "The library sent the browser to a host outside the allowed library and research hosts." });
      } else if (!contentPlace(opened.main.url)) {
        return await done({ kind: "none", reason: "The library did not lead to the publisher's page within 45 seconds." });
      }

      // Content: the one PDF link the page declares, checked on the library channel because EZproxy rewrites publisher hosts.
      const readLink = async () => {
        await settle(watch.begun.length);
        if (opened.closed || opened.main.unreachable || !contentPlace(opened.main.url)) return null;
        const { executionContextId } = worldReply.parse(await client.send("Page.createIsolatedWorld", { frameId: opened.main.id, worldName: PDF_LINK_WORLD }, sessionId, signal));
        const reply = evaluateReply.parse(await client.send("Runtime.evaluate", { expression: PDF_LINK, contextId: executionContextId, returnByValue: true }, sessionId, signal));
        return pdfLinkResult.safeParse(reply.result.value);
      };
      let page: Awaited<ReturnType<typeof readLink>>;
      try { page = await readLink(); }
      catch (error) {
        if (signal?.aborted || opened.closed) throw error;
        page = await readLink();
      }
      if (watch.begun.length > base) return await done(await watch.finish(base, fromTab, deadline()));
      if (opened.closed) return await done({ kind: "none", reason: "The library tab closed before its PDF was found." });
      if (page === null) {
        const moved = hostOf(opened.main.unreachable ?? opened.main.url);
        return await done({ kind: "none", reason: policy().allowsHost(moved, "browser-library") ? `The library page moved to ${named(moved)}, where it found no publisher page.` : "The library page moved to a host outside the allowed library and research hosts." });
      }
      const host = hostOf(opened.main.url);
      const at = named(host);
      const shown = pageKind(page.success ? page.data.title : "");
      const link = page.success ? page.data.pdf : null;
      let reason = `${at} showed ${shown} with no PDF link.`;
      if (link && !contentPlace(link)) reason = `${at} showed ${shown} with its PDF on a host outside the library and research hosts.`;
      else if (link && ownAccountPage(link)) reason = `${at} showed ${shown} with its PDF link on an account, profile, settings or sign-out page, so it was not opened.`;
      else if (link) {
        const pdfBase = watch.begun.length;
        const pdfBefore = opened.navigations;
        const halt = deadline();
        const off = () => opened.navigations > pdfBefore && (Boolean(opened.main.unreachable) || !libraryPlace(opened.main.url));
        lastLibraryDownload = Date.now();
        const pdfNav = navigateReply.parse(await client.send("Page.navigate", { url: roleOf(hostOf(link)) === "library" ? link : proxiedUrl(link) }, sessionId, signal));
        if (pdfNav.isDownload) await watch.wait(started(pdfBase), 5000, halt);
        else if (!pdfNav.errorText) {
          const loader = pdfNav.loaderId;
          await watch.wait(() => started(pdfBase)() || off() || (loader !== undefined && opened.loaded.has(loader)), LOAD_WAIT_MS, halt);
          if (!started(pdfBase)() && !off()) await watch.wait(() => started(pdfBase)() || off(), limits.startMs, halt);
        }
        if (started(pdfBase)()) return await done(await watch.finish(pdfBase, fromTab, halt));
        reason = `${at} showed ${shown}, and its PDF link gave no PDF.`;
      }

      // No PDF from the route: the author picks it in the window, and the engine captures that one download the same way.
      const pickBase = watch.begun.length;
      if (!await closeOthers(current, targetId)) return await done({ kind: "none", reason });
      const picked = await handOver(opened, handover("pick-pdf", host), signal, runId, async () => {}, started(pickBase), current.chrome.profile);
      if (picked === "stopped") throw new BrowserRefusal(RUN_STOPPED);
      if (picked !== "downloaded") return await done({ kind: "none", reason: `${reason} ${outcomeReason["pick-pdf"][picked as keyof typeof outcomeReason["pick-pdf"]]}` });
      lastLibraryDownload = Date.now();
      return await done(await watch.finish(pickBase, fromTab, deadline()));
    } catch (error) {
      const cleaned = await clean();
      if (signal?.aborted || !(error instanceof Error) || !/time limit/.test(error.message)) return { cleaned, error };
      return { cleaned, result: { kind: "refused", reason: libraryLate } };
    } finally {
      refusals.delete(listen);
      watch.stop();
      unsubscribe();
      try { await revoke(); } finally { await revokeTab(); }
    }

    async function completeSignIn() {
      if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
      await recordSignInCompleted(current.chrome.profile, new Date(now()).toISOString());
    }

    // Every download of the call ends, the default context denies downloads again and the library tab closes, also after a failure.
    async function clean(): Promise<boolean> {
      // Without the tab no default-context command can be sent, so Chrome stops and the next start denies downloads again.
      if (allowed && (!tab || tab.closed)) return false;
      let cleaned = !allowed || await watch.settle(async () => {
        let ok = true;
        for (const item of watch.begun) {
          if (item.guid === "malformed") { ok = false; continue; }
          if ((watch.progress.get(item.guid)?.state ?? "inProgress") === "inProgress") ok = await viaTab("Browser.cancelDownload", { guid: item.guid }).then(() => ok, () => false);
        }
        return ok;
      });
      // The deny comes before the folder check, so no download can begin after the check and write into the folder that is then removed.
      if (allowed) {
        if (!await viaTab("Browser.setDownloadBehavior", { behavior: "deny" }).then(() => true, () => false)) cleaned = false;
        // Chrome's file thread may still create a cancelled or an unannounced download's folder and file after the cancel or the deny is reported, so it settles before the check.
        await new Promise((resolve) => setTimeout(resolve, 400));
        if (!await watch.explained()) cleaned = false;
        // A download that began after the last cancel above is still running, so it stops Chrome.
        if (watch.begun.some((item) => !["completed", "canceled"].includes(watch.progress.get(item.guid)?.state ?? ""))) cleaned = false;
      }
      const opener = tab?.targetId ?? created;
      if (opener && !tab?.closed) {
        const list = await targetList(current);
        for (const info of list ?? []) if (info.type === "page" && info.openerId === opener) await client.send("Target.closeTarget", { targetId: info.targetId }).catch(() => {});
        await client.send("Target.closeTarget", { targetId: opener }).catch(() => {});
        if (tab) tab.closed = true;
      }
      return cleaned;
    }
  }

  async function libraryPdf(landing: string, options: LibraryOptions): Promise<DownloadResult> {
    const { quarantine, signal, runId } = options;
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    const proxy = policy().libraryProxy;
    if (!proxy) return { kind: "none", reason: LIBRARY_NOT_CONFIGURED };
    const target = libraryTarget(landing);
    if (!target) return { kind: "none", reason: "The paper's landing page is not an https page on an allowed research host, so the library was not asked." };
    // The proxy opens the landing's path in the signed-in tab, so a landing on an account or sign-out path is refused like a browse URL.
    if (ownAccountPage(target)) return { kind: "none", reason: "The paper's landing page is an account, profile, settings or sign-out page, so the library was not asked." };
    const folder = await fs.realpath(quarantine);
    if (inside(await fs.realpath(root), folder) || !(await fs.stat(folder)).isDirectory()) throw new BrowserRefusal("PDF quarantine must be a folder outside the repository.");
    const limits = { maxBytes: options.maxBytes ?? DOWNLOAD_LIMITS.bytes, timeoutMs: options.timeoutMs ?? DOWNLOAD_LIMITS.totalMs, startMs: options.startMs ?? DOWNLOAD_LIMITS.startMs };
    const gap = lastLibraryDownload + library.gapMs - Date.now();
    if (gap > 0) await pause(gap, signal);
    const current = await start(signal, "library");
    current.proxy.refresh();
    if (livePid(state) === undefined) throw new BrowserRefusal("The research browser exited before the library page could load.");
    if (!await closeOthers(current, null)) throw new BrowserRefusal("The research window's tabs could not be listed, so the library was not opened.");
    if (browse) browse.view = undefined;
    dispatch({ type: "library", host: proxy.host });
    let downloads: string | undefined;
    let attempt: Awaited<ReturnType<typeof libraryAttempt>>;
    try {
      downloads = await fs.mkdtemp(path.join(folder, "downloads-"));
      attempt = await libraryAttempt(proxy, target, folder, downloads, current, limits, signal, runId);
    } catch (error) {
      attempt = { cleaned: false, error };
    } finally {
      if (state.kind === "library") dispatch({ type: "finish" });
    }
    if (state.kind === "crashed" || (state.kind === "ready" && (!attempt.cleaned || current.client.isClosed()))) await stop().catch(() => {});
    scheduleIdle();
    if (downloads) await fs.rm(downloads, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    if (attempt.error instanceof CdpCommandError) throw new BrowserRefusal(LIBRARY_COMMAND_FAILED);
    if (attempt.error) throw attempt.error;
    return attempt.result!;
  }

  function pause(ms: number, signal?: AbortSignal): Promise<void> {
    return abortable(new Promise((resolve) => { setTimeout(resolve, ms); }), signal);
  }

  function until(tab: BrowseTab, done: () => boolean, signal?: AbortSignal, ms = 45_000): Promise<boolean> {
    return new Promise<boolean>((resolve, reject) => {
      const timer = setTimeout(() => finish(undefined, false), ms);
      const aborted = () => finish(new BrowserRefusal(RUN_STOPPED));
      function finish(error?: Error, met = true) {
        clearTimeout(timer); signal?.removeEventListener("abort", aborted); tab.notify = () => {};
        if (error) reject(error); else resolve(met);
      }
      tab.notify = () => {
        if (tab.closed) finish(new BrowserRefusal("The browse tab was closed. Open the page again with open_page."));
        else if (done()) finish();
      };
      void tab.client.closed.then(() => finish(new BrowserRefusal("The research browser closed during the page load.")));
      signal?.addEventListener("abort", aborted, { once: true });
      if (signal?.aborted) aborted(); else tab.notify();
    });
  }

  // A failed call forgets the context and never falls back to the default context, and cdp.ts refuses a tab without a context of its own anyway.
  async function signedOutContext(client: PipeClient, signal?: AbortSignal): Promise<string> {
    if (browseContext?.client === client) return browseContext.id;
    browseContext = undefined;
    let id: string | undefined;
    try {
      id = contextReply.parse(await client.send("Target.createBrowserContext", { disposeOnDetach: false }, undefined, signal)).browserContextId;
      await client.send("Browser.setDownloadBehavior", { behavior: "deny", browserContextId: id }, undefined, signal);
    } catch {
      if (id) await forgetContext(client, id);
      throw new BrowserRefusal(signal?.aborted ? RUN_STOPPED : NO_BROWSE_CONTEXT);
    }
    browseContext = { client, id };
    return id;
  }
  async function forgetContext(client: PipeClient, id: string) {
    if (browseContext?.client === client && browseContext.id === id) browseContext = undefined;
    await client.send("Target.disposeBrowserContext", { browserContextId: id }).catch(() => {});
  }

  async function browseTab(current: Running, signal?: AbortSignal): Promise<BrowseTab> {
    if (browse && !browse.closed && browse.client === current.client) return browse;
    if (browse?.closed && browse.client === current.client) await current.client.send("Target.closeTarget", { targetId: browse.targetId }).catch(() => {});
    browse?.unsubscribe();
    browse = undefined;
    const { client } = current;
    const contextId = await signedOutContext(client, signal);
    const creating = client.send("Target.createTarget", { url: "about:blank", browserContextId: contextId }).then((reply) => targetReply.parse(reply).targetId);
    let targetId: string;
    try { targetId = await abortable(creating, signal); }
    catch (error) {
      if (signal?.aborted) {
        void creating.then((created) => client.send("Target.closeTarget", { targetId: created })).catch(() => {});
        throw error;
      }
      await forgetContext(client, contextId);
      throw new BrowserRefusal(NO_BROWSE_CONTEXT);
    }
    let sessionId: string;
    try {
      sessionId = sessionReply.parse(await client.send("Target.attachToTarget", { targetId, flatten: true }, undefined, signal)).sessionId;
    } catch (error) {
      await client.send("Target.closeTarget", { targetId }).catch(() => {});
      throw signal?.aborted ? new BrowserRefusal(RUN_STOPPED) : error;
    }
    const tab: BrowseTab = { client, targetId, sessionId, main: { id: targetId, url: "about:blank" }, loading: false, loaded: new Set(), navigations: 0, closed: false, notify: () => {}, unsubscribe: () => {} };
    tab.unsubscribe = client.on((event) => {
      if (event.method === "Target.detachedFromTarget" && event.params.sessionId === sessionId) { tab.closed = true; tab.view = undefined; tab.notify(); return; }
      if (event.sessionId !== sessionId) return;
      if (event.method === "Page.lifecycleEvent" && event.params.name === "load" && typeof event.params.loaderId === "string") tab.loaded.add(event.params.loaderId);
      else if (event.method === "Page.frameNavigated") {
        const frame = frameEvent.safeParse(event.params.frame);
        if (frame.success && !frame.data.parentId) { tab.main = { id: frame.data.id, url: frame.data.url, unreachable: frame.data.unreachableUrl }; tab.navigations++; }
      } else if (event.method === "Page.navigatedWithinDocument") {
        if (event.params.frameId === tab.main.id && typeof event.params.url === "string") tab.main = { ...tab.main, url: event.params.url };
      } else if (event.method === "Page.frameStartedLoading" && event.params.frameId === tab.main.id) tab.loading = true;
      else if (event.method === "Page.frameStoppedLoading" && event.params.frameId === tab.main.id) tab.loading = false;
      else if (event.method === "Inspector.detached" || event.method === "Inspector.targetCrashed") { tab.closed = true; tab.view = undefined; }
      tab.notify();
    });
    try {
      await client.send("Page.enable", {}, sessionId, signal);
      await client.send("Page.setLifecycleEventsEnabled", { enabled: true }, sessionId, signal);
    } catch (error) {
      tab.unsubscribe();
      await client.send("Target.closeTarget", { targetId }).catch(() => {});
      throw error;
    }
    browse = tab;
    return tab;
  }

  async function evaluate(tab: BrowseTab, request: BrowseRequest, signal?: AbortSignal): Promise<unknown> {
    const { executionContextId } = worldReply.parse(await tab.client.send("Page.createIsolatedWorld", { frameId: tab.main.id, worldName: BROWSE_WORLD }, tab.sessionId, signal));
    const reply = evaluateReply.parse(await tab.client.send("Runtime.evaluate", {
      expression: browseExpression(request), contextId: executionContextId, returnByValue: true, ...(request.op === "settle" ? { awaitPromise: true } : {}),
    }, tab.sessionId, signal));
    if (reply.exceptionDetails !== undefined) throw new BrowserRefusal("The page could not be read.");
    return reply.result.value;
  }

  async function settle(tab: BrowseTab, signal?: AbortSignal) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const stopped = await until(tab, () => !tab.loading, signal, LOAD_WAIT_MS);
      try { await evaluate(tab, { op: "settle" }, signal); }
      catch (error) {
        if (signal?.aborted || tab.closed) throw error;
        await pause(250, signal);
        continue;
      }
      if (!tab.loading || !stopped) return;
    }
  }

  function placeRefusal(tab: BrowseTab): BrowseResult {
    tab.view = undefined;
    const host = hostOf(tab.main.unreachable ?? tab.main.url);
    if (tab.main.unreachable && allowedEnd(tab.main.unreachable)) return { kind: "refused", message: `The research browser could not load ${host}.` };
    return { kind: "refused", message: `The page went to ${host || "a page"} outside the allowed research hosts, so the wall refused it.` };
  }

  async function project(tab: BrowseTab, signal?: AbortSignal, note?: string): Promise<BrowseResult> {
    for (let attempt = 0; attempt < 3; attempt++) {
      if (tab.main.unreachable || !allowedEnd(tab.main.url)) return placeRefusal(tab);
      if (signInPlace(tab.main.url)) { tab.view = undefined; return { kind: "sign-in" }; }
      if (ownAccountPage(tab.main.url)) { tab.view = undefined; return { kind: "refused", message: OWN_ACCOUNT_PAGE }; }
      const epoch = ++views;
      let raw: unknown;
      try { raw = await evaluate(tab, { op: "view", epoch, signInHosts: signInHosts() }, signal); }
      catch (error) {
        if (signal?.aborted || tab.closed) throw error;
        await settle(tab, signal);
        continue;
      }
      const reply = viewReply.safeParse(raw);
      if (!reply.success) throw new BrowserRefusal("The page could not be read.");
      if (reply.data.kind === "sign-in") { tab.view = undefined; return { kind: "sign-in" }; }
      if (reply.data.kind === "own-account") { tab.view = undefined; return { kind: "refused", message: OWN_ACCOUNT_PAGE }; }
      if (canonicalHost(reply.data.host) !== hostOf(tab.main.url)) { await settle(tab, signal); continue; }
      if (ownAccountPage(`https://${reply.data.host}${reply.data.path}`)) { tab.view = undefined; return { kind: "refused", message: OWN_ACCOUNT_PAGE }; }
      tab.view = toPageView(reply.data, epoch);
      const said = stopNote(note, reply.data.stopped);
      return { kind: "view", view: tab.view, ...(said ? { note: said } : {}) };
    }
    throw new BrowserRefusal("The page kept changing, so it could not be read.");
  }

  async function navigate(tab: BrowseTab, url: string, signal?: AbortSignal): Promise<BrowseResult | null> {
    tab.loaded.clear();
    tab.loader = undefined;
    const before = tab.navigations;
    const nav = navigateReply.parse(await tab.client.send("Page.navigate", { url }, tab.sessionId, signal));
    if (nav.isDownload) return { kind: "refused", message: DOWNLOAD };
    if (nav.errorText) {
      await pause(200, signal);
      if (tab.navigations > before && tab.main.unreachable) return placeRefusal(tab);
      tab.view = undefined;
      return { kind: "refused", message: `The research browser could not load ${hostOf(url)}.` };
    }
    if (nav.loaderId) {
      const loaderId = tab.loader = nav.loaderId;
      const loaded = await until(tab, () => tab.loaded.has(loaderId) || (tab.navigations > before && (Boolean(tab.main.unreachable) || !allowedEnd(tab.main.url))), signal, LOAD_WAIT_MS);
      if (!loaded && !(await until(tab, () => tab.navigations > before, signal, 45_000 - LOAD_WAIT_MS))) throw new BrowserRefusal("The research page did not finish loading.");
    }
    return tab.main.unreachable || !allowedEnd(tab.main.url) ? placeRefusal(tab) : null;
  }
  const loadNote = (tab: BrowseTab, note?: string) => {
    const waiting = tab.loading || (tab.loader !== undefined && !tab.loaded.has(tab.loader)) ? STILL_LOADING : "";
    return [note, waiting].filter(Boolean).join(" ") || undefined;
  };

  async function browseWork(host: string, signal: AbortSignal | undefined, body: (current: Running) => Promise<BrowseResult>): Promise<BrowseResult> {
    if (signal?.aborted) throw new BrowserRefusal(RUN_STOPPED);
    const current = await start(signal);
    current.proxy.refresh();
    if (livePid(state) === undefined) throw new BrowserRefusal("The research browser exited before the page could load.");
    dispatch({ type: "work", host });
    const before = await targetIds(current);
    try { return withStrays(await body(current), await closeStrays(current, before)); }
    catch (error) {
      if (browse) browse.view = undefined;
      await closeStrays(current, before);
      throw signal?.aborted ? new BrowserRefusal(RUN_STOPPED) : error;
    }
    finally {
      if (state.kind === "busy") dispatch({ type: "finish" });
      scheduleIdle();
    }
  }

  async function targetList(current: Running) {
    try { return targetsReply.parse(await current.client.send("Target.getTargets", {})).targetInfos; } catch { return null; }
  }
  async function targetIds(current: Running): Promise<Set<string> | null> {
    const list = await targetList(current);
    return list ? new Set(list.map((info) => info.targetId)) : null;
  }
  // A page may open a tab when the author allowed pop-ups or clicked in the window.
  // Only a tab that the browse tab opened during this step is closed, so a tab the author opened between steps stays; without the first list, every tab the browse tab opened is closed.
  async function closeStrays(current: Running, before: Set<string> | null): Promise<number> {
    const tab = browse;
    if (!tab || tab.closed || tab.client !== current.client) return 0;
    const list = await targetList(current);
    const strays = (list ?? []).filter((info) => info.type === "page" && info.openerId === tab.targetId && !before?.has(info.targetId));
    for (const stray of strays) await tab.client.send("Target.closeTarget", { targetId: stray.targetId }).catch(() => {});
    return strays.length;
  }
  function withStrays(result: BrowseResult, closed: number): BrowseResult {
    if (!closed) return result;
    const said = `The page opened ${closed} new tab${closed === 1 ? "" : "s"} during this step, and ${closed === 1 ? "it was" : "they were"} closed.`;
    if (result.kind === "refused") return { ...result, message: `${result.message} ${said}` };
    return { ...result, note: result.note ? `${result.note} ${said}` : said };
  }

  async function openPage(url: string, { signal }: BrowseOptions = {}): Promise<BrowseResult> {
    const error = browseUrlError(url, allowedPage);
    if (error) return { kind: "refused", message: error };
    return browseWork(hostOf(url), signal, async (current) => {
      const tab = await browseTab(current, signal);
      await tab.client.send("Page.bringToFront", {}, tab.sessionId, signal);
      const refused = await navigate(tab, new URL(url).href, signal);
      if (refused) return refused;
      await settle(tab, signal);
      return project(tab, signal, loadNote(tab));
    });
  }

  type Kind = "l" | "b" | "s";
  async function act(ref: string, kinds: readonly Kind[], signal: AbortSignal | undefined, body: (tab: BrowseTab, epoch: number, label: string) => Promise<BrowseResult>): Promise<BrowseResult> {
    const match = REF_PATTERN.exec(ref);
    if (!match || !kinds.includes(match[2] as Kind)) return { kind: "refused", message: "That ref is not one this tool takes." };
    const tab = browse && !browse.closed && browse.client === launch?.client && livePid(state) !== undefined ? browse : undefined;
    const latest = tab?.view;
    if (!tab || !latest) return { kind: "refused", message: NO_BROWSE_TAB };
    const epoch = Number(match[1]);
    if (epoch !== latest.epoch) return { kind: "refused", message: `Ref ${ref} is from view ${epoch}, but the latest view is ${latest.epoch}. Use a ref from view ${latest.epoch}.` };
    const label = [...latest.links, ...latest.buttons, ...latest.searchFields].find((item) => item.ref === ref)?.label;
    if (label === undefined) return { kind: "refused", message: `View ${epoch} has no ref ${ref}.` };
    return browseWork(hostOf(tab.main.url), signal, async (current) => {
      if (current.client !== tab.client || tab.closed) return { kind: "refused", message: NO_BROWSE_TAB };
      return body(tab, epoch, label);
    });
  }

  async function inspect(tab: BrowseTab, ref: string, epoch: number, signal?: AbortSignal) {
    if (tab.main.unreachable || !allowedEnd(tab.main.url) || signInPlace(tab.main.url) || ownAccountPage(tab.main.url)) {
      return { kind: "changed" as const };
    }
    const before = tab.navigations;
    try {
      return actReply.parse(await evaluate(tab, { op: "inspect", ref, epoch, signInHosts: signInHosts() }, signal));
    } catch (error) {
      if (signal?.aborted || tab.closed || tab.client.isClosed()) throw error;
      if (tab.navigations !== before || error instanceof CdpCommandError || (error instanceof BrowserRefusal && error.message === "The research browser frame changed.")) {
        return { kind: "changed" as const };
      }
      throw error;
    }
  }

  async function unusable(tab: BrowseTab, reply: { kind: string }, ref: string, epoch: number, signal?: AbortSignal): Promise<BrowseResult | null> {
    if (reply.kind === "sign-in") { tab.view = undefined; return { kind: "sign-in" }; }
    if (reply.kind === "changed") {
      await settle(tab, signal);
      const fresh = await project(tab, signal);
      return fresh.kind === "view" ? { kind: "refused", message: `The page changed since view ${epoch}, so ${ref} was not used. Here is a fresh view.`, view: fresh.view } : fresh;
    }
    if (reply.kind === "stale") return { kind: "refused", message: `Ref ${ref} is from an earlier view.` };
    if (reply.kind === "refused" && "reason" in reply && reply.reason === "sign-out") return { kind: "refused", message: SIGN_OUT_CONTROL };
    if (reply.kind === "missing" || reply.kind === "gone") return { kind: "refused", message: `${ref} is no longer shown on the page.` };
    return null;
  }

  function linkRefusal(detail: { href?: string | null; changed?: boolean; download?: boolean; newTab?: boolean; submit?: string }, clicking: boolean): string | null {
    if (detail.changed) return "That link changed since the view, so it was not used. Ask for a fresh view with open_page.";
    if (!detail.href) return "That link has no web address.";
    if (detail.download || pdfLink(detail.href)) return DOWNLOAD;
    if (clicking && detail.newTab) return "That link opens a new tab; use follow with the same ref to open it in the browse tab.";
    if (clicking && detail.submit === "other") return "That link sits in a form that is not a search form; use follow with the same ref to open it.";
    if (!/^https:/i.test(detail.href)) return "That link is not https, so it was not opened.";
    if (signInPlace(detail.href)) return `That link goes to ${hostOf(detail.href)}, a sign-in host; the author signs in later.`;
    if (ownAccountPage(detail.href)) return OWN_ACCOUNT_LINK;
    if (!allowedEnd(detail.href)) return `That link goes to ${hostOf(detail.href) || "a page"} outside the allowed research hosts, so it was not opened.`;
    return null;
  }

  async function after(tab: BrowseTab, note: string | undefined, signal?: AbortSignal): Promise<BrowseResult> {
    tab.loader = undefined;
    await pause(300, signal);
    await settle(tab, signal);
    return project(tab, signal, loadNote(tab, note));
  }

  function follow(ref: string, { signal }: BrowseOptions = {}): Promise<BrowseResult> {
    return act(ref, ["l"], signal, async (tab, epoch, label) => {
      const reply = await inspect(tab, ref, epoch, signal);
      const stop = await unusable(tab, reply, ref, epoch, signal);
      if (stop) return stop;
      if (reply.kind !== "link") return { kind: "refused", message: "follow takes a link ref." };
      const refusal = linkRefusal(reply, false);
      if (refusal) return { kind: "refused", message: refusal };
      const refused = await navigate(tab, reply.href!, signal);
      if (refused) return refused;
      await settle(tab, signal);
      return project(tab, signal, loadNote(tab, `Followed ‘${label}’.`));
    });
  }

  function click(ref: string, { signal }: BrowseOptions = {}): Promise<BrowseResult> {
    return act(ref, ["l", "b"], signal, async (tab, epoch, label) => {
      const reply = await inspect(tab, ref, epoch, signal);
      const stop = await unusable(tab, reply, ref, epoch, signal);
      if (stop) return stop;
      let href: string | null = null;
      if (reply.kind === "link") {
        const refusal = linkRefusal(reply, true);
        if (refusal) return { kind: "refused", message: refusal };
        href = reply.href;
      } else if (reply.kind === "button") {
        if (reply.submit === "other") return { kind: "refused", message: "That button submits a form that is not a search form, so it was not pressed." };
        if (reply.newTab) return { kind: "refused", message: "That button opens a new tab, so it was not pressed." };
      } else return { kind: "refused", message: "click takes a button or link ref." };
      const done = actReply.parse(await evaluate(tab, { op: "click", ref, epoch, href, signInHosts: signInHosts() }, signal));
      const halt = await unusable(tab, done, ref, epoch, signal);
      if (halt) return halt;
      if (done.kind !== "clicked") return { kind: "refused", message: "The page changed before the click, so nothing was pressed." };
      const pressed = done.blocked ? `Clicked ‘${label}’; the page tried to submit a form that is not a search form, and that was stopped.` : `Clicked ‘${label}’.`;
      return after(tab, stopNote(pressed, done.stopped), signal);
    });
  }

  function typeSearch(ref: string, text: string, submit: boolean, { signal }: BrowseOptions = {}): Promise<BrowseResult> {
    const error = searchTextError(text);
    if (error) return Promise.resolve({ kind: "refused", message: error });
    return act(ref, ["s"], signal, async (tab, epoch, label) => {
      const reply = await inspect(tab, ref, epoch, signal);
      const stop = await unusable(tab, reply, ref, epoch, signal);
      if (stop) return stop;
      if (reply.kind !== "search" || !reply.search) return { kind: "refused", message: "That field is no longer a search field, so nothing was typed." };
      if (submit && !reply.form) return { kind: "refused", message: "That field sits in a form that is not a search form, so nothing was typed or submitted." };
      if (submit && !reply.enter) return { kind: "refused", message: NO_SEARCH_BOX };
      if (submit && reply.newTab) return { kind: "refused", message: SEARCH_TAB };
      const done = actReply.parse(await evaluate(tab, { op: "type", ref, epoch, text, submit, signInHosts: signInHosts() }, signal));
      const halt = await unusable(tab, done, ref, epoch, signal);
      if (halt) return halt;
      if (done.kind === "refused" && done.reason === "form") return { kind: "refused", message: "The search tried to submit a form that is not a search form, so that was stopped." };
      if (done.kind === "refused" && done.reason === "tab") return { kind: "refused", message: SEARCH_TAB };
      if (done.kind !== "typed") return { kind: "refused", message: "The page changed before typing, so the search was not run." };
      return after(tab, stopNote(`Typed ‘${text}’ into ‘${label}’${done.submitted ? " and submitted the search" : ""}.`, done.stopped), signal);
    });
  }

  const serial = <T>(body: () => Promise<T>): Promise<T> => {
    inFlight++;
    const next = queue.then(body).finally(() => { inFlight--; });
    queue = next.catch(() => {});
    return next;
  };
  const isIdle = () => inFlight === 0 && (state.kind === "stopped" || state.kind === "ready" || state.kind === "crashed");
  const api = {
    state: (): SessionState => ({ ...state }),
    isIdle,
    runWithClosedProfile: (body: () => Promise<void>): Promise<boolean> => {
      if (!isIdle()) return Promise.resolve(false);
      return serial(async () => {
        await stop(true);
        await body();
        return true;
      });
    },
    pid: () => livePid(state),
    watcherPid: () => livePid(state) === undefined ? undefined : launch?.watcher?.pid,
    log: () => launch?.proxy?.log() ?? [],
    tunnels: () => launch?.proxy?.active() ?? [],
    printPage: (url: string, options: PrintOptions) => serial(() => print(url, options)),
    downloadPdf: (urls: readonly string[], options: DownloadOptions) => serial(() => download(urls, options)),
    libraryPdf: (landing: string, options: LibraryOptions) => serial(() => libraryPdf(landing, options)),
    // The hand-over controls skip the queue, because the queued library call is the one waiting for them.
    session: (): SessionView => viewOf(state, refusedHosts),
    skipHandover: (id: string): boolean => {
      if (!waiter || waiter.id !== id) return false;
      waiter.settle("skipped");
      return true;
    },
    showWindow: async (id: string, desk?: DeskPlace): Promise<WindowShown | null> => {
      const current = waiter;
      return current && current.id === id ? current.show(desk) : null;
    },
    openPage: (url: string, options?: BrowseOptions) => serial(() => openPage(url, options)),
    follow: (ref: string, options?: BrowseOptions) => serial(() => follow(ref, options)),
    click: (ref: string, options?: BrowseOptions) => serial(() => click(ref, options)),
    typeSearch: (ref: string, text: string, submit: boolean, options?: BrowseOptions) => serial(() => typeSearch(ref, text, submit, options)),
    close: () => serial(() => stop()),
  };
  return api;
}
export type ResearchBrowser = ReturnType<typeof createResearchBrowser>;

const engineKey = Symbol.for("manuscript.research-browser");
function engines(): Map<string, ResearchBrowser> {
  const existing: unknown = Reflect.get(globalThis, engineKey);
  const map = existing instanceof Map ? existing : new Map<string, ResearchBrowser>();
  Reflect.set(globalThis, engineKey, map);
  return map;
}
export function researchBrowser(root: string): ResearchBrowser {
  const key = path.resolve(root);
  const engine = engines().get(key) ?? createResearchBrowser(key);
  engines().set(key, engine);
  return engine;
}
// The session routes read the engine a run made and never create one.
export function existingResearchBrowser(root: string): ResearchBrowser | undefined {
  return engines().get(path.resolve(root));
}
