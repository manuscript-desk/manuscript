"use client";

import { startTransition, useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { useBibliography } from "@/components/bibliography/provider";
import type { FigureCommand, FigureLibrary, FigureResult, FigureUndo } from "@/lib/figures/types";

export interface FiguresState { library: FigureLibrary | null; error: string | null; agentWorking: boolean; last: { subject: string; undo: FigureUndo } | null; run(command: FigureCommand): Promise<FigureResult> }

export function useFigures(visible: boolean): FiguresState {
  const router = useRouter();
  const { agentWorking: localWorking, sources } = useBibliography();
  const [library, setLibrary] = useState<FigureLibrary | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [last, setLast] = useState<FiguresState["last"]>(null);
  const revision = useRef<FigureLibrary["revision"] | null>(null);
  const numbering = useRef("none");
  const agentWorking = localWorking || library?.agentWorking === true;
  useEffect(() => {
    if (!visible) return;
    let live = true, busy = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let controller: AbortController | null = null;
    const tick = async () => {
      if (!live || busy) return;
      if (timer) clearTimeout(timer);
      busy = true; controller = new AbortController();
      try {
        const response = await fetch(`/api/figures${revision.current ? `?known=${revision.current}` : ""}`, { signal: controller.signal, cache: "no-store" });
        const data = await response.json() as FigureLibrary | { unchanged: FigureLibrary["revision"] } | { error: string };
        if (!live) return;
        if (!response.ok || "error" in data) throw new Error("Could not read the figures.");
        setError(null);
        if (!("unchanged" in data)) {
          revision.current = data.revision; numbering.current = data.numbering.state; setLibrary(data);
          if (sources.some((source) => data.versions[source.path] !== source.version)) startTransition(() => router.refresh());
        }
      } catch (failure) { if (live && !(failure instanceof Error && failure.name === "AbortError")) setError("Could not read the figures. Trying again."); }
      finally { busy = false; if (live) timer = setTimeout(() => void tick(), document.hidden ? 10_000 : numbering.current === "behind" ? 1000 : 2000); }
    };
    const visibility = () => { if (!document.hidden) void tick(); };
    document.addEventListener("visibilitychange", visibility); void tick();
    return () => { live = false; controller?.abort(); if (timer) clearTimeout(timer); document.removeEventListener("visibilitychange", visibility); };
  }, [visible, sources, router]);

  const run = useCallback(async function execute(command: FigureCommand): Promise<FigureResult> {
    if (agentWorking) { toast.error("The agent is working. You can change figures when it finishes."); return { status: "held", sectionId: "this document" }; }
    try {
      const response = await fetch("/api/figures", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(command) });
      const result = await response.json() as FigureResult & { error?: string };
      if (!response.ok) throw new Error(result.error ?? "Could not change the figures. Try again.");
      if (result.status === "written") {
        toast.success(result.subject, { action: { label: "Undo", onClick: () => void execute({ type: "undo", token: result.undo }) } });
        setLast({ subject: result.subject, undo: result.undo });
        revision.current = null; startTransition(() => router.refresh());
      } else if (result.status === "undone") {
        toast.success(result.subject);
        if (command.type === "undo") setLast((current) => current?.undo === command.token ? null : current);
        revision.current = null; startTransition(() => router.refresh());
      } else if (result.status === "unchanged") { if (command.type === "add") toast(`Already in the library as ${result.subject}.`); }
      else if (result.status === "held") toast.error("The agent is working. You can change figures when it finishes.");
      else if (result.status === "moved") { toast.error("That figure changed before the edit went in. Try again."); startTransition(() => router.refresh()); }
      else toast.error(result.message);
      return result;
    } catch (failure) { const message = failure instanceof Error ? failure.message : "Could not change the figures. Try again."; toast.error(message); return { status: "refused", message }; }
  }, [agentWorking, router]);
  return { library, error, agentWorking, last, run };
}
