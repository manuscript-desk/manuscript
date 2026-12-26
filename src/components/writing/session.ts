"use client";

import type { WritingFocus } from "@/lib/types";

export type PaneTab = "mcp" | "references" | "figures";

export interface Surface {
  focus: WritingFocus;
  title: string;
  kind: "map" | "section" | "chapter";
}

const WIDTH_KEY = "manuscript:pane-width";
const clamp = (n: number) => Math.min(66, Math.max(30, n));

export class WritingSession {
  surface: Surface | null = null;
  open = false;
  tab: PaneTab = "mcp";
  width = 40;

  private tick = 0;
  private listeners = new Set<() => void>();
  private mounted: Surface | null = null;

  constructor() {
    if (typeof window !== "undefined") {
      try {
        const stored = Number(window.localStorage.getItem(WIDTH_KEY));
        if (Number.isFinite(stored) && stored > 0) this.width = clamp(stored);
      } catch {
        // Ignore unavailable storage in private browsing or test environments.
      }
    }
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  version = () => this.tick;

  private emit() {
    this.tick += 1;
    for (const listener of this.listeners) listener();
  }

  mount(id: string | undefined, kind: Surface["kind"], alias: boolean) {
    const focus: WritingFocus = id === undefined ? { kind: "map" } : { kind: "section", id };
    const surface: Surface = { focus, title: kind === "map" ? "Whole thesis" : "", kind };
    this.mounted = surface;
    this.surface = surface;
    if (kind === "map") {
      this.open = alias;
      this.tab = "mcp";
    } else {
      this.open = true;
    }
    this.emit();
    return () => {
      if (this.mounted === surface) {
        this.mounted = null;
        this.surface = null;
        this.emit();
      }
    };
  }

  updateSurface(patch: Partial<Pick<Surface, "title">>) {
    if (!this.surface) return;
    if (patch.title !== undefined && patch.title !== this.surface.title) {
      this.surface = { ...this.surface, title: patch.title };
      this.emit();
    }
  }

  setOpen = (open: boolean) => {
    if (this.open === open) return;
    this.open = open;
    this.emit();
  };

  show = (tab: PaneTab) => {
    const resolved: PaneTab = this.surface?.kind === "map" ? "mcp" : tab;
    if (this.open && this.tab === resolved) return;
    this.tab = resolved;
    this.open = true;
    this.emit();
  };

  resize = (next: number) => {
    const width = clamp(next);
    if (width === this.width) return;
    this.width = width;
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(WIDTH_KEY, String(width));
      } catch {
        // Ignore unavailable storage.
      }
    }
    this.emit();
  };

  dispose() {
    this.listeners.clear();
  }
}
