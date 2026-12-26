import "./research-loader.mjs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

// Opens the configured institutional library login for a publisher page in a headless scratch profile and presses Skip the moment the hand-over opens,
// so the run ends in the hand-over without signing in and the engine never reads or shows the sign-in page.
const { createResearchBrowser } = await import("../src/lib/browser/engine.ts");
const { alive } = await import("../src/lib/browser/chrome-process.mjs");
const { parseLibraryIdpHosts, parseLibraryProxy } = await import("../src/lib/net/host-policy.ts");
const appDir = path.resolve(import.meta.dirname, "..");
const root = process.env.MANUSCRIPT_ROOT ?? appDir;
const proxy = parseLibraryProxy(process.env.MANUSCRIPT_LIBRARY_PROXY);
const idpHosts = parseLibraryIdpHosts(process.env.MANUSCRIPT_LIBRARY_IDP);
if (!proxy || idpHosts.length === 0) {
  console.error("Set MANUSCRIPT_LIBRARY_PROXY and MANUSCRIPT_LIBRARY_IDP before running prove-library-handover.mjs.");
  process.exit(2);
}
const landing = process.argv[2] ?? "https://www.thelancet.com";
const evidence = process.env.RESEARCH_PROOF_EVIDENCE;
const scratch = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "library-handover-proof-")));
const browser = createResearchBrowser(root, { env: { ...process.env, MANUSCRIPT_RESEARCH_PROFILE: path.join(scratch, "profile"), MANUSCRIPT_RESEARCH_HEADLESS: "1" } });
const quarantine = await fs.mkdtemp(path.join(scratch, "quarantine-"));
const seen = [];
let opened = null;
let pids = [];
let code = 1;
const watch = setInterval(() => {
  const state = browser.state();
  if (seen.at(-1) !== state.kind) seen.push(state.kind);
  pids = [...new Set([...pids, browser.pid(), browser.watcherPid()].filter((pid) => pid !== undefined))];
  if (state.kind === "author" && !opened) {
    opened = { reason: state.handover.reason, goal: state.handover.goal.kind, host: state.handover.host };
    console.log(`measured: hand-over opened, reason ${opened.reason}, goal ${opened.goal}, refused sign-in host ${opened.host}; Skip pressed: ${browser.skipHandover(state.handover.id)}`);
  }
}, 10);
try {
  const since = new Date(Date.now() - 1000).toISOString();
  const result = await browser.libraryPdf(landing, { quarantine });
  clearInterval(watch);
  const watchedHosts = (host) => host === proxy.host || host.endsWith(`.${proxy.host}`) || idpHosts.includes(host);
  const log = browser.log().filter((entry) => entry.at >= since && entry.host && watchedHosts(entry.host));
  console.log(`measured: states ${seen.join(" -> ")}`);
  console.log(`measured: result ${JSON.stringify(result)}`);
  for (const entry of log) console.log(`measured: wall ${entry.host} ${entry.verdict} on ${entry.channel}`);
  console.log(`measured: tunnels after the call: ${browser.tunnels().join(", ") || "none"}`);
  const firstSignIn = log.find((entry) => idpHosts.includes(entry.host));
  const pass = opened?.reason === "sign-in" && idpHosts.includes(opened.host) && firstSignIn?.verdict === "host" && firstSignIn.channel === "browser-library"
    && result.kind === "none" && /skipped/.test(result.reason) && !browser.tunnels().some((host) => watchedHosts(host));
  if (evidence) {
    await fs.mkdir(evidence, { recursive: true });
    await fs.writeFile(path.join(evidence, "wall.json"), JSON.stringify(log, null, 2));
    await fs.writeFile(path.join(evidence, "result.json"), JSON.stringify({ landing, states: seen, opened, result }, null, 2));
  }
  console.log(pass ? "PASS: the library refused the institutional sign-in host in the library channel and the engine handed over" : "FAIL: the run did not end in the sign-in hand-over");
  code = pass ? 0 : 1;
} finally {
  clearInterval(watch);
  await browser.close();
  await fs.rm(scratch, { recursive: true, force: true });
  const left = [];
  for (const pid of pids) if (await alive(pid)) left.push(pid);
  console.log(`measured: cleanup, Chrome and watcher PIDs ${pids.join(", ") || "none"} ${left.length ? `still running: ${left.join(", ")}` : "gone"}, scratch removed`);
  if (left.length) code = 1;
}
process.exit(code);
