"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState, type ReactElement } from "react";
import { toast } from "sonner";
import { AlertDialog, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import type { RestoreResult, Snapshot, SnapshotKind } from "@/lib/history/types";
import type { FileChange } from "@/lib/types";
import { cn } from "@/lib/utils";
import { historyRestored, requestHistory, saveCopy } from "./client";

const kinds: Record<SnapshotKind, string> = {
  manual: "Saved copy", autosave: "Autosave", "agent-before": "Agent edit", "agent-after": "Agent edit", "before-restore": "Before restore",
};
const date = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" });
const states: Record<FileChange["status"], string> = { added: "Only in the current files", deleted: "Only in this version", modified: "Changed" };
type Filter = "all" | "manual" | "file";
type Selection = { snapshot: string; path?: string; removes?: boolean };
type Changes = { key: string; files: FileChange[] } | { key: string; error: string };

const describe = (error: unknown) => error instanceof Error ? error.message : "History is unavailable.";

function FileRow({ file, blocked, replace }: { file: FileChange; blocked: boolean; replace(): void }) {
  const [expanded, setExpanded] = useState(false);
  const preview = file.hunks.some((hunk) => hunk.lines.length > 0);
  return <li className="space-y-2 py-2.5">
    <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1">
        <p className="e2-path text-xs text-[var(--e2-ink)]">{file.path}</p>
        <p className="text-xs text-[var(--e2-ink-muted)]">{states[file.status]}{file.binary ? " · Binary file" : ""}</p>
      </div>
      <Button size="sm" variant="outline" type="button" aria-label={`Replace file: ${file.path}`} disabled={blocked} onClick={replace}>Replace file</Button>
    </div>
    {preview && <details onToggle={(event) => setExpanded(event.currentTarget.open)}>
      <summary className="w-fit cursor-pointer rounded-[var(--e2-radius-control)] text-xs font-medium text-[var(--e2-ink-secondary)] hover:text-[var(--e2-ink)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)]">Show differences</summary>
      {expanded && <div className="mt-1.5 max-h-48 overflow-auto rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface)] py-1 font-mono text-[11px] leading-5 tabular">
        {file.hunks.map((hunk) => <div key={hunk.id}>
          <p className="px-2.5 text-[var(--e2-ink-muted)]">{hunk.header}</p>
          {hunk.lines.map((line, i) => <div key={i} className={cn("px-2.5 whitespace-pre-wrap [overflow-wrap:anywhere]",
            line.type === "add" && "bg-[var(--e2-ins-bg)] text-[var(--e2-ins-ink)]",
            line.type === "del" && "bg-[var(--e2-del-bg)] text-[var(--e2-del-ink)]")}>
            {line.type === "add" ? <ins className="e2-ins bg-transparent p-0">+ {line.text}</ins>
              : line.type === "del" ? <del className="e2-del-mono bg-transparent p-0">− {line.text}</del>
              : <>{"  "}{line.text}</>}
          </div>)}
        </div>)}
      </div>}
    </details>}
  </li>;
}

export function HistoryDialog({ trigger, activePath, blocked = false }: { trigger: ReactElement; activePath?: string; blocked?: boolean }) {
  const router = useRouter();
  const labelId = useId();
  const cancel = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [filter, setFilter] = useState<Filter>("all");
  const [label, setLabel] = useState("");
  const [snapshots, setSnapshots] = useState<Snapshot[] | null>(null);
  const [chosen, setChosen] = useState<string | null>(null);
  const [changes, setChanges] = useState<Changes | null>(null);
  const [confirm, setConfirm] = useState<Selection | null>(null);
  const [busy, setBusy] = useState<"saving" | "restoring" | null>(null);
  const [issue, setIssue] = useState<string | null>(null);

  const filesHere = filter === "file" ? activePath : undefined;
  const visible = snapshots?.filter((item) => filter === "manual" ? item.kind === "manual" : !filesHere || item.changedPaths.includes(filesHere));
  const selected = visible?.find((item) => item.id === chosen) ?? visible?.[0];
  const key = selected ? `${selected.id}:${filesHere ?? ""}` : undefined;
  const comparison = changes?.key === key ? changes : null;

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    void requestHistory<{ snapshots: Snapshot[] }>("/api/history", undefined, controller.signal).then(({ snapshots }) => {
      if (!controller.signal.aborted) setSnapshots((current) => [...(current ?? []).filter((item) => !snapshots.some((saved) => saved.id === item.id)), ...snapshots]);
    }).catch((error) => { if (!controller.signal.aborted) setIssue(describe(error)); });
    return () => controller.abort();
  }, [open]);

  useEffect(() => {
    if (!open || !selected || !key) return;
    const controller = new AbortController();
    const query = filesHere ? `?path=${encodeURIComponent(filesHere)}` : "";
    void requestHistory<{ files: FileChange[] }>(`/api/history/${selected.id}/diff${query}`, undefined, controller.signal).then(({ files }) => {
      if (!controller.signal.aborted) setChanges({ key, files });
    }).catch((error) => { if (!controller.signal.aborted) setChanges({ key, error: describe(error) }); });
    return () => controller.abort();
  }, [open, selected, key, filesHere]);

  const save = async () => {
    setBusy("saving");
    setIssue(null);
    try {
      const snapshot = await saveCopy(label);
      setSnapshots((current) => [snapshot, ...(current ?? []).filter((item) => item.id !== snapshot.id)]);
      if (filter === "file") setFilter("all");
      setChosen(snapshot.id);
      setLabel("");
      toast.success("Copy saved.");
    } catch (error) { setIssue(describe(error)); }
    finally { setBusy(null); }
  };

  const replace = async () => {
    if (!confirm) return;
    setBusy("restoring");
    setIssue(null);
    try {
      const { safetySnapshot, restoredPaths, removedPaths } = await requestHistory<RestoreResult>(
        `/api/history/${confirm.snapshot}/restore`, confirm.path ? { paths: [confirm.path] } : {},
      );
      if (safetySnapshot) setSnapshots((current) => [safetySnapshot, ...(current ?? [])]);
      if (restoredPaths.length || removedPaths.length) {
        window.dispatchEvent(new Event(historyRestored));
        router.refresh();
        toast.success(confirm.path ? "File replaced." : "Thesis files replaced.");
      } else toast.success("The files already match this version.");
      setConfirm(null);
      onOpenChange(false, true);
    } catch (error) { setIssue(describe(error)); setConfirm(null); }
    finally { setBusy(null); }
  };

  function onOpenChange(next: boolean, afterRestore = false) {
    if (busy && !afterRestore) return;
    setOpen(next);
    if (!next) return;
    setFilter(activePath ? "file" : "all");
    setChosen(null);
    setSnapshots(null);
    setChanges(null);
    setIssue(null);
  }

  const filters: { id: Filter; label: string }[] = [{ id: "all", label: "All" }, { id: "manual", label: "Saved copies" }];
  if (activePath) filters.push({ id: "file", label: "This file" });

  return <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
    <DialogTrigger render={trigger} />
    <DialogContent className="max-h-[calc(100svh-2rem)] overflow-auto sm:max-w-[52rem]">
      <DialogHeader>
        <DialogTitle>Version history</DialogTitle>
        <DialogDescription>Save a copy or replace files from an earlier version. Copies use the files saved to disk.</DialogDescription>
      </DialogHeader>
      <form className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); if (!busy && !blocked) void save(); }}>
        <label className="grid min-w-36 flex-1 gap-1 text-xs" htmlFor={labelId}>
          Copy name <Input id={labelId} value={label} placeholder="Optional" maxLength={120} onChange={(event) => setLabel(event.target.value)} />
        </label>
        <Button type="submit" disabled={!!busy || blocked}>{busy === "saving" ? "Saving…" : "Save copy"}</Button>
      </form>
      {blocked && <p className="text-xs text-muted-foreground">Wait for LaTeX edits to finish saving before saving a copy or replacing files.</p>}
      {issue && <p role="alert" className="text-sm">{issue}</p>}
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Filter versions">
        {filters.map(({ id, label }) => <Button key={id} size="sm" type="button"
          variant={filter === id ? "secondary" : "ghost"} aria-pressed={filter === id} onClick={() => setFilter(id)}>{label}</Button>)}
      </div>
      {visible === undefined ? !issue && <p role="status" className="text-sm text-muted-foreground">Loading history…</p>
        : !visible.length ? <p className="text-sm text-muted-foreground">
          {filter === "file" ? "No versions changed this file." : filter === "manual" ? "No saved copies yet." : "No versions saved yet."}
        </p> : <div className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <ol aria-label="Versions" className="max-h-52 divide-y divide-[var(--e2-hairline)] overflow-y-auto rounded-none border border-[var(--e2-hairline)] md:max-h-[50svh]">
            {visible.map((item) => <li key={item.id}>
              <button type="button" aria-pressed={selected?.id === item.id} onClick={() => setChosen(item.id)}
                className="grid w-full gap-1.5 px-3 py-2 text-left outline-offset-[-2px] transition-colors duration-150 ease-[var(--ease-out)] hover:bg-[var(--e2-surface)] aria-pressed:bg-[var(--e2-primary-wash)] focus-visible:outline-2 focus-visible:outline-[var(--e2-primary)]">
                <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
                  <span className="text-sm font-medium wrap-anywhere">{item.label}</span>
                  <Badge variant="outline">{kinds[item.kind]}</Badge>
                </span>
                <span className="text-xs text-foreground/80 tabular-nums">
                  <time dateTime={item.createdAt}>{date.format(new Date(item.createdAt))}</time>
                  {" · "}{item.changedPaths.length} {item.changedPaths.length === 1 ? "file" : "files"} changed
                </span>
              </button>
            </li>)}
          </ol>
          {selected && <section aria-label="Compare with current files" className="min-w-0 md:max-h-[50svh] md:overflow-y-auto md:pr-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-medium">Compared with current files</h3>
              <Button size="sm" type="button" variant="outline" disabled={!!busy || blocked || !comparison || "error" in comparison}
                onClick={() => setConfirm({ snapshot: selected.id })}>Replace all thesis files</Button>
            </div>
            {!comparison ? <p role="status" className="mt-2 text-sm text-muted-foreground">Comparing files…</p>
              : "error" in comparison ? <p role="alert" className="mt-2 text-sm">{comparison.error}</p>
              : comparison.files.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">{filesHere ? "This file matches." : "All thesis files match."}</p>
              : <ul className="mt-2 divide-y border-t">
                {comparison.files.map((file) => <FileRow key={file.path} file={file} blocked={!!busy || blocked}
                  replace={() => setConfirm({ snapshot: selected.id, path: file.path, removes: file.status === "added" })} />)}
              </ul>}
          </section>}
        </div>}
      <AlertDialog open={!!confirm} onOpenChange={(next) => { if (!next && busy !== "restoring") setConfirm(null); }}>
        <AlertDialogContent initialFocus={cancel}>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirm?.path ? "Replace this file?" : "Replace all thesis files?"}</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.path ? <><span className="font-mono wrap-anywhere">{confirm.path}</span>
                {confirm.removes ? " will be removed because it is absent from this version." : " will be replaced with the saved version."} </> :
                "Files will be replaced with this version. Files absent from it will be removed. "}
              Manuscript saves a safety copy of the current files first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel ref={cancel} disabled={busy === "restoring"}>Cancel</AlertDialogCancel>
            <Button type="button" variant="destructive" className="text-foreground focus-visible:border-ring focus-visible:ring-ring/50" disabled={busy === "restoring" || blocked}
              onClick={() => { void replace(); }}>{busy === "restoring" ? "Replacing…" : confirm?.path ? "Replace file" : "Replace all thesis files"}</Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </DialogContent>
  </Dialog>;
}
