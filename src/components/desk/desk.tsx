"use client";

import { PaneSurface, SectionTools } from "@/components/writing/split";
import { useWritingActions } from "@/components/writing/window";
import dynamic from "next/dynamic";
import { useMemo, useRef, useState } from "react";

import { CitedBlock } from "@/components/bibliography/cited";
import { BibliographyProvider } from "@/components/bibliography/provider";
import { PlanView } from "@/components/desk/plan-view";
import { RedlineStrip, type RedlineData } from "@/components/desk/redline-strip";
import { Button } from "@/components/ui/button";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Skeleton } from "@/components/ui/skeleton";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { plural } from "@/lib/state";
import type { Counts, PlanItem, ProseBlock, Section, SourceLocation } from "@/lib/types";
import type { SourceAt, SourceText } from "@/lib/latex/types";

const NO_PROSE_REASON = "No matching prose heading yet.";

const LatexDesk = dynamic(() => import("@/components/latex/latex-desk").then((module) => module.LatexDesk), {
  ssr: false,
  loading: () => (
    <div role="status" aria-label="Loading LaTeX editor" className="flex h-full flex-col gap-3 p-4">
      <div className="flex items-center gap-2">
        <Skeleton className="h-7 w-48" />
        <Skeleton className="h-7 w-28" />
        <Skeleton className="ml-auto h-7 w-24" />
      </div>
      <div className="grid min-h-0 flex-1 grid-cols-1 gap-3 lg:grid-cols-2">
        <Skeleton className="h-full w-full" />
        <Skeleton className="hidden h-full w-full lg:block" />
      </div>
    </div>
  ),
});

export interface DeskUnit {
  id: string;
  kind: "chapter" | "section";
  title: string;
  label: string | null;
  file: string;
  absFile: string;
  line: number;
  endLine: number;
  planLocation: (SourceLocation & { absFile: string }) | null;
  proseLocation: (SourceLocation & { absFile: string }) | null;
  items: PlanItem[];
  prose: ProseBlock[];
  counts: Counts;
  children: Section[];
  sources: SourceText[];
  redline?: RedlineData | null;
}

export function editorHref(absFile: string, line: number) {
  return `vscode://file${absFile.split("/").map(encodeURIComponent).join("/")}:${line}`;
}

function describe(counts: Counts) {
  const parts = [plural(counts.have, "point"), plural(counts.todo, "to-do")];
  if (counts.figure) parts.push(plural(counts.figure, "figure"));
  const prose = counts.words ? `${plural(counts.words, "word")} of prose` : "No prose yet";
  return `${prose}. The plan holds ${parts.join(", ")}.`;
}

function Prose({ blocks, path }: { blocks: ProseBlock[]; path: string }) {
  if (!blocks.length) return null;
  return (
    <div className="e2-prose mt-8 space-y-5">
      {blocks.map((block) => (
        <CitedBlock key={block.line} path={path} block={block} />
      ))}
    </div>
  );
}

function lineRange({ line, endLine }: SourceLocation) {
  return line === endLine ? String(line) : `${line}–${endLine}`;
}

function Document({ unit, onEdit }: { unit: DeskUnit; onEdit: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--e2-page)]">
      <ScrollArea className="min-h-0 flex-1">
        <article className="mx-auto max-w-[70ch] px-6 pt-9 pb-24 md:px-10">
          <header className="border-b border-[var(--e2-hairline)] pb-5">
            <h1 className="font-sans text-[1.5rem] leading-tight font-bold tracking-tight text-balance text-[var(--e2-ink)]">
              {unit.title}
            </h1>
            <p className="mt-1.5 text-sm text-[var(--e2-ink-secondary)]">{describe(unit.counts)}</p>
            <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5">
              {unit.planLocation ? (
                <a
                  href={editorHref(unit.planLocation.absFile, unit.planLocation.line)}
                  className="e2-path text-xs text-[var(--e2-ink-muted)] hover:text-[var(--e2-primary)] hover:underline"
                  title="Open plan in your editor"
                >
                  Plan {unit.planLocation.file}:{lineRange(unit.planLocation)}
                </a>
              ) : (
                <p className="text-xs text-[var(--e2-ink-muted)]">No plan yet</p>
              )}
              {unit.proseLocation ? (
                <a
                  href={editorHref(unit.proseLocation.absFile, unit.proseLocation.line)}
                  className="e2-path text-xs text-[var(--e2-ink-muted)] hover:text-[var(--e2-primary)] hover:underline"
                  title="Open prose in your editor"
                >
                  Prose {unit.proseLocation.file}:{lineRange(unit.proseLocation)}
                </a>
              ) : (
                <p className="text-xs text-[var(--e2-ink-muted)]">No matching prose heading.</p>
              )}
              <span className="inline-block" title={unit.proseLocation ? undefined : NO_PROSE_REASON}>
                <Button
                  variant="outline"
                  size="xs"
                  onClick={onEdit}
                  disabled={!unit.proseLocation}
                >
                  Edit here
                </Button>
              </span>
            </div>
          </header>
          <Prose blocks={unit.prose} path={unit.proseLocation?.file ?? unit.file} />
          <PlanView unit={unit} />
        </article>
      </ScrollArea>
      {unit.redline && <RedlineStrip redline={unit.redline} />}
    </div>
  );
}

export function Desk({ unit }: { unit: DeskUnit }) {
  const session = useWritingActions();
  const [view, setView] = useState<"section" | "latex">("section");
  const [opened, setOpened] = useState(false);
  const [target, setTarget] = useState<{ unitId: string; at: SourceAt & { sequence: number } } | null>(null);
  const revealSequence = useRef(0);
  const sectionAt = useMemo(() => unit.proseLocation ? { path: unit.proseLocation.file, line: unit.proseLocation.line } : null, [unit.proseLocation]);
  const changeView = (value: unknown) => {
    if (value !== "section" && value !== "latex") return;
    if (value === "latex") setOpened(true);
    setView(value);
  };
  const root = unit.absFile.slice(0, -unit.file.length - 1);
  // Without a prose heading the LaTeX tab is off, so a source position opens in the author's editor instead.
  const revealSource = (at: SourceAt) => {
    if (!sectionAt) { window.open(editorHref(`${root}/${at.path}`, at.line), "_self"); return; }
    setTarget({ unitId: unit.id, at: { ...at, sequence: ++revealSequence.current } });
    changeView("latex");
  };
  const edit = () => { if (sectionAt) revealSource(sectionAt); };
  return <BibliographyProvider unit={unit} sources={unit.sources} root={root} sectionVisible={view === "section"}
    onSection={() => changeView("section")} onReferences={() => session.show("references")} onSource={revealSource}>
    <PaneSurface id={unit.id} title={unit.title} kind={unit.kind} />
    <SectionTools id={unit.id} heading={unit.label} />
    <Tabs value={view} onValueChange={changeView} data-desk-default-open="" className="min-h-0 flex-1 gap-0">
      <div className="flex h-11 shrink-0 items-center border-b border-[var(--e2-hairline)] bg-[var(--e2-page)] px-3"><TabsList variant="line" aria-label="Document">
        <TabsTrigger value="section">Section</TabsTrigger>
        <TabsTrigger value="latex" disabled={!sectionAt} title={sectionAt ? undefined : NO_PROSE_REASON}>LaTeX</TabsTrigger>
      </TabsList></div>
      <TabsContent value="section" keepMounted className="hidden min-h-0 data-[selected]:block [&[hidden]]:hidden"><Document unit={unit} onEdit={edit} /></TabsContent>
      <TabsContent value="latex" keepMounted className="hidden min-h-0 data-[selected]:block [&[hidden]]:hidden">{opened && sectionAt &&
        <LatexDesk at={sectionAt} scope={{ label: unit.label }} request={target?.unitId === unit.id ? target.at : undefined} visible={view === "latex"} />}</TabsContent>
    </Tabs>
  </BibliographyProvider>;
}
