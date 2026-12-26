import "./research-loader.mjs";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { researchTools } = await import("../src/lib/research/host.ts");
const { acquireLock, releaseLock } = await import("../src/lib/lock.ts");
const { researchBrowser } = await import("../src/lib/browser/engine.ts");
const { alive } = await import("../src/lib/browser/chrome-process.mjs");
const { extractPdfText } = await import("../src/lib/research/pdf-jail.ts");
const { parseLibrary } = await import("../src/lib/bibliography/library.ts");
const appDir = path.resolve(import.meta.dirname, "..");
const root = process.env.MANUSCRIPT_ROOT ?? path.join(appDir, "examples/minimal-thesis");
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "research-page-proof-"));
const clone = path.join(scratch, "clone"), profile = path.join(scratch, "profile"), quarantine = path.join(scratch, "quarantine");
const runId = randomUUID();
const previous = { profile: process.env.MANUSCRIPT_RESEARCH_PROFILE, headless: process.env.MANUSCRIPT_RESEARCH_HEADLESS };
process.env.MANUSCRIPT_RESEARCH_PROFILE = profile;
process.env.MANUSCRIPT_RESEARCH_HEADLESS = "1";
let browser, pid, watcher;
try {
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", root, clone]);
  await fs.mkdir(quarantine);
  await acquireLock(clone, { runId, sectionId: "page-snapshot-proof" });
  const tool = researchTools({ quarantineRoot: quarantine }).find((candidate) => candidate.name === "mcp__research__add_source");
  browser = researchBrowser(clone);
  const ref = "https://www.who.int/news-room/fact-sheets/detail/photonic";
  const result = await tool.run({ ref, expect: { title: "Photonic", author: "World Health Organization" } }, { root: clone, runId, signal: new AbortController().signal, images: false });
  const reply = result.content.map((part) => (part.type === "text" ? part.text : "")).join("");
  const writes = result.wrote ?? [];
  console.log(`measured: real add_source host tool\n${reply}`);
  pid = browser.pid(); watcher = browser.watcherPid();
  assert.equal(result.ok, true);
  assert.match(reply, /PDF: page snapshot saved at sources\/papers\/[a-z0-9]+\.pdf/);
  const key = /with key ([a-z0-9]+)\./.exec(reply)?.[1]; assert.ok(key);
  const bib = await fs.readFile(path.join(clone, "references/library.bib"), "utf8");
  const entry = parseLibrary(bib).entries.find((entry) => entry.key === key);
  assert.equal(entry.type, "online"); assert.equal(entry.fields.url, ref);
  const rel = `sources/papers/${key}.pdf`, file = path.join(clone, rel);
  const bytes = await fs.readFile(file);
  assert.ok(writes.includes("references/library.bib")); assert.ok(writes.includes(rel));
  const textDir = path.join(scratch, "text"); await fs.mkdir(textDir);
  const extracted = await extractPdfText(clone, file, textDir);
  const quote = "Around 50 million people worldwide have photonic";
  assert.ok(extracted.pages.join(" ").replace(/\s+/g, " ").includes(quote));
  console.log(`measured: entry ${JSON.stringify(entry.fields)}`);
  console.log(`measured: saved ${rel}, ${bytes.length} bytes, sha256=${createHash("sha256").update(bytes).digest("hex")}`);
  console.log(`measured: extracted text contains "${quote}"`);
  console.log(`measured: notifications ${writes.join(", ")}`);
  assert.deepEqual(await fs.readdir(quarantine), []);
  if (process.env.RESEARCH_PROOF_EVIDENCE) {
    const evidence = path.resolve(process.env.RESEARCH_PROOF_EVIDENCE);
    await fs.mkdir(evidence, { recursive: true });
    await fs.copyFile(file, path.join(evidence, `${key}.pdf`));
    await fs.writeFile(path.join(evidence, "entry.json"), JSON.stringify(entry, null, 2));
    await fs.writeFile(path.join(evidence, "text.json"), JSON.stringify(extracted, null, 2));
  }
  console.log("measured: PASS WHO entry, validated snapshot and quote; quarantine empty");
} finally {
  pid ??= browser?.pid(); watcher ??= browser?.watcherPid();
  await browser?.close(); await releaseLock(clone, runId);
  await fs.rm(scratch, { recursive: true, force: true });
  for (const owned of [pid, watcher].filter(Boolean)) assert.equal(await alive(owned), false);
  console.log(`measured: cleanup Chrome=${pid ?? "not started"} watcher=${watcher ?? "not started"} gone; scratch profile and clone removed`);
  for (const [name, value] of [["MANUSCRIPT_RESEARCH_PROFILE", previous.profile], ["MANUSCRIPT_RESEARCH_HEADLESS", previous.headless]]) {
    if (value === undefined) delete process.env[name]; else process.env[name] = value;
  }
}
