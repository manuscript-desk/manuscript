import net from "node:net";
import { afterEach, expect, it, vi } from "vitest";
import { hostPolicy } from "../net/host-policy";
import { connectAuthority, publicAddress, startEgressProxy, type EgressProxy } from "./egress";

let proxy: EgressProxy | undefined;
let witness: net.Server | undefined;
const sockets = new Set<net.Socket>();
afterEach(async () => {
  for (const socket of sockets) socket.destroy(); sockets.clear();
  await proxy?.close(); proxy = undefined;
  if (witness) await new Promise<void>((resolve) => witness!.close(() => resolve())); witness = undefined;
});
async function fixture(hosts = "fixture.test,other.test") {
  let deliveries = 0;
  witness = net.createServer((socket) => {
    deliveries++; sockets.add(socket); socket.on("error", () => {});
    socket.on("data", (bytes) => socket.write(bytes));
  });
  await new Promise<void>((resolve) => witness!.listen(0, "127.0.0.1", resolve));
  const port = (witness.address() as net.AddressInfo).port;
  const dial = vi.fn<(address: string, port: number) => net.Socket>(() => net.connect(port, "127.0.0.1"));
  const env = { MANUSCRIPT_WEB_HOSTS: hosts };
  proxy = await startEgressProxy({ policy: () => hostPolicy(env), lookup: async () => [{ address: "93.184.215.14", family: 4 }], dial });
  return { dial, env, deliveries: () => deliveries };
}
function request(raw: string): Promise<{ text: string; socket: net.Socket }> {
  return new Promise((resolve, reject) => {
    const socket = net.connect(proxy!.port, "127.0.0.1", () => socket.write(raw));
    sockets.add(socket); socket.on("error", reject);
    let text = "";
    socket.on("data", (chunk) => { text += chunk.toString(); if (text.includes("\r\n\r\n")) resolve({ text, socket }); });
  });
}
const connect = (host: string) => request(`CONNECT ${host} HTTP/1.1\r\nHost: ${host}\r\n\r\n`);

it("allows CONNECT to the checked address and forwards bytes", async () => {
  const { dial, deliveries } = await fixture();
  const { socket, text } = await connect("fixture.test:443");
  expect(text).toContain("200 Connection Established");
  const reply = new Promise<string>((resolve) => socket.once("data", (data) => resolve(data.toString())));
  socket.write("tunnel control"); expect(await reply).toBe("tunnel control");
  expect(dial).toHaveBeenCalledExactlyOnceWith("93.184.215.14", 443);
  expect(deliveries()).toBe(1);
  expect(Object.keys(proxy!.log()[0]).sort()).toEqual(["at", "channel", "host", "verdict"]);
});

it.each(["refused.test:443", "fixture.test:80", "fixture.test:444", "[::1]:443", "127.0.0.1:443", "fixture.test@refused.test:443"])("refuses %s without contacting the witness", async (host) => {
  const { dial, deliveries } = await fixture();
  expect((await connect(host)).text).toContain("403");
  expect(dial).not.toHaveBeenCalled(); expect(deliveries()).toBe(0);
});

it("refuses plain HTTP and WebSocket upgrades", async () => {
  const { dial } = await fixture();
  for (const headers of ["", "Connection: Upgrade\r\nUpgrade: websocket\r\n"]) {
    expect((await request(`GET http://fixture.test/ HTTP/1.1\r\nHost: fixture.test\r\n${headers}\r\n`)).text).toContain("403");
  }
  expect(dial).not.toHaveBeenCalled();
});

it.each([
  ["a mixed public and private answer", async () => [{ address: "93.184.215.14", family: 4 }, { address: "::1", family: 6 }]],
  ["a DNS error", async () => { throw Object.assign(new Error("queryA ENOTFOUND who.int"), { code: "ENOTFOUND" }); }],
  ["an empty answer", async () => []],
  ["an address of the wrong family", async () => [{ address: "93.184.215.14", family: 6 }]],
] as const)("refuses %s with the address verdict", async (_name, lookup) => {
  const dial = vi.fn(() => new net.Socket());
  proxy = await startEgressProxy({ lookup, dial });
  expect((await connect("who.int:443")).text).toContain("403");
  expect(dial).not.toHaveBeenCalled();
  expect(proxy.log().at(-1)).toMatchObject({ host: "who.int", verdict: "address" });
});

it.each([["127.0.0.1:443", "127.0.0.1"], ["[::1]:443", "::1"], ["93.184.215.14:443", "93.184.215.14"], ["localhost:443", "localhost"], ["printer.local:443", "printer.local"], ["db.internal:443", "db.internal"]])(
  "refuses the IP literal or local name %s even under a policy that allows every host", async (authority, host) => {
    const dial = vi.fn(() => new net.Socket());
    const lookup = vi.fn(async () => [{ address: "93.184.215.14", family: 4 }]);
    const everyHost = { allowsHost: () => ({ host, roles: ["read"] as const, why: "test" }), hostsFor: () => [host] };
    proxy = await startEgressProxy({ policy: () => everyHost, lookup, dial });
    expect((await connect(authority)).text).toContain("403");
    expect(lookup).not.toHaveBeenCalled(); expect(dial).not.toHaveBeenCalled();
    expect(proxy.log().at(-1)).toMatchObject({ host, verdict: "address" });
  });

it("logs the verdict of each refusal", async () => {
  await fixture();
  for (const [authority, verdict] of [["refused.test:443", "host"], ["fixture.test:80", "port"], ["fixture.test@refused.test:443", "syntax"]] as const) {
    expect((await connect(authority)).text).toContain("403");
    expect(proxy!.log().at(-1)?.verdict, authority).toBe(verdict);
  }
});

it("forwards the bytes that arrive with the CONNECT request", async () => {
  const { dial } = await fixture();
  const echoed = await new Promise<string>((resolve, reject) => {
    const socket = net.connect(proxy!.port, "127.0.0.1", () => socket.write("CONNECT fixture.test:443 HTTP/1.1\r\nHost: fixture.test\r\n\r\nearly bytes"));
    sockets.add(socket); socket.on("error", reject);
    let text = "";
    socket.on("data", (chunk) => { text += chunk.toString(); if (text.endsWith("early bytes")) resolve(text); });
  });
  expect(echoed).toBe("HTTP/1.1 200 Connection Established\r\n\r\nearly bytes");
  expect(dial).toHaveBeenCalledOnce();
});

it("invalidates a delayed lookup across a narrowing, even after the policy widens again", async () => {
  let resolve!: (addresses: { address: string; family: number }[]) => void;
  let entered!: () => void;
  const started = new Promise<void>((done) => { entered = done; });
  const dial = vi.fn(() => new net.Socket());
  const env = { MANUSCRIPT_WEB_HOSTS: "fixture.test" };
  proxy = await startEgressProxy({ policy: () => hostPolicy(env), lookup: () => { entered(); return new Promise((done) => { resolve = done; }); }, dial });
  const pending = connect("fixture.test:443"); await started;
  env.MANUSCRIPT_WEB_HOSTS = ""; proxy.refresh();
  env.MANUSCRIPT_WEB_HOSTS = "fixture.test"; proxy.refresh();
  resolve([{ address: "93.184.215.14", family: 4 }]);
  expect((await pending).text).toContain("403"); expect(dial).not.toHaveBeenCalled();
  expect(proxy.log().at(-1)?.verdict).toBe("epoch");
});

it("destroys every tunnel on narrowing, including retained hosts", async () => {
  const { env } = await fixture();
  const first = await connect("fixture.test:443"), second = await connect("other.test:443");
  const gone = Promise.all([first.socket, second.socket].map((socket) => new Promise<void>((resolve) => socket.once("close", () => resolve()))));
  env.MANUSCRIPT_WEB_HOSTS = "fixture.test"; proxy!.refresh();
  await gone;
  expect(proxy!.active()).toEqual([]);
});

it("re-reads the policy for each connection and narrows on the next one", async () => {
  const { env, dial } = await fixture("fixture.test");
  expect((await connect("other.test:443")).text).toContain("403");
  env.MANUSCRIPT_WEB_HOSTS = "fixture.test,other.test";
  const kept = await connect("fixture.test:443");
  expect((await connect("other.test:443")).text).toContain("200 Connection Established");
  const gone = new Promise<void>((resolve) => kept.socket.once("close", () => resolve()));
  env.MANUSCRIPT_WEB_HOSTS = "other.test";
  expect((await connect("other.test:443")).text).toContain("200 Connection Established");
  await gone;
  expect((await connect("fixture.test:443")).text).toContain("403");
  expect(proxy!.active()).toEqual(["other.test"]);
  expect(dial).toHaveBeenCalledTimes(3);
});

it("refuses every host when the configured policy becomes invalid", async () => {
  const { env, dial } = await fixture("fixture.test");
  const kept = await connect("fixture.test:443");
  const gone = new Promise<void>((resolve) => kept.socket.once("close", () => resolve()));
  env.MANUSCRIPT_WEB_HOSTS = "http://bad";
  expect((await connect("fixture.test:443")).text).toContain("403");
  await gone;
  expect(dial).toHaveBeenCalledTimes(1);
});

it("rejects non-public IPv4 and IPv6 ranges and hostile authorities", () => {
  for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.31.255.255", "192.168.1.1", "192.0.2.1", "198.19.0.1", "224.0.0.1", "255.255.255.255", "::", "::1", "::ffff:127.0.0.1", "::ffff:7f00:1", "fc00::1", "fe80::1", "ff02::1", "2001:db8::1", "2002:7f00:1::", "64:ff9b::a00:1"]) expect(publicAddress(address), address).toBe(false);
  for (const address of ["1.1.1.1", "8.8.8.8", "2606:4700:4700::1111", "2001:4860:4860::8888"]) expect(publicAddress(address), address).toBe(true);
  for (const raw of ["https://who.int:443", "who.int:443/path", "who.int:443#secret", "who.int:443?secret", "who.int:443@evil.test", "who.int:443\r\n", "who..int:443"]) expect(connectAuthority(raw)).toBeNull();
});

it("follows the engine's channel on every connection, reports refusals and destroys held tunnels when the channel narrows", async () => {
  let deliveries = 0;
  witness = net.createServer((socket) => { deliveries++; sockets.add(socket); socket.on("error", () => {}); socket.on("data", (bytes) => socket.write(bytes)); });
  await new Promise<void>((resolve) => witness!.listen(0, "127.0.0.1", resolve));
  const port = (witness.address() as net.AddressInfo).port;
  const env = { MANUSCRIPT_WEB_HOSTS: "fixture.test", MANUSCRIPT_LIBRARY_PROXY: "proxy.library.test", MANUSCRIPT_LIBRARY_IDP: "idp.signin.test" };
  let channel: "browser-agent" | "browser-library" | "browser-author" = "browser-agent";
  const refused: { host: string | null; verdict: string; channel: string }[] = [];
  proxy = await startEgressProxy({
    policy: () => hostPolicy(env), channel: () => channel,
    onRefuse: (entry) => { refused.push({ host: entry.host, verdict: entry.verdict, channel: entry.channel }); throw new Error("a listener that throws"); },
    lookup: async () => [{ address: "93.184.215.14", family: 4 }], dial: () => net.connect(port, "127.0.0.1"),
  });
  for (const next of ["browser-agent", "browser-library"] as const) {
    channel = next;
    expect((await connect("idp.signin.test:443")).text).toContain("403");
    expect((await connect("proxy.library.test:443")).text).toContain(next === "browser-agent" ? "403" : "200");
  }
  expect(refused).toEqual([
    { host: "idp.signin.test", verdict: "host", channel: "browser-agent" },
    { host: "proxy.library.test", verdict: "host", channel: "browser-agent" },
    { host: "idp.signin.test", verdict: "host", channel: "browser-library" },
  ]);
  channel = "browser-author";
  const held = await connect("idp.signin.test:443");
  expect(held.text).toContain("200 Connection Established");
  expect(proxy.log().at(-1)).toMatchObject({ host: "idp.signin.test", verdict: "allowed", channel: "browser-author" });
  expect(proxy.active()).toContain("idp.signin.test");
  const library = await connect("fixture.test:443");
  const closed = Promise.all([held.socket, library.socket].map((socket) => new Promise<void>((resolve) => socket.once("close", () => resolve()))));
  channel = "browser-library";
  proxy.refresh();
  await closed;
  expect(proxy.active()).toEqual([]);
  expect(proxy.channel()).toBe("browser-library");
  expect((await connect("idp.signin.test:443")).text).toContain("403");
  expect(deliveries).toBe(3);
});
