"use client";

import { useCallback, useEffect, useState } from "react";
import type { McpActivitySnapshot } from "@/lib/mcp/activity";
import type { McpClientConfig } from "@/lib/mcp/client-configs";

export interface McpStatusPayload {
  ok: true;
  server: { name: string; title: string; version: string };
  endpoint: string;
  stdioCommand: string;
  workspace:
    | { status: "open"; name: string; root: string; branch: string | null }
    | { status: "unavailable"; name: null; root: null; reason: string; detail: string };
  counts: { tools: number; resources: number; prompts: number; skills: number };
  activity: McpActivitySnapshot;
  clients: McpClientConfig[];
}

export type McpConnectionState = "connecting" | "ready" | "connected" | "error";

export interface StdioLogLine {
  id: string;
  timestamp: string;
  level: "info" | "ok" | "error";
  text: string;
}

function isMcpStatusPayload(value: unknown): value is McpStatusPayload {
  if (!value || typeof value !== "object") return false;
  const candidate = value as Partial<McpStatusPayload>;
  return (
    candidate.ok === true &&
    typeof candidate.endpoint === "string" &&
    Boolean(candidate.counts && typeof candidate.counts.tools === "number") &&
    Boolean(candidate.activity && Array.isArray(candidate.activity.recentCalls)) &&
    Array.isArray(candidate.clients)
  );
}

type FetchOutcome =
  | { kind: "ok"; data: McpStatusPayload; durationMs: number }
  | { kind: "ignore" }
  | { kind: "error"; message: string; timedOut?: boolean; durationMs: number };

const VERIFY_TIMEOUT_MS = 6_000;

async function fetchMcpStatus(signal?: AbortSignal, timeoutMs?: number): Promise<FetchOutcome> {
  const started = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  const onAbort = () => controller.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  const timer = timeoutMs
    ? window.setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, timeoutMs)
    : null;

  try {
    const response = await fetch("/api/mcp/status", { cache: "no-store", signal: controller.signal });
    const durationMs = Date.now() - started;
    if (!response.ok) {
      return { kind: "error", message: `Status check failed (HTTP ${response.status}).`, durationMs };
    }
    const data: unknown = await response.json();
    return isMcpStatusPayload(data) ? { kind: "ok", data, durationMs } : { kind: "ignore" };
  } catch (caught) {
    const durationMs = Date.now() - started;
    if (timedOut) {
      return {
        kind: "error",
        message: `Connection timed out after ${timeoutMs} ms waiting for /api/mcp/status.`,
        timedOut: true,
        durationMs,
      };
    }
    if (caught instanceof DOMException && caught.name === "AbortError") return { kind: "ignore" };
    return { kind: "error", message: "Could not reach local MCP status.", durationMs };
  } finally {
    if (timer !== null) window.clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

let logSeq = 0;
function makeLog(level: StdioLogLine["level"], text: string): StdioLogLine {
  logSeq += 1;
  return {
    id: `stdio-${logSeq}`,
    timestamp: new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
    level,
    text,
  };
}

export function useMcpStatus(poll = false) {
  const [status, setStatus] = useState<McpStatusPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [verifying, setVerifying] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stdioLogs, setStdioLogs] = useState<StdioLogLine[]>([]);

  const appendLogs = useCallback((lines: StdioLogLine[]) => {
    setStdioLogs((current) => [...current, ...lines].slice(-40));
  }, []);

  useEffect(() => {
    let disposed = false;
    const controller = new AbortController();

    const apply = async (initial: boolean) => {
      const outcome = await fetchMcpStatus(controller.signal);
      if (disposed) return;
      if (outcome.kind === "ok") {
        setStatus(outcome.data);
        setError(null);
        if (initial) {
          const rootLine =
            outcome.data.workspace.status === "open"
              ? `workspace=${outcome.data.workspace.root}`
              : `workspace=unavailable (${outcome.data.workspace.detail})`;
          appendLogs([
            makeLog("info", `stdio command: ${outcome.data.stdioCommand}`),
            makeLog("info", `http endpoint: ${outcome.data.endpoint}`),
            makeLog("ok", `probe ok (${outcome.durationMs} ms) · ${outcome.data.counts.tools} tools · ${rootLine}`),
          ]);
        }
      } else if (outcome.kind === "error") {
        setError(outcome.message);
        appendLogs([makeLog("error", `${outcome.message} (${outcome.durationMs} ms)`)]);
      }
      setLoading(false);
    };

    void apply(true);
    const onFocus = () => { void apply(false); };
    window.addEventListener("focus", onFocus);
    const timer = poll ? window.setInterval(() => { void apply(false); }, 5_000) : null;

    return () => {
      disposed = true;
      controller.abort();
      window.removeEventListener("focus", onFocus);
      if (timer !== null) window.clearInterval(timer);
    };
  }, [poll, appendLogs]);

  const verify = useCallback(async () => {
    setLoading(true);
    setVerifying(true);
    appendLogs([makeLog("info", "verifying local MCP endpoint (/api/mcp/status)…")]);
    const outcome = await fetchMcpStatus(undefined, VERIFY_TIMEOUT_MS);
    if (outcome.kind === "ok") {
      setStatus(outcome.data);
      setError(null);
      const clients = outcome.data.activity.connectedClients.map((c) => c.name).join(", ") || "none";
      appendLogs([
        makeLog(
          "ok",
          `verified ${outcome.data.endpoint} in ${outcome.durationMs} ms · ${outcome.data.counts.tools} tools · clients=[${clients}]`,
        ),
      ]);
    } else if (outcome.kind === "error") {
      setError(outcome.message);
      appendLogs([
        makeLog("error", `${outcome.timedOut ? "TIMEOUT" : "ERROR"}: ${outcome.message}`),
      ]);
    }
    setLoading(false);
    setVerifying(false);
    return outcome;
  }, [appendLogs]);

  const refresh = useCallback(() => {
    void verify();
  }, [verify]);

  const connectionState: McpConnectionState =
    verifying || (loading && !status && !error)
      ? "connecting"
      : error || status?.workspace.status === "unavailable"
        ? "error"
        : status && status.activity.connectedClients.length > 0
          ? "connected"
          : "ready";

  return { status, loading, verifying, error, connectionState, stdioLogs, refresh, verify };
}
