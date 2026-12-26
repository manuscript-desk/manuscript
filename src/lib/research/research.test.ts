import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { holdTreeForRun, releaseLock } from "@/lib/lock";
import { webAllowed } from "@/lib/net/host-policy";
import { citeKey } from "@/lib/bibliography/cites";
import type { ScriptRunner } from "@/lib/bibliography/import";
import * as imports from "@/lib/bibliography/import";
import { formatPageView, SIGN_IN_MESSAGE, type PageView } from "@/lib/browser/page-view";
import { BrowserRefusal } from "@/lib/browser/refusal";
import { parseLibrary } from "@/lib/bibliography/library";
import { refuseResearchBrowser } from "@/test/no-research-browser";
import { addToLibrary } from "./library";
import { parseSourceRef } from "./refs";
import { bundledReadPaperFile } from "./read-paper-path";
import { entryRoute, NOT_PAGE_ENTRY, PDF_ROUTES, PDF_RUNG_LABELS, type PdfRung } from "./pdf";
import { expectHint, parseCrossref } from "./search";
import { checkResearchTool, researchTools, type ToolRun } from "./host";
import { BROWSE_FAILED, formatAdd, type BrowseEngine } from "./server";
import { expectationError, RESEARCH_TOOL_NAMES, researchTitle, viewLabels } from "./tools";

vi.mock("@/lib/browser/engine", () => import("@/test/no-research-browser"));
refuseResearchBrowser();

let root: string;

function addTool(scripts?: ScriptRunner, pdfRungs: readonly PdfRung[] = []) {
  const tool = researchTools({ ...(scripts ? { scripts } : {}), pdfRungs }).find((candidate) => candidate.name === "mcp__research__add_source")!;
  return (input: unknown) => tool.run(input, { root, runId: "research-run", signal: new AbortController().signal, images: false });
}
const textOf = (run: ToolRun) => run.content.map((part) => (part.type === "text" ? part.text : "")).join("");
const ref = { kind: "page" as const, url: "https://www.who.int/news-room/fact-sheets/detail/photonic" };
const entry = `@online{world2024photonic,\n author = {{World Health Organization: WHO}},\n title = {Photonic},\n date = {2024-02-07},\n url = {${ref.url}},\n}\n`;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "research-library-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "references"));
  await fs.writeFile(path.join(root, "references/library.bib"), "");
  execFileSync("git", ["add", "."], { cwd: root });
  await holdTreeForRun(root, "research-run", "research", "burden");
});
afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  await releaseLock(root, "research-run");
  await fs.rm(root, { recursive: true, force: true });
});

it.each([false, true])("returns the guard's configuration refusal without fetching or writing (injected runner: %s)", async (injected) => {
  vi.stubEnv("MANUSCRIPT_WEB_HOSTS", "https://bad.example");
  const run = vi.fn(append.run);
  const scripts = vi.spyOn(imports, "bibliographyScripts");
  const tool = addTool(injected ? { run } : undefined);
  const verdict = checkResearchTool(root, "mcp__research__add_source", { ref: ref.url, expect: { title: "Photonic" } });
  expect(verdict).toMatchObject({ behavior: "deny", message: expect.stringContaining('"https://bad.example"') });
  for (const input of [ref.url, "10.1000/test"]) {
    expect(await tool({ ref: input, expect: { title: "Photonic" } })).toEqual({
      ok: false, content: [{ type: "text", text: `Refused: ${verdict.behavior === "deny" && verdict.message}` }], wrote: [],
    });
  }
  expect(run).not.toHaveBeenCalled();
  expect(scripts).not.toHaveBeenCalled();
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe("");
});

function options(scripts: ScriptRunner, onWrite: (rel: string) => void = () => {}) {
  return { root, runId: "research-run", ref, expect: { title: "Photonic", author: "World Health Organization: WHO" }, scripts, signal: new AbortController().signal, onWrite, pdfRungs: [] };
}
const append: ScriptRunner = { run: async (_script, args) => {
  await fs.appendFile(args.at(-1)!, entry);
  return { stdout: "world2024photonic\n" };
} };

it("writes a source through the path rule and reports the touched library file", async () => {
  const touched = new Set<string>();
  const add = options(append, (rel) => { touched.add(rel); });
  expect(await addToLibrary(add)).toEqual({ status: "added", key: "world2024photonic" });
  expect(touched).toEqual(new Set(["references/library.bib"]));
  expect(await addToLibrary(add)).toEqual({ status: "present", key: "world2024photonic" });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(entry);
});

it("adds a record whose title holds a soft hyphen, zero-width joiner or non-joiner, variation selector or Hangul filler from its find_sources expect hint", async () => {
  const title = "Epi\u00adlepsy bur\u200cden in sub\u200dSaharan Af\ufe0fri\u3164ca";
  const hint = expectHint(parseCrossref({ message: { items: [{ DOI: "10.1000/shy", title: [title], author: [{ name: "World Health Organization: WHO" }] }] } }).candidates[0]);
  expect(hint).toEqual({ title: "Epi lepsy bur den in sub Saharan Afri ca", author: "World Health Organization: WHO" });
  expect(expectationError(hint)).toBeNull();
  const shy: ScriptRunner = { run: async (_script, args) => {
    await fs.appendFile(args.at(-1)!, entry.replace("title = {Photonic}", `title = {${title}}`));
    return { stdout: "world2024photonic\n" };
  } };
  expect(await addToLibrary({ ...options(shy), expect: { ...hint!, title: "Photonic burden in subSaharan Africa" } })).toMatchObject({ status: "refused" });
  expect(await addToLibrary({ ...options(shy), expect: hint! })).toEqual({ status: "added", key: "world2024photonic" });
});

it("serialises concurrent imports and refuses lost runs or library changes during a lookup", async () => {
  const add = options(append);
  const results = await Promise.all([addToLibrary(add), addToLibrary(add)]);
  expect(results.map((result) => result.status)).toEqual(["added", "present"]);
  await fs.writeFile(path.join(root, "references/library.bib"), "");
  const changed: ScriptRunner = { run: async (script, args) => {
    await fs.writeFile(path.join(root, "references/library.bib"), "% author edit\n");
    return append.run(script, args);
  } };
  expect(await addToLibrary(options(changed))).toMatchObject({ status: "refused", message: expect.stringContaining("changed during") });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe("% author edit\n");
  await releaseLock(root, "research-run");
  expect(await addToLibrary(add)).toMatchObject({ status: "refused", message: "The agent run is no longer working." });
});

it.each(["abort", "lost lock"])("checks the run again after the temporary library write and refuses the rename after %s", async (change) => {
  const abort = new AbortController();
  const write = fs.writeFile;
  vi.spyOn(fs, "writeFile").mockImplementation(async (...args: Parameters<typeof fs.writeFile>) => {
    await write(...args);
    if (/[/\\]references[/\\]\.[^/\\]+\.bib$/.test(String(args[0]))) {
      if (change === "abort") abort.abort();
      else await releaseLock(root, "research-run");
    }
  });
  expect(await addToLibrary({ ...options(append), signal: abort.signal })).toEqual({ status: "refused", message: "The agent run is no longer working." });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe("");
  expect(await fs.readdir(path.join(root, "references"))).toEqual(["library.bib"]);
});

it("normalises source kinds and strips page fragments without allowing query text", () => {
  expect(parseSourceRef("https://doi.org/10.1016/S0140-6736%2812%2961381-6", webAllowed)).toEqual({ ok: true, value: { kind: "doi", doi: "10.1016/s0140-6736(12)61381-6" } });
  expect(parseSourceRef("2401.01234v2", webAllowed)).toEqual({ ok: true, value: { kind: "arxiv", id: "2401.01234v2", doi: "10.48550/arxiv.2401.01234v2" } });
  expect(parseSourceRef(ref.url + "#claim", webAllowed)).toEqual({ ok: true, value: ref });
  expect(parseSourceRef(ref.url + "?claim=thesis", webAllowed)).toHaveProperty("ok", false);
  expect(parseSourceRef(ref.url + "/" + "a".repeat(300), webAllowed)).toHaveProperty("ok", false);
});

it("registers find_sources, add_source, check_source and the four browse tools, refuses malformed input and formats concise results", async () => {
  expect(researchTools().map((tool) => tool.name)).toEqual(["mcp__research__find_sources", "mcp__research__add_source", "mcp__research__check_source", "mcp__research__open_page", "mcp__research__follow", "mcp__research__click", "mcp__research__type_search"]);
  expect(await addTool()({ ref: "https://evil.example/x", expect: { title: "Photonic" } })).toMatchObject({ ok: false, content: [{ type: "text", text: expect.stringContaining("Refused:") }] });
  expect(RESEARCH_TOOL_NAMES).toEqual(["mcp__research__add_source", "mcp__research__find_sources", "mcp__research__check_source", "mcp__research__open_page", "mcp__research__follow", "mcp__research__click", "mcp__research__type_search"]);
  expect(researchTitle("mcp__research__open_page", { url: "https://www.who.int/news-room/fact-sheets/detail/photonic" })).toBe("Open who.int/news-room/…");
  expect(researchTitle("mcp__research__open_page", { url: "https://pubmed.ncbi.nlm.nih.gov/" })).toBe("Open pubmed.ncbi.nlm.nih.gov");
  expect(researchTitle("mcp__research__open_page", { url: 42 })).toBe("Open a page in the research browser");
  expect(researchTitle("mcp__research__open_page", { url: "https://host.org/x;jsessionid=SECRET1?token=SECRET2#f" })).toBe("Open host.org/x");
  expect(researchTitle("mcp__research__open_page", { url: "https://www.host.org/(S(SECRET3))/journals/epilepsia/article/a-long-article-name" })).toBe("Open host.org/journals/…");
  expect(researchTitle("mcp__research__open_page", { url: "https://host.org/sid=SECRET4" })).toBe("Open host.org");
  const labels = viewLabels("View 4 of who.int/x\n[4:b1] Next page\n[4:l2] Key facts (who.int)\n[4:s1] Search");
  expect(researchTitle("mcp__research__click", { ref: "4:b1" }, labels)).toBe("Click ‘Next page’");
  expect(researchTitle("mcp__research__follow", { ref: "4:l2" }, labels)).toBe("Follow ‘Key facts’");
  expect(researchTitle("mcp__research__click", { ref: "9:b1" }, labels)).toBe("Click a button");
  expect(researchTitle("mcp__research__type_search", { ref: "4:s1", text: "photonic incidence" })).toBe("Search ‘photonic incidence’");
  expect(researchTitle(RESEARCH_TOOL_NAMES[0], { ref: "doi:10.1000/x", expect: { title: "Photonic" } })).toBe("Add source and open PDF: Photonic");
  expect(researchTitle(RESEARCH_TOOL_NAMES[0], { ref: "10.1000/x", expect: { title: "a".repeat(80) } })?.length).toBe(85);
  expect(researchTitle(RESEARCH_TOOL_NAMES[0], { ref: "10.1111/epi.12741", expect: { title: "Burden of photonic\n in rural\tKenya  " } })).toBe("Add source and open PDF: Burden of photonic in rural Kenya");
  expect(formatAdd({ status: "added", key: "world2024photonic" as never })).toContain("Cite it as \\cite{world2024photonic}");
});

it("runs the browse host tools in the injected research browser with the call's signal and says what it refused", async () => {
  const view: PageView = { epoch: 3, host: "who.int", path: "/x", title: "Photonic", text: "Around 50 million people.", textTotal: 25, textCut: false, links: [], buttons: [], searchFields: [] };
  const engine: BrowseEngine = {
    openPage: vi.fn(async () => ({ kind: "sign-in" as const })),
    follow: vi.fn(async () => ({ kind: "refused" as const, message: "That link leaves the allowed hosts." })),
    click: vi.fn(async () => { throw new BrowserRefusal("The research browser could not load the page."); }),
    typeSearch: vi.fn(async () => ({ kind: "view" as const, view, note: "Typed ‘photonic’." })),
  };
  const tools = new Map(researchTools({ browser: engine }).map((tool) => [tool.name, tool]));
  const signal = new AbortController().signal;
  const run = (name: string, input: unknown) => tools.get(name)!.run(input, { root, runId: "research-run", signal, images: false });
  expect(await run("mcp__research__open_page", { url: "https://www.who.int/x" })).toEqual({ content: [{ type: "text", text: SIGN_IN_MESSAGE }], ok: true });
  expect(engine.openPage).toHaveBeenCalledWith("https://www.who.int/x", { signal });
  expect(await run("mcp__research__follow", { ref: "3:l1" })).toEqual({ content: [{ type: "text", text: "Refused: That link leaves the allowed hosts." }], ok: false });
  expect(await run("mcp__research__click", { ref: "3:b1" })).toEqual({ content: [{ type: "text", text: "Refused: The research browser could not load the page." }], ok: false });
  vi.mocked(engine.click).mockRejectedValueOnce(Object.assign(new Error(`EPERM: operation not permitted, chmod '${root}/profile'`), { code: "EPERM" }));
  expect(await run("mcp__research__click", { ref: "3:b1" })).toEqual({ content: [{ type: "text", text: `Refused: ${BROWSE_FAILED}` }], ok: false });
  const typed = await run("mcp__research__type_search", { ref: "3:s1", text: "photonic" });
  expect(engine.typeSearch).toHaveBeenCalledWith("3:s1", "photonic", false, { signal });
  expect(typed.ok).toBe(true);
  expect(textOf(typed)).toBe(formatPageView(view, "Typed ‘photonic’."));
  for (const name of ["mcp__research__open_page", "mcp__research__follow", "mcp__research__click", "mcp__research__type_search"]) {
    expect(tools.get(name)!.mutates, name).toBeUndefined();
    expect(tools.get(name)!.input.safeParse({ ref: "3:l1", url: "https://www.who.int/x", text: "a", extra: 1 }).success, name).toBe(false);
  }
});

it("tells the agent which characters the thesis fonts cannot set when add_source writes the entry", async () => {
  const warning = "the thesis fonts cannot set U+4E2D in the title field, so make pdf will stop until the author changes the font setup or the entry";
  const warned: ScriptRunner = { run: async (script, args) => ({ ...(await append.run(script, args)), stderr: `bib.py: warning: ${warning}\nnoise\n` }) };
  expect(await addToLibrary(options(warned))).toEqual({ status: "added", key: "world2024photonic", warnings: [warning] });
  expect(formatAdd({ status: "added", key: "world2024photonic" as never, warnings: [warning] })).toBe(
    `Added with key world2024photonic. Cite it as \\cite{world2024photonic}\nWarning: ${warning}.`);
  await fs.writeFile(path.join(root, "references/library.bib"), "");
  expect(textOf(await addTool(warned)({ ref: ref.url, expect: { title: "Photonic", author: "WHO" } }))).toContain(`Warning: ${warning}.`);
});

it("adds through the registered add_source handler with one write notification", async () => {
  const result = await addTool(append)({ ref: ref.url, expect: { title: "Photonic", author: "WHO" } });
  expect(textOf(result)).toContain("Added with key world2024photonic");
  expect(result.ok).toBe(true);
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(entry);
  expect(result.wrote).toEqual(["references/library.bib"]);
});

it.each([["\u3164"], ["\uffa0"]])("reads the Hangul filler %j in a record title as a space through the add_source handler", async (filler) => {
  const titled: ScriptRunner = { run: async (_script, args) => {
    await fs.appendFile(args.at(-1)!, entry.replace("title = {Photonic}", `title = {A view from now${filler}here land}`));
    return { stdout: "world2024photonic\n" };
  } };
  const tool = addTool(titled);
  const refused = await tool({ ref: ref.url, expect: { title: "nowhere land" } });
  expect(refused.ok).toBe(false);
  expect(textOf(refused)).toContain("Refused: The record does not match the expectation.");
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe("");
  const added = await tool({ ref: ref.url, expect: { title: "now here land" } });
  expect(textOf(added)).toContain("Added with key world2024photonic");
  expect(added.ok).toBe(true);
});

it("removes a variation selector in a record title through the add_source handler", async () => {
  const marked: ScriptRunner = { run: async (_script, args) => {
    await fs.appendFile(args.at(-1)!, entry.replace("title = {Photonic}", "title = {Pho\ufe0ftonic}"));
    return { stdout: "world2024photonic\n" };
  } };
  const added = await addTool(marked)({ ref: ref.url, expect: { title: "Photonic", author: "WHO" } });
  expect(textOf(added)).toContain("Added with key world2024photonic");
  expect(added.ok).toBe(true);
});

it.each([
  ["Newton et al.", "That is not a DOI, arXiv id or link."],
  [ref.url + "?claim=thesis", "Source links must have no query string."],
  [ref.url + "/" + "a".repeat(300), "Source links must be at most 300 characters."],
  ["https://evil.example/x", "That host is not allowed by MANUSCRIPT_WEB_HOSTS."],
  ["10.1000/" + "a".repeat(193), "DOIs must be at most 200 characters."],
  ["doi:10.1000/a b", "DOIs must contain no whitespace."],
  ["https://doi.org/10.1000/a%20b", "DOIs must contain no whitespace."],
])("names the cause when refusing %s", (raw, message) => {
  expect(parseSourceRef(raw, webAllowed)).toEqual({ ok: false, message });
});

it("accepts a DOI at the 200-character limit", () => {
  expect(parseSourceRef("10.1000/" + "a".repeat(192), webAllowed)).toMatchObject({ ok: true });
});

it("keeps the imported entry and explains a browser failure", async () => {
  const result = await addTool(append, [{ id: "page-snapshot", async attempt() { return { kind: "none", reason: "No research Chrome is installed." }; } }])({ ref: ref.url, expect: { title: "Photonic", author: "WHO" } }) as ToolRun;
  expect(textOf(result)).toContain("\nPDF: page snapshot not saved. No research Chrome is installed.");
  expect(result.ok).toBe(true);
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(entry);
  expect(result.wrote).toEqual(["references/library.bib"]);
  expect(researchTitle(RESEARCH_TOOL_NAMES[0], { ref: ref.url, expect: { title: "Photonic" } })).toBe("Save page snapshot: Photonic");
});

it.each([
  ["https://www.who.int/news-room/fact-sheets/detail/photonic", "Save page snapshot"],
  ["https://dx.doi.org/10.1000/xyz", "Add source and open PDF"],
  ["https://doi.org/10.1000/xyz", "Add source and open PDF"],
  ["https://arxiv.org/abs/2101.00001", "Add source and open PDF"],
  ["https://arxiv.org/pdf/2101.00001", "Save page snapshot"],
  ["10.1000/xyz", "Add source and open PDF"],
])("titles %s by the route add_source takes", (raw, title) => {
  expect(researchTitle(RESEARCH_TOOL_NAMES[0], { ref: raw, expect: { title: "Global burden of photonic" } })).toBe(`${title}: Global burden of photonic`);
  expect(parseSourceRef(raw, () => true)).toMatchObject({ ok: true, value: { kind: title === "Save page snapshot" ? "page" : expect.stringMatching(/^(doi|arxiv)$/) } });
});

it.each([
  [{ status: "none", reason: "No open copy found." }, "doi", "PDF: no open or library copy. No open copy found."],
  [{ status: "none", reason: "No open copy found." }, "arxiv", "PDF: no open copy. No open copy found."],
  [{ status: "saved", path: "sources/papers/newton2012photonic.pdf", via: "library", identity: { state: "same-paper", by: "title-and-author", printedDoi: null }, flags: [] }, "doi", "PDF: saved at sources/papers/newton2012photonic.pdf (through the institutional library); same-paper."],
  [{ status: "none", reason: "The page shows a sign-in form, so it was not printed." }, "page", "PDF: page snapshot not saved. The page shows a sign-in form, so it was not printed."],
  [{ status: "saved", path: "sources/papers/who2024photonic.pdf", via: "page-snapshot", identity: { state: "same-paper", by: "page-title", printedDoi: null }, flags: [] }, "page", "PDF: page snapshot saved at sources/papers/who2024photonic.pdf."],
  [{ status: "present", path: "sources/papers/who2024photonic.pdf", identity: { state: "same-paper", by: "page-title", printedDoi: null }, flags: [] }, "page", "PDF: page snapshot present at sources/papers/who2024photonic.pdf."],
  [{ status: "present", path: "sources/papers/who2024photonic.pdf", identity: { state: "same-paper", by: "page-title", printedDoi: null }, flags: ["active-content", "embedded-file"] }, "page",
    "PDF: page snapshot present at sources/papers/who2024photonic.pdf. FLAG: active-content. Note: embedded-file."],
  [{ status: "saved", path: "sources/papers/who2024photonic.pdf", via: "page-snapshot", identity: { state: "same-paper", by: "page-title", printedDoi: null }, flags: ["active-content"] }, "page",
    "PDF: page snapshot saved at sources/papers/who2024photonic.pdf. FLAG: active-content."],
  [{ status: "saved", path: "sources/papers/ibinda2014burden.pdf", via: "open-copy", identity: { state: "same-paper", by: "title-and-author", printedDoi: null }, flags: [] }, "doi", "PDF: saved at sources/papers/ibinda2014burden.pdf (open copy through the research browser); same-paper."],
  [{ status: "saved", path: "sources/papers/ibinda2014burden.pdf", via: "open-http", identity: { state: "same-paper", by: "title-and-author", printedDoi: null }, flags: [] }, "doi", "PDF: saved at sources/papers/ibinda2014burden.pdf (open copy over plain HTTP); same-paper."],
  [{ status: "present", path: "sources/papers/ibinda2014burden.pdf", identity: { state: "same-paper", by: "title-and-author", printedDoi: null }, flags: [] }, "doi", "PDF: present at sources/papers/ibinda2014burden.pdf; same-paper."],
] as const)("words the PDF outcome %j from the source's route", (pdf, kind, text) => {
  expect(formatAdd({ status: "added", key: citeKey("who2024photonic")! }, pdf, PDF_ROUTES[kind])).toContain(`\n${text}`);
});

it.each([
  [{ title: "Unrelated research" }, "Photonic"],
  [{ title: "Photonic burden" }, "Photonic"],
  [{ title: "Photonic burden", author: "WHO" }, "Photonic"],
  [{ title: "Photonic", author: "Newton" }, "World Health Organization: WHO"],
])("refuses a mismatching expectation %j without writing", async (expectation, actual) => {
  const onWrite = vi.fn();
  const result = await addToLibrary({ ...options(append, onWrite), expect: expectation });
  expect(result).toMatchObject({ status: "refused", message: expect.stringContaining(actual) });
  expect(result).toMatchObject({ message: expect.stringContaining("2024") });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe("");
  expect(onWrite).not.toHaveBeenCalled();
});

it.each([
  "World Health Organization",
  "WHO",
  "World Health Organization: WHO",
])("accepts the organisation named as %s", async (author) => {
  expect(await addToLibrary({ ...options(append), expect: { title: "Photonic", author } })).toEqual({ status: "added", key: "world2024photonic" });
});

it("accepts a fuller personal name than the record's family name", async () => {
  const doi = { kind: "doi" as const, doi: "10.1000/photonic" };
  await fs.writeFile(path.join(root, "references/library.bib"), "@article{newton2012photonic, title={Photonic in poor regions}, author={Newton, Charles and Garcia, Hector}, year={2012}, doi={10.1000/photonic}}\n");
  expect(await addToLibrary({ ...options(append), ref: doi, expect: { title: "Photonic poor regions", author: "Charles R Newton" } })).toEqual({ status: "present", key: "newton2012photonic" });
});

it("checks existing entries against the expectation", async () => {
  await fs.writeFile(path.join(root, "references/library.bib"), entry);
  const onWrite = vi.fn();
  expect(await addToLibrary({ ...options(append, onWrite), expect: { title: "Different record" } })).toMatchObject({ status: "refused", message: expect.stringContaining("Photonic") });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(entry);
  expect(onWrite).not.toHaveBeenCalled();
});

it("matches normalised title words and the first author's family name", async () => {
  const doi = { kind: "doi" as const, doi: "10.1000/photonic" };
  const text = "@article{newton2012photonic, title={Photonic: a public-health priority}, author={Newton, Charles and Garcia, Hector}, year={2012}, doi={10.1000/photonic}}\n";
  await fs.writeFile(path.join(root, "references/library.bib"), text);
  expect(await addToLibrary({ ...options(append), ref: doi, expect: { title: "PHOTONIC public health", author: "newton" } })).toEqual({ status: "present", key: "newton2012photonic" });
  expect(await addToLibrary({ ...options(append), ref: doi, expect: { title: "Photonic", author: "Garcia" } })).toMatchObject({ status: "refused", message: expect.stringContaining("Newton") });
});

it("keeps a citable entry successful when the PDF is refused or throws", async () => {
  await fs.writeFile(path.join(root, "references/library.bib"), "@article{newton2012photonic, title={Photonic}, author={Newton, Charles}, year={2012}, doi={10.1000/photonic}}\n");
  for (const throws of [false, true]) {
    const run = await addTool(append, [{ id: "open-http", async attempt() { if (throws) throw new Error("PDF unavailable"); return { kind: "refused", reason: "PDF unavailable" }; } }])({ ref: "10.1000/photonic", expect: { title: "Photonic", author: "Newton" } }) as ToolRun;
    expect(run.ok).toBe(true);
    expect(textOf(run)).toContain("Already present with key newton2012photonic");
    expect(textOf(run)).toContain(throws ? "PDF refused: The PDF step failed." : "PDF refused: PDF unavailable");
  }
});

it("prints page sources only through the page route, never prints a DOI or arXiv source, and refuses expectations before starting a PDF route", async () => {
  const paper = vi.fn(async () => ({ kind: "none" as const, reason: "No open copy found." }));
  const page = vi.fn(async () => ({ kind: "none" as const, reason: "No research Chrome is installed." }));
  const tool = addTool(append, [{ id: "open-http", attempt: paper }, { id: "page-snapshot", attempt: page }]);
  const printed = await tool({ ref: ref.url, expect: { title: "Photonic", author: "WHO" } }) as ToolRun;
  expect(textOf(printed)).toContain("\nPDF: page snapshot not saved. No research Chrome is installed.");
  expect(printed.ok).toBe(true);
  expect(page).toHaveBeenCalledTimes(1);
  const refused = await tool({ ref: ref.url, expect: { title: "Wrong title" } }) as ToolRun;
  expect(refused.ok).toBe(false);
  expect(page).toHaveBeenCalledTimes(1);
  expect(paper).not.toHaveBeenCalled();
  await fs.appendFile(path.join(root, "references/library.bib"), "@article{newton2012photonic, title={Photonic}, author={Newton, Charles}, year={2012}, doi={10.1000/photonic}}\n" +
    "@article{newton2024photonic, title={Photonic models}, author={Newton, Charles}, year={2024}, doi={10.48550/arxiv.2401.01234}}\n");
  // A DOI also tries the institutional library, so its wording names both routes; an arXiv id has no library rung.
  for (const [source, title, none] of [["10.1000/photonic", "Photonic", "no open or library copy"], ["2401.01234", "Photonic models", "no open copy"]]) {
    page.mockClear(); paper.mockClear();
    const run = await tool({ ref: source, expect: { title, author: "Newton" } }) as ToolRun;
    expect(textOf(run), source).toContain("Already present with key");
    expect(textOf(run), source).toContain(`\nPDF: ${none}. No open copy found.`);
    expect(paper, source).toHaveBeenCalledTimes(1);
    expect(page, source).not.toHaveBeenCalled();
  }
});

it.each([
  ["@online with no DOI", `@online{who2024photonic, author = {{World Health Organization: WHO}}, title = {Photonic}, year = {2024}, url = {${ref.url}}}`, true],
  ["@misc", `@misc{who2024photonic, author = {{World Health Organization: WHO}}, title = {Photonic}, year = {2024}, url = {${ref.url}}}`, false],
  ["@article with a DOI", `@article{who2024photonic, author = {{World Health Organization: WHO}}, title = {Photonic}, year = {2024}, doi = {10.9999/probe.1}, url = {${ref.url}}}`, false],
  ["@online with a DOI", `@online{who2024photonic, author = {{World Health Organization: WHO}}, title = {Photonic}, year = {2024}, doi = {10.9999/probe.1}, url = {${ref.url}}}`, false],
])("takes a page snapshot of a page the library holds as %s only when check_source reads that entry's PDF as a page", async (kind, bib, snapshot) => {
  await fs.writeFile(path.join(root, "references/library.bib"), `${bib}\n`);
  const paper = vi.fn(async () => ({ kind: "none" as const, reason: "No open copy found." }));
  const page = vi.fn(async () => ({ kind: "none" as const, reason: "No research Chrome is installed." }));
  const run = await addTool(append, [{ id: "open-http", attempt: paper }, { id: "page-snapshot", attempt: page }])({ ref: ref.url, expect: { title: "Photonic", author: "WHO" } }) as ToolRun;
  const reason = snapshot ? "No research Chrome is installed." : NOT_PAGE_ENTRY;
  expect(textOf(run)).toBe(`Already present with key who2024photonic. Cite it as \\cite{who2024photonic}\nPDF: page snapshot not saved. ${reason}`);
  expect(run.ok).toBe(true);
  expect(page).toHaveBeenCalledTimes(snapshot ? 1 : 0);
  expect(paper).not.toHaveBeenCalled();
  expect(entryRoute(parseLibrary(bib).entries[0]).identity).toBe(snapshot ? "page-title" : "title-and-author");
  if (kind === "@misc") expect(textOf(run)).toContain("PDF: page snapshot not saved. The library entry for this URL is not an @online entry with no DOI, so its PDF is checked by title and first author, not as a page.");
});

it("keeps a newly added entry citable after a PDF refusal", async () => {
  const entry = "@article{newton2012photonic, title={Photonic}, author={Newton, Charles}, year={2012}, doi={10.1000/photonic}}\n";
  const scripts: ScriptRunner = { run: async (_script, args) => {
    await fs.appendFile(args.at(-1)!, entry);
    return { stdout: "newton2012photonic\n" };
  } };
  const result = await addTool(scripts, [{ id: "open-http", async attempt() { return { kind: "refused", reason: "A different paper" }; } }])({ ref: "10.1000/photonic", expect: { title: "Photonic", author: "Newton" } }) as ToolRun;
  expect(result.ok).toBe(true);
  expect(textOf(result)).toBe("Added with key newton2012photonic. Cite it as \\cite{newton2012photonic}\nPDF refused: A different paper");
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(entry);
  expect(result.wrote).toEqual(["references/library.bib"]);
});

it.each([
  ["the", "The Lancet"],
  ["Health", "World Health Organization: WHO"],
  ["Newton Garcia Patel Lee Brown Jones Smith Allen Walker Baker Wilson", "Smith"],
])("refuses a weak author expectation %s for %s", async (author, actual) => {
  const text = entry.replace("World Health Organization: WHO", actual);
  await fs.writeFile(path.join(root, "references/library.bib"), text);
  expect(await addToLibrary({ ...options(append), expect: { title: "Photonic", author } })).toMatchObject({ status: "refused" });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(text);
});

it.each([
  ["Ludwig van Beethoven", "van Beethoven, Ludwig"],
  ["van Beethoven", "van Beethoven, Ludwig"],
  ["Gabriel Garcia Marquez", "García Márquez, Gabriel"],
  ["Garcia Marquez", "García Márquez, Gabriel"],
  ["Anna Smith-Jones", "Smith-Jones, Anna"],
  ["Smith Jones", "Smith-Jones, Anna"],
])("accepts %s for the compound family name in %s", async (author, actual) => {
  await fs.writeFile(path.join(root, "references/library.bib"), entry.replace("{World Health Organization: WHO}", actual));
  expect(await addToLibrary({ ...options(append), expect: { title: "Photonic", author } })).toMatchObject({ status: "present" });
});

it.each([
  ["Beethoven", "van Beethoven, Ludwig"],
  ["Marquez", "García Márquez, Gabriel"],
  ["Smith", "Smith-Jones, Anna"],
  ["Jones", "Smith-Jones, Anna"],
  ["Smith-Jones Anna", "Smith-Jones, Anna"],
])("refuses %s, which lacks the whole family name in %s", async (author, actual) => {
  const text = entry.replace("{World Health Organization: WHO}", actual);
  await fs.writeFile(path.join(root, "references/library.bib"), text);
  expect(await addToLibrary({ ...options(append), expect: { title: "Photonic", author } })).toMatchObject({ status: "refused" });
  expect(await fs.readFile(path.join(root, "references/library.bib"), "utf8")).toBe(text);
});

it.each([["Lukasz", "Łukasz"], ["Soren", "Søren"], ["Dordevic", "Đorđević"], ["Aegir", "Ægir"], ["Oeberg", "Œberg"]])("folds %s against the record's %s", async (author, actual) => {
  await fs.writeFile(path.join(root, "references/library.bib"), entry.replace("World Health Organization: WHO", actual));
  expect(await addToLibrary({ ...options(append), expect: { title: "Photonic", author } })).toMatchObject({ status: "present" });
});

it("names every page-route outcome of add_source in the read-paper skill", async () => {
  const skill = await fs.readFile(bundledReadPaperFile("SKILL.md"), "utf8");
  const identity = { state: "same-paper" as const, by: "page-title" as const, printedDoi: null };
  const added = { status: "added" as const, key: citeKey("who2024photonic")! };
  for (const pdf of [{ status: "saved", path: "sources/papers/KEY.pdf", via: "page-snapshot", identity, flags: [] }, { status: "present", path: "sources/papers/KEY.pdf", identity, flags: [] }] as const) {
    expect(skill).toContain(`\`${formatAdd(added, pdf, PDF_ROUTES.page).split("\n").at(-1)}\``);
  }
  expect(skill).toContain(`\`${formatAdd(added, { status: "none", reason: "<reason>" }, PDF_ROUTES.page).split("\n").at(-1)}\``);
  expect(skill).not.toContain("no PDF route");
});

it("names every rung of the paper route of add_source in the read-paper skill", async () => {
  const skill = await fs.readFile(bundledReadPaperFile("SKILL.md"), "utf8");
  for (const route of [PDF_ROUTES.doi, PDF_ROUTES.arxiv]) {
    for (const rung of route.rungs) expect(skill).toContain(`\`(${PDF_RUNG_LABELS[rung]})\``);
  }
});

it("reports every PDF outcome to the agent in exact words", () => {
  const key = citeKey("newton2012global")!;
  const added = { status: "added" as const, key };
  const entry = "Added with key newton2012global. Cite it as \\cite{newton2012global}";
  const reason = "The first two pages print other DOIs but not the record's DOI, despite matching the title and first author.";
  const doubtful = { state: "doubtful" as const, reasons: [reason], printedDoi: "10.1000/other" };
  const same = { state: "same-paper" as const, by: "title-and-author" as const, printedDoi: null };
  expect(formatAdd(added, { status: "doubtful", path: "sources/papers/newton2012global.pdf", via: "open-http", identity: doubtful, flags: ["identity-doubtful"] }))
    .toBe(`${entry}\nPDF: doubtful at sources/papers/newton2012global.pdf (open copy over plain HTTP); doubtful. FLAG: identity-doubtful. ${reason}`);
  expect(formatAdd({ status: "present", key }, { status: "present", path: "sources/papers/newton2012global.pdf", identity: same, flags: [] }))
    .toBe("Already present with key newton2012global. Cite it as \\cite{newton2012global}\nPDF: present at sources/papers/newton2012global.pdf; same-paper.");
  expect(formatAdd(added, { status: "none", reason: "No open copy found." })).toBe(`${entry}\nPDF: no open or library copy. No open copy found.`);
  expect(formatAdd(added, { status: "none", reason: "No open copy found." }, PDF_ROUTES.arxiv)).toBe(`${entry}\nPDF: no open copy. No open copy found.`);
  expect(formatAdd(added, { status: "saved", path: "sources/papers/newton2012global.pdf", via: "open-http", identity: same, flags: ["active-content", "embedded-file"] }))
    .toBe(`${entry}\nPDF: saved at sources/papers/newton2012global.pdf (open copy over plain HTTP); same-paper. FLAG: active-content. Note: embedded-file.`);
  expect(formatAdd(added, { status: "none", reason: "No research Chrome is installed." }, PDF_ROUTES.page)).toBe(`${entry}\nPDF: page snapshot not saved. No research Chrome is installed.`);
});

it("puts the font warnings directly after the entry line and before every PDF line", () => {
  const key = citeKey("newton2012global")!;
  const warnings = ["the thesis fonts cannot set U+4E2D in the title field, so make pdf will stop until the author changes the font setup or the entry"];
  const head = `Added with key newton2012global. Cite it as \\cite{newton2012global}\nWarning: ${warnings[0]}.`;
  const same = { state: "same-paper" as const, by: "title-and-author" as const, printedDoi: null };
  const doubtful = { state: "doubtful" as const, reasons: ["The first two pages print other DOIs."], printedDoi: "10.1000/other" };
  const added = { status: "added" as const, key, warnings };
  expect(formatAdd(added, { status: "saved", path: "sources/papers/newton2012global.pdf", via: "open-http", identity: same, flags: [] }))
    .toBe(`${head}\nPDF: saved at sources/papers/newton2012global.pdf (open copy over plain HTTP); same-paper.`);
  expect(formatAdd(added, { status: "doubtful", path: "sources/papers/newton2012global.pdf", via: "open-http", identity: doubtful, flags: ["identity-doubtful"] }))
    .toBe(`${head}\nPDF: doubtful at sources/papers/newton2012global.pdf (open copy over plain HTTP); doubtful. FLAG: identity-doubtful. The first two pages print other DOIs.`);
  expect(formatAdd(added, { status: "present", path: "sources/papers/newton2012global.pdf", identity: same, flags: [] }))
    .toBe(`${head}\nPDF: present at sources/papers/newton2012global.pdf; same-paper.`);
  expect(formatAdd(added, { status: "none", reason: "No open copy found." })).toBe(`${head}\nPDF: no open or library copy. No open copy found.`);
  expect(formatAdd(added, { status: "none", reason: "No open copy found." }, PDF_ROUTES.arxiv)).toBe(`${head}\nPDF: no open copy. No open copy found.`);
  expect(formatAdd(added, { status: "refused", reason: "Too big." })).toBe(`${head}\nPDF refused: Too big.`);
  expect(formatAdd(added, { status: "none", reason: "No research Chrome is installed." }, PDF_ROUTES.page)).toBe(`${head}\nPDF: page snapshot not saved. No research Chrome is installed.`);
  expect(formatAdd(added, { status: "saved", path: "sources/papers/newton2012global.pdf", via: "page-snapshot", identity: { state: "same-paper", by: "page-title", printedDoi: null }, flags: [] }, PDF_ROUTES.page))
    .toBe(`${head}\nPDF: page snapshot saved at sources/papers/newton2012global.pdf.`);
  expect(formatAdd(added)).toBe(head);
});
