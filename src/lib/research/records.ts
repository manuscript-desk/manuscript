import { z } from "zod";
import { lookupFailure, type ScriptRunner } from "@/lib/bibliography/import";
import { entryDoi, type LibraryEntry } from "@/lib/bibliography/library";
import { resolveReadPaperFile } from "./read-paper-path";
import { parseSourceRef, refText, type AllowsReadUrl, type SourceRef } from "./refs";

export interface Person { family: string }

interface RecordCommon {
  /** The registry's own type, such as journal-article, or webpage for a page. */
  type: string;
  /** The BibTeX types an entry of this record may have, always with the type that `bib.py add` writes for it. */
  bibtexTypes: readonly string[];
  title: string | null;
  subtitle: string | null;
  authors: readonly Person[];
  year: number | null;
}

export type SourceRecord =
  | RecordCommon & { kind: "registry"; doi: string; containers: readonly string[]; volume: string | null; issue: string | null; firstPage: string | null }
  | RecordCommon & { kind: "page"; url: string };

const text = (max: number) => z.string().max(max).nullable();
const common = {
  type: z.string().min(1).max(100),
  bibtex_types: z.array(z.string().max(40)).max(10),
  title: text(2000),
  subtitle: text(2000),
  authors: z.array(z.object({ family: z.string().min(1).max(500) })).max(10_000),
  year: z.number().int().min(0).max(9999).nullable(),
};
const recordSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("registry"), doi: z.string().max(512), ...common, containers: z.array(z.string().max(2000)).max(20), volume: text(100), issue: text(100), first_page: text(100) }),
  z.object({ kind: z.literal("page"), url: z.string().max(300), ...common }),
]);

export function parseRecord(stdout: string): SourceRecord {
  const raw = recordSchema.parse(JSON.parse(stdout));
  const shared = { type: raw.type, bibtexTypes: raw.bibtex_types, title: raw.title, subtitle: raw.subtitle, authors: raw.authors, year: raw.year };
  return raw.kind === "registry"
    ? { kind: "registry", ...shared, doi: raw.doi, containers: raw.containers, volume: raw.volume, issue: raw.issue, firstPage: raw.first_page }
    : { kind: "page", ...shared, url: raw.url };
}

/** The registry record for a DOI (an arXiv eprint counts), or the page's own metadata for an @online entry; a reason when the entry names neither. */
export function recordRef(entry: LibraryEntry, allowsReadUrl: AllowsReadUrl): { ok: true; ref: SourceRef } | RecordFailure {
  const doi = entryDoi(entry);
  if (doi) return { ok: true, ref: { kind: "doi", doi } };
  if (entry.type.toLowerCase() === "online" && entry.fields.url) {
    const parsed = parseSourceRef(entry.fields.url.trim(), allowsReadUrl);
    return parsed.ok ? { ok: true, ref: parsed.value } : { ok: false, reason: "The entry's url cannot be read as a source link.", detail: parsed.message };
  }
  return { ok: false, reason: entry.type.toLowerCase() === "online" ? "The @online entry has no url to read." : "The entry has no DOI, so there is no registry record to compare." };
}

/** `reason` is fixed text of ours; `detail` may hold the server's or bib.py's own words and is shown only as data. */
export type RecordFailure = { ok: false; reason: string; detail?: string };

export async function fetchRecord(root: string, ref: SourceRef, scripts: ScriptRunner): Promise<{ ok: true; record: SourceRecord } | RecordFailure> {
  let stdout: string;
  try {
    ({ stdout } = await scripts.run(resolveReadPaperFile(root, "scripts/bib.py"), ["record", refText(ref)]));
  } catch (error) {
    const page = ref.kind === "page";
    const failure = lookupFailure(error, page);
    return failure.fixed ? { ok: false, reason: failure.text } : { ok: false, reason: `The ${page ? "page" : "doi.org"} lookup failed; its error is shown below.`, detail: failure.text };
  }
  try {
    return { ok: true, record: parseRecord(stdout) };
  } catch {
    return { ok: false, reason: "bib.py printed a record that is not valid JSON of the expected shape." };
  }
}
