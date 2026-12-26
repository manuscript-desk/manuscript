import { TEX_SEARCH } from "./names";
import type { FigurePath, Include, ScannedSource } from "./types";

function normalise(value: string): string {
  const parts: string[] = [];
  for (const part of value.split("/")) {
    if (!part || part === ".") continue;
    if (part === ".." && parts.length && parts.at(-1) !== "..") parts.pop();
    else parts.push(part);
  }
  return parts.join("/");
}

export function graphicPaths(sources: ScannedSource[]): string[] {
  const preamble = sources.find((source) => source.path === "thesis/preamble.tex");
  const main = sources.find((source) => source.path === "thesis/main.tex");
  return main?.graphics.length ? main.graphics : preamble?.graphics ?? [];
}

export function includeCandidates(raw: string, graphics: string[]): string[] {
  if (/[\\#\0]/.test(raw)) return [];
  const extensions = /\.[^/]+$/.test(raw) ? [""] : TEX_SEARCH.map((extension) => `.${extension}`);
  return ["", ...graphics].flatMap((directory) => extensions.map((extension) => normalise(`thesis/${directory}/${raw}${extension}`)));
}

export function resolveInclude(raw: string, files: Set<string>, graphics: string[]): { file: Include["file"]; caseMismatch: FigurePath | null } {
  if (/[\\#]/.test(raw)) return { file: { kind: "macro" }, caseMismatch: null };
  const candidates = includeCandidates(raw, graphics);
  const exact = candidates.find((candidate) => files.has(candidate));
  const actual = exact ?? candidates.map((candidate) => [...files].find((file) => file.toLowerCase() === candidate.toLowerCase())).find(Boolean);
  if (!actual) return { file: { kind: "missing" }, caseMismatch: null };
  const file: Include["file"] = actual.startsWith("figures/") ? { kind: "library", path: actual.slice(8) as FigurePath } : { kind: "outside", path: actual };
  return { file, caseMismatch: !exact && file.kind === "library" ? file.path : null };
}
