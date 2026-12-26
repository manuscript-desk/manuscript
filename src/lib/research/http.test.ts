import { execFileSync } from "node:child_process";
import dns from "node:dns/promises";
import https from "node:https";
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { hostPolicy, HostPolicyError } from "@/lib/net/host-policy";
import { runFindSources } from "./find-tool";
import { isPublicAddress, researchHttp, resolvePublic } from "./http";

vi.mock("node:dns/promises", () => ({ default: { lookup: vi.fn() } }));
vi.mock("node:https", () => ({ default: { request: vi.fn() } }));
beforeEach(() => { vi.mocked(dns.lookup).mockResolvedValue([{ address: "93.184.216.34", family: 4 }] as never); });
afterEach(() => { vi.useRealTimers(); vi.resetAllMocks(); vi.unstubAllEnvs(); });
const signal = () => new AbortController().signal;
const url = (host = "doi.org") => new URL(`https://${host}/works`);
const starts: number[] = [];
function reply(body = "{}", statusCode = 200, headers = {}) {
  vi.mocked(https.request).mockImplementationOnce(((_url: URL, _options: unknown, callback: (response: unknown) => void) => {
    starts.push(Date.now());
    const request = Object.assign(new EventEmitter(), { end() {
      const response = Object.assign(new EventEmitter(), { statusCode, headers, destroy: vi.fn() });
      callback(response);
      response.emit("data", Buffer.from(body));
      response.emit("end");
    } });
    return request;
  }) as never);
}

it("starts the timeout only after the Crossref limiter releases the request", async () => {
  reply(); reply();
  const client = researchHttp({ signal: signal(), timeoutMs: 300 });
  await expect(Promise.all([client.getJson(url("api.crossref.org")), client.getJson(url("api.crossref.org"))])).resolves.toEqual([{}, {}]);
  expect(https.request).toHaveBeenCalledTimes(2);
}, 5000);
it("refuses a request or a redirect to a port other than 443", async () => {
  await expect(researchHttp({ signal: signal() }).getJson(new URL("https://api.openalex.org:8443/works"))).rejects.toThrow("port other than 443");
  expect(dns.lookup).not.toHaveBeenCalled();
  reply("", 302, { location: "https://api.openalex.org:8443/" });
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("port other than 443");
  expect(dns.lookup).toHaveBeenCalledTimes(1);
  expect(https.request).toHaveBeenCalledTimes(1);
  reply("{}");
  await expect(researchHttp({ signal: signal() }).getJson(new URL("https://api.openalex.org:443/works"))).resolves.toEqual({});
});
it.each(["127.0.0.1", "10.1.2.3", "172.16.1.1", "192.168.1.1", "169.254.169.254", "100.64.1.1", "0.0.0.0", "224.0.0.1", "198.18.0.1", "192.0.2.1", "255.255.255.255", "::1", "::", "fe80::1", "fc00::1", "fd12::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "2001:db8::1", "2002:7f00:1::", "64:ff9b::7f00:1", "nonsense"])("refuses the non-public address %s", (address) => {
  expect(isPublicAddress(address)).toBe(false);
});
it.each(["8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "2001:4860:4860::8888"])("allows public %s", (address) => {
  expect(isPublicAddress(address)).toBe(true);
});
it("refuses http on port 80, which the shared host policy allows, before DNS", async () => {
  expect(hostPolicy().allowsUrl("http://api.openalex.org:80/works", "fetch")).not.toBeNull();
  await expect(researchHttp({ signal: signal() }).getJson(new URL("http://api.openalex.org:80/works"))).rejects.toThrow("not https");
  expect(dns.lookup).not.toHaveBeenCalled();
});
it.each(["localhost", "LOCALHOST.", "app.localhost", "printer.local", "db.internal", "Db.Internal."])("refuses the local name %s before DNS, as the host policy does", async (host) => {
  await expect(resolvePublic(host, signal())).rejects.toThrow("local host");
  expect(dns.lookup).not.toHaveBeenCalled();
  expect(() => hostPolicy({ MANUSCRIPT_WEB_HOSTS: host })).toThrow(HostPolicyError);
});
it("refuses every search with the host policy's message when MANUSCRIPT_WEB_HOSTS is malformed", async () => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "lab.example.edu,");
  expect(() => researchHttp({ signal: signal() })).toThrow(HostPolicyError);
  const result = await runFindSources({ root: "/nonexistent", signal: signal() }, { claim: "Photonic is common", query: "photonic prevalence" });
  expect(result).toEqual({ ok: false, text: expect.stringMatching(/^Search refused: MANUSCRIPT_WEB_HOSTS contains an invalid value ""/) });
  expect(dns.lookup).not.toHaveBeenCalled();
  expect(https.request).not.toHaveBeenCalled();
});
it("refuses mixed public/private DNS answers and local names before connecting", async () => {
  vi.mocked(dns.lookup).mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }, { address: "::1", family: 6 }] as never);
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("non-public");
  await expect(resolvePublic("a.localhost", signal())).rejects.toThrow("local host");
  expect(https.request).not.toHaveBeenCalled();
});
it("sends GET only with no personal headers and pins the checked address", async () => {
  reply('{"ok":true}');
  expect(await researchHttp({ signal: signal() }).getJson(url())).toEqual({ ok: true });
  const options = vi.mocked(https.request).mock.calls[0][1] as https.RequestOptions;
  expect(options).toMatchObject({ method: "GET", agent: false, headers: { "User-Agent": "Manuscript-Research/1.0", "Accept-Encoding": "identity" } });
  const callback = vi.fn();
  (options.lookup as NonNullable<https.RequestOptions["lookup"]>)("rebound.example", {}, callback);
  expect(callback).toHaveBeenCalledWith(null, "93.184.216.34", 4);
  (options.lookup as NonNullable<https.RequestOptions["lookup"]>)("rebound.example", { all: true }, callback);
  expect(callback).toHaveBeenLastCalledWith(null, [{ address: "93.184.216.34", family: 4 }]);
  expect(dns.lookup).toHaveBeenCalledExactlyOnceWith("doi.org", { all: true });
});
it("checks every redirect host before DNS or connection", async () => {
  reply("", 302, { location: "https://evil.example/" });
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("fetch policy");
  expect(dns.lookup).toHaveBeenCalledTimes(1);
  expect(https.request).toHaveBeenCalledTimes(1);
});
it("refuses a redirect that leaves https", async () => {
  reply("", 302, { location: "http://api.openalex.org/works" });
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("not https");
  expect(dns.lookup).toHaveBeenCalledTimes(1);
});
it("checks and resolves an allowed redirect anew and refuses a private answer", async () => {
  reply("", 302, { location: "https://www.ebi.ac.uk/next" });
  vi.mocked(dns.lookup).mockResolvedValueOnce([{ address: "8.8.8.8", family: 4 }] as never).mockResolvedValueOnce([{ address: "fd00::1", family: 6 }] as never);
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("non-public");
  expect(https.request).toHaveBeenCalledTimes(1);
});
it("bounds redirect chains", async () => {
  for (let i = 0; i < 4; i++) reply("", 302, { location: "/next" });
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("Too many redirects");
});
it.each([{ body: "123456" }, { headers: { "content-length": "6" } }])("caps streamed and declared response bodies", async ({ body, headers }) => {
  reply(body, 200, headers);
  await expect(researchHttp({ signal: signal(), maxBytes: 5 }).getJson(url())).rejects.toThrow("body cap");
});
it("reports HTTP and malformed JSON failures", async () => {
  reply("", 429);
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("HTTP 429");
  reply("no json");
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow();
});
it("aborts stalled DNS on both run cancellation and timeout", async () => {
  vi.mocked(dns.lookup).mockImplementation(() => new Promise(() => {}));
  const controller = new AbortController();
  const pending = researchHttp({ signal: controller.signal }).getJson(url());
  controller.abort(new Error("run ended"));
  await expect(pending).rejects.toThrow("run ended");
  await expect(researchHttp({ signal: signal(), timeoutMs: 10 }).getJson(url())).rejects.toThrow("timed out");
  expect(https.request).not.toHaveBeenCalled();
});
it("shares Crossref pacing across clients and supports cancellation in the queue", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2035-01-01"));
  reply(); reply();
  const one = researchHttp({ signal: signal() }).getJson(url("api.crossref.org"));
  await vi.advanceTimersByTimeAsync(0);
  const controller = new AbortController();
  const cancelled = researchHttp({ signal: controller.signal }).getJson(url("api.crossref.org"));
  const assertion = expect(cancelled).rejects.toThrow("cancel queued");
  controller.abort(new Error("cancel queued"));
  await assertion;
  const two = researchHttp({ signal: signal() }).getJson(url("api.crossref.org"));
  await vi.advanceTimersByTimeAsync(999);
  expect(https.request).toHaveBeenCalledTimes(1);
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([one, two]);
  expect(https.request).toHaveBeenCalledTimes(2);
});

it("reports a malformed redirect without throwing from the response callback", async () => {
  reply("", 302, { location: "http://[" });
  await expect(researchHttp({ signal: signal() }).getJson(url())).rejects.toThrow("Invalid redirect URL");
});

it.each([["api.openalex.org"], ["www.ebi.ac.uk"]])("paces %s as Crossref is paced", async (host) => {
  reply(); reply();
  starts.length = 0;
  const client = researchHttp({ signal: signal() });
  await Promise.all([client.getJson(url(host)), client.getJson(url(host))]);
  expect(starts).toHaveLength(2);
  expect(starts[1] - starts[0]).toBeGreaterThanOrEqual(990);
}, 10_000);

function addressTable(): string[] {
  const v4 = (text: string) => text.split(".").reduce((value, part) => (value << BigInt(8)) | BigInt(part), BigInt(0));
  const v6 = (text: string) => {
    const [head, tail = ""] = text.split("::");
    const parts = (part: string) => part ? part.split(":") : [];
    const groups = [...parts(head), ...Array(8 - parts(head).length - parts(tail).length).fill("0"), ...parts(tail)];
    return groups.reduce((value, group) => (value << BigInt(16)) | BigInt(`0x${group}`), BigInt(0));
  };
  const show4 = (value: bigint) => [BigInt(24), BigInt(16), BigInt(8), BigInt(0)].map((shift) => (value >> shift) & BigInt(255)).join(".");
  const show6 = (value: bigint) => Array.from({ length: 8 }, (_, i) => ((value >> BigInt(112 - 16 * i)) & BigInt(0xffff)).toString(16)).join(":");
  const blocks4 = ["0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16", "172.16.0.0/12", "192.0.0.0/24", "192.0.0.0/29", "192.0.0.8/32", "192.0.0.9/32", "192.0.0.10/32", "192.0.0.170/31", "192.0.2.0/24", "192.31.196.0/24", "192.52.193.0/24", "192.88.99.0/24", "192.168.0.0/16", "192.175.48.0/24", "198.18.0.0/15", "198.51.100.0/24", "203.0.113.0/24", "224.0.0.0/4", "240.0.0.0/4", "255.255.255.255/32"];
  const blocks6 = ["::/128", "::1/128", "::ffff:0:0/96", "64:ff9b::/96", "64:ff9b:1::/48", "100::/64", "2000::/3", "2001::/23", "2001::/32", "2001:1::1/128", "2001:1::2/128", "2001:2::/48", "2001:3::/32", "2001:4:112::/48", "2001:10::/28", "2001:20::/28", "2001:30::/28", "2001:db8::/32", "2002::/16", "2620:4f:8000::/48", "3fff::/20", "5f00::/16", "fc00::/7", "fe80::/10", "fec0::/10", "ff00::/8"];
  const edges = (blocks: string[], bits: bigint, parse: (text: string) => bigint, show: (value: bigint) => string) => blocks.flatMap((block) => {
    const [base, prefix] = block.split("/");
    const first = parse(base);
    const last = first + (BigInt(1) << (bits - BigInt(prefix))) - BigInt(1);
    return [first - BigInt(1), first, first + BigInt(1), (first + last) / BigInt(2), last - BigInt(1), last, last + BigInt(1)].filter((value) => value >= BigInt(0) && value < BigInt(1) << bits).map(show);
  });
  return [...new Set([...edges(blocks4, BigInt(32), v4, show4), ...edges(blocks6, BigInt(128), v6, show6), "8.8.8.8", "93.184.216.34", "2606:4700:4700::1111", "::ffff:8.8.8.8", "::ffff:127.0.0.1"])];
}

it("never allows an address that fetch.py's ipaddress.is_global refuses", () => {
  const addresses = addressTable();
  const verdicts = JSON.parse(execFileSync("python3", ["-I", "-c", "import ipaddress, json, sys; print(json.dumps([ipaddress.ip_address(a).is_global for a in json.load(sys.stdin)]))"], { input: JSON.stringify(addresses), encoding: "utf8" })) as boolean[];
  expect(verdicts).toHaveLength(addresses.length);
  expect(addresses.filter((address, i) => isPublicAddress(address) && !verdicts[i])).toEqual([]);
  expect(addresses.filter((address) => isPublicAddress(address)).length).toBeGreaterThan(20);
});
