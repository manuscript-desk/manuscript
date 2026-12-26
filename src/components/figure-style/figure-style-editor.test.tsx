// @vitest-environment jsdom
import "@/test/dom";

import fs from "node:fs";
import path from "node:path";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NATURE_STYLE, presetStyle } from "@/lib/figure-style/schema";
import { FigureStyleEditor } from "./figure-style-editor";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("FigureStyleEditor", () => {
  it("renders Nature Portfolio defaults, compliance checks and matplotlib output", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);

    expect(screen.getByRole("heading", { name: "Figure Style" })).toBeTruthy();
    expect(screen.getByRole("img", { name: /Live figure specimen using Nature Portfolio/ })).toBeTruthy();
    expect(screen.getByText("Final print text size (5–7 pt)")).toBeTruthy();
    expect(screen.getByText(/pdf\.fonttype: 42/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Save style" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("button", { name: "Revert" }).hasAttribute("disabled")).toBe(true);
  });

  it("shows Save Nature seed when seeded and clears dirty state after a successful PUT", async () => {
    const oxford = presetStyle("academic-thesis");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ spec: oxford, revision: "rev-2", seeded: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={true} initialRevision={null} />);
    expect(screen.getByRole("button", { name: "Save Nature seed" }).hasAttribute("disabled")).toBe(false);

    fireEvent.click(screen.getByRole("button", { name: "Academic Thesis (A4)" }));
    const saveButton = screen.getByRole("button", { name: "Save style" });
    expect(saveButton.hasAttribute("disabled")).toBe(false);

    fireEvent.click(saveButton);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/figure-style");
    expect(init?.method).toBe("PUT");
    const sent = JSON.parse(String(init?.body)) as { spec: { preset: string; dimensions: { doubleColumnMm: number } } };
    expect(sent.spec.preset).toBe("academic-thesis");
    expect(sent.spec.dimensions.doubleColumnMm).toBe(150);

    await waitFor(() => {
      expect(screen.getByRole("button", { name: "Save style" }).hasAttribute("disabled")).toBe(true);
      expect(screen.getByRole("button", { name: "Revert" }).hasAttribute("disabled")).toBe(true);
    });
  });

  it("edits a dimension field and restores the original value on Revert", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);
    const singleInput = screen.getByLabelText(/Single column/) as HTMLInputElement;
    expect(singleInput.value).toBe("89");

    fireEvent.change(singleInput, { target: { value: "85" } });
    expect(singleInput.value).toBe("85");
    const revertButton = screen.getByRole("button", { name: "Revert" });
    expect(revertButton.hasAttribute("disabled")).toBe(false);

    fireEvent.click(revertButton);
    expect(singleInput.value).toBe("89");
    expect(revertButton.hasAttribute("disabled")).toBe(true);
  });

  it("shows an inline error alert and keeps unsaved changes when PUT fails", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ error: "Another write is in progress (sec:intro). Try again.", held: true }), {
        status: 409,
        headers: { "content-type": "application/json" },
      }),
    );

    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Academic Thesis (A4)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save style" }));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("Another write is in progress");
    expect(screen.getByRole("button", { name: "Save style" }).hasAttribute("disabled")).toBe(false);
  });

  it("sends base revision, handles a 409 revision conflict and displays corrupt-file recovery errors", async () => {
    const diskSpec = presetStyle("nature-npg");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          error: "figures/style.json changed on disk since this page loaded. Reload or overwrite.",
          conflict: true,
          current: { spec: diskSpec, revision: "rev-disk", seeded: false },
        }),
        { status: 409, headers: { "content-type": "application/json" } },
      ),
    );

    render(
      <FigureStyleEditor
        initial={NATURE_STYLE}
        initialSeeded={false}
        initialRevision="rev-stale"
        initialError="figures/style.json is not valid JSON."
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("figures/style.json is not valid JSON.");
    expect(alert.textContent).not.toContain("without a conflict check");

    fireEvent.click(screen.getByRole("button", { name: "Academic Thesis (A4)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save style" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as { base?: string };
    expect(sent.base).toBe("rev-stale");

    const loadDisk = await screen.findByRole("button", { name: "Load disk version" });
    fireEvent.click(loadDisk);
    expect(screen.getByRole("button", { name: "Nature NPG (Editorial Palette)" }).getAttribute("aria-pressed")).toBe("true");
  });

  it("overwrites the disk version with its revision after a 409 conflict and clears the alert", async () => {
    const diskSpec = presetStyle("nature-npg");
    const oxford = presetStyle("academic-thesis");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(
        new Response(
          JSON.stringify({
            error: "figures/style.json changed on disk since this page loaded. Reload or overwrite.",
            conflict: true,
            current: { spec: diskSpec, revision: "rev-disk", seeded: false },
          }),
          { status: 409, headers: { "content-type": "application/json" } },
        ),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ spec: oxford, revision: "rev-overwrite", seeded: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        }),
      );

    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-stale" />);
    fireEvent.click(screen.getByRole("button", { name: "Academic Thesis (A4)" }));
    fireEvent.click(screen.getByRole("button", { name: "Save style" }));

    const overwrite = await screen.findByRole("button", { name: "Overwrite disk version" });
    fireEvent.click(overwrite);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    const secondSent = JSON.parse(String(fetchMock.mock.calls[1][1]?.body)) as {
      spec: { preset: string };
      base?: string;
    };
    expect(secondSent.base).toBe("rev-disk");
    expect(secondSent.spec.preset).toBe("academic-thesis");
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("omits base when saving after a corrupt-file initialError with null initialRevision", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify({ spec: NATURE_STYLE, revision: "rev-recovered", seeded: false }), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
    );

    render(
      <FigureStyleEditor
        initial={NATURE_STYLE}
        initialSeeded={true}
        initialRevision={null}
        initialError="figures/style.json is not valid JSON."
      />,
    );
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("figures/style.json is not valid JSON.");
    expect(alert.textContent).toContain("without a conflict check");

    fireEvent.click(screen.getByRole("button", { name: "Save Nature seed" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const sent = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)) as Record<string, unknown>;
    expect("base" in sent).toBe(false);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("shows an error alert and disables Copy instead of crashing when a font contains a colon", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} />);
    const fontInput = screen.getByLabelText(/Sans-serif font stack/) as HTMLInputElement;

    fireEvent.change(fontInput, { target: { value: "Arial:x" } });
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toContain("Invalid figure style");
    expect(screen.getByRole("button", { name: "Copy" }).hasAttribute("disabled")).toBe(true);
  });
  it("names the failing field when the Academic Thesis preset exceeds Nature's height limit", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);
    fireEvent.click(screen.getByRole("button", { name: "Academic Thesis (A4)" }));

    const check = screen.getByText("Column geometry (<= 89 / 183 mm, height <= 170 mm)").closest("li")!;
    expect(check.textContent).toContain("maxHeightMm: 200 mm exceeds Nature's 170 mm height limit");
    expect(check.textContent).not.toMatch(/72|150/);
    expect(check.textContent).not.toContain("column limits");
  });

  it("does not snap a cleared number field to zero", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);
    const single = screen.getByLabelText(/Single column/) as HTMLInputElement;

    fireEvent.change(single, { target: { value: "" } });
    expect(single.value).toBe("");
    expect(screen.getByRole("button", { name: "Revert" }).hasAttribute("disabled")).toBe(true);
    expect(screen.getByRole("img", { name: /Live figure specimen/ })).toBeTruthy();

    fireEvent.change(single, { target: { value: "85" } });
    expect(single.value).toBe("85");
    fireEvent.blur(single);
    expect(single.value).toBe("85");

    fireEvent.change(single, { target: { value: "" } });
    fireEvent.blur(single);
    expect(single.value).toBe("85");
  });

  it("lets the font stack be cleared while keeping the last valid fonts", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} />);
    const fontInput = screen.getByLabelText(/Sans-serif font stack/) as HTMLInputElement;

    fireEvent.change(fontInput, { target: { value: "" } });
    expect(fontInput.value).toBe("");
    expect(screen.getByRole("button", { name: "Revert" }).hasAttribute("disabled")).toBe(true);

    fireEvent.blur(fontInput);
    expect(fontInput.value).toBe(NATURE_STYLE.typography.fontFamily.join(", "));
  });

  it("shows human labels in every select", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} />);
    const text = (name: string) => screen.getByRole("combobox", { name }).textContent;
    expect(text("Panel label case")).toContain("a, b, c (Nature)");
    expect(text("Panel label weight")).toContain("Bold");
    expect(text("Tick direction")).toContain("Outward");
    expect(text("Grid lines")).toContain("None (Nature)");
    expect(text("Preferred format")).toContain("PDF");
  });

  it("scales the specimen with the chosen column width", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} />);
    const frame = () => screen.getByRole("img", { name: /Live figure specimen/ }).closest("[data-specimen-frame]") as HTMLElement;
    const doubleWidth = frame().style.maxWidth;
    fireEvent.click(screen.getByRole("button", { name: "89 mm" }));
    const singleWidth = frame().style.maxWidth;
    expect(doubleWidth).toBe("100%");
    expect(parseFloat(singleWidth)).toBeCloseTo((89 / 183) * 100, 0);
  });

  it("warns before the page unloads while there are unsaved edits", () => {
    render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} />);
    const clean = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(clean);
    expect(clean.defaultPrevented).toBe(false);

    fireEvent.change(screen.getByLabelText(/Single column/), { target: { value: "85" } });
    const dirty = new Event("beforeunload", { cancelable: true });
    window.dispatchEvent(dirty);
    expect(dirty.defaultPrevented).toBe(true);
  });

  it("keeps the save header and specimen preview in bounded sticky containers separate from checklist and exports", () => {
    const { container } = render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);
    const header = container.querySelector('[data-slot="figure-style-header"]') as HTMLElement;
    expect(header.className).toContain("sticky");
    expect(header.className).toContain("top-0");
    expect(header.contains(screen.getByRole("button", { name: "Revert" }))).toBe(true);
    expect(header.contains(screen.getByRole("button", { name: "Save style" }))).toBe(true);

    const specimenPanel = container.querySelector('[data-slot="specimen-panel"]') as HTMLElement;
    const stickyColumn = specimenPanel.parentElement as HTMLElement;
    expect(stickyColumn.className).toContain("lg:sticky");
    expect(stickyColumn.contains(screen.getByRole("img", { name: /Live figure specimen/ }))).toBe(true);
    expect(stickyColumn.contains(screen.getByRole("switch", { name: "Greyscale proof" }))).toBe(true);
    expect(stickyColumn.contains(screen.getByRole("region", { name: "Nature guidelines check" }))).toBe(false);
    expect(stickyColumn.contains(screen.getByRole("region", { name: "Generated artefacts" }))).toBe(false);
  });

  it("scrolls to and focuses the Specimen preview heading on Jump to specimen", () => {
    const { container } = render(<FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />);
    const specimenPanel = container.querySelector('[data-slot="specimen-panel"]') as HTMLElement;
    const scrollIntoView = vi.fn();
    specimenPanel.scrollIntoView = scrollIntoView;
    const matchMedia = vi.fn().mockReturnValue({ matches: false });
    vi.stubGlobal("matchMedia", matchMedia);

    const jumpButton = screen.getByRole("button", { name: "Jump to specimen" });
    fireEvent.click(jumpButton);

    const heading = screen.getByRole("heading", { name: "Specimen preview" });
    expect(heading.getAttribute("tabindex")).toBe("-1");
    expect(document.activeElement).toBe(heading);
    expect(scrollIntoView).toHaveBeenCalledWith({ behavior: "smooth", block: "start" });

    matchMedia.mockReturnValue({ matches: true });
    fireEvent.click(jumpButton);
    expect(scrollIntoView).toHaveBeenLastCalledWith({ behavior: "auto", block: "start" });

    const focusables = Array.from(specimenPanel.querySelectorAll<HTMLElement>("button, [role='switch'], [tabindex]"));
    const headingIndex = focusables.indexOf(heading);
    expect(focusables[headingIndex + 1]?.textContent).toBe("89 mm");
    vi.unstubAllGlobals();
  });

  it("scrolls only the figure-style scroll container and avoids nested main landmarks", () => {
    const { container } = render(
      <div data-slot="figure-style-scroll">
        <FigureStyleEditor initial={NATURE_STYLE} initialSeeded={false} initialRevision="rev-1" />
      </div>,
    );
    expect(container.querySelector("main")).toBeNull();

    const scroller = container.querySelector('[data-slot="figure-style-scroll"]') as HTMLElement;
    const header = container.querySelector('[data-slot="figure-style-header"]') as HTMLElement;
    const specimenPanel = container.querySelector('[data-slot="specimen-panel"]') as HTMLElement;
    const scrollTo = vi.fn();
    const scrollIntoView = vi.fn();
    scroller.scrollTo = scrollTo;
    specimenPanel.scrollIntoView = scrollIntoView;
    Object.defineProperty(scroller, "scrollTop", { configurable: true, value: 120 });
    vi.spyOn(scroller, "getBoundingClientRect").mockReturnValue({ top: 48, bottom: 900, left: 0, right: 390, width: 390, height: 852, x: 0, y: 48, toJSON: () => ({}) });
    vi.spyOn(header, "getBoundingClientRect").mockReturnValue({ top: 48, bottom: 132, left: 0, right: 390, width: 390, height: 84, x: 0, y: 48, toJSON: () => ({}) });
    vi.spyOn(specimenPanel, "getBoundingClientRect").mockReturnValue({ top: 1648, bottom: 2048, left: 0, right: 390, width: 390, height: 400, x: 0, y: 1648, toJSON: () => ({}) });

    const matchMedia = vi.fn().mockReturnValue({ matches: false });
    vi.stubGlobal("matchMedia", matchMedia);

    fireEvent.click(screen.getByRole("button", { name: "Jump to specimen" }));
    expect(scrollIntoView).not.toHaveBeenCalled();
    expect(scrollTo).toHaveBeenCalledWith({ top: 1620, behavior: "smooth" });
    expect(document.activeElement).toBe(screen.getByRole("heading", { name: "Specimen preview" }));

    matchMedia.mockReturnValue({ matches: true });
    fireEvent.click(screen.getByRole("button", { name: "Jump to specimen" }));
    expect(scrollTo).toHaveBeenLastCalledWith({ top: 1620, behavior: "auto" });
    vi.unstubAllGlobals();
  });

  it("keeps outer app shell and figure-style scroll container strictly bounded", () => {
    const srcRoot = path.resolve(import.meta.dirname, "../..");
    const layoutSource = fs.readFileSync(path.join(srcRoot, "app/layout.tsx"), "utf8");
    const windowSource = fs.readFileSync(path.join(srcRoot, "components/writing/window.tsx"), "utf8");
    const pageSource = fs.readFileSync(path.join(srcRoot, "app/figure-style/page.tsx"), "utf8");

    expect(layoutSource).toMatch(/SidebarProvider[^>]*className="[^"]*\bh-svh\b[^"]*\boverflow-hidden\b/);
    expect(layoutSource).toMatch(/SidebarInset[^>]*className="[^"]*\bmin-h-0\b[^"]*\boverflow-hidden\b/);
    expect(windowSource).toMatch(/\bh-svh\b[^"]*\boverflow-hidden\b/);
    expect(pageSource).toContain('data-slot="figure-style-scroll"');
    expect(pageSource).toMatch(/\brelative\b[^"]*\bmin-h-0\b[^"]*\bflex-1\b[^"]*\boverflow-y-auto\b[^"]*\boverscroll-y-contain\b/);
  });
});
