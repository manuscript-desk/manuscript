"use client";

import { useEffect, useRef, useState } from "react";
import type { BackupAction, BackupStatus } from "@/lib/backup/types";

const POLL_MS = 15_000;
const ACTIVE_POLL_MS = 1_500;
const ENDPOINT = "/api/backup";

async function readStatus(response: Response): Promise<BackupStatus> {
  if (!response.ok) throw new Error("Backup service unavailable");
  return response.json();
}

export function useBackup() {
  const [status, setStatus] = useState<BackupStatus | null>(null);
  const [busy, setBusy] = useState<BackupAction["kind"] | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const action = useRef<AbortController | null>(null);
  const poll = useRef<AbortController | null>(null);
  const loaded = useRef(false);
  const off = status?.kind === "off";
  const active = status === null || status.kind === "checking" || (status.kind === "ready" && status.copying);

  useEffect(() => () => { action.current?.abort(); }, []);

  useEffect(() => {
    if (off) return;
    async function refresh() {
      if (document.visibilityState === "hidden" || action.current || poll.current) return;
      const controller = new AbortController();
      poll.current = controller;
      try {
        const next = await readStatus(await fetch(ENDPOINT, { cache: "no-store", signal: controller.signal }));
        if (!controller.signal.aborted) setStatus(next);
      } catch {
        return;
      } finally {
        if (poll.current === controller) poll.current = null;
      }
    }
    if (!loaded.current) {
      loaded.current = true;
      void refresh();
    }
    const timer = window.setInterval(refresh, active ? ACTIVE_POLL_MS : POLL_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      poll.current?.abort();
      poll.current = null;
    };
  }, [off, active]);

  async function act(actionRequest: BackupAction) {
    if (action.current) return;
    const controller = new AbortController();
    action.current = controller;
    poll.current?.abort();
    poll.current = null;
    setBusy(actionRequest.kind);
    setFailure(null);
    try {
      const next = await readStatus(await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(actionRequest),
        signal: controller.signal,
      }));
      if (!controller.signal.aborted) setStatus(next);
    } catch {
      if (!controller.signal.aborted) setFailure("Could not reach the backup service. Try again.");
    } finally {
      if (action.current === controller) action.current = null;
      if (!controller.signal.aborted) setBusy(null);
    }
  }

  return { status, busy, failure, act };
}
