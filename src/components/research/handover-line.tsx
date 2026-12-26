"use client";

import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { deskPlace, type DeskPlace, type WindowSide } from "@/lib/browser/window-place";
import { useResearchSession } from "./use-research-session";

// The app never reads, types or keeps the password or the one-time code, so the line only tells the author where to type them.
const ASK = {
  "sign-in": (where: string) => `Sign in to the institutional library in the research window${where}, and type the one-time code there when it asks. The agent is waiting.`,
  "pick-pdf": (where: string) => `Open the PDF in the research window${where}. The agent is waiting.`,
} as const;

// availLeft and availTop are not in the DOM types, but Chrome and WebKit give them; a desk whose numbers do not fit sends no place, and the window then only comes forward.
function ownPlace(): DeskPlace | undefined {
  const area = window.screen as Screen & { availLeft?: number; availTop?: number };
  const place = deskPlace.safeParse({
    window: { left: Math.round(window.screenX), top: Math.round(window.screenY), width: Math.round(window.outerWidth), height: Math.round(window.outerHeight) },
    screen: { left: Math.round(area.availLeft ?? 0), top: Math.round(area.availTop ?? 0), width: Math.round(area.availWidth), height: Math.round(area.availHeight) },
  });
  return place.success ? place.data : undefined;
}

// State, not activity: the line shows only while the engine holds a hand-over open, and its plain Base UI buttons are not on the agent's page.
export function HandoverLine({ active }: { active: boolean }) {
  const view = useResearchSession(active);
  const [busy, setBusy] = useState(false);
  const [placed, setPlaced] = useState<{ id: string; side: WindowSide } | null>(null);
  const shownFor = useRef<string | null>(null);
  const id = view.state === "waiting" ? view.handover.id : null;

  const press = async (handover: string, action: "skip" | "show", quiet = false) => {
    setBusy(true);
    try {
      const desk = action === "show" ? ownPlace() : undefined;
      const response = await fetch("/api/research/handover", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id: handover, action, ...(desk ? { desk } : {}) }),
      });
      if (!response.ok) throw new Error(action === "skip" ? "The hand-over has already ended." : "The research window could not be shown.");
      if (action === "show") {
        const { side } = (await response.json()) as { side?: unknown };
        setPlaced(side === "right" || side === "left" ? { id: handover, side } : null);
      }
    } catch (error) {
      if (!quiet) toast.error(error instanceof Error ? error.message : "The research window did not answer.");
    } finally {
      setBusy(false);
    }
  };

  // Each hand-over places the research window beside the desk once, when its line first appears.
  useEffect(() => {
    if (id === null || shownFor.current === id) return;
    shownFor.current = id;
    void press(id, "show", true);
  }, [id]);

  if (view.state !== "waiting") return null;
  const { handover, refused } = view;
  const where = placed?.id === handover.id ? ` on the ${placed.side}` : "";
  return (
    <div role="status" aria-label="Research hand-over" className="flex items-center gap-3 border-t bg-muted/40 px-4 py-2 text-sm">
      <div className="min-w-0 flex-1">
        <p>{ASK[handover.reason](where)}</p>
        <p className="text-xs text-muted-foreground">Saving in the LaTeX tab waits while the agent waits.</p>
        {/* Every configured institutional and Microsoft sign-in host is open to the sign-in, so a refused host is never one of them and a redirect may have chosen it; the line never advises allowing it. */}
        {refused.length > 0 && (
          <p className="text-xs text-muted-foreground">
            The wall refused {refused.join(", ")} during the library sign-in. If the sign-in cannot go on, press Skip.
          </p>
        )}
      </div>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void press(handover.id, "show")}>
        Show window
      </Button>
      <Button size="sm" variant="outline" disabled={busy} onClick={() => void press(handover.id, "skip")}>
        Skip
      </Button>
    </div>
  );
}
