// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { FigureFile, FigurePath } from "@/lib/figures/types";
import { FigurePreview } from "./figure-preview";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const file: FigureFile = {
  path: "nested/first page.PDF" as FigurePath,
  type: "pdf",
  bytes: 4096,
  modifiedMs: 1000,
  origin: null,
};

it("shows a lazy PDF image with a loading skeleton, white background, fixed aspect ratio when expanded, and retries failed previews on URL change", () => {
  const { container, rerender } = render(<FigurePreview file={file} />);
  const preview = () => container.querySelector<HTMLElement>("[data-slot='figure-preview']")!;
  const image = () => container.querySelector("img");
  const initialImage = image();
  expect(preview().className).toContain("bg-white");
  expect(preview().className).toContain("h-12 w-16");
  expect(container.querySelector("[data-slot='skeleton']")).toBeTruthy();
  expect(screen.queryByText("PDF")).toBeNull();
  expect(initialImage?.getAttribute("src")).toBe("/api/figures/preview?path=nested%2Ffirst%20page.PDF&v=1000");
  expect(initialImage?.getAttribute("loading")).toBe("lazy");
  expect(initialImage?.getAttribute("decoding")).toBe("async");

  rerender(<FigurePreview file={{ ...file }} expanded />);
  expect(image()).toBe(initialImage);
  expect(preview().className).toContain("aspect-[4/3]");
  expect(preview().className).toContain("bg-white");

  fireEvent.load(image()!);
  expect(container.querySelector("[data-slot='skeleton']")).toBeNull();

  fireEvent.error(image()!);
  expect(screen.getByText("PDF")).toBeTruthy();
  expect(container.querySelector("[data-slot='figure-fallback']")).toBeTruthy();
  expect(container.querySelector("[data-slot='skeleton']")).toBeNull();
  expect(image()).toBeNull();
  rerender(<FigurePreview file={{ ...file }} expanded />);
  expect(screen.getByText("PDF")).toBeTruthy();
  expect(image()).toBeNull();

  rerender(<FigurePreview file={{ ...file, modifiedMs: 1001 }} />);
  expect(image()?.getAttribute("src")).toBe("/api/figures/preview?path=nested%2Ffirst%20page.PDF&v=1001");
  expect(container.querySelector("[data-slot='skeleton']")).toBeTruthy();
  expect(screen.queryByText("PDF")).toBeNull();
});

it("still renders a PNG directly as a lazy, versioned fill image with a loading skeleton", async () => {
  const { container } = render(<FigurePreview file={{ ...file, path: "nested/old figure.png" as FigurePath, type: "png" }} />);
  const img = container.querySelector("img");
  expect(container.querySelector("[data-slot='skeleton']")).toBeTruthy();
  const resolved = new URL(img?.getAttribute("src") ?? "", "http://localhost:3000");
  expect(`${resolved.pathname}${resolved.search}`).toBe("/figures/nested/old%20figure.png?v=1000");
  expect(img?.getAttribute("loading")).toBe("lazy");
  expect(img?.getAttribute("data-nimg")).toBe("fill");
  expect(img?.getAttribute("width")).toBeNull();
  expect(img?.getAttribute("height")).toBeNull();
  fireEvent.load(img!);
  await waitFor(() => expect(container.querySelector("[data-slot='skeleton']")).toBeNull());
});

it("distinguishes missing figure files from loading thumbnails", () => {
  const { container } = render(<FigurePreview include={{ raw: "missing.png", line: 1, file: { kind: "missing" } }} />);
  expect(container.querySelector("[data-slot='figure-missing']")).toBeTruthy();
  expect(container.querySelector("[data-slot='skeleton']")).toBeNull();
  expect(screen.getByText("File missing")).toBeTruthy();
});

it.each([
  [503, "Preview temporarily unavailable"],
  [422, "Could not render this PDF"],
  [404, "File missing"],
] as const)("classifies HTTP %s on expanded PDF failure and offers Retry and Open file without probing on load", async (status, message) => {
  const probe = vi.fn(async () => new Response(null, { status }));
  vi.stubGlobal("fetch", probe);

  const { container } = render(<FigurePreview file={file} expanded />);
  const initialImg = container.querySelector("img")!;
  fireEvent.load(initialImg);
  expect(probe).not.toHaveBeenCalled();

  fireEvent.error(initialImg);
  await waitFor(() => expect(screen.getByText(message)).toBeTruthy());
  expect(probe).toHaveBeenCalledTimes(1);

  const openLink = screen.getByRole("link", { name: "Open file" });
  expect(openLink.getAttribute("href")).toBe("/figures/nested/first%20page.PDF?v=1000");
  expect(openLink.getAttribute("target")).toBe("_blank");

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const retriedImg = container.querySelector("img");
  expect(retriedImg?.getAttribute("src")).toBe("/api/figures/preview?path=nested%2Ffirst%20page.PDF&v=1000&retry=1");
});

it("surfaces cooldown and busy 503 headers on expanded PDF failure and supports Retry", async () => {
  const probe = vi.fn()
    .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "x-preview-reason": "cooldown", "retry-after": "42" } }))
    .mockResolvedValueOnce(new Response(null, { status: 503, headers: { "x-preview-reason": "busy" } }));
  vi.stubGlobal("fetch", probe);

  const { container } = render(<FigurePreview file={file} expanded />);
  fireEvent.error(container.querySelector("img")!);
  await waitFor(() => expect(screen.getByText("Preview paused briefly after a helper error. Try again in about 42s.")).toBeTruthy());

  fireEvent.click(screen.getByRole("button", { name: "Retry" }));
  const retriedImg = container.querySelector("img")!;
  expect(retriedImg.getAttribute("src")).toBe("/api/figures/preview?path=nested%2Ffirst%20page.PDF&v=1000&retry=1");

  fireEvent.error(retriedImg);
  await waitFor(() => expect(screen.getByText("Preview queue is busy. Try again in a moment.")).toBeTruthy());
});
