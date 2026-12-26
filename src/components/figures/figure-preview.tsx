"use client";

import { useState } from "react";
import Image from "next/image";
import { FileTextIcon, FileWarningIcon } from "lucide-react";
import { Button, buttonVariants } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { figureHref, figurePreviewHref, FORMATS } from "@/lib/figures/names";
import type { FigureFile, Include } from "@/lib/figures/types";
import { cn } from "@/lib/utils";
import { PdfFigureImage, type PdfPreviewFailureKind, type PdfPreviewUnavailableReason } from "./pdf-figure-image";

function pdfFailureText(kind: PdfPreviewFailureKind, reason?: PdfPreviewUnavailableReason, retryAfterSeconds?: number): string {
  if (kind === "unreadable") return "Could not render this PDF";
  if (kind === "missing") return "File missing";
  if (reason === "cooldown") {
    return retryAfterSeconds
      ? `Preview paused briefly after a helper error. Try again in about ${retryAfterSeconds}s.`
      : "Preview paused briefly after a helper error. Try again in a moment.";
  }
  if (reason === "busy") return "Preview queue is busy. Try again in a moment.";
  return "Preview temporarily unavailable";
}

function RasterFigureImage({ src, sizes, label }: { src: string; sizes: string; label: string }) {
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [failedSrc, setFailedSrc] = useState<string>();
  if (failedSrc === src) {
    return (
      <span data-slot="figure-fallback" className="flex size-full items-center justify-center gap-1 bg-muted text-muted-foreground">
        <FileWarningIcon aria-hidden className="size-3.5 shrink-0" />
        <span>{label}</span>
      </span>
    );
  }
  const loaded = loadedSrc === src;
  return (
    <div className="relative size-full">
      {!loaded && <Skeleton aria-hidden className="absolute inset-0 size-full rounded-none" />}
      <Image
        unoptimized
        fill
        sizes={sizes}
        loading="lazy"
        alt=""
        src={src}
        className={cn("object-contain transition-opacity duration-150", loaded ? "opacity-100" : "opacity-0")}
        onLoad={() => setLoadedSrc(src)}
        onError={() => setFailedSrc(src)}
      />
    </div>
  );
}

export function FigurePreview({ file, include, expanded = false }: { file?: FigureFile; include?: Include; expanded?: boolean }) {
  const preview = file && FORMATS[file.type]?.preview;
  const pdfImageClass = expanded ? "size-full object-contain p-2" : "size-full object-contain";
  const missing = !file && include?.file.kind === "missing";
  const tile = file ? file.type.toUpperCase() : include?.file.kind === "outside" ? "Outside figures/, no preview." : missing ? "File missing" : "No preview for this type.";
  return (
    <div
      data-slot="figure-preview"
      className={cn(
        "relative flex shrink-0 items-center justify-center overflow-hidden rounded-sm border text-center text-xs text-muted-foreground",
        preview === "pdf" ? "bg-white" : "bg-muted",
        expanded ? (preview === "pdf" ? "aspect-[4/3] w-full" : "aspect-[4/3] w-full p-2") : "h-12 w-16",
        missing && "border-dashed",
      )}
    >
      {file && preview === "image" ? (
        <RasterFigureImage
          src={figureHref(file.path, file.modifiedMs)}
          sizes={expanded ? "(max-width: 768px) 100vw, 480px" : "64px"}
          label={file.type.toUpperCase()}
        />
      ) : file && preview === "pdf" ? (
        <PdfFigureImage
          src={figurePreviewHref(file.path, file.modifiedMs)}
          alt=""
          className={pdfImageClass}
          probeStatusOnError={expanded}
          fallback={({ kind, reason, retryAfterSeconds, retry }) => expanded ? (
            <div
              data-slot="figure-fallback"
              data-failure={kind}
              className="flex size-full flex-col items-center justify-center gap-2 bg-muted px-4 py-3 text-center text-muted-foreground"
            >
              <span className="inline-flex items-center gap-1.5 font-medium text-foreground">
                {kind === "missing"
                  ? <FileWarningIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
                  : <FileTextIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
                <span>PDF</span>
              </span>
              <p className="max-w-xs text-xs text-muted-foreground">{pdfFailureText(kind, reason, retryAfterSeconds)}</p>
              <div className="flex flex-wrap items-center justify-center gap-2">
                <Button type="button" size="xs" variant="outline" onClick={retry}>Retry</Button>
                <a
                  href={figureHref(file.path, file.modifiedMs)}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={buttonVariants({ size: "xs", variant: "ghost" })}
                >
                  Open file
                </a>
              </div>
            </div>
          ) : (
            <span data-slot="figure-fallback" className="flex size-full items-center justify-center gap-1 bg-muted text-muted-foreground">
              <FileTextIcon aria-hidden className="size-3.5 shrink-0" />
              <span>PDF</span>
            </span>
          )}
        />
      ) : missing ? (
        <span data-slot="figure-missing" className="flex flex-col items-center justify-center gap-0.5 px-1">
          <FileWarningIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
          <span>{tile}</span>
        </span>
      ) : (
        <span>{tile}</span>
      )}
    </div>
  );
}
