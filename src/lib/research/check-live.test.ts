import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { acquireLock, releaseLock } from "@/lib/lock";
import type { CheckInput } from "./check-input";
import { researchTools } from "./host";
import { bundledReadPaperFile } from "./read-paper-path";

const CASES: { label: string; input: CheckInput; expects: string[] }[] = [
  { label: "song2023eeg note quote 1", input: { key: "song2023eeg", quote: "Conformer is a lightweight solution for EEG decoding without pre-training.", page: 9 }, expects: ["Record: matches", "is the same paper", "Quote: found on p. 9, the stated page."] },
  { label: "song2023eeg note quote 2", input: { key: "song2023eeg", quote: "the proposed method is trained and validated on each individual, and cannot utilize useful information from other subjects.", page: 9 }, expects: ["Record: matches", "is the same paper", "Quote: found on p. 9, the stated page."] },
  { label: "rashid2018eeg note quote 1", input: { key: "rashid2018eeg", quote: "We conclude that the performance of the ADS1299 in combination with wet Ag/AgCl electrodes is analogous to that of a laboratory-based system in a low frequency (<40 Hz) EEG recording", page: 1 }, expects: ["Record: matches", "is the same paper", "Quote: found on p. 1, the stated page."] },
  { label: "rashid2018eeg note quote 2", input: { key: "rashid2018eeg", quote: "the performance evaluation of the ADS199 performed in this research should be interpreted in relation with the used electrode system (Compumedics Neuroscan Quick-Cap) and the circuit board (OpenBCI Cyton V3-32 board)", page: 12 }, expects: ["Record: matches", "is the same paper", "Quote: found on p. 12, the stated page."] },
  { label: "changed word", input: { key: "song2023eeg", quote: "Conformer is a heavyweight solution for EEG decoding without pre-training.", page: 9 }, expects: ["Quote: not found in the PDF."] },
  { label: "claim number missing", input: { key: "song2023eeg", quote: "Conformer is a lightweight solution for EEG decoding without pre-training.", page: 9, claim: "EEG Conformer reaches 78.66% on dataset I without pre-training." }, expects: ["Numbers: missing from the quote: 78.66%."] },
  { label: "new quote written", input: { key: "song2023eeg", quote: "For Dataset I, the parameters of the Conformer increase by 17.6% compared to removing the self-attention module.", page: 9, claim: "Self-attention adds 17.6% more parameters on dataset I." }, expects: ["Quote: found on p. 9, the stated page.", "Note: added a line to notes/papers/song2023eeg.md under ## Quotes; the line is shown below.", "Numbers: every number in the claim is in the quote (17.6%)."] },
];

it.skipIf(process.env.RESEARCH_LIVE !== "1")("checks real records, PDFs and quotes through the research host tool", async () => {
  const repo = process.env.MANUSCRIPT_ROOT || path.resolve(import.meta.dirname, "../../../..");
  const scratch = await fs.mkdtemp(path.join(os.tmpdir(), "check-live-"));
  const root = path.join(scratch, "repo");
  const quarantineRoot = path.join(scratch, "quarantine");
  const runId = randomUUID();
  try {
    execFileSync("git", ["clone", "--quiet", "--no-hardlinks", repo, root]);
    execFileSync("git", ["remote", "remove", "origin"], { cwd: root });
    for (const file of ["scripts/bib.py", "scripts/fetch.py", "scripts/text.py", "assets/note-template.md"]) {
      const dest = path.join(root, ".agents/skills/read-paper", file);
      await fs.mkdir(path.dirname(dest), { recursive: true });
      await fs.copyFile(bundledReadPaperFile(file), dest);
    }
    await fs.mkdir(quarantineRoot);
    await acquireLock(root, { runId, sectionId: "check-live" });
    const writes: string[] = [];
    const check = researchTools({ quarantineRoot }).find((tool) => tool.name === "mcp__research__check_source")!;
    const signal = AbortSignal.timeout(240_000);
    for (const { label, input, expects } of CASES) {
      const result = await check.run(input, { root, runId, signal, images: false });
      writes.push(...(result.wrote ?? []));
      const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
      console.log(`measured: ${label}\n${text}\n`);
      expect(result.ok).toBe(true);
      for (const phrase of expects) expect(text).toContain(phrase);
    }
    expect(writes).toEqual(["notes/papers/song2023eeg.md"]);
    console.log(`measured: note diff\n${execFileSync("git", ["diff", "--", "notes/papers"], { cwd: root, encoding: "utf8" })}`);
    expect(await fs.readdir(quarantineRoot)).toEqual([]);
    console.log("measured: quarantine folders remaining: 0");
  } finally {
    await releaseLock(root, runId);
    await fs.rm(scratch, { recursive: true, force: true });
    console.log("measured: scratch clone removed");
  }
}, 300_000);
