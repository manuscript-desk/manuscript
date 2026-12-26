import { RECORD_FIELD_LABELS, type EntryEvidence, type NotCheckedReason, type PageRange, type PdfEvidence, type QuoteEvidence, type QuoteMiss, type RecordEvidence } from "@/lib/bibliography/types";

const pages = (range: PageRange) => (range.first === range.last ? `p. ${range.first}` : `pp. ${range.first}–${range.last}`);
const fieldList = (fields: RecordEvidence & { state: "differs" }) => fields.fields.map((field) => RECORD_FIELD_LABELS[field]).join(", ");

function recordText(record: RecordEvidence): string {
  if (record.state === "matches") return "Record: matches";
  if (record.state === "differs") return `Record: differs in ${fieldList(record)}`;
  return "Record: not checked";
}

const PDF_TEXT: Record<PdfEvidence["state"], string> = {
  "not-checked": "PDF: not checked", none: "PDF: none", "same-paper": "PDF: same paper", doubtful: "PDF: doubtful",
  "different-paper": "PDF: different paper", "no-author": "PDF: entry has no author", "no-text": "PDF: no text layer", unreadable: "PDF: unreadable",
};

function quoteText(quotes: QuoteEvidence, noted: boolean): string {
  if (quotes.state === "none") return noted ? "Quotes: none" : "Quotes: no note";
  if (quotes.state === "not-checked") return quotes.lines === null ? "Quotes: not checked" : `Quotes: ${quotes.lines} not checked`;
  return `Quotes: ${quotes.found} found, ${quotes.notFound.length} not found`;
}

function attention(evidence: EntryEvidence): Record<"record" | "pdf" | "quotes", boolean> {
  return {
    record: evidence.record.state === "differs",
    pdf: ["doubtful", "different-paper", "no-author", "no-text", "unreadable"].includes(evidence.pdf.state),
    quotes: evidence.quotes.state === "checked" ? evidence.quotes.notFound.length > 0 : evidence.quotes.state === "not-checked" && evidence.quotes.reason === "note",
  };
}

/** One quiet line of three plain state words; an amber dot, named "needs attention", marks a part that needs the author. */
export function EvidenceSummary({ evidence, label, noted }: { evidence: EntryEvidence; label: string; noted: boolean }) {
  const flags = attention(evidence);
  const parts = [["record", recordText(evidence.record)], ["pdf", PDF_TEXT[evidence.pdf.state]], ["quotes", quoteText(evidence.quotes, noted)]] as const;
  return <ul aria-label={`Evidence for ${label}`} className="mt-1 flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground">
    {parts.map(([part, text]) => <li key={part} className="inline-flex items-center gap-1.5">{flags[part] && <span role="img" aria-label="needs attention" className="size-1.5 shrink-0 rounded-full bg-chart-3" />}{text}</li>)}
  </ul>;
}

function missText(miss: QuoteMiss): string {
  if (miss.state === "other-page" && miss.foundAt) return `found on ${pages(miss.foundAt)}, not on the stated ${pages(miss.at)}`;
  if (miss.state === "too-short") return "too short to count as evidence";
  if (miss.state === "too-long") return "longer than the 1,000 characters a quote may have";
  return `not found on ${pages(miss.at)} or any other page`;
}

const NOT_CHECKED: Record<NotCheckedReason, string> = {
  store: "Nothing is checked or saved because the workspace evidence folder is unavailable.",
  failed: "The check could not finish, so it runs again in a few minutes.",
};
const PENDING = "The check runs in the background, and this row shows its result when it ends.";

const SOURCE = { "doi.org": "the doi.org record", page: "the page's own metadata" } as const;
const readOn = (at: string) => new Date(at).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** What the summary leaves out: where the record came from, why a PDF is doubtful, and each quote line not found. */
export function EvidenceDetail({ evidence, label, noted, notePath }: { evidence: EntryEvidence; label: string; noted: boolean; notePath: string }) {
  const { record, pdf, quotes } = evidence;
  const misses = quotes.state === "checked" ? quotes.notFound : [];
  const notChecked = pdf.state === "not-checked" && pdf.reason ? pdf.reason : quotes.state === "not-checked" && (quotes.reason === "store" || quotes.reason === "failed") ? quotes.reason : null;
  const pending = pdf.state === "not-checked" && !pdf.reason || quotes.state === "not-checked" && quotes.reason === "pending";
  return <div className="space-y-2">
    {record.state === "matches" && <p className="text-muted-foreground">Record matches {SOURCE[record.source]}, read {readOn(record.readAt)}.</p>}
    {record.state === "differs" && <p className="text-muted-foreground">Record differs from {SOURCE[record.source]} in {fieldList(record)}, read {readOn(record.readAt)}.</p>}
    {record.state === "not-checked" && <p className="text-muted-foreground">Record not checked. Ask the agent to check this source to compare it with its record.</p>}
    {pdf.state === "doubtful" && <p className="text-muted-foreground">{pdf.reasons.join(" ")}</p>}
    {pdf.state === "unreadable" && <p className="text-muted-foreground">{pdf.reason}</p>}
    {pdf.state === "no-author" && <p className="text-muted-foreground">The entry names no author, editor or organisation, so the PDF cannot be matched to it.</p>}
    {notChecked && <p className="text-muted-foreground">{NOT_CHECKED[notChecked]}</p>}
    {pending && <p className="text-muted-foreground">{PENDING}</p>}
    {quotes.state === "none" && !noted && <p className="text-muted-foreground">There is no note at {notePath}, so there are no quotes to check.</p>}
    {quotes.state === "not-checked" && quotes.reason === "note" && <p className="text-muted-foreground">{quotes.detail}</p>}
    {quotes.state === "not-checked" && (quotes.reason === "no-pdf" || quotes.reason === "pdf") && <p className="text-muted-foreground">{quotes.reason === "no-pdf" ? "Quotes need the PDF to be checked." : "Quotes are checked only against a PDF of this paper."}</p>}
    {misses.length > 0 && <>
      <p className="font-medium">Quotes not found</p>
      <ul aria-label={`Quotes not found for ${label}`} className="space-y-1">
        {misses.map((miss, index) => <li key={index} className="flex items-start gap-1.5"><span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-chart-3" /><span>“{miss.quote}” ({pages(miss.at)}): <span className="text-muted-foreground">{missText(miss)}</span></span></li>)}
      </ul>
    </>}
  </div>;
}
