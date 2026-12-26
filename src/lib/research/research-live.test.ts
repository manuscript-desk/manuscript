import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { PDF_RUNGS } from "./pdf";
import { bundledReadPaperFile } from "./read-paper-path";
import { runAddSource } from "./server";

it.skipIf(process.env.RESEARCH_LIVE !== "1")("saves a real open PDF and reports a closed DOI through the public tool factory", async () => {
  const example = path.join(appRoot(), "examples/minimal-thesis");
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "research-live-"));
  const root = path.join(scratch, "repo");
  const quarantineRoot = path.join(scratch, "quarantine");
  const runId = randomUUID();
  try {
    await fs.cp(example, root, { recursive: true });
    execFileSync("git", ["init", "-q"], { cwd: root });
    for (const script of ["bib.py", "fetch.py", "text.py"]) {
      const dest = path.join(root, ".agents/skills/read-paper/scripts", script);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(bundledReadPaperFile(`scripts/${script}`), dest);
    }
    await fs.mkdir(quarantineRoot);
    await acquireLock(root, { runId, sectionId: "research-live" });
    const writes: string[] = [];
    // The library rung hands a sign-in to the author, who is not at this test.
    const options = { root, runId, quarantineRoot, signal: AbortSignal.timeout(240_000), onWrite: (rel: string) => writes.push(rel), pdfRungs: PDF_RUNGS.filter((rung) => rung.id !== "library") };
    const open = await runAddSource(options, { ref: "10.1371/journal.pmed.1000162", expect: { title: "Packages of care for photonic", author: "Mbuba" } });
    const openText = open.text;
    console.log(`measured: open DOI\n${openText}`);
    expect(open.ok).toBe(true);
    expect(openText).toMatch(/PDF: saved at sources\/papers\/[a-z0-9]+\.pdf \(open copy over plain HTTP\); same-paper/);
    const key = /with key ([a-z0-9]+)\./.exec(openText)?.[1];
    expect(key).toBeDefined();
    expect((await fs.stat(path.join(root, `sources/papers/${key}.pdf`))).size).toBeGreaterThanOrEqual(1024);
    expect(writes).toContain(`sources/papers/${key}.pdf`);
    const closed = await runAddSource(options, { ref: "10.1016/S0140-6736(12)61381-6", expect: { title: "Photonic", author: "Newton" } });
    const closedText = closed.text;
    console.log(`measured: closed DOI\n${closedText}`);
    expect(closed.ok).toBe(true);
    expect(closedText).toContain("PDF: no open or library copy. Open copy over plain HTTP: No open copy found. Open copy through the research browser: OpenAlex and Europe PMC list no open copy.");
    expect(await fs.readdir(quarantineRoot)).toEqual([]);
    console.log("measured: quarantine folders remaining: 0");
  } finally {
    await releaseLock(root, runId);
    await fs.rm(scratch, { recursive: true, force: true });
    console.log("measured: scratch clone removed");
  }
}, 300_000);
