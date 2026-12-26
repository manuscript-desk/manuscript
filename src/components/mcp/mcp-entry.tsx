"use client";

import { useState } from "react";
import { BookOpenIcon, PlugIcon, RefreshCwIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem } from "@/components/ui/sidebar";
import { cn } from "@/lib/utils";
import {
  McpActivityList,
  McpByokSeam,
  McpClientConfigTabs,
  McpConnectionBanner,
  McpStdioLog,
} from "./mcp-config-blocks";
import { useMcpStatus } from "./use-mcp-status";

export function McpEntry() {
  const [open, setOpen] = useState(false);
  const { status, loading, verifying, error, connectionState, stdioLogs, refresh, verify } = useMcpStatus(open);

  const latestClient = status?.activity.connectedClients[0];
  const label = latestClient
    ? `${latestClient.name} · ${status.counts.tools} tools`
    : status
      ? `Ready · ${status.counts.tools} tools`
      : "Connect an agent";

  const summary = status
    ? `${status.counts.tools} tools, ${status.counts.resources} resources, ${status.counts.prompts} prompts and ${status.counts.skills} skills over local Streamable HTTP or stdio.`
    : "Connect Claude Code, Codex or Cursor to Manuscript over local MCP.";

  return (
    <>
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton
            size="lg"
            onClick={() => setOpen(true)}
            aria-haspopup="dialog"
            aria-label={`Local MCP: ${label}`}
            className="h-auto py-1.5"
          >
            <PlugIcon aria-hidden="true" className="text-[var(--e2-ink-mcp)]" />
            <span className="grid min-w-0 flex-1 text-left leading-tight">
              <span className="truncate text-xs text-[var(--e2-ink-mcp)]">Local MCP</span>
              <span className="truncate text-sm text-[var(--e2-ink)]">{label}</span>
            </span>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-[40rem]">
          <DialogHeader>
            <div className="flex items-start justify-between gap-2 pr-7">
              <div className="min-w-0 space-y-1">
                <DialogTitle>Connect an agent over MCP</DialogTitle>
                <DialogDescription role="status">{summary}</DialogDescription>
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
          </DialogHeader>

          <div className="space-y-4">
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
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setOpen(false)}
              >
                <BookOpenIcon className="size-3.5" aria-hidden="true" />
                <span>Open read-only desk</span>
              </Button>
            </div>

            {status && (
              <>
                <McpClientConfigTabs clients={status.clients} stdioCommand={status.stdioCommand} />
                <McpActivityList activity={status.activity} />
              </>
            )}

            <McpStdioLog logs={stdioLogs} status={status} defaultOpen={connectionState === "error"} />
            <McpByokSeam keyCount={0} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}
