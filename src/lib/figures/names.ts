import type { FileType } from "./types";

const jpeg = (bytes: Uint8Array) => [255, 216, 255].every((byte, index) => bytes[index] === byte);
export const FORMATS: Readonly<Record<string, { type: FileType; label: string; includable: boolean; preview: "image" | "pdf" | "none"; magic: ((bytes: Uint8Array) => boolean) | null }>> = {
  png: { type: "png", label: "PNG", includable: true, preview: "image", magic: (bytes) => [137, 80, 78, 71, 13, 10, 26, 10].every((byte, index) => bytes[index] === byte) },
  jpg: { type: "jpg", label: "JPEG", includable: true, preview: "image", magic: jpeg },
  jpeg: { type: "jpg", label: "JPEG", includable: true, preview: "image", magic: jpeg },
  pdf: { type: "pdf", label: "PDF", includable: true, preview: "pdf", magic: (bytes) => new TextDecoder().decode(bytes.subarray(0, 1024)).includes("%PDF-") },
  gif: { type: "gif", label: "GIF", includable: false, preview: "image", magic: null },
  svg: { type: "svg", label: "SVG", includable: false, preview: "image", magic: null },
  eps: { type: "eps", label: "EPS", includable: false, preview: "none", magic: null },
};
const includable = Object.keys(FORMATS).filter((extension) => FORMATS[extension].includable);
// pdfLaTeX tries these in this order when an include names no extension.
export const TEX_SEARCH = ["pdf", "png", "jpg", "jpeg"] as const;
export const UPLOAD_LIMIT_BYTES = 8_000_000;
export const UPLOAD_LIMIT_TEXT = `${UPLOAD_LIMIT_BYTES / 1_000_000} MB`;
export const REQUEST_LIMIT_BYTES = 12_000_000;
const labels = [...new Set(includable.map((extension) => FORMATS[extension].label))];
export const INCLUDABLE_TEXT = `${labels.slice(0, -1).join(", ")} or ${labels.at(-1)}`;
export const UPLOAD_ACCEPT = includable.map((extension) => `.${extension}`).join(",");
export const NAME = new RegExp(`^[a-z0-9][a-z0-9-]{0,63}\\.(${includable.join("|")})$`);
export const FOLDER = /^(?:[a-z0-9][a-z0-9-]{0,63}(?:\/[a-z0-9][a-z0-9-]{0,63})?)?$/;
export const LABEL = /^(fig|tab):[a-z0-9]+(-[a-z0-9]+)*$/;
export const LISTED = new RegExp(`\\.(${Object.keys(FORMATS).join("|")})$`, "i");
export const INCLUDABLE = new RegExp(`\\.(${includable.join("|")})$`, "i");
// `%` and `#` change how TeX reads the argument of \includegraphics, and a space or a second dot changes how graphicx finds the extension.
export const PLAIN_PATH = new RegExp(`^(?:[A-Za-z0-9][A-Za-z0-9-]*/)*[A-Za-z0-9][A-Za-z0-9-]*\\.(${includable.join("|")})$`, "i");

export function figureHref(path: string, modified?: number): string {
  const encoded = path.split("/").map(encodeURIComponent).join("/");
  return `/figures/${encoded}${modified === undefined ? "" : `?v=${modified}`}`;
}

export function figurePreviewHref(filePath: string, modified?: number): string {
  return `/api/figures/preview?path=${encodeURIComponent(filePath)}${modified === undefined ? "" : `&v=${modified}`}`;
}

export function previewKindForPath(filePath: string): "image" | "pdf" | "none" {
  const match = LISTED.exec(filePath);
  return match ? FORMATS[match[1].toLowerCase()].preview : "none";
}

export function slug(name: string): string {
  return name.replace(/\.[^.]+$/, "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase()
    .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "") || "figure";
}
