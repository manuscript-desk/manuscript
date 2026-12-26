import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { z } from "zod";
import { writeTarget } from "@/lib/write-target";
import { lockHolds, serializeWrites } from "@/lib/lock";
import { entryDoi, type LibraryEntry } from "@/lib/bibliography/library";
import { LIBRARY_NOT_CONFIGURED, type DownloadOptions, type DownloadResult, type LibraryOptions } from "@/lib/browser/engine";
import { libraryProxyConfigured, webAllowed, webHosts } from "@/lib/net/host-policy";
import { BrowserRefusal } from "../browser/refusal";
import { adoptedSigner } from "../browser/signer-client";
import { writableTmpDir } from "../tmp-dir";
import { pdfIdentity, recordForPdf, recordHasAuthor, type IdentityRule, type PdfIdentity, type PdfRecord } from "./check";
import { extractPdfText, extractReadingPages, PdfJailError, pdfProcessEnv, type PdfPageText } from "./pdf-jail";
import { resolveReadPaperFile } from "./read-paper-path";
import { refText, type SourceRef } from "./refs";

const validated = Symbol("ValidatedPdf");
export type PdfFlag = "active-content" | "embedded-file" | "identity-doubtful";
export interface ValidatedPdf {
  readonly [validated]: true;
  readonly file: string;
  readonly sha256: string;
  readonly identity: Extract<PdfIdentity, { state: "same-paper" | "doubtful" }>;
  readonly flags: readonly PdfFlag[];
}

export type PdfRejection =
  | { kind: "size"; bytes: number }
  | { kind: "not-file" | "not-pdf" | "truncated" | "encrypted" | "changed" | "unreadable" | "too-large" | "timed-out" | "jail-refused" | "not-installed" | "record-has-no-author" | "stopped" }
  | { kind: "different-paper"; printedDoi: string | null };

export type PdfOutcome =
  | { status: "saved" | "doubtful"; path: string; via: PdfRung["id"]; identity: ValidatedPdf["identity"]; flags: ValidatedPdf["flags"] }
  | { status: "present"; path: string; identity: ValidatedPdf["identity"]; flags: ValidatedPdf["flags"] }
  | { status: "none"; reason: string }
  | { status: "refused"; reason: string };

const NO_COPY = "No open copy found.";
const STOPPED = "The agent run is no longer working.";
export const DOWNLOAD_STOPPED = "The PDF download timed out or was stopped.";
export const DOWNLOAD_FAILED = "The PDF download failed.";
export const PDF_FAILED = "The PDF step failed.";
export const PAGE_FAILED = "The page snapshot failed.";
export const LOOKUP_STOPPED = "The open-copy lookup timed out or was stopped.";
export const LOOKUP_FAILED = "The open-copy lookup failed.";
export const COPY_FAILED = "The open-copy download failed.";
export const LANDING_STOPPED = "The landing-page lookup timed out or was stopped.";
export const LANDING_FAILED = "The landing-page lookup failed.";
export const LIBRARY_FAILED = "The library download failed.";

class PdfRefusal extends Error {}

function sha256(bytes: Uint8Array): string { return createHash("sha256").update(bytes).digest("hex"); }
const MAX_BYTES = 100 * 1024 * 1024;

async function freshQuarantine(options: { root: string; quarantineRoot?: string }, prefix: string): Promise<string> {
  const base = await fs.realpath(options.quarantineRoot ?? adoptedSigner()?.quarantineBase ?? (await writableTmpDir()));
  const relative = path.relative(await fs.realpath(options.root), base);
  if (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)) throw new PdfRefusal("PDF quarantine must be outside the repository.");
  await sweepStale(base);
  const folder = await fs.mkdtemp(path.join(base, prefix));
  await fs.writeFile(path.join(folder, OWNER), `${process.pid}\n`, { flag: "wx", mode: 0o600 });
  return folder;
}

const OWNER = ".manuscript-owner";
const OWNED = /^manuscript-pdf-(?:text-|check-)?[A-Za-z0-9]{6}$/;
const swept = new Set<string>();

const alive = (pid: number) => {
  try { process.kill(pid, 0); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code === "EPERM"; }
};

// A server that died mid-call leaves its quarantine behind; only a folder this app made, by exact name and owner marker, whose owner process is gone, is removed.
async function sweepStale(base: string): Promise<void> {
  if (swept.has(base)) return;
  swept.add(base);
  for (const name of await fs.readdir(base).catch(() => [] as string[])) {
    if (!OWNED.test(name)) continue;
    const folder = path.join(base, name);
    try {
      const stat = await fs.lstat(folder);
      if (!stat.isDirectory() || stat.uid !== process.getuid?.()) continue;
      const marker = await fs.lstat(path.join(folder, OWNER));
      if (!marker.isFile() || marker.uid !== stat.uid) continue;
      const pid = Number((await fs.readFile(path.join(folder, OWNER), "utf8")).trim());
      if (!Number.isInteger(pid) || pid <= 0 || alive(pid)) continue;
      await fs.rm(folder, { recursive: true, force: true });
    } catch { continue; }
  }
}

type PdfReadOptions = { root: string; signal?: AbortSignal; quarantineRoot?: string };
type ReadPdf<T> = { ok: true; sha256: string; text: T } | { ok: false; reason: PdfRejection };

async function readPdf<T>(file: string, options: PdfReadOptions, extract: (root: string, file: string, output: string, signal?: AbortSignal) => Promise<T>): Promise<ReadPdf<T>> {
  let output: string | undefined;
  try {
    options.signal?.throwIfAborted();
    const stat = await fs.lstat(file);
    if (!stat.isFile()) return { ok: false, reason: { kind: "not-file" } };
    if (stat.size < 1024 || stat.size > MAX_BYTES) return { ok: false, reason: { kind: "size", bytes: stat.size } };
    const bytes = await fs.readFile(file);
    if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-"))) return { ok: false, reason: { kind: "not-pdf" } };
    if (!bytes.subarray(-1024).includes(Buffer.from("%%EOF"))) return { ok: false, reason: { kind: "truncated" } };
    const digest = sha256(bytes);
    output = await freshQuarantine(options, "manuscript-pdf-text-");
    const text = await extract(options.root, file, output, options.signal);
    if (sha256(await fs.readFile(file)) !== digest) return { ok: false, reason: { kind: "changed" } };
    return { ok: true, sha256: digest, text };
  } catch (error) {
    if (options.signal?.aborted) return { ok: false, reason: { kind: "stopped" } };
    const failure = error instanceof PdfJailError ? error.failure : "refused";
    return { ok: false, reason: { kind: failure === "refused" ? "jail-refused" : failure } };
  } finally {
    if (output) await fs.rm(output, { recursive: true, force: true });
  }
}

export async function validatePdf(file: string, record: PdfRecord, options: PdfReadOptions): Promise<{ ok: true; pdf: ValidatedPdf } | { ok: false; reason: PdfRejection }> {
  const read = await readPdf(file, options, extractPdfText);
  if (!read.ok) return read;
  const identity = pdfIdentity(read.text, record);
  if (identity.state === "record-has-no-author") return { ok: false, reason: { kind: "record-has-no-author" } };
  if (identity.state === "different-paper") return { ok: false, reason: { kind: "different-paper", printedDoi: identity.printedDoi } };
  const flags: PdfFlag[] = [];
  if (read.text.activeContent) flags.push("active-content");
  if (read.text.embeddedFile) flags.push("embedded-file");
  if (identity.state === "doubtful") flags.push("identity-doubtful");
  return { ok: true, pdf: { [validated]: true, file, sha256: read.sha256, identity, flags } };
}

export type SavedPdf =
  | { state: "none"; path: string }
  /** `sha256` names the bytes the reader refused, when it got as far as copying them. */
  | { state: "unreadable"; path: string; reason: string; sha256?: string }
  | { state: "read"; path: string; sha256: string; text: PdfPageText };

const LINKED = "is a symbolic link, and check_source reads a PDF only from a regular file inside the repository.";

/** The saved PDF for a read: each folder on the way and the file itself must be real, with no symbolic link, named by repository path only. */
async function savedFile(root: string, rel: string): Promise<{ file: string } | { none: true } | { refused: string }> {
  const parts = rel.split("/");
  let at = await fs.realpath(root);
  for (const [index, part] of parts.entries()) {
    at = path.join(at, part);
    const last = index === parts.length - 1;
    const stat = await fs.lstat(at).catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (stat === null) return { none: true };
    if (stat.isSymbolicLink()) return { refused: last ? `It ${LINKED}` : `${parts.slice(0, index + 1).join("/")} ${LINKED}` };
    if (!last && !stat.isDirectory()) return { refused: `${parts.slice(0, index + 1).join("/")} is not a folder.` };
    if (last && stat.isDirectory()) return { refused: "It is a folder, not a PDF file." };
    if (last && !stat.isFile()) return { refused: "It is not a regular file." };
    if (last && stat.nlink > 1) return { refused: "It has more than one name on disk (a hard link), so its bytes may belong to another file." };
  }
  return { file: at };
}

const SCRATCH_FAILED = "The check could not use its scratch folder outside the repository; the PDF itself is not at fault.";

function readFailure(error: unknown): string {
  if (error instanceof PdfRefusal) return error.message;
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === "EACCES" || code === "EPERM" ? "Its permissions do not allow reading it." : PDF_FAILED;
}

/** A step on the scratch side of a read: its failure is the scratch folder's, unless the PDF itself, opened again, cannot be read. */
async function scratchStep<T>(step: Promise<T>, file: string): Promise<T> {
  try {
    return await step;
  } catch (error) {
    if (error instanceof PdfRefusal) throw error;
    await (await fs.open(file, "r")).close();
    throw new PdfRefusal(SCRATCH_FAILED);
  }
}

/** Reads every page of sources/papers/<key>.pdf in reading order, through a quarantine copy and the jail; a failure is a fixed reason that names no path outside the repository. */
export async function readSavedPdf(key: string, context: PdfReadOptions): Promise<SavedPdf> {
  const rel = `sources/papers/${key}.pdf`;
  const unreadable = (reason: string): SavedPdf => ({ state: "unreadable", path: rel, reason });
  if (!/^[a-z0-9]+$/.test(key)) return unreadable("The PDF key is invalid.");
  let quarantine: string | undefined;
  try {
    const found = await savedFile(context.root, rel);
    if ("none" in found) return { state: "none", path: rel };
    if ("refused" in found) return unreadable(found.refused);
    quarantine = await scratchStep(freshQuarantine(context, "manuscript-pdf-check-"), found.file);
    const copy = path.join(quarantine, "paper.pdf");
    await scratchStep(fs.copyFile(found.file, copy, fs.constants.COPYFILE_EXCL), found.file);
    const read = await readPdf(copy, context, extractReadingPages);
    if (read.ok) return { state: "read", path: rel, sha256: read.sha256, text: read.text };
    const stat = await fs.lstat(copy).catch(() => null);
    const refused = stat?.isFile() && stat.size <= MAX_BYTES ? await fs.readFile(copy).then(sha256, () => null) : null;
    return { ...unreadable(rejectionText(read.reason)), ...(refused ? { sha256: refused } : {}) };
  } catch (error) {
    return unreadable(context.signal?.aborted ? STOPPED : readFailure(error));
  } finally {
    if (quarantine) await fs.rm(quarantine, { recursive: true, force: true });
  }
}

export type PdfRungResult = { kind: "file"; file: string } | { kind: "none"; reason: string } | { kind: "refused"; reason: string };
export interface PdfContext { root: string; runId: string; signal: AbortSignal; quarantineRoot?: string; onWrite(rel: string): void }
export interface PdfRung {
  readonly id: "open-http" | "open-copy" | "library" | "page-snapshot";
  attempt(ref: SourceRef, quarantine: string, context: PdfContext): Promise<PdfRungResult>;
}
export const PDF_RUNG_LABELS: Readonly<Record<PdfRung["id"], string>> = {
  "open-http": "open copy over plain HTTP",
  "open-copy": "open copy through the research browser",
  library: "through the institutional library",
  "page-snapshot": "page snapshot",
};
export interface PdfRoute { readonly identity: IdentityRule; readonly rungs: readonly PdfRung["id"][]; readonly copy: string | null; readonly missing: string }

// A preprint is open, so only a DOI goes on to the library.
export const PDF_ROUTES: Readonly<Record<SourceRef["kind"], PdfRoute>> = {
  doi: { identity: "title-and-author", rungs: ["open-http", "open-copy", "library"], copy: null, missing: "no open or library copy" },
  arxiv: { identity: "title-and-author", rungs: ["open-http", "open-copy"], copy: null, missing: "no open copy" },
  page: { identity: "page-title", rungs: ["page-snapshot"], copy: "page snapshot", missing: "page snapshot not saved" },
};

/** The PDF route of a library entry, which both add_source and check_source apply: only an @online entry with no DOI, as `bib.py add-page` writes it, has the page route. */
export function entryRoute(entry: LibraryEntry): PdfRoute {
  return entryDoi(entry) === null && entry.type.toLowerCase() === "online" ? PDF_ROUTES.page : PDF_ROUTES.doi;
}

/** What a saved PDF of the entry is judged against, by its route's rule, so check_source and the References evidence judge it alike. */
export function entryPdfRecord(entry: LibraryEntry): PdfRecord {
  return { ...recordForPdf(entry), rule: entryRoute(entry).identity };
}

/** A page URL can find any entry with that URL, but a page snapshot saved for an entry without the page route would fail check_source's rule for it. */
export const NOT_PAGE_ENTRY = "The library entry for this URL is not an @online entry with no DOI, so its PDF is checked by title and first author, not as a page.";

const exec = promisify(execFile);
const fetchScript = (root: string) => resolveReadPaperFile(root, "scripts/fetch.py");
const openCopiesReply = z.object({ copies: z.array(z.string().max(2048)).max(20) }).strict();
const landingReply = z.object({ landing: z.string().max(2048).nullable() }).strict();
const prefetchedMeta = z.object({
  doi: z.string().max(256),
  copies: openCopiesReply.shape.copies,
  openalexOk: z.boolean(),
  europepmcOk: z.boolean(),
  landing: landingReply.shape.landing,
  landingOk: z.boolean(),
}).strict();
type PrefetchedMeta = z.infer<typeof prefetchedMeta>;
const prefetched = new Map<string, PrefetchedMeta>();
class IncompleteOpenCopyError extends Error {}

function sameDoi(doi: string, meta: PrefetchedMeta): boolean {
  return meta.doi.toLowerCase() === doi.toLowerCase();
}

function rememberPrefetch(doi: string, quarantine: string, error: unknown): void {
  const failure = error as { code?: unknown; stdout?: unknown } | null;
  if (failure?.code !== 2 || typeof failure.stdout !== "string") return;
  let reply: unknown;
  try { reply = JSON.parse(failure.stdout); } catch { return; }
  const parsed = prefetchedMeta.safeParse(reply);
  if (parsed.success && sameDoi(doi, parsed.data)) prefetched.set(quarantine, parsed.data);
}

export type ListOpenCopies = (doi: string, quarantine: string, context: PdfContext) => Promise<string[]>;
export type OpenCopyBrowser = (root: string) => Promise<{ downloadPdf(urls: readonly string[], options: DownloadOptions): Promise<DownloadResult> }>;

export const listOpenCopies: ListOpenCopies = async (doi, quarantine, context) => {
  context.signal.throwIfAborted();
  const meta = prefetched.get(quarantine);
  if (meta && sameDoi(doi, meta)) {
    if (meta.copies.length > 0 || (meta.openalexOk && meta.europepmcOk)) return meta.copies;
    if (meta.openalexOk) throw new IncompleteOpenCopyError();
  }
  const { stdout } = await exec("python3", ["-I", fetchScript(context.root), "--open-copies", doi], {
    cwd: quarantine, signal: context.signal, timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024,
    env: { ...pdfProcessEnv(quarantine), READ_PAPER_HOSTS: webHosts().join(",") },
  });
  return openCopiesReply.parse(JSON.parse(stdout)).copies;
};

// The lookup's failure text is Node's command line and fetch.py's stderr, or a parse message quoting its output, so the agent gets only a fixed reason.
function fixedLookupReason(error: unknown, stopped: string, failed: string): string {
  const failure = error as { killed?: boolean; name?: string };
  return failure.killed || failure.name === "AbortError" ? stopped : failed;
}
export function lookupFailure(error: unknown): string { return fixedLookupReason(error, LOOKUP_STOPPED, LOOKUP_FAILED); }
export function landingFailure(error: unknown): string { return fixedLookupReason(error, LANDING_STOPPED, LANDING_FAILED); }

// Runs after the plain client found no PDF: the copies OpenAlex and Europe PMC list are opened in a fresh cookie-less browser context.
export function openCopyRung(list: ListOpenCopies = listOpenCopies, browser: OpenCopyBrowser = async (root) => (await import("../browser/engine")).researchBrowser(root)): PdfRung {
  return {
    id: "open-copy",
    async attempt(ref, quarantine, context) {
      if (ref.kind === "page") return { kind: "none", reason: "A web page has no listed open copy." };
      let copies: string[];
      try { copies = await list(ref.doi, quarantine, context); }
      catch (error) {
        if (context.signal.aborted) return { kind: "refused", reason: STOPPED };
        if (error instanceof IncompleteOpenCopyError) return { kind: "none", reason: "OpenAlex lists no open copy; Europe PMC did not respond in time." };
        return { kind: "none", reason: lookupFailure(error) };
      }
      if (!copies.length) return { kind: "none", reason: "OpenAlex and Europe PMC list no open copy." };
      try {
        const result = await (await browser(context.root)).downloadPdf(copies, { quarantine, signal: context.signal });
        return result.kind === "file" ? { kind: "file", file: result.file } : result;
      } catch (error) {
        if (context.signal.aborted) return { kind: "refused", reason: STOPPED };
        return error instanceof BrowserRefusal ? { kind: "none", reason: error.message } : { kind: "refused", reason: COPY_FAILED };
      }
    },
  };
}

export type ResolveLanding = (doi: string, quarantine: string, context: PdfContext) => Promise<string | null>;
export type LibraryBrowser = (root: string) => Promise<{ libraryPdf(landing: string, options: LibraryOptions): Promise<DownloadResult> }>;

export const resolveLanding: ResolveLanding = async (doi, quarantine, context) => {
  context.signal.throwIfAborted();
  const meta = prefetched.get(quarantine);
  if (meta?.landingOk && sameDoi(doi, meta)) return meta.landing;
  const { stdout } = await exec("python3", ["-I", fetchScript(context.root), "--landing", doi], {
    cwd: quarantine, signal: context.signal, timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 64 * 1024,
    env: { ...pdfProcessEnv(quarantine), READ_PAPER_HOSTS: webHosts().join(",") },
  });
  return landingReply.parse(JSON.parse(stdout)).landing;
};

// Runs after the open rungs found nothing: when configured, the research browser opens the DOI's landing page through the institutional library, with the author's saved sign-in.
export function libraryRung(resolve: ResolveLanding = resolveLanding, browser: LibraryBrowser = async (root) => (await import("../browser/engine")).researchBrowser(root)): PdfRung {
  return {
    id: "library",
    async attempt(ref, quarantine, context) {
      if (ref.kind !== "doi") return { kind: "none", reason: "Only a DOI goes to the library." };
      if (!libraryProxyConfigured()) return { kind: "none", reason: LIBRARY_NOT_CONFIGURED };
      let listed: string | null;
      try { listed = await resolve(ref.doi, quarantine, context); }
      catch (error) {
        if (context.signal.aborted) return { kind: "refused", reason: STOPPED };
        return { kind: "none", reason: landingFailure(error) };
      }
      try {
        if (!listed) return { kind: "none", reason: "doi.org lists no landing page for this DOI." };
        // Older DOI records still name http pages; the research browser speaks only https, so an allowed host is asked over https.
        const landing = listed.replace(/^http:\/\//i, "https://");
        if (!landing.startsWith("https://")) return { kind: "none", reason: "The landing page is not an https page, so the library was not asked." };
        // The DOI registrant chooses the landing, and a host name can spell words, so a refused landing's host is never named.
        if (!webAllowed(landing)) return { kind: "none", reason: "The landing page is on a host outside the allowed research hosts, so the library was not asked." };
        const result = await (await browser(context.root)).libraryPdf(landing, { quarantine, signal: context.signal, runId: context.runId });
        return result.kind === "file" ? { kind: "file", file: result.file } : result;
      } catch (error) {
        if (context.signal.aborted) return { kind: "refused", reason: STOPPED };
        return error instanceof BrowserRefusal ? { kind: "none", reason: error.message } : { kind: "refused", reason: LIBRARY_FAILED };
      }
    },
  };
}

// Node's message holds the command line and the child's stderr, which carries remote text, so no part of it may reach the agent.
export function downloadFailure(error: unknown): Exclude<PdfRungResult, { kind: "file" }> {
  const failure = error as { code?: unknown; killed?: boolean; name?: string };
  if (failure.code === 2) return { kind: "none", reason: NO_COPY };
  if (failure.killed || failure.name === "AbortError") return { kind: "refused", reason: DOWNLOAD_STOPPED };
  return { kind: "refused", reason: DOWNLOAD_FAILED };
}

export const PDF_RUNGS: readonly PdfRung[] = [{
  id: "open-http",
  async attempt(ref, quarantine, context) {
    prefetched.delete(quarantine);
    const file = path.join(quarantine, "download.pdf");
    const request = ref.kind === "doi" ? ["--prefetch-meta", ref.doi] : [ref.kind === "arxiv" ? ref.id : refText(ref)];
    try {
      await exec("python3", ["-I", fetchScript(context.root), ...request, file], {
        cwd: quarantine, signal: context.signal, timeout: 180_000, killSignal: "SIGKILL", maxBuffer: 1024 * 1024,
        env: { ...pdfProcessEnv(quarantine), READ_PAPER_HOSTS: webHosts().join(",") },
      });
      return { kind: "file", file };
    } catch (error) {
      if (ref.kind === "doi") rememberPrefetch(ref.doi, quarantine, error);
      return downloadFailure(error);
    }
  },
}, openCopyRung(), libraryRung(), {
  id: "page-snapshot",
  async attempt(ref, quarantine, context) {
    try {
      const { researchBrowser } = await import("../browser/engine");
      return { kind: "file", file: await researchBrowser(context.root).printPage(refText(ref), { quarantine, signal: context.signal }) };
    } catch (error) {
      if (context.signal.aborted) return { kind: "refused", reason: STOPPED };
      return error instanceof BrowserRefusal ? { kind: "none", reason: error.message } : { kind: "refused", reason: PAGE_FAILED };
    }
  },
}];

function routeReason(tried: readonly { rung: PdfRung["id"]; reason: string }[]): string {
  if (tried.length === 1) return tried[0].reason;
  return tried.map(({ rung, reason }) => `${PDF_RUNG_LABELS[rung].replace(/^./, (first) => first.toUpperCase())}: ${reason}`).join(" ");
}

export function rejectionText(reason: PdfRejection, rule?: IdentityRule): string {
  switch (reason.kind) {
    case "size": return `PDF size ${reason.bytes} bytes is outside 1 KB to 100 MB.`;
    case "not-file": return "The PDF must be a regular file, never a symbolic link.";
    case "not-pdf": return "The file has no %PDF- header.";
    case "truncated": return "The PDF has no %%EOF near its tail.";
    case "encrypted": return "The PDF is encrypted.";
    case "changed": return "The PDF changed during validation.";
    case "unreadable": return "The jailed PDF reader could not read the file.";
    case "too-large": return "The jailed PDF reader exceeded its memory or output limit.";
    case "timed-out": return "The jailed PDF reader exceeded its time limit.";
    case "jail-refused": return "The PDF jail refused the reader's output or could not run.";
    case "not-installed": return "The PDF reader is not installed. Ask the author to run make pdf-reader once.";
    case "different-paper": return rule === "page-title" ? "The record title was not found near the top of page one." : "The title and first author on the first two pages do not match the source record.";
    case "record-has-no-author": return "The source record names no author, editor or organisation, so no PDF can be matched to it.";
    case "stopped": return STOPPED;
  }
}

async function existingFile(file: string): Promise<boolean> {
  try { await fs.lstat(file); return true; }
  catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return false; throw error; }
}

const refused = (reason: string): PdfOutcome => ({ status: "refused", reason });

interface Destination { rel: string; file: string }

async function destination(key: string, context: PdfContext): Promise<Destination | { refused: string }> {
  const rel = `sources/papers/${key}.pdf`;
  if (!/^[a-z0-9]+$/.test(key)) return { refused: "The PDF key is invalid." };
  const target = writeTarget(context.root, rel);
  if ("error" in target) return { refused: target.error };
  if (target.rel !== rel) return { refused: "The PDF destination must not be a symbolic link." };
  if (!await lockHolds(context.root, context.runId) || context.signal.aborted) return { refused: STOPPED };
  return { rel, file: path.join(context.root, rel) };
}

// The saved file is validated through a quarantine copy, then hashed again, so a swap during validation is never reported as present.
async function present(target: Destination, quarantine: string, record: PdfRecord, context: PdfContext, expected?: string): Promise<PdfOutcome> {
  if (!(await fs.lstat(target.file)).isFile()) return refused(rejectionText({ kind: "not-file" }));
  const copy = path.join(quarantine, `${randomUUID()}.pdf`);
  await fs.copyFile(target.file, copy, fs.constants.COPYFILE_EXCL);
  const existing = await validatePdf(copy, record, context);
  if (!existing.ok) return refused(rejectionText(existing.reason, record.rule));
  if (expected !== undefined && existing.pdf.sha256 !== expected) return refused("A different PDF is already present; it will not be overwritten.");
  if (sha256(await fs.readFile(target.file)) !== existing.pdf.sha256) return refused("The existing PDF changed during validation.");
  return { status: "present", path: target.rel, identity: existing.pdf.identity, flags: existing.pdf.flags };
}

export function repoWrite(pdf: ValidatedPdf, key: string, record: PdfRecord, quarantine: string, context: PdfContext, via: PdfRung["id"] = "open-http"): Promise<PdfOutcome> {
  return serializeWrites(context.root, async () => {
    const target = await destination(key, context);
    if ("refused" in target) return refused(target.refused);
    const { rel, file } = target;
    if (await existingFile(file)) return present(target, quarantine, record, context, pdf.sha256);
    await fs.mkdir(path.dirname(file), { recursive: true });
    const temp = path.join(path.dirname(file), `.${randomUUID()}.pdf`);
    try {
      await fs.copyFile(pdf.file, temp, fs.constants.COPYFILE_EXCL);
      if (sha256(await fs.readFile(temp)) !== pdf.sha256) return refused("The validated PDF changed before saving.");
      const recheck = writeTarget(context.root, rel);
      if ("error" in recheck) return refused(recheck.error);
      if (recheck.rel !== rel) return refused("The PDF destination must not be a symbolic link.");
      if (await existingFile(file)) return refused("A PDF appeared during acquisition; it will not be overwritten.");
      if (!await lockHolds(context.root, context.runId) || context.signal.aborted) return refused(STOPPED);
      // link is an atomic no-clobber install; Node's rename would overwrite a concurrently created PDF.
      try { await fs.link(temp, file); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") return refused("A PDF appeared during acquisition; it will not be overwritten.");
        throw error;
      }
      context.onWrite(rel);
      return { status: pdf.identity.state === "doubtful" ? "doubtful" : "saved", path: rel, via, identity: pdf.identity, flags: pdf.flags };
    } finally { await fs.rm(temp, { force: true }); }
  });
}

export async function getPdf(ref: SourceRef, key: string, source: PdfRecord, context: PdfContext, rungs: readonly PdfRung[] = PDF_RUNGS): Promise<PdfOutcome> {
  const route = PDF_ROUTES[ref.kind];
  const record: PdfRecord = { ...source, rule: route.identity };
  if (!/^[a-z0-9]+$/.test(key)) return refused("The PDF key is invalid.");
  if (route.identity === "title-and-author" && !recordHasAuthor(record)) return refused(rejectionText({ kind: "record-has-no-author" }));
  let quarantine: string | undefined;
  try {
    quarantine = await freshQuarantine(context, "manuscript-pdf-");
    const target = await destination(key, context);
    if ("refused" in target) return refused(target.refused);
    if (await existingFile(target.file)) return await present(target, quarantine, record, context);
    const tried: { rung: PdfRung["id"]; status: "none" | "refused"; reason: string }[] = [];
    // One PDF per call: a file a rung returned ends the route, so a refused copy is never followed by a second download.
    for (const rung of rungs.filter((rung) => route.rungs.includes(rung.id))) {
      context.signal.throwIfAborted();
      const result = await rung.attempt(ref, quarantine, context);
      context.signal.throwIfAborted();
      if (result.kind !== "file") { tried.push({ rung: rung.id, status: result.kind, reason: result.reason }); continue; }
      const real = await fs.realpath(result.file);
      const relative = path.relative(await fs.realpath(quarantine), real);
      if (relative.startsWith("..") || path.isAbsolute(relative)) return refused("The PDF route wrote outside quarantine.");
      const validation = await validatePdf(result.file, record, context);
      if (!validation.ok) return refused(routeReason([...tried, { rung: rung.id, reason: rejectionText(validation.reason, record.rule) }]));
      return await repoWrite(validation.pdf, key, record, quarantine, context, rung.id);
    }
    if (!tried.length) return { status: "none", reason: NO_COPY };
    return { status: tried.some((item) => item.status === "refused") ? "refused" : "none", reason: routeReason(tried) };
  } catch (error) {
    return refused(context.signal.aborted ? STOPPED : error instanceof PdfRefusal ? error.message : PDF_FAILED);
  } finally {
    if (quarantine) {
      prefetched.delete(quarantine);
      await fs.rm(quarantine, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
