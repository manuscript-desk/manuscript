import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { parseLibrary } from "@/lib/bibliography/library";
import type { CiteKey, RecordEvidence } from "@/lib/bibliography/types";
import { entryInput, EVIDENCE_VERSION, evidenceKey, RECORD_VERSION } from "./evidence";
import { evidenceChecker as checkerOf, evidenceStore, saveRecordEvidence, storedRecordEvidence, type PdfReader } from "./evidence-store";
import { rejectionText } from "./pdf";

import { FIXTURE_LIBRARY_BIB, FIXTURE_NOTES, PAPER_A_KEY, PAPER_B_KEY, fixturePdf } from "./test-fixtures";

const onMac = it.runIf(process.platform === "darwin");
const key = "song2023eeg" as CiteKey;
const library = `@article{song2023eeg,
  author = {Song, Yonghao and Zheng, Qingqing and Liu, Bingchuan and Gao, Xiaorong},
  title = {{EEG} Conformer: Convolutional Transformer for {EEG} Decoding and Visualization},
  year = {2023},
  doi = {10.1109/tnsre.2022.3230250},
}
@article{plain2020, title = {A source with nothing saved}, author = {Plain, Ann}, year = {2020}}
`;
const byline = "EEG Conformer: Convolutional Transformer for EEG Decoding and Visualization\nYonghao Song, Qingqing Zheng, Bingchuan Liu and Xiaorong Gao";
const PAGES = [byline, "Conformer is a lightweight solution for EEG decoding without pre-training."];
const QUOTE = '- "Conformer is a lightweight solution for EEG decoding without pre-training." (p. 2).';
const note = (line: string) => `# EEG Conformer\n\n## Quotes\n\n${line}\n\n## Follow-up\n`;
const papers = new Set(["song2023eeg.pdf"]);
const notes = new Set(["song2023eeg.md"]);
type SavedRecord = Exclude<RecordEvidence, { state: "not-checked" }>;
let root: string;
const roots: string[] = [];
const checkers: ReturnType<typeof checkerOf>[] = [];
const evidenceChecker = (...args: Parameters<typeof checkerOf>) => {
  const checker = checkerOf(...args);
  checkers.push(checker);
  return checker;
};

// A stand-in for the jail: the "PDF" holds its pages as JSON after a header, and the hash is of the real bytes.
const reader = vi.fn<PdfReader>(async (name, repoRoot) => {
  const bytes = await fs.readFile(path.join(repoRoot, `sources/papers/${name}.pdf`));
  const pages = JSON.parse(bytes.toString("utf8").slice("%PDF-fake\n".length)) as string[];
  return { state: "read", path: `sources/papers/${name}.pdf`, sha256: createHash("sha256").update(bytes).digest("hex"), text: { pages, pageCount: pages.length }, activeContent: false };
});
const writePdf = (pages: string[]) => fs.writeFile(path.join(root, "sources/papers/song2023eeg.pdf"), `%PDF-fake\n${JSON.stringify(pages)}`);
const writeNote = (line: string) => fs.writeFile(path.join(root, "notes/papers/song2023eeg.md"), note(line));
const hashOf = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex");
/** Spies on every way the store reads a file, and returns the paths read since then that end in `end`. */
const fileReads = () => {
  const spies = [vi.spyOn(fs, "readFile"), vi.spyOn(fs, "open")];
  return (end: string) => spies.flatMap((spy) => spy.mock.calls.map(([file]) => String(file))).filter((file) => file.endsWith(end));
};
/** The reader's refusal of the PDF bytes on disk now, as the real reader names the bytes it refused. */
const refusal = async (reason: string) => ({ state: "unreadable" as const, path: "sources/papers/song2023eeg.pdf", reason, sha256: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))) });

beforeEach(async () => {
  root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "evidence-store-")));
  roots.push(root);
  for (const dir of ["sources/papers", "notes/papers"]) await fs.mkdir(path.join(root, dir), { recursive: true });
  await writePdf(PAGES);
  await writeNote(QUOTE);
  reader.mockClear();
});
// A check still queued when its test ends would save after the root is removed, and the save makes the root again.
afterEach(async () => {
  await Promise.all(checkers.splice(0).map((checker) => checker.settle()));
  await fs.rm(root, { recursive: true, force: true });
});
// afterEach removed every root, so a root that exists now was made again by a save after its test ended.
// A checker that afterEach did not settle is settled first, so its late save has happened before the check.
afterAll(async () => {
  await Promise.all(checkers.splice(0).map((checker) => checker.settle()));
  try { for (const dir of roots) await expect(fs.lstat(dir)).rejects.toMatchObject({ code: "ENOENT" }); }
  finally { await Promise.all(roots.map((dir) => fs.rm(dir, { recursive: true, force: true }))); }
});

async function settled(checker: ReturnType<typeof evidenceChecker>) {
  await checker.read(library, papers, notes);
  await checker.settle();
  return checker.read(library, papers, notes);
}

// The reader answers only when settle is called, so without the settle in afterEach this check saves after the root is removed, every run.
it("leaves a check queued at its end, so the hooks must settle it before they remove the root", async () => {
  let answer = () => {};
  const asked = new Promise<void>((resolve) => { answer = resolve; });
  const bytes = await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"));
  const checker = evidenceChecker(root, async (name) => {
    await asked;
    return { state: "read", path: `sources/papers/${name}.pdf`, sha256: hashOf(bytes), text: { pages: PAGES, pageCount: PAGES.length }, activeContent: false };
  });
  const settle = checker.settle;
  checker.settle = () => { answer(); return settle(); };
  expect((await checker.read(library, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "not-checked" });
});

it("keeps each result under its key and ignores another version, part or shape", async () => {
  const store = evidenceStore(root);
  const one = evidenceKey("pdf", { entry: "e", pdf: "a" });
  await store.put("pdf", one, { state: "same-paper" });
  expect(await store.get("pdf", one)).toEqual({ state: "same-paper" });
  expect(await store.get("quotes", one)).toBeNull();
  expect(await fs.readFile(path.join(root, ".manuscript/.gitignore"), "utf8")).toBe("*\n");
  const file = path.join(root, ".manuscript/research/evidence", `${one}.json`);
  expect((await fs.lstat(file)).isFile()).toBe(true);
  await fs.writeFile(file, JSON.stringify({ version: EVIDENCE_VERSION + 1, part: "pdf", value: { state: "same-paper" } }));
  expect(await store.get("pdf", one)).toBeNull();
  await fs.writeFile(file, JSON.stringify({ version: EVIDENCE_VERSION, part: "pdf", value: { state: "checked-by-hand" } }));
  expect(await store.get("pdf", one)).toBeNull();
  await fs.writeFile(file, "{");
  expect(await store.get("pdf", one)).toBeNull();
  await expect(store.put("pdf", "../escape", { state: "same-paper" })).rejects.toThrow("SHA-256");
});

it("shows not checked until the background check stores the PDF and quote results, then reads them without the jail", async () => {
  const checker = evidenceChecker(root, reader);
  const first = await checker.read(library, papers, notes);
  expect(first.evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "not-checked" }, quotes: { state: "not-checked", lines: 1, reason: "pending" } });
  expect(first.evidence.has("plain2020" as CiteKey)).toBe(false);
  await checker.settle();
  const second = await checker.read(library, papers, notes);
  expect(second.evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [] } });
  expect(second.inputs).not.toEqual([]);
  expect(reader).toHaveBeenCalledTimes(1);
  const fresh = evidenceChecker(root, reader);
  expect((await fresh.read(library, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "same-paper" });
  await fresh.settle();
  expect(reader).toHaveBeenCalledTimes(1);
});

it("refreshes the quote count when a note line changes, and nothing else", async () => {
  const checker = evidenceChecker(root, reader);
  const before = await settled(checker);
  await writeNote(QUOTE.replace("lightweight", "heavyweight"));
  const after = await settled(checker);
  expect(after.evidence.get(key)?.quotes).toEqual({ state: "checked", found: 0, notFound: [
    { quote: "Conformer is a heavyweight solution for EEG decoding without pre-training.", at: { first: 2, last: 2 }, state: "not-found" },
  ] });
  expect(after.evidence.get(key)?.pdf).toEqual({ state: "same-paper" });
  expect(after.inputs).not.toEqual(before.inputs);
  expect(reader).toHaveBeenCalledTimes(1);
});

it("reads a note again only when its size, times or inode change", async () => {
  const reads = fileReads();
  try {
    const checker = evidenceChecker(root, reader);
    const noteReads = () => reads("song2023eeg.md").length;
    const before = await settled(checker);
    await checker.read(library, papers, notes);
    expect(noteReads()).toBe(1);
    await writeNote(QUOTE.replace("lightweight", "heavyweight"));
    const after = await settled(checker);
    expect(noteReads()).toBe(2);
    expect(after.evidence.get(key)?.quotes).toMatchObject({ state: "checked", found: 0 });
    expect(after.inputs).not.toEqual(before.inputs);
  } finally {
    vi.restoreAllMocks();
  }
});

it("stores a quote line longer than the tool takes as too long", async () => {
  const long = `Conformer is a lightweight solution ${"for EEG decoding ".repeat(60)}`.trim();
  await writeNote(`- "${long}" (p. 2).`);
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 0, notFound: [
    { quote: long, at: { first: 2, last: 2 }, state: "too-long" },
  ] });
});

it("refreshes the PDF state when the PDF changes", async () => {
  const checker = evidenceChecker(root, reader);
  expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "same-paper" });
  await writePdf(["A paper about something else\nA. Nobody", "Conformer is a lightweight solution for EEG decoding without pre-training."]);
  const after = await settled(checker);
  expect(after.evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "different-paper" }, quotes: { state: "not-checked", lines: 1, reason: "pdf" } });
  expect(reader).toHaveBeenCalledTimes(2);
});

it("stores an entry with no author as such and leaves its quotes not checked", async () => {
  const anonymous = library.replace(/ {2}author = .*\n/, "");
  const checker = evidenceChecker(root, reader);
  await checker.read(anonymous, papers, notes);
  await checker.settle();
  expect((await checker.read(anonymous, papers, notes)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "no-author" }, quotes: { state: "not-checked", lines: 1, reason: "pdf" } });
  expect((await evidenceChecker(root, reader).read(anonymous, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "no-author" });
});

it("serves no result that version 1 stored before main's identity rule came in", async () => {
  const anonymous = library.replace(/ {2}author = .*\n/, "");
  const entry = parseLibrary(anonymous).entries[0];
  const sha256 = createHash("sha256").update(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))).digest("hex");
  // Version 1 called the PDF of an entry with no author a different paper.
  const inputs = Object.entries({ entry: entryInput(anonymous, entry), pdf: sha256 }).sort();
  const old = createHash("sha256").update(JSON.stringify({ version: 1, part: "pdf", inputs })).digest("hex");
  const dir = path.join(root, ".manuscript/research/evidence");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${old}.json`), JSON.stringify({ version: 1, part: "pdf", value: { state: "different-paper" } }));
  const checker = evidenceChecker(root, reader);
  expect((await checker.read(anonymous, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "not-checked" });
  await checker.settle();
  expect((await checker.read(anonymous, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "no-author" });
});

it("serves no quote result that version 2 stored before the range and length rules came in", async () => {
  const line = '- "Conformer is a lightweight solution for EEG decoding" (pp. 1–2).';
  await writeNote(line);
  const sha256 = createHash("sha256").update(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))).digest("hex");
  // Version 2 checked a range line on its first page only.
  const inputs = Object.entries({ pdf: sha256, note: note(line) }).sort();
  const old = createHash("sha256").update(JSON.stringify({ version: 2, part: "quotes", inputs })).digest("hex");
  const dir = path.join(root, ".manuscript/research/evidence");
  await fs.mkdir(dir, { recursive: true });
  const stale = { state: "checked", found: 0, notFound: [{ quote: "Conformer is a lightweight solution for EEG decoding", at: { first: 1, last: 2 }, state: "other-page", foundAt: { first: 2, last: 2 } }] };
  await fs.writeFile(path.join(dir, `${old}.json`), JSON.stringify({ version: 2, part: "quotes", value: stale }));
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 1, notFound: [] });
});

async function writeVersion(version: number, part: "pdf" | "quotes", inputs: Record<string, string>, value: unknown) {
  const old = hashOf(JSON.stringify({ version, part, inputs: Object.entries(inputs).sort() }));
  const dir = path.join(root, ".manuscript/research/evidence");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${old}.json`), JSON.stringify({ version, part, value }));
}

it("serves no quote result that version 3 stored before the number-edge rule came in", async () => {
  const line = '- "The gain was 1." (p. 2).';
  await writePdf([byline, "The gain was 1.5 dB in the trial."]);
  await writeNote(line);
  // Version 3 found "was 1." inside "was 1.5".
  await writeVersion(3, "quotes", { pdf: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))), note: hashOf(note(line)) }, { state: "checked", found: 1, notFound: [] });
  const notFound = [{ quote: "The gain was 1.", at: { first: 2, last: 2 }, state: "not-found" }];
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 0, notFound });
});

it("serves no PDF result that version 3 stored before latexToText read a maths symbol", async () => {
  const titled = library.replace(/title = .*\n/, "title = {{APOE} \\ensuremath{\\varepsilon}4 Carriers Show a Faster Decline in Episodic Memory},\n");
  await writePdf([`APOE ε4 Carriers Show a Faster Decline in Episodic Memory\n${byline.split("\n")[1]}`, PAGES[1]]);
  const entry = parseLibrary(titled).entries[0];
  // Version 3 read the title without its epsilon, so this first page named another paper.
  await writeVersion(3, "pdf", { entry: entryInput(titled, entry), pdf: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))) }, { state: "different-paper" });
  const checker = evidenceChecker(root, reader);
  await checker.read(titled, papers, notes);
  await checker.settle();
  expect((await checker.read(titled, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "same-paper" });
});

it("serves no quote result that version 5 stored before an upper-case link in a quote line was unwrapped", async () => {
  const line = '- "Data are at <HTTPS://example.org/data> for reuse." (p. 2).';
  await writePdf([byline, "Data are at HTTPS://example.org/data for reuse."]);
  await writeNote(line);
  // Version 5 kept the angle brackets around a link whose scheme is not in lower case, so the line was not found.
  const stale = { state: "checked", found: 0, notFound: [{ quote: "Data are at <HTTPS://example.org/data> for reuse.", at: { first: 2, last: 2 }, state: "not-found" }] };
  await writeVersion(5, "quotes", { pdf: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))), note: hashOf(note(line)) }, stale);
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 1, notFound: [] });
});

it("serves no quote result that version 7 stored before the escaped dot after www was read as a dot", async () => {
  const line = '- "Data are at www\\.example.org for reuse." (p. 2).';
  await writePdf([byline, "Data are at www.example.org for reuse."]);
  await writeNote(line);
  // Version 7 kept the backslash that a seeded note puts before the dot after www, so the line was not found.
  const stale = { state: "checked", found: 0, notFound: [{ quote: "Data are at www\\.example.org for reuse.", at: { first: 2, last: 2 }, state: "not-found" }] };
  await writeVersion(7, "quotes", { pdf: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))), note: hashOf(note(line)) }, stale);
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 1, notFound: [] });
});

it.each([
  ["\\@", "Follow \\@eeglab for the trial data.", "Follow @eeglab for the trial data."],
  ["\\~", "The loss was \\~5% of the trials.", "The loss was ~5% of the trials."],
  ["\\&", "AT\\&T funded the whole trial.", "AT&T funded the whole trial."],
])("serves no quote result that version 8 stored before a hand-typed %s was read as the mark it escapes", async (_, typed, words) => {
  const line = `- "${typed}" (p. 2).`;
  await writePdf([byline, words]);
  await writeNote(line);
  // A note written another way has other bytes and so another key, but a hand-typed single-backslash \@, \~ or \&, which
  // no writer wrote, keeps its bytes and its key; version 8 kept that backslash, so the line was not found.
  const stale = { state: "checked", found: 0, notFound: [{ quote: typed, at: { first: 2, last: 2 }, state: "not-found" }] };
  await writeVersion(8, "quotes", { pdf: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))), note: hashOf(note(line)) }, stale);
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 1, notFound: [] });
});

it("serves no PDF result that version 9 stored before the page snapshot of an @online entry was judged by its page title", async () => {
  const online = "@online{song2023eeg, title = {Photonic}, date = {2024-02-07}, url = {https://www.who.int/news-room/fact-sheets/detail/photonic}}\n";
  await writePdf(["Photonic\n7 February 2024\nKey facts\nAround 50 million people worldwide have photonic."]);
  // Version 9 judged every PDF by its title and first author, so the snapshot of an @online entry that names no author had none to match.
  await writeVersion(9, "pdf", { entry: entryInput(online, parseLibrary(online).entries[0]), pdf: hashOf(await fs.readFile(path.join(root, "sources/papers/song2023eeg.pdf"))) }, { state: "no-author" });
  const checker = evidenceChecker(root, reader);
  await checker.read(online, papers, notes);
  await checker.settle();
  expect((await checker.read(online, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "same-paper" });
});

it("keys and stores the record part by its own version, so a raised EVIDENCE_VERSION keeps every record verdict", async () => {
  const sha = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
  expect(evidenceKey("record", { entry: "e" })).toBe(sha({ version: RECORD_VERSION, part: "record", inputs: [["entry", "e"]] }));
  expect(evidenceKey("pdf", { entry: "e", pdf: "a" })).toBe(sha({ version: EVIDENCE_VERSION, part: "pdf", inputs: [["entry", "e"], ["pdf", "a"]] }));
  expect(RECORD_VERSION).not.toBe(EVIDENCE_VERSION);
  const entry = parseLibrary(library).entries[0];
  await saveRecordEvidence(root, library, entry, { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" });
  const recordKey = evidenceKey("record", { entry: entryInput(library, entry) });
  const file = path.join(root, ".manuscript/research/evidence", `${recordKey}.json`);
  expect(JSON.parse(await fs.readFile(file, "utf8"))).toMatchObject({ version: RECORD_VERSION, part: "record" });
  await fs.writeFile(file, JSON.stringify({ version: EVIDENCE_VERSION, part: "record", value: { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" } }));
  expect(await evidenceStore(root).get("record", recordKey)).toBeNull();
});

it.each([1, 2, 3, 4])("serves no record verdict that an earlier head saved under version %i", async (version) => {
  const entry = parseLibrary(library).entries[0];
  const inputs = Object.entries({ entry: entryInput(library, entry) }).sort();
  const old = createHash("sha256").update(JSON.stringify({ version, part: "record", inputs })).digest("hex");
  const dir = path.join(root, ".manuscript/research/evidence");
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, `${old}.json`), JSON.stringify({ version, part: "record", value: { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" } }));
  const checker = evidenceChecker(root, reader);
  expect((await checker.read(library, papers, notes)).evidence.get(key)?.record).toEqual({ state: "not-checked" });
  const differs: SavedRecord = { state: "differs", source: "doi.org", readAt: "2026-11-28T10:00:00.000Z", fields: ["year"] };
  await saveRecordEvidence(root, library, entry, differs);
  expect((await checker.read(library, papers, notes)).evidence.get(key)?.record).toEqual(differs);
  await checker.settle();
});

it("shows a record only for the entry text check_source saw", async () => {
  const entry = parseLibrary(library).entries[0];
  await saveRecordEvidence(root, library, entry, { state: "differs", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z", fields: ["year"] });
  const checker = evidenceChecker(root, reader);
  expect((await settled(checker)).evidence.get(key)?.record).toEqual({ state: "differs", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z", fields: ["year"] });
  const edited = library.replace("year = {2023}", "year = {2022}");
  expect((await checker.read(edited, papers, notes)).evidence.get(key)?.record).toEqual({ state: "not-checked" });
  await checker.settle();
});

it("shows the record verdict check_source saved last, also to a checker that read the one before", async () => {
  const entry = parseLibrary(library).entries[0];
  const checker = evidenceChecker(root, reader);
  const matches: SavedRecord = { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" };
  await saveRecordEvidence(root, library, entry, matches);
  expect((await checker.read(library, papers, notes)).evidence.get(key)?.record).toEqual(matches);
  const differs: SavedRecord = { state: "differs", source: "doi.org", readAt: "2026-11-27T10:00:00.000Z", fields: ["year"] };
  await saveRecordEvidence(root, library, entry, differs);
  expect((await checker.read(library, papers, notes)).evidence.get(key)?.record).toEqual(differs);
  await checker.settle();
});

it("names a PDF behind a symbolic link or one the reader cannot read, without retrying it on every poll", async () => {
  const checker = evidenceChecker(root, () => refusal("The PDF is encrypted."));
  expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: "The PDF is encrypted." });
  await fs.rm(path.join(root, "sources/papers/song2023eeg.pdf"));
  const linked = path.join(root, "linked-paper.pdf");
  await fs.writeFile(linked, fixturePdf(PAPER_A_KEY));
  await fs.symlink(linked, path.join(root, "sources/papers/song2023eeg.pdf"));
  expect((await checker.read(library, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: "The PDF must be a regular file, never a symbolic link." });
});

it.each(["sources", "sources/papers"])("reads no PDF through a linked %s folder, not even for its hash", async (folder) => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "evidence-outside-"));
  try {
    await fs.cp(path.join(root, folder), outside, { recursive: true });
    await fs.rm(path.join(root, folder), { recursive: true });
    await fs.symlink(outside, path.join(root, folder));
    const reads = fileReads();
    const checker = evidenceChecker(root, reader);
    const linked = { state: "unreadable", reason: "The PDF path must not pass through a symbolic link." };
    expect((await checker.read(library, papers, notes)).evidence.get(key)?.pdf).toEqual(linked);
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual(linked);
    expect(reads(".pdf")).toEqual([]);
    expect(reader).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    await fs.rm(outside, { recursive: true, force: true });
  }
});

it.each(["notes", "notes/papers"])("reads no note through a linked %s folder", async (folder) => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "evidence-outside-"));
  try {
    await fs.cp(path.join(root, folder), outside, { recursive: true });
    await fs.rm(path.join(root, folder), { recursive: true });
    await fs.symlink(outside, path.join(root, folder));
    const target = path.join(outside, folder === "notes" ? "papers/song2023eeg.md" : "song2023eeg.md");
    await fs.writeFile(target, note('- "Outside words that are not in the paper at all" (p. 2).'));
    expect((await settled(evidenceChecker(root, reader))).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" },
      quotes: { state: "not-checked", lines: null, reason: "note", detail: "The note path must not pass through a symbolic link." } });
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
  }
});

it("says why a note that is a link, a folder or larger than 2 MB is not read, instead of no quotes", async () => {
  const file = path.join(root, "notes/papers/song2023eeg.md");
  const quotes = async () => (await settled(evidenceChecker(root, reader))).evidence.get(key)?.quotes;
  const refused = (detail: string) => ({ state: "not-checked", lines: null, reason: "note", detail });
  await fs.rename(file, path.join(root, "notes/elsewhere.md"));
  await fs.symlink(path.join(root, "notes/elsewhere.md"), file);
  expect(await quotes()).toEqual(refused("The note must be a regular file, never a symbolic link."));
  await fs.rm(file);
  await fs.mkdir(file);
  expect(await quotes()).toEqual(refused("The note must be a regular file, not a folder."));
  await fs.rmdir(file);
  await fs.writeFile(file, note(QUOTE));
  await fs.truncate(file, 2 * 1024 * 1024 + 1);
  expect(await quotes()).toEqual({ state: "not-checked", lines: null, reason: "note", detail: "The note is larger than 2 MB." });
});

it.each([
  ["note", "notes/papers/song2023eeg.md", "quotes", { state: "not-checked", lines: null, reason: "note", detail: "The note cannot be read." }],
  ["PDF", "sources/papers/song2023eeg.pdf", "pdf", { state: "unreadable", reason: "The PDF cannot be read." }],
] as const)("never waits on a pipe swapped in for the %s after its lstat, and names it on the next poll", async (what, rel, part, failed) => {
  const file = path.join(root, rel);
  const lstat = fs.lstat;
  let swapped = false;
  vi.spyOn(fs, "lstat").mockImplementation((async (...args: Parameters<typeof fs.lstat>) => {
    const stat = await lstat(...args);
    if (args[0] === file && !swapped) {
      swapped = true;
      await fs.rm(file);
      execFileSync("mkfifo", [file]);
    }
    return stat;
  }) as typeof fs.lstat);
  try {
    const checker = evidenceChecker(root, reader);
    const read = checker.read(library, papers, notes).then((result) => result.evidence.get(key)?.[part]);
    expect(await Promise.race([read, new Promise((resolve) => setTimeout(resolve, 2000, "waited on the pipe"))])).toEqual(failed);
    vi.restoreAllMocks();
    const kind = `The ${what} must be a regular file, not a pipe, socket or device.`;
    expect((await checker.read(library, papers, notes)).evidence.get(key)?.[part]).toEqual(part === "pdf" ? { state: "unreadable", reason: kind } : { ...failed, detail: kind });
  } finally {
    vi.restoreAllMocks();
    // A reader still blocked on the pipe opens once a writer does, so the worker can end.
    await fs.open(file, fs.constants.O_WRONLY | fs.constants.O_NONBLOCK).then((handle) => handle.close(), () => {});
  }
});

// Each swap passes one guard of the read: dev and ino catch (a), O_NOFOLLOW catches (b), and either one catches (c).
const SWAPS = {
  "another regular file is renamed over it": (file: string, other: string) => fs.rename(other, file),
  "the original is moved aside and a link to it is put there": async (file: string) => {
    await fs.rename(file, `${file}.aside`);
    await fs.symlink(`${file}.aside`, file);
  },
  "a link to another file is put there": async (file: string, other: string) => {
    await fs.rm(file);
    await fs.symlink(other, file);
  },
};
const OTHER = {
  note: note('- "Outside words that are not in the paper at all" (p. 2).\n- "More outside words that are not in it" (p. 2).'),
  PDF: `%PDF-fake\n${JSON.stringify(["Another paper", "Other words."])}`,
};

it.each((["note", "PDF"] as const).flatMap((what) => (Object.keys(SWAPS) as (keyof typeof SWAPS)[]).map((swap) => [what, swap] as const)))(
  "refuses the %s when %s after its lstat, and hashes and quotes none of the bytes then at the path", async (what, swap) => {
    const rel = what === "note" ? "notes/papers/song2023eeg.md" : "sources/papers/song2023eeg.pdf";
    const part = what === "note" ? "quotes" : "pdf";
    const file = path.join(root, rel);
    const other = path.join(root, `other${path.extname(rel)}`);
    await fs.writeFile(other, OTHER[what]);
    const lstat = fs.lstat;
    let swapped = false;
    vi.spyOn(fs, "lstat").mockImplementation((async (...args: Parameters<typeof fs.lstat>) => {
      const stat = await lstat(...args);
      if (args[0] === file && !swapped) {
        swapped = true;
        await SWAPS[swap](file, other);
      }
      return stat;
    }) as typeof fs.lstat);
    try {
      const checker = evidenceChecker(root, reader);
      const first = await checker.read(library, papers, notes);
      const reached = hashOf(await fs.readFile(file));
      const entryText = entryInput(library, parseLibrary(library).entries[0]);
      const hashed = (inputs: string[]) => [reached, evidenceKey("pdf", { entry: entryText, pdf: reached })].some((name) => inputs.join(" ").includes(name));
      const refused = (reason: string) => what === "note" ? { state: "not-checked", lines: null, reason: "note", detail: reason } : { state: "unreadable", reason };
      expect(first.evidence.get(key)?.[part]).toEqual(refused(`The ${what} cannot be read.`));
      expect(hashed(first.inputs)).toBe(false);
      vi.restoreAllMocks();
      const next = await checker.read(library, papers, notes);
      if (swap === "another regular file is renamed over it") expect(hashed(next.inputs)).toBe(true);
      else {
        expect(next.evidence.get(key)?.[part]).toEqual(refused(`The ${what} must be a regular file, never a symbolic link.`));
        expect(hashed(next.inputs)).toBe(false);
      }
    } finally {
      vi.restoreAllMocks();
    }
  });

it("names a PDF or a note that cannot be read, and still reads every other entry", async () => {
  const twoPapers = `${library}@article{other2021, title = {Another paper}, author = {Other, Ann}, year = {2021}}\n`;
  const both = { papers: new Set([...papers, "other2021.pdf"]), notes };
  await fs.copyFile(path.join(root, "sources/papers/song2023eeg.pdf"), path.join(root, "sources/papers/other2021.pdf"));
  const pdf = path.join(root, "sources/papers/song2023eeg.pdf");
  const notePath = path.join(root, "notes/papers/song2023eeg.md");
  const checker = evidenceChecker(root, reader);
  try {
    await fs.chmod(pdf, 0o000);
    const first = await checker.read(twoPapers, both.papers, both.notes);
    expect(first.evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: "The PDF cannot be read." });
    expect(first.evidence.get("other2021" as CiteKey)?.pdf).toEqual({ state: "not-checked" });
    await fs.chmod(pdf, 0o644);
    await fs.chmod(notePath, 0o000);
    await checker.read(twoPapers, both.papers, both.notes);
    await checker.settle();
    const second = await checker.read(twoPapers, both.papers, both.notes);
    expect(second.evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "not-checked", lines: null, reason: "note", detail: "The note cannot be read." } });
    expect(second.evidence.get("other2021" as CiteKey)?.pdf).toEqual({ state: "different-paper" });
  } finally {
    await fs.chmod(pdf, 0o644);
    await fs.chmod(notePath, 0o644);
  }
});

const RETRY_MS = 5 * 60_000;

it("tries a reader failure that may pass again after five minutes, and a stable refusal never", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const timedOut = "The jailed PDF reader exceeded its time limit.";
    let calls = 0;
    const flaky = vi.fn<PdfReader>(async (...args) => (++calls === 1 ? { state: "unreadable", path: "sources/papers/song2023eeg.pdf", reason: timedOut } : reader(...args)));
    const checker = evidenceChecker(root, flaky);
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: timedOut });
    await fs.utimes(path.join(root, "sources/papers/song2023eeg.pdf"), new Date(), new Date(Date.now() + 1000));
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: timedOut });
    expect(flaky).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + RETRY_MS);
    expect((await settled(checker)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [] } });
    expect(flaky).toHaveBeenCalledTimes(2);
    const encrypted = vi.fn<PdfReader>(() => refusal("The PDF is encrypted."));
    const stable = evidenceChecker(root, encrypted);
    await fs.rm(path.join(root, ".manuscript"), { recursive: true });
    expect((await settled(stable)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: "The PDF is encrypted." });
    vi.setSystemTime(Date.now() + 10 * RETRY_MS);
    expect((await settled(stable)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: "The PDF is encrypted." });
    expect(encrypted).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a size refusal of the bytes the poll hashed without asking the reader again", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    const small = rejectionText({ kind: "size", bytes: (await fs.stat(path.join(root, "sources/papers/song2023eeg.pdf"))).size });
    const sized = vi.fn<PdfReader>(() => refusal(small));
    const checker = evidenceChecker(root, sized);
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: small });
    vi.setSystemTime(Date.now() + 10 * RETRY_MS);
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: small });
    expect(sized).toHaveBeenCalledTimes(1);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps a stable refusal only for the bytes the reader refused, so a PDF replaced after the poll is read again", async () => {
  // An error page saved over the PDF after the poll hashed it, and the good bytes written back before the next poll.
  const page = "<html>Rate limited</html>".padEnd(2048);
  let calls = 0;
  const raced = vi.fn<PdfReader>(async (...args) => (++calls === 1 ? { state: "unreadable", path: "sources/papers/song2023eeg.pdf", reason: rejectionText({ kind: "not-pdf" }), sha256: hashOf(page) } : reader(...args)));
  const checker = evidenceChecker(root, raced);
  await checker.read(library, papers, notes);
  await checker.settle();
  expect((await settled(checker)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [] } });
  expect(raced).toHaveBeenCalledTimes(2);
  const gone = vi.fn<PdfReader>(async () => ({ state: "unreadable", path: "sources/papers/song2023eeg.pdf", reason: rejectionText({ kind: "not-file" }) }));
  const moved = evidenceChecker(root, gone);
  await fs.rm(path.join(root, ".manuscript"), { recursive: true });
  await moved.read(library, papers, notes);
  await moved.settle();
  expect((await moved.read(library, papers, notes)).evidence.get(key)?.pdf).toEqual({ state: "not-checked" });
  await moved.settle();
});

it("stores no result for bytes the reader read after the poll hashed others, and checks the PDF again on the next poll", async () => {
  // Another paper saved over the PDF after the poll hashed it, and the good bytes written back before the next poll.
  const other = ["A paper about something else\nA. Nobody", PAGES[1]];
  let calls = 0;
  const replaced = vi.fn<PdfReader>(async (...args) => {
    const read = await reader(...args);
    return ++calls === 1 && read.state === "read" ? { ...read, sha256: hashOf(`%PDF-fake\n${JSON.stringify(other)}`), text: { pages: other, pageCount: 2 } } : read;
  });
  const checker = evidenceChecker(root, replaced);
  await checker.read(library, papers, notes);
  await checker.settle();
  expect(await evidenceStore(root).keys()).toEqual(new Set());
  expect((await checker.read(library, papers, notes)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "not-checked" }, quotes: { state: "not-checked", lines: 1, reason: "pending" } });
  await checker.settle();
  expect((await checker.read(library, papers, notes)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [] } });
  expect(replaced).toHaveBeenCalledTimes(2);
});

it("shows a failed check as not checked with a fixed reason, keeps the part already saved, and tries again later", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  const rename = fs.rename.bind(fs);
  const failing = vi.spyOn(fs, "rename");
  try {
    failing.mockImplementationOnce(rename).mockRejectedValue(Object.assign(new Error(`EACCES: permission denied, rename '${root}/.manuscript/x'`), { code: "EACCES" }));
    const checker = evidenceChecker(root, reader);
    const first = await settled(checker);
    expect(first.evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "not-checked", lines: 1, reason: "failed" } });
    expect(JSON.stringify([...first.evidence])).not.toContain(root);
    failing.mockImplementation(rename);
    vi.setSystemTime(Date.now() + RETRY_MS);
    expect((await settled(checker)).evidence.get(key)?.quotes).toEqual({ state: "checked", found: 1, notFound: [] });
    const broken = evidenceChecker(root, async () => { throw new Error(`spawn ${root}/python3 ENOENT`); });
    await fs.rm(path.join(root, ".manuscript"), { recursive: true });
    const second = await settled(broken);
    expect(second.evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "not-checked", reason: "failed" }, quotes: { state: "not-checked", lines: 1, reason: "failed" } });
    expect(JSON.stringify([...second.evidence])).not.toContain(root);
  } finally {
    vi.restoreAllMocks();
    vi.useRealTimers();
  }
});

it.each([
  ["a corrupt file", (file: string) => fs.writeFile(file, "{")],
  ["a file of the wrong shape", (file: string) => fs.writeFile(file, JSON.stringify({ version: EVIDENCE_VERSION, part: "pdf", value: { state: "checked-by-hand" } }))],
  ["a folder", async (file: string) => { await fs.rm(file); await fs.mkdir(file); await fs.writeFile(path.join(file, "inside.txt"), "x"); }],
])("replaces %s at a result's key with the result", async (_name, damage) => {
  const done = { record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 1, notFound: [] } };
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)).toEqual(done);
  const dir = path.join(root, ".manuscript/research/evidence");
  const names = await fs.readdir(dir);
  expect(names).toHaveLength(2);
  for (const name of names) await damage(path.join(dir, name));
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)).toEqual(done);
  for (const name of names) expect((await fs.lstat(path.join(dir, name))).isFile()).toBe(true);
  expect((await evidenceChecker(root, reader).read(library, papers, notes)).evidence.get(key)).toEqual(done);
});

const STORE = "The workspace evidence folder is unavailable, so nothing was saved.";

it.each([".manuscript", ".manuscript/research", ".manuscript/research/evidence"])("reads and writes no result through a linked %s folder", async (folder) => {
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), "evidence-outside-"));
  try {
    await fs.mkdir(path.dirname(path.join(root, folder)), { recursive: true });
    await fs.symlink(outside, path.join(root, folder));
    const pdfKey = evidenceKey("pdf", { entry: "e", pdf: "a" });
    await expect(evidenceStore(root).put("pdf", pdfKey, { state: "same-paper" })).rejects.toThrow(STORE);
    const below = path.join(outside, path.relative(path.join(root, folder), path.join(root, ".manuscript/research/evidence")));
    await fs.mkdir(below, { recursive: true });
    await fs.writeFile(path.join(below, `${pdfKey}.json`), JSON.stringify({ version: EVIDENCE_VERSION, part: "pdf", value: { state: "same-paper" } }));
    expect(await evidenceStore(root).get("pdf", pdfKey)).toBeNull();
    const entry = parseLibrary(library).entries[0];
    await expect(saveRecordEvidence(root, library, entry, { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" })).rejects.toThrow(STORE);
    const checker = evidenceChecker(root, reader);
    expect((await settled(checker)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "not-checked", reason: "store" }, quotes: { state: "not-checked", lines: 1, reason: "store" } });
    expect(reader).not.toHaveBeenCalled();
    expect(await fs.readdir(below)).toEqual([`${pdfKey}.json`]);
  } finally {
    await fs.rm(outside, { recursive: true, force: true });
  }
});

it.each([".manuscript", ".manuscript/research", ".manuscript/research/evidence"])("shows not checked, and fails no read, when %s is a file", async (folder) => {
  await fs.mkdir(path.dirname(path.join(root, folder)), { recursive: true });
  await fs.writeFile(path.join(root, folder), "not a folder");
  const checker = evidenceChecker(root, reader);
  expect((await settled(checker)).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "not-checked", reason: "store" }, quotes: { state: "not-checked", lines: 1, reason: "store" } });
  await expect(evidenceStore(root).put("pdf", evidenceKey("pdf", { entry: "e", pdf: "a" }), { state: "same-paper" })).rejects.toThrow(STORE);
});

it("reads no result file larger than 1 MB", async () => {
  const store = evidenceStore(root);
  const pdfKey = evidenceKey("pdf", { entry: "e", pdf: "a" });
  await store.put("pdf", pdfKey, { state: "same-paper" });
  const file = path.join(root, ".manuscript/research/evidence", `${pdfKey}.json`);
  const body = JSON.stringify({ version: EVIDENCE_VERSION, part: "pdf", value: { state: "same-paper" } });
  await fs.writeFile(file, body.padEnd(1024 * 1024));
  expect(await store.get("pdf", pdfKey)).toEqual({ state: "same-paper" });
  await fs.writeFile(file, body.padEnd(1024 * 1024 + 1));
  expect(await store.get("pdf", pdfKey)).toBeNull();
});

it("reads no result from a key file that is a link or a folder, and replaces a link with the result", async () => {
  const store = evidenceStore(root);
  const pdfKey = evidenceKey("pdf", { entry: "e", pdf: "a" });
  await store.put("pdf", evidenceKey("pdf", { entry: "e", pdf: "b" }), { state: "different-paper" });
  const dir = path.join(root, ".manuscript/research/evidence");
  const outside = path.join(root, "outside.json");
  await fs.writeFile(outside, JSON.stringify({ version: EVIDENCE_VERSION, part: "pdf", value: { state: "same-paper" } }));
  await fs.symlink(outside, path.join(dir, `${pdfKey}.json`));
  expect(await store.get("pdf", pdfKey)).toBeNull();
  expect(await store.keys()).toEqual(new Set([evidenceKey("pdf", { entry: "e", pdf: "b" })]));
  await store.put("pdf", pdfKey, { state: "doubtful", reasons: ["r"] });
  expect(await store.get("pdf", pdfKey)).toEqual({ state: "doubtful", reasons: ["r"] });
  expect(JSON.parse(await fs.readFile(outside, "utf8")).value).toEqual({ state: "same-paper" });
  const folderKey = evidenceKey("pdf", { entry: "e", pdf: "c" });
  await fs.mkdir(path.join(dir, `${folderKey}.json`));
  expect(await store.get("pdf", folderKey)).toBeNull();
  expect((await store.keys())?.has(folderKey)).toBe(false);
});

it.each(["fresh folders", "one key", "a folder at the key"])("lets saves that race onto %s all resolve, and keeps one written value", async (start) => {
  const dir = path.join(root, ".manuscript/research/evidence");
  const values = [{ state: "same-paper" }, { state: "different-paper" }, { state: "no-text" }] as const;
  for (let round = 0; round < 40; round++) {
    const pdfKey = evidenceKey("pdf", { entry: "e", pdf: String(round) });
    const target = path.join(dir, `${pdfKey}.json`);
    await fs.rm(path.join(root, ".manuscript"), { recursive: true, force: true });
    if (start === "one key") await evidenceStore(root).put("pdf", pdfKey, { state: "doubtful", reasons: ["r"] });
    if (start === "a folder at the key") {
      await fs.mkdir(target, { recursive: true });
      for (const name of ["a", "b", "c"]) await fs.writeFile(path.join(target, name), "x");
    }
    const saves = await Promise.allSettled(values.map((value) => evidenceStore(root).put("pdf", pdfKey, value)));
    expect(saves.filter((save) => save.status === "rejected")).toEqual([]);
    expect(values).toContainEqual(await evidenceStore(root).get("pdf", pdfKey));
    expect((await fs.readdir(dir)).filter((name) => name.endsWith(".tmp"))).toEqual([]);
  }
});

it("keeps the record verdict saved before when a later save cannot rename its file into place", async () => {
  const entry = parseLibrary(library).entries[0];
  const matches: SavedRecord = { state: "matches", source: "doi.org", readAt: "2026-11-26T10:00:00.000Z" };
  await saveRecordEvidence(root, library, entry, matches);
  const rename = vi.spyOn(fs, "rename").mockRejectedValue(Object.assign(new Error("EACCES: permission denied, rename"), { code: "EACCES" }));
  try {
    await expect(saveRecordEvidence(root, library, entry, { state: "differs", source: "doi.org", readAt: "2026-11-28T10:00:00.000Z", fields: ["year"] })).rejects.toThrow("EACCES");
    expect(rename).toHaveBeenCalledTimes(3);
  } finally {
    vi.restoreAllMocks();
  }
  expect(await storedRecordEvidence(root, library, entry)).toEqual(matches);
  expect((await fs.readdir(path.join(root, ".manuscript/research/evidence"))).filter((name) => name.endsWith(".tmp"))).toEqual([]);
});

it("saves no result larger than a read takes, so the check of a vast note shows as failed and not as pending for good", async () => {
  const quotesKey = evidenceKey("quotes", { pdf: "a", note: "b" });
  const miss = { quote: "x".repeat(1000), at: { first: 2, last: 2 }, state: "not-found" } as const;
  await expect(evidenceStore(root).put("quotes", quotesKey, { state: "checked", found: 0, notFound: Array.from({ length: 1100 }, () => miss) })).rejects.toThrow("larger than 1 MB");
  const accented = { state: "checked", found: 0, notFound: Array.from({ length: 600 }, () => ({ ...miss, quote: "é".repeat(1000) })) } as const;
  const text = JSON.stringify({ version: EVIDENCE_VERSION, part: "quotes", value: accented });
  expect([text.length < 1024 * 1024, Buffer.byteLength(text) > 1024 * 1024]).toEqual([true, true]);
  await expect(evidenceStore(root).put("quotes", quotesKey, accented)).rejects.toThrow("larger than 1 MB");
  const head = JSON.stringify({ version: EVIDENCE_VERSION, part: "quotes", value: { state: "checked", found: 0, notFound: [{ ...miss, quote: "" }] } });
  const over = { state: "checked" as const, found: 0, notFound: [{ ...miss, quote: "x".repeat(1024 * 1024 - Buffer.byteLength(head) + 1) }] };
  await expect(evidenceStore(root).put("quotes", quotesKey, over)).rejects.toThrow("larger than 1 MB");
  expect(await evidenceStore(root).keys()).toEqual(new Set());
  await expect(fs.lstat(path.join(root, ".manuscript"))).rejects.toMatchObject({ code: "ENOENT" });
  const exact = { ...over, notFound: [{ ...miss, quote: "x".repeat(1024 * 1024 - Buffer.byteLength(head)) }] };
  await evidenceStore(root).put("quotes", quotesKey, exact);
  expect((await fs.stat(path.join(root, ".manuscript/research/evidence", `${quotesKey}.json`))).size).toBe(1024 * 1024);
  expect(await evidenceStore(root).get("quotes", quotesKey)).toEqual(exact);
  await writeNote(`- "${"Words that are not in this paper. ".repeat(32_000)}" (p. 2).`);
  expect((await settled(evidenceChecker(root, reader))).evidence.get(key)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "not-checked", lines: 1, reason: "failed" } });
});

it("names a PDF that is a folder or larger than 100 MB as unreadable without reading it", async () => {
  const reads = fileReads();
  try {
    const file = path.join(root, "sources/papers/song2023eeg.pdf");
    await fs.rm(file);
    await fs.mkdir(file);
    const checker = evidenceChecker(root, reader);
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: "The PDF must be a regular file, not a folder." });
    await fs.rmdir(file);
    await fs.writeFile(file, "");
    await fs.truncate(file, 100 * 1024 * 1024 + 1);
    expect((await settled(checker)).evidence.get(key)?.pdf).toEqual({ state: "unreadable", reason: `PDF size ${100 * 1024 * 1024 + 1} bytes is outside 1 KB to 100 MB.` });
    expect(reads(".pdf")).toEqual([]);
    expect(reader).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
  }
});

onMac("checks the four quotes in the fixture notes on their stated pages through the real jail", async () => {
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const name of [PAPER_A_KEY, PAPER_B_KEY]) {
    await fs.writeFile(path.join(root, `sources/papers/${name}.pdf`), fixturePdf(name));
    await fs.writeFile(path.join(root, `notes/papers/${name}.md`), FIXTURE_NOTES[name]);
  }
  const both = { papers: new Set([`${PAPER_A_KEY}.pdf`, `${PAPER_B_KEY}.pdf`]), notes: new Set([`${PAPER_A_KEY}.md`, `${PAPER_B_KEY}.md`]) };
  const checker = evidenceChecker(root);
  await checker.read(FIXTURE_LIBRARY_BIB, both.papers, both.notes);
  await checker.settle();
  const { evidence } = await checker.read(FIXTURE_LIBRARY_BIB, both.papers, both.notes);
  for (const name of [PAPER_A_KEY, PAPER_B_KEY] as CiteKey[]) {
    expect(evidence.get(name)).toEqual({ record: { state: "not-checked" }, pdf: { state: "same-paper" }, quotes: { state: "checked", found: 2, notFound: [] } });
  }
}, 120_000);
