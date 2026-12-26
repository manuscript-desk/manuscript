import { createHash } from "node:crypto";
import type { LibraryEntry } from "@/lib/bibliography/library";
import type { EntryEvidence, PdfEvidence, QuoteEvidence, QuoteMiss, RecordEvidence } from "@/lib/bibliography/types";
import { findQuote, hasTextLayer, pdfIdentity } from "./check";
import { CHECK_LIMITS, checkInputError } from "./check-input";
import type { RecordCheck } from "./check-source";
import { entryPdfRecord } from "./pdf";
import { parseQuoteLines } from "./quote-notes";

/**
 * Part of every PDF and quote key: raise it when a derivation below, or a check it calls, changes its answer, as when
 * parseQuoteLines reads the same note bytes as other words; a note written another way already has another key. Raise
 * it above every value a ref has used, and never to RECORD_VERSION's, so the store test can still show that a raise
 * leaves every record key alone.
 */
export const EVIDENCE_VERSION = 10;

/**
 * Part of every record key instead, because only check_source can store a record verdict again: raise it only when
 * check_source would store another verdict for the same entry text, or the stored verdict changes its shape. Earlier
 * heads keyed record files by 1 to 4 with the same formula, and 5 was EVIDENCE_VERSION's, so a file of theirs hides no
 * later verdict.
 */
export const RECORD_VERSION = 6;

export type EvidencePart = "record" | "pdf" | "quotes";

export const partVersion = (part: EvidencePart) => (part === "record" ? RECORD_VERSION : EVIDENCE_VERSION);

export function evidenceKey(part: EvidencePart, inputs: Record<string, string>): string {
  return createHash("sha256").update(JSON.stringify({ version: partVersion(part), part, inputs: Object.entries(inputs).sort() })).digest("hex");
}

/** The entry's own bytes and the fields they parse to, so a changed @string macro also counts as a changed entry. */
export function entryInput(library: string, entry: LibraryEntry): string {
  return JSON.stringify({ text: library.slice(entry.from, entry.to), fields: Object.entries(entry.fields).sort() });
}

export function recordEvidence(check: Exclude<RecordCheck, { state: "no-record" }>): Exclude<RecordEvidence, { state: "not-checked" }> {
  return check.state === "matches" ? { state: "matches", source: check.source, readAt: check.readAt }
    : { state: "differs", source: check.source, readAt: check.readAt, fields: [...check.unmet] };
}

export type PdfVerdict = Extract<PdfEvidence, { state: "same-paper" | "doubtful" | "different-paper" | "no-author" | "no-text" }>;
export type QuoteVerdict = Extract<QuoteEvidence, { state: "none" | "checked" }>;

/** The PDF part from its reading-order pages, judged against the entry by its route's rule, as check_source judges it. */
export function pdfEvidence(pages: readonly string[], entry: LibraryEntry): PdfVerdict {
  if (!hasTextLayer(pages)) return { state: "no-text" };
  const identity = pdfIdentity({ pages }, entryPdfRecord(entry));
  if (identity.state === "record-has-no-author") return { state: "no-author" };
  return identity.state === "doubtful" ? { state: "doubtful", reasons: identity.reasons } : { state: identity.state };
}

export function quoteLineCount(note: string): number {
  return parseQuoteLines(note).length;
}

/** Every quote line under ## Quotes in the note, checked against the pages as check_source checks a quote it is given. */
export function quoteEvidence(pages: readonly string[], note: string, key: string): QuoteVerdict {
  const lines = parseQuoteLines(note);
  if (!lines.length) return { state: "none" };
  let found = 0;
  const notFound: QuoteMiss[] = [];
  for (const { quote, at } of lines) {
    if (checkInputError({ key, quote })) { notFound.push({ quote, at, state: quote.length > CHECK_LIMITS.quote ? "too-long" : "too-short" }); continue; }
    const check = findQuote(pages, quote, at.first);
    const hits = check.state === "found" || check.state === "other-page" ? [check.at, ...check.others] : [];
    // findQuote takes one stated page, so a line that names a range is found on any hit inside the range.
    const stated = at.first === at.last ? check.state === "found" : hits.some((hit) => at.first <= hit.first && hit.last <= at.last);
    if (stated) found++;
    else if (hits.length) notFound.push({ quote, at, state: "other-page", foundAt: hits[0] });
    else notFound.push({ quote, at, state: "not-found" });
  }
  return { state: "checked", found, notFound };
}

/**
 * Joins the three parts. Quotes count only against a PDF that is the paper or doubtful, and an entry with no PDF, no
 * note and no record check has no evidence at all.
 */
export function entryEvidence(parts: { record: RecordEvidence; pdf: PdfEvidence; quotes: QuoteEvidence | null; quoteLines: number }): EntryEvidence | null {
  const { record, pdf, quoteLines } = parts;
  if (pdf.state === "none" && parts.quotes === null && record.state === "not-checked") return null;
  let quotes: QuoteEvidence = parts.quotes ?? { state: "none" };
  if (quoteLines > 0 && pdf.state !== "same-paper" && pdf.state !== "doubtful") {
    quotes = { state: "not-checked", lines: quoteLines, reason: pdf.state === "none" ? "no-pdf" : pdf.state === "not-checked" ? pdf.reason ?? "pending" : "pdf" };
  }
  return { record, pdf, quotes };
}
