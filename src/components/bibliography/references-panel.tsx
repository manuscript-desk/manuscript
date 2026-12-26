"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AlertCircleIcon, GripVerticalIcon, MoreHorizontalIcon, TriangleAlertIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Spinner } from "@/components/ui/spinner";
import { CITE_MIME, labelCitations } from "@/lib/bibliography/cites";
import type { Bibliography, CiteSite, Entry, Numbering, Problem } from "@/lib/bibliography/types";
import { latexToText, searchFold } from "@/lib/thesis/latex";
import { cn } from "@/lib/utils";
import { AddSource } from "./add-source";
import { CitePicker } from "./cite-picker";
import { EvidenceDetail, EvidenceSummary } from "./evidence";
import { useBibliography } from "./provider";

export const paperHref = (key: string) => `/api/bibliography/paper?key=${encodeURIComponent(key)}`;
export const doiHref = (doi: string) => `https://doi.org/${doi.split("/").map(encodeURIComponent).join("/")}`;
export const notesHref = (root: string, key: string) => `vscode://file${`${root}/notes/papers/${key}.md`.split("/").map(encodeURIComponent).join("/")}`;
export const openLink = (url: string) => { window.open(url, "_blank", "noopener,noreferrer"); };

const EMPTY_SITES: CiteSite[] = [];

function scrollBehavior(): ScrollBehavior {
  return typeof window !== "undefined" && typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
}

export function NumberingStatus({ numbering, agentWorking, onSource }: { numbering: Numbering; agentWorking: boolean; onSource(): void }) {
  if (agentWorking) return <p role="status">The agent is working. You can cite when it finishes.</p>;
  if (numbering.state === "current") return <p role="status" />;
  if (numbering.state === "none") return <p role="status" className="text-muted-foreground">Numbers appear after the first build.</p>;
  if (numbering.state === "behind") return <p role="status" className="flex items-center gap-2 text-muted-foreground"><Spinner aria-hidden role="presentation" />Renumbering…</p>;
  return <p role="status" className="flex flex-wrap items-center gap-x-2"><AlertCircleIcon aria-hidden className="size-4 shrink-0 text-destructive" />The last build failed. These numbers come from the previous PDF.<Button variant="link" size="xs" className="px-0" onClick={onSource}>Open main.tex</Button></p>;
}

interface Refocus { keep(key: string): void; take(key: string): boolean }

function ReferenceRow({ entry, ledger, refocus }: { entry: Entry; ledger: Bibliography; refocus: Refocus }) {
  const { sitesByKey, selection, clearSelection, referenceFocus, agentWorking, root, go, run, showReference, setDragging, added } = useBibliography();
  const [expanded, setExpanded] = useState(false);
  const [picker, setPicker] = useState(false);
  const row = useRef<HTMLLIElement>(null);
  const more = useRef<HTMLButtonElement>(null);
  const sites = sitesByKey.get(entry.key) ?? EMPTY_SITES;
  const selected = selection?.key === entry.key;
  const open = expanded || selected;
  useEffect(() => { if (selected) row.current?.scrollIntoView({ block: "nearest", behavior: scrollBehavior() }); }, [selected, selection?.sequence]);
  // A row that changes group mounts again, so keep the keyboard focus on its More button across the move.
  useLayoutEffect(() => {
    const button = more.current;
    if (refocus.take(entry.key)) button?.focus();
    return () => { if (button && document.activeElement === button) refocus.keep(entry.key); };
  }, [entry.key, refocus]);
  return <li ref={row} role="listitem" aria-label={`${entry.label}, ${entry.title}`} draggable={!agentWorking}
    onDragStart={(event) => { if (agentWorking) { event.preventDefault(); return; } event.dataTransfer.setData(CITE_MIME, entry.key); event.dataTransfer.setData("text/plain", `\\cite{${entry.key}}`); event.dataTransfer.effectAllowed = "copy"; setDragging(entry.key); }}
    onDragEnd={() => setDragging(null)} className={cn("group border-b py-3", referenceFocus === entry.key && "rounded-md ring-2 ring-primary ring-inset")}>
    <div className="flex items-start gap-2">
      <GripVerticalIcon aria-hidden className="mt-1 size-3.5 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-150 group-hover:opacity-100 group-focus-within:opacity-100 pointer-coarse:opacity-100" />
      <span className="min-w-7 pt-0.5 text-xs text-muted-foreground tabular">{entry.use.kind === "numbered" ? `[${entry.use.number}]` : entry.use.kind === "waiting" ? "[…]" : ""}</span>
      <div className="min-w-0 flex-1">
        <button type="button" className="block w-full rounded-sm text-left outline-none focus-visible:ring-2 focus-visible:ring-ring" aria-expanded={open} onClick={() => { clearSelection(); setExpanded(!open); }}>
          <span className="block font-medium">{entry.label}</span>
          <span title={entry.title} className={cn("mt-0.5 block text-xs text-muted-foreground break-words", open ? "whitespace-normal" : "line-clamp-2")}>{entry.title}</span>
          <span className="mt-1 block text-xs text-muted-foreground tabular">{sites.length.toLocaleString("en-GB")} {sites.length === 1 ? "use" : "uses"}{added === entry.key && <span className="ml-2 inline-flex items-center gap-1"><span className="size-1.5 rounded-full bg-chart-2" />Added</span>}</span>
        </button>
        {entry.evidence && <EvidenceSummary evidence={entry.evidence} label={entry.label} noted={entry.notes} />}
      </div>
      <DropdownMenu><DropdownMenuTrigger render={<Button ref={more} variant="ghost" size="icon-xs" aria-label={`More for ${entry.label}`} />}><MoreHorizontalIcon /></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuItem disabled={agentWorking} onClick={() => setPicker(true)}>Cite in a sentence…</DropdownMenuItem>
            <DropdownMenuItem disabled={!entry.paper} onClick={() => openLink(paperHref(entry.key))}>Open paper</DropdownMenuItem>
            <DropdownMenuItem disabled={!entry.doi} onClick={() => { if (entry.doi) openLink(doiHref(entry.doi)); }}>Open DOI</DropdownMenuItem>
            <DropdownMenuItem disabled={!entry.notes} onClick={() => openLink(notesHref(root, entry.key))}>Open notes</DropdownMenuItem>
            <DropdownMenuItem onClick={() => { void navigator.clipboard.writeText(`\\cite{${entry.key}}`).then(() => toast.success("Citation copied."), () => toast.error("Could not copy the citation.")); }}>Copy \cite&#123;key&#125;</DropdownMenuItem>
            <DropdownMenuItem variant="destructive" disabled={agentWorking || sites.length > 0} onClick={() => void run({ type: "remove", key: entry.key })}>Remove from library</DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    {open && <div className="mt-3 flex flex-col gap-2 pl-12 text-xs">
      <p data-slot="reference-full-title" className="break-words font-medium text-foreground">{entry.title}</p>
      {entry.doi && <p>DOI <a className="break-all underline underline-offset-2" href={doiHref(entry.doi)} target="_blank" rel="noopener noreferrer">{entry.doi}</a></p>}
      {entry.evidence && <EvidenceDetail evidence={entry.evidence} label={entry.label} noted={entry.notes} notePath={`notes/papers/${entry.key}.md`} />}
      <div className="flex flex-wrap gap-2"><Button size="xs" variant="outline" disabled={!entry.paper} onClick={() => openLink(paperHref(entry.key))}>Open paper</Button><Button size="xs" variant="ghost" disabled={!entry.notes} onClick={() => openLink(notesHref(root, entry.key))}>Open notes</Button></div>
      <p className="font-medium">Cited in</p>
      {sites.length ? <ul className="flex flex-col gap-2">{sites.map((site) => <li key={`${site.path}:${site.line}:${site.column}`} className="flex items-start gap-2"><span className="min-w-0 flex-1"><span className="block">{labelCitations(latexToText(site.text), site.inPdf, ledger)}</span><span className="font-mono text-muted-foreground">{site.path}:{site.line}</span></span><Button size="xs" variant="ghost" onClick={() => go(site)}>Go</Button></li>)}</ul> : <p className="text-muted-foreground">Not cited.</p>}
      {sites.length > 0 && <p className="text-muted-foreground tabular">Cited in {sites.length.toLocaleString("en-GB")} {sites.length === 1 ? "place" : "places"}. Remove the citations before removing this source.</p>}
    </div>}
    {picker && <CitePicker citeKey={entry.key} opener={more} onClose={() => { setPicker(false); showReference(entry.key); }} />}
  </li>;
}

function ProblemRow({ problem, ledger }: { problem: Problem; ledger: Bibliography }) {
  const { go, openSource } = useBibliography();
  const text = problem.kind === "missing" ? `${problem.key} is not in the library.` : problem.kind === "duplicateKey" ? `${problem.key} appears more than once, at lines ${problem.lines.join(", ")}.`
    : problem.kind === "duplicateDoi" ? `${problem.doi} appears under ${problem.keys.join(", ")}.` : `Could not read the library at line ${problem.line}.`;
  return <li className="flex items-start gap-2 border-b py-3"><TriangleAlertIcon className="mt-0.5 size-4 shrink-0 text-destructive" aria-hidden /><button type="button" className="rounded-sm text-left underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring" onClick={() => {
    if (problem.kind === "missing") { const site = ledger.sites.find((site) => site.keys.includes(problem.key)); if (site) go(site); }
    else openSource({ path: "references/library.bib", line: problem.kind === "duplicateKey" ? problem.lines[0] : problem.kind === "unreadableLibrary" ? problem.line : 1 });
  }}>{text}</button></li>;
}

function VerificationSummary({ entries }: { entries: Entry[] }) {
  let missingPdfReader = 0;
  let storeUnavailable = 0;
  let uncheckedRecords = 0;
  let attentionEntries = 0;

  for (const entry of entries) {
    const evidence = entry.evidence;
    if (!evidence) continue;
    const readerMissing = evidence.pdf.state === "unreadable" && /make pdf-reader/i.test(evidence.pdf.reason);
    if (readerMissing) missingPdfReader++;
    if (
      (evidence.pdf.state === "not-checked" && evidence.pdf.reason === "store")
      || (evidence.quotes.state === "not-checked" && evidence.quotes.reason === "store")
    ) {
      storeUnavailable++;
    }
    if (evidence.record.state === "not-checked") uncheckedRecords++;
    const needsAttention = evidence.record.state === "differs"
      || ["doubtful", "different-paper", "no-author", "no-text", "unreadable"].includes(evidence.pdf.state)
      || (evidence.quotes.state === "checked" ? evidence.quotes.notFound.length > 0 : evidence.quotes.state === "not-checked" && evidence.quotes.reason === "note");
    if (needsAttention) attentionEntries++;
  }

  if (missingPdfReader === 0 && storeUnavailable === 0 && uncheckedRecords < 2) return null;

  return <div data-slot="references-verification-summary" className="flex items-start gap-2 border-b bg-muted/40 px-4 py-2 text-xs text-muted-foreground">
    <span aria-hidden className="mt-1.5 size-1.5 shrink-0 rounded-full bg-chart-3" />
    <div className="min-w-0 flex-1 space-y-0.5">
      {missingPdfReader > 0 && <p className="break-words text-foreground tabular">
        PDF verification unavailable for {missingPdfReader.toLocaleString("en-GB")} {missingPdfReader === 1 ? "source" : "sources"}. Run <code className="font-mono">make pdf-reader</code> once.
      </p>}
      {storeUnavailable > 0 && <p className="break-words text-foreground">
        Evidence folder unavailable; verification checks are paused.
      </p>}
      {uncheckedRecords > 0 && (missingPdfReader > 0 || storeUnavailable > 0 || uncheckedRecords >= 2) && <p className="tabular">
        {uncheckedRecords.toLocaleString("en-GB")} {uncheckedRecords === 1 ? "record" : "records"} not yet checked
        {missingPdfReader === 0 && attentionEntries > 0 ? ` · ${attentionEntries.toLocaleString("en-GB")} need attention` : ""}.
      </p>}
    </div>
  </div>;
}

export function ReferencesPanel() {
  const { ledger, error, agentWorking, openSource, selection, clearSelection } = useBibliography();
  const [filter, setFilter] = useState("");
  const [add, setAdd] = useState<string | null>(null);
  const addButton = useRef<HTMLButtonElement>(null);
  const moving = useRef<string | null>(null);
  const refocus = useMemo<Refocus>(() => ({
    keep: (key) => {
      moving.current = key;
      requestAnimationFrame(() => { if (moving.current === key) moving.current = null; });
    },
    take: (key) => {
      const match = moving.current === key && (document.activeElement === null || document.activeElement === document.body);
      if (match) moving.current = null;
      return match;
    },
  }), []);
  const search = searchFold(filter);
  const visible = ledger?.entries.filter((entry) => entry.key === selection?.key || searchFold(`${entry.key} ${entry.label} ${entry.title} ${entry.doi ?? ""}`).includes(search)) ?? [];
  const groups: [Entry["use"]["kind"], string][] = [["numbered", "In the PDF"], ["waiting", "Waiting for the next build"], ["planned", "Planned"], ["unused", "Not cited"]];
  return <div className="flex h-full min-h-0 flex-col" aria-label="References panel"
    onDragOver={(event) => { if (!event.dataTransfer.types.includes(CITE_MIME) && (event.dataTransfer.types.includes("text/uri-list") || event.dataTransfer.types.includes("text/plain"))) event.preventDefault(); }}
    onDrop={(event) => { if (event.dataTransfer.types.includes(CITE_MIME)) return; const value = (event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain")).split("\n").find((line) => line && !line.startsWith("#")); if (value) { event.preventDefault(); setAdd(value); } }}>
    <div className="flex flex-col gap-3 border-b px-4 py-3">
      <div className="flex gap-2"><Input aria-label="Filter references" placeholder="Filter references" value={filter} onChange={(event) => { clearSelection(); setFilter(event.target.value); }} /><Button ref={addButton} variant="outline" disabled={agentWorking} onClick={() => setAdd("")}>Add source</Button></div>
      {error ? <p role="status" className="flex items-center gap-2"><AlertCircleIcon aria-hidden className="size-4 shrink-0 text-destructive" />{error}</p> : <NumberingStatus numbering={ledger?.numbering ?? { state: "none" }} agentWorking={agentWorking} onSource={() => openSource({ path: "thesis/main.tex", line: 1 })} />}
    </div>
    {ledger && <VerificationSummary entries={ledger.entries} />}
    <ScrollArea className="min-h-0 flex-1"><div className="px-4 pb-8">
      {!!ledger?.problems.length && <ul aria-label="Reference problems">{ledger.problems.map((problem, index) => <ProblemRow key={index} problem={problem} ledger={ledger} />)}</ul>}
      {ledger ? groups.map(([kind, label]) => {
        const entries = visible.filter((entry) => entry.use.kind === kind);
        return entries.length ? <section key={kind} className="mt-4"><h2 className="text-xs font-medium text-muted-foreground">{label}</h2><ul aria-label={label}>{entries.map((entry) => <ReferenceRow key={entry.key} entry={entry} ledger={ledger} refocus={refocus} />)}</ul></section> : null;
      }) : <p className="py-4 text-muted-foreground">Loading references…</p>}
      {ledger && !visible.length && <p className="py-4 text-muted-foreground">{filter ? "No references match." : "Add a source to start citing."}</p>}
    </div></ScrollArea>
    {add !== null && <AddSource initial={add} opener={addButton} onClose={() => setAdd(null)} />}
  </div>;
}
