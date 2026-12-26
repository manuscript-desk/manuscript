import { describe, expect, it } from "vitest";
import { figureHref, figurePreviewHref, FORMATS, INCLUDABLE_TEXT, previewKindForPath, TEX_SEARCH } from "./names";
import { includeCandidates, resolveInclude } from "./resolve";

it.each([
  ["nested/figure.pdf", "pdf"],
  ["nested/figure.png", "image"],
  ["nested/figure.PDF", "pdf"],
  ["nested/figure.tex", "none"],
  ["nested/figure", "none"],
])("selects the preview kind for %s", (path, kind) => {
  expect(previewKindForPath(path)).toBe(kind);
});

it("encodes each path segment before appending the version", () => {
  const path = "old figures/plot #2?.PDF";
  expect(figureHref(path)).toBe("/figures/old%20figures/plot%20%232%3F.PDF");
  expect(figureHref(path, 0)).toBe("/figures/old%20figures/plot%20%232%3F.PDF?v=0");
});

it("encodes a figures-relative path as one preview query value and preserves version zero", () => {
  const file = "old figures/plot #2?.PDF";
  expect(figurePreviewHref(file)).toBe("/api/figures/preview?path=old%20figures%2Fplot%20%232%3F.PDF");
  expect(figurePreviewHref(file, 0)).toBe("/api/figures/preview?path=old%20figures%2Fplot%20%232%3F.PDF&v=0");
});

describe("figure resolution", () => {
  const graphics = ["../figures/", "../figures/second/"];
  it("tries pdfLaTeX extensions in order and respects the directory order", () => {
    expect(resolveInclude("a", new Set(["figures/a.png", "figures/a.pdf"]), graphics).file).toEqual({ kind: "library", path: "a.pdf" });
    expect(resolveInclude("a", new Set(["thesis/a.png", "figures/a.pdf"]), graphics).file).toEqual({ kind: "outside", path: "thesis/a.png" });
    expect(resolveInclude("b", new Set(["figures/second/b.jpeg"]), graphics).file).toEqual({ kind: "library", path: "second/b.jpeg" });
  });
  it("requires the given extension and reports missing files, macro paths and outside hits", () => {
    expect(resolveInclude("a.jpg", new Set(["figures/a.png"]), graphics).file.kind).toBe("missing");
    expect(resolveInclude("\\image", new Set(), graphics).file.kind).toBe("macro");
    expect(resolveInclude("../other/a.pdf", new Set(["other/a.pdf"]), graphics).file).toEqual({ kind: "outside", path: "other/a.pdf" });
  });
  it("reports a case-only match without confusing it with an exact match", () => {
    expect(resolveInclude("a.png", new Set(["figures/A.PNG"]), graphics)).toEqual({ file: { kind: "library", path: "A.PNG" }, caseMismatch: "A.PNG" });
    expect(resolveInclude("A.PNG", new Set(["figures/A.PNG"]), graphics).caseMismatch).toBeNull();
  });
});
it("searches exactly the includable formats, in pdfLaTeX's order", () => {
  expect([...TEX_SEARCH].sort()).toEqual(Object.keys(FORMATS).filter((extension) => FORMATS[extension].includable).sort());
  expect(includeCandidates("one", [])).toEqual(["thesis/one.pdf", "thesis/one.png", "thesis/one.jpg", "thesis/one.jpeg"]);
  expect(INCLUDABLE_TEXT).toBe("PNG, JPEG or PDF");
});
