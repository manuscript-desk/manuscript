import { z } from "zod";
import fs from "node:fs/promises";
import path from "node:path";
import { MAX_OUTPUT_CHARS, truncate } from "@/lib/text-limit";
import { hostPolicy } from "@/lib/net/host-policy";
import { bibliographyScripts, type ScriptRunner } from "@/lib/bibliography/import";
import { parseLibrary } from "@/lib/bibliography/library";
import { researchBrowser, type BrowseResult, type ResearchBrowser } from "@/lib/browser/engine";
import { formatPageView, SIGN_IN_MESSAGE } from "@/lib/browser/page-view";
import { BrowserRefusal } from "@/lib/browser/refusal";
import type { Storage } from "@/lib/workspace";
import { addToLibrary, type LibraryAdd } from "./library";
import { recordForPdf } from "./check";
import { entryRoute, getPdf, NOT_PAGE_ENTRY, PDF_FAILED, PDF_ROUTES, PDF_RUNG_LABELS, type PdfOutcome, type PdfRoute, type PdfRung } from "./pdf";
import { parseSourceRef } from "./refs";
import { expectationError, type AddInput } from "./tools";

export function formatAdd(result: LibraryAdd, pdf?: PdfOutcome, route: PdfRoute = PDF_ROUTES.doi): string {
  if (result.status === "refused") return `Refused: ${result.message}`;
  const entry = `${result.status === "added" ? "Added" : "Already present"} with key ${result.key}. Cite it as \\cite{${result.key}}`;
  const head = [entry, ...(result.warnings ?? []).map((warning) => `Warning: ${warning}.`)].join("\n");
  if (!pdf) return head;
  if (pdf.status === "none") return `${head}\nPDF: ${route.missing}. ${pdf.reason}`;
  if (pdf.status === "refused") return `${head}\nPDF refused: ${pdf.reason}`;
  const doubtful = pdf.identity.state === "doubtful" ? ` FLAG: identity-doubtful. ${pdf.identity.reasons.join(" ")}` : "";
  const active = pdf.flags.includes("active-content") ? " FLAG: active-content." : "";
  const attached = pdf.flags.includes("embedded-file") ? " Note: embedded-file." : "";
  if (route.copy) return `${head}\nPDF: ${route.copy} ${pdf.status} at ${pdf.path}.${doubtful}${active}${attached}`;
  const via = pdf.status === "present" ? "" : ` (${PDF_RUNG_LABELS[pdf.via]})`;
  return `${head}\nPDF: ${pdf.status} at ${pdf.path}${via}; ${pdf.identity.state}.${doubtful}${active}${attached}`;
}

export type BrowseEngine = Pick<ResearchBrowser, "openPage" | "follow" | "click" | "typeSearch">;
export const BROWSE_FAILED = "The research browser step failed.";

export function formatBrowse(result: BrowseResult): { text: string; isError: boolean } {
  if (result.kind === "sign-in") return { text: result.note ? `${SIGN_IN_MESSAGE} ${result.note}` : SIGN_IN_MESSAGE, isError: false };
  if (result.kind === "view") return { text: formatPageView(result.view, result.note), isError: false };
  return { text: result.view ? formatPageView(result.view, `Refused: ${result.message}`) : `Refused: ${result.message}`, isError: true };
}

export async function runBrowse(options: { root: string; browser?: BrowseEngine }, body: (engine: BrowseEngine) => Promise<BrowseResult>): Promise<{ text: string; ok: boolean }> {
  let reply: { text: string; isError: boolean };
  try { reply = formatBrowse(await body(options.browser ?? researchBrowser(options.root))); }
  catch (error) { reply = { text: `Refused: ${error instanceof BrowserRefusal ? error.message : BROWSE_FAILED}`, isError: true }; }
  return { text: truncate(reply.text, MAX_OUTPUT_CHARS), ok: !reply.isError };
}

export interface AddSourceOptions {
  root: string; storage?: Storage; runId: string; signal: AbortSignal; scripts?: ScriptRunner; pdfRungs?: readonly PdfRung[]; quarantineRoot?: string; onWrite(rel: string): void;
}

export const ADD_SOURCE_INPUT = z.strictObject({
  ref: z.string(),
  expect: z.strictObject({ title: z.string(), author: z.string().optional() }).refine((value) => !expectationError(value)),
});

export async function runAddSource(options: AddSourceOptions, { ref, expect }: AddInput): Promise<{ text: string; ok: boolean }> {
  let result: LibraryAdd;
  let pdf: PdfOutcome | undefined;
  let route: PdfRoute | undefined;
  try {
    const policy = hostPolicy();
    const parsed = parseSourceRef(ref, (raw) => policy.allowsUrl(raw, "fetch") !== null);
    const scripts = options.scripts ?? bibliographyScripts(options.root, policy.readPaperHosts(), options.signal);
    const error = expectationError(expect);
    result = !parsed.ok ? { status: "refused", message: parsed.message } : error ? { status: "refused", message: error } : await addToLibrary({ ...options, ref: parsed.value, expect, scripts });
    if (result.status !== "refused" && parsed.ok) {
      route = PDF_ROUTES[parsed.value.kind];
      try {
        const key = result.key;
        const library = parseLibrary(await fs.readFile(path.join(options.root, "references/library.bib"), "utf8"));
        const entry = library.entries.find((entry) => entry.key === key);
        pdf = !entry ? { status: "refused", reason: "The imported entry is no longer present." }
          // A DOI and an arXiv id take different rungs but the same identity rule, which is what check_source applies to the entry.
          : entryRoute(entry).identity !== route.identity ? { status: "none", reason: NOT_PAGE_ENTRY }
          : await getPdf(parsed.value, key, recordForPdf(entry), options, options.pdfRungs);
      } catch {
        pdf = { status: "refused", reason: PDF_FAILED };
      }
    }
  } catch (error) {
    result = { status: "refused", message: error instanceof Error ? error.message : String(error) };
  }
  return { text: truncate(formatAdd(result, pdf, route), MAX_OUTPUT_CHARS), ok: result.status !== "refused" };
}
