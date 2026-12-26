"use client";

import { useState, type RefObject } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { FOLDER, INCLUDABLE, INCLUDABLE_TEXT, NAME, slug, UPLOAD_ACCEPT, UPLOAD_LIMIT_BYTES, UPLOAD_LIMIT_TEXT } from "@/lib/figures/names";
import type { FiguresState } from "./use-figures";

function suggested(file: File): string { return `${slug(file.name)}.${file.name.split(".").at(-1)?.toLowerCase() ?? "png"}`; }
function encoded(file: File): Promise<string> {
  return new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(",")[1]); reader.onerror = () => reject(new Error("Could not read this file.")); reader.readAsDataURL(file); });
}

export function AddFigure({ initial, opener, state, onClose }: { initial: File | null; opener: RefObject<HTMLElement | null>; state: FiguresState; onClose(): void }) {
  const [file, setFile] = useState(initial);
  const [name, setName] = useState(initial ? suggested(initial) : "");
  const [folder, setFolder] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent finalFocus={opener}>
    <DialogHeader><DialogTitle>Add figure</DialogTitle><DialogDescription>Choose a {INCLUDABLE_TEXT} to keep in figures/.</DialogDescription></DialogHeader>
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault(); if (busy || state.agentWorking || !file) return;
      if (!INCLUDABLE.test(file.name)) { setError(`pdfLaTeX cannot include this type. Use ${INCLUDABLE_TEXT}.`); return; }
      if (file.size > UPLOAD_LIMIT_BYTES) { setError(`This file is over ${UPLOAD_LIMIT_TEXT}.`); return; }
      if (!NAME.test(name) || !FOLDER.test(folder)) { setError(`Choose a lower-case folder and a ${INCLUDABLE_TEXT} file name.`); return; }
      setBusy(true); setError(null);
      try {
        const result = await state.run({ type: "add", folder, name, data: await encoded(file) });
        if (result.status === "written" || result.status === "unchanged") onClose();
        else setError(result.status === "refused" ? result.message : result.status === "held" ? "The agent is working." : "The library changed. Try again.");
      } catch (failure) { setError(failure instanceof Error ? failure.message : "Could not read this file."); }
      finally { setBusy(false); }
    }}>
      <label className="grid min-w-0 gap-1.5">Figure file<Input type="file" autoFocus aria-label="Figure file" accept={UPLOAD_ACCEPT} disabled={busy || state.agentWorking} onChange={(event) => { const next = event.target.files?.[0] ?? null; setFile(next); if (next) setName(suggested(next)); setError(null); }} /></label>
      {initial && <p className="text-xs text-muted-foreground">{initial.name}</p>}
      <label className="grid min-w-0 gap-1.5">Folder<Input list="figure-folders" aria-label="Folder" value={folder} disabled={busy || state.agentWorking} onChange={(event) => setFolder(event.target.value)} placeholder="supplement, or empty for figures/" /></label>
      <datalist id="figure-folders">{state.library?.folders.map((folder) => <option key={folder} value={folder} />)}</datalist>
      <label className="grid min-w-0 gap-1.5">File name<Input aria-label="File name" value={name} disabled={busy || state.agentWorking} onChange={(event) => setName(event.target.value)} /></label>
      {error && <p role="alert" className="flex items-start gap-2 text-sm text-foreground"><AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /><span>{error}</span></p>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || state.agentWorking || !file}>{busy ? "Adding…" : "Add"}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
