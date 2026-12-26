"use client";

import { useMemo, useRef, useState } from "react";
import { AlertCircleIcon, TriangleAlertIcon } from "lucide-react";
import { useBibliography } from "@/components/bibliography/provider";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { ScrollArea } from "@/components/ui/scroll-area";
import type { Problem } from "@/lib/figures/types";
import { searchFold } from "@/lib/thesis/latex";
import { AddFigure } from "./add-figure";
import { FigureRow, type FigureRefocus } from "./figure-row";
import { useFigures } from "./use-figures";

function problemText(problem: Problem): string {
  const at = "at" in problem ? problem.at : problem.sites[0];
  const where = `in ${at.path} line ${at.line}`;
  switch (problem.kind) {
    case "missingFile": return `Missing file ${problem.raw} ${where}`;
    case "caseMismatch": return `File ${problem.raw} has different capitalisation from ${problem.actual} ${where}`;
    case "duplicateLabel": return `Label ${problem.label} appears more than once ${where}`;
    case "unresolvedRef": return `Reference ${problem.label} has no label ${where}`;
    case "fileUsedTwice": return `File ${problem.file} is used more than once ${where}`;
    case "unsupportedType": return `pdfLaTeX cannot include ${problem.file} ${where}`;
    case "missingLabel": return `Figure has no label ${where}`;
    case "noCaption": return `Figure has no caption ${where}`;
    case "labelBeforeCaption": return `Label comes before the caption ${where}`;
    case "wrongPrefix": return `Figure or table label has the wrong prefix ${where}`;
    case "unclosed": return `Figure environment is not closed ${where}`;
  }
}

export function FiguresPanel({ visible, heading }: { visible: boolean; heading?: string | null }) {
  const state = useFigures(visible);
  const { openSource } = useBibliography();
  const { library, error, agentWorking } = state;
  const [filter, setFilter] = useState("");
  const [add, setAdd] = useState<{ file: File | null } | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const moving = useRef<string | null>(null);
  const refocus = useMemo<FigureRefocus>(() => ({
    keep: (key) => { moving.current = key; requestAnimationFrame(() => { if (moving.current === key) moving.current = null; }); },
    take: (key) => {
      const match = moving.current === key && (document.activeElement === null || document.activeElement === document.body);
      if (match) moving.current = null;
      return match;
    },
  }), []);
  const search = searchFold(filter);
  const placements = library?.placements.filter((placement) => searchFold(`${placement.label ?? ""} ${placement.caption ?? ""} ${placement.includes.map((include) => include.raw).join(" ")}`).includes(search)) ?? [];
  const files = library?.files.filter((file) => library.unplaced.includes(file.path) && searchFold(`${file.path} ${file.origin ?? ""}`).includes(search)) ?? [];
  const wanted = library?.wanted.filter((item) => searchFold(item.text).includes(search)) ?? [];
  const status = agentWorking ? "The agent is working. You can change figures when it finishes." : library?.numbering.state === "behind" ? "Renumbering…"
    : library?.numbering.state === "failed" ? "The last build failed. These numbers come from the previous PDF." : !library || library.numbering.state === "none" ? "Numbers appear after the first build." : "";
  const statusError = Boolean(error) || library?.numbering.state === "failed";
  const groups = [["inPdf", "In the PDF"], ["waiting", "Waiting for the next build"], ["planned", "Planned"]] as const;
  return <div aria-label="Figures panel" className="flex h-full min-h-0 flex-col" onDragOver={(event) => { if (!agentWorking && event.dataTransfer.types.includes("Files")) event.preventDefault(); }}
    onDrop={(event) => { if (agentWorking || !event.dataTransfer.files?.length) return; event.preventDefault(); setAdd({ file: event.dataTransfer.files[0] }); }}>
    <div className="flex flex-col gap-2 border-b px-4 py-3">
      <div className="flex gap-2">
        <Input aria-label="Filter figures" placeholder="Filter figures" value={filter} onChange={(event) => setFilter(event.target.value)} />
        <Button ref={addButton} variant="outline" disabled={agentWorking} onClick={() => setAdd({ file: null })}>Add figure</Button>
      </div>
      {(error || status) && <p role="status" className={statusError ? "flex items-start gap-1.5 text-xs text-foreground" : "text-xs text-muted-foreground"}>
        {statusError && <AlertCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />}
        <span>{error ?? status}</span>
      </p>}
    </div>
    <ScrollArea className="min-h-0 flex-1"><div className="px-4 pb-8">
      {!!library?.problems.length && <ul aria-label="Figure problems">{library.problems.map((problem, index) => <li key={index} className="flex items-start gap-2 border-b py-3"><TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /><button type="button" className="rounded-sm text-left text-xs outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { const at = "at" in problem ? problem.at : problem.sites[0]; openSource({ path: at.path, line: at.line }); }}>{problemText(problem)}</button></li>)}</ul>}
      {!library && !error && <p className="py-4 text-muted-foreground">Loading figures…</p>}
      {library && groups.map(([kind, label]) => { const rows = placements.filter((placement) => placement.use.kind === kind); return rows.length ? <section key={kind} className="mt-4"><h2 className="text-xs font-medium text-muted-foreground">{label}</h2><ul aria-label={label}>{rows.map((placement) => <FigureRow key={placement.id} row={{ kind: "placement", placement }} state={state} heading={heading} refocus={refocus} />)}</ul></section> : null; })}
      {!!files.length && <section className="mt-4"><h2 className="text-xs font-medium text-muted-foreground">Not placed</h2><ul aria-label="Not placed">{files.map((file) => <FigureRow key={file.path} row={{ kind: "file", file }} state={state} heading={heading} refocus={refocus} />)}</ul></section>}
      {!!wanted.length && <section className="mt-4"><h2 className="text-xs font-medium text-muted-foreground">Wanted</h2><ul aria-label="Wanted">{wanted.map((item) => <li key={`${item.at.path}:${item.at.line}`} aria-label={`Wanted, ${item.text}`} className="flex gap-2 border-b py-3 text-xs"><span className="min-w-0 flex-1">{item.text}</span><Button variant="ghost" size="xs" aria-label={`Go to ${item.at.path} line ${item.at.line}`} onClick={() => openSource({ path: item.at.path, line: item.at.line })}>Go</Button></li>)}</ul></section>}
      {library && !placements.length && !files.length && !wanted.length && <p className="py-4 text-muted-foreground">{filter ? "No figures match." : "No figures yet. Add a figure file to start."}</p>}
    </div></ScrollArea>
    {state.last && <div className="flex shrink-0 items-center gap-2 border-t px-4 py-2 text-xs"><span className="min-w-0 flex-1 truncate text-muted-foreground">{state.last.subject}</span><Button variant="ghost" size="xs" aria-label="Undo the last change" disabled={agentWorking} onClick={() => { if (state.last) void state.run({ type: "undo", token: state.last.undo }); }}>Undo</Button></div>}
    {add && <AddFigure initial={add.file} opener={addButton} state={state} onClose={() => setAdd(null)} />}
  </div>;
}
