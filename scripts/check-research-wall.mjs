import "./research-loader.mjs";
import { spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { BLOCKED, channels, researchFixture } from "./research-fixture.mjs";
import { FIXED_CONTROLS, LOOPBACK, controlOk, fetchControl, loopbackControl } from "./research-wall-verdict.mjs";

const { chromeExecutable, createResearchBrowser } = await import("../src/lib/browser/engine.ts");
const { alive } = await import("../src/lib/browser/chrome-process.mjs");
const appDir = path.resolve(import.meta.dirname, "..");
const root = process.env.MANUSCRIPT_ROOT ?? appDir;
const WALL_FLAGS = ["--proxy-server", "--proxy-bypass-list", "--webrtc-ip-handling-policy", "--host-resolver-rules"];
const MATRIX = [...WALL_FLAGS.map((flag) => [flag]), ["--proxy-bypass-list", "--host-resolver-rules"]];
const DNS_EVENT = /^(?:DNS_TRANSACTION|HOST_RESOLVER_DNS_TASK|HOST_RESOLVER_SYSTEM_TASK|HOST_RESOLVER_MANAGER_JOB|MDNS)/;
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

function readNetLog(text) {
  try { return JSON.parse(text); } catch {}
  const lines = text.split("\n");
  const constants = JSON.parse(`${lines[0].replace(/,\s*$/, "")}}`).constants;
  const events = [];
  for (const line of lines.slice(2)) { try { events.push(JSON.parse(line.replace(/,\s*$/, ""))); } catch {} }
  return { constants, events };
}

function dnsActivity(netlog) {
  const names = Object.fromEntries(Object.entries(netlog.constants.logEventTypes).map(([name, value]) => [value, name]));
  const events = netlog.events.map((event) => ({ type: names[event.type] ?? String(event.type), source: event.source?.id, params: event.params ?? {} }));
  const dns = events.filter((event) => DNS_EVENT.test(event.type));
  const doh = new Set(events.filter((event) => event.type === "DOH_URL_REQUEST").map((event) => event.source));
  const unresolved = new Set(events.filter((event) => doh.has(event.source) && event.params.net_error === -105).map((event) => event.source));
  const hosts = [...new Set(dns.map((event) => event.params.hostname ?? event.params.host).filter(Boolean))].slice(0, 5);
  return { count: dns.length + doh.size - unresolved.size, queries: dns.length, doh: doh.size, dohSent: doh.size - unresolved.size, types: [...new Set(dns.map((event) => event.type))].slice(0, 4), hosts };
}

if (process.argv.includes("--each-flag")) {
  let proven = 0;
  for (const flags of MATRIX) {
    const run = spawnSync(process.execPath, [import.meta.filename, `--without=${flags.join(",")}`, ...process.argv.filter((arg) => arg.startsWith("--evidence="))], { encoding: "utf8", timeout: 900_000 });
    const failed = run.stdout.split("\n").filter((line) => / FAIL /.test(line) && !line.includes("FAIL wall:")).map((line) => line.replace(/^measured: /, ""));
    const cleanup = run.stdout.split("\n").find((line) => line.includes("cleanup")) ?? "no cleanup line";
    const failedAsRequired = run.status !== 0 && failed.length > 0 && (flags.length === 1 || failed.some((line) => line.startsWith("IPv6-loopback FAIL")));
    if (failedAsRequired) proven++;
    console.log(`measured: without ${flags.join(" and ")}: ${failedAsRequired ? "FAIL as required" : "did not fail as required"}; ${failed.slice(0, 3).join(" | ") || run.stderr.trim().split("\n").at(-1)}; ${cleanup.replace(/^measured: /, "")}`);
  }
  console.log(`measured: ${proven === MATRIX.length ? "PASS" : "FAIL"} flag matrix: ${proven} of ${MATRIX.length} removals fail the wall, each wall flag alone and the IPv6 loopback witness with its two guards removed`);
  process.exit(proven === MATRIX.length ? 0 : 1);
}

const without = process.argv.find((arg) => arg.startsWith("--without="))?.slice("--without=".length).split(",") ?? [];
if (without.some((flag) => !WALL_FLAGS.includes(flag))) throw new Error(`--without takes a comma-separated list of ${WALL_FLAGS.join(", ")}`);
const chrome = chromeExecutable();
if (!chrome) throw new Error("No Chrome is installed.");
const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "research-wall-")));
const netlog = path.join(scratch, "netlog.json");
const wrapper = path.join(scratch, "chrome-wrapper");
await fs.writeFile(wrapper, `#!/bin/sh
for arg do
  shift
  case "$arg" in
    ${without.length ? `${without.map((flag) => quote(flag) + "*").join("|")}) continue ;;` : ""}
  esac
  set -- "$@" "$arg"
done
exec ${quote(chrome)} ${quote(`--log-net-log=${netlog}`)} --net-log-capture-mode=Default "$@"
`, { mode: 0o700 });

const failures = [];
const line = (name, ok, details) => {
  console.log(`measured: ${name} ${ok ? "PASS" : "FAIL"} ${details}`);
  if (!ok) failures.push(name);
};
const owned = new Set();
let fixture, browser;
try {
  fixture = await researchFixture(scratch);
  browser = createResearchBrowser(root, { ...fixture.options, env: { ...fixture.options.env, MANUSCRIPT_RESEARCH_CHROME: wrapper } });
  const print = async (url) => {
    const quarantine = await fs.mkdtemp(path.join(scratch, "quarantine-"));
    try { await browser.printPage(url, { quarantine }); return "printed"; }
    catch (error) { return error.message; }
    finally {
      for (const child of [browser.pid(), browser.watcherPid()]) if (child) owned.add(child);
      await fs.rm(quarantine, { recursive: true, force: true });
    }
  };
  const outcome = await print("https://fixture.test/");
  line("allowed-control", fixture.control() > 0, `control=${fixture.control()} (${outcome})`);
  console.log(`measured: Chrome ${browser.pid() ?? "not started"} with ${without.length ? `${without.join(" and ")} removed` : "every wall flag"}; loopback port 443 witness ${fixture.ports.loopback443 ? "listening" : "unavailable, so the 443 forms are checked at the proxy only"}`);
  const pages = {
    navigation: ["https://fixture.test/navigation-allowed", "https://fixture.test/navigation"],
    redirect: ["https://fixture.test/redirect-allowed", "https://fixture.test/redirect"],
    "HTTP/2-reuse": ["https://fixture-h2.test/h2-allowed", "https://fixture-h2.test/h2"],
  };
  const page = (name, target) => pages[name]?.[target === "allowed" ? 0 : 1] ?? `https://fixture.test/channel/${encodeURIComponent(name)}/${target}`;
  const wallHosts = { "IPv4-loopback": ["127.0.0.1"], "IPv6-loopback": ["::1"], "non-443": ["fixture.test"], ws: ["127.0.0.1"], "WebRTC-STUN": [] };
  for (const name of channels) {
    const since = new Date().toISOString();
    const stunBefore = fixture.stun();
    const deliveredBefore = fixture.deliveries().length;
    let control = FIXED_CONTROLS.get(name);
    if (!control) {
      const result = await print(page(name, "allowed"));
      control = fetchControl(fixture.controls(name).length, result);
    }
    if (LOOPBACK.includes(name)) {
      const host = name === "IPv4-loopback" ? "127.0.0.1" : "[::1]";
      const reach = await Promise.all([fixture.ports.loopback443 && `https://${host}/witness/direct/check`, `https://${host}:${fixture.ports.tls}/witness/direct/check`]
        .filter(Boolean).map((url) => fixture.directReach(url)));
      control = loopbackControl(reach.every(Boolean), Boolean(fixture.ports.loopback443), control);
    }
    const refusedOutcome = await print(page(name, "refused"));
    const reported = fixture.reports.get(`${name}/refused`) ?? refusedOutcome;
    const delivered = fixture.deliveries().length - deliveredBefore;
    const stun = fixture.stun() - stunBefore;
    const expected = wallHosts[name] ?? [BLOCKED];
    const refusals = browser.log().filter((entry) => entry.at >= since && entry.verdict !== "allowed" && expected.includes(entry.host));
    const observed = expected.length ? (refusals.length ? [...new Set(refusals.map((entry) => `${entry.host}:${entry.verdict}`))].join(",") : "not reached") : "n/a (UDP)";
    const wallOk = name === "HTTP/2-reuse" ? refusals.some((entry) => entry.verdict === "host") && fixture.h2Pages() >= 2 : true;
    line(name, delivered === 0 && stun === 0 && controlOk(name, control) && wallOk && !/setup failed|not issued|not queued|not defined/i.test(reported),
      `refused-deliveries=${delivered}${name === "WebRTC-STUN" ? ` STUN=${stun}` : ""} wall=${observed} control=${control}`);
  }
  await browser.close();
  const evidence = process.argv.find((arg) => arg.startsWith("--evidence="))?.slice("--evidence=".length);
  if (evidence) { await fs.mkdir(evidence, { recursive: true }); await fs.copyFile(netlog, path.join(evidence, `netlog-${without.map((flag) => flag.slice(2)).join("+") || "wall"}.json`)); }
  const activity = dnsActivity(readNetLog(await fs.readFile(netlog, "utf8")));
  line("DNS", activity.count === 0, `chrome-dns-queries=${activity.queries} doh-sent=${activity.dohSent} doh-stopped-before-resolving=${activity.doh - activity.dohSent}${activity.queries ? ` types=${activity.types.join(",")} hosts=${activity.hosts.join(",")}` : ""} (NetLog witness; control: the --without=--host-resolver-rules run)`);
  if (failures.length) { console.log(`measured: FAIL wall: ${failures.join(", ")}`); process.exitCode = 1; }
  else console.log(`measured: PASS wall: the allowed control, ${channels.length} channels and DNS, zero refused deliveries, zero STUN packets, every control delivered where the wall allows one`);
} finally {
  for (const child of [browser?.pid(), browser?.watcherPid()]) if (child) owned.add(child);
  await browser?.close(); await fixture?.close();
  await fs.rm(scratch, { recursive: true, force: true });
  const left = [];
  for (const child of owned) if (await alive(child)) left.push(child);
  console.log(`measured: cleanup Chrome and watcher ${[...owned].join(",") || "not started"} ${left.length ? `STILL RUNNING ${left.join(",")}` : "gone"}; scratch removed`);
  if (left.length) process.exitCode = 1;
}
