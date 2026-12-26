import type { Readable, Writable } from "node:stream";
import type { GrantCoordinator, GrantKind } from "./signer-client";
import { z } from "zod";
import { PDF_LINK, PDF_LINK_WORLD } from "./open-copy";
import { BROWSE_WORLD, isBrowseExpression } from "./page-view";
import { PRINT_CHECK, PRINT_CHECK_WORLD } from "./print-check";
import { BrowserRefusal } from "./refusal";

const id = z.string().min(1).max(512);
const empty = z.object({}).strict();
const folder = z.string().min(2).max(1024).refine((value) => value.startsWith("/") && !/[\x00-\x1f]/.test(value) && !value.split("/").includes(".."));
const guid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
const point = z.number().int().min(-65_536).max(65_536);
const extent = z.number().int().min(1).max(32_768);
const methods = {
  "Browser.setDownloadBehavior": z.union([
    z.object({ behavior: z.literal("deny"), browserContextId: id.optional() }).strict(),
    z.object({ behavior: z.literal("allowAndName"), browserContextId: id.optional(), downloadPath: folder, eventsEnabled: z.literal(true) }).strict(),
  ]),
  "Browser.cancelDownload": z.object({ guid }).strict(),
  "Browser.getWindowForTarget": z.object({ targetId: id }).strict(),
  // No window state is ever asked for: the bounds call alone brings a minimised, maximised or full-screen window back to normal (measured on Chrome 158).
  "Browser.setWindowBounds": z.object({ windowId: z.number().int().positive(), bounds: z.object({ left: point, top: point, width: extent, height: extent }).strict() }).strict(),
  // While a context made with disposeOnDetach holds a tab, Chrome does not exit when its pipe closes (not within 25 s, measured on Chrome 158), so a server that stopped without stopping the engine
  // left Chrome to the parent watch's signal, which lost a fresh sign-in; with disposeOnDetach false Chrome exited by itself in 4.9 and 5.3 s.
  "Target.createBrowserContext": z.object({ disposeOnDetach: z.literal(false) }).strict(),
  "Target.disposeBrowserContext": z.object({ browserContextId: id }).strict(),
  "Target.createTarget": z.object({ url: z.literal("about:blank"), browserContextId: id.optional() }).strict(),
  "Target.attachToTarget": z.object({ targetId: id, flatten: z.literal(true) }).strict(),
  "Target.closeTarget": z.object({ targetId: id }).strict(),
  "Target.getTargets": empty,
  "Page.enable": empty,
  "Page.setLifecycleEventsEnabled": z.object({ enabled: z.literal(true) }).strict(),
  "Page.navigate": z.object({ url: z.url().startsWith("https:").max(16_384) }).strict(),
  "Page.bringToFront": empty,
  "Page.createIsolatedWorld": z.object({ frameId: id, worldName: z.enum([PRINT_CHECK_WORLD, BROWSE_WORLD, PDF_LINK_WORLD]) }).strict(),
  "Runtime.evaluate": z.union([
    z.object({ expression: z.literal(PRINT_CHECK), contextId: z.number().int().positive(), returnByValue: z.literal(true) }).strict(),
    z.object({ expression: z.literal(PDF_LINK), contextId: z.number().int().positive(), returnByValue: z.literal(true) }).strict(),
    z.object({ expression: z.string().max(64 * 1024).refine(isBrowseExpression), contextId: z.number().int().positive(), returnByValue: z.literal(true), awaitPromise: z.literal(true).optional() }).strict(),
  ]),
  "Page.printToPDF": z.object({ printBackground: z.boolean(), preferCSSPageSize: z.boolean() }).strict(),
} as const;
// Chrome's own error text can carry page content, so only its code is kept and the message stays fixed.
export class CdpCommandError extends BrowserRefusal {
  constructor(readonly code: number) { super(`Research browser command failed (${code}).`); }
}

export type CdpMethod = keyof typeof methods;
const allowed = (name: string): name is CdpMethod => Object.hasOwn(methods, name);
export const ALLOWED_CDP_METHODS: readonly CdpMethod[] = Object.freeze(Object.keys(methods) as CdpMethod[]);
const MAX_MESSAGE = 145 * 1024 * 1024;
const message = z.object({
  id: z.number().int().positive().optional(), sessionId: id.optional(),
  method: z.string().max(256).optional(), params: z.record(z.string(), z.unknown()).optional(),
  result: z.record(z.string(), z.unknown()).optional(),
  error: z.object({ code: z.number(), message: z.string() }).optional(),
});
export type CdpEvent = { method: string; sessionId?: string; params: Record<string, unknown> };
type LibraryTabGrant = { opened: boolean; attached: boolean; target?: string };
type LibraryWindowGrant = { target: string; windowId?: number };

export function pipeClient(input: Writable, output: Readable, coordinator?: GrantCoordinator) {
  let parent: string | undefined;
  let sequence = 0;
  let chunks: Buffer[] = [];
  let size = 0;
  let ended = false;
  // Runtime.evaluate may run only in an isolated world that this client created, keyed by session and context id.
  const worlds = new Map<string, { name: string; frame: string }>();
  const sessions = new Map<string, { target: string; library: LibraryTabGrant | null; revision: number; frames: Map<string, number> }>();
  const closableTargets = new Set<string>();
  let startup = true;
  const clearWorlds = (session: string, frame?: string) => {
    for (const [key, value] of worlds) {
      if (key.startsWith(session + "\0") && (frame === undefined || value.frame === frame)) worlds.delete(key);
    }
  };
  const world = (sessionId: string | undefined, contextId: unknown) => `${sessionId ?? ""}\0${String(contextId)}`;
  // A tab opens only in a browser context that this client created and has not disposed, and the client attaches only to a tab it created, so no session of the engine reaches the default context, which holds the profile's saved sign-ins.
  // Downloads may be allowed only in such a context too, or in the profile's default context into the one folder of an open library grant.
  const contexts = new Set<string>();
  const targets = new Map<string, string>();
  let libraryFolder: string | null = null;
  const seenDownloads = new Set<string>();
  // The one exception is the library tab: while a library tab grant is open, one tab may open in the default context, where the saved library sign-in lives, and the client may attach to it once.
  let libraryTab: LibraryTabGrant | null = null;
  // During a hand-over the client may find the library tab's window and move only that window; the grant holds no longer than the library tab's grant.
  let libraryWindow: LibraryWindowGrant | null = null;
  const placing = () => libraryWindow !== null && libraryTab?.target === libraryWindow.target ? libraryWindow : null;
  let markClosed = () => {};
  const closed = new Promise<void>((resolve) => { markClosed = resolve; });
  const pending = new Map<number, { resolve(value: Record<string, unknown>): void; reject(error: Error): void; clean(): void }>();
  const listeners = new Set<(event: CdpEvent) => void>();
  const close = () => {
    if (ended) return;
    ended = true;
    for (const call of pending.values()) { call.clean(); call.reject(new BrowserRefusal("The research browser pipe closed.")); }
    pending.clear();
    listeners.clear();
    output.off("data", receive);
    chunks = []; size = 0;
    worlds.clear(); contexts.clear(); targets.clear(); sessions.clear(); closableTargets.clear();
    markClosed();
  };
  const deliver = (raw: string) => {
    let data: z.infer<typeof message>;
    try { data = message.parse(JSON.parse(raw)); }
    catch { close(); return; }
    if (data.id !== undefined) {
      const call = pending.get(data.id);
      if (!call) return;
      pending.delete(data.id);
      call.clean();
      if (data.error) call.reject(new CdpCommandError(data.error.code));
      else if (data.result) call.resolve(data.result);
      else { call.reject(new BrowserRefusal("Invalid research browser reply.")); close(); }
    } else if (data.method) {
      if (data.method === "Page.frameNavigated" && data.sessionId) {
        const frame = z.object({ id, parentId: id.optional() }).safeParse(data.params?.frame);
        if (frame.success) {
          const entry = sessions.get(data.sessionId);
          const { id, parentId } = frame.data;
          clearWorlds(data.sessionId, parentId ? id : undefined);
          if (entry) {
            if (parentId) entry.frames.set(id, (entry.frames.get(id) ?? 0) + 1);
            else { entry.revision++; entry.frames.clear(); entry.frames.set(id, 0); }
          }
        }
      }
      const detached = data.method === "Target.detachedFromTarget" ? data.params?.sessionId :
        ["Inspector.detached", "Inspector.targetCrashed"].includes(data.method) ? data.sessionId : undefined;
      if (typeof detached === "string") { clearWorlds(detached); sessions.delete(detached); }
      if (data.method === "Browser.downloadWillBegin" && typeof data.params?.guid === "string") seenDownloads.add(data.params.guid);
      for (const listener of listeners) listener({ method: data.method, sessionId: data.sessionId, params: data.params ?? {} });
    } else close();
  };
  // Only the new chunk is scanned for the NUL byte and a message is joined once, so a large reply costs linear time.
  const receive = (chunk: Buffer) => {
    let start = 0;
    for (let end; !ended && (end = chunk.indexOf(0, start)) >= 0; start = end + 1) {
      if (size + end - start > MAX_MESSAGE) return close();
      const piece = chunk.subarray(start, end);
      const raw = (chunks.length ? Buffer.concat([...chunks, piece]) : piece).toString("utf8");
      chunks = []; size = 0;
      deliver(raw);
    }
    if (ended || start === chunk.length) return;
    chunks.push(chunk.subarray(start));
    size += chunk.length - start;
    if (size > MAX_MESSAGE) close();
  };
  output.on("data", receive);
  output.on("end", close);
  output.on("error", close);
  input.on("error", close);
  const client = {
    async acquire(kind: GrantKind, folder?: string): Promise<() => Promise<void>> {
      const local = kind === "libraryTab" ? client.grantLibraryTab() :
        kind === "libraryWindow" ? client.grantLibraryWindow() : client.grantLibraryDownloads(folder!);
      let id: string | undefined;
      try { id = await coordinator?.acquire(kind, kind === "libraryTab" ? undefined : parent, folder); }
      catch (error) { local(); throw error; }
      if (kind === "libraryTab") parent = id;
      return async () => {
        local();
        if (kind === "libraryTab" && parent === id) parent = undefined;
        if (id) await coordinator!.revoke(id);
      };
    },
    close,
    closed,
    // Opens the default context's downloads for one library call; the caller sends deny and calls the returned revoke when the call ends.
    grantLibraryDownloads(downloadPath: string): () => void {
      if (libraryFolder !== null || !folder.safeParse(downloadPath).success) throw new BrowserRefusal("A library download grant is already open or its folder is invalid.");
      libraryFolder = downloadPath;
      let open = true;
      return () => { if (open && libraryFolder === downloadPath) libraryFolder = null; open = false; };
    },
    // Lets one library call open its one tab in the default context and attach to it once; the caller calls the returned revoke when the call ends.
    grantLibraryTab(): () => void {
      if (libraryTab !== null) throw new BrowserRefusal("A library tab grant is already open.");
      const grant: LibraryTabGrant = { opened: false, attached: false };
      libraryTab = grant;
      return () => { if (libraryTab === grant) libraryTab = null; };
    },
    // Lets one hand-over place the attached library tab's window; the caller calls the returned revoke when the hand-over ends.
    grantLibraryWindow(): () => void {
      if (placing() !== null || libraryTab?.target === undefined || !libraryTab.attached) throw new BrowserRefusal("A library window grant is already open, or no library tab is attached.");
      const grant: LibraryWindowGrant = { target: libraryTab.target };
      libraryWindow = grant;
      return () => { if (libraryWindow === grant) libraryWindow = null; };
    },
    isClosed: () => ended,
    on(listener: (event: CdpEvent) => void) { listeners.add(listener); return () => { listeners.delete(listener); }; },
    send(method: CdpMethod, params: Record<string, unknown> = {}, sessionId?: string, signal?: AbortSignal): Promise<Record<string, unknown>> {
      if (!allowed(method)) return Promise.reject(new BrowserRefusal("That CDP method is not allowed."));
      const session = sessionId === undefined ? undefined : sessions.get(sessionId);
      const revision = session?.revision;
      const frame = String(params.frameId), frameRevision = session?.frames.get(frame);
      try {
        methods[method].parse(params); if (sessionId !== undefined) id.parse(sessionId);
        const viaSession = method.startsWith("Page.") || method === "Runtime.evaluate";
        if ((coordinator && viaSession && !session) || (!viaSession && sessionId !== undefined)) throw new Error("invalid session");
        if (session?.library && (session.library !== libraryTab || method === "Page.printToPDF" ||
          (method === "Page.createIsolatedWorld" && params.worldName !== PDF_LINK_WORLD))) throw new Error("library session");
        if (coordinator && method === "Page.createIsolatedWorld" && !session?.frames.has(String(params.frameId))) throw new Error("unknown frame");
        if (method === "Runtime.evaluate") {
          const name = params.expression === PRINT_CHECK ? PRINT_CHECK_WORLD : params.expression === PDF_LINK ? PDF_LINK_WORLD : BROWSE_WORLD;
          if (worlds.get(world(sessionId, params.contextId))?.name !== name) throw new Error("wrong world");
        }
        if (coordinator && method === "Target.closeTarget" && !targets.has(String(params.targetId)) && !closableTargets.has(String(params.targetId)) &&
          params.targetId !== libraryTab?.target) throw new Error("unknown target");
        if (coordinator && method === "Target.disposeBrowserContext" && !contexts.has(String(params.browserContextId))) throw new Error("unknown context");
        if (coordinator && method === "Browser.setDownloadBehavior" && params.browserContextId !== undefined && !contexts.has(String(params.browserContextId))) throw new Error("unknown context");
        if (method === "Browser.setDownloadBehavior" && params.behavior !== "deny") {
          if (params.browserContextId === undefined ? libraryFolder === null || params.downloadPath !== libraryFolder : !contexts.has(String(params.browserContextId))) throw new BrowserRefusal("context");
        }
        if (method === "Browser.cancelDownload" && !seenDownloads.has(String(params.guid))) throw new BrowserRefusal("download");
        if (method === "Target.createTarget" && (params.browserContextId === undefined ? libraryTab === null || libraryTab.opened : !contexts.has(String(params.browserContextId)))) throw new Error("unknown context");
        if (method === "Target.attachToTarget" && !targets.has(String(params.targetId)) && !(libraryTab?.target !== undefined && libraryTab.target === params.targetId && !libraryTab.attached)) throw new Error("unknown target");
        if (method === "Browser.getWindowForTarget" && (sessionId !== undefined || placing()?.target !== params.targetId)) throw new Error("not the library window");
        if (method === "Browser.setWindowBounds" && (sessionId !== undefined || placing()?.windowId !== params.windowId)) throw new Error("not the library window");
        signal?.throwIfAborted();
      } catch { return Promise.reject(new BrowserRefusal(signal?.aborted ? "The agent run is no longer working." : "Invalid research browser command.")); }
      if (ended) return Promise.reject(new BrowserRefusal("The research browser pipe is closed."));
      const initial = method === "Target.getTargets" && startup;
      if (initial || method === "Target.createTarget" || method === "Target.createBrowserContext") startup = false;
      const attachedGrant = method === "Target.attachToTarget" && libraryTab?.target === params.targetId ? libraryTab : null;
      if (method === "Target.disposeBrowserContext" || method === "Target.closeTarget") {
        for (const [id, tab] of sessions) if (method === "Target.closeTarget" ? tab.target === params.targetId : targets.get(tab.target) === params.browserContextId) {
          clearWorlds(id); sessions.delete(id);
        }
      }
      if (method === "Target.disposeBrowserContext") {
        contexts.delete(String(params.browserContextId));
        for (const [target, context] of targets) if (context === params.browserContextId) targets.delete(target);
      }
      if (method === "Target.closeTarget") { targets.delete(String(params.targetId)); closableTargets.delete(String(params.targetId)); }
      const grant = method === "Target.createTarget" && params.browserContextId === undefined ? libraryTab : null;
      if (grant) grant.opened = true;
      if (method === "Target.attachToTarget" && libraryTab?.target !== undefined && libraryTab.target === params.targetId) libraryTab.attached = true;
      const finding = method === "Browser.getWindowForTarget" ? libraryWindow : null;
      const reply = new Promise<Record<string, unknown>>((resolve, reject) => {
        if (sequence >= 2 ** 30 - 1 || pending.size >= 128) { close(); reject(new BrowserRefusal("The research browser pipe closed.")); return; }
        const callId = ++sequence;
        const written = Promise.withResolvers<void>();
        const cancel = () => {
          if (coordinator && ["Target.createBrowserContext", "Target.createTarget", "Target.attachToTarget"].includes(method)) void written.promise.then(() => coordinator.abandon(callId)).catch(close);
          pending.get(callId)?.clean(); pending.delete(callId);
          reject(new BrowserRefusal(signal?.aborted ? "The agent run is no longer working." : "The research browser command timed out."));
        };
        const timer = setTimeout(cancel, 45_000);
        const clean = () => { clearTimeout(timer); signal?.removeEventListener("abort", cancel); };
        pending.set(callId, { resolve, reject, clean });
        signal?.addEventListener("abort", cancel, { once: true });
        input.write(JSON.stringify({ id: callId, method, params, ...(sessionId ? { sessionId } : {}) }) + "\0", (error) => { if (error) close(); else written.resolve(); });
      });
      return reply.then((result) => {
        if (ended) return result;
        if (method === "Target.getTargets" && Array.isArray(result.targetInfos)) for (const info of result.targetInfos) {
          if (info?.type === "page" && typeof info.targetId === "string" && (initial || targets.has(info.openerId) || (libraryTab?.target && info.openerId === libraryTab.target))) closableTargets.add(info.targetId);
        }
        if (method === "Target.attachToTarget" && typeof result.sessionId === "string" && (!attachedGrant || libraryTab === attachedGrant)) {
          sessions.set(result.sessionId, { target: String(params.targetId), library: attachedGrant, revision: 0, frames: new Map() });
        }
        if (method === "Page.createIsolatedWorld" && typeof result.executionContextId === "number") {
          if (session && (sessions.get(sessionId!) !== session || session.revision !== revision || session.frames.get(frame) !== frameRevision)) {
            throw new BrowserRefusal("The research browser frame changed.");
          }
          worlds.set(world(sessionId, result.executionContextId), { name: String(params.worldName), frame });
        }
        if (method === "Target.createBrowserContext" && typeof result.browserContextId === "string") contexts.add(result.browserContextId);
        const context = String(params.browserContextId);
        if (method === "Target.createTarget" && typeof result.targetId === "string" && contexts.has(context)) targets.set(result.targetId, context);
        if (grant && grant === libraryTab && typeof result.targetId === "string") grant.target = result.targetId;
        if (finding && finding === placing() && Number.isSafeInteger(result.windowId) && Number(result.windowId) > 0) finding.windowId = Number(result.windowId);
        return result;
      });
    },
  };
  return client;
}
export type PipeClient = ReturnType<typeof pipeClient>;
