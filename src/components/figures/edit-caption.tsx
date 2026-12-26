"use client";

import { useState, type RefObject } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import type { Placement } from "@/lib/figures/types";
import type { FiguresState } from "./use-figures";

export function EditCaption({ placement, opener, state, onClose }: { placement: Placement; opener: RefObject<HTMLElement | null>; state: FiguresState; onClose(): void }) {
  const [caption, setCaption] = useState(placement.captionSource ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent finalFocus={opener}>
    <DialogHeader><DialogTitle>Edit caption</DialogTitle><DialogDescription>Keep the figure label and change its caption.</DialogDescription></DialogHeader>
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault(); if (busy || state.agentWorking || !placement.label) return;
      setBusy(true); setError(null);
      const result = await state.run({ type: "caption", label: placement.label, caption });
      setBusy(false);
      if (result.status === "written" || result.status === "unchanged") onClose();
      else setError(result.status === "refused" ? result.message : "That figure changed before the edit went in. Try again.");
    }}>
      <label className="grid min-w-0 gap-1.5">Caption<Textarea autoFocus aria-label="Caption" value={caption} disabled={busy || state.agentWorking} onChange={(event) => setCaption(event.target.value)} /></label>
      {error && <p role="alert" className="flex items-start gap-2 text-sm text-foreground"><AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /><span>{error}</span></p>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={busy || state.agentWorking || !caption.trim()}>Save</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
