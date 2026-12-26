"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { MoreHorizontalIcon } from "lucide-react";
import { toast } from "sonner";
import { useBibliography } from "@/components/bibliography/provider";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { figureHref, FORMATS, PLAIN_PATH } from "@/lib/figures/names";
import type { FigureFile, Placement, Site } from "@/lib/figures/types";
import { plural } from "@/lib/state";
import { EditCaption } from "./edit-caption";
import { FigurePreview } from "./figure-preview";
import { PlaceFigure } from "./place-figure";
import type { FiguresState } from "./use-figures";

type Row = { kind: "placement"; placement: Placement } | { kind: "file"; file: FigureFile };
export interface FigureRefocus { keep(key: string): void; take(key: string): boolean }
export function FigureRow({ row, state, heading, refocus }: { row: Row; state: FiguresState; heading?: string | null; refocus: FigureRefocus }) {
  const { openSource } = useBibliography();
  const [expanded, setExpanded] = useState(false);
  const [dialog, setDialog] = useState<"place" | "move" | "caption" | null>(null);
  const more = useRef<HTMLButtonElement>(null);
  const placement = row.kind === "placement" ? row.placement : null;
  const include = placement?.includes[0];
  const file = row.kind === "file" ? row.file : state.library?.files.find((file) => include?.file.kind === "library" && file.path === include.file.path);
  const path = file?.path ?? include?.raw ?? placement?.at.path ?? "";
  const title = placement?.use.kind === "inPdf" ? `${placement.kind === "table" ? "Table" : "Figure"} ${placement.use.number}` : placement?.label ?? path;
  const noLabel = "Give this figure a label in the LaTeX tab first.";
  const captionLock = !placement?.label ? noLabel : placement.captionSource?.includes("\\label") ? "Edit this caption in the LaTeX tab, because its label sits inside the caption." : null;
  const plain = row.kind === "file" && PLAIN_PATH.test(row.file.path);
  const focusKey = placement?.label ?? placement?.id ?? path;
  useLayoutEffect(() => {
    const button = more.current;
    if (refocus.take(focusKey)) button?.focus();
    return () => { if (button && document.activeElement === button) refocus.keep(focusKey); };
  }, [focusKey, refocus]);
  const go = (site: Site) => openSource({ path: site.path, line: site.line });
  const copy = (value: string) => { void navigator.clipboard.writeText(value).then(() => toast.success("Copied."), () => toast.error("Could not copy.")); };
  return <li role="listitem" aria-label={placement ? `${placement.label ?? path}, ${placement.caption ?? "No caption"}` : `${path}, not placed`} className="border-b py-3">
    <div className="flex items-start gap-3">
      <FigurePreview file={file} include={include} />
      <button type="button" aria-label={`Details for ${title}`} aria-expanded={expanded} onClick={() => setExpanded(!expanded)} className="min-w-0 flex-1 rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring">
        <span className="block truncate font-medium tabular" title={title}>{title}</span>
        <span className="mt-0.5 block truncate text-xs text-muted-foreground">{placement?.caption ?? (placement ? "No caption" : "Not placed")}</span>
        <span className="mt-1 block truncate font-mono text-xs text-muted-foreground" title={path}>{path}</span>
        {placement && <span className="mt-1 block text-xs text-muted-foreground tabular">{placement.refs.length ? plural(placement.refs.length, "reference") : "No reference yet"}</span>}
      </button>
      <DropdownMenu><DropdownMenuTrigger render={<Button ref={more} variant="ghost" size="icon-xs" aria-label={`More for ${title}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            {placement && <DropdownMenuItem onClick={() => go(placement.at)}>Go to where it is placed</DropdownMenuItem>}
            {placement?.at.path.startsWith("thesis/plans/") && <DropdownMenuItem disabled={state.agentWorking || !placement.label} title={!placement.label ? noLabel : undefined} onClick={() => setDialog("move")}>Move into prose…</DropdownMenuItem>}
            {placement && <DropdownMenuItem disabled={state.agentWorking || !!captionLock} title={captionLock ?? undefined} onClick={() => setDialog("caption")}>Edit caption…</DropdownMenuItem>}
            {row.kind === "file" && <DropdownMenuItem disabled={state.agentWorking || !plain} title={plain ? undefined : "Add a copy of this file under a name of letters, digits and dashes, then place that copy."} onClick={() => setDialog("place")}>Place in a section…</DropdownMenuItem>}
            {placement && <DropdownMenuItem disabled={!placement.label} onClick={() => { if (placement.label) copy(`\\ref{${placement.label}}`); }}>{`Copy \\ref{${placement.label ?? "…"}}`}</DropdownMenuItem>}
            <DropdownMenuItem onClick={() => copy(path)}>Copy path</DropdownMenuItem>
            {file && <DropdownMenuItem render={<a href={figureHref(file.path)} target="_blank" rel="noreferrer" />}>Open file</DropdownMenuItem>}
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {expanded && <div className="mt-3 flex flex-col gap-3 text-xs">
      <FigurePreview file={file} include={include} expanded />
      {file && (FORMATS[file.type]?.preview ?? "none") === "none" && <p className="text-muted-foreground">No preview for this type.</p>}
      {row.kind === "file" && <p className="break-all font-mono text-muted-foreground">{file?.path}</p>}
      {placement?.caption && <p className="break-words">{placement.caption}</p>}
      {file && <div className="flex flex-col gap-1"><p className="font-medium">Origin</p><p className="break-words text-muted-foreground">{file.origin ?? "No origin note."}</p><a href={figureHref(file.path)} target="_blank" rel="noreferrer" className="block w-fit underline underline-offset-2">Open file</a></div>}
      {placement && <div className="flex flex-col gap-1.5"><p className="font-medium">Placed in</p><ul aria-label="Placed in"><li><Button variant="ghost" size="xs" className="max-w-full" aria-label={`Go to ${placement.at.path} line ${placement.at.line}`} onClick={() => go(placement.at)}><span className="truncate font-mono">{placement.at.path} line {placement.at.line}</span></Button></li></ul>
        <p className="font-medium">Referenced in</p><ul aria-label="Referenced in">{placement.refs.map((site, index) => <li key={`${site.path}:${site.line}:${index}`}><Button variant="ghost" size="xs" className="max-w-full" aria-label={`Go to ${site.path} line ${site.line}`} onClick={() => go(site)}><span className="truncate font-mono">{site.path} line {site.line}</span></Button></li>)}</ul>{!placement.refs.length && <p className="text-muted-foreground">No reference yet</p>}</div>}
    </div>}
    {(dialog === "place" && row.kind === "file" || dialog === "move" && placement) && <PlaceFigure subject={row.kind === "file" ? { mode: "place", file: row.file } : { mode: "move", placement: row.placement }} heading={heading} opener={more} state={state} onClose={() => setDialog(null)} />}
    {dialog === "caption" && placement && <EditCaption placement={placement} opener={more} state={state} onClose={() => setDialog(null)} />}
  </li>;
}
