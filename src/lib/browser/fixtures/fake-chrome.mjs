#!/usr/bin/env node
import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const profile = process.argv.find((arg) => arg.startsWith("--user-data-dir="))?.slice("--user-data-dir=".length);
if (!profile || !process.argv.includes("--remote-debugging-pipe")) process.exit(2);
const lock = path.join(profile, "SingletonLock");
const note = (line) => { try { fs.appendFileSync(path.join(profile, "fake-chrome-events.log"), `${line}\n`); } catch {} };
let found = "none";
try { found = fs.readlinkSync(lock); } catch {}
note(`start ${process.pid} found-lock ${found}`);
fs.rmSync(lock, { force: true });
fs.symlinkSync(`fake-host-${process.pid}`, lock);
const behaviour = () => {
  try { return JSON.parse(fs.readFileSync(path.join(profile, "fake-chrome.json"), "utf8")); } catch { return {}; }
};
const proxyPort = Number(process.argv.find((arg) => arg.startsWith("--proxy-server="))?.split(":").pop());
// A library step opens a real CONNECT through the research proxy, so the engine learns of a refused sign-in host the way it does from Chrome.
const tunnel = (host) => new Promise((resolve) => {
  const socket = net.connect(proxyPort, "127.0.0.1", () => socket.write(`CONNECT ${host}:443 HTTP/1.1\r\nHost: ${host}:443\r\n\r\n`));
  socket.once("data", (reply) => { socket.destroy(); resolve(reply.toString().split("\r\n")[0]); });
  socket.on("error", () => resolve("error"));
});
let librarySteps = 0;
let libraryRule = "";
const input = new net.Socket({ fd: 3, readable: true, writable: false });
const output = new net.Socket({ fd: 4, readable: false, writable: true });
const sessionForReply = new Map();
const send = (message) => {
  if (message.id !== undefined) {
    message.sessionId = sessionForReply.get(message.id);
    sessionForReply.delete(message.id);
  }
  return output.write(JSON.stringify(message) + "\0");
};
const pdf = Buffer.from(`%PDF-1.4\n${"0".repeat(2048)}\n%%EOF\n`).toString("base64");
const clean = { credentialField: false, signInForm: false, signedIn: false, formHosts: [] };
let counter = 0;
let downloads = "";
let navigations = 0;
let lastTarget = "";
let lastSession = "";
let lastContext = "";
let targetRule = "";
let targetCalls = 0;
const fill = (value) => JSON.parse(JSON.stringify(value ?? null).replaceAll("$target", lastTarget).replaceAll("$session", lastSession).replaceAll("$context", lastContext).replaceAll("$downloads", downloads));
let evaluations = 0;
let afterCancelSent = false;
// A file's `afterMs` stands for a late file, and its `goneMs` for a file that Chrome deletes again; Chrome re-creates a removed download folder for a late file.
const put = (file) => {
  const target = path.join(downloads, file.name);
  const write = () => {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, file.text);
    if (file.goneMs !== undefined) setTimeout(() => { try { fs.unlinkSync(target); } catch (error) { if (error.code !== "ENOENT") throw error; } }, file.goneMs);
  };
  if (file.afterMs) setTimeout(write, file.afterMs); else write();
};
// `onDeny` and `onDispose` stand for a download that no event announces and whose file appears as the engine denies downloads in the default context or disposes a context.
let silentSent = false;
const silent = (files) => {
  if (!files || !downloads || silentSent) return;
  silentSent = true;
  for (const file of files) put(file);
};
// A headed Chrome keeps one startup page until something closes it, and a run without --headless=new models the windows that stay open.
// Real Chrome 158 refused a default-context download command 58 ms after the last page closed, and sometimes not at all; the fake refuses at once, so no engine order can lean on the delay.
const headed = !process.argv.includes("--headless=new");
const startupContextId = behaviour().startupContextId;
const pages = new Map(headed ? [["startup-page", ""]] : []);
const windowless = (method) => {
  if (!headed || pages.size) return false;
  fs.appendFileSync(path.join(profile, "fake-chrome-windowless.log"), `${method}\n`);
  return true;
};
const refuse = (id) => send({ id, error: { code: -32000, message: "Browser context management is not supported." } });
// A rule's `windowState` is the library window's state when the rule is written; Chrome 158 brings a minimised, maximised or full-screen window back to normal on the first bounds call and keeps its earlier bounds (measured).
let windowRule = "";
let windowState = "normal";
let windowBounds = { left: 22, top: 52, width: 1280, height: 800 };
let buffer = "";
function handle({ id, method, params = {}, sessionId }) {
  if (sessionId) sessionForReply.set(id, sessionId);
  const rule = behaviour();
  if (!params.delayed) {
    fs.appendFileSync(path.join(profile, "fake-chrome.log"), `${method}\n`);
    fs.appendFileSync(path.join(profile, "fake-chrome.jsonl"), `${JSON.stringify({ method, params, sessionId })}\n`);
  }
  if (rule.exitOn === method) process.exit(1);
  if (rule.hang?.includes(method)) return;
  if (rule.delay?.[method] && !params.delayed) return setTimeout(() => handle({ id, method, params: { ...params, delayed: true }, sessionId }), rule.delay[method]);
  if (rule.garbage?.includes(method)) return output.write("not json\0");
  if (rule.fail?.includes(method)) return send({ id, error: { code: -32000, message: "fake failure" } });
  if (rule.malformed?.includes(method)) return send({ id, result: { unexpected: true } });
  switch (method) {
    case "Browser.setDownloadBehavior":
      if (rule.holdSignerDeny && params.behavior === "deny" && id >= 2 ** 30) {
        fs.writeFileSync(path.join(profile, "waiting-deny.json"), JSON.stringify({ id, method, params }));
        const timer = setInterval(() => {
          if (!fs.existsSync(path.join(profile, "answer-deny"))) return;
          clearInterval(timer);
          send({ id, result: {} });
        }, 20);
        return;
      }
      if (!params.browserContextId && windowless(method)) return refuse(id);
      if (params.behavior === "allowAndName") downloads = params.downloadPath;
      else if (!params.browserContextId) silent(rule.onDeny);
      fs.appendFileSync(path.join(profile, "fake-chrome-downloads.log"), `${JSON.stringify(params)}\n`);
      return send({ id, result: {} });
    case "Target.disposeBrowserContext":
      for (const [target, context] of pages) if (context === params.browserContextId) pages.delete(target);
      silent(rule.onDispose);
      for (const event of fill(rule.beforeDispose ?? [])) send(event);
      send({ id, result: {} });
      for (const event of fill(rule.afterDispose ?? [])) send(event);
      return;
    case "Target.createBrowserContext": lastContext = `context-${++counter}`; return send({ id, result: { browserContextId: lastContext } });
    case "Target.createTarget": lastTarget = `target-${++counter}`; pages.set(lastTarget, params.browserContextId ?? ""); return send({ id, result: { targetId: lastTarget } });
    case "Target.attachToTarget": lastSession = `session-${params.targetId}`; return send({ id, result: { sessionId: lastSession } });
    case "Target.getTargets": {
      const key = JSON.stringify(rule);
      if (key !== targetRule) { targetRule = key; targetCalls = 0; }
      const calls = rule.targetCalls ?? [rule.targets ?? []];
      const chosen = calls[Math.min(targetCalls++, calls.length - 1)];
      if (chosen === "fail") return send({ id, error: { code: -32000, message: "fake failure" } });
      const startup = pages.has("startup-page") ? [{ targetId: "startup-page", type: "page", url: "about:blank", browserContextId: startupContextId }] : [];
      // Each scripted snapshot can introduce tabs that appeared between calls.
      const scripted = fill(chosen);
      for (const target of scripted) if (target.type === "page") pages.set(target.targetId, target.browserContextId ?? "");
      send({ id, result: { targetInfos: [...startup, ...scripted] } });
      if (lastSession) for (const event of fill(rule.emitAfterTargets ?? [])) send(event);
      return;
    }
    case "Page.navigate": {
      const frameId = sessionId.slice("session-".length), loaderId = `loader-${++counter}`;
      if (JSON.stringify(rule) !== libraryRule) { libraryRule = JSON.stringify(rule); librarySteps = 0; }
      const step = rule.library?.[librarySteps];
      if (step) {
        librarySteps++;
        send({ id, result: { frameId, loaderId } });
        const frame = (value, load = true) => {
          send({ method: "Page.frameNavigated", sessionId, params: { frame: { id: frameId, loaderId, ...value } } });
          if (load) send({ method: "Page.lifecycleEvent", sessionId, params: { frameId, loaderId, name: "load" } });
        };
        void Promise.all((step.connect ?? []).map(tunnel)).then((replies) => {
          fs.appendFileSync(path.join(profile, "fake-chrome-tunnels.log"), `${replies.join("\n")}\n`);
          for (const file of step.files ?? []) put(file);
          if (step.frame) frame(step.frame);
          for (const later of step.later ?? []) setTimeout(() => {
            if (later.frame) frame(later.frame, !later.noLoad);
            for (const event of fill(later.events ?? [])) send(event);
            if (later.detach) pages.delete(frameId);
            if (later.detach) send({ method: "Target.detachedFromTarget", params: { sessionId, targetId: frameId } });
          }, later.ms);
        });
        return;
      }
      const download = rule.downloads ? rule.downloads[navigations++] : rule.download;
      // A download with `page` comes from a frame or a tab that the loaded page started, so the navigation itself loads a page.
      if (download && !download.page) {
        for (const file of download.files ?? []) put(file);
        send({ id, result: { frameId, loaderId, errorText: "net::ERR_ABORTED", isDownload: true } });
        for (const event of fill(download.events)) send(event);
        return;
      }
      send({ id, result: { frameId, loaderId, ...(rule.navigateError ? { errorText: rule.navigateError } : {}) } });
      if (rule.errorFrame) send({ method: "Page.frameNavigated", sessionId, params: { frame: { id: frameId, loaderId, url: "chrome-error://chromewebdata/", unreachableUrl: params.url } } });
      else if (!rule.noFrame) send({ method: "Page.frameNavigated", sessionId, params: { frame: { id: frameId, loaderId, url: rule.finalUrl ?? params.url } } });
      if (!rule.noLoad) send({ method: "Page.lifecycleEvent", sessionId, params: { frameId, loaderId, name: "load" } });
      if (download) {
        for (const file of download.files ?? []) put(file);
        for (const event of fill(download.events)) send(event);
      }
      return;
    }
    case "Target.closeTarget":
      fs.appendFileSync(path.join(profile, "fake-chrome-closed.log"), `${params.targetId}\n`);
      return send({ id, result: { success: pages.delete(params.targetId) } });
    case "Browser.cancelDownload":
      if (windowless(method)) return refuse(id);
      send({ id, result: {} });
      if (rule.reportCancel) send({ method: "Browser.downloadProgress", params: { guid: params.guid, totalBytes: 13, receivedBytes: 0, state: "canceled" } });
      // `afterCancel` stands for a page that starts another download just after the engine's first cancel.
      if (rule.afterCancel && !afterCancelSent) {
        afterCancelSent = true;
        setTimeout(() => {
          for (const file of rule.afterCancel.files ?? []) put(file);
          for (const event of fill(rule.afterCancel.events)) send(event);
        }, rule.afterCancel.ms ?? 0);
      }
      return;
    case "Browser.getWindowForTarget": {
      if (JSON.stringify(rule) !== windowRule) { windowRule = JSON.stringify(rule); windowState = rule.windowState ?? "normal"; }
      return send({ id, result: { windowId: 7, bounds: { ...windowBounds, windowState } } });
    }
    case "Browser.setWindowBounds":
      if (windowState === "normal") windowBounds = params.bounds; else windowState = "normal";
      return send({ id, result: {} });
    case "Page.createIsolatedWorld": return send({ id, result: { executionContextId: ++counter } });
    case "Runtime.evaluate": return send({ id, result: { result: { type: "object", value: rule.checks?.[evaluations++ % rule.checks.length] ?? rule.check ?? clean } } });
    case "Page.printToPDF": {
      if (rule.navigateOnPrint) send({ method: "Page.frameNavigated", sessionId, params: { frame: { id: sessionId.slice("session-".length), loaderId: `loader-${++counter}`, url: "https://fixture.test/elsewhere" } } });
      return send({ id, result: { data: pdf } });
    }
    default: return send({ id, result: {} });
  }
}
input.on("data", (chunk) => {
  buffer += chunk;
  for (let end; (end = buffer.indexOf("\0")) >= 0;) {
    const raw = buffer.slice(0, end);
    buffer = buffer.slice(end + 1);
    handle(JSON.parse(raw));
  }
});
// A real Chrome removes its lock within 0.1 s of its pipe closing and exits cleanly seconds later; `ignoreEof` stands for one that outlives its server.
let leaving = false;
const eof = () => {
  const rule = behaviour();
  if (leaving) return;
  leaving = true;
  if (rule.ignoreEof) return void setInterval(() => {}, 60_000);
  try { if (fs.readlinkSync(lock) === `fake-host-${process.pid}`) fs.rmSync(lock); } catch {}
  setTimeout(() => {
    note(`clean exit ${process.pid}`);
    process.exit(0);
  }, rule.exitDelayMs ?? 0);
};
input.on("end", eof);
input.on("error", eof);
output.on("error", () => {});
// A real Chrome leaves its lock behind when a signal stops it.
process.on("SIGTERM", () => { note(`SIGTERM ${process.pid}`); if (!behaviour().ignoreTerm) process.exit(0); });
process.on("SIGUSR1", () => output.write("not json\0"));
