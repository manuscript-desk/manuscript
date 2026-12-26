"use client";

import { useEffect, useState, type ReactNode } from "react";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";

export type PdfPreviewFailureKind = "unavailable" | "unreadable" | "missing";
export type PdfPreviewUnavailableReason = "cooldown" | "busy" | "unavailable";

export interface PdfFigureFallbackState {
  kind: PdfPreviewFailureKind;
  reason?: PdfPreviewUnavailableReason;
  retryAfterSeconds?: number;
  retry: () => void;
}

interface Props {
  src: string;
  alt: string;
  className?: string;
  fallback: ReactNode | ((state: PdfFigureFallbackState) => ReactNode);
  probeStatusOnError?: boolean;
}

function classifyStatus(status: number): PdfPreviewFailureKind {
  if (status === 404) return "missing";
  if (status === 422) return "unreadable";
  return "unavailable";
}

export function PdfFigureImage({ src, alt, className, fallback, probeStatusOnError = false }: Props) {
  const [retryState, setRetryState] = useState<{ src: string; count: number }>({ src, count: 0 });
  const retryCount = retryState.src === src ? retryState.count : 0;
  const effectiveSrc = retryCount > 0 ? `${src}${src.includes("?") ? "&" : "?"}retry=${retryCount}` : src;
  const [loadedSrc, setLoadedSrc] = useState<string>();
  const [failure, setFailure] = useState<{
    src: string;
    kind: PdfPreviewFailureKind;
    reason?: PdfPreviewUnavailableReason;
    retryAfterSeconds?: number;
    probed: boolean;
  }>();
  const failed = failure?.src === effectiveSrc;
  const needsProbe = failed && probeStatusOnError && !failure.probed;

  useEffect(() => {
    if (!needsProbe) return;
    const controller = new AbortController();
    void fetch(effectiveSrc, { cache: "no-store", signal: controller.signal })
      .then((response) => {
        if (controller.signal.aborted) return;
        const kind = classifyStatus(response.status);
        let reason: PdfPreviewUnavailableReason | undefined;
        let retryAfterSeconds: number | undefined;
        if (kind === "unavailable" && response.status === 503) {
          const headerReason = response.headers.get("x-preview-reason");
          if (headerReason === "cooldown" || headerReason === "busy" || headerReason === "unavailable") {
            reason = headerReason;
          }
          const rawRetryAfter = response.headers.get("retry-after");
          if (rawRetryAfter) {
            const parsed = Number.parseInt(rawRetryAfter, 10);
            if (Number.isFinite(parsed) && parsed > 0) retryAfterSeconds = parsed;
          }
        }
        setFailure((current) => current?.src === effectiveSrc ? { src: effectiveSrc, kind, reason, retryAfterSeconds, probed: true } : current);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setFailure((current) => current?.src === effectiveSrc ? { src: effectiveSrc, kind: "unavailable", probed: true } : current);
      });
    return () => controller.abort();
  }, [needsProbe, effectiveSrc]);

  if (failed) {
    const retry = () => setRetryState({ src, count: retryCount + 1 });
    return (
      <>
        {typeof fallback === "function"
          ? fallback({ kind: failure.kind, reason: failure.reason, retryAfterSeconds: failure.retryAfterSeconds, retry })
          : fallback}
      </>
    );
  }
  const loaded = loadedSrc === effectiveSrc;
  return (
    <div className="relative flex size-full items-center justify-center">
      {!loaded && <Skeleton aria-hidden className="absolute inset-0 size-full rounded-none" />}
      {/* eslint-disable-next-line @next/next/no-img-element -- the preview API returns PNGs with unknown dimensions */}
      <img
        key={effectiveSrc}
        src={effectiveSrc}
        alt={alt}
        loading="lazy"
        decoding="async"
        className={cn(className, "transition-opacity duration-150", loaded ? "opacity-100" : "opacity-0")}
        onLoad={() => setLoadedSrc(effectiveSrc)}
        onError={() => setFailure({ src: effectiveSrc, kind: "unavailable", probed: false })}
      />
    </div>
  );
}
