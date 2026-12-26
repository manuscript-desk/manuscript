"use client";

import { Fragment, useEffect, useRef, useState } from "react";
import { TriangleAlertIcon } from "lucide-react";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { HoverCard, HoverCardContent, HoverCardTrigger } from "@/components/ui/hover-card";
import { Spinner } from "@/components/ui/spinner";
import { chipLabel, citable, citeInLine, citeKey, CITE_MIME, scanCites, splitCited, type RawCite } from "@/lib/bibliography/cites";
import type { CiteKey, CiteTarget, LineAnchor } from "@/lib/bibliography/types";
import type { SourceText } from "@/lib/latex/types";
import type { PlanItem, ProseBlock } from "@/lib/types";
import { latexToText } from "@/lib/thesis/latex";
import { cn } from "@/lib/utils";
import { useBibliography } from "./provider";
import { doiHref, openLink, paperHref } from "./references-panel";
import { itemTarget, proseTargets, targetId } from "./targets";

type LocatedCite = { cite: RawCite; at: LineAnchor };

const citeScanCache = new Map<string, { version: SourceText["version"]; text: string; byLine: Map<number, LocatedCite[]> }>();

function scrollBehavior(): ScrollBehavior {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

function scanSourceCites(source: SourceText): Map<number, LocatedCite[]> {
  const cached = citeScanCache.get(source.path);
  if (cached && cached.version === source.version && cached.text === source.text) return cached.byLine;
  const byLine = new Map<number, LocatedCite[]>();
  const lines = source.text.split("\n");
  for (let index = 0; index < lines.length; index++) {
    const text = lines[index];
    const found = scanCites(text);
    if (found.length) {
      const line = index + 1;
      byLine.set(line, found.map((cite) => ({ cite, at: { path: source.path, line, text } })));
    }
  }
  if (citeScanCache.size >= 64) {
    const oldest = citeScanCache.keys().next().value;
    if (oldest !== undefined) citeScanCache.delete(oldest);
  }
  citeScanCache.set(source.path, { version: source.version, text: source.text, byLine });
  return byLine;
}

function citations(path: string, first: number, last: number, sources: SourceText[]): LocatedCite[] {
  const source = sources.find((source) => source.path === path);
  if (!source) return [];
  const byLine = scanSourceCites(source);
  const result: LocatedCite[] = [];
  for (let line = first; line <= last; line++) {
    const entries = byLine.get(line);
    if (entries) result.push(...entries);
  }
  return result;
}

function Citation({ cite, at }: LocatedCite) {
  const { ledger, entriesByKey, agentWorking, showReference, run } = useBibliography();
  const [hover, setHover] = useState(false);
  const [menu, setMenu] = useState(false);
  if (!ledger) return <span className="text-muted-foreground">[…]</span>;
  const label = chipLabel(cite, ledger.pdfInputs.includes(at.path), ledger);
  return <HoverCard open={hover && !menu} onOpenChange={setHover}>
    <DropdownMenu open={menu} onOpenChange={(open) => { setMenu(open); if (open) setHover(false); }}>
      <DropdownMenuTrigger render={<HoverCardTrigger render={<button type="button" aria-label={`Citation ${label.text}`} className={cn("inline-flex cursor-pointer items-center gap-1 rounded-[var(--e2-radius-control)] border border-[var(--e2-hairline)] bg-[var(--e2-surface)] px-1.5 py-0.5 align-baseline font-sans text-xs leading-4 text-[var(--e2-ink)] outline-none transition-colors duration-150 ease-[var(--ease-out)] hover:border-[var(--e2-border-control)] hover:bg-[var(--e2-primary-wash)] hover:text-[var(--e2-primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--e2-primary)]",
        label.tone === "error" && "border-[var(--e2-del-ink)] bg-[var(--e2-del-bg)] text-[var(--e2-del-ink)]", label.tone === "muted" && "text-[var(--e2-ink-muted)]", label.tone === "planned" && "text-[var(--e2-ink-muted)] italic")} />} />}>
        {label.tone === "error" && <TriangleAlertIcon aria-hidden className="size-3 text-destructive" />}{label.text}
      </DropdownMenuTrigger>
      <DropdownMenuContent className="w-60">
        {cite.keys.map((key) => {
          const entry = entriesByKey.get(key);
          return <DropdownMenuGroup key={key}><DropdownMenuLabel>{entry?.label ?? key}</DropdownMenuLabel>
            <DropdownMenuItem onClick={() => showReference(key)}>Show in references</DropdownMenuItem>
            <DropdownMenuItem disabled={!entry?.paper} onClick={() => openLink(paperHref(key))}>Open paper</DropdownMenuItem>
            <DropdownMenuItem disabled={!entry?.doi} onClick={() => { if (entry?.doi) openLink(doiHref(entry.doi)); }}>Open DOI</DropdownMenuItem>
            <DropdownMenuItem disabled={agentWorking} variant="destructive" onClick={() => void run({ type: "uncite", key, at: { ...at, column: cite.column } })}>Remove from this sentence</DropdownMenuItem>
          </DropdownMenuGroup>;
        })}
      </DropdownMenuContent>
    </DropdownMenu>
    <HoverCardContent className="max-h-64 overflow-y-auto">{cite.keys.map((key) => { const entry = entriesByKey.get(key); return <div key={key} className="py-1"><p className="font-medium">{entry?.label ?? key}</p><p className="mt-0.5 break-words text-xs text-muted-foreground">{entry?.title ?? "Not in the library."}</p></div>; })}</HoverCardContent>
  </HoverCard>;
}

function CitedText({ text, sites, target }: { text: string; sites: LocatedCite[]; target: CiteTarget | null }) {
  const { sources, entriesByKey, dragging, setDragging, run, agentWorking, sentenceFocus } = useBibliography();
  const [over, setOver] = useState(false);
  const [pending, setPending] = useState<CiteKey | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const element = useRef<HTMLSpanElement>(null);
  const focused = !!target && sentenceFocus?.id === targetId(target.anchor);
  useEffect(() => {
    if (!focused) return;
    const frame = requestAnimationFrame(() => { element.current?.scrollIntoView({ block: "center", behavior: scrollBehavior() }); element.current?.focus({ preventScroll: true }); });
    return () => cancelAnimationFrame(frame);
  }, [focused, sentenceFocus?.sequence]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  let display = text;
  let located = sites;
  let previewing = false;
  const preview = !agentWorking && target ? pending ?? (over ? dragging : null) : null;
  if (preview && target) {
    const changed = citeInLine(target.anchor.text, preview);
    if (changed) {
      previewing = true;
      const clean = (raw: string) => latexToText(target.kind === "item" ? raw.replace(/^\s*\\item(?:\[[^\]]*\])?\s*(?:\\textbf\{[^}]*:\}\s*)?/, "") : raw);
      const before = clean(target.anchor.text);
      const after = clean(changed);
      const index = display.lastIndexOf(before);
      if (index >= 0) display = display.slice(0, index) + after + display.slice(index + before.length);
      else display = display.replace(/([.!?]["'’”)\]]*)?$/, ` [${preview}]$1`);
      located = [...sites.filter((site) => site.at.line !== target.anchor.line || site.at.path !== target.anchor.path), ...scanCites(changed).map((cite) => ({ cite, at: target.anchor }))];
    }
  }
  const content = splitCited(display, located.map((site) => site.cite)).map((segment, index) => {
    if (segment.kind === "text") return <Fragment key={index}>{segment.text}</Fragment>;
    const site = located.find((site) => site.cite === segment.cite)!;
    if (previewing && preview && segment.cite.keys.includes(preview)) {
      const label = entriesByKey.get(preview)?.label.replace(" et al.", "") ?? preview;
      return <span key={index} aria-label="Citation preview" className="inline-flex items-center gap-1 rounded-[var(--e2-radius-control)] border border-dashed border-[var(--e2-primary)] bg-[var(--e2-primary-wash)] px-1.5 font-sans text-xs text-[var(--e2-primary)]">{pending && <Spinner aria-hidden role="presentation" className="size-3" />}[{label}]</span>;
    }
    return <Citation key={index} {...site} />;
  });
  if (!target || agentWorking || !citable(target.anchor.text)) return <>{content}</>;
  const fresh = sources.find((source) => source.path === target.anchor.path)?.editable;
  if (!fresh) return <>{content}</>;
  return <span ref={element} id={targetId(target.anchor)} role="group" aria-label={`Cite here: ${target.text.split(/\s+/).slice(0, 8).join(" ")}`} tabIndex={-1}
    className={cn("rounded-sm outline-none", dragging && "outline outline-1 outline-dashed outline-border", over && "bg-primary/10 outline-primary", focused && "ring-2 ring-primary")}
    onDragOver={(event) => { if (event.dataTransfer.types.includes(CITE_MIME)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; setOver(true); } }}
    onDragLeave={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); }}
    onDrop={async (event) => {
      if (!event.dataTransfer.types.includes(CITE_MIME)) return;
      event.preventDefault();
      const key = citeKey(event.dataTransfer.getData(CITE_MIME));
      setOver(false); setDragging(null);
      if (!key) return;
      setPending(key);
      const result = await run({ type: "cite", key, at: target.anchor });
      if (result.status === "written") timer.current = setTimeout(() => setPending(null), 2000);
      else setPending(null);
    }}>{content}</span>;
}

export function CitedBlock({ path, block }: { path: string; block: ProseBlock }) {
  const { sources } = useBibliography();
  const targets = proseTargets(path, block, sources, "");
  if (!targets.length) return <p className="text-pretty">{block.text}</p>;
  return <p className="text-pretty">{targets.map((target, index) => <Fragment key={targetId(target.anchor)}>{index > 0 && " "}<CitedText text={target.text} target={target}
    sites={citations(path, targets.length === 1 ? block.line : target.anchor.line, targets.length === 1 ? block.endLine : target.anchor.line, sources)} /></Fragment>)}</p>;
}

export function CitedItem({ path, item, text }: { path: string; item: PlanItem; text: string }) {
  const { sources } = useBibliography();
  return <CitedText text={text} target={itemTarget(path, item, sources, "")} sites={citations(path, item.line, item.endLine, sources)} />;
}
