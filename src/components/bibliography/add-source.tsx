"use client";

import { useState, type RefObject } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Spinner } from "@/components/ui/spinner";
import { useBibliography } from "./provider";

export function AddSource({ initial, opener, onClose }: { initial: string; opener: RefObject<HTMLElement | null>; onClose(): void }) {
  const { run, agentWorking } = useBibliography();
  const [doi, setDoi] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}>
    <DialogContent finalFocus={opener}>
      <DialogHeader><DialogTitle>Add source</DialogTitle><DialogDescription>Paste a DOI, doi.org link or arXiv link.</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={async (event) => {
        event.preventDefault();
        if (busy || agentWorking || !doi.trim()) return;
        setBusy(true); setError(null);
        const result = await run({ type: "add", doi });
        setBusy(false);
        if (result.status === "written" || result.status === "unchanged") onClose();
        else setError(result.status === "refused" ? result.message : result.status === "held" ? "The agent is working." : "The library changed. Try again.");
      }}>
        <label className="grid gap-1.5">DOI or doi.org link<Input autoFocus aria-label="DOI or doi.org link" value={doi} onChange={(event) => setDoi(event.target.value)} disabled={busy} aria-invalid={!!error} /></label>
        {error && <p role="alert" className="flex items-start gap-2"><AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" />{error}</p>}
        {busy && <p role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner />Asking doi.org…</p>}
        <DialogFooter><Button type="submit" disabled={busy || agentWorking || !doi.trim()}>Add</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>;
}
