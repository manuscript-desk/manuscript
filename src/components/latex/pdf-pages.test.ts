import type { PDFDocumentProxy } from "pdfjs-dist";
import { describe, expect, it } from "vitest";
import type { BuildId, SyncResult } from "@/lib/latex/types";
import { pdfSubset, sectionPages } from "./pdf-pages";

const build = "1760000000000-1" as BuildId;
const boxes = (...pages: number[]): SyncResult => ({ to: "pdf", boxes: pages.map((page) => ({ page, left: 0, top: 0, width: 1, height: 1 })), stale: false });

describe("section PDF pages", () => {
  it("takes every page between the two source positions and clips to the build", () => {
    expect(sectionPages(build, boxes(4, 5), boxes(7), 20)).toEqual({ build, first: 4, last: 7 });
    expect(sectionPages(build, boxes(2), boxes(100), 20)).toEqual({ build, first: 2, last: 20 });
  });
  it("requires a position for both source lines", () => {
    expect(sectionPages(build, boxes(), boxes(7), 20)).toBeNull();
    expect(sectionPages(build, boxes(4), { to: "nothing", reason: "No position." }, 20)).toBeNull();
  });
  it("projects original pages, labels and destinations into the subset", async () => {
    const original = {
      numPages: 6,
      title: "Thesis",
      getPage: async (page: number) => ({ pageNumber: page }),
      getPageIndex: async ({ num }: { num: number }) => num - 1,
      getPageLabels: async () => ["i", "ii", "1", "2", "3", "4"],
      getDestination: async (name: string) => name === "inside" ? [3, { name: "XYZ" }] : [0, { name: "XYZ" }],
      getMetadata() { return this.title; },
    };
    const subset = pdfSubset(original as unknown as PDFDocumentProxy, 3, 4);
    expect(subset.numPages).toBe(2);
    expect(await subset.getPage(1)).toEqual({ pageNumber: 3 });
    expect(await subset.getPage(2)).toEqual({ pageNumber: 4 });
    expect(await subset.getPageLabels()).toEqual(["1", "2"]);
    expect(await subset.getPageIndex({ num: 4, gen: 0 })).toBe(1);
    await expect(subset.getPageIndex({ num: 1, gen: 0 })).rejects.toThrow("outside the section");
    expect(await subset.getDestination("inside")).toEqual([1, { name: "XYZ" }]);
    expect(await subset.getDestination("outside")).toBeNull();
    expect(subset.getMetadata()).toBe("Thesis");
  });
});
