import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { MAX_OUTPUT_CHARS } from "@/lib/text-limit";
import type { CiteKey } from "@/lib/bibliography/types";
import { expectLinesPass } from "@/test/expect-lines";
import crossref from "./fixtures/crossref.json";
import openalex from "./fixtures/openalex.json";
import europepmc from "./fixtures/europepmc.json";
import { runFindSources } from "./find-tool";
import { checkResearchTool } from "./host";
import { ResearchHttpError } from "./http";
import { cleanField, expectHint, findSources, formatFind, mergeCandidates, parseCrossref, parseEuropePmc, parseOpenAlex } from "./search";
import { RESEARCH_TOOL_NAMES, researchTitle } from "./tools";

const input = { claim: "a claim kept local", query: "photonic burden", limit: undefined as number | undefined };
const parsed = parseOpenAlex(openalex).candidates;
it("parses recorded real responses at the boundary", () => {
  expect(parsed).toHaveLength(2);
  expect(parsed[0]).toMatchObject({ ref: expect.stringMatching(/^10\./), title: expect.any(String), year: expect.any(Number), citedBy: expect.any(Number), foundIn: ["openalex"] });
  expect(parseCrossref(crossref).candidates[0]).toMatchObject({ ref: "10.1016/j.yebeh.2020.106949", authors: ["Singh", "Sander"], year: 2020, access: "unknown" });
  expect(parseEuropePmc(europepmc).candidates).toHaveLength(2);
  expect(() => parseOpenAlex({ error: "oops" })).toThrow();
  expect(parseCrossref({ message: { items: [{ DOI: 3 }, {}] } })).toEqual({ candidates: [], skipped: { "no DOI": 2 } });
});
it("distinguishes explicit closed access from unknown", () => {
  expect(parseOpenAlex({ results: [{ title: "Closed", doi: "10.1000/closed", open_access: { is_oa: false } }, { title: "Unknown", doi: "10.1000/unknown" }] }).candidates.map((work) => work.access)).toEqual(["closed", "unknown"]);
});
it("merges normalised DOIs, enriches metadata and ranks by reciprocal rank fusion", () => {
  const first = { ...parsed[0], ref: "https://doi.org/10.1000/SHARED", access: "closed" as const };
  const second = { ...parsed[1], ref: "10.1000/second" };
  const duplicate = { ...first, ref: "doi:10.1000/shared", foundIn: ["crossref" as const], access: "unknown" as const };
  const key = "existing2020" as CiteKey;
  const result = mergeCandidates([[second, first], [duplicate, duplicate]], new Map([["10.1000/shared", key]]));
  expect(result).toHaveLength(2);
  expect(result[0]).toMatchObject({ ref: "10.1000/shared", foundIn: ["openalex", "crossref"], access: "closed", inLibrary: key });
  expect(mergeCandidates([[first], [second]])[0].ref).toBe("10.1000/second");
});
it("takes the title and family names from Crossref, which serves the record add_source checks", () => {
  const fromOpenAlex = { ...parsed[0], ref: "10.1000/x", title: "Photonic in poor regions", authors: ["Garcia"] };
  const fromCrossref = { ...fromOpenAlex, title: "Photonic in poor regions of the world", authors: ["Newton", "Garcia"], foundIn: ["crossref" as const] };
  const fromEuropePmc = { ...fromOpenAlex, title: "Photonic in poor regions of the world.", authors: ["Other"], foundIn: ["europepmc" as const] };
  expect(mergeCandidates([[fromOpenAlex], [fromCrossref], [fromEuropePmc]])[0]).toMatchObject({ title: "Photonic in poor regions of the world", authors: ["Newton", "Garcia"] });
  expect(parseCrossref({ message: { items: [{ DOI: "10.1000/y", title: ["Issued only"], issued: { "date-parts": [[2012, 9]] } }] } }).candidates[0].year).toBe(2012);
});
it("starts all backends in parallel, sends only the query and reports partial failures", async () => {
  const started: URL[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const http = { getJson: vi.fn(async (url: URL) => {
    started.push(url);
    await gate;
    if (url.hostname.includes("crossref")) throw new ResearchHttpError("status", "HTTP 429");
    return url.hostname.includes("openalex") ? openalex : europepmc;
  }) };
  const pending = findSources(input, http, async () => new Map());
  await vi.waitFor(() => expect(started).toHaveLength(3));
  for (const url of started) {
    expect(url.href).not.toContain("claim");
    expect(url.href).not.toContain("mailto");
    expect([...url.searchParams.values()]).toContain(input.query);
  }
  release();
  const result = await pending;
  expect(result.unavailable).toEqual([{ backend: "crossref", reason: "answered HTTP 429" }]);
  expect(result.candidates.length).toBeGreaterThan(0);
  expect(expectLinesPass(formatFind(result))).toContain("crossref: answered HTTP 429.");
});
it("keeps waiting for the requested Crossref paper after OpenAlex returns alternatives", async () => {
  vi.useFakeTimers();
  try {
    const doi = "10.1016/s0140-6736(12)61381-6";
    const title = "Photonic in poor regions of the world";
    const http = { getJson: async (url: URL, init?: { signal?: AbortSignal }) => {
      if (url.hostname.includes("openalex")) return openalex;
      if (!url.hostname.includes("crossref")) return europepmc;
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      init?.signal?.throwIfAborted();
      return { message: { items: [{ DOI: doi, title: [title], author: [{ family: "Newton" }] }] } };
    } };
    const search = findSources(input, http, async () => new Map());
    await vi.advanceTimersByTimeAsync(2_500);
    const result = await search;
    const candidate = result.candidates.find(({ ref }) => ref === doi);
    expect(result.unavailable).toEqual([]);
    expect(candidate).toMatchObject({ foundIn: ["crossref"] });
    expect(expectHint(candidate!)).toEqual({ title, author: "Newton" });
  } finally { vi.useRealTimers(); }
});
it("trims only Europe PMC two seconds after both other backends settle with candidates", async () => {
  vi.useFakeTimers();
  try {
    let signal: AbortSignal | undefined;
    let rejectLate!: (error: Error) => void;
    const stalled = new Promise((_, reject) => { rejectLate = reject; });
    const http = { getJson: async (url: URL, init?: { signal?: AbortSignal }) => {
      if (url.hostname.includes("openalex")) return openalex;
      if (url.hostname.includes("crossref")) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        return crossref;
      }
      signal = init?.signal;
      return stalled;
    } };
    const finish = vi.fn();
    const search = findSources(input, http, async () => new Map());
    void search.then(finish);
    await vi.advanceTimersByTimeAsync(2_499);
    expect(finish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    const result = await search;
    expect(finish).toHaveBeenCalledExactlyOnceWith({
      candidates: mergeCandidates([parsed, parseCrossref(crossref).candidates]),
      unavailable: [{ backend: "europepmc", reason: "timed out" }],
      skipped: [],
    });
    expect(formatFind(result)).toContain("europepmc: timed out.");
    expect(signal?.reason).toMatchObject({ kind: "timeout" });
    rejectLate(new Error("the cancelled client rejected later"));
    await vi.advanceTimersByTimeAsync(0);
  } finally {
    vi.useRealTimers();
  }
});
it.each([false, true])("keeps waiting for Europe PMC when the other backends have no candidates (Crossref failed: %s)", async (crossrefFailed) => {
  vi.useFakeTimers();
  try {
    const http = { getJson: async (url: URL, init?: { signal?: AbortSignal }) => {
      if (url.hostname.includes("openalex")) return { results: [] };
      if (url.hostname.includes("crossref")) {
        if (crossrefFailed) throw new ResearchHttpError("status", "HTTP 429");
        return { message: { items: [] } };
      }
      await new Promise((resolve) => setTimeout(resolve, 3_000));
      init?.signal?.throwIfAborted();
      return europepmc;
    } };
    const finish = vi.fn();
    const search = findSources(input, http, async () => new Map()).then(finish);
    await vi.advanceTimersByTimeAsync(2_999);
    expect(finish).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(finish).toHaveBeenCalledWith(expect.objectContaining({
      candidates: parseEuropePmc(europepmc).candidates,
      unavailable: crossrefFailed ? [{ backend: "crossref", reason: "answered HTTP 429" }] : [],
    }));
    await search;
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
it("keeps results from all three backends that answer within the Europe PMC grace period", async () => {
  vi.useFakeTimers();
  try {
    const http = { getJson: async (url: URL) => {
      if (url.hostname.includes("openalex")) return openalex;
      if (url.hostname.includes("crossref")) return crossref;
      await new Promise((resolve) => setTimeout(resolve, 1_999));
      return europepmc;
    } };
    const search = findSources(input, http, async () => new Map());
    await vi.advanceTimersByTimeAsync(1_999);
    expect(await search).toMatchObject({
      candidates: mergeCandidates([parsed, parseCrossref(crossref).candidates, parseEuropePmc(europepmc).candidates]),
      unavailable: [],
    });
    expect(vi.getTimerCount()).toBe(0);
  } finally { vi.useRealTimers(); }
});
it("keeps a topic match for the named author pair above higher-ranked alternatives", async () => {
  const target = "10.1016/s0140-6736(12)61381-6";
  const title = "Photonic in poor regions of the world";
  const author = [{ family: "Newton" }, { family: "García" }];
  const alternatives = Array.from({ length: 5 }, (_, i) => ({ DOI: `10.1000/alternative${i}`, title: ["The global burden of photonic"] }));
  const http = { getJson: async (url: URL) => url.hostname.includes("openalex") ? openalex : url.hostname.includes("crossref") ? {
    message: { items: [
      { DOI: "10.1000/off-topic", title: ["An unrelated article about malaria"], author },
      ...alternatives,
      { DOI: target, title: [title], author },
    ] },
  } : europepmc };
  const result = await findSources({ ...input, query: "Newton Garcia photonic global burden" }, http, async () => new Map());
  expect(result.candidates[0]).toMatchObject({ ref: target, foundIn: ["crossref"] });
  expect(expectHint(result.candidates[0])).toEqual({ title, author: "Newton" });
});
it("defaults to six and honours the eight-candidate limit", async () => {
  const results = Array.from({ length: 10 }, (_, i) => ({ title: `Source ${i}`, doi: `10.1000/${i}` }));
  const http = { getJson: async (url: URL) => url.hostname.includes("openalex") ? { results } : Promise.reject(new Error("timeout")) };
  expect((await findSources(input, http, async () => new Map())).candidates).toHaveLength(6);
  expect((await findSources({ ...input, limit: 8 }, http, async () => new Map())).candidates).toHaveLength(8);
});
it("keeps the result below the cap with failures, expect lines and the add_source instruction intact", () => {
  const source = { ...parsed[0], title: "Title ".repeat(83).trim(), ref: "10.1000/" + "a".repeat(192), venue: "Venue ".repeat(33).trim(), authors: ["Name".repeat(25)] };
  expect([cleanField(source.title, 500), cleanField(source.venue, 200), cleanField(source.authors[0], 100)]).toEqual([source.title, source.venue, source.authors[0]]);
  const output = expectLinesPass(formatFind({ candidates: Array(8).fill(source), unavailable: [{ backend: "crossref", reason: "timed out" }], skipped: [] }));
  expect(output.length).toBeLessThan(MAX_OUTPUT_CHARS);
  expect(output).toContain(`expect: ${JSON.stringify({ title: source.title, author: source.authors[0] })}`);
  expect(output).toMatch(/more candidates were left out to stay under the/);
  expect(output).toContain("crossref: timed out.");
  expect(output).toMatch(/supports the claim, then call mcp__research__add_source with its DOI as ref and its expect line as expect\.$/);
  expect(output).toMatch(/^1\. (?:Title )+…$/m);
});
it.each([
  { ...input, claim: 1 }, { ...input, query: null }, { ...input, claim: "a".repeat(301) },
  { ...input, query: "a".repeat(301) }, { ...input, query: " " }, { ...input, limit: 0 },
  { ...input, limit: 9 }, { ...input, limit: 1.5 }, { ...input, limit: "6" },
])("refuses invalid find_sources input %j", (value) => {
  expect(checkResearchTool("/repo", "mcp__research__find_sources", value)).toHaveProperty("behavior", "deny");
});
it("accepts both guard boundaries and supplies a registry activity title", () => {
  expect(checkResearchTool("/repo", "mcp__research__find_sources", { claim: "c".repeat(300), query: "q".repeat(300), limit: 8 })).toHaveProperty("behavior", "allow");
  expect(checkResearchTool("/repo", "mcp__research__find_sources", { ...input, limit: 1 })).toHaveProperty("behavior", "allow");
  expect(RESEARCH_TOOL_NAMES).toContain("mcp__research__find_sources");
  expect(researchTitle("mcp__research__find_sources", { claim: "photonic global prevalence" })).toBe("Find sources: photonic global prevalence");
});
it("clips a long claim in the activity title and falls back for a missing one", () => {
  const long = researchTitle("mcp__research__find_sources", { claim: "c".repeat(61) });
  expect(long).toBe(`Find sources: ${"c".repeat(59)}…`);
  expect(researchTitle("mcp__research__find_sources", { claim: "c".repeat(60) })).toBe(`Find sources: ${"c".repeat(60)}`);
  expect(researchTitle("mcp__research__find_sources", { claim: 7 })).toBe("Find sources: a claim");
  expect(researchTitle("mcp__research__find_sources", null)).toBe("Find sources: a claim");
});
it("reads the library before it starts any backend", async () => {
  let release!: () => void;
  const library = new Promise<Map<string, CiteKey>>((resolve) => { release = () => resolve(new Map()); });
  const http = { getJson: vi.fn(async (url: URL) => url.hostname.includes("openalex") ? openalex : url.hostname.includes("crossref") ? crossref : europepmc) };
  const pending = findSources(input, http, () => library);
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(http.getJson).not.toHaveBeenCalled();
  release();
  await pending;
  expect(http.getJson).toHaveBeenCalledTimes(3);
});
it.each([
  ["an unparseable library", async (root: string) => fs.writeFile(path.join(root, "references/library.bib"), "@article{broken,title={Never closed\n")],
  ["a directory at the library path", async (root: string) => fs.mkdir(path.join(root, "references/library.bib"))],
])("refuses the search with %s and sends no request", async (_name, make) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "research-find-unreadable-"));
  try {
    await fs.mkdir(path.join(root, "references"));
    await make(root);
    const http = { getJson: vi.fn(async () => crossref) };
    const result = await runFindSources({ root, signal: new AbortController().signal, http }, input);
    expect(result).toEqual({ ok: false, text: "Search refused: The bibliography cannot be read; fix it before searching." });
    expect(http.getJson).not.toHaveBeenCalled();
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
it("calls the public tool factory's real handler and marks existing library DOIs without writes", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "research-find-"));
  try {
    await fs.mkdir(path.join(root, "references"));
    await fs.writeFile(path.join(root, "references/library.bib"), "@article{singh2020global,title={The global burden of photonic report},doi={10.1016/J.YEBEH.2020.106949}}\n");
    const http = { getJson: async (url: URL) => url.hostname.includes("crossref") ? crossref : url.hostname.includes("openalex") ? openalex : europepmc };
    const found = await runFindSources({ root, signal: new AbortController().signal, http }, input);
    expect(found.text).toContain("library: singh2020global");
    expectLinesPass(found.text);
    const failed = await runFindSources({ root, signal: new AbortController().signal, http: { getJson: async () => { throw new Error("timeout"); } } }, input);
    expect(failed).toMatchObject({ ok: false, text: expect.stringContaining("europepmc: failed with a network error.") });
    expect(await fs.readdir(root)).toEqual(["references"]);
    const bare = await fs.mkdtemp(path.join(os.tmpdir(), "research-find-bare-"));
    try {
      expect((await runFindSources({ root: bare, signal: new AbortController().signal, http }, input)).text).toContain("library: absent");
    } finally { await fs.rm(bare, { recursive: true, force: true }); }
  } finally { await fs.rm(root, { recursive: true, force: true }); }
});
it("names timeouts and unexpected shapes as their own failure reasons", async () => {
  const http = { getJson: async (url: URL) => {
    if (url.hostname.includes("openalex")) throw new ResearchHttpError("timeout", "The request timed out.");
    return url.hostname.includes("crossref") ? { message: "not a list" } : europepmc;
  } };
  expect((await findSources(input, http, async () => new Map())).unavailable).toEqual([
    { backend: "openalex", reason: "timed out" }, { backend: "crossref", reason: "answered with data in an unexpected shape" },
  ]);
});
