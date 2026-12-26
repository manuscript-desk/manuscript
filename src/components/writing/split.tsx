"use client";

import { PanelRightIcon } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { useBibliography } from "@/components/bibliography/provider";
import { ReferencesPanel } from "@/components/bibliography/references-panel";
import { FiguresPanel } from "@/components/figures/figures-panel";
import { McpCompanionPanel } from "@/components/mcp/companion-panel";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { cn } from "@/lib/utils";
import type { PaneTab, Surface } from "./session";
import { useWritingActions, useWritingWindow } from "./window";

type Slot = HTMLDivElement | null;
const Slots = createContext<{ references: Slot; figures: Slot }>({ references: null, figures: null });

export function PaneSurface({ id, title = "Whole thesis", kind = "map", alias = false }: {
  id?: string; title?: string; kind?: Surface["kind"]; alias?: boolean;
}) {
  const session = useWritingActions();
  useLayoutEffect(() => session.mount(id, kind, alias), [session, id, kind, alias]);
  useLayoutEffect(() => { session.updateSurface({ title }); }, [session, id, kind, alias, title]);
  return null;
}

export function SectionTools({ id, heading }: { id: string; heading: string | null }) {
  const session = useWritingWindow();
  const slots = useContext(Slots);
  const { setReferencesVisible, setAgentWorking } = useBibliography();
  const here = session.surface?.focus.kind === "section" && session.surface.focus.id === id && session.open;
  const refsVisible = here && session.tab === "references";
  useLayoutEffect(() => { setReferencesVisible(refsVisible); }, [refsVisible, setReferencesVisible]);
  useLayoutEffect(() => { setAgentWorking(false); }, [setAgentWorking]);
  return here && <>
    {slots.references && createPortal(<ReferencesPanel />, slots.references)}
    {slots.figures && createPortal(<FiguresPanel visible={session.tab === "figures"} heading={heading} />, slots.figures)}
  </>;
}

function syncMapPane(open: boolean) {
  const url = new URL(window.location.href);
  if (open) url.searchParams.set("pane", "mcp"); else url.searchParams.delete("pane");
  url.searchParams.delete("agent");
  window.history.replaceState(window.history.state, "", url);
}

export function PaneToggle({ map = false }: { map?: boolean }) {
  const session = useWritingWindow();
  const label = map ? "Connect MCP" : "Companion pane";
  return (
    <Button
      type="button"
      variant={session.open ? "secondary" : "outline"}
      size="sm"
      aria-label={label}
      title={label}
      aria-pressed={session.open}
      aria-keyshortcuts="Meta+."
      className="shrink-0 @max-md:px-2"
      onClick={() => {
        const next = !session.open;
        session.setOpen(next);
        if (map) syncMapPane(next);
        if (next) requestAnimationFrame(() => document.getElementById("writing-pane")?.focus());
      }}
    >
      <PanelRightIcon className="@md:hidden" aria-hidden="true" />
      <span className="hidden @md:inline @lg:hidden" aria-hidden="true">MCP</span>
      <span className="hidden @lg:inline">{label}</span>
    </Button>
  );
}

function Pane({ surface, setRefs, setFigs }: { surface: Surface; setRefs(node: Slot): void; setFigs(node: Slot): void }) {
  const session = useWritingWindow();
  const tabsRef = useRef<HTMLDivElement>(null);
  const [tabOverflow, setTabOverflow] = useState({ left: false, right: false });
  const syncTabOverflow = useCallback(() => {
    const el = tabsRef.current;
    if (!el) return;
    const left = el.scrollLeft > 1;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 1;
    setTabOverflow((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
  }, []);
  const map = surface.kind === "map";
  const tab: PaneTab = map ? "mcp" : session.tab;
  useEffect(() => {
    const el = tabsRef.current;
    if (!el) return;
    const frame = requestAnimationFrame(syncTabOverflow);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(syncTabOverflow) : null;
    observer?.observe(el);
    return () => {
      cancelAnimationFrame(frame);
      observer?.disconnect();
    };
  }, [syncTabOverflow, map, session.open, session.width]);

  return (
    <Tabs value={tab} onValueChange={(v) => session.show(v as PaneTab)} className="min-h-0 flex-1 gap-0">
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--e2-hairline)] bg-[var(--e2-surface)] px-3">
        <div className="relative flex min-w-0 flex-1 items-center">
          <TabsList
            ref={tabsRef}
            variant="line"
            aria-label="Panel"
            onScroll={syncTabOverflow}
            className="no-scrollbar min-w-0 flex-1 justify-start overflow-x-auto"
          >
            {!map && (
              <>
                <TabsTrigger value="references" className="flex-none shrink-0">References</TabsTrigger>
                <TabsTrigger value="figures" className="flex-none shrink-0">Figures</TabsTrigger>
              </>
            )}
            <TabsTrigger value="mcp" className="flex-none shrink-0">MCP</TabsTrigger>
          </TabsList>
          {tabOverflow.left && (
            <span
              aria-hidden="true"
              data-slot="tabs-overflow-left"
              className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-linear-to-r from-background to-transparent"
            />
          )}
          {tabOverflow.right && (
            <span
              aria-hidden="true"
              data-slot="tabs-overflow-right"
              className="pointer-events-none absolute inset-y-0 right-0 w-6 bg-linear-to-l from-background to-transparent"
            />
          )}
        </div>
        <Button type="button" variant="ghost" size="xs" className="shrink-0 text-muted-foreground" onClick={() => {
          session.setOpen(false);
          if (map) syncMapPane(false);
        }}>Close pane</Button>
      </div>
      <TabsContent value="mcp" keepMounted className="hidden min-h-0 flex-col data-[selected]:flex [&[hidden]]:hidden">
        <McpCompanionPanel
          surface={surface}
          active={session.open && tab === "mcp"}
          onOpenDesk={() => {
            session.setOpen(false);
            if (map) syncMapPane(false);
          }}
        />
      </TabsContent>
      {!map && (
        <>
          <TabsContent value="references" keepMounted className="hidden min-h-0 data-[selected]:block [&[hidden]]:hidden"><div className="h-full" ref={setRefs} /></TabsContent>
          <TabsContent value="figures" keepMounted className="hidden min-h-0 data-[selected]:block [&[hidden]]:hidden"><div className="h-full" ref={setFigs} /></TabsContent>
        </>
      )}
    </Tabs>
  );
}

function isEditableTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false;
  return (
    target.tagName === "INPUT" ||
    target.tagName === "TEXTAREA" ||
    target.tagName === "SELECT" ||
    target.isContentEditable ||
    target.closest(".cm-editor") !== null
  );
}

export function WritingSplit({ children }: { children: ReactNode }) {
  const session = useWritingWindow();
  const [references, setRefs] = useState<Slot>(null), [figures, setFigs] = useState<Slot>(null);
  const [dragging, setDragging] = useState(false);
  const layout = useRef<HTMLDivElement>(null);
  const mounted = !!session.surface;
  const open = mounted && session.open;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.altKey || event.shiftKey) return;
      if (event.key !== "." && event.key !== "\\") return;
      if (!session.surface || isEditableTarget(event.target)) return;
      event.preventDefault();
      const next = !session.open;
      session.setOpen(next);
      if (session.surface.kind === "map") syncMapPane(next);
      if (next) requestAnimationFrame(() => document.getElementById("writing-pane")?.focus());
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [session]);

  return (
    <Slots value={{ references, figures }}>
      <div
        ref={layout}
        className={cn("group/split relative flex min-h-0 min-w-0 flex-1 overflow-hidden", dragging && "select-none")}
        style={{ "--pane-width": session.width + "%" } as CSSProperties}
      >
        <div className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto overscroll-y-contain", open && "max-lg:hidden")}>
          {children}
        </div>
        {open && (
          <div
            role="separator"
            aria-label="Writing pane width"
            aria-orientation="vertical"
            aria-valuemin={30}
            aria-valuemax={66}
            aria-valuenow={Math.round(session.width)}
            tabIndex={0}
            className={cn(
              "relative hidden w-px shrink-0 cursor-col-resize touch-none transition-colors focus-visible:bg-ring focus-visible:outline-none after:absolute after:-inset-x-1.5 after:inset-y-0 lg:block",
              dragging ? "bg-ring" : "bg-border hover:bg-ring/60",
            )}
            onPointerDown={(e) => { e.currentTarget.setPointerCapture(e.pointerId); setDragging(true); }}
            onPointerUp={() => setDragging(false)}
            onPointerCancel={() => setDragging(false)}
            onLostPointerCapture={() => setDragging(false)}
            onPointerMove={(e) => {
              if (!e.currentTarget.hasPointerCapture(e.pointerId) || !layout.current) return;
              const r = layout.current.getBoundingClientRect();
              if (r.width) session.resize(100 * (r.right - e.clientX) / r.width);
            }}
            onKeyDown={(e) => {
              if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
                e.preventDefault();
                session.resize(session.width + (e.key === "ArrowLeft" ? 2 : -2));
              }
            }}
          />
        )}
        {!mounted && (
          <div
            aria-hidden="true"
            className="hidden h-full w-(--pane-width) shrink-0 border-l border-[var(--e2-hairline)] bg-[var(--e2-surface)] lg:group-has-[[data-desk-default-open]]/split:block"
          />
        )}
        <aside
          id="writing-pane"
          tabIndex={-1}
          hidden={!open}
          aria-label="Companion pane"
          className="flex h-full w-full min-w-0 shrink-0 flex-col overflow-hidden bg-[var(--e2-surface)] outline-none lg:w-(--pane-width) [&[hidden]]:hidden"
        >
          {session.surface && <Pane surface={session.surface} setRefs={setRefs} setFigs={setFigs} />}
        </aside>
      </div>
    </Slots>
  );
}
