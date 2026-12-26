import { spawn, type ChildProcess, type SpawnOptions } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { Readable, Writable } from "node:stream";
import { ownExit, ownsChrome, processStart, stopChrome, type ChromeRecord } from "./chrome-process.mjs";
import { ProfileInUse } from "./lifecycle";
import { BrowserRefusal } from "./refusal";
import { adoptedSigner, type GrantCoordinator, SignerError, signerGone } from "./signer-client.ts";

export function abortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const aborted = () => reject(new BrowserRefusal("The agent run is no longer working."));
    if (signal.aborted) return aborted();
    signal.addEventListener("abort", aborted, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", aborted));
  });
}

export function chromeExecutable(env: Record<string, string | undefined> = process.env): string | null {
  if (env.MANUSCRIPT_RESEARCH_CHROME) {
    if (!path.isAbsolute(env.MANUSCRIPT_RESEARCH_CHROME) || !existsSync(env.MANUSCRIPT_RESEARCH_CHROME)) throw new BrowserRefusal("MANUSCRIPT_RESEARCH_CHROME must name an installed Chrome executable.");
    return env.MANUSCRIPT_RESEARCH_CHROME;
  }
  return ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium", "/usr/bin/google-chrome", "/usr/bin/chromium", "/usr/bin/chromium-browser"].find(existsSync) ?? null;
}
export function chromeArgs(profile: string, port: number, env: Record<string, string | undefined> = process.env): string[] {
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new BrowserRefusal("Invalid research proxy port.");
  if (env.MANUSCRIPT_RESEARCH_HEADLESS !== undefined && !["0", "1"].includes(env.MANUSCRIPT_RESEARCH_HEADLESS)) throw new BrowserRefusal("MANUSCRIPT_RESEARCH_HEADLESS must be 0 or 1.");
  // Without it Chrome opens the profile that Local State last used, which can be one that keepSavingOff never touched (measured, engine.test.ts).
  return ["--remote-debugging-pipe", `--user-data-dir=${profile}`, "--profile-directory=Default", `--proxy-server=http://127.0.0.1:${port}`,
    "--proxy-bypass-list=<-loopback>", "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1", "--disable-extensions", "--no-experiments",
    "--no-first-run", "--no-default-browser-check", "--window-size=1280,800", "--disable-sync",
    // macOS Chrome otherwise reads or creates the login Keychain's "Chrome Safe Storage" item, the same key the author's own Chrome uses.
    "--use-mock-keychain",
    // A headed Chrome that was killed otherwise opens a "Restore pages?" window at its next start (measured on Chrome 158).
    "--hide-crash-restore-bubble", "--disable-crash-reporter", "--disable-breakpad",
    ...(env.MANUSCRIPT_RESEARCH_HEADLESS === "1" ? ["--headless=new"] : []), "--restore-last-session", "about:blank"];
}

function pipes(child: ChildProcess): { input: Writable; output: Readable } {
  const [, , , input, output] = child.stdio;
  if (!(input instanceof Writable) || !(output instanceof Readable)) throw new BrowserRefusal("The research browser pipe did not open.");
  return { input, output };
}

export type SpawnChrome = (command: string, args: readonly string[], options: SpawnOptions) => ChildProcess;
type Options = { spawn?: SpawnChrome; certificateSpki?: string };
type Watcher = { pid: number; started: string };
export interface ChromeHost {
  gated: boolean;
  grants?: GrantCoordinator;
  finished: Promise<unknown>;
  live(): boolean;
  prepare(profile: string, port: number, signal?: AbortSignal): Promise<ChromeRecord>;
  activate(chrome: ChromeRecord, watcher: Watcher): Promise<{ input: Writable; output: Readable }>;
  stop(chrome: ChromeRecord | undefined, cleanOnly: boolean, ms: number): Promise<void>;
  release(): Promise<void>;
}
const unclean = () => new ProfileInUse("The research browser did not close cleanly. Try again after it closes.");
async function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  let timer: NodeJS.Timeout | undefined;
  try { return await Promise.race([promise, new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), ms); })]); }
  finally { clearTimeout(timer); }
}

export async function reserveChromeHost(env: Record<string, string | undefined>, options: Options): Promise<ChromeHost> {
  if (env.MANUSCRIPT_DESKTOP_SIGNER === "1" || process.env.MANUSCRIPT_DESKTOP_SIGNER === "1" || adoptedSigner()) {
    if (options.spawn || options.certificateSpki || env.MANUSCRIPT_RESEARCH_CHROME !== undefined || process.env.MANUSCRIPT_RESEARCH_CHROME !== undefined) throw new SignerError("SIGNER_REFUSED");
    const signer = adoptedSigner();
    if (!signer) throw new SignerError("SIGNER_GONE");
    const gen = await signer.reserve();
    let prepared: ChromeRecord | undefined;
    const finished = gen.finished.promise;
    return {
      gated: true, grants: gen, finished, live: () => !gen.settled,
      async prepare(profile, port) {
        const { pid, lstart } = await gen.prepare(profile, port);
        prepared = { pid, started: lstart, profile };
        if (await processStart(pid) !== lstart) throw new SignerError("SIGNER_GONE");
        return prepared;
      },
      async activate(chrome, watcher) {
        await gen.registerWatch({ pid: watcher.pid, lstart: watcher.started });
        const started = await gen.activate();
        if (started.pid !== chrome.pid || started.lstart !== chrome.started || !await ownsChrome(chrome)) throw new SignerError("SIGNER_GONE");
        return gen;
      },
      async stop(chrome, cleanOnly, ms) {
        chrome ??= prepared;
        if (!chrome) return;
        const wasRunning = !gen.settled;
        try { await gen.endPipe(); } catch (error) { if (!signerGone(error)) throw error; }
        if (!await ownExit(chrome, ms)) {
          if (cleanOnly) throw unclean();
          await stopChrome(chrome);
          if (!await ownExit(chrome, 0)) throw unclean();
        }
        try {
          const kind = await within(finished, Math.max(ms, 5000));
          if (!kind || (cleanOnly && wasRunning && kind !== "closed")) throw unclean();
        } catch (error) {
          if (!signerGone(error)) throw error;
          if (cleanOnly) throw unclean();
        }
      },
      release: () => gen.release(),
    };
  }
  const binary = chromeExecutable(env);
  if (!binary) throw new BrowserRefusal("No research Chrome is installed.");
  const exited = Promise.withResolvers<number | null>();
  let child: ChildProcess | undefined;
  const live = () => !!child && child.exitCode === null && child.signalCode === null;
  return {
    gated: false, finished: exited.promise, live,
    async prepare(profile, port, signal) {
      const args = chromeArgs(profile, port, env);
      if (options.certificateSpki) {
        if (!/^[A-Za-z0-9+/]{43}=$/.test(options.certificateSpki)) throw new BrowserRefusal("Invalid witness certificate fingerprint.");
        args.unshift("--ignore-certificate-errors-spki-list=" + options.certificateSpki);
      }
      const proc = child = (options.spawn ?? spawn)(/* turbopackIgnore: true */ binary, args, { stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"], detached: true });
      proc.once("exit", exited.resolve);
      await abortable(new Promise<void>((resolve, reject) => { proc.once("spawn", resolve); proc.once("error", reject); }), signal);
      signal?.throwIfAborted();
      const started = proc.pid && await processStart(proc.pid);
      if (!proc.pid || !started || !live()) throw new BrowserRefusal("The research browser exited during start.");
      return { pid: proc.pid, started, profile };
    },
    async activate() {
      if (!child || !live()) throw new BrowserRefusal("The research browser exited during start.");
      return pipes(child);
    },
    async stop(chrome, cleanOnly, ms) {
      const wasRunning = live();
      if (!child) return;
      if (!chrome) {
        if (child.pid && live()) { child.kill("SIGKILL"); await within(exited.promise, 5000); }
        return;
      }
      const input = child.stdio[3];
      if (input instanceof Writable) input.end();
      if (cleanOnly) {
        if (wasRunning) await within(exited.promise, ms);
        if (live() || (wasRunning && child.exitCode !== 0)) throw unclean();
      } else { await ownExit(chrome, ms); await stopChrome(chrome); }
    },
    async release() {},
  };
}
