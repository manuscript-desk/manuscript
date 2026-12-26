import { expect, it } from "vitest";
import { buildMcpClientConfigs, buildMcpEndpoint } from "./client-configs";

it("generates HTTP and stdio configs for Claude Code, Codex and Cursor without hardcoded personal paths", () => {
  const configs = buildMcpClientConfigs({ origin: "http://127.0.0.1:4123" });
  expect(configs.map((client) => client.id)).toEqual(["claude-code", "codex", "cursor"]);

  const claude = configs.find((client) => client.id === "claude-code")!;
  expect(claude.snippets[0].content).toBe("claude mcp add --transport http manuscript http://127.0.0.1:4123/api/mcp");
  expect(JSON.parse(claude.snippets[1].content)).toEqual({
    mcpServers: { manuscript: { type: "http", url: "http://127.0.0.1:4123/api/mcp" } },
  });
  expect(JSON.parse(claude.snippets[2].content)).toEqual({
    mcpServers: {
      manuscript: {
        command: "node",
        args: ["scripts/mcp.ts"],
        env: { MANUSCRIPT_MCP_URL: "http://127.0.0.1:4123/api/mcp" },
      },
    },
  });

  const codex = configs.find((client) => client.id === "codex")!;
  expect(codex.snippets[0].content).toBe("codex mcp add manuscript --url http://127.0.0.1:4123/api/mcp");
  expect(codex.snippets[1].content).toContain('url = "http://127.0.0.1:4123/api/mcp"');
  expect(codex.snippets[2].content).toContain('MANUSCRIPT_MCP_URL = "http://127.0.0.1:4123/api/mcp"');

  const cursor = configs.find((client) => client.id === "cursor")!;
  expect(JSON.parse(cursor.snippets[0].content)).toEqual({
    mcpServers: { manuscript: { url: "http://127.0.0.1:4123/api/mcp" } },
  });

  for (const client of configs) {
    for (const snippet of client.snippets) {
      expect(snippet.content).not.toMatch(/\/Users\/|\/home\//);
    }
  }
});

it("falls back to loopback port 3000 on malformed origins", () => {
  expect(buildMcpEndpoint("not-a-url")).toBe("http://127.0.0.1:3000/api/mcp");
  expect(buildMcpEndpoint("javascript:alert(1)")).toBe("http://127.0.0.1:3000/api/mcp");
});
