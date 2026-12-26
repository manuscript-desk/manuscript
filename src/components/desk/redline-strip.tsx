"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { CheckIcon, RotateCcwIcon } from "lucide-react";
import { toast } from "sonner";
import { historyRestored, requestHistory, saveCopy } from "@/components/history/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { latexToText } from "@/lib/thesis/latex";
import type { FileChange } from "@/lib/types";
import { cn } from "@/lib/utils";

export interface RedlineData {
  snapshotId: string;
  snapshotLabel: string;
  file: FileChange;
}

function summarizeProse(text: string): string {
  const cleaned = latexToText(text).trim();
  return cleaned || text.trim();
}

export function RedlineStrip({ redline }: { redline: RedlineData }) {
  const router = useRouter();
  const [dismissed, setDismissed] = useState(false);
  const [mode, setMode] = useState<"both" | "latex">("both");
  const [busy, setBusy] = useState<"keep" | "undo" | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (dismissed || redline.file.hunks.length === 0) return null;

  const totalAdds = redline.file.hunks.reduce(
    (sum, hunk) => sum + hunk.lines.filter((line) => line.type === "add").length,
    0,
  );
  const totalDels = redline.file.hunks.reduce(
    (sum, hunk) => sum + hunk.lines.filter((line) => line.type === "del").length,
    0,
  );

  const handleKeep = async () => {
    setBusy("keep");
    setError(null);
    try {
      await saveCopy(`Accepted edits to ${redline.file.path}`);
      setDismissed(true);
      toast.success("Changes accepted and saved to version history.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save changes.");
    } finally {
      setBusy(null);
    }
  };

  const handleUndo = async () => {
    setBusy("undo");
    setError(null);
    try {
      await requestHistory(`/api/history/${redline.snapshotId}/restore`, {
        paths: [redline.file.path],
      });
      window.dispatchEvent(new Event(historyRestored));
      setDismissed(true);
      toast.success("Reverted file to previous snapshot.");
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not revert changes.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <section
      aria-label="Redline review"
      data-slot="redline-strip"
      className="shrink-0 rounded-none border-t border-[var(--e2-border-control)] bg-[var(--e2-surface)]"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] px-4 py-2">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <span className="text-xs font-semibold tracking-tight text-[var(--e2-ink)]">
            Redline changes
          </span>
          <code className="e2-path text-[11px] text-[var(--e2-ink-muted)]">{redline.file.path}</code>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] tabular">
            {totalDels > 0 && (
              <span className="rounded-[var(--e2-radius-control)] bg-[var(--e2-del-bg)] px-1.5 py-0.5 text-[var(--e2-del-ink)]">
                −{totalDels}
              </span>
            )}
            {totalAdds > 0 && (
              <span className="rounded-[var(--e2-radius-control)] bg-[var(--e2-ins-bg)] px-1.5 py-0.5 text-[var(--e2-ins-ink)]">
                +{totalAdds}
              </span>
            )}
          </span>
          <Badge variant="outline" className="text-[11px]">
            vs. {redline.snapshotLabel}
          </Badge>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={() => setMode((current) => (current === "both" ? "latex" : "both"))}
          >
            {mode === "both" ? "Diff only" : "Prose + diff"}
          </Button>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busy !== null}
            onClick={() => { void handleUndo(); }}
          >
            <RotateCcwIcon aria-hidden="true" className="size-3" />
            <span>{busy === "undo" ? "Reverting…" : "Undo"}</span>
          </Button>
          <Button
            type="button"
            variant="default"
            size="xs"
            disabled={busy !== null}
            onClick={() => { void handleKeep(); }}
          >
            <CheckIcon aria-hidden="true" className="size-3" />
            <span>{busy === "keep" ? "Keeping…" : "Keep"}</span>
          </Button>
        </div>
      </div>

      {error && (
        <p role="alert" className="border-b border-[var(--e2-hairline)] bg-[var(--e2-del-bg)] px-4 py-1.5 text-xs text-[var(--e2-del-ink)]">
          {error}
        </p>
      )}

      <div className="max-h-56 divide-y divide-[var(--e2-hairline)] overflow-y-auto px-4 py-2">
        {redline.file.hunks.map((hunk) => {
          const deleted = hunk.lines.filter((line) => line.type === "del");
          const added = hunk.lines.filter((line) => line.type === "add");

          return (
            <div key={hunk.id} className="space-y-2 py-2 first:pt-0.5 last:pb-0.5">
              <div className="flex items-center justify-between gap-2">
                <span className="font-mono text-[11px] tabular text-[var(--e2-ink-muted)]">
                  Line {hunk.newStart} · {hunk.header}
                </span>
              </div>

              {mode === "both" && (deleted.length > 0 || added.length > 0) && (
                <p className="font-serif text-[0.9375rem] leading-[1.6] text-[var(--e2-ink)]">
                  {deleted.map((line, index) => (
                    <del key={`d-${index}`} className="e2-del mr-1.5">
                      {summarizeProse(line.text)}
                    </del>
                  ))}
                  {added.map((line, index) => (
                    <ins key={`a-${index}`} className="e2-ins mr-1">
                      {summarizeProse(line.text)}
                    </ins>
                  ))}
                </p>
              )}

              <div className="overflow-x-auto border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] font-mono text-[11px] leading-5 tabular">
                {hunk.lines.map((line, index) => (
                  <div
                    key={index}
                    className={cn(
                      "flex min-w-0 gap-2 px-2.5 py-0.5",
                      line.type === "del" && "bg-[var(--e2-del-bg)] text-[var(--e2-del-ink)]",
                      line.type === "add" && "bg-[var(--e2-ins-bg)] text-[var(--e2-ins-ink)]",
                      line.type === "context" && "text-[var(--e2-ink-muted)]",
                    )}
                  >
                    <span aria-hidden="true" className="w-3 shrink-0 select-none font-semibold">
                      {line.type === "del" ? "−" : line.type === "add" ? "+" : " "}
                    </span>
                    {line.type === "del" ? (
                      <del className="e2-del-mono min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] bg-transparent p-0">
                        {line.text}
                      </del>
                    ) : line.type === "add" ? (
                      <ins className="e2-ins min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere] bg-transparent p-0">
                        {line.text}
                      </ins>
                    ) : (
                      <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
                        {line.text}
                      </span>
                    )}
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}
