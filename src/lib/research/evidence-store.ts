import { createHash, randomUUID } from "node:crypto";
import type { Stats } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { asStorage, WorkspaceUnavailable, type StorageInput } from "@/lib/workspace";
import { parseLibrary, type LibraryEntry } from "@/lib/bibliography/library";
import type { CiteKey, EntryEvidence, PdfEvidence, QuoteEvidence, RecordEvidence } from "@/lib/bibliography/types";
import { entryEvidence, entryInput, evidenceKey, partVersion, pdfEvidence, quoteEvidence, quoteLineCount, type EvidencePart } from "./evidence";
import { readSavedPdf, rejectionText, type SavedPdf } from "./pdf";

const range = z.object({ first: z.number().int().positive(), last: z.number().int().positive() });
const fields = z.enum(["type", "title", "authors", "year", "host", "container", "volume", "issue", "firstPage"]);
const source = z.enum(["doi.org", "page"]);
const schemas = {
  record: z.discriminatedUnion("state", [
    z.object({ state: z.literal("matches"), source, readAt: z.string() }),
    z.object({ state: z.literal("differs"), source, readAt: z.string(), fields: z.array(fields) }),
  ]),
  pdf: z.discriminatedUnion("state", [
    z.object({ state: z.literal("same-paper") }),
    z.object({ state: z.literal("doubtful"), reasons: z.array(z.string()) }),
    z.object({ state: z.literal("different-paper") }),
    z.object({ state: z.literal("no-author") }),
    z.object({ state: z.literal("no-text") }),
  ]),
  quotes: z.discriminatedUnion("state", [
    z.object({ state: z.literal("none") }),
    z.object({ state: z.literal("checked"), found: z.number().int().min(0), notFound: z.array(z.object({
      quote: z.string(), at: range, state: z.enum(["not-found", "other-page", "too-short", "too-long"]), foundAt: range.optional(),
    })) }),
  ]),
} satisfies Record<EvidencePart, z.ZodType>;
type Stored = { [P in EvidencePart]: z.infer<(typeof schemas)[P]> };

const KEY = /^[\da-f]{64}$/;
const RESULT = /^[\da-f]{64}\.json$/;
const MAX_RESULT_BYTES = 1024 * 1024;
// A rename can meet a folder at the key, and meet it again while a racing save still removes it; any other error repeats and is thrown after the last try.
const RENAME_TRIES = 3;
const stampOf = (stat: { dev: number; ino: number; size: number; mtimeMs: number; ctimeMs: number }) => `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeMs}:${stat.ctimeMs}`;
const exists = (error: NodeJS.ErrnoException) => { if (error.code !== "EEXIST") throw error; };
const STORE_UNAVAILABLE = "The workspace evidence folder is unavailable, so nothing was saved.";

/**
 * A keyed store of evidence results in the workspace evidence folder, one JSON file per key. A key is the hash of
 * a result's inputs and its part's version, so a PDF or quote file never goes stale: a changed input reads another key.
 */
export function evidenceStore(input: StorageInput) {
  const { state } = asStorage(input);
  const dir = state.dir("research/evidence");
  const file = (key: string) => path.join(dir, `${key}.json`);
  /** A link or a non-folder at any level makes the store unavailable, so no result is read or written through it. */
  async function folders(create: boolean): Promise<"plain" | "missing" | "unavailable"> {
    await state.ensure("read");
    try {
      for (const current of [state.base, path.dirname(dir), dir]) {
        let stat = await fs.lstat(current).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
        if (!stat && !create) return "missing";
        if (!stat) {
          await (current === state.base ? state.ensure() : fs.mkdir(current, { mode: 0o700 }).catch(exists));
          stat = await fs.lstat(current);
        }
        if (stat.isSymbolicLink() || !stat.isDirectory()) return "unavailable";
      }
      if (create) await state.ensure();
      return "plain";
    } catch (error) { if (error instanceof WorkspaceUnavailable) throw error; return "unavailable"; }
  }
  /** The value with the stamp of the file it came from; put renames a new file into place, so each put changes the stamp. */
  async function read<P extends EvidencePart>(part: P, key: string): Promise<{ value: Stored[P]; stamp: string } | null> {
    if (!KEY.test(key) || await folders(false) !== "plain") return null;
    let raw: unknown;
    let stamp: string;
    try {
      const handle = await fs.open(file(key), fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > MAX_RESULT_BYTES) return null;
        stamp = stampOf(stat);
        raw = JSON.parse(await handle.readFile("utf8"));
      } finally { await handle.close(); }
    } catch { return null; }
    const head = z.object({ version: z.literal(partVersion(part)), part: z.literal(part), value: z.unknown() }).safeParse(raw);
    const value = head.success ? schemas[part].safeParse(head.data.value) : null;
    return value?.success ? { value: value.data as Stored[P], stamp } : null;
  }
  return {
    async keys(): Promise<Set<string> | null> {
      const state = await folders(false);
      if (state !== "plain") return state === "missing" ? new Set() : null;
      try { return new Set((await fs.readdir(dir, { withFileTypes: true })).filter((item) => item.isFile() && RESULT.test(item.name)).map((item) => item.name.slice(0, 64))); }
      catch { return null; }
    },
    read,
    async get<P extends EvidencePart>(part: P, key: string): Promise<Stored[P] | null> {
      return (await read(part, key))?.value ?? null;
    },
    async stamp(key: string): Promise<string | null> {
      if (!KEY.test(key) || await folders(false) !== "plain") return null;
      try { return stampOf(await fs.lstat(file(key))); }
      catch { return null; }
    },
    async put<P extends EvidencePart>(part: P, key: string, value: Stored[P]): Promise<void> {
      if (!KEY.test(key)) throw new Error("An evidence key is a SHA-256 hex digest.");
      const text = JSON.stringify({ version: partVersion(part), part, value: schemas[part].parse(value) });
      // read refuses such a file, so a saved one would leave its part pending and checked again on every poll.
      if (Buffer.byteLength(text) > MAX_RESULT_BYTES) throw new Error("The evidence result is larger than 1 MB, so it was not saved.");
      if (await folders(true) !== "plain") throw new Error(STORE_UNAVAILABLE);
      const temp = path.join(dir, `.${randomUUID()}.tmp`);
      try {
        await fs.writeFile(temp, text, { flag: "wx", mode: 0o600 });
        // A folder at the key cannot be renamed over, and another save may be removing it or renaming its file in now.
        // A file at the key stays, so a save that cannot rename keeps the result saved before.
        for (let attempt = 1; ; attempt++) {
          try { await fs.rename(temp, file(key)); break; }
          catch (error) {
            if (attempt === RENAME_TRIES) throw error;
            const stat = await fs.lstat(file(key)).catch(() => null);
            if (stat?.isDirectory()) await fs.rm(file(key), { recursive: true, force: true }).catch(() => {});
          }
        }
      } finally { await fs.rm(temp, { force: true }); }
    },
  };
}

const recordKeyOf = (library: string, entry: LibraryEntry) => evidenceKey("record", { entry: entryInput(library, entry) });

/** check_source fetched the record: keep its verdict under the entry's hash, so the References row can show it. */
export async function saveRecordEvidence(input: StorageInput, library: string, entry: LibraryEntry, evidence: Exclude<RecordEvidence, { state: "not-checked" }>): Promise<void> {
  await evidenceStore(input).put("record", recordKeyOf(library, entry), evidence);
}

export async function storedRecordEvidence(input: StorageInput, library: string, entry: LibraryEntry): Promise<RecordEvidence> {
  return await evidenceStore(input).get("record", recordKeyOf(library, entry)) ?? { state: "not-checked" };
}

export type PdfReader = (key: string, root: string) => Promise<SavedPdf>;

export interface EvidenceRead {
  evidence: Map<CiteKey, EntryEvidence>;
  /** One line per entry naming every input key, for the bibliography revision. */
  inputs: string[];
}

const MAX_NOTE_BYTES = 2 * 1024 * 1024;
const MAX_PDF_BYTES = 100 * 1024 * 1024;
const PAGE_CACHE = 8;
const HIT_CACHE = 4000;
const RETRY_MS = 5 * 60_000;
const STABLE = new Set((["not-file", "not-pdf", "truncated", "encrypted"] as const).map((kind) => rejectionText({ kind })));

type Refusal = "link" | "folder" | "special" | "hard-link";
const refusalText = (what: "PDF" | "note", kind: Refusal) => ({
  link: `The ${what} must be a regular file, never a symbolic link.`,
  folder: `The ${what} must be a regular file, not a folder.`,
  special: `The ${what} must be a regular file, not a pipe, socket or device.`,
  "hard-link": `The ${what} has more than one name on disk (a hard link), so its bytes may belong to another file.`,
})[kind];
const refusalOf = (stat: Stats, oneName: boolean): Refusal | null => stat.isSymbolicLink() ? "link" : stat.isDirectory() ? "folder"
  : !stat.isFile() ? "special" : oneName && stat.nlink > 1 ? "hard-link" : null;

/**
 * The lstat of a regular file, and its bytes read through a handle that follows no link and never waits on a pipe. A
 * file swapped in after the lstat fails the read, so the next poll names it.
 */
async function regularFile(file: string, oneName: boolean): Promise<{ stat: Stats; bytes(): Promise<Buffer> } | { refused: Refusal } | null> {
  const stat = await fs.lstat(file).catch((error: NodeJS.ErrnoException) => { if (error.code === "ENOENT") return null; throw error; });
  if (!stat) return null;
  const refused = refusalOf(stat, oneName);
  if (refused) return { refused };
  return { stat, async bytes() {
    const handle = await fs.open(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
    try {
      const opened = await handle.stat();
      if (refusalOf(opened, oneName) || opened.dev !== stat.dev || opened.ino !== stat.ino) throw new Error("The file changed while it was opened.");
      return await handle.readFile();
    } finally { await handle.close(); }
  } };
}

/** A refusal that stays true for the same bytes; any other failure, such as a time-out or a missing reader, may pass later. */
const stableRefusal = (reason: string, bytes: number) => STABLE.has(reason) || reason === rejectionText({ kind: "size", bytes });

type Note = { stamp: string; text: string; sha256: string; lines: number };

/** A reader refusal shows as unreadable; a null reason is a check that could not finish, shown as not checked. */
type Failure = { until: number; reason: string | null };

/**
 * Derives each entry's evidence from the cache and queues what is missing. The jail runs one PDF at a time in the
 * background, never inside a read, so a poll stays fast and shows "not checked" until the result is stored.
 */
export function evidenceChecker(input: StorageInput, readPdf: PdfReader = (key, repo) => readSavedPdf(key, { root: repo })) {
  const storage = asStorage(input);
  const { root } = storage;
  const store = evidenceStore(storage);
  const hits = new Map<string, unknown>();
  const records = new Map<string, { stamp: string; value: RecordEvidence }>();
  const failures = new Map<string, Failure>();
  const digests = new Map<string, { stamp: string; sha256: string }>();
  const noteTexts = new Map<string, Note>();
  const pages = new Map<string, readonly string[]>();
  const queued = new Set<string>();
  let queue: Promise<void> = Promise.resolve();

  /** The PDF and quote parts never change under a key, but check_source rewrites the record part of an entry it checks again. */
  async function cached<P extends "pdf" | "quotes">(part: P, key: string, present: Set<string>): Promise<Stored[P] | null> {
    if (hits.has(key)) return hits.get(key) as Stored[P];
    if (!present.has(key)) return null;
    const value = await store.get(part, key);
    if (value !== null) {
      hits.set(key, value);
      if (hits.size > HIT_CACHE) hits.delete(hits.keys().next().value!);
    }
    return value;
  }

  async function recorded(key: string, present: Set<string>): Promise<RecordEvidence> {
    if (!present.has(key)) return { state: "not-checked" };
    const known = records.get(key);
    if (known && known.stamp === await store.stamp(key)) return known.value;
    const read = await store.read("record", key);
    records.delete(key);
    if (!read) return { state: "not-checked" };
    records.set(key, read);
    if (records.size > HIT_CACHE) records.delete(records.keys().next().value!);
    return read.value;
  }

  /** The folders on the way to a file, each refused as a symbolic link as main's paper route refuses it. */
  async function folders(rel: string): Promise<"plain" | "linked" | "missing"> {
    let current = root;
    for (const part of rel.split("/").slice(0, -1)) {
      current = path.join(current, part);
      let stat;
      try { stat = await fs.lstat(current); }
      catch (error) { if (["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code ?? "")) return "missing"; throw error; }
      if (stat.isSymbolicLink()) return "linked";
      if (!stat.isDirectory()) return "missing";
    }
    return "plain";
  }

  /** The PDF's SHA-256, read again only when its size, times or inode change. */
  async function pdfDigest(rel: string): Promise<{ sha256: string; bytes: number } | { unreadable: string } | null> {
    try {
      const way = await folders(rel);
      if (way === "missing") return null;
      if (way === "linked") return { unreadable: "The PDF path must not pass through a symbolic link." };
      const found = await regularFile(path.join(root, rel), true);
      if (!found) return null;
      if ("refused" in found) return { unreadable: refusalText("PDF", found.refused) };
      const { stat } = found;
      if (stat.size > MAX_PDF_BYTES) return { unreadable: `PDF size ${stat.size} bytes is outside 1 KB to 100 MB.` };
      const stamp = stampOf(stat);
      const known = digests.get(rel);
      if (known?.stamp === stamp) return { sha256: known.sha256, bytes: stat.size };
      const sha256 = createHash("sha256").update(await found.bytes()).digest("hex");
      digests.set(rel, { stamp, sha256 });
      return { sha256, bytes: stat.size };
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { unreadable: "The PDF cannot be read." };
    }
  }

  async function note(rel: string): Promise<Note | { refused: string } | null> {
    try {
      const way = await folders(rel);
      if (way === "missing") return null;
      if (way === "linked") return { refused: "The note path must not pass through a symbolic link." };
      const found = await regularFile(path.join(root, rel), false);
      if (!found) return null;
      if ("refused" in found) return { refused: refusalText("note", found.refused) };
      if (found.stat.size > MAX_NOTE_BYTES) return { refused: "The note is larger than 2 MB." };
      const stamp = stampOf(found.stat);
      const known = noteTexts.get(rel);
      if (known?.stamp === stamp) return known;
      const text = (await found.bytes()).toString("utf8");
      const read = { stamp, text, sha256: createHash("sha256").update(text).digest("hex"), lines: quoteLineCount(text) };
      noteTexts.set(rel, read);
      return read;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ENOENT" ? null : { refused: "The note cannot be read." };
    }
  }

  function fail(key: string, failure: Failure) {
    failures.delete(key);
    failures.set(key, failure);
    if (failures.size > HIT_CACHE) failures.delete(failures.keys().next().value!);
  }

  function failure(key: string): Failure | undefined {
    const known = failures.get(key);
    if (known && known.until <= Date.now()) failures.delete(key);
    else return known;
  }

  async function readPages(key: CiteKey, sha256: string, pdfKey: string, bytes: number): Promise<readonly string[] | null> {
    const known = pages.get(sha256);
    if (known) return known;
    const read = await readPdf(key, root);
    if (read.state === "unreadable") {
      const stable = stableRefusal(read.reason, bytes);
      // A stable refusal of other bytes than the poll hashed says nothing about these, so the next poll checks again.
      if (!stable || read.sha256 === sha256) fail(pdfKey, { until: stable ? Infinity : Date.now() + RETRY_MS, reason: read.reason });
      return null;
    }
    // A PDF replaced since the poll read its hash is checked again under its new hash on the next poll.
    if (read.state !== "read" || read.sha256 !== sha256) return null;
    pages.set(sha256, read.text.pages);
    if (pages.size > PAGE_CACHE) pages.delete(pages.keys().next().value!);
    return read.text.pages;
  }

  function enqueue(job: { key: CiteKey; entry: LibraryEntry; sha256: string; bytes: number; pdfKey: string; quoteKey: string | null; note: string | null }) {
    const id = `${job.pdfKey}:${job.quoteKey ?? ""}`;
    if (queued.has(id)) return;
    queued.add(id);
    queue = queue.then(async () => {
      let failed = job.pdfKey;
      try {
        const text = await readPages(job.key, job.sha256, job.pdfKey, job.bytes);
        if (!text) return;
        // A result file that is corrupt, of another shape or not a file reads as null, so it is written again.
        if (await store.get("pdf", job.pdfKey) === null) await store.put("pdf", job.pdfKey, pdfEvidence(text, job.entry));
        if (!job.quoteKey || job.note === null || await store.get("quotes", job.quoteKey) !== null) return;
        failed = job.quoteKey;
        await store.put("quotes", job.quoteKey, quoteEvidence(text, job.note, job.key));
      } catch {
        fail(failed, { until: Date.now() + RETRY_MS, reason: null });
      }
    }).finally(() => { queued.delete(id); });
  }

  /** `papers` and `notes` name every entry of their folders, of any type, so a link, a folder or a pipe at a key's path gets its reason. */
  async function read(library: string | null, papers: Set<string>, notes: Set<string>): Promise<EvidenceRead> {
    const evidence = new Map<CiteKey, EntryEvidence>();
    const inputs: string[] = [];
    if (library === null) return { evidence, inputs };
    const present = await store.keys();
    const seen = new Set<string>();
    const noted = new Set<string>();
    for (const entry of parseLibrary(library).entries) {
      if (seen.has(entry.key)) continue;
      seen.add(entry.key);
      const entryText = entryInput(library, entry);
      const recordKey = evidenceKey("record", { entry: entryText });
      const record = present ? await recorded(recordKey, present) : { state: "not-checked" } as const;
      const digest = papers.has(`${entry.key}.pdf`) ? await pdfDigest(`sources/papers/${entry.key}.pdf`) : null;
      const noteRel = `notes/papers/${entry.key}.md`;
      if (notes.has(`${entry.key}.md`)) noted.add(noteRel);
      const read = noted.has(noteRel) ? await note(noteRel) : null;
      const text = read && "text" in read ? read : null;
      const lines = text?.lines ?? 0;
      let pdf: PdfEvidence = { state: "none" };
      let quotes: QuoteEvidence | null = read === null ? null : "refused" in read ? { state: "not-checked", lines: null, reason: "note", detail: read.refused } : { state: "none" };
      let pdfKey = "";
      let quoteKey = "";
      if (digest && "unreadable" in digest) pdf = { state: "unreadable", reason: digest.unreadable };
      else if (digest) {
        pdfKey = evidenceKey("pdf", { entry: entryText, pdf: digest.sha256 });
        quoteKey = text?.lines ? evidenceKey("quotes", { pdf: digest.sha256, note: text.sha256 }) : "";
        if (!present) pdf = { state: "not-checked", reason: "store" };
        else {
          const failedPdf = failure(pdfKey);
          pdf = !failedPdf ? await cached("pdf", pdfKey, present) ?? { state: "not-checked" }
            : failedPdf.reason === null ? { state: "not-checked", reason: "failed" } : { state: "unreadable", reason: failedPdf.reason };
          const pending = pdf.state === "not-checked" && !pdf.reason;
          if (quoteKey && (pending || pdf.state === "same-paper" || pdf.state === "doubtful")) {
            quotes = failure(quoteKey) ? { state: "not-checked", lines, reason: "failed" } : await cached("quotes", quoteKey, present) ?? { state: "not-checked", lines, reason: "pending" };
          }
          const missing = pending || quotes?.state === "not-checked" && quotes.reason === "pending";
          if (missing) enqueue({ key: entry.key, entry, sha256: digest.sha256, bytes: digest.bytes, pdfKey, quoteKey: quoteKey || null, note: text?.text ?? null });
        }
      }
      inputs.push(`${entry.key} ${recordKey} ${pdfKey} ${quoteKey} ${text?.sha256 ?? ""}`);
      const joined = entryEvidence({ record, pdf, quotes, quoteLines: lines });
      if (joined) evidence.set(entry.key, joined);
    }
    for (const rel of noteTexts.keys()) if (!noted.has(rel)) noteTexts.delete(rel);
    return { evidence, inputs };
  }

  return { read, settle: () => queue };
}
