import type { PDFDocumentProxy } from "pdfjs-dist";
import type { BuildId, SyncResult } from "@/lib/latex/types";

export interface PdfPages { build: BuildId; first: number; last: number }

export function sectionPages(build: BuildId, first: SyncResult, last: SyncResult, count: number): PdfPages | null {
  if (first.to !== "pdf" || last.to !== "pdf" || !first.boxes.length || !last.boxes.length) return null;
  const pages = [...first.boxes, ...last.boxes].map((box) => box.page);
  return { build, first: Math.max(1, Math.min(count, Math.min(...pages))), last: Math.max(1, Math.min(count, Math.max(...pages))) };
}

export function pdfSubset(pdf: PDFDocumentProxy, first: number, last: number): PDFDocumentProxy {
  const destination = (value: unknown[]) => {
    if (typeof value[0] !== "number") return value;
    if (value[0] < first - 1 || value[0] >= last) return null;
    return [value[0] - first + 1, ...value.slice(1)];
  };
  return new Proxy(pdf, { get(target, key) {
    switch (key) {
      case "numPages": return last - first + 1;
      case "getPage": return (number: number) => target.getPage(number + first - 1);
      case "getPageIndex": return async (ref: Parameters<PDFDocumentProxy["getPageIndex"]>[0]) => {
        const index = await target.getPageIndex(ref);
        if (index < first - 1 || index >= last) throw new Error("This link is outside the section.");
        return index - first + 1;
      };
      case "getPageLabels": return async () => (await target.getPageLabels())?.slice(first - 1, last) ?? null;
      case "getDestination": return async (name: string) => {
        const value = await target.getDestination(name);
        return value ? destination(value) : null;
      };
      default: {
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    }
  } });
}
