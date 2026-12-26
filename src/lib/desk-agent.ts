"use client";

import { currentControls } from "@/lib/ui-drive/current-controls";
import { createAgent } from "@ui-sdk/react/agent";
import { allowStep } from "@/lib/ui-drive/policy";

type DeskAgent = ReturnType<typeof createAgent>;

// The bridge has no destroy method, so the page makes one and keeps it.
let agent: DeskAgent | null = null;

export function getDeskAgent(): DeskAgent | null {
  if (typeof window === "undefined") return null;
  agent ??= currentControls(createAgent({ allow: (step) => allowStep(step) }));
  return agent;
}
