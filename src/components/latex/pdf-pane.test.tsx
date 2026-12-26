// @vitest-environment jsdom
import "@/test/dom";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BuildId, BuildRecord } from "@/lib/latex/types";

const pdf = vi.hoisted(() => ({ viewers: [] as FakeViewer[], loads: [] as { options: object; resolve: (document: object) => void; destroy: ReturnType<typeof vi.fn> }[], links: [] as object[], workers: [] as { terminate: ReturnType<typeof vi.fn> }[], global: { workerPort: null as unknown }, width: 800, height: 600, resized: () => {} }));
class FakeBus {
  listeners = new Map<string, Set<(event: Record<string, unknown>) => void>>();
  on(name: string, callback: (event: Record<string, unknown>) => void) { if (!this.listeners.has(name)) this.listeners.set(name, new Set()); this.listeners.get(name)!.add(callback); }
  off(name: string, callback: (event: Record<string, unknown>) => void) { this.listeners.get(name)?.delete(callback); }
  dispatch(name: string, event: Record<string, unknown> = {}) { this.listeners.get(name)?.forEach((callback) => callback(event)); }
}
class FakeViewer {
  currentPageNumber = 1;
  pagesCount = 3;
  scaleValue = "page-width";
  scale = 1;
  get currentScaleValue() { return this.scaleValue; }
  set currentScaleValue(value: string) { this.scaleValue = value; this.scale = value === "page-width" ? pdf.width / 600 : Number(value); this.options.eventBus.dispatch("scalechanging"); }
  get currentScale() { return this.scale; }
  set currentScale(value: number) { this.currentScaleValue = String(value); }
  viewport = { scale: 2, viewBox: [0, 0, 600, 800], convertToPdfPoint: (x: number, y: number) => [x / 2, 800 - y / 2], convertToViewportRectangle: ([x1, y1, x2, y2]: number[]) => [x1 * 2, (800 - y1) * 2, x2 * 2, (800 - y2) * 2] };
  page = document.createElement("div");
  pages: HTMLDivElement[] = [];
  scrollPageIntoView = vi.fn(({ pageNumber }: { pageNumber: number }) => { this.currentPageNumber = pageNumber; });
  constructor(public options: { container: HTMLElement; viewer: HTMLElement; eventBus: FakeBus }) {
    this.page.className = "page";
    this.page.dataset.pageNumber = "1";
    options.viewer.append(this.page);
    pdf.viewers.push(this);
  }
  setDocument(pdfDocument: { numPages?: number } | null) {
    if (!pdfDocument) return;
    this.pagesCount = pdfDocument.numPages ?? 3;
    this.pages = Array.from({ length: this.pagesCount }, (_, index) => {
      const page = document.createElement("div");
      page.className = "page";
      page.dataset.pageNumber = String(index + 1);
      page.setAttribute("role", "region");
      return page;
    });
    this.page = this.pages[0];
    this.options.viewer.replaceChildren(...this.pages);
    this.options.eventBus.dispatch("pagesinit");
  }
  update() {}
  setPageLabels(labels: string[]) { this.pages.forEach((page, index) => page.setAttribute("aria-label", `Page ${labels[index]}`)); }
  getPageView(index = 0) { return { div: this.pages[index] ?? this.page, viewport: this.viewport, pdfPage: {} }; }
}
vi.mock("pdfjs-dist", () => ({
  AnnotationMode: { ENABLE: 1 }, GlobalWorkerOptions: pdf.global,
  PDFWorker: class { static create() { return new this(); } destroy() {} },
  getDocument: (options: object) => {
    let resolve!: (document: object) => void;
    const promise = new Promise<object>((done) => { resolve = done; });
    const destroy = vi.fn(async () => {});
    pdf.loads.push({ options, resolve, destroy });
    return { promise, destroy };
  },
}));
vi.mock("pdfjs-dist/web/pdf_viewer.mjs", () => ({
  EventBus: class { constructor() { return new FakeBus(); } },
  PDFViewer: class { constructor(options: ConstructorParameters<typeof FakeViewer>[0]) { return new FakeViewer(options); } },
  PDFLinkService: class { constructor(options: object) { pdf.links.push(options); } setViewer() {} setDocument() {} },
}));
import { PdfPane } from "./pdf-pane";

const record = (sequence: number): BuildRecord => ({ id: `1760000000000-${sequence}` as BuildId, startedAt: "2026-11-25", durationMs: 1, sources: {}, outcome: { kind: "built", pages: 3, bytes: 100, diagnostics: [], citations: null, floats: null } });
beforeEach(() => {
  pdf.viewers = []; pdf.loads = []; pdf.links = []; pdf.workers = [];
  pdf.width = 800; pdf.height = 600; pdf.resized = () => {};
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(() => pdf.width);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockImplementation(() => pdf.height);
  vi.stubGlobal("ResizeObserver", class { constructor(callback: () => void) { pdf.resized = callback; } observe() {} disconnect() {} });
  vi.stubGlobal("Worker", class { terminate = vi.fn(); constructor() { pdf.workers.push(this); } });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
async function load(index: number) {
  await act(async () => { pdf.loads[index].resolve({}); });
  act(() => pdf.viewers[index].options.eventBus.dispatch("pagerendered", { pageNumber: 1 }));
}

describe("PDF viewer lifecycle", () => {
  it("shows only section pages, keeps zoom and maps both directions to the original PDF", async () => {
    const shown = record(1);
    const onSource = vi.fn();
    const pages = { build: shown.id, first: 2, last: 2 };
    const view = render(<PdfPane shown={shown} pages={pages} failed={false} target={null} onSource={onSource} />);
    await load(0);
    expect(screen.getAllByRole("region").map((page) => page.getAttribute("aria-label"))).toEqual(["Page 2"]);
    fireEvent.doubleClick(screen.getByRole("region", { name: "Page 2" }), { clientX: 100, clientY: 200 });
    expect(onSource).toHaveBeenCalledWith({ build: shown.id, page: 2, x: 50, y: 100 });
    view.rerender(<PdfPane shown={shown} pages={pages} failed={false} target={{ build: shown.id, sequence: 1, boxes: [{ page: 1, left: 1, top: 1, width: 1, height: 1 }] }} onSource={onSource} />);
    expect(document.querySelector("[data-synctex-ring]")).toBeNull();
    view.rerender(<PdfPane shown={shown} pages={pages} failed={false} target={{ build: shown.id, sequence: 2, boxes: [{ page: 2, left: 20, top: 30, width: 40, height: 10 }] }} onSource={onSource} />);
    expect(document.querySelector("[data-synctex-ring]")?.parentElement).toBe(screen.getByRole("region", { name: "Page 2" }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const scale = pdf.viewers[0].currentScale;
    view.rerender(<PdfPane shown={shown} failed={false} target={null} onSource={onSource} />);
    await load(1);
    act(() => pdf.viewers[1].options.eventBus.dispatch("pagerendered", { pageNumber: 2 }));
    expect(pdf.viewers[1].currentScale).toBe(scale);
    expect(pdf.viewers[1].currentPageNumber).toBe(2);
    expect(screen.getAllByRole("region").map((page) => page.getAttribute("aria-label"))).toEqual(["Page 1", "Page 2", "Page 3"]);
  });
  it("keeps rendered pages visible and accessible while a new section lookup is pending", async () => {
    const shown = record(1);
    const props = { shown, failed: false, target: null, onSource: vi.fn() };
    const view = render(<PdfPane {...props} pages={{ build: shown.id, first: 2, last: 2 }} />);
    await load(0);
    const page = screen.getByRole("region", { name: "Page 2" });
    view.rerender(<PdfPane {...props} shown={record(2)} pages={{ build: shown.id, first: 2, last: 2 }} finding />);
    expect(screen.getByRole("region", { name: "Page 2" })).toBe(page);
    expect(page.closest(".invisible")).toBeNull();
    expect(pdf.loads).toHaveLength(1);
    expect(screen.getByText("Finding this section in the PDF…")).toBeTruthy();
  });
  it("waits for a hidden pane to have dimensions before initialising or swapping its PDF", async () => {
    pdf.width = pdf.height = 0;
    const props = { shown: record(1), failed: false, target: null, onSource: vi.fn() };
    const view = render(<PdfPane {...props} />);
    await act(async () => pdf.loads[0].resolve({}));
    expect(pdf.viewers[0].scrollPageIntoView).not.toHaveBeenCalled();
    expect(screen.getByText("Loading PDF…")).toBeTruthy();
    act(() => { pdf.width = 800; pdf.height = 600; pdf.resized(); });
    act(() => pdf.viewers[0].options.eventBus.dispatch("pagerendered", { pageNumber: 1 }));
    expect(pdf.viewers[0].options.container.style.opacity).toBe("1");
    act(() => { pdf.width = pdf.height = 0; pdf.resized(); });
    view.rerender(<PdfPane {...props} shown={record(2)} />);
    await act(async () => pdf.loads[1].resolve({}));
    expect(pdf.viewers[1].scrollPageIntoView).not.toHaveBeenCalled();
    expect(pdf.viewers[0].options.container.isConnected).toBe(true);
    act(() => { pdf.width = 800; pdf.height = 600; pdf.resized(); });
    act(() => pdf.viewers[1].options.eventBus.dispatch("pagerendered", { pageNumber: 1 }));
    expect(pdf.viewers[1].options.container.style.opacity).toBe("1");
    expect(pdf.viewers[0].options.container.isConnected).toBe(false);
  });
  it("refits page width on resize while restoring the PDF point and retaining numeric zoom", async () => {
    render(<PdfPane shown={record(1)} failed={false} target={null} onSource={vi.fn()} />);
    await load(0);
    const viewer = pdf.viewers[0];
    act(() => { pdf.width = 400; pdf.resized(); });
    expect(viewer.currentScale).toBeCloseTo(400 / 600);
    expect(viewer.scrollPageIntoView).toHaveBeenLastCalledWith(expect.objectContaining({ destArray: [null, { name: "XYZ" }, 0, 800, null] }));
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    const zoom = viewer.currentScale;
    act(() => { pdf.width = 600; pdf.resized(); });
    expect(viewer.currentScale).toBe(zoom);
  });
  it("describes a failed first build without claiming that an old PDF exists", () => {
    render(<PdfPane shown={null} failed target={null} onSource={vi.fn()} />);
    expect(screen.queryByText("This PDF is from before the error.")).toBeNull();
    expect(screen.getByText("The build failed. Open the problems to see why.")).toBeTruthy();
    expect(screen.getByLabelText("PDF preview").querySelector(".opacity-50")).toBeNull();
  });
  it("shows a calm blocked notice with a button to open Problems", () => {
    const onOpenProblems = vi.fn();
    render(
      <PdfPane
        shown={null}
        failed
        blockedMessage="Preview unavailable until latexmk is installed. Your LaTeX edits are still saved on disk."
        onOpenProblems={onOpenProblems}
        target={null}
        onSource={vi.fn()}
      />,
    );
    expect(screen.getByText("Preview unavailable until latexmk is installed. Your LaTeX edits are still saved on disk.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Open problems" }));
    expect(onOpenProblems).toHaveBeenCalledTimes(1);
  });
  it("does not repeat an old source target when the pane becomes visible again", async () => {
    const shown = record(1);
    const view = render(<PdfPane shown={shown} failed={false} target={null} onSource={vi.fn()} />);
    await load(0);
    act(() => pdf.resized());
    view.rerender(<PdfPane shown={shown} failed={false} target={{ build: shown.id, sequence: 1, boxes: [{ page: 1, left: 20, top: 30, width: 40, height: 10 }] }} onSource={vi.fn()} />);
    pdf.viewers[0].scrollPageIntoView.mockClear();
    act(() => { pdf.width = pdf.height = 0; pdf.resized(); });
    act(() => { pdf.width = 800; pdf.height = 600; pdf.resized(); });
    expect(pdf.viewers[0].scrollPageIntoView).not.toHaveBeenCalled();
  });
  it("keeps the old PDF until the replacement page renders, then releases it", async () => {
    const props = { shown: record(1), failed: false, target: null, onSource: vi.fn() };
    const view = render(<PdfPane {...props} />);
    await load(0);
    const original = pdf.viewers[0].options.container;
    expect(original.style.opacity).toBe("1");
    view.rerender(<PdfPane {...props} shown={record(2)} />);
    expect(original.isConnected).toBe(true);
    expect(original.style.opacity).toBe("1");
    await act(async () => { pdf.loads[1].resolve({}); });
    expect(pdf.viewers[1].options.container.style.opacity).toBe("0");
    act(() => pdf.viewers[1].options.eventBus.dispatch("pagerendered", { pageNumber: 1 }));
    expect(pdf.viewers[1].options.container.style.opacity).toBe("1");
    expect(original.isConnected).toBe(false);
    expect(pdf.loads[0].destroy).toHaveBeenCalledTimes(1);
    expect(pdf.viewers[1].scrollPageIntoView).toHaveBeenCalledWith(expect.objectContaining({ destArray: [null, { name: "XYZ" }, 0, 800, null] }));
    view.unmount();
    expect(pdf.loads[1].destroy).toHaveBeenCalledTimes(1);
    expect(pdf.workers[0].terminate).toHaveBeenCalledTimes(1);
  });
  it("disables eval, omits scripting and secures external links", () => {
    render(<PdfPane shown={record(1)} failed={false} target={null} onSource={vi.fn()} />);
    expect(pdf.loads[0].options).toMatchObject({ url: "/api/latex/pdf/1760000000000-1", isEvalSupported: false, worker: expect.anything() });
    expect(pdf.links[0]).toMatchObject({ externalLinkTarget: 2, externalLinkRel: "noopener noreferrer" });
    expect(pdf.viewers[0].options).not.toHaveProperty("scriptingManager");
  });
  it("swaps when the author moves to a replacement page that has already rendered", async () => {
    const props = { shown: record(1), failed: false, target: null, onSource: vi.fn() };
    const view = render(<PdfPane {...props} />);
    await load(0);
    view.rerender(<PdfPane {...props} shown={record(2)} />);
    await act(async () => { pdf.loads[1].resolve({}); });
    act(() => pdf.viewers[1].options.eventBus.dispatch("pagerendered", { pageNumber: 2 }));
    pdf.viewers[0].currentPageNumber = 2;
    act(() => pdf.viewers[1].options.eventBus.dispatch("pagerendered", { pageNumber: 1 }));
    expect(pdf.viewers[0].options.container.isConnected).toBe(false);
    expect(pdf.viewers[1].options.container.style.opacity).toBe("1");
  });
  it("maps source boxes and PDF double-clicks through the page viewport", async () => {
    const onSource = vi.fn();
    const shown = record(1);
    const view = render(<PdfPane shown={shown} failed={false} target={null} onSource={onSource} />);
    await load(0);
    vi.useFakeTimers();
    view.rerender(<PdfPane shown={shown} failed={false} target={{ build: shown.id, sequence: 1, boxes: [{ page: 1, left: 20, top: 30, width: 40, height: 10 }] }} onSource={onSource} />);
    const ring = document.querySelector<HTMLElement>("[data-synctex-ring]")!;
    expect([ring.style.left, ring.style.top, ring.style.width, ring.style.height]).toEqual(["40px", "60px", "80px", "20px"]);
    expect(pdf.viewers[0].scrollPageIntoView).toHaveBeenLastCalledWith(expect.objectContaining({ destArray: [null, { name: "XYZ" }, 20, 870, null] }));
    Object.defineProperties(pdf.viewers[0].page, { clientLeft: { value: 9 }, clientTop: { value: 9 } });
    fireEvent.doubleClick(pdf.viewers[0].page, { clientX: 100, clientY: 200 });
    expect(onSource).toHaveBeenCalledWith({ build: shown.id, page: 1, x: 45.5, y: 95.5 });
    await act(async () => { await vi.advanceTimersByTimeAsync(1500); });
    expect(ring.isConnected).toBe(false);
  });
  it("keeps and dims the shown PDF when the last build fails", async () => {
    const shown = record(1);
    const view = render(<PdfPane shown={shown} failed={false} target={null} onSource={vi.fn()} />);
    await load(0);
    view.rerender(<PdfPane shown={shown} failed target={null} onSource={vi.fn()} />);
    expect(screen.getByText("This PDF is from before the error.")).toBeTruthy();
    expect(pdf.viewers[0].options.container.parentElement?.className).toContain("opacity-50");
    expect(pdf.loads).toHaveLength(1);
  });
  it("shows page count and zoom percentage once the PDF loads", async () => {
    render(<PdfPane shown={record(1)} failed={false} target={null} onSource={vi.fn()} />);
    expect(screen.queryByLabelText("Page number")).toBeNull();
    expect(screen.queryByLabelText("Zoom level")).toBeNull();
    await load(0);
    expect(screen.getByLabelText("Page number").textContent).toBe("Page 1 / 3");
    expect(screen.getByLabelText("Zoom level").textContent).toBe("133%");
    fireEvent.click(screen.getByRole("button", { name: "Zoom in" }));
    expect(screen.getByLabelText("Zoom level").textContent).toBe("160%");
  });
});
