import { expect, it, vi } from "vitest";
import { runFindSources } from "./find-tool";
import { formatFind, type SourceCandidate } from "./search";

vi.mock("@/lib/text-limit", async (importOriginal) => ({ ...await importOriginal<typeof import("@/lib/text-limit")>(), MAX_OUTPUT_CHARS: 2000 }));

const source = (i: number): SourceCandidate => ({
  ref: `10.1000/limit${i}`, title: Array.from({ length: 20 }, (_, w) => `term${i}x${w}`).join(" "), authors: ["Silva"], year: 2020,
  venue: "Seizure", access: "unknown", citedBy: 1, inLibrary: null, foundIn: ["crossref"],
});

it("keeps find_sources under the agent's output limit", async () => {
  const output = formatFind({ candidates: Array.from({ length: 8 }, (_, i) => source(i)), unavailable: [], skipped: [] });
  expect(output.length).toBeLessThan(2000);
  expect(output).toMatch(/left out to stay under the 2,000-character result limit\.$/m);
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", `bad/${"x".repeat(5000)}`);
  try {
    const refused = await runFindSources({ root: "/nonexistent", signal: new AbortController().signal }, { claim: "c", query: "q" });
    expect(refused.text).toMatch(/^Search refused: [\s\S]{1984}\n\.\.\. \d+ more characters cut$/);
  } finally { vi.unstubAllEnvs(); }
});
