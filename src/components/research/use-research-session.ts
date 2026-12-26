"use client";

import { useEffect, useState } from "react";
import { sessionView, type SessionView } from "@/lib/browser/session";

const IDLE: SessionView = { state: "idle" };

// The research engine owns the hand-over, so the page asks it once a second while a run works; a reload asks again.
export function useResearchSession(active: boolean): SessionView {
  const [view, setView] = useState<SessionView>(IDLE);
  useEffect(() => {
    if (!active) return;
    let live = true;
    const read = () => {
      void fetch("/api/research/session", { cache: "no-store" })
        .then((response) => (response.ok ? response.json() : null))
        .then((raw: unknown) => { const next = sessionView.safeParse(raw); if (live && next.success) setView(next.data); })
        .catch(() => undefined);
    };
    read();
    const timer = setInterval(read, 1000);
    return () => {
      live = false;
      clearInterval(timer);
      setView(IDLE);
    };
  }, [active]);
  return active ? view : IDLE;
}
