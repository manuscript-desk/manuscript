import dns from "node:dns/promises";
import https from "node:https";
import { BlockList, isIP } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { hostPolicy, isLocalName } from "@/lib/net/host-policy";

export interface ResearchHttp {
  getJson(url: URL, init?: { accept?: string; signal?: AbortSignal }): Promise<unknown>;
}

export interface ResearchTextHttp {
  getText(url: URL, init?: { accept?: string; signal?: AbortSignal }): Promise<string>;
}

export type HttpFailure = "refused" | "status" | "timeout" | "unreadable";
export class ResearchHttpError extends Error {
  constructor(readonly kind: HttpFailure, message: string) { super(message); }
}
const refused = (message: string) => new ResearchHttpError("refused", message);

const nonPublic = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8],
  ["169.254.0.0", 16], ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24],
  ["192.88.99.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["198.51.100.0", 24],
  ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
] as const) nonPublic.addSubnet(address, prefix, "ipv4");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
for (const [address, prefix] of [["2001::", 23], ["2001:db8::", 32], ["2002::", 16], ["3fff::", 20]] as const) {
  nonPublic.addSubnet(address, prefix, "ipv6");
}

// Pairs with ipaddress.is_global in .agents/skills/read-paper/scripts/fetch.py; http.test.ts checks that this rule never allows an address that one refuses.
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !nonPublic.check(address, "ipv4");
  return family === 6 && globalV6.check(address, "ipv6") && !nonPublic.check(address, "ipv6");
}

function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

export async function resolvePublic(host: string, signal: AbortSignal): Promise<{ address: string; family: number }> {
  if (isLocalName(host)) throw refused("Refused a local host name.");
  const addresses = await abortable(dns.lookup(host, { all: true }), signal);
  if (!addresses.length || addresses.some(({ address }) => !isPublicAddress(address))) throw refused("Refused a non-public address.");
  return addresses[0];
}

const PACED_SERVICES = ["crossref.org", "openalex.org", "ebi.ac.uk"] as const;
const pacing = new Map<string, { queue: Promise<void>; lastStart: number }>();
async function pace(host: string, signal: AbortSignal): Promise<void> {
  const service = PACED_SERVICES.find((domain) => host === domain || host.endsWith(`.${domain}`));
  if (!service) return;
  const state = pacing.get(service) ?? { queue: Promise.resolve(), lastStart: 0 };
  pacing.set(service, state);
  const turn = state.queue.then(async () => {
    signal.throwIfAborted();
    const wait = state.lastStart + 1000 - Date.now();
    if (wait > 0) await delay(wait, undefined, { signal });
    signal.throwIfAborted();
    state.lastStart = Date.now();
  });
  state.queue = turn.catch(() => {});
  await abortable(turn, signal);
}

function checkedUrl(policy: ReturnType<typeof hostPolicy>, raw: string): URL {
  const parsed = URL.canParse(raw) ? new URL(raw) : null;
  if (parsed && parsed.protocol !== "https:") throw refused("Refused a request that is not https.");
  if (parsed && parsed.port !== "") throw refused("Refused a port other than 443.");
  const url = policy.allowsUrl(raw, "fetch");
  if (!url) throw refused("Refused a host outside the fetch policy.");
  return url;
}

function send(url: URL, checked: { address: string; family: number }, signal: AbortSignal, accept: string, maxBytes: number): Promise<{ redirect: string } | { body: string }> {
  return new Promise((resolve, reject) => {
    const request = https.request(url, {
      method: "GET", agent: false, signal,
      headers: { "User-Agent": "Manuscript-Research/1.0", Accept: accept, "Accept-Encoding": "identity" },
      lookup: (_hostname, lookupOptions, callback) => lookupOptions.all ? callback(null, [checked]) : callback(null, checked.address, checked.family),
    }, (res) => {
      res.on("error", reject);
      if ([301, 302, 303, 307, 308].includes(res.statusCode ?? 0) && res.headers.location) {
        res.destroy();
        try { resolve({ redirect: new URL(res.headers.location, url).href }); }
        catch { reject(refused("Invalid redirect URL.")); }
        return;
      }
      if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
        res.destroy();
        reject(new ResearchHttpError("status", `HTTP ${res.statusCode ?? "unknown"}`));
        return;
      }
      if (Number(res.headers["content-length"]) > maxBytes) {
        res.destroy();
        reject(new ResearchHttpError("unreadable", "Response exceeds the body cap."));
        return;
      }
      let size = 0;
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => {
        size += chunk.length;
        if (size > maxBytes) {
          res.destroy();
          reject(new ResearchHttpError("unreadable", "Response exceeds the body cap."));
        } else chunks.push(chunk);
      });
      res.on("end", () => resolve({ body: Buffer.concat(chunks).toString("utf8") }));
    });
    request.on("error", reject);
    request.end();
  });
}

export function researchHttp(options: {
  signal: AbortSignal; timeoutMs?: number; maxBytes?: number; policy?: ReturnType<typeof hostPolicy>;
}): ResearchHttp & ResearchTextHttp {
  const policy = options.policy ?? hostPolicy();
  const maxBytes = options.maxBytes ?? 2 * 1024 * 1024;
  const timeoutMs = options.timeoutMs ?? 10_000;
  async function getText(initial: URL, init?: { accept?: string; signal?: AbortSignal }): Promise<string> {
    const run = init?.signal ? AbortSignal.any([options.signal, init.signal]) : options.signal;
    let current = initial.href;
    for (let hop = 0; hop <= 3; hop++) {
      run.throwIfAborted();
      const url = checkedUrl(policy, current);
      await pace(url.hostname, run);
      const deadline = new AbortController();
      const timer = setTimeout(() => deadline.abort(new ResearchHttpError("timeout", "The request timed out.")), timeoutMs);
      const signal = AbortSignal.any([run, deadline.signal]);
      let response: { redirect: string } | { body: string };
      try {
        response = await send(url, await resolvePublic(url.hostname, signal), signal, init?.accept ?? "text/plain", maxBytes);
      } catch (error) {
        if (run.aborted) throw run.reason;
        if (deadline.signal.aborted) throw deadline.signal.reason;
        throw error;
      } finally { clearTimeout(timer); }
      if ("redirect" in response) {
        current = response.redirect;
        continue;
      }
      return response.body;
    }
    throw refused("Too many redirects.");
  }

  return {
    getText,
    async getJson(url, init) {
      const body = await getText(url, { ...init, accept: init?.accept ?? "application/json" });
      try { return JSON.parse(body) as unknown; }
      catch { throw new ResearchHttpError("unreadable", "The response is not JSON."); }
    },
  };
}
