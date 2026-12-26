// @vitest-environment jsdom
import "@/test/dom";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { buildMcpClientConfigs } from "@/lib/mcp/client-configs";
import { McpCompanionPanel } from "./companion-panel";

const SAMPLE_STATUS = {
  ok: true as const,
  server: { name: "manuscript", title: "Manuscript Thesis & Experiment Map MCP", version: "0.1.0" },
  endpoint: "http://127.0.0.1:3000/api/mcp",
  stdioCommand: "npm run mcp",
  workspace: { status: "open" as const, name: "demo-thesis", root: "/tmp/demo-thesis", branch: "main" },
  counts: { tools: 27, resources: 6, prompts: 4, skills: 3 },
  activity: { connectedClients: [], lastSeenAt: null, recentCalls: [] },
  clients: buildMcpClientConfigs({ origin: "http://127.0.0.1:3000" }),
};

afterEach(() => {
  vi.unstubAllGlobals();
});

it("renders section-scoped prompt starters and MCP client snippets", async () => {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(SAMPLE_STATUS)));

  render(
    <McpCompanionPanel
      surface={{ kind: "section", focus: { kind: "section", id: "methods/model" }, title: "Model architecture" }}
    />,
  );

  expect(await screen.findByText("Local MCP server ready")).toBeTruthy();
  expect(screen.getByText(/Context: Model architecture \(methods\/model\)/)).toBeTruthy();
  expect(screen.getByText(/No MCP tool calls yet/)).toBeTruthy();

  fireEvent.click(screen.getByRole("button", { name: "Copy Draft section from plan" }));
  expect(writeText).toHaveBeenCalledWith(expect.stringContaining('thesis_get_section for "methods/model"'));
});
