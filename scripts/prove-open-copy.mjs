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
const { PDF_RUNGS } = await import("../src/lib/research/pdf.ts");
const appDir = path.resolve(import.meta.dirname, "..");
const root = process.env.MANUSCRIPT_ROOT ?? path.join(appDir, "examples/minimal-thesis");
const doi = process.env.RESEARCH_PROOF_DOI ?? "10.1111/epi.12741";
const expectation = { title: process.env.RESEARCH_PROOF_TITLE ?? "Burden of photonic in rural Kenya", author: process.env.RESEARCH_PROOF_AUTHOR ?? "Ibinda" };
const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "research-open-copy-proof-"));
const clone = path.join(scratch, "clone"), profile = path.join(scratch, "profile"), quarantine = path.join(scratch, "quarantine");
const runId = randomUUID();
const previous = { profile: process.env.MANUSCRIPT_RESEARCH_PROFILE, headless: process.env.MANUSCRIPT_RESEARCH_HEADLESS };
process.env.MANUSCRIPT_RESEARCH_PROFILE = profile;
process.env.MANUSCRIPT_RESEARCH_HEADLESS = "1";
let browser, pid, watcher, saved = false;
try {
  execFileSync("git", ["clone", "--quiet", "--no-hardlinks", root, clone]);
  await fs.mkdir(quarantine);
  await acquireLock(clone, { runId, sectionId: "open-copy-proof" });
  const add = researchTools({ quarantineRoot: quarantine, pdfRungs: PDF_RUNGS.filter((rung) => rung.id !== "library") }).find((tool) => tool.name === "mcp__research__add_source");
  browser = researchBrowser(clone);
  const since = new Date().toISOString();
  const result = await add.run({ ref: doi, expect: expectation }, { root: clone, runId, signal: new AbortController().signal, images: false });
  const reply = result.content.map((part) => part.text).join("\n");
  const writes = result.wrote ?? [];
  console.log(`measured: real add_source host tool for ${doi}\n${reply}`);
  pid = browser.pid(); watcher = browser.watcherPid();
  const hosts = new Map();
  for (const entry of browser.log().filter((entry) => entry.at >= since)) hosts.set(`${entry.host} ${entry.verdict}`, (hosts.get(`${entry.host} ${entry.verdict}`) ?? 0) + 1);
  console.log(`measured: research browser tunnels (host verdict count): ${[...hosts].map(([key, count]) => `${key} ${count}`).join("; ") || "none, the browser did not start"}`);
  assert.equal(result.ok, true);
  const key = /with key ([a-z0-9]+)\./.exec(reply)?.[1]; assert.ok(key);
  const entry = parseLibrary(await fs.readFile(path.join(clone, "references/library.bib"), "utf8")).entries.find((item) => item.key === key);
  console.log(`measured: entry ${key} ${JSON.stringify(entry.fields)}`);
  console.log(`measured: notifications ${writes.join(", ")}`);
  const rung = /PDF: (?:saved|doubtful) at sources\/papers\/[a-z0-9]+\.pdf \((open copy over plain HTTP|open copy through the research browser)\); (?:same-paper|doubtful)/.exec(reply)?.[1];
  saved = rung !== undefined;
  if (saved) {
    const rel = `sources/papers/${key}.pdf`, file = path.join(clone, rel);
    const bytes = await fs.readFile(file);
    assert.ok(writes.includes(rel));
    const textDir = path.join(scratch, "text"); await fs.mkdir(textDir);
    const extracted = await extractPdfText(clone, file, textDir);
    console.log(`measured: saved ${rel}, ${bytes.length} bytes, sha256=${createHash("sha256").update(bytes).digest("hex")}, ${extracted.pages.length} of its first two pages read`);
    console.log(`measured: page one starts "${extracted.pages[0].replace(/\s+/g, " ").slice(0, 160)}"`);
    if (process.env.RESEARCH_PROOF_EVIDENCE) {
      const evidence = path.resolve(process.env.RESEARCH_PROOF_EVIDENCE);
      await fs.mkdir(evidence, { recursive: true });
      await fs.copyFile(file, path.join(evidence, `${key}.pdf`));
      await fs.writeFile(path.join(evidence, "text.json"), JSON.stringify(extracted, null, 2));
    }
  }
  if (process.env.RESEARCH_PROOF_EVIDENCE) {
    const evidence = path.resolve(process.env.RESEARCH_PROOF_EVIDENCE);
    await fs.mkdir(evidence, { recursive: true });
    await fs.writeFile(path.join(evidence, "reply.txt"), `${reply}\n`);
    await fs.writeFile(path.join(evidence, "entry.json"), JSON.stringify(entry, null, 2));
    await fs.writeFile(path.join(evidence, "tunnels.json"), JSON.stringify(browser.log().filter((item) => item.at >= since), null, 2));
  }
  assert.deepEqual(await fs.readdir(quarantine), []);
  console.log("measured: quarantine folders remaining: 0");
  console.log(saved ? `measured: PASS PDF saved, rung "${rung}"` : "measured: NO PDF from any rung; the reply above says what each copy returned");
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
process.exitCode = saved ? 0 : 3;
