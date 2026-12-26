// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SidebarProvider } from "@/components/ui/sidebar";
import { buildMcpClientConfigs } from "@/lib/mcp/client-configs";
import { McpEntry } from "./mcp-entry";

vi.mock("@/hooks/use-mobile", () => ({ useIsMobile: () => false }));

const SAMPLE_STATUS = {
  ok: true as const,
  server: { name: "manuscript", title: "Manuscript Thesis & Experiment Map MCP", version: "0.1.0" },
  endpoint: "http://127.0.0.1:3000/api/mcp",
  stdioCommand: "npm run mcp",
  workspace: { status: "open" as const, name: "demo-thesis", root: "/tmp/demo-thesis", branch: "main" },
  counts: { tools: 27, resources: 6, prompts: 4, skills: 3 },
  activity: {
    connectedClients: [
      {
        name: "Claude Code",
        version: "2.0.0",
        protocolVersion: "2025-11-25",
        connectedAt: "2026-12-22T10:00:00.000Z",
        lastSeenAt: "2026-12-22T10:02:00.000Z",
        requests: 2,
      },
    ],
    lastSeenAt: "2026-12-22T10:02:00.000Z",
    recentCalls: [
      {
        id: "mcp-1",
        method: "tools/call",
        toolName: "thesis_get_map",
        timestamp: "2026-12-22T10:02:00.000Z",
        durationMs: 14,
        ok: true,
        errorSummary: null,
      },
    ],
  },
  clients: buildMcpClientConfigs({ origin: "http://127.0.0.1:3000" }),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("shows live MCP status in the sidebar footer and opens copy-paste client configs in a dialog", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(SAMPLE_STATUS)));

  render(
    <SidebarProvider>
      <McpEntry />
    </SidebarProvider>,
  );

  const button = await screen.findByRole("button", { name: "Local MCP: Claude Code · 27 tools" });
  fireEvent.click(button);

  expect(await screen.findByRole("heading", { name: "Connect an agent over MCP" })).toBeTruthy();
  expect(screen.getByText("http://127.0.0.1:3000/api/mcp")).toBeTruthy();
  expect(screen.getByText("thesis_get_map")).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Codex" }));
  expect(screen.getByText(/codex mcp add manuscript/)).toBeTruthy();

  fireEvent.click(screen.getByRole("tab", { name: "Cursor" }));
  expect(screen.getAllByText(/\.cursor\/mcp\.json/).length).toBeGreaterThanOrEqual(1);

  fireEvent.click(screen.getByRole("button", { name: "Copy MCP endpoint URL" }));
  expect(writeText).toHaveBeenCalledWith("http://127.0.0.1:3000/api/mcp");

  expect(screen.getByRole("button", { name: "Verify connection" })).toBeTruthy();
  expect(screen.getByRole("button", { name: "Open read-only desk" })).toBeTruthy();
  expect(screen.getByText("0 keys stored")).toBeTruthy();
  expect(screen.getAllByText("STDIO").length).toBeGreaterThanOrEqual(1);
});

it("surfaces error state with Retry and scrollable VIEW STDIO LOG when MCP status fails", async () => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response("Bridge offline", { status: 503 })));

  render(
    <SidebarProvider>
      <McpEntry />
    </SidebarProvider>,
  );

  const button = await screen.findByRole("button", { name: /Local MCP:/ });
  fireEvent.click(button);

  expect(await screen.findByText("Local MCP connection issue")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
  expect(screen.getByRole("button", { name: /VIEW STDIO LOG/i })).toBeTruthy();
  const logOutput = screen.getByRole("log", { name: "MCP stdio diagnostic log" });
  expect(logOutput.className).toContain("overflow-y-auto");
  expect(logOutput.className).toContain("max-h-44");
});
