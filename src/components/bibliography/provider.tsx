"use client";

import { createContext, startTransition, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import type { SourceAt, SourceText } from "@/lib/latex/types";
import type { Bibliography, BibCommand, BibResult, CiteKey, CiteSite, Entry, Numbering } from "@/lib/bibliography/types";
import { citeTargets, targetId, type CiteUnit } from "./targets";

interface BibliographyContext {
  ledger: Bibliography | null;
  sitesByKey: Map<string, CiteSite[]>;
  entriesByKey: Map<string, Entry>;
  error: string | null;
  sources: SourceText[];
  targets: ReturnType<typeof citeTargets>;
  root: string;
  agentWorking: boolean;
  selection: { key: CiteKey; sequence: number } | null;
  referenceFocus: CiteKey | null;
  sentenceFocus: { id: string; sequence: number } | null;
  dragging: CiteKey | null;
  added: CiteKey | null;
  run(command: BibCommand): Promise<BibResult>;
  showReference(key: CiteKey): void;
  clearSelection(): void;
  go(site: CiteSite): void;
  openSource(at: SourceAt): void;
  setDragging(key: CiteKey | null): void;
  setReferencesVisible(visible: boolean): void;
  setAgentWorking(working: boolean): void;
}

const Context = createContext<BibliographyContext | null>(null);

export function BibliographyProvider({ unit, sources, root, sectionVisible, onSection, onReferences, onSource, children }: {
  unit: CiteUnit;
  sources: SourceText[];
  root: string;
  sectionVisible: boolean;
  onSection(): void;
  onReferences(): void;
  onSource(at: SourceAt): void;
  children: ReactNode;
}) {
  const router = useRouter();
  const [ledger, setLedger] = useState<Bibliography | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [referencesVisible, setReferencesVisible] = useState(false);
  const [localWorking, setAgentWorking] = useState(false);
  const [selection, setSelection] = useState<BibliographyContext["selection"]>(null);
  const [referenceFocus, setReferenceFocus] = useState<CiteKey | null>(null);
  const [sentenceFocus, setSentenceFocus] = useState<BibliographyContext["sentenceFocus"]>(null);
  const [dragging, setDragging] = useState<CiteKey | null>(null);
  const [added, setAdded] = useState<CiteKey | null>(null);
  const revision = useRef<Bibliography["revision"] | null>(null);
  const sequence = useRef(0);
  const numberingRef = useRef<Numbering["state"]>("none");
  const focusTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const addedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const targets = useMemo(() => citeTargets(unit, sources), [unit, sources]);
  const agentWorking = localWorking || ledger?.agentWorking === true;

  const entriesByKey = useMemo(() => {
    const map = new Map<string, Entry>();
    if (!ledger) return map;
    for (const entry of ledger.entries) map.set(entry.key, entry);
    return map;
  }, [ledger]);

  const sitesByKey = useMemo(() => {
    const map = new Map<string, CiteSite[]>();
    if (!ledger) return map;
    const wildcards: { index: number; site: CiteSite }[] = [];
    const direct = new Map<string, { index: number; site: CiteSite }[]>();
    for (let index = 0; index < ledger.sites.length; index++) {
      const site = ledger.sites[index];
      if (site.command === "nocite" && site.keys.some((key) => key === "*")) {
        wildcards.push({ index, site });
        continue;
      }
      for (const key of new Set(site.keys)) {
        const list = direct.get(key);
        if (list) list.push({ index, site });
        else direct.set(key, [{ index, site }]);
      }
    }
    if (wildcards.length === 0) {
      for (const [key, list] of direct) map.set(key, list.map((item) => item.site));
      return map;
    }
    for (const entry of ledger.entries) {
      const own = direct.get(entry.key) ?? [];
      if (own.length === 0) {
        map.set(entry.key, wildcards.map((item) => item.site));
      } else {
        const merged = [...own, ...wildcards].sort((a, b) => a.index - b.index).map((item) => item.site);
        map.set(entry.key, merged);
      }
    }
    for (const [key, list] of direct) {
      if (!map.has(key)) map.set(key, list.map((item) => item.site));
    }
    return map;
  }, [ledger]);

  useEffect(() => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    let busy = false;
    let numbering = numberingRef.current;
    const delay = () => document.hidden ? 10_000 : numbering === "behind" ? 1000 : sectionVisible || referencesVisible ? 2000 : 10_000;
    const tick = async () => {
      if (!live || busy) return;
      if (timer) clearTimeout(timer);
      busy = true;
      controller = new AbortController();
      try {
        const response = await fetch(`/api/bibliography${revision.current ? `?known=${revision.current}` : ""}`, { signal: controller.signal, cache: "no-store" });
        const data = await response.json() as Bibliography | { unchanged: Bibliography["revision"] } | { error: string };
        if (!live) return;
        if (!response.ok || "error" in data) throw new Error("error" in data ? data.error : "Could not read the references.");
        setError(null);
        if (!("unchanged" in data)) {
          revision.current = data.revision;
          numbering = data.numbering.state;
          numberingRef.current = numbering;
          setLedger(data);
          if (sources.some((source) => data.versions[source.path] !== source.version)) startTransition(() => router.refresh());
        }
      } catch (failure) {
        if (live && !(failure instanceof Error && failure.name === "AbortError")) setError("Could not read the references. Trying again.");
      } finally {
        busy = false;
        if (live) timer = setTimeout(() => void tick(), delay());
      }
    };
    const visibility = () => { if (!document.hidden) void tick(); };
    document.addEventListener("visibilitychange", visibility);
    void tick();
    return () => { live = false; controller?.abort(); if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); };
  }, [sources, sectionVisible, referencesVisible, router]);

  useEffect(() => () => {
    if (focusTimer.current) clearTimeout(focusTimer.current);
    if (addedTimer.current) clearTimeout(addedTimer.current);
  }, []);

  const showReference = useCallback((key: CiteKey) => {
    setSelection({ key, sequence: ++sequence.current });
    setReferenceFocus(key);
    setSentenceFocus(null);
    if (focusTimer.current) clearTimeout(focusTimer.current);
    focusTimer.current = setTimeout(() => setReferenceFocus(null), 2000);
    onReferences();
  }, [onReferences]);

  const clearSelection = useCallback(() => setSelection(null), []);

  const run = useCallback(async function execute(command: BibCommand): Promise<BibResult> {
    if (agentWorking) {
      toast.error("The agent is working. You can cite when it finishes.");
      return { status: "held", sectionId: "this document" };
    }
    try {
      const response = await fetch("/api/bibliography", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command) });
      const result = await response.json() as BibResult & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not change the references. Try again.");
      if (result.status === "written") {
        const label = entriesByKey.get(result.key)?.label ?? result.key;
        const verb = command.type === "cite" ? "Cited" : command.type === "uncite" ? "Removed citation to" : command.type === "add" ? "Added" : command.type === "remove" ? "Removed" : "Undid the change to";
        toast.success(`${verb} ${label}.`, { action: { label: "Undo", onClick: () => void execute({ type: "undo", token: result.undo }) } });
        for (const warning of result.warnings ?? []) toast.warning(`${label}: ${warning}.`, { duration: Infinity, closeButton: true });
        revision.current = null;
        startTransition(() => router.refresh());
        if (command.type === "add") {
          setAdded(result.key);
          if (addedTimer.current) clearTimeout(addedTimer.current);
          addedTimer.current = setTimeout(() => setAdded(null), 5000);
          showReference(result.key);
        }
      } else if (result.status === "unchanged") {
        if (command.type === "add") { toast(`Already in the library as ${result.key}.`); showReference(result.key); }
      } else if (result.status === "held") toast.error("The agent is working. You can cite when it finishes.");
      else if (result.status === "moved") { toast.error("That sentence changed before the citation went in. Try again."); startTransition(() => router.refresh()); }
      else toast.error(result.message);
      return result;
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : "Could not change the references. Try again.";
      toast.error(message);
      return { status: "refused", message };
    }
  }, [agentWorking, entriesByKey, router, showReference]);

  const go = useCallback((site: CiteSite) => {
    const target = targets.find((target) => target.anchor.path === site.path && target.anchor.text === site.text && target.anchor.line === site.line);
    if (!target || !document.getElementById(targetId(target.anchor))) { onSource({ path: site.path, line: site.line }); return; }
    onSection();
    setReferenceFocus(null);
    setSentenceFocus({ id: targetId(target.anchor), sequence: ++sequence.current });
    if (focusTimer.current) clearTimeout(focusTimer.current);
    focusTimer.current = setTimeout(() => setSentenceFocus(null), 2000);
  }, [onSection, onSource, targets]);

  const value = useMemo<BibliographyContext>(() => ({
    ledger, sitesByKey, entriesByKey, error, sources, targets, root, agentWorking, selection, referenceFocus, sentenceFocus, dragging, added,
    run, showReference, clearSelection, go, openSource: onSource, setDragging, setReferencesVisible, setAgentWorking,
  }), [ledger, sitesByKey, entriesByKey, error, sources, targets, root, agentWorking, selection, referenceFocus, sentenceFocus, dragging, added, run, showReference, clearSelection, go, onSource]);

  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useBibliography(): BibliographyContext {
  const context = useContext(Context);
  if (!context) throw new Error("Bibliography controls need a BibliographyProvider.");
  return context;
}
