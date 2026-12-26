import { z } from "zod";

export const PDF_LINK_WORLD = "manuscript-pdf-link";

// Runs in an isolated world of a cookie-less page and returns only the page title and its citation_pdf_url, never other text or values.
export const PDF_LINK = String.raw`(() => {
  const meta = document.querySelector('meta[name="citation_pdf_url" i]');
  const raw = meta ? meta.getAttribute("content") : null;
  let pdf = null;
  if (raw) { try { pdf = new URL(raw.trim(), document.baseURI).href; } catch {} }
  return { pdf: pdf && pdf.length <= 2048 ? pdf : null, title: (document.title || "").replace(/\s+/g, " ").trim().slice(0, 120) };
})()`;
export const pdfLinkResult = z.object({ pdf: z.string().max(2048).nullable(), title: z.string().max(120) }).strict();

// The result names a known kind of page instead of quoting its title, so a page's title never reaches the agent.
const PAGE_KINDS: readonly [RegExp, string][] = [
  [/just a moment|attention required|cloudflare/i, "a Cloudflare check"],
  [/captcha|checking your browser|verify (?:that )?you are (?:a )?human|are you a robot/i, "a CAPTCHA check"],
  [/preparing to download/i, "a download page"],
  [/access denied|forbidden|not authori[sz]ed/i, "an access-denied page"],
];
export function pageKind(title: string): string {
  return PAGE_KINDS.find(([pattern]) => pattern.test(title))?.[1] ?? "a page";
}

export const DOWNLOAD_LIMITS = { bytes: 100 * 1024 * 1024, totalMs: 120_000, startMs: 10_000, copies: 4 } as const;

const guid = z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);
export const downloadBegin = z.object({ frameId: z.string().min(1).max(256), guid, url: z.string().max(8192), suggestedFilename: z.string().max(1024) });
export const downloadProgress = z.object({
  guid, totalBytes: z.number().nonnegative(), receivedBytes: z.number().nonnegative(), state: z.enum(["inProgress", "completed", "canceled"]), filePath: z.string().max(4096).optional(),
});
export type DownloadBegin = z.infer<typeof downloadBegin>;
export type DownloadProgress = z.infer<typeof downloadProgress>;

// Chrome names each file by its guid, so the suggested name is never used; it reports separators as "_", so "../x" arrives as "_.._x".
export function namedWithPath(name: string): boolean {
  return /[/\\\x00-\x1f]/.test(name) || name.startsWith(".") || /(?:^|[_/\\])\.\.(?:[_/\\]|$)/.test(name);
}

export function openCopyUrls(raw: readonly unknown[], allowed: (url: string) => boolean, limit: number = DOWNLOAD_LIMITS.copies * 4): string[] {
  const copies: string[] = [];
  for (const value of raw) {
    if (typeof value !== "string" || value.length > 2048) continue;
    let url: URL;
    try { url = new URL(value); } catch { continue; }
    if (url.protocol !== "https:" || url.port || url.username || url.password || !allowed(value)) continue;
    url.hash = "";
    if (!copies.includes(url.href)) copies.push(url.href);
    if (copies.length >= limit) break;
  }
  return copies;
}
