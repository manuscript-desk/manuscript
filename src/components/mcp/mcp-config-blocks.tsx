"use client";

import { useState } from "react";
import { AlertCircleIcon, CheckIcon, ChevronDownIcon, ChevronRightIcon, CopyIcon, KeyRoundIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import type { McpActivitySnapshot } from "@/lib/mcp/activity";
import type { McpClientConfig, McpClientId } from "@/lib/mcp/client-configs";
import { cn } from "@/lib/utils";
import type { McpConnectionState, McpStatusPayload, StdioLogLine } from "./use-mcp-status";

export function CopyButton({
  text,
  label,
  buttonText = "Copy",
}: {
  text: string;
  label: string;
  buttonText?: string;
}) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(true);
      toast.success(`Copied ${label}`);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      toast.error("Could not copy to clipboard.");
    }
  };

  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      onClick={() => { void handleCopy(); }}
      aria-label={copied ? `Copied ${label}` : `Copy ${label}`}
      className="h-6 gap-1 px-2 text-[11px]"
    >
      {copied ? <CheckIcon className="size-3" aria-hidden="true" /> : <CopyIcon className="size-3" aria-hidden="true" />}
      <span>{copied ? "Copied" : buttonText}</span>
    </Button>
  );
}

export function McpConnectionBanner({
  connectionState,
  status,
  error,
  onRetry,
  retrying,
}: {
  connectionState: McpConnectionState;
  status: McpStatusPayload | null;
  error: string | null;
  onRetry: () => void;
  retrying: boolean;
}) {
  const latestClient = status?.activity.connectedClients[0];
  const issueText =
    error ??
    (status?.workspace.status === "unavailable" ? status.workspace.detail : null);

  const statusPill =
    connectionState === "connected"
      ? { label: "CONNECTED", cls: "border-[var(--e2-ins-ink)] bg-[var(--e2-ins-bg)] text-[var(--e2-ins-ink)]" }
      : connectionState === "connecting"
        ? { label: "CONNECTING", cls: "border-[var(--e2-primary)] bg-[var(--e2-primary-wash)] text-[var(--e2-primary)]" }
        : connectionState === "error"
          ? { label: "ERROR", cls: "border-[var(--e2-del-ink)] bg-[var(--e2-del-bg)] text-[var(--e2-del-ink)]" }
          : { label: "READY", cls: "border-[var(--e2-border-control)] bg-[var(--e2-surface)] text-[var(--e2-ink-mcp)]" };

  return (
    <div
      data-slot="mcp-status-plate"
      data-state={connectionState}
      className={cn(
        "rounded-none border p-3 text-xs",
        connectionState === "error"
          ? "border-[var(--e2-del-ink)] bg-[var(--e2-del-bg)]"
          : "border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)]",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <span
            className={cn(
              "inline-flex shrink-0 items-center rounded-[var(--e2-radius-control)] border px-1.5 py-0.5 font-mono text-[11px] font-medium tracking-wide",
              statusPill.cls,
            )}
          >
            {statusPill.label}
          </span>
          <span className="min-w-0 truncate font-medium text-[var(--e2-ink)]">
            {connectionState === "connecting"
              ? "Verifying local MCP connection…"
              : connectionState === "connected" && latestClient
                ? `Connected: ${latestClient.name}`
                : connectionState === "error"
                  ? "Local MCP connection issue"
                  : "Local MCP server ready"}
          </span>
        </div>
        {status && (
          <span className="shrink-0 font-mono text-[11px] tabular text-[var(--e2-ink-mcp)]">
            {status.counts.tools} tools · {status.counts.resources} resources · {status.counts.skills} skills
          </span>
        )}
      </div>

      {status && (
        <div className="mt-2.5 flex min-w-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--e2-hairline)] pt-2">
          <div className="min-w-0 flex-1">
            <span className="block text-[11px] font-medium text-[var(--e2-ink-muted)]">Local endpoint</span>
            <code className="e2-path block text-xs text-[var(--e2-ink)]">{status.endpoint}</code>
          </div>
          <CopyButton text={status.endpoint} label="MCP endpoint URL" />
        </div>
      )}

      {status?.workspace.status === "open" && (
        <div className="mt-2 min-w-0 border-t border-[var(--e2-hairline)] pt-2">
          <span className="block text-[11px] font-medium text-[var(--e2-ink-muted)]">Workspace root</span>
          <code className="e2-path block text-[11px] text-[var(--e2-ink-secondary)]">
            {status.workspace.root}
          </code>
        </div>
      )}

      {issueText && (
        <div role="alert" className="mt-2.5 flex flex-wrap items-start justify-between gap-2 border-t border-[var(--e2-del-ink)]/30 pt-2">
          <p className="flex min-w-0 flex-1 items-start gap-1.5 text-xs text-[var(--e2-del-ink)]">
            <AlertCircleIcon aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
            <span className="min-w-0 [overflow-wrap:anywhere]">{issueText}</span>
          </p>
          <Button
            type="button"
            variant="outline"
            size="xs"
            onClick={onRetry}
            disabled={retrying}
            className="shrink-0"
          >
            <RefreshCwIcon className={cn("size-3", retrying && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
            <span>Retry</span>
          </Button>
        </div>
      )}
    </div>
  );
}

export function McpStdioLog({
  logs,
  status,
  defaultOpen = false,
}: {
  logs: StdioLogLine[];
  status: McpStatusPayload | null;
  defaultOpen?: boolean;
}) {
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? defaultOpen;

  const errorCalls = (status?.activity.recentCalls ?? []).filter((call) => !call.ok);
  const lines: StdioLogLine[] = [
    ...logs,
    ...errorCalls.map((call) => ({
      id: `call-${call.id}`,
      timestamp: formatTime(call.timestamp),
      level: "error" as const,
      text: `${call.toolName ?? call.method} failed (${call.durationMs} ms): ${call.errorSummary ?? "unknown error"}`,
    })),
  ];

  return (
    <div data-slot="mcp-stdio-log" className="rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setToggled(!open)}
        className="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-[11px] font-semibold tracking-wider uppercase text-[var(--e2-ink-secondary)] transition-colors duration-150 ease-[var(--ease-out)] hover:bg-[var(--e2-surface)] hover:text-[var(--e2-ink)] focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--e2-primary)]"
      >
        <span className="inline-flex items-center gap-1.5 font-mono">
          <TerminalIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span>VIEW STDIO LOG</span>
          <span className="font-normal text-[var(--e2-ink-muted)] tabular">({lines.length})</span>
        </span>
        {open ? <ChevronDownIcon className="size-3.5 shrink-0" aria-hidden="true" /> : <ChevronRightIcon className="size-3.5 shrink-0" aria-hidden="true" />}
      </button>
      {open && (
        <div
          role="log"
          aria-label="MCP stdio diagnostic log"
          className="max-h-44 overflow-y-auto overflow-x-auto border-t border-[var(--e2-hairline)] bg-[var(--e2-surface)] p-2.5 font-mono text-[11px] leading-relaxed tabular"
        >
          {lines.length === 0 ? (
            <p className="text-[var(--e2-ink-muted)]">No stdio log entries captured yet. Click Verify connection to run a diagnostic probe.</p>
          ) : (
            <ul className="space-y-1">
              {lines.map((line) => (
                <li
                  key={line.id}
                  className={cn(
                    "flex min-w-0 gap-2",
                    line.level === "error"
                      ? "text-[var(--e2-del-ink)]"
                      : line.level === "ok"
                        ? "text-[var(--e2-ins-ink)]"
                        : "text-[var(--e2-ink-secondary)]",
                  )}
                >
                  <span className="shrink-0 text-[var(--e2-ink-muted)]">[{line.timestamp}]</span>
                  <span className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">{line.text}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

export function McpClientConfigTabs({
  clients,
  stdioCommand,
}: {
  clients: McpClientConfig[];
  stdioCommand?: string;
}) {
  const [selected, setSelected] = useState<McpClientId>(clients[0]?.id ?? "claude-code");
  if (clients.length === 0) return null;

  return (
    <Tabs value={selected} onValueChange={(value) => setSelected(value as McpClientId)} className="gap-3">
      <TabsList aria-label="MCP clients" className="justify-start">
        {clients.map((client) => (
          <TabsTrigger key={client.id} value={client.id}>
            {client.name}
          </TabsTrigger>
        ))}
      </TabsList>

      {clients.map((client) => (
        <TabsContent key={client.id} value={client.id} className="space-y-3">
          <p className="text-xs leading-relaxed text-[var(--e2-ink-secondary)]">{client.summary}</p>
          {stdioCommand && (
            <div className="rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface)] px-2.5 py-2 text-[11px]">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium text-[var(--e2-ink-muted)]">
                  STDIO bridge · replace <code className="text-[var(--e2-ink)]">[PLACEHOLDER]</code> with your checkout path if needed
                </span>
                <Badge variant="secondary" className="font-mono text-[11px] uppercase">
                  STDIO
                </Badge>
              </div>
              <code className="e2-path mt-1 block text-[11px] text-[var(--e2-ink)]">
                {stdioCommand} — [PLACEHOLDER]/manuscript/scripts/mcp.ts
              </code>
            </div>
          )}
          {client.snippets.map((snippet) => (
            <div
              key={`${client.id}-${snippet.label}`}
              className="rounded-none border border-[var(--e2-border-control)] bg-[var(--e2-surface-raised)]"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--e2-hairline)] bg-[var(--e2-surface)] px-2.5 py-1.5">
                <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
                  <span className="text-xs font-medium text-[var(--e2-ink)]">{snippet.label}</span>
                  <Badge variant="outline" className="font-mono text-[11px] uppercase">
                    {snippet.transport}
                  </Badge>
                  {snippet.filename && (
                    <code className="e2-path rounded-[var(--e2-radius-control)] border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] px-1.5 py-0.5 text-[11px] text-[var(--e2-ink-muted)]">
                      {snippet.filename}
                    </code>
                  )}
                </div>
                <CopyButton
                  text={snippet.content}
                  label={`${client.name} ${snippet.label}`}
                  buttonText="Copy config"
                />
              </div>
              <pre className="max-h-56 overflow-x-auto overflow-y-auto p-2.5 font-mono text-xs leading-relaxed text-[var(--e2-ink)] tabular">
                <code className="block min-w-0 [overflow-wrap:anywhere] whitespace-pre-wrap">{snippet.content}</code>
              </pre>
            </div>
          ))}
        </TabsContent>
      ))}
    </Tabs>
  );
}

export function McpByokSeam({ keyCount = 0 }: { keyCount?: number }) {
  return (
    <div
      data-slot="mcp-byok-seam"
      className="rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface)] px-3 py-2.5"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="inline-flex items-center gap-1.5 text-xs font-medium text-[var(--e2-ink)]">
          <KeyRoundIcon className="size-3.5 shrink-0 text-[var(--e2-ink-mcp)]" aria-hidden="true" />
          <span>Optional · BYOK keychain</span>
        </span>
        <span className="rounded-[var(--e2-radius-control)] border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] px-2 py-0.5 font-mono text-[11px] tabular text-[var(--e2-ink-mcp)]">
          {keyCount} {keyCount === 1 ? "key" : "keys"} stored
        </span>
      </div>
      <p className="mt-1 text-xs leading-relaxed text-[var(--e2-ink-muted)]">
        Local MCP runs through your connected client&apos;s own subscription. No provider API keys are required or stored locally.
      </p>
    </div>
  );
}

const formatTime = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" });

export function McpActivityList({ activity }: { activity: McpActivitySnapshot }) {
  return (
    <div className="space-y-3">
      {activity.connectedClients.length > 0 && (
        <div className="space-y-1.5">
          <h3 className="text-[11px] font-semibold tracking-wider uppercase text-[var(--e2-ink-muted)]">
            Connected clients
          </h3>
          <ul className="divide-y divide-[var(--e2-hairline)] rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] text-xs">
            {activity.connectedClients.map((client) => (
              <li
                key={`${client.name}-${client.version ?? ""}`}
                className="flex items-center justify-between gap-2 px-2.5 py-2"
              >
                <span className="min-w-0 truncate font-medium text-[var(--e2-ink)]">
                  {client.name}
                  {client.version ? ` ${client.version}` : ""}
                </span>
                <span className="shrink-0 font-mono text-[11px] tabular text-[var(--e2-ink-mcp)]">
                  Last seen {formatTime(client.lastSeenAt)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="space-y-1.5">
        <h3 className="text-[11px] font-semibold tracking-wider uppercase text-[var(--e2-ink-muted)]">
          Recent MCP activity
        </h3>
        {activity.recentCalls.length === 0 ? (
          <p className="rounded-none border border-dashed border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] px-3 py-2.5 text-xs text-[var(--e2-ink-muted)]">
            No MCP tool calls yet in this session. Connect a client above to inspect or edit your manuscript.
          </p>
        ) : (
          <ul className="max-h-48 divide-y divide-[var(--e2-hairline)] overflow-y-auto rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)] text-xs">
            {activity.recentCalls.map((call) => (
              <li key={call.id} className="px-2.5 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="e2-path text-[11px] font-medium text-[var(--e2-ink)]">
                    {call.toolName ?? call.method}
                  </span>
                  <span className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular text-[var(--e2-ink-mcp)]">
                    <span className={call.ok ? "text-[var(--e2-ins-ink)]" : "text-[var(--e2-del-ink)]"}>
                      {call.ok ? "ok" : "error"}
                    </span>
                    <span>{call.durationMs} ms</span>
                    <span>{formatTime(call.timestamp)}</span>
                  </span>
                </div>
                {call.errorSummary && (
                  <p className="e2-path mt-1 text-[11px] text-[var(--e2-del-ink)]">{call.errorSummary}</p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
