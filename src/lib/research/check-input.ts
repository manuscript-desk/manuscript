import { z } from "zod";
import { quoteText } from "./check";

export interface CheckInput { key: string; quote?: string; page?: number; claim?: string }

export const CHECK_LIMITS = { key: 100, quote: 1000, claim: 500, quoteWords: 4 } as const;

export const CHECK_SOURCE_INPUT = z.strictObject({
  key: z.string().max(CHECK_LIMITS.key),
  quote: z.string().max(CHECK_LIMITS.quote).optional(),
  page: z.number().int().positive().optional(),
  claim: z.string().max(CHECK_LIMITS.claim).optional(),
});

const KEY = new RegExp(`^[a-z0-9]{1,${CHECK_LIMITS.key}}$`);

/** The refusal for a key the library does not hold, in the guard's and the handler's words alike. */
export function missingEntry(key: string): string {
  return `references/library.bib has no entry ${key}. Add the source with mcp__research__add_source first.`;
}

/** The one input rule for check_source, shared by the guard and the handler. */
export function checkInputError(input: Record<string, unknown>): string | null {
  const { key, quote, page, claim } = input;
  if (typeof key !== "string" || !KEY.test(key)) return "key must be a citation key from references/library.bib: lower-case letters and digits only.";
  if (quote !== undefined && (typeof quote !== "string" || quote.length > CHECK_LIMITS.quote)) return `quote must be the exact words from the PDF, at most ${CHECK_LIMITS.quote.toLocaleString("en-GB")} characters.`;
  if (typeof quote === "string" && (quoteText(quote).match(/[\p{L}\p{N}]+/gu) ?? []).length < CHECK_LIMITS.quoteWords) return `quote needs at least ${CHECK_LIMITS.quoteWords} words to count as evidence.`;
  if (page !== undefined && (typeof page !== "number" || !Number.isSafeInteger(page) || page < 1)) return "page must be a positive whole number: the PDF page, counting from 1.";
  if (claim !== undefined && (typeof claim !== "string" || claim.length > CHECK_LIMITS.claim)) return `claim must be the thesis sentence, at most ${CHECK_LIMITS.claim} characters.`;
  if (quote === undefined && (page !== undefined || claim !== undefined)) return "Give quote with page or claim; without a quote check_source checks only the record and the PDF.";
  return null;
}
