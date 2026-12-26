import fs from "node:fs";
import { PassThrough } from "node:stream";
import { expect, it } from "vitest";
import { BrowserRefusal } from "./refusal";
import { ALLOWED_CDP_METHODS, CdpCommandError, pipeClient, type CdpMethod } from "./cdp";
import { chromeArgs } from "./chrome-host";
import { contractDigest } from "./signer-client";
import { PDF_LINK, PDF_LINK_WORLD } from "./open-copy";
import { BROWSE_FUNCTION, BROWSE_WORLD, browseExpression, type BrowseRequest } from "./page-view";
import { PRINT_CHECK, PRINT_CHECK_WORLD } from "./print-check";

it("rejects a Chrome error with a CdpCommandError that carries the code and keeps the message", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  try {
    const refused = cdp.send("Target.getTargets");
    output.write('{"id":1,"error":{"code":-32000,"message":"Browser context management is not supported."}}\0');
    const error = await refused.then(() => null, (thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(CdpCommandError);
    expect(error).toBeInstanceOf(BrowserRefusal);
    expect(error).toMatchObject({ code: -32000, message: "Research browser command failed (-32000)." });
  } finally { cdp.close(); }
});

it("frames pipe messages, matches partial replies and refuses every unlisted method before writing", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  try {
    for (const method of ["DOM.getDocument", "Input.insertText", "Network.getCookies", "Network.enable", "Storage.getCookies", "Accessibility.getFullAXTree",
      "Fetch.enable", "Fetch.continueRequest", "Fetch.failRequest", "Fetch.disable", "Page.captureScreenshot", "toString"]) {
      await expect(cdp.send(method as CdpMethod)).rejects.toThrow("not allowed");
    }
    expect(sent).toBe("");
    // The Runtime.evaluate cases use a world this client created, so only their parameters can refuse them.
    const world = cdp.send("Page.createIsolatedWorld", { frameId: "frame", worldName: PRINT_CHECK_WORLD }, "session");
    output.write('{"id":1,"result":{"executionContextId":3}}\0');
    await expect(world).resolves.toEqual({ executionContextId: 3 });
    const written = sent;
    const cases: [CdpMethod, Record<string, unknown>, string?][] = [
      ["Browser.setDownloadBehavior", { behavior: "allow", downloadPath: "/tmp/downloads" }],
      ["Browser.setDownloadBehavior", { behavior: "allowAndName" }],
      ["Browser.setDownloadBehavior", { behavior: "deny", downloadPath: "/tmp/downloads" }],
      ["Browser.setDownloadBehavior", { behavior: "deny", eventsEnabled: true }],
      ["Browser.cancelDownload", { guid: "../escape" }],
      ["Browser.cancelDownload", { guid: "0b9f5a1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b" }],
      ["Browser.cancelDownload", { guid: "0b9f5a1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b", browserContextId: "context" }],
      ["Browser.getWindowForTarget", {}],
      ["Browser.getWindowForTarget", { targetId: "" }],
      ["Browser.setWindowBounds", { windowId: 7, bounds: { windowState: "minimized" } }],
      ["Browser.setWindowBounds", { windowId: 7, bounds: { left: 0, top: 0, width: 800, height: 600, windowState: "normal" } }],
      ["Browser.setWindowBounds", { windowId: 7, bounds: { left: 0, top: 0 } }],
      ["Browser.setWindowBounds", { windowId: "7", bounds: { left: 0, top: 0, width: 800, height: 600 } }],
      ["Target.createBrowserContext", { disposeOnDetach: false, proxyServer: "direct://" }],
      ["Target.createBrowserContext", { disposeOnDetach: false, proxyBypassList: "*" }],
      ["Target.createBrowserContext", { disposeOnDetach: true }],
      ["Target.createBrowserContext", {}],
      ["Target.disposeBrowserContext", { browserContextId: "" }],
      ["Target.disposeBrowserContext", { browserContextId: "context", force: true }],
      ["Target.createTarget", { url: "https://who.int/" }],
      ["Target.createTarget", { url: "https://who.int/", browserContextId: "context" }],
      ["Target.attachToTarget", { targetId: "target", flatten: false }],
      ["Target.attachToTarget", { targetId: "target" }],
      ["Target.closeTarget", { targetId: "" }],
      ["Target.getTargets", { filter: [{ type: "page" }] }],
      ["Page.enable", { enableFileChooserOpenedEvent: true }],
      ["Page.setLifecycleEventsEnabled", { enabled: false }],
      ["Page.navigate", { url: "file:///tmp/private" }],
      ["Page.navigate", { url: "http://who.int/" }],
      ["Page.navigate", { url: "https://who.int/", referrer: "https://evil.test/" }],
      ["Page.navigate", { url: `https://who.int/${"a".repeat(16_385 - "https://who.int/".length)}` }],
      ["Page.bringToFront", { targetId: "target" }],
      ["Page.createIsolatedWorld", { frameId: "frame", worldName: "other" }],
      ["Page.createIsolatedWorld", { frameId: "frame", worldName: "main" }],
      ["Page.createIsolatedWorld", { frameId: "frame", worldName: PRINT_CHECK_WORLD, grantUniversalAccess: true }],
      ["Runtime.evaluate", { expression: "document.cookie", contextId: 3, returnByValue: true }, "session"],
      ["Runtime.evaluate", { expression: PRINT_CHECK, contextId: 3, returnByValue: true, includeCommandLineAPI: true }, "session"],
      ["Runtime.evaluate", { expression: PRINT_CHECK, contextId: 3, returnByValue: false }, "session"],
      ["Runtime.evaluate", { expression: PRINT_CHECK, contextId: 3, returnByValue: true, awaitPromise: true }, "session"],
      ["Runtime.evaluate", { expression: browseExpression({ op: "settle" }).replace("settle", "view"), contextId: 3, returnByValue: true }, "session"],
      ["Runtime.evaluate", { expression: `${browseExpression({ op: "settle" })};document.cookie`, contextId: 3, returnByValue: true }, "session"],
      ["Runtime.evaluate", { expression: browseExpression({ op: "settle" }).replace('"op":"settle"', '"op":"settle","extra":1'), contextId: 3, returnByValue: true }, "session"],
      ["Runtime.evaluate", { expression: browseExpression({ op: "view", epoch: 1, signInHosts: [] }), contextId: 3, returnByValue: false }, "session"],
      ["Page.printToPDF", { printBackground: true, preferCSSPageSize: true, transferMode: "ReturnAsStream" }],
      ["Page.printToPDF", { printBackground: true }],
    ];
    const unanswered = () => new Promise((resolve) => setTimeout(() => resolve("written to the pipe"), 100));
    for (const [method, params, session] of cases) await expect(Promise.race([cdp.send(method, params, session), unanswered()]), `${method} ${JSON.stringify(params)}`).rejects.toThrow("Invalid research browser command.");
    expect(new Set(cases.map(([method]) => method))).toEqual(new Set(ALLOWED_CDP_METHODS));
    expect(sent).toBe(written);
    const pending = cdp.send("Page.enable");
    expect(JSON.parse(sent.slice(written.length, -1))).toEqual({ id: 2, method: "Page.enable", params: {} });
    expect(sent.at(-1)).toBe("\0");
    output.write('{"id":2,"res'); output.write('ult":{"ok":true}}\0');
    await expect(pending).resolves.toEqual({ ok: true });
    const check = cdp.send("Runtime.evaluate", { expression: PRINT_CHECK, contextId: 3, returnByValue: true }, "session");
    expect(JSON.parse(sent.split("\0")[2])).toMatchObject({ id: 3, method: "Runtime.evaluate", sessionId: "session" });
    output.write('{"id":3,"result":{"result":{}}}\0');
    await expect(check).resolves.toEqual({ result: {} });
    const browse = cdp.send("Runtime.evaluate", { expression: browseExpression({ op: "type", ref: "1:s1", text: "photonic", submit: true, epoch: 1, signInHosts: [] }), contextId: 3, returnByValue: true }, "session");
    await expect(browse).rejects.toThrow("Invalid");
    const context = cdp.send("Target.createBrowserContext", { disposeOnDetach: false });
    output.write('{"id":4,"result":{"browserContextId":"own"}}\0');
    await context;
    const tab = cdp.send("Target.createTarget", { url: "about:blank", browserContextId: "own" });
    output.write('{"id":5,"result":{"targetId":"tab"}}\0');
    await expect(tab).resolves.toEqual({ targetId: "tab" });
    const nav = cdp.send("Page.navigate", { url: `https://who.int/${"a".repeat(16_384 - "https://who.int/".length)}` }, "session");
    output.write('{"id":6,"result":{"loaderId":"l1"}}\0');
    await expect(nav).resolves.toEqual({ loaderId: "l1" });
    expect(ALLOWED_CDP_METHODS).toEqual(["Browser.setDownloadBehavior", "Browser.cancelDownload", "Browser.getWindowForTarget", "Browser.setWindowBounds", "Target.createBrowserContext", "Target.disposeBrowserContext", "Target.createTarget", "Target.attachToTarget", "Target.closeTarget", "Target.getTargets", "Page.enable", "Page.setLifecycleEventsEnabled", "Page.navigate", "Page.bringToFront", "Page.createIsolatedWorld", "Runtime.evaluate", "Page.printToPDF"]);
    expect(Object.isFrozen(ALLOWED_CDP_METHODS)).toBe(true);
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("fails pending calls on malformed input and abort, without retaining them", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  try {
    const abort = new AbortController();
    const cancelled = cdp.send("Page.enable", {}, "session", abort.signal);
    abort.abort(); await expect(cancelled).rejects.toThrow("The agent run is no longer working.");
    await expect(cdp.send("Page.enable", {}, "session", abort.signal)).rejects.toThrow("The agent run is no longer working.");
    const pending = cdp.send("Page.enable"); output.write('{"id":"wrong"}\0');
    await expect(pending).rejects.toThrow("pipe closed");
    await expect(cdp.closed).resolves.toBeUndefined();
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("allows downloads only into a plain absolute folder of a browser context this client created and has not disposed", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  const sent: string[] = [];
  input.on("data", (data: Buffer) => { sent.push(...data.toString().split("\0").filter(Boolean)); });
  const allow = (params: Record<string, unknown>) => cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath: "/tmp/quarantine/downloads-1", eventsEnabled: true, ...params });
  const reply = async <T>(call: Promise<T>, result: object) => { await Promise.resolve(); output.write(JSON.stringify({ id: JSON.parse(sent.at(-1)!).id, result }) + "\0"); return call; };
  try {
    await expect(allow({})).rejects.toThrow("Invalid");
    await expect(allow({ browserContextId: "guessed" })).rejects.toThrow("Invalid");
    for (const params of [{ behavior: "allow" }, { behavior: "default" }, { eventsEnabled: false }, { downloadPath: "relative/downloads" }, { downloadPath: "/tmp/../etc" }, { downloadPath: "/tmp/q\n" }]) {
      await expect(allow({ browserContextId: "guessed", ...params })).rejects.toThrow("Invalid");
    }
    expect(sent).toEqual([]);
    await expect(reply(cdp.send("Target.createBrowserContext", { disposeOnDetach: false }), { browserContextId: "made" })).resolves.toEqual({ browserContextId: "made" });
    for (const downloadPath of ["relative/downloads", "/tmp/../etc", "/tmp/q\n"]) await expect(allow({ browserContextId: "made", downloadPath })).rejects.toThrow("Invalid");
    await expect(reply(allow({ browserContextId: "made" }), {})).resolves.toEqual({});
    expect(JSON.parse(sent.at(-1)!)).toMatchObject({ method: "Browser.setDownloadBehavior", params: { behavior: "allowAndName", browserContextId: "made" } });
    await expect(reply(cdp.send("Target.disposeBrowserContext", { browserContextId: "made" }), {})).resolves.toEqual({});
    const before = sent.length;
    await expect(allow({ browserContextId: "made" })).rejects.toThrow("Invalid");
    await expect(cdp.send("Runtime.evaluate", { expression: `${PDF_LINK};document.cookie`, contextId: 1, returnByValue: true })).rejects.toThrow("Invalid");
    await expect(cdp.send("Runtime.evaluate", { expression: PDF_LINK, contextId: 1, returnByValue: true, awaitPromise: true })).rejects.toThrow("Invalid");
    expect(sent.length).toBe(before);
    await expect(reply(cdp.send("Page.createIsolatedWorld", { frameId: "frame", worldName: "manuscript-pdf-link" }, "session"), { executionContextId: 2 })).resolves.toEqual({ executionContextId: 2 });
    await expect(reply(cdp.send("Runtime.evaluate", { expression: PDF_LINK, contextId: 2, returnByValue: true }, "session"), { result: {} })).resolves.toEqual({ result: {} });
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("allows the default context's downloads only into the folder of an open library grant, and cancels only a download it saw", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  const sent: string[] = [];
  input.on("data", (data: Buffer) => { sent.push(...data.toString().split("\0").filter(Boolean)); });
  const folder = "/tmp/quarantine/downloads-library";
  const allow = (downloadPath = folder) => cdp.send("Browser.setDownloadBehavior", { behavior: "allowAndName", downloadPath, eventsEnabled: true });
  const reply = async <T>(call: Promise<T>, result: object) => { await Promise.resolve(); output.write(JSON.stringify({ id: JSON.parse(sent.at(-1)!).id, result }) + "\0"); return call; };
  const guid = "0b9f5a1e-3c4d-4e5f-8a9b-0c1d2e3f4a5b";
  try {
    await expect(allow()).rejects.toThrow("Invalid");
    expect(() => cdp.grantLibraryDownloads("relative/folder")).toThrow("invalid");
    const revoke = cdp.grantLibraryDownloads(folder);
    expect(() => cdp.grantLibraryDownloads("/tmp/other")).toThrow("already open");
    await expect(allow("/tmp/quarantine/other")).rejects.toThrow("Invalid");
    await expect(cdp.send("Browser.setDownloadBehavior", { behavior: "allow", downloadPath: folder })).rejects.toThrow("Invalid");
    expect(sent).toEqual([]);
    await expect(reply(allow(), {})).resolves.toEqual({});
    expect(JSON.parse(sent.at(-1)!)).toEqual({ id: 1, method: "Browser.setDownloadBehavior", params: { behavior: "allowAndName", downloadPath: folder, eventsEnabled: true } });
    await expect(cdp.send("Browser.cancelDownload", { guid })).rejects.toThrow("Invalid");
    output.write(JSON.stringify({ method: "Browser.downloadWillBegin", params: { guid, url: "https://x.test/a.pdf", suggestedFilename: "a.pdf", frameId: "f" } }) + "\0");
    await new Promise((resolve) => setImmediate(resolve));
    await expect(cdp.send("Browser.cancelDownload", { guid, browserContextId: "made" })).rejects.toThrow("Invalid");
    await expect(reply(cdp.send("Browser.cancelDownload", { guid }), {})).resolves.toEqual({});
    revoke();
    revoke();
    const before = sent.length;
    await expect(allow()).rejects.toThrow("Invalid");
    expect(sent.length).toBe(before);
    await expect(reply(cdp.send("Browser.setDownloadBehavior", { behavior: "deny" }), {})).resolves.toEqual({});
    const again = cdp.grantLibraryDownloads(folder);
    again();
    await expect(allow()).rejects.toThrow("Invalid");
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("runs the check expression only in an isolated world that this client created for that session", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  const unanswered = () => new Promise((resolve) => setTimeout(() => resolve("written to the pipe"), 100));
  const evaluate = (contextId: number, session: string) => Promise.race([cdp.send("Runtime.evaluate", { expression: PRINT_CHECK, contextId, returnByValue: true }, session), unanswered()]);
  try {
    await expect(evaluate(7, "session")).rejects.toThrow("Invalid research browser command.");
    const created = cdp.send("Page.createIsolatedWorld", { frameId: "frame", worldName: PRINT_CHECK_WORLD }, "session");
    output.write('{"id":1,"result":{"executionContextId":7}}\0');
    await created;
    await expect(evaluate(8, "session")).rejects.toThrow("Invalid research browser command.");
    await expect(evaluate(7, "other")).rejects.toThrow("Invalid research browser command.");
    expect(sent.split("\0").filter(Boolean)).toHaveLength(1);
    const allowed = evaluate(7, "session");
    output.write('{"id":2,"result":{"result":{}}}\0');
    await expect(allowed).resolves.toEqual({ result: {} });
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it.each(["direct", "signer"])("keeps the main world when a subframe navigates in %s mode", async (mode) => {
  const input = new PassThrough(), output = new PassThrough();
  const coordinator = { acquire: async () => "grant", revoke: async () => {}, abandon: async () => {} };
  const cdp = pipeClient(input, output, mode === "signer" ? coordinator : undefined);
  let id = 0;
  const reply = <T>(call: Promise<T>, result: object) => {
    output.write(JSON.stringify({ id: ++id, result }) + "\0");
    return call;
  };
  const navigate = (id: string, parentId?: string) => output.write(JSON.stringify({
    method: "Page.frameNavigated", sessionId: "s", params: { frame: { id, parentId } },
  }) + "\0");
  const world = (frameId: string) => cdp.send("Page.createIsolatedWorld", { frameId, worldName: PRINT_CHECK_WORLD }, "s");
  const evaluate = (contextId: number) => cdp.send("Runtime.evaluate", { contextId, expression: PRINT_CHECK, returnByValue: true }, "s");
  try {
    await reply(cdp.send("Target.createBrowserContext", { disposeOnDetach: false }), { browserContextId: "ctx" });
    await reply(cdp.send("Target.createTarget", { browserContextId: "ctx", url: "about:blank" }), { targetId: "t" });
    await reply(cdp.send("Target.attachToTarget", { targetId: "t", flatten: true }), { sessionId: "s" });
    navigate("main");
    await reply(world("main"), { executionContextId: 7 });
    navigate("child", "main");
    await reply(world("child"), { executionContextId: 8 });
    const late = world("child");
    navigate("child", "main");
    await expect(reply(late, { executionContextId: 9 })).rejects.toThrow("frame changed");
    for (const stale of [8, 9]) await expect(evaluate(stale)).rejects.toThrow("Invalid");
    await expect(reply(evaluate(7), { result: {} })).resolves.toEqual({ result: {} });
    navigate("main");
    await expect(evaluate(7)).rejects.toThrow("Invalid");
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("reads a large reply in linear time and keeps the size cap", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  try {
    const pending = cdp.send("Page.enable");
    const frame = Buffer.from(`{"id":1,"result":{"data":"${"A".repeat(100 * 1024 * 1024)}"}}\0`);
    const began = performance.now();
    for (let at = 0; at < frame.length; at += 64 * 1024) output.write(frame.subarray(at, at + 64 * 1024));
    const reply = await pending;
    const took = performance.now() - began;
    expect((reply.data as string).length).toBe(100 * 1024 * 1024);
    expect(took, `${Math.round(took)} ms for 100 MB in 64 KB chunks`).toBeLessThan(3000);
    const capped = cdp.send("Page.enable");
    const big = Buffer.alloc(16 * 1024 * 1024, 0x41);
    for (let written = 0; written <= 146 * 1024 * 1024; written += big.length) output.write(big);
    await expect(capped).rejects.toThrow("pipe closed");
  } finally { cdp.close(); input.destroy(); output.destroy(); }
}, 60_000);

it("refuses a valid reply whose closing NUL arrives in the chunk that passes the size cap", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  try {
    const pending = cdp.send("Page.enable");
    // One byte over the 145 MB cap before the NUL; every chunk before the last keeps the buffered size under the cap.
    const frame = Buffer.alloc(145 * 1024 * 1024 + 2, 0x41);
    frame.write('{"id":1,"result":{"data":"'); frame.write('"}}\0', frame.length - 4);
    const last = frame.length - 1024 * 1024;
    for (let at = 0; at < last; at += 16 * 1024 * 1024) output.write(frame.subarray(at, Math.min(at + 16 * 1024 * 1024, last)));
    output.write(frame.subarray(last));
    await expect(pending).rejects.toThrow("pipe closed");
  } finally { cdp.close(); input.destroy(); output.destroy(); }
}, 60_000);

const unanswered = () => new Promise((resolve) => setTimeout(() => resolve("written to the pipe"), 100));
const lines = (sent: string) => sent.split("\0").filter(Boolean).map((line) => JSON.parse(line) as { id: number; method: string; params: Record<string, unknown> });

it("opens a tab only in a browser context this client created and has not disposed, never in the default context", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  const create = (params: Record<string, unknown>) => Promise.race([cdp.send("Target.createTarget", params), unanswered()]);
  try {
    await expect(create({ url: "about:blank" })).rejects.toThrow("Invalid research browser command.");
    await expect(create({ url: "about:blank", browserContextId: "foreign" })).rejects.toThrow("Invalid research browser command.");
    expect(sent).toBe("");
    const context = cdp.send("Target.createBrowserContext", { disposeOnDetach: false });
    output.write('{"id":1,"result":{"browserContextId":"own"}}\0');
    await context;
    await expect(create({ url: "about:blank", browserContextId: "foreign" })).rejects.toThrow("Invalid research browser command.");
    const tab = cdp.send("Target.createTarget", { url: "about:blank", browserContextId: "own" });
    expect(lines(sent).at(-1)).toEqual({ id: 2, method: "Target.createTarget", params: { url: "about:blank", browserContextId: "own" } });
    output.write('{"id":2,"result":{"targetId":"tab"}}\0');
    await expect(tab).resolves.toEqual({ targetId: "tab" });
    const disposed = cdp.send("Target.disposeBrowserContext", { browserContextId: "own" });
    output.write('{"id":3,"result":{}}\0');
    await disposed;
    const written = sent;
    await expect(create({ url: "about:blank", browserContextId: "own" })).rejects.toThrow("Invalid research browser command.");
    await expect(Promise.race([cdp.send("Target.attachToTarget", { targetId: "tab", flatten: true }), unanswered()])).rejects.toThrow("Invalid research browser command.");
    expect(sent).toBe(written);
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("attaches only to a tab that this client created and has not closed, and closes any tab", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  const attach = (targetId: string) => Promise.race([cdp.send("Target.attachToTarget", { targetId, flatten: true }), unanswered()]);
  try {
    await expect(attach("first-window")).rejects.toThrow("Invalid research browser command.");
    const context = cdp.send("Target.createBrowserContext", { disposeOnDetach: false });
    output.write('{"id":1,"result":{"browserContextId":"own"}}\0');
    await context;
    const tab = cdp.send("Target.createTarget", { url: "about:blank", browserContextId: "own" });
    output.write('{"id":2,"result":{"targetId":"tab"}}\0');
    await tab;
    await expect(attach("first-window")).rejects.toThrow("Invalid research browser command.");
    const attached = cdp.send("Target.attachToTarget", { targetId: "tab", flatten: true });
    expect(lines(sent).at(-1)).toEqual({ id: 3, method: "Target.attachToTarget", params: { targetId: "tab", flatten: true } });
    output.write('{"id":3,"result":{"sessionId":"session"}}\0');
    await expect(attached).resolves.toEqual({ sessionId: "session" });
    const closing = cdp.send("Target.closeTarget", { targetId: "first-window" });
    expect(lines(sent).at(-1)).toMatchObject({ method: "Target.closeTarget", params: { targetId: "first-window" } });
    output.write('{"id":4,"result":{"success":true}}\0');
    await closing;
    const closed = cdp.send("Target.closeTarget", { targetId: "tab" });
    output.write('{"id":5,"result":{"success":true}}\0');
    await closed;
    await expect(attach("tab")).rejects.toThrow("Invalid research browser command.");
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("refuses every Fetch, Network and Storage method and target auto-attach before writing", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  try {
    for (const method of ["Fetch.enable", "Fetch.disable", "Fetch.continueRequest", "Fetch.failRequest", "Fetch.fulfillRequest", "Fetch.continueResponse", "Fetch.continueWithAuth",
      "Fetch.getResponseBody", "Fetch.takeResponseBodyAsStream", "Network.enable", "Network.getCookies", "Network.getAllCookies", "Network.setCookie", "Network.setBlockedURLs",
      "Network.setExtraHTTPHeaders", "Network.getResponseBody", "Network.setRequestInterception", "Storage.getCookies", "Storage.clearCookies", "Target.setAutoAttach",
      "Target.setDiscoverTargets", "Target.getBrowserContexts", "Runtime.runIfWaitingForDebugger", "Input.dispatchKeyEvent", "DOM.getDocument"]) {
      await expect(cdp.send(method as CdpMethod), method).rejects.toThrow("not allowed");
    }
    expect(ALLOWED_CDP_METHODS.filter((method) => /^(?:Fetch|Network|Storage|Input|DOM)\./.test(method))).toEqual([]);
    expect(sent).toBe("");
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("opens one tab in the default context and attaches to it once, only while a library tab grant is open", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  const create = () => Promise.race([cdp.send("Target.createTarget", { url: "about:blank" }), unanswered()]);
  const attach = (targetId: string) => Promise.race([cdp.send("Target.attachToTarget", { targetId, flatten: true }), unanswered()]);
  try {
    await expect(create()).rejects.toThrow("Invalid research browser command.");
    expect(sent).toBe("");
    const revoke = cdp.grantLibraryTab();
    expect(() => cdp.grantLibraryTab()).toThrow("already open");
    const tab = cdp.send("Target.createTarget", { url: "about:blank" });
    expect(lines(sent).at(-1)).toEqual({ id: 1, method: "Target.createTarget", params: { url: "about:blank" } });
    await expect(create()).rejects.toThrow("Invalid research browser command.");
    await expect(attach("library")).rejects.toThrow("Invalid research browser command.");
    output.write('{"id":1,"result":{"targetId":"library"}}\0');
    await expect(tab).resolves.toEqual({ targetId: "library" });
    await expect(create()).rejects.toThrow("Invalid research browser command.");
    await expect(attach("first-window")).rejects.toThrow("Invalid research browser command.");
    const attached = cdp.send("Target.attachToTarget", { targetId: "library", flatten: true });
    expect(lines(sent).at(-1)).toEqual({ id: 2, method: "Target.attachToTarget", params: { targetId: "library", flatten: true } });
    output.write('{"id":2,"result":{"sessionId":"session"}}\0');
    await expect(attached).resolves.toEqual({ sessionId: "session" });
    await expect(attach("library")).rejects.toThrow("Invalid research browser command.");
    const written = sent;
    revoke();
    revoke();
    await expect(create()).rejects.toThrow("Invalid research browser command.");
    await expect(attach("library")).rejects.toThrow("Invalid research browser command.");
    expect(sent).toBe(written);
    // A tab whose grant ended before Chrome answered is never attached to.
    const again = cdp.grantLibraryTab();
    const late = cdp.send("Target.createTarget", { url: "about:blank" });
    again();
    output.write('{"id":3,"result":{"targetId":"late"}}\0');
    await expect(late).resolves.toEqual({ targetId: "late" });
    await expect(attach("late")).rejects.toThrow("Invalid research browser command.");
    expect(lines(sent).map((line) => line.method)).toEqual(["Target.createTarget", "Target.attachToTarget", "Target.createTarget"]);
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("finds and moves only the library tab's own window, and only while a hand-over window grant is open", async () => {
  const input = new PassThrough(), output = new PassThrough();
  const cdp = pipeClient(input, output);
  let sent = ""; input.on("data", (data) => { sent += data; });
  const bounds = { left: 1500, top: 60, width: 720, height: 900 };
  const find = (targetId: string, session?: string) => Promise.race([cdp.send("Browser.getWindowForTarget", { targetId }, session), unanswered()]);
  const move = (windowId: number, to: Record<string, unknown> = bounds, session?: string) => Promise.race([cdp.send("Browser.setWindowBounds", { windowId, bounds: to }, session), unanswered()]);
  try {
    expect(() => cdp.grantLibraryWindow()).toThrow("no library tab is attached");
    const revokeTab = cdp.grantLibraryTab();
    const tab = cdp.send("Target.createTarget", { url: "about:blank" });
    output.write('{"id":1,"result":{"targetId":"library"}}\0');
    await tab;
    expect(() => cdp.grantLibraryWindow()).toThrow("no library tab is attached");
    const attached = cdp.send("Target.attachToTarget", { targetId: "library", flatten: true });
    output.write('{"id":2,"result":{"sessionId":"session"}}\0');
    await attached;
    const written = sent;
    await expect(find("library")).rejects.toThrow("Invalid research browser command.");
    await expect(move(7)).rejects.toThrow("Invalid research browser command.");
    const revoke = cdp.grantLibraryWindow();
    expect(() => cdp.grantLibraryWindow()).toThrow("already open");
    await expect(find("other")).rejects.toThrow("Invalid research browser command.");
    await expect(find("library", "session")).rejects.toThrow("Invalid research browser command.");
    await expect(move(7)).rejects.toThrow("Invalid research browser command.");
    expect(sent).toBe(written);
    const found = cdp.send("Browser.getWindowForTarget", { targetId: "library" });
    expect(lines(sent).at(-1)).toEqual({ id: 3, method: "Browser.getWindowForTarget", params: { targetId: "library" } });
    await expect(move(7)).rejects.toThrow("Invalid research browser command.");
    output.write('{"id":3,"result":{"windowId":7,"bounds":{"left":22,"top":52,"width":1280,"height":800,"windowState":"normal"}}}\0');
    await expect(found).resolves.toMatchObject({ windowId: 7 });
    const learned = sent;
    await expect(move(8)).rejects.toThrow("Invalid research browser command.");
    await expect(move(7, bounds, "session")).rejects.toThrow("Invalid research browser command.");
    for (const to of [{ windowState: "fullscreen" }, { ...bounds, windowState: "maximized" }, { ...bounds, width: 0 }, { ...bounds, left: 1.5 }, { ...bounds, top: 70_000 }, { ...bounds, height: 40_000 }]) {
      await expect(move(7, to), JSON.stringify(to)).rejects.toThrow("Invalid research browser command.");
    }
    expect(sent).toBe(learned);
    const moved = cdp.send("Browser.setWindowBounds", { windowId: 7, bounds });
    expect(lines(sent).at(-1)).toEqual({ id: 4, method: "Browser.setWindowBounds", params: { windowId: 7, bounds } });
    output.write('{"id":4,"result":{}}\0');
    await expect(moved).resolves.toEqual({});
    revoke();
    revoke();
    const after = sent;
    await expect(find("library")).rejects.toThrow("Invalid research browser command.");
    await expect(move(7)).rejects.toThrow("Invalid research browser command.");
    expect(sent).toBe(after);
    // A window that Chrome names after its grant ended is never moved, and a new grant learns its window again.
    const again = cdp.grantLibraryWindow();
    const late = cdp.send("Browser.getWindowForTarget", { targetId: "library" });
    again();
    output.write('{"id":5,"result":{"windowId":9,"bounds":{}}}\0');
    await late;
    const third = cdp.grantLibraryWindow();
    await expect(move(9)).rejects.toThrow("Invalid research browser command.");
    await expect(move(7)).rejects.toThrow("Invalid research browser command.");
    // The window grant ends with the library tab's grant.
    revokeTab();
    await expect(find("library")).rejects.toThrow("Invalid research browser command.");
    third();
    expect(() => cdp.grantLibraryWindow()).toThrow("no library tab is attached");
    expect(lines(sent).map((line) => line.method)).toEqual(["Target.createTarget", "Target.attachToTarget", "Browser.getWindowForTarget", "Browser.setWindowBounds", "Browser.getWindowForTarget"]);
  } finally { cdp.close(); input.destroy(); output.destroy(); }
});

it("matches the embedded signer policy and the independently validated browse vectors", () => {
  const file = new URL("../../../mac/Sources/ManuscriptSignerCore/contract.json", import.meta.url);
  const contract = JSON.parse(fs.readFileSync(file, "utf8"));
  expect(contractDigest()).toMatch(/^[0-9a-f]{64}$/);
  expect(contract.allowedMethods).toEqual(ALLOWED_CDP_METHODS);
  expect(contract.worlds).toEqual({ printCheck: PRINT_CHECK_WORLD, pdfLink: PDF_LINK_WORLD, browse: BROWSE_WORLD });
  expect(contract.scripts).toEqual({ printCheck: PRINT_CHECK, pdfLink: PDF_LINK, browse: BROWSE_FUNCTION });
  expect(Object.keys(contract.allowedEvents)).toEqual(["Page.frameNavigated", "Page.lifecycleEvent", "Page.navigatedWithinDocument",
    "Page.frameStartedLoading", "Page.frameStoppedLoading", "Inspector.detached", "Inspector.targetCrashed", "Target.detachedFromTarget",
    "Browser.downloadWillBegin", "Browser.downloadProgress"]);
  expect(contract.baselineChromeFlags.map((s: string) => s.replace("{profile}", "/fixture").replace("{port}", "3555"))).toEqual(chromeArgs("/fixture", 3555, {}));
  const vectors = JSON.parse(fs.readFileSync(new URL("../../../mac/Tests/ManuscriptSignerTests/browse-vectors.json", import.meta.url), "utf8"));
  for (const { request, canonical } of vectors as { request: BrowseRequest; canonical: string }[]) {
    expect(browseExpression(request)).toBe("(" + BROWSE_FUNCTION + ")(" + canonical + ")");
  }
});
