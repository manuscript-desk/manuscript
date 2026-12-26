"use client";

import type { RefObject } from "react";
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from "@/components/ui/command";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { foldedFilter } from "@/components/folded-filter";
import { citable, labelCitations } from "@/lib/bibliography/cites";
import type { CiteKey } from "@/lib/bibliography/types";
import type { SourcePath } from "@/lib/latex/types";
import { useBibliography } from "./provider";
import { targetId } from "./targets";

export function CitePicker({ citeKey, opener, onClose }: { citeKey: CiteKey; opener: RefObject<HTMLElement | null>; onClose(): void }) {
  const { targets: all, run, agentWorking, ledger } = useBibliography();
  const targets = all.filter((target) => citable(target.anchor.text));
  const headings = [...new Set(targets.map((target) => target.heading))];
  const shown = (text: string, path: SourcePath) => ledger ? labelCitations(text, ledger.pdfInputs.includes(path), ledger) : text;
  return <Dialog open onOpenChange={(open) => { if (!open) onClose(); }}>
    <DialogContent finalFocus={opener}>
      <DialogHeader><DialogTitle>Cite in a sentence</DialogTitle><DialogDescription>Choose a sentence or plan item in this section.</DialogDescription></DialogHeader>
      <Command label="Sentence" filter={foldedFilter}>
        <CommandInput autoFocus aria-label="Sentence" placeholder="Find a sentence…" />
        <CommandList>
          <CommandEmpty>No sentences match.</CommandEmpty>
          {headings.map((heading) => <CommandGroup key={heading} heading={heading}>
            {targets.filter((target) => target.heading === heading).map((target) => <CommandItem key={targetId(target.anchor)} value={`${targetId(target.anchor)} ${shown(target.text, target.anchor.path)}`} disabled={agentWorking}
              onSelect={() => { void run({ type: "cite", key: citeKey, at: target.anchor }); onClose(); }}>
              <span className="line-clamp-2">{shown(target.text, target.anchor.path)}</span>
            </CommandItem>)}
          </CommandGroup>)}
        </CommandList>
      </Command>
    </DialogContent>
  </Dialog>;
}
