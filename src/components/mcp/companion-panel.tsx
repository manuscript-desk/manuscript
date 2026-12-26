"use client";

import { BookOpenIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Surface } from "@/components/writing/session";
import { cn } from "@/lib/utils";
import {
  CopyButton,
  McpActivityList,
  McpByokSeam,
  McpClientConfigTabs,
  McpConnectionBanner,
  McpStdioLog,
} from "./mcp-config-blocks";
import { useMcpStatus } from "./use-mcp-status";

interface PromptStarter {
  label: string;
  prompt: string;
}

function promptStarters(surface: Surface): PromptStarter[] {
  if (surface.focus.kind === "section") {
    const id = surface.focus.id;
    return [
      {
        label: "Draft section from plan",
        prompt: `Use Manuscript MCP to call thesis_get_section for "${id}" with includeRawLatex=true, read the academic-prose skill via skills_get, and draft prose grounded strictly in its Have items.`,
      },
      {
        label: "Critique section",
        prompt: `Use Manuscript MCP to read "${id}" via thesis_get_section and review it for unsupported claims, missing citations and unclear structure.`,
      },
      {
        label: "Check figures for section",
        prompt: `Use Manuscript MCP to call figures_get_library and check which figures are wanted or placed for section "${id}".`,
      },
    ];
  }
  return [
    {
      label: "Review thesis structure",
      prompt: "Use Manuscript MCP to call thesis_get_map and review the order, balance and completeness of the chapters and sections.",
    },
    {
      label: "Plan next experiment",
      prompt: "Use Manuscript MCP to inspect experiments_get_board and propose a falsifiable experiment card with clear baselines and a kill rule.",
    },
    {
      label: "Audit figure style",
      prompt: "Use Manuscript MCP to call figures_get_style and figures_get_library, then list any placement or caption issues.",
    },
  ];
}

export function McpCompanionPanel({
  surface,
  active = true,
  onOpenDesk,
}: {
  surface: Surface;
  active?: boolean;
  onOpenDesk?: () => void;
}) {
  const { status, loading, verifying, error, connectionState, stdioLogs, refresh, verify } = useMcpStatus(active);
  const starters = promptStarters(surface);

  return (
    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto bg-[var(--e2-surface)] p-4">
      <div className="space-y-4">
        <div className="flex items-start justify-between gap-2 border-b border-[var(--e2-hairline)] pb-3">
          <div className="min-w-0">
            <h2 className="font-sans text-sm font-semibold tracking-tight text-[var(--e2-ink)]">
              MCP companion
            </h2>
            <p className="mt-0.5 min-w-0 [overflow-wrap:anywhere] text-xs text-[var(--e2-ink-muted)]">
              Context: {surface.title}
              {surface.focus.kind === "section" ? ` (${surface.focus.id})` : ""}
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="icon-xs"
            onClick={refresh}
            disabled={loading}
            aria-label="Refresh MCP status"
            className="shrink-0"
          >
            <RefreshCwIcon className={cn("size-3", loading && "animate-spin motion-reduce:animate-none")} aria-hidden="true" />
          </Button>
        </div>

        <McpConnectionBanner
          connectionState={connectionState}
          status={status}
          error={error}
          onRetry={() => { void verify(); }}
          retrying={verifying}
        />

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="default"
            size="sm"
            onClick={() => { void verify(); }}
            disabled={verifying}
          >
            {verifying ? "Verifying connection…" : "Verify connection"}
          </Button>
          {onOpenDesk && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onOpenDesk}
            >
              <BookOpenIcon className="size-3.5" aria-hidden="true" />
              <span>Open read-only desk</span>
            </Button>
          )}
        </div>

        {status && (
          <>
            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-wider uppercase text-[var(--e2-ink-muted)]">
                Connect a client
              </h3>
              <McpClientConfigTabs clients={status.clients} stdioCommand={status.stdioCommand} />
            </div>

            <div className="space-y-2">
              <h3 className="text-[11px] font-semibold tracking-wider uppercase text-[var(--e2-ink-muted)]">
                Prompt starters
              </h3>
              <ul className="divide-y divide-[var(--e2-hairline)] rounded-none border border-[var(--e2-hairline)] bg-[var(--e2-surface-raised)]">
                {starters.map((starter) => (
                  <li key={starter.label} className="px-3 py-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-medium text-[var(--e2-ink)]">{starter.label}</span>
                      <CopyButton text={starter.prompt} label={starter.label} />
                    </div>
                    <p className="mt-1 text-xs leading-relaxed text-[var(--e2-ink-secondary)]">{starter.prompt}</p>
                  </li>
                ))}
              </ul>
            </div>

            <McpActivityList activity={status.activity} />
          </>
        )}

        <McpStdioLog logs={stdioLogs} status={status} defaultOpen={connectionState === "error"} />
        <McpByokSeam keyCount={0} />
      </div>
    </div>
  );
}
