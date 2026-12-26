import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { holdTreeForRun, type RunHold, releaseLock } from "@/lib/lock";
import * as locks from "@/lib/lock";
import { parseLibrary } from "@/lib/bibliography/library";
import { capture } from "@/lib/history";
import { citeKey } from "@/lib/bibliography/cites";
import * as jail from "./pdf-jail";
import { readerCopy, readerEnv, warmReader } from "./pdf-reader";
import { getPdf, repoWrite, validatePdf, type PdfContext, type PdfRung } from "./pdf";
import { recordForPdf } from "./check";
import { researchTools } from "./host";
import { formatAdd } from "./server";
import { researchBrowser } from "../browser/engine";
import { researchProfileDir } from "../browser/profile";
import { FIXTURE_LIBRARY_BIB, PAPER_A_DOI, PAPER_A_KEY, paperAPdf, paperBPdf } from "./test-fixtures";

const exampleRoot = path.join(appRoot(), "examples/minimal-thesis");
const onMac = it.runIf(process.platform === "darwin");
const key = PAPER_A_KEY;
const ref = { kind: "doi" as const, doi: PAPER_A_DOI };
const fixtures = path.join(import.meta.dirname, "fixtures");
const mbuba = { title: "Packages of Care for Photonic in Low- and Middle-Income Countries", authors: [{ family: "Mbuba" }], doi: "10.1371/journal.pmed.1000162" };
const mbubaRef = { kind: "doi" as const, doi: mbuba.doi };
// The real-reader tests run the shared content-addressed copy of text.py, so warming that copy (not the repository path) reuses the environment that make pdf-reader installed; with a cold uv cache they fail with refusals instead.
beforeAll(async () => {
  if (process.platform !== "darwin") return;
  try {
    await warmReader(await readerCopy(exampleRoot), { offline: true, cwd: exampleRoot, env: readerEnv(process.env) });
  } catch {
    throw new Error("The PDF reader is not installed offline: run make pdf-reader once.");
  }
}, 150_000);

let root: string;
let fixture: string;
let otherFixture: string;
let hold: RunHold;
let context: PdfContext;
let abort: AbortController;
let quarantines: string[];
let record: ReturnType<typeof recordForPdf>;

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-acquisition-test-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "references"));
  await fs.writeFile(path.join(root, "references/library.bib"), FIXTURE_LIBRARY_BIB);
  fixture = path.join(root, ".fixture-paper.pdf");
  otherFixture = path.join(root, ".fixture-other.pdf");
  await fs.writeFile(fixture, paperAPdf());
  await fs.writeFile(otherFixture, paperBPdf());
  execFileSync("git", ["add", "references"], { cwd: root });
  record = recordForPdf(parseLibrary(FIXTURE_LIBRARY_BIB).entries.find((entry) => entry.key === key)!);
  hold = await holdTreeForRun(root, "pdf-run", "research", "intro");
  abort = new AbortController();
  context = { root, runId: "pdf-run", signal: abort.signal, onWrite: vi.fn() };
  quarantines = [];
});
afterEach(async () => {
  vi.restoreAllMocks();
  await releaseLock(root, "pdf-run");
  await fs.rm(root, { recursive: true, force: true });
  for (const folder of quarantines) await expect(fs.stat(folder)).rejects.toHaveProperty("code", "ENOENT");
});

const paperPage = { pages: ["Thermal Stability of Halide Perovskite Solar Cells Under Damp Heat\nAlex Morgan, Mei Chen"], activeContent: false, embeddedFile: false };
const stopped = "The agent run is no longer working.";

function fakeJail(during: (file: string) => Promise<void> = async () => {}) {
  return vi.spyOn(jail, "extractPdfText").mockImplementation(async (_root, file) => { await during(file); return paperPage; });
}

function rung(file = fixture, before: () => Promise<void> = async () => {}): PdfRung {
  return { id: "open-http", async attempt(_ref, quarantine) {
    quarantines.push(quarantine);
    expect(path.relative(root, quarantine).startsWith("..")).toBe(true);
    const target = path.join(quarantine, "download.pdf");
    await fs.copyFile(file, target);
    await before();
    return { kind: "file", file: target };
  } };
}

onMac("saves and revalidates page snapshots through the same PDF jail and write notification", async () => {
  const page = { kind: "page" as const, url: "https://who.int/photonic" };
  const pageRecord = { ...record, authors: [], doi: null };
  const snapshot = { ...rung(), id: "page-snapshot" as const };
  expect(await getPdf(page, key, pageRecord, context, [snapshot])).toMatchObject({ status: "saved", via: "page-snapshot", identity: { by: "page-title" } });
  expect(context.onWrite).toHaveBeenCalledExactlyOnceWith(`sources/papers/${key}.pdf`);
  expect(await getPdf(page, key, pageRecord, context, [snapshot])).toMatchObject({ status: "present", identity: { by: "page-title" } });
  expect(await getPdf(page, key, { ...pageRecord, title: "Wrong title" }, context, [snapshot])).toEqual({ status: "refused", reason: "The record title was not found near the top of page one." });
}, 60_000);

it("words a refused identity by the rule of the source's route", async () => {
  fakeJail();
  const page = { kind: "page" as const, url: "https://who.int/photonic" };
  const snapshot = { ...rung(), id: "page-snapshot" as const };
  expect(await getPdf(page, key, { ...record, title: "Global photonic fact sheet", authors: [], doi: null }, context, [snapshot]))
    .toEqual({ status: "refused", reason: "The record title was not found near the top of page one." });
  expect(await getPdf(ref, key, { ...record, title: "Global photonic fact sheet" }, context, [rung()]))
    .toEqual({ status: "refused", reason: "The title and first author on the first two pages do not match the source record." });
  await fs.mkdir(path.join(root, "sources/papers"), { recursive: true });
  await fs.copyFile(fixture, path.join(root, `sources/papers/${key}.pdf`));
  expect(await getPdf(page, key, { ...record, title: "Global photonic fact sheet", authors: [], doi: null }, context, [snapshot]))
    .toEqual({ status: "refused", reason: "The record title was not found near the top of page one." });
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("refuses a page snapshot when the run aborts during printing", async () => {
  const snapshot = { ...rung(fixture, async () => { abort.abort(); }), id: "page-snapshot" as const };
  expect(await getPdf({ kind: "page", url: "https://who.int/photonic" }, key, { ...record, authors: [] }, context, [snapshot])).toMatchObject({ status: "refused" });
  expect(context.onWrite).not.toHaveBeenCalled();
  await expect(fs.stat(path.join(root, `sources/papers/${key}.pdf`))).rejects.toHaveProperty("code", "ENOENT");
});

it("reports an abort in the real page-snapshot rung as the run no longer working", async () => {
  const profile = path.join(root, "..", `${path.basename(root)}-profile`);
  vi.stubEnv("MANUSCRIPT_RESEARCH_CHROME", path.join(appRoot(), "src/lib/browser/fixtures/fake-chrome.mjs"));
  vi.stubEnv("MANUSCRIPT_RESEARCH_PROFILE", profile);
  vi.stubEnv("MANUSCRIPT_RESEARCH_HEADLESS", "1");
  try {
    await researchProfileDir(root);
    await fs.writeFile(path.join(profile, "fake-chrome.json"), JSON.stringify({ hang: ["Page.printToPDF"] }));
    const page = { kind: "page" as const, url: "https://www.who.int/news-room/fact-sheets/detail/photonic" };
    const pending = getPdf(page, key, { ...record, authors: [] }, context);
    await expect.poll(() => fs.readFile(path.join(profile, "fake-chrome.log"), "utf8").catch(() => ""), { timeout: 20_000 }).toContain("Page.printToPDF");
    abort.abort();
    expect(await pending).toEqual({ status: "refused", reason: "The agent run is no longer working." });
    expect(researchBrowser(root).state().kind).toBe("ready");
    expect(context.onWrite).not.toHaveBeenCalled();
  } finally {
    await researchBrowser(root).close();
    vi.unstubAllEnvs();
    await fs.rm(profile, { recursive: true, force: true });
  }
}, 60_000);

onMac("saves and revalidates a PDF without including it in version history", async () => {
  const base = (await capture(hold.storage, { kind: "agent-before", label: "Before research", force: true, hold }))!.tree;
  const touched = new Set<string>();
  const onWrite = vi.fn((rel: string) => { touched.add(rel); });
  context.onWrite = onWrite;
  expect(await getPdf(ref, key, record, context, [rung()])).toMatchObject({ status: "saved", identity: { state: "same-paper" } });
  const after = await capture(hold.storage, { kind: "agent-after", label: "After research", force: true, hold });
  expect(after!.tree).toBe(base);
  const unused: PdfRung = { id: "open-http", attempt: vi.fn(async () => { throw new Error("Existing PDFs must be checked without fetching."); }) };
  expect(await getPdf(ref, key, record, context, [unused])).toMatchObject({ status: "present", identity: { state: "same-paper" } });
  expect(unused.attempt).not.toHaveBeenCalled();
  expect(onWrite).toHaveBeenCalledExactlyOnceWith(`sources/papers/${key}.pdf`);
  expect(touched).toEqual(new Set([`sources/papers/${key}.pdf`]));
}, 60_000);

onMac("saves a pdfTeX PDF with JavaScript in a compressed object stream only with the active-content flag", async () => {
  expect((await fs.readFile(path.join(fixtures, "right-js.pdf"))).includes("/JavaScript")).toBe(false);
  const outcome = await getPdf(mbubaRef, "mbuba2009packages", mbuba, context, [rung(path.join(fixtures, "right-js.pdf"))]);
  expect(outcome).toEqual({ status: "saved", path: "sources/papers/mbuba2009packages.pdf", via: "open-http", identity: { state: "same-paper", by: "title-and-author", printedDoi: null }, flags: ["active-content"] });
  expect(formatAdd({ status: "added", key: citeKey("mbuba2009packages")! }, outcome)).toBe("Added with key mbuba2009packages. Cite it as \\cite{mbuba2009packages}\nPDF: saved at sources/papers/mbuba2009packages.pdf (open copy over plain HTTP); same-paper. FLAG: active-content.");
}, 60_000);

onMac.each(["header-paged.pdf", "header-p2-paged.pdf"])("refuses the crafted running-header PDF %s and saves nothing", async (name) => {
  expect(await getPdf(mbubaRef, "mbuba2009packages", mbuba, context, [rung(path.join(fixtures, name))])).toEqual({ status: "refused", reason: "The title and first author on the first two pages do not match the source record." });
  await expect(fs.stat(path.join(root, "sources/papers/mbuba2009packages.pdf"))).rejects.toHaveProperty("code", "ENOENT");
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("refuses an existing invalid PDF and never downloads over it", async () => {
  const file = path.join(root, `sources/papers/${key}.pdf`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "%PDF-1.7\ntruncated");
  expect(await getPdf(ref, key, record, context, [rung()])).toMatchObject({ status: "refused" });
  expect(await fs.readFile(file, "utf8")).toBe("%PDF-1.7\ntruncated");
  expect(quarantines).toHaveLength(0);
  expect(context.onWrite).not.toHaveBeenCalled();
});

onMac("refuses a wrong paper and saves a conflicting DOI only with an explicit doubtful flag", async () => {
  expect(await getPdf(ref, key, record, context, [rung(otherFixture)])).toMatchObject({ status: "refused", reason: expect.stringContaining("first author") });
  const result = await getPdf(ref, key, { ...record, doi: "10.1000/another" }, context, [rung()]);
  expect(result).toMatchObject({ status: "doubtful", identity: { state: "doubtful" }, flags: expect.arrayContaining(["identity-doubtful"]) });
}, 60_000);

onMac("compares hashes after revalidating an existing file and never overwrites different bytes", async () => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-candidate-"));
  try {
    const candidate = path.join(folder, "candidate.pdf");
    await fs.copyFile(fixture, candidate);
    const validation = await validatePdf(candidate, record, context);
    expect(validation.ok).toBe(true);
    if (!validation.ok) throw new Error("Fixture failed validation.");
    const destination = path.join(root, `sources/papers/${key}.pdf`);
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.copyFile(fixture, destination);
    expect(await repoWrite(validation.pdf, key, record, folder, context)).toMatchObject({ status: "present" });
    await fs.appendFile(destination, "\n% author copy\n%%EOF\n");
    const before = await fs.readFile(destination);
    expect(await repoWrite(validation.pdf, key, record, folder, context)).toMatchObject({ status: "refused", reason: expect.stringContaining("different PDF") });
    expect(await fs.readFile(destination)).toEqual(before);
    expect(context.onWrite).not.toHaveBeenCalled();
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}, 60_000);

it.each([
  ["abort", "the download"],
  ["lost lock", "the download"],
  ["abort", "validation"],
  ["lost lock", "validation"],
])("refuses the write with the exact reason after %s during %s and removes quarantine", async (change, during) => {
  const act = async () => { if (change === "abort") abort.abort(); else await releaseLock(root, "pdf-run"); };
  const check = fakeJail(during === "validation" ? act : async () => {});
  expect(await getPdf(ref, key, record, context, [rung(fixture, during === "the download" ? act : async () => {})])).toEqual({ status: "refused", reason: stopped });
  expect(check).toHaveBeenCalledTimes(during === "validation" || change === "lost lock" ? 1 : 0);
  await expect(fs.stat(path.join(root, `sources/papers/${key}.pdf`))).rejects.toHaveProperty("code", "ENOENT");
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("refuses a downloaded PDF that changes while the jail reads it", async () => {
  fakeJail(async (file) => { await fs.appendFile(file, "\n% swapped during the jail run\n%%EOF\n"); });
  expect(await getPdf(ref, key, record, context, [rung()])).toEqual({ status: "refused", reason: "The PDF changed during validation." });
  await expect(fs.stat(path.join(root, `sources/papers/${key}.pdf`))).rejects.toHaveProperty("code", "ENOENT");
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("refuses a saved PDF that changes while its quarantine copy is validated, and runs the jail once for a re-add", async () => {
  const destination = path.join(root, `sources/papers/${key}.pdf`);
  await fs.mkdir(path.dirname(destination), { recursive: true });
  await fs.copyFile(fixture, destination);
  const check = fakeJail();
  const unused: PdfRung = { id: "open-http", attempt: vi.fn(async () => { throw new Error("Existing PDFs must be checked without fetching."); }) };
  expect(await getPdf(ref, key, record, context, [unused])).toMatchObject({ status: "present", path: `sources/papers/${key}.pdf` });
  expect(check).toHaveBeenCalledTimes(1);
  check.mockImplementation(async () => { await fs.appendFile(destination, "\n% author edit\n%%EOF\n"); return paperPage; });
  expect(await getPdf(ref, key, record, context, [unused])).toEqual({ status: "refused", reason: "The existing PDF changed during validation." });
  expect((await fs.readFile(destination, "utf8")).endsWith("% author edit\n%%EOF\n")).toBe(true);
  expect(unused.attempt).not.toHaveBeenCalled();
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("refuses a validated PDF whose temporary copy differs before the installation", async () => {
  fakeJail();
  const original = fs.copyFile;
  vi.spyOn(fs, "copyFile").mockImplementation(async (source, target, mode) => {
    await original(source, target, mode);
    if (/[/\\]sources[/\\]papers[/\\]\.[^/\\]+\.pdf$/.test(String(target))) await fs.appendFile(target, "\n% swapped after the copy\n%%EOF\n");
  });
  expect(await getPdf(ref, key, record, context, [rung()])).toEqual({ status: "refused", reason: "The validated PDF changed before saving." });
  expect(await fs.readdir(path.join(root, "sources/papers"))).toEqual([]);
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("refuses a rung that returns a link to a file outside quarantine without reading it", async () => {
  const check = fakeJail();
  const escape: PdfRung = { id: "open-http", async attempt(_ref, quarantine) {
    quarantines.push(quarantine);
    const link = path.join(quarantine, "download.pdf");
    await fs.symlink(fixture, link);
    return { kind: "file", file: link };
  } };
  expect(await getPdf(ref, key, record, context, [escape])).toEqual({ status: "refused", reason: "The PDF route wrote outside quarantine." });
  expect(check).not.toHaveBeenCalled();
  await expect(fs.stat(path.join(root, `sources/papers/${key}.pdf`))).rejects.toHaveProperty("code", "ENOENT");
}, 60_000);

onMac("checks the lock and abort signal immediately before the atomic installation", async () => {
  const check = vi.spyOn(locks, "lockHolds");
  check.mockImplementation(async () => { if (check.mock.calls.length === 3) abort.abort(); return true; });
  expect(await getPdf(ref, key, record, context, [rung()])).toMatchObject({ status: "refused", reason: "The agent run is no longer working." });
  expect(await fs.readdir(path.join(root, "sources/papers"))).toEqual([]);
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

onMac("never clobbers a PDF that appears between the final check and installation", async () => {
  const original = fs.link;
  vi.spyOn(fs, "link").mockImplementation(async (source, destination) => {
    await fs.copyFile(fixture, destination);
    await fs.appendFile(destination, "\n% concurrent author copy\n%%EOF\n");
    return original(source, destination);
  });
  expect(await getPdf(ref, key, record, context, [rung()])).toMatchObject({ status: "refused", reason: expect.stringContaining("will not be overwritten") });
  expect((await fs.readFile(path.join(root, `sources/papers/${key}.pdf`), "utf8")).endsWith("% concurrent author copy\n%%EOF\n")).toBe(true);
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("handles no open copy and does not send page sources through the HTTP PDF rung", async () => {
  const noCopy: PdfRung = { id: "open-http", attempt: vi.fn(async (_ref, quarantine) => { quarantines.push(quarantine); return { kind: "none" as const, reason: "No open copy found." }; }) };
  expect(await getPdf(ref, key, record, context, [noCopy])).toEqual({ status: "none", reason: "No open copy found." });
  expect(await getPdf({ kind: "page", url: "https://who.int/photonic" }, key, record, context, [noCopy])).toMatchObject({ status: "none" });
  expect(noCopy.attempt).toHaveBeenCalledTimes(1);
  expect(context.onWrite).not.toHaveBeenCalled();
});

it("refuses a record with no author before any download, with a reason that names the record", async () => {
  const unused: PdfRung = { id: "open-http", attempt: vi.fn(async () => { throw new Error("A record with no author must not be fetched."); }) };
  expect(await getPdf(ref, key, { ...record, authors: [] }, context, [unused])).toEqual({ status: "refused", reason: "The source record names no author, editor or organisation, so no PDF can be matched to it." });
  expect(unused.attempt).not.toHaveBeenCalled();
  expect(context.onWrite).not.toHaveBeenCalled();
});

it("refuses a quarantine parent inside the repository", async () => {
  expect(await getPdf(ref, key, record, { ...context, quarantineRoot: root }, [rung()])).toMatchObject({ status: "refused", reason: "PDF quarantine must be outside the repository." });
  expect(quarantines).toHaveLength(0);
  expect(context.onWrite).not.toHaveBeenCalled();
});

onMac("keeps an in-flight add_source call running until its PDF step ends, so the final snapshot sees every write", async () => {
  let started!: () => void;
  const waiting = new Promise<void>((resolve) => { started = resolve; });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => { release = resolve; });
  const tool = researchTools({ pdfRungs: [rung(fixture, async () => { started(); await hold; })] }).find((candidate) => candidate.name === "mcp__research__add_source")!;
  const call = tool.run({ ref: ref.doi, expect: { title: record.title } }, { root, runId: context.runId, signal: context.signal, images: false });
  await waiting;
  let finished = false;
  void call.then(() => { finished = true; });
  await Promise.resolve();
  expect(finished).toBe(false);
  release();
  const result = await call;
  expect(result.content).toEqual([{ type: "text", text: expect.stringContaining("same-paper") }]);
}, 60_000);

const invalidKeys = ["x/y", "a.b", "Song2023eeg", "../x"];

it.each(invalidKeys)("refuses the key %j before any quarantine or download and writes nothing", async (bad) => {
  const unused: PdfRung = { id: "open-http", attempt: vi.fn(async () => { throw new Error("An invalid key must not be fetched."); }) };
  expect(await getPdf(ref, bad, record, { ...context, quarantineRoot: root }, [unused])).toEqual({ status: "refused", reason: "The PDF key is invalid." });
  expect(unused.attempt).not.toHaveBeenCalled();
  await expect(fs.stat(path.join(root, "sources"))).rejects.toHaveProperty("code", "ENOENT");
  expect(context.onWrite).not.toHaveBeenCalled();
});

it("refuses an invalid key in repoWrite itself and writes nothing", async () => {
  fakeJail();
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-key-"));
  try {
    const candidate = path.join(folder, "candidate.pdf");
    await fs.copyFile(fixture, candidate);
    const validation = await validatePdf(candidate, record, context);
    if (!validation.ok) throw new Error("The fixture failed validation.");
    for (const bad of invalidKeys) {
      expect(await repoWrite(validation.pdf, bad, record, folder, context)).toEqual({ status: "refused", reason: "The PDF key is invalid." });
    }
    expect(await fs.readdir(path.join(root, "sources/papers")).catch(() => [])).toEqual([]);
    await expect(fs.stat(path.join(root, "sources/x"))).rejects.toHaveProperty("code", "ENOENT");
    expect(context.onWrite).not.toHaveBeenCalled();
  } finally { await fs.rm(folder, { recursive: true, force: true }); }
}, 60_000);

it("refuses sources/papers replaced by a symbolic link before any download", async () => {
  await fs.mkdir(path.join(root, "notes/elsewhere"), { recursive: true });
  await fs.mkdir(path.join(root, "sources"));
  await fs.symlink("../notes/elsewhere", path.join(root, "sources/papers"));
  const unused: PdfRung = { id: "open-http", attempt: vi.fn(async () => { throw new Error("A linked destination must not be fetched."); }) };
  expect(await getPdf(ref, key, record, context, [unused])).toEqual({ status: "refused", reason: "The PDF destination must not be a symbolic link." });
  expect(unused.attempt).not.toHaveBeenCalled();
  expect(await fs.readdir(path.join(root, "notes/elsewhere"))).toEqual([]);
  expect(context.onWrite).not.toHaveBeenCalled();
});

it("refuses sources/papers swapped for a link between the destination check and the installation", async () => {
  fakeJail();
  const original = fs.copyFile;
  vi.spyOn(fs, "copyFile").mockImplementation(async (source, target, mode) => {
    await original(source, target, mode);
    if (/[/\\]sources[/\\]papers[/\\]\.[^/\\]+\.pdf$/.test(String(target))) {
      await fs.mkdir(path.join(root, "notes"), { recursive: true });
      await fs.rename(path.join(root, "sources/papers"), path.join(root, "notes/papers-real"));
      await fs.symlink("../notes/papers-real", path.join(root, "sources/papers"));
    }
  });
  expect(await getPdf(ref, key, record, context, [rung()])).toEqual({ status: "refused", reason: "The PDF destination must not be a symbolic link." });
  expect((await fs.readdir(path.join(root, "notes/papers-real"))).filter((name) => !name.startsWith("."))).toEqual([]);
  expect(context.onWrite).not.toHaveBeenCalled();
}, 60_000);

it("removes stale quarantine and download folders of a dead server at the first call, and nothing else", async () => {
  const base = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-stale-base-"));
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "pdf-stale-outside-"));
  const dead = execFileSync(process.execPath, ["-p", "process.pid"]).toString().trim();
  const make = async (name: string, owner: string | null) => {
    const folder = path.join(base, name);
    await fs.mkdir(path.join(folder, "downloads-abc123"), { recursive: true });
    await fs.writeFile(path.join(folder, "downloads-abc123", "partial.crdownload"), "x");
    if (owner !== null) await fs.writeFile(path.join(folder, ".manuscript-owner"), `${owner}\n`);
    return folder;
  };
  const stale = [await make("manuscript-pdf-aaaaaa", dead), await make("manuscript-pdf-text-bbbbbb", dead), await make("manuscript-pdf-check-iiiiii", dead)];
  const kept = [await make("manuscript-pdf-cccccc", String(process.pid)), await make("manuscript-pdf-dddddd", null), await make("manuscript-pdf-eeeeee", "not-a-pid"), await make("manuscript-other-ffffff", dead), await make("manuscript-pdf-gggg", dead)];
  await fs.writeFile(path.join(outside, ".manuscript-owner"), `${dead}\n`);
  await fs.symlink(outside, path.join(base, "manuscript-pdf-hhhhhh"));
  try {
    const noCopy: PdfRung = { id: "open-http", attempt: vi.fn(async (_ref, quarantine) => { quarantines.push(quarantine); return { kind: "none" as const, reason: "No open copy found." }; }) };
    expect(await getPdf(ref, key, record, { ...context, quarantineRoot: base }, [noCopy])).toMatchObject({ status: "none" });
    for (const folder of stale) await expect(fs.stat(folder)).rejects.toHaveProperty("code", "ENOENT");
    for (const folder of kept) await expect(fs.stat(folder)).resolves.toBeTruthy();
    await expect(fs.stat(path.join(outside, ".manuscript-owner"))).resolves.toBeTruthy();
    expect((await fs.readdir(base)).sort()).toEqual(["manuscript-other-ffffff", "manuscript-pdf-cccccc", "manuscript-pdf-dddddd", "manuscript-pdf-eeeeee", "manuscript-pdf-gggg", "manuscript-pdf-hhhhhh"]);
  } finally {
    await fs.rm(base, { recursive: true, force: true });
    await fs.rm(outside, { recursive: true, force: true });
  }
});
