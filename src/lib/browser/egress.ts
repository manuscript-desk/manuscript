import { lookup } from "node:dns/promises";
import http from "node:http";
import net from "node:net";
import type { Duplex } from "node:stream";
import { hostPolicy, type Channel } from "../net/host-policy";
import { BrowserRefusal } from "./refusal";

type Policy = Pick<ReturnType<typeof hostPolicy>, "allowsHost" | "hostsFor">;
export interface EgressLog { host: string | null; verdict: "allowed" | "syntax" | "plain-http" | "port" | "host" | "address" | "epoch" | "connect"; channel: Channel; at: string }
export interface EgressOptions {
  policy?: () => Policy;
  // Read again on every refresh and every CONNECT, so the engine's state decides the channel.
  channel?: Channel | (() => Channel);
  // Called for every refusal, so the engine learns that a navigation wanted a sign-in host without reading the page.
  onRefuse?: (entry: EgressLog) => void;
  lookup?: (host: string) => Promise<readonly { address: string; family: number }[]>;
  dial?: (address: string, port: number) => net.Socket;
}

const CLOSED: Policy = { allowsHost: () => null, hostsFor: () => [] };

export function publicAddress(address: string): boolean {
  if (net.isIP(address) === 4) {
    const [a, b, c] = address.split(".").map(Number);
    return !(a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) || (a === 192 && (b === 168 || (b === 0 && (c === 0 || c === 2)) || (b === 88 && c === 99))) ||
      (a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) || (a === 203 && b === 0 && c === 113));
  }
  if (net.isIP(address) !== 6 || address.includes("%") || address.includes(".")) return false;
  const [left, right] = address.toLowerCase().split("::");
  const start = left ? left.split(":") : [];
  const end = right ? right.split(":") : [];
  const parts = [...start, ...Array(8 - start.length - end.length).fill("0"), ...end].map((part) => parseInt(part, 16));
  return parts[0] >= 0x2000 && parts[0] <= 0x3fff && parts[0] !== 0x2002 &&
    !(parts[0] === 0x2001 && (parts[1] < 0x200 || parts[1] === 0xdb8)) && !(parts[0] === 0x3fff && parts[1] < 0x1000);
}

export function connectAuthority(raw: string): { host: string; port: number } | null {
  const match = /^(\[[0-9a-f:]+\]|[a-z0-9.-]+):([0-9]{1,5})$/i.exec(raw);
  if (!match) return null;
  const host = match[1].toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!net.isIP(host) && (host.length > 253 || !host.split(".").every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(part)))) return null;
  return { host, port: Number(match[2]) };
}

export async function startEgressProxy(options: EgressOptions = {}) {
  const readPolicy = options.policy ?? (() => hostPolicy());
  const channelOption = options.channel ?? "browser-agent";
  const currentChannel = typeof channelOption === "function" ? channelOption : () => channelOption;
  let channel = currentChannel();
  let policy = CLOSED;
  let epoch = 0;
  let closed = false;
  const logs: EgressLog[] = [];
  const clients = new Set<Duplex>();
  const tunnels = new Map<Duplex, { host: string; upstream: net.Socket }>();
  const refresh = () => {
    let next: Policy;
    try { next = readPolicy(); } catch { next = CLOSED; }
    const nextChannel = currentChannel();
    const after = next.hostsFor(nextChannel);
    const narrowing = policy.hostsFor(channel).some((host) => !after.includes(host));
    policy = next;
    channel = nextChannel;
    if (!narrowing) return;
    epoch++;
    for (const [client, { upstream }] of tunnels) { upstream.destroy(); client.destroy(); }
  };
  refresh();
  const log = (host: string | null, verdict: EgressLog["verdict"], at = channel) => {
    const entry: EgressLog = { host, verdict, channel: at, at: new Date().toISOString() };
    logs.push(entry);
    if (logs.length > 500) logs.shift();
    if (verdict !== "allowed") { try { options.onRefuse?.({ ...entry }); } catch { /* a listener never breaks the wall */ } }
  };
  const server = http.createServer({ maxHeaderSize: 8192, headersTimeout: 10_000, requestTimeout: 10_000 }, (_req, res) => {
    log(null, "plain-http");
    res.writeHead(403, { Connection: "close" });
    res.end();
  });
  server.on("connection", (socket) => {
    clients.add(socket);
    socket.on("error", () => socket.destroy());
    socket.on("close", () => { clients.delete(socket); tunnels.get(socket)?.upstream.destroy(); tunnels.delete(socket); });
  });
  server.on("clientError", (_error, socket) => socket.destroy());
  server.on("upgrade", (_req, socket) => { log(null, "plain-http"); socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n"); });
  server.on("connect", (req, client, head) => {
    refresh();
    const started = epoch;
    const asked = channel;
    const authority = connectAuthority(req.url ?? "");
    const host = authority?.host ?? null;
    const refuse = (verdict: EgressLog["verdict"]) => {
      log(host, verdict, asked);
      client.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
    };
    const timeout = setTimeout(() => client.destroy(), 10_000);
    client.once("close", () => clearTimeout(timeout));
    void (async () => {
      if (!authority) return refuse("syntax");
      if (authority.port !== 443) return refuse("port");
      if (net.isIP(authority.host) || /(^|\.)(localhost|local|internal)$/.test(authority.host)) return refuse("address");
      if (!policy.allowsHost(authority.host, asked)) return refuse("host");
      let addresses: readonly { address: string; family: number }[];
      try { addresses = await (options.lookup ?? ((name) => lookup(name, { all: true })))(authority.host); }
      catch { return refuse("address"); }
      if (!addresses.length || addresses.some(({ address, family }) => !publicAddress(address) || net.isIP(address) !== family)) return refuse("address");
      refresh();
      if (closed || started !== epoch) return refuse("epoch");
      if (client.destroyed) return;
      if (!policy.allowsHost(authority.host, channel)) return refuse("host");
      const upstream = (options.dial ?? ((address, port) => net.connect({ host: address, port })))(addresses[0].address, 443);
      tunnels.set(client, { host: authority.host, upstream });
      upstream.on("error", () => { log(host, "connect"); client.destroy(); });
      upstream.on("close", () => { client.destroy(); tunnels.delete(client); });
      upstream.once("connect", () => {
        if (closed || started !== epoch || client.destroyed) { upstream.destroy(); return; }
        clearTimeout(timeout);
        log(host, "allowed", asked);
        client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
        if (head.length) upstream.write(head);
        client.pipe(upstream);
        upstream.pipe(client);
      });
    })().catch(() => refuse("connect"));
  });
  await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(0, "127.0.0.1", resolve); });
  const address = server.address();
  if (!address || typeof address === "string") throw new BrowserRefusal("The research proxy has no TCP port.");
  return {
    port: address.port,
    log: () => logs.map((entry) => ({ ...entry })),
    active: () => [...tunnels.values()].map(({ host }) => host),
    channel: () => channel,
    refresh,
    async close() {
      closed = true;
      epoch++;
      for (const client of clients) client.destroy();
      for (const { upstream } of tunnels.values()) upstream.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

export type EgressProxy = Awaited<ReturnType<typeof startEgressProxy>>;
