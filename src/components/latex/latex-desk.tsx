"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircleIcon, ChevronDownIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuGroup, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useIsMobile } from "@/hooks/use-mobile";
import { dirty, saveLabel } from "@/lib/latex/buffer";
import { describeBuildIssue, diffConflictLines } from "@/lib/latex/build-issue";
import type { SourceAt, SourcePath } from "@/lib/latex/types";
import { cn } from "@/lib/utils";
import { CodePane, type CodePaneHandle } from "./code-pane";
import { HistoryControls } from "@/components/history/history-controls";
import { PdfPane, type PdfTarget } from "./pdf-pane";
import { Problems } from "./problems";
import { useWorkspace } from "./use-workspace";
import { sectionEndLine, sectionRange } from "./section-range";
import { sectionPages, type PdfPages } from "./pdf-pages";

export const LatexReveal = createContext<((at: SourceAt) => void) | null>(null);
export function useLatexReveal() { return useContext(LatexReveal); }

/** The part of the open prose file the tab shows by default: the heading whose `\label` is `label`, to the next heading of its level or higher. */
export interface LatexScope { label: string | null }

export function LatexDesk({ at, request, visible = true, scope }: { at: SourceAt; request?: SourceAt & { sequence: number }; visible?: boolean; scope?: LatexScope }) {
  const editor = useRef<CodePaneHandle>(null);
  const replace = useCallback((path: SourcePath, text: string) => editor.current?.replace(path, text), []);
  const workspace = useWorkspace(visible, replace);
  const { files, active, build, open, dispatch, recompile, sync } = workspace;
  const mobile = useIsMobile();
  const [pane, setPane] = useState("code");
  const [reveal, setReveal] = useState<(SourceAt & { sequence: number; focus: boolean }) | null>(null);
  const [target, setTarget] = useState<PdfTarget | null>(null);
  const [problems, setProblems] = useState(false);
  const [showConflictDiff, setShowConflictDiff] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [follow, setFollow] = useState<SourceAt | null>(null);
  const [whole, setWhole] = useState(false);
  const [pdfSection, setPdfSection] = useState<{ key: string; pages: PdfPages | null } | null>(null);
  const cursor = useRef({ line: at.line, column: 0 });
  const sequence = useRef(0);
  const [initialAt] = useState(at);
  const initialDone = useRef(false);
  const lastRequest = useRef<number | null>(null);
  const initialPath = files.find((file) => file.path === initialAt.path)?.path;
  const shownId = build.shown?.id;
  const sectionPath = files.find((file) => file.path === at.path)?.path;
  const sectionMode = !whole && scope?.label != null;
  const label = sectionMode && active?.path === sectionPath ? scope.label : null;
  const source = active?.text;
  const sourcePath = active?.path;
  const range = useMemo(() => source === undefined ? null : sectionRange(source, label), [source, label]);
  const firstLine = range?.firstLine;
  const lastLine = range && source !== undefined ? sectionEndLine(source, range) : undefined;
  const pdfRangeKey = range && shownId ? `${shownId}:${sourcePath}:${firstLine}:${lastLine}` : null;
  const syncedBuild = useRef<string | null>(null);
  const shownPages = build.shown?.outcome.kind === "built" ? build.shown.outcome.pages : null;
  const diagnostics = build.last?.outcome.kind === "built" || build.last?.outcome.kind === "failed" ? build.last.outcome.diagnostics : [];
  const buildIssue = useMemo(() => describeBuildIssue(build.last?.outcome), [build.last]);
  const errors = diagnostics.filter((item) => item.severity === "error").length;
  const warnings = diagnostics.filter((item) => item.severity === "warning").length;
  const counts = [errors ? `${errors} ${errors === 1 ? "error" : "errors"}` : "", warnings ? `${warnings} ${warnings === 1 ? "warning" : "warnings"}` : ""].filter(Boolean).join(", ");
  const fileItems = useMemo(() => files.map((file) => ({ value: file.path, label: file.path })), [files]);
  const conflictDiff = useMemo(
    () => active?.sync.kind === "conflict" && showConflictDiff ? diffConflictLines(active.sync.disk.text, active.text) : [],
    [active, showConflictDiff],
  );

  const revealSource = useCallback(async (at: SourceAt) => {
    const path = files.find((file) => file.path === at.path)?.path;
    if (!path) { setNotice("This file is not in the editable sources."); return; }
    if (sectionMode && (path !== sectionPath || range && (at.line < range.firstLine || at.line > range.lastLine))) setWhole(true);
    await open(path);
    cursor.current = { line: at.line, column: 0 };
    setReveal({ ...at, sequence: ++sequence.current, focus: true });
    setPane("code");
  }, [files, open, sectionMode, sectionPath, range]);

  useEffect(() => {
    if (!pdfRangeKey || firstLine === undefined || lastLine === undefined || !shownId || !sourcePath || !shownPages) return;
    let cancelled = false;
    const find = () => {
      syncedBuild.current = shownId;
      void Promise.all([firstLine, lastLine].map((line) => sync({ to: "pdf", build: shownId, path: sourcePath, line, column: 0 }))).then(([first, last]) => {
        if (!cancelled) setPdfSection({ key: pdfRangeKey, pages: sectionPages(shownId, first, last, shownPages) });
      });
    };
    const timer = setTimeout(find, syncedBuild.current === shownId ? 300 : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [pdfRangeKey, firstLine, lastLine, shownId, sourcePath, shownPages, sync]);

  useEffect(() => {
    if (!initialPath || initialDone.current) return;
    let cancelled = false;
    void open(initialPath).then(() => {
      if (cancelled) return;
      initialDone.current = true;
      cursor.current = { line: initialAt.line, column: 0 };
      setReveal({ path: initialPath, line: initialAt.line, sequence: ++sequence.current, focus: false });
      setFollow({ path: initialPath, line: initialAt.line });
    });
    return () => { cancelled = true; };
  }, [initialPath, initialAt, open]);

  useEffect(() => {
    if (!request || !visible || request.sequence === lastRequest.current || !files.some((file) => file.path === request.path)) return;
    lastRequest.current = request.sequence;
    void revealSource(request);
  }, [request, visible, files, revealSource]);

  useEffect(() => {
    if (!follow || !shownId) return;
    let cancelled = false;
    const path = files.find((file) => file.path === follow.path)?.path;
    if (!path) return;
    void sync({ to: "pdf", build: shownId, path, line: follow.line, column: 0 }).then((result) => {
      if (cancelled) return;
      if (result.to === "pdf") setTarget({ build: shownId, boxes: result.boxes, sequence: ++sequence.current });
      setFollow(null);
    });
    return () => { cancelled = true; };
  }, [follow, shownId, files, sync]);

  const showPdf = async () => {
    if (!active || !shownId) return;
    setPane("pdf");
    const result = await sync({ to: "pdf", build: shownId, path: active.path, ...cursor.current });
    if (result.to === "pdf") {
      setTarget({ build: shownId, boxes: result.boxes, sequence: ++sequence.current });
      setNotice(result.stale ? "The PDF is from an earlier version of this file. The position may be a line or two off." : null);
    } else if (result.to === "nothing") setNotice(result.reason);
  };
  const save = () => { if (active) dispatch(active.path, { type: "idle" }); void recompile(); };
  const openingSection = sectionMode && active?.path !== sectionPath;
  const code = active ? <div aria-hidden={openingSection || undefined} className={`h-full ${openingSection ? "invisible" : ""}`}><CodePane ref={editor} buffer={active} sectionLabel={label} diagnostics={diagnostics} reveal={reveal}
    onTyped={(path, text) => dispatch(path, { type: "typed", text })}
    onSave={save} onBuild={() => void recompile()} onShowPdf={() => void showPdf()} onCursor={(at) => { cursor.current = at; }} /></div>
    : <p className="p-4 text-xs text-muted-foreground">{files.length ? "Choose a source file." : "Loading source files…"}</p>;
  const pdfView: { kind: "whole" } | { kind: "section"; pages: PdfPages } | { kind: "computing"; previous: PdfPages | null } =
    openingSection || pdfRangeKey && pdfSection?.key !== pdfRangeKey ? { kind: "computing", previous: pdfSection?.pages ?? null } :
      pdfRangeKey && pdfSection?.pages ? { kind: "section", pages: pdfSection.pages } : { kind: "whole" };
  const pdfPages = pdfView.kind === "section" ? pdfView.pages : pdfView.kind === "computing" ? pdfView.previous ?? undefined : undefined;
  const noSectionPosition = pdfRangeKey && pdfSection?.key === pdfRangeKey && pdfSection.pages === null;
  const blockedPdfMessage = buildIssue?.kind === "blocked" ? buildIssue.pdfNotice : null;
  const pdf = <PdfPane shown={build.shown} failed={build.last?.outcome.kind === "failed" || build.last?.outcome.kind === "crashed"} blockedMessage={blockedPdfMessage} onOpenProblems={buildIssue ? () => setProblems(true) : undefined} target={target} pages={pdfPages} finding={pdfView.kind === "computing"}
    onSource={async (point) => {
      const result = await sync({ to: "source", ...point });
      if (result.to === "source") {
        await revealSource(result);
        setNotice(result.stale ? "This PDF is from an earlier version of the source. The position may be a line or two off." : null);
      } else if (result.to === "nothing") setNotice(result.reason);
    }} />;

  const problemsLabel = counts || buildIssue?.buttonLabel || "No problems";

  return <LatexReveal.Provider value={(at) => void revealSource(at)}>
    <div className="flex h-full min-h-0 flex-col" aria-label="LaTeX workspace">
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b px-2 py-1.5">
        <Select items={fileItems} value={active?.path ?? null} disabled={sectionMode} onValueChange={(value) => {
          const path = files.find((file) => file.path === value)?.path;
          if (path) void open(path);
        }}>
          <SelectTrigger size="sm" aria-label="Source file" className="max-w-64 font-mono text-xs"><SelectValue placeholder="Source file" /></SelectTrigger>
          <SelectContent><SelectGroup>{files.map((file) => <SelectItem key={file.path} value={file.path}><span className="font-mono text-xs">{file.path}</span></SelectItem>)}</SelectGroup></SelectContent>
        </Select>
        {scope?.label != null && <Button size="xs" variant="outline" onClick={() => {
          if (whole && sectionPath) { void open(sectionPath); setReveal({ path: sectionPath, line: at.line, sequence: ++sequence.current, focus: false }); }
          setWhole(!whole);
        }}>
          <span className="inline-grid">
            <span className={cn("col-start-1 row-start-1", whole && "invisible")} aria-hidden={whole || undefined}>Show the whole thesis</span>
            <span className={cn("col-start-1 row-start-1", !whole && "invisible")} aria-hidden={!whole || undefined}>Show this section</span>
          </span>
        </Button>}
        <span role="status" className="text-xs text-muted-foreground">{active ? saveLabel(active) : "Opening"}</span>
        <Button size="xs" variant="ghost" disabled={!active || !shownId} onClick={() => void showPdf()}>Show in PDF</Button>
        <Button size="xs" variant="outline" onClick={() => void recompile()}>
          <span className="inline-grid">
            <span className={cn("col-start-1 row-start-1", Boolean(build.running) && "invisible")} aria-hidden={Boolean(build.running) || undefined}>Recompile</span>
            <span className={cn("col-start-1 row-start-1", !build.running && "invisible")} aria-hidden={!build.running || undefined}>Recompiling…</span>
          </span>
        </Button>
        <DropdownMenu><DropdownMenuTrigger render={<Button size="icon-xs" variant="ghost" aria-label="Recompile options" />}><ChevronDownIcon /></DropdownMenuTrigger>
          <DropdownMenuContent><DropdownMenuGroup><DropdownMenuItem onClick={() => void recompile(true)}>Recompile from scratch</DropdownMenuItem></DropdownMenuGroup></DropdownMenuContent>
        </DropdownMenu>
        <Button size="xs" variant="ghost" aria-expanded={problems} className="tabular" onClick={() => setProblems(!problems)}>
          {buildIssue && !counts && <AlertCircleIcon aria-hidden data-icon="inline-start" className="text-destructive" />}
          {problemsLabel}
        </Button>
        <div className="ml-auto flex shrink-0 items-center">
          <HistoryControls activePath={active?.path} blocked={[...workspace.buffers.values()].some((buffer) => dirty(buffer) || buffer.sync.kind === "sending")} />
        </div>
      </div>
      {active?.sync.kind === "conflict" && <div className="shrink-0 border-b">
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-xs">
          <span className="mr-auto">You and the file changed the same lines.</span>
          <Button size="xs" variant="ghost" aria-expanded={showConflictDiff} onClick={() => setShowConflictDiff((shown) => !shown)}>
            {showConflictDiff ? "Hide comparison" : "Compare changes"}
          </Button>
          <Button size="xs" variant="outline" onClick={() => { setShowConflictDiff(false); dispatch(active.path, { type: "resolve", keep: "mine" }); }}>Keep mine</Button>
          <Button size="xs" variant="outline" onClick={() => { setShowConflictDiff(false); dispatch(active.path, { type: "resolve", keep: "disk" }); }}>Take the file&apos;s</Button>
        </div>
        {showConflictDiff && <div aria-label="Conflict comparison" className="max-h-56 overflow-auto border-t bg-muted/30 px-3 py-2 font-mono text-xs">
          <div className="mb-1.5 flex gap-3 font-sans text-muted-foreground">
            <span>− File on disk</span>
            <span>+ Yours</span>
          </div>
          {conflictDiff.length === 0 ? <p className="font-sans text-muted-foreground">No line differences found.</p> : <pre className="whitespace-pre-wrap break-words">{conflictDiff.map((row, index) => {
            if (row.kind === "gap") return <span key={index} className="block py-0.5 font-sans text-muted-foreground">… {row.count} unchanged {row.count === 1 ? "line" : "lines"} …</span>;
            const prefix = row.kind === "disk" ? "− " : row.kind === "mine" ? "+ " : "  ";
            return <span key={index} className={cn("block px-1", row.kind === "disk" && "bg-destructive/10", row.kind === "mine" && "bg-chart-2/10")}>{prefix}{row.text}</span>;
          })}</pre>}
        </div>}
      </div>}
      {(workspace.error || active?.sync.kind === "failed") && <p role="alert" className="flex items-start gap-2 border-b px-3 py-2 text-xs text-foreground">
        <AlertCircleIcon aria-hidden className="mt-0.5 size-3.5 shrink-0 text-destructive" />
        <span className="min-w-0 break-words">{workspace.error ?? (active?.sync.kind === "failed" ? active.sync.message : "")}</span>
      </p>}
      {notice && <p className="border-b px-3 py-2 text-xs text-muted-foreground">{notice}</p>}
      {label && !range && <p className="border-b px-3 py-2 text-xs text-muted-foreground">This section&apos;s label is missing from the source. Showing the whole file.</p>}
      {noSectionPosition && <p className="border-b px-3 py-2 text-xs text-muted-foreground">This section has no PDF position yet. Showing the whole thesis.</p>}
      {buildIssue && <div role="alert" className={cn("flex flex-wrap items-center gap-2 px-3 py-1.5 text-xs text-foreground", !problems && "border-b")}>
        <AlertCircleIcon aria-hidden className="size-3.5 shrink-0 text-destructive" />
        <p className="min-w-0 flex-1 break-words font-medium">
          {buildIssue.missingTool ? <>Build blocked: <code className="font-mono">{buildIssue.missingTool}</code> is not installed</> : buildIssue.summary}
        </p>
        <Button type="button" size="xs" variant="ghost" aria-expanded={problems} onClick={() => setProblems((open) => !open)}>
          {problems ? "Hide details" : buildIssue.kind === "blocked" ? "Setup details" : "Details"}
        </Button>
      </div>}
      {problems && <Problems diagnostics={diagnostics} issue={buildIssue} omitIssueSummary={Boolean(buildIssue)} onOpen={(at) => void revealSource(at)} />}
      {mobile ? <Tabs value={pane} onValueChange={(value) => setPane(String(value))} className="min-h-0 flex-1 gap-0">
        <TabsList aria-label="Code or PDF" variant="line" className="mx-2 shrink-0"><TabsTrigger value="code">Code</TabsTrigger><TabsTrigger value="pdf">PDF</TabsTrigger></TabsList>
        <TabsContent value="code" keepMounted className="min-h-0">{code}</TabsContent><TabsContent value="pdf" keepMounted className="min-h-0">{pdf}</TabsContent>
      </Tabs> : <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
        <ResizablePanel defaultSize="50%" minSize="25%">{code}</ResizablePanel><ResizableHandle /><ResizablePanel defaultSize="50%" minSize="25%">{pdf}</ResizablePanel>
      </ResizablePanelGroup>}
    </div>
  </LatexReveal.Provider>;
}
