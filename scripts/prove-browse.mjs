import "./research-loader.mjs";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { researchTools } = await import("../src/lib/research/host.ts");
const { researchBrowser } = await import("../src/lib/browser/engine.ts");
const { alive } = await import("../src/lib/browser/chrome-process.mjs");
const appDir = path.resolve(import.meta.dirname, "..");
const root = process.env.MANUSCRIPT_ROOT ?? appDir;
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "research-browse-proof-"));
const previous = { profile: process.env.MANUSCRIPT_RESEARCH_PROFILE, headless: process.env.MANUSCRIPT_RESEARCH_HEADLESS };
process.env.MANUSCRIPT_RESEARCH_PROFILE = path.join(scratch, "profile");
process.env.MANUSCRIPT_RESEARCH_HEADLESS = process.env.RESEARCH_PROOF_HEADED === "1" ? "0" : "1";
const evidence = process.env.RESEARCH_PROOF_EVIDENCE ? path.resolve(process.env.RESEARCH_PROOF_EVIDENCE) : null;
const text = (result) => result.content.map((part) => part.text).join("\n");
const where = (view) => /^View \d+ of (.+)$/m.exec(view)?.[1];
const blank = (view) => /^\(no readable text\)$/m.test(view) ? " and no readable text" : "";
const refOf = (view, pattern, page, control) => {
  const line = view.split("\n").find((entry) => pattern.test(entry));
  assert.ok(line, `${page} (${where(view) ?? "no view"}) loaded with no ${control}${blank(view)}, so the live site did not give the page the proof needs (no ref line matches ${pattern})`);
  return /^\[(\d+:[lbs]\d+)\]/.exec(line)[1];
};
let browser, pid, watcher;
try {
  const tools = new Map(researchTools().map((tool) => [tool.name, tool]));
  const ctx = { root, runId: "browse-proof", signal: new AbortController().signal, images: false };
  const run = (name, input) => tools.get(`mcp__research__${name}`).run(input, ctx);
  browser = researchBrowser(root);
  const steps = [];
  const step = async (name, call) => {
    const result = await call;
    const reply = text(result);
    steps.push({ name, isError: !result.ok, reply });
    console.log(`measured: ${name}${result.ok ? "" : " (error)"}\n${reply}\n`);
    return reply;
  };

  const who = await step("open_page WHO photonic fact sheet", run("open_page", { url: "https://www.who.int/news-room/fact-sheets/detail/photonic" }));
  pid = browser.pid(); watcher = browser.watcherPid();
  const quote = /[^.\n]*50 million people worldwide[^.\n]*\./.exec(who)?.[0];
  assert.ok(quote, "the WHO view holds the 50 million sentence");
  console.log(`measured: quote from the WHO view: "${quote.trim()}"`);

  const linkRef = refOf(who, /^\[\d+:l\d+\] [^\n]*photonic[^\n]* \(www\.who\.int\)$/i, "The WHO photonic fact sheet", "photonic link on www.who.int");
  const followed = await step(`follow ${linkRef}`, run("follow", { ref: linkRef }));
  assert.match(followed, /^Followed ‘.+’\.\nView \d+ of /);

  const pubmed = await step("open_page PubMed", run("open_page", { url: "https://pubmed.ncbi.nlm.nih.gov/" }));
  if (/^Title: 403$/m.test(pubmed)) console.log("measured: PubMed answers 403 to the headless proof browser, so the search runs on PMC, the same NCBI service");
  const searchField = /^\[\d+:s\d+\]/m;
  const openPmc = (name) => step(name, run("open_page", { url: "https://pmc.ncbi.nlm.nih.gov/" }));
  let site = searchField.test(pubmed) ? pubmed : await openPmc("open_page PMC");
  if (!searchField.test(site)) {
    console.log(`measured: retry: the PMC home page (${where(site) ?? "no view"}) loaded with no search field${blank(site)}, so the proof opens it once more, and only once`);
    site = await openPmc("open_page PMC, the one retry");
  }
  const fieldRef = refOf(site, searchField, "The PMC home page", "search field");
  const results = await step(`type_search ${fieldRef}`, run("type_search", { ref: fieldRef, text: "photonic incidence low income", submit: true }));
  assert.match(results, /^Typed ‘photonic incidence low income’ into ‘.+’ and submitted the search\./);
  assert.notEqual(where(results), where(site), "the search reached a new page");
  const labels = (view) => view.split("\n").filter((line) => /^\[\d+:l\d+\] /.test(line)).map((line) => line.replace(/^\[\d+:l\d+\] /, "").replace(/ \([a-z0-9.-]+\)$/, ""));
  const before = new Set(labels(site));
  const fresh = labels(results).filter((label) => !before.has(label));
  assert.ok(fresh.length > 0, "the results page has links that the search page did not");
  // The results page also adds site links, such as "PMC Open Access Subset", so only a new link whose label names photonic counts as a result title.
  const titles = fresh.filter((label) => /epilep/i.test(label));
  assert.ok(titles.length > 0, "the results page lists a result whose title names photonic");
  console.log(`measured: results page ${where(results)}, ${/^Title: (.*)$/m.exec(results)?.[1]}`);
  console.log(`measured: result titles (new links on the results page whose label names photonic, ${titles.length} of ${fresh.length} new links):\n${titles.slice(0, 8).join("\n")}`);
  for (const step of steps) assert.ok(step.reply.length < 4000, `${step.name} stays under the 4000-character cap`);
  if (evidence) {
    await fs.mkdir(evidence, { recursive: true });
    await fs.writeFile(path.join(evidence, "browse-steps.json"), JSON.stringify(steps, null, 2));
  }
  console.log("measured: PASS open, read, follow and search through the research host tools");
} finally {
  pid ??= browser?.pid(); watcher ??= browser?.watcherPid();
  await browser?.close();
  await fs.rm(scratch, { recursive: true, force: true });
  for (const owned of [pid, watcher].filter(Boolean)) assert.equal(await alive(owned), false);
  console.log(`measured: cleanup Chrome=${pid ?? "not started"} watcher=${watcher ?? "not started"} gone; scratch profile removed`);
  for (const [name, value] of [["MANUSCRIPT_RESEARCH_PROFILE", previous.profile], ["MANUSCRIPT_RESEARCH_HEADLESS", previous.headless]]) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
