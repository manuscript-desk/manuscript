"use client";

import { AlertCircleIcon, TriangleAlertIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { BuildIssue } from "@/lib/latex/build-issue";
import type { Diagnostic, SourceAt } from "@/lib/latex/types";

export function Problems({
  diagnostics,
  issue,
  omitIssueSummary = false,
  onOpen,
}: {
  diagnostics: Diagnostic[];
  issue?: BuildIssue | null;
  omitIssueSummary?: boolean;
  onOpen: (at: SourceAt) => void;
}) {
  return <div aria-label="Build problems" className="max-h-56 overflow-auto border-b">
    {diagnostics.length === 0 && !issue && <p className="px-3 py-2 text-xs text-muted-foreground">No problems in the last build.</p>}
    <ul className="divide-y">
      {issue && <li className={omitIssueSummary ? "flex items-start gap-2 px-3 pt-0.5 pb-2 text-xs" : "flex items-start gap-2 px-3 py-2 text-xs"}>
        {!omitIssueSummary && <AlertCircleIcon aria-label="Error" className="mt-0.5 size-3.5 shrink-0 text-destructive" />}
        <div className="min-w-0 flex-1">
          {!omitIssueSummary && <p className="break-words font-medium text-foreground">{issue.summary}</p>}
          <p className={omitIssueSummary ? "break-words text-muted-foreground" : "mt-0.5 break-words text-muted-foreground"}>{issue.action}</p>
          {issue.detail && <details className="mt-1.5">
            <summary className="cursor-pointer text-xs text-muted-foreground hover:text-foreground">Show process output</summary>
            <pre className="mt-1.5 max-h-40 overflow-auto rounded-md bg-muted p-2 font-mono text-xs whitespace-pre-wrap break-words text-foreground">{issue.detail}</pre>
          </details>}
        </div>
      </li>}
      {[...diagnostics].sort((a, b) => Number(b.severity === "error") - Number(a.severity === "error")).map((item, index) => <li key={index} className="flex items-start gap-2 px-3 py-2 text-xs">
        {item.severity === "error"
          ? <AlertCircleIcon aria-label="Error" className="mt-0.5 size-3.5 shrink-0 text-destructive" />
          : <TriangleAlertIcon aria-label="Warning" className="mt-0.5 size-3.5 shrink-0 text-chart-3" />}
        <div className="min-w-0 flex-1">
          <p className="break-words">{item.message}</p>
          {item.file && <Button variant="link" size="xs" className="h-auto p-0 font-mono text-xs" onClick={() => onOpen({ path: item.file!, line: item.line ?? 1 })}>{item.file}{item.line ? `:${item.line}` : ""}</Button>}
          {item.context && <p className="mt-1 break-words font-mono text-muted-foreground">{item.context}</p>}
        </div>
      </li>)}
    </ul>
  </div>;
}
