"use client";

import { useState, type RefObject } from "react";
import { AlertCircleIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Textarea } from "@/components/ui/textarea";
import { slug } from "@/lib/figures/names";
import type { FigureFile, Placement } from "@/lib/figures/types";
import type { FiguresState } from "./use-figures";

type Subject = { mode: "place"; file: FigureFile } | { mode: "move"; placement: Placement };
export function PlaceFigure({ subject, heading: current, opener, state, onClose }: { subject: Subject; heading?: string | null; opener: RefObject<HTMLElement | null>; state: FiguresState; onClose(): void }) {
  const headings = state.library?.headings ?? [];
  const own = subject.mode === "move" ? headings.find((item) => item.label === subject.placement.heading && item.prose)?.label : undefined;
  const [heading, setHeading] = useState(own ?? headings.find((item) => item.label === current)?.label ?? headings.find((item) => item.prose)?.label ?? headings[0]?.label ?? "");
  const [into, setInto] = useState<"plan" | "prose">("prose");
  const [kind, setKind] = useState<"figure" | "table">("figure");
  const [caption, setCaption] = useState("");
  const [label, setLabel] = useState(`fig:${slug(subject.mode === "place" ? subject.file.path.split("/").at(-1)! : subject.placement.label ?? "figure")}`);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const move = subject.mode === "move";
  const disabled = busy || state.agentWorking;
  const available = headings.filter((heading) => move ? heading.prose : into === "prose" ? heading.prose : heading.plan);
  const chapters = [...new Set(available.map((heading) => heading.chapter))];

  const changeInto = (next: "plan" | "prose") => {
    setInto(next);
    const nextAvailable = headings.filter((item) => next === "prose" ? item.prose : item.plan);
    if (!nextAvailable.some((item) => item.label === heading)) {
      setHeading(nextAvailable.find((item) => item.label === current)?.label ?? nextAvailable[0]?.label ?? "");
    }
  };

  return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose(); }}><DialogContent finalFocus={opener}>
    <DialogHeader><DialogTitle>{move ? "Move into prose" : "Place figure"}</DialogTitle><DialogDescription>{move ? "Move the planned figure to the end of a prose section." : "Put the figure at the end of a section."}</DialogDescription></DialogHeader>
    <form className="grid min-w-0 gap-4" onSubmit={async (event) => {
      event.preventDefault(); if (disabled || !heading) return;
      setBusy(true); setError(null);
      const result = subject.mode === "move" ? subject.placement.label ? await state.run({ type: "move", label: subject.placement.label, heading }) : { status: "moved" as const }
        : await state.run({ type: "place", file: subject.file.path, heading, into, kind, caption, label });
      setBusy(false);
      if (result.status === "written" || result.status === "unchanged") onClose();
      else setError(result.status === "refused" ? result.message : result.status === "held" ? "The agent is working." : "That figure changed before the edit went in. Try again.");
    }}>
      <label className="grid min-w-0 gap-1.5">Section<select autoFocus aria-label="Section" value={heading} disabled={disabled} className="h-8 w-full min-w-0 rounded-lg border bg-background px-2 text-sm" onChange={(event) => setHeading(event.target.value)}><option value="" disabled>Choose a section</option>{chapters.map((chapter) => <optgroup key={chapter} label={chapter}>{available.filter((heading) => heading.chapter === chapter).map((heading) => <option key={heading.label} value={heading.label}>{heading.title}</option>)}</optgroup>)}</select></label>
      {!move && <>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5">Put it in</legend>
          <RadioGroup aria-label="Put it in" value={into} disabled={disabled} onValueChange={(value) => { if (value === "prose" || value === "plan") changeInto(value); }} className="flex w-fit flex-wrap gap-x-4 gap-y-1">
            {(["prose", "plan"] as const).map((value) => {
              const text = value === "prose" ? "Prose" : "Plan";
              return <label key={value} className="flex items-center gap-1.5 text-sm"><RadioGroupItem value={value} aria-label={text} /><span>{text}</span></label>;
            })}
          </RadioGroup>
        </fieldset>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5">Kind</legend>
          <RadioGroup aria-label="Kind" value={kind} disabled={disabled} onValueChange={(value) => {
            if (value !== "figure" && value !== "table") return;
            setKind(value);
            setLabel((currentLabel) => currentLabel.replace(/^(fig|tab):/, value === "figure" ? "fig:" : "tab:"));
          }} className="flex w-fit flex-wrap gap-x-4 gap-y-1">
            {(["figure", "table"] as const).map((value) => {
              const text = value === "figure" ? "Figure" : "Table";
              return <label key={value} className="flex items-center gap-1.5 text-sm"><RadioGroupItem value={value} aria-label={text} /><span>{text}</span></label>;
            })}
          </RadioGroup>
        </fieldset>
        <label className="grid min-w-0 gap-1.5">Caption<Textarea aria-label="Caption" value={caption} disabled={disabled} onChange={(event) => setCaption(event.target.value)} /></label>
        <label className="grid min-w-0 gap-1.5">Label<Input aria-label="Label" value={label} disabled={disabled} onChange={(event) => setLabel(event.target.value)} /></label>
      </>}
      {error && <p role="alert" className="flex items-start gap-2 text-sm text-foreground"><AlertCircleIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-destructive" /><span>{error}</span></p>}
      <DialogFooter><Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button><Button type="submit" disabled={disabled || !available.some((item) => item.label === heading) || !move && !caption.trim()}>{move ? "Move" : "Place"}</Button></DialogFooter>
    </form>
  </DialogContent></Dialog>;
}
