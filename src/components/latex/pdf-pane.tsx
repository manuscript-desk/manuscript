"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { AnnotationMode, getDocument, GlobalWorkerOptions, PDFWorker, type PDFDocumentProxy } from "pdfjs-dist";
import { EventBus, PDFLinkService, PDFViewer } from "pdfjs-dist/web/pdf_viewer.mjs";
import "pdfjs-dist/web/pdf_viewer.css";
import { Button } from "@/components/ui/button";
import type { BuildId, BuildRecord, PdfBox } from "@/lib/latex/types";
import { pdfSubset, type PdfPages } from "./pdf-pages";

export interface PdfTarget { build: BuildId; boxes: PdfBox[]; sequence: number }
export interface PdfPaneProps {
  shown: BuildRecord | null;
  failed: boolean;
  blockedMessage?: string | null;
  onOpenProblems?: () => void;
  target: PdfTarget | null;
  pages?: PdfPages;
  finding?: boolean;
  onSource: (point: { build: BuildId; page: number; x: number; y: number }) => void;
}

interface Layer {
  id: BuildId;
  key: string;
  first: number;
  last: number;
  container: HTMLDivElement;
  viewer: PDFViewer;
  bus: EventBus;
  point: { page: number; x: number; y: number } | null;
  refresh: () => void;
  dispose: () => void;
}

function position(layer: Layer) {
  if (!layer.container.clientWidth || !layer.container.clientHeight) return layer.point;
  const page = layer.viewer.currentPageNumber;
  const view = layer.viewer.getPageView(page - 1);
  if (!view) return null;
  const bounds = view.div.getBoundingClientRect();
  const frame = layer.container.getBoundingClientRect();
  const [x, y] = view.viewport.convertToPdfPoint(frame.left - bounds.left - view.div.clientLeft, frame.top - bounds.top - view.div.clientTop);
  return { page: page + layer.first - 1, x, y };
}

function restore(layer: Layer, point: ReturnType<typeof position>) {
  if (!point) return;
  layer.viewer.scrollPageIntoView({ pageNumber: Math.max(layer.first, Math.min(point.page, layer.last)) - layer.first + 1, destArray: [null, { name: "XYZ" }, point.x, point.y, null], allowNegativeOffset: true, ignoreDestinationZoom: true });
}

export function PdfPane(props: PdfPaneProps) {
  const host = useRef<HTMLDivElement>(null);
  const active = useRef<Layer | null>(null);
  const pending = useRef<Layer | null>(null);
  const pdfWorker = useRef<PDFWorker | null>(null);
  const scale = useRef("page-width");
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const appliedTarget = useRef<PdfTarget | null>(null);
  const callbacks = useRef(props);
  const [displayed, setDisplayed] = useState<BuildId | null>(null);
  const [displayKey, setDisplayKey] = useState<string | null>(null);
  const [pageInfo, setPageInfo] = useState<{ current: number; total: number } | null>(null);
  const [zoomPercent, setZoomPercent] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [measurable, setMeasurable] = useState(false);
  useLayoutEffect(() => { callbacks.current = props; });
  const totalPages = props.shown?.outcome.kind === "built" && props.shown.outcome.pages > 0 ? props.shown.outcome.pages : 1;
  const first = props.pages?.first ?? 1;
  const last = props.pages?.last ?? totalPages;
  const waiting = Boolean(props.finding);
  const key = props.shown ? `${props.shown.id}:${first}:${last}` : null;

  useEffect(() => {
    const worker = new Worker(new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url), { type: "module" });
    const previousPort = GlobalWorkerOptions.workerPort;
    if (!previousPort) GlobalWorkerOptions.workerPort = worker;
    const sharedWorker = PDFWorker.create({ port: worker });
    pdfWorker.current = sharedWorker;
    return () => {
      pending.current?.dispose();
      active.current?.dispose();
      pending.current = active.current = null;
      if (ringTimer.current) clearTimeout(ringTimer.current);
      sharedWorker.destroy();
      pdfWorker.current = null;
      worker.terminate();
      if (GlobalWorkerOptions.workerPort === worker) GlobalWorkerOptions.workerPort = previousPort ?? null;
    };
  }, []);

  useEffect(() => {
    const observer = new ResizeObserver(() => {
      setMeasurable(Boolean(host.current?.clientWidth && host.current.clientHeight));
      active.current?.refresh();
      pending.current?.refresh();
    });
    observer.observe(host.current!);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const id = props.shown?.id;
    const worker = pdfWorker.current;
    if (!id || !key || !worker || waiting && active.current || active.current?.key === key) return;
    pending.current?.dispose();
    const container = document.createElement("div");
    container.className = "absolute inset-0 overflow-auto";
    container.style.opacity = "0";
    container.style.pointerEvents = "none";
    container.setAttribute("aria-hidden", "true");
    const pages = document.createElement("div");
    pages.className = "pdfViewer";
    container.append(pages);
    host.current!.append(container);
    const bus = new EventBus();
    const links = new PDFLinkService({ eventBus: bus, externalLinkTarget: 2, externalLinkRel: "noopener noreferrer" });
    const viewer = new PDFViewer({ container, viewer: pages, eventBus: bus, linkService: links, annotationMode: AnnotationMode.ENABLE });
    links.setViewer(viewer);
    const task = getDocument({ url: `/api/latex/pdf/${id}`, isEvalSupported: false, worker });
    let disposed = false;
    let pdfDocument: PDFDocumentProxy | null = null;
    let attached = false;
    let initialised = false;
    let width = 0;
    const renderedPages = new Set<number>();
    const syncIndicators = () => {
      const total = Math.max(totalPages, last);
      const current = Math.min(total, Math.max(first, viewer.currentPageNumber + first - 1));
      setPageInfo({ current, total });
      if (Number.isFinite(viewer.currentScale) && viewer.currentScale > 0) {
        setZoomPercent(Math.round(viewer.currentScale * 100));
      }
    };
    const swap = () => {
      if (disposed || pending.current !== layer || !initialised || !container.clientWidth || !container.clientHeight) return;
      const previous = active.current;
      const point = previous ? position(previous) : null;
      if (viewer.currentScaleValue !== scale.current) { viewer.currentScaleValue = scale.current; return; }
      restore(layer, point);
      if (!renderedPages.has(viewer.currentPageNumber)) return;
      container.style.opacity = "1";
      container.style.pointerEvents = "auto";
      container.removeAttribute("aria-hidden");
      active.current = layer;
      pending.current = null;
      previous?.dispose();
      setDisplayed(id);
      setDisplayKey(key);
      syncIndicators();
      setError(null);
    };
    const layer: Layer = { id, key, first, last, container, viewer, bus, point: null, refresh: () => {
      if (disposed || !container.clientWidth || !container.clientHeight) return;
      if (pdfDocument && !attached) {
        attached = true;
        const subset = first === 1 && last === pdfDocument.numPages ? pdfDocument : pdfSubset(pdfDocument, first, last);
        links.setDocument(subset);
        viewer.setDocument(subset);
        return;
      }
      if (!initialised) return;
      const point = active.current && active.current !== layer ? position(active.current) : width ? position(layer) : null;
      if (!width || viewer.currentScaleValue !== scale.current || (scale.current === "page-width" && width !== container.clientWidth)) {
        viewer.currentScaleValue = scale.current;
        restore(layer, point);
      }
      width = container.clientWidth;
      viewer.update();
      swap();
    }, dispose: () => {
      if (disposed) return;
      disposed = true;
      container.removeEventListener("dblclick", doubleClick);
      // pdf.js accepts null to release a document, but its v5 declaration excludes it.
      (viewer.setDocument as (document: PDFDocumentProxy | null) => void)(null);
      void task.destroy();
      container.remove();
    } };
    const doubleClick = (event: MouseEvent) => {
      const pageElement = (event.target as HTMLElement).closest<HTMLElement>(".page[data-page-number]");
      if (!pageElement || active.current !== layer) return;
      const page = Number(pageElement.dataset.pageNumber);
      const view = viewer.getPageView(page - 1);
      const bounds = pageElement.getBoundingClientRect();
      const [x, y] = view.viewport.convertToPdfPoint(event.clientX - bounds.left - pageElement.clientLeft, event.clientY - bounds.top - pageElement.clientTop);
      callbacks.current.onSource({ build: id, page: page + first - 1, x: Math.max(0, x), y: Math.max(0, view.viewport.viewBox[3] - y) });
    };
    container.addEventListener("dblclick", doubleClick);
    pending.current = layer;
    bus.on("pagesinit", () => {
      if (disposed) return;
      initialised = true;
      viewer.setPageLabels(Array.from({ length: viewer.pagesCount }, (_, page) => String(page + first)));
      for (let page = 0; page < viewer.pagesCount; page++) viewer.getPageView(page).div.dataset.sourcePage = String(page + first);
      layer.refresh();
    });
    bus.on("pagerendered", ({ pageNumber, error: renderError }: { pageNumber: number; error?: unknown }) => {
      if (disposed || pending.current !== layer) return;
      if (renderError) { setError("The PDF page could not be rendered."); return; }
      renderedPages.add(pageNumber);
      swap();
    });
    bus.on("scalechanging", () => {
      renderedPages.clear();
      if (active.current === layer) {
        scale.current = viewer.currentScaleValue;
        syncIndicators();
      }
    });
    bus.on("pagechanging", () => {
      if (active.current === layer) syncIndicators();
    });
    bus.on("updateviewarea", () => {
      layer.point = position(layer);
      if (active.current === layer) syncIndicators();
    });
    void task.promise.then((pdf) => {
      if (disposed) return;
      pdfDocument = pdf;
      layer.refresh();
    }).catch((cause: Error) => {
      if (!disposed) { setError(cause.message); layer.dispose(); if (pending.current === layer) pending.current = null; }
    });
    return () => { if (pending.current === layer) { layer.dispose(); pending.current = null; } };
  }, [props.shown?.id, key, waiting, first, last, totalPages]);

  useEffect(() => {
    const layer = active.current;
    const target = props.target;
    if (!layer || !target || target === appliedTarget.current || layer.id !== target.build || waiting || !layer.container.clientWidth || !layer.container.clientHeight) return;
    const box = target.boxes.find((box) => box.page >= layer.first && box.page <= layer.last);
    if (!box) return;
    const pageNumber = box.page - layer.first + 1;
    const ring = () => {
      const view = layer.viewer.getPageView(pageNumber - 1);
      if (!view?.pdfPage) return;
      const top = view.viewport.viewBox[3] - box.top;
      const rectangle = view.viewport.convertToViewportRectangle([box.left, top, box.left + box.width, top - box.height]);
      const mark = document.createElement("div");
      mark.dataset.synctexRing = "";
      mark.className = "pointer-events-none absolute z-20 border-2 border-primary bg-primary/10";
      Object.assign(mark.style, { left: `${Math.min(rectangle[0], rectangle[2])}px`, top: `${Math.min(rectangle[1], rectangle[3])}px`, width: `${Math.max(2, Math.abs(rectangle[2] - rectangle[0]))}px`, height: `${Math.max(2, Math.abs(rectangle[3] - rectangle[1]))}px` });
      layer.container.querySelectorAll("[data-synctex-ring]").forEach((element) => element.remove());
      view.div.append(mark);
      if (ringTimer.current) clearTimeout(ringTimer.current);
      ringTimer.current = setTimeout(() => mark.remove(), 1500);
    };
    const onRender = (event: { pageNumber: number }) => { if (event.pageNumber === pageNumber) ring(); };
    layer.bus.on("pagerendered", onRender);
    const page = layer.viewer.getPageView(pageNumber - 1);
    if (page) {
      appliedTarget.current = target;
      const above = layer.container.clientHeight / (3 * page.viewport.scale);
      layer.viewer.scrollPageIntoView({ pageNumber, destArray: [null, { name: "XYZ" }, box.left, page.viewport.viewBox[3] - box.top + above, null], ignoreDestinationZoom: true, allowNegativeOffset: true });
      ring();
    }
    return () => { layer.bus.off("pagerendered", onRender); layer.container.querySelectorAll("[data-synctex-ring]").forEach((element) => element.remove()); };
  }, [props.target, displayKey, measurable, waiting]);

  const zoom = (factor: number) => {
    const layer = active.current;
    if (!layer) return;
    layer.viewer.currentScale = Math.min(5, Math.max(0.25, layer.viewer.currentScale * factor));
    scale.current = layer.viewer.currentScaleValue;
    if (Number.isFinite(layer.viewer.currentScale) && layer.viewer.currentScale > 0) {
      setZoomPercent(Math.round(layer.viewer.currentScale * 100));
    }
  };

  const oldPdf = props.failed && displayed !== null;
  return <div className="flex h-full min-h-0 flex-col" aria-label="PDF preview">
    <div className="flex shrink-0 items-center gap-1 border-b px-2 py-1">
      <Button size="xs" variant="ghost" aria-label="Zoom out" disabled={!displayed} onClick={() => zoom(1 / 1.2)}>−</Button>
      {displayed && zoomPercent !== null && <span aria-label="Zoom level" className="min-w-10 text-center text-xs text-muted-foreground tabular">{zoomPercent}%</span>}
      <Button size="xs" variant="ghost" aria-label="Zoom in" disabled={!displayed} onClick={() => zoom(1.2)}>+</Button>
      <Button size="xs" variant="ghost" disabled={!displayed} onClick={() => {
        scale.current = "page-width";
        if (active.current) {
          active.current.viewer.currentScaleValue = "page-width";
          if (Number.isFinite(active.current.viewer.currentScale) && active.current.viewer.currentScale > 0) {
            setZoomPercent(Math.round(active.current.viewer.currentScale * 100));
          }
        }
      }}>Page width</Button>
      {displayed && pageInfo && <span aria-label="Page number" className="ml-auto text-xs text-muted-foreground tabular">Page {pageInfo.current} / {pageInfo.total}</span>}
    </div>
    {oldPdf && <p className="border-b px-3 py-2 text-xs text-muted-foreground">This PDF is from before the error.</p>}
    {error && <p role="alert" className="border-b px-3 py-2 text-xs">{error}</p>}
    {waiting && <p role="status" className="border-b px-3 py-2 text-xs text-muted-foreground">Finding this section in the PDF…</p>}
    <div ref={host} className={`relative min-h-0 flex-1 bg-muted ${oldPdf ? "opacity-50" : ""}`}>
      {!displayed && (props.shown ? (
        <p className="p-4 text-xs text-muted-foreground">Loading PDF…</p>
      ) : props.blockedMessage ? (
        <div className="flex flex-col items-start gap-2 p-4 text-xs text-muted-foreground">
          <p>{props.blockedMessage}</p>
          {props.onOpenProblems && (
            <Button type="button" size="xs" variant="outline" onClick={props.onOpenProblems}>
              Open problems
            </Button>
          )}
        </div>
      ) : (
        <p className="p-4 text-xs text-muted-foreground">{props.failed ? "The build failed. Open the problems to see why." : "The PDF appears after the first build."}</p>
      ))}
    </div>
  </div>;
}
