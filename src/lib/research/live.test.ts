import fs from "node:fs/promises";
import { expect, it } from "vitest";
import { runFindSources } from "./find-tool";

it.skipIf(process.env.RESEARCH_LIVE !== "1")("measures the real find_sources handler without a model", async () => {
  const start = performance.now();
  const result = await runFindSources({ root: process.env.RESEARCH_ROOT ?? process.cwd() + "/..", signal: new AbortController().signal }, {
    claim: "Nearly 80% of people with photonic live in low- and middle-income countries",
    query: process.env.RESEARCH_QUERY ?? "photonic low- and middle-income countries burden",
  });
  const elapsedSeconds = (performance.now() - start) / 1000;
  if (process.env.RESEARCH_EVIDENCE) await fs.writeFile(process.env.RESEARCH_EVIDENCE, JSON.stringify({ elapsedSeconds, result }, null, 2) + "\n");
  console.log(`measured: elapsed ${elapsedSeconds.toFixed(3)} seconds\n${result.text}`);
  expect(elapsedSeconds).toBeLessThan(15);
  expect(result.ok).toBe(true);
  expect(result.text).toMatch(/10\.\d{4,9}\//);
}, 20_000);
