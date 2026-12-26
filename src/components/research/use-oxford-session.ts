"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { oxfordSessionViewSchema, type OxfordSessionView } from "@/lib/browser/oxford-session-types";

const ENDPOINT = "/api/research/oxford-session";
const POLL_MS = 60_000;

type Mutation = { method: "PATCH"; maxAgeDays: number } | { method: "DELETE"; confirm: "forget" };

export function useOxfordSession() {
  const [view, setView] = useState<OxfordSessionView | null>(null);
  const [configured, setConfigured] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [mutating, setMutating] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const read = useRef<AbortController | null>(null);
  const write = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    if (write.current || document.visibilityState === "hidden") return;
    read.current?.abort();
    const controller = new AbortController();
    read.current = controller;
    try {
      const response = await fetch(ENDPOINT, { cache: "no-store", signal: controller.signal });
      const parsed = oxfordSessionViewSchema.safeParse(response.ok ? await response.json() : null);
      if (controller.signal.aborted) return;
      setView(parsed.success ? parsed.data : null);
      if (parsed.success) setConfigured(parsed.data.configured);
      setUnavailable(!parsed.success);
    } catch {
      if (!controller.signal.aborted) {
        setView(null);
        setUnavailable(true);
      }
    } finally {
      if (read.current === controller) read.current = null;
    }
  }, []);

  useEffect(() => {
    const initial = window.setTimeout(refresh, 0);
    const timer = window.setInterval(refresh, POLL_MS);
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      window.clearTimeout(initial);
      window.clearInterval(timer);
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
      read.current?.abort();
      write.current?.abort();
      read.current = write.current = null;
    };
  }, [refresh]);

  async function mutate({ method, ...body }: Mutation): Promise<boolean> {
    if (write.current) return false;
    const controller = new AbortController();
    write.current = controller;
    read.current?.abort();
    setMutating(true);
    setFailure(null);
    try {
      const response = await fetch(ENDPOINT, {
        method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: controller.signal,
      });
      const data: unknown = await response.json();
      if (controller.signal.aborted) return false;
      if (!response.ok) {
        if (data && typeof data === "object" && "error" in data && typeof data.error === "string") {
          setFailure(data.error);
          return false;
        }
        throw new Error();
      }
      const parsed = oxfordSessionViewSchema.safeParse(data);
      if (!parsed.success) throw new Error();
      setView(parsed.data);
      setConfigured(parsed.data.configured);
      setUnavailable(false);
      return true;
    } catch {
      if (!controller.signal.aborted) setFailure("Could not reach the library session service. Try again.");
      return false;
    } finally {
      if (write.current === controller) write.current = null;
      if (!controller.signal.aborted) setMutating(false);
    }
  }

  return {
    view, configured, unavailable, refresh, mutating, failure, clearFailure: () => setFailure(null),
    setMaxAgeDays: (maxAgeDays: number) => mutate({ method: "PATCH", maxAgeDays }),
    forget: () => mutate({ method: "DELETE", confirm: "forget" }),
  };
}
