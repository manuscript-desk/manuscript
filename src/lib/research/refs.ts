import { normaliseDoi } from "@/lib/bibliography/library";

export type SourceRef =
  | { kind: "doi"; doi: string }
  | { kind: "arxiv"; id: string; doi: string }
  | { kind: "page"; url: string };

export type ParsedSourceRef = { ok: true; value: SourceRef } | { ok: false; message: string };
export type AllowsReadUrl = (raw: unknown) => boolean;

const ARXIV = /^(?:arxiv:|https?:\/\/(?:www\.)?arxiv\.org\/abs\/)?(\d{4}\.\d{4,5}(?:v\d+)?|[a-z-]+(?:\.[A-Z]{2})?\/\d{7}(?:v\d+)?)\/?$/i;

export function parseSourceRef(raw: unknown, allowsReadUrl: AllowsReadUrl): ParsedSourceRef {
  const invalid: ParsedSourceRef = { ok: false, message: "That is not a DOI, arXiv id or link." };
  if (typeof raw !== "string" || !raw.trim()) return invalid;
  let text = raw.trim();
  let link: URL | undefined;
  if (/^https?:\/\//i.test(text)) {
    try { link = new URL(text); } catch { return invalid; }
    if (link.search) return { ok: false, message: "Source links must have no query string." };
    if (link.username || link.password || text.includes("\\")) return { ok: false, message: "Source links must have no credentials or backslash." };
    text = text.split("#", 1)[0];
  }
  const arxiv = ARXIV.exec(text);
  if (arxiv) {
    const id = arxiv[1].toLowerCase();
    return { ok: true, value: { kind: "arxiv", id, doi: `10.48550/arxiv.${id}` } };
  }
  let candidate: string | undefined;
  if (/^(?:doi:|10\.)/i.test(text)) candidate = text.replace(/^doi:/i, "");
  else if (link && /^(?:dx\.)?doi\.org$/i.test(link.hostname)) {
    try { candidate = decodeURIComponent(link.pathname.slice(1)); } catch { return invalid; }
  }
  if (candidate !== undefined) {
    if (/\s/.test(candidate)) return { ok: false, message: "DOIs must contain no whitespace." };
    if (candidate.length > 200) return { ok: false, message: "DOIs must be at most 200 characters." };
    const doi = normaliseDoi(candidate);
    return doi ? { ok: true, value: { kind: "doi", doi } } : invalid;
  }
  if (!link) return invalid;
  if (text.length > 300) return { ok: false, message: "Source links must be at most 300 characters." };
  if (link.protocol !== "https:") return { ok: false, message: "Page links must use https." };
  if (!allowsReadUrl(text)) return { ok: false, message: "That host is not allowed by MANUSCRIPT_WEB_HOSTS." };
  return { ok: true, value: { kind: "page", url: new URL(text).href } };
}

export function refText(ref: SourceRef): string {
  return ref.kind === "page" ? ref.url : ref.doi;
}
