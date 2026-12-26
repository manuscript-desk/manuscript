export type McpClientId = "claude-code" | "codex" | "cursor";

export interface McpConfigSnippet {
  label: string;
  transport: "http" | "stdio";
  filename?: string;
  language: "bash" | "json" | "toml";
  content: string;
}

export interface McpClientConfig {
  id: McpClientId;
  name: string;
  summary: string;
  snippets: McpConfigSnippet[];
}

export interface BuildMcpClientConfigsOptions {
  origin?: string;
  stdioScript?: string;
}

const DEFAULT_ORIGIN = "http://127.0.0.1:3000";
const DEFAULT_STDIO_SCRIPT = "scripts/mcp.ts";

function normaliseOrigin(raw?: string): string {
  const candidate = (raw ?? DEFAULT_ORIGIN).trim().replace(/\/+$/, "");
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.origin;
    }
  } catch {
  }
  return DEFAULT_ORIGIN;
}

function tomlString(value: string): string {
  return JSON.stringify(value);
}

export function buildMcpEndpoint(origin?: string): string {
  return `${normaliseOrigin(origin)}/api/mcp`;
}

export function buildMcpClientConfigs(options: BuildMcpClientConfigsOptions = {}): McpClientConfig[] {
  const endpoint = buildMcpEndpoint(options.origin);
  const stdioScript = options.stdioScript?.trim() || DEFAULT_STDIO_SCRIPT;

  const claudeHttpJson = JSON.stringify(
    {
      mcpServers: {
        manuscript: {
          type: "http",
          url: endpoint,
        },
      },
    },
    null,
    2,
  );

  const claudeStdioJson = JSON.stringify(
    {
      mcpServers: {
        manuscript: {
          command: "node",
          args: [stdioScript],
          env: {
            MANUSCRIPT_MCP_URL: endpoint,
          },
        },
      },
    },
    null,
    2,
  );

  const codexHttpToml = [
    "[mcp_servers.manuscript]",
    `url = ${tomlString(endpoint)}`,
  ].join("\n");

  const codexStdioToml = [
    "[mcp_servers.manuscript]",
    `command = "node"`,
    `args = [${tomlString(stdioScript)}]`,
    "",
    "[mcp_servers.manuscript.env]",
    `MANUSCRIPT_MCP_URL = ${tomlString(endpoint)}`,
  ].join("\n");

  const cursorHttpJson = JSON.stringify(
    {
      mcpServers: {
        manuscript: {
          url: endpoint,
        },
      },
    },
    null,
    2,
  );

  const cursorStdioJson = JSON.stringify(
    {
      mcpServers: {
        manuscript: {
          command: "node",
          args: [stdioScript],
          env: {
            MANUSCRIPT_MCP_URL: endpoint,
          },
        },
      },
    },
    null,
    2,
  );

  return [
    {
      id: "claude-code",
      name: "Claude Code",
      summary: "Register over Streamable HTTP with one CLI command or add to your project .mcp.json.",
      snippets: [
        {
          label: "CLI command (HTTP)",
          transport: "http",
          language: "bash",
          content: `claude mcp add --transport http manuscript ${endpoint}`,
        },
        {
          label: "Project config (HTTP)",
          transport: "http",
          filename: ".mcp.json",
          language: "json",
          content: claudeHttpJson,
        },
        {
          label: "Project config (stdio)",
          transport: "stdio",
          filename: ".mcp.json",
          language: "json",
          content: claudeStdioJson,
        },
      ],
    },
    {
      id: "codex",
      name: "Codex",
      summary: "Connect with the Codex CLI or add Manuscript to ~/.codex/config.toml.",
      snippets: [
        {
          label: "CLI command (HTTP)",
          transport: "http",
          language: "bash",
          content: `codex mcp add manuscript --url ${endpoint}`,
        },
        {
          label: "Config file (HTTP)",
          transport: "http",
          filename: "~/.codex/config.toml",
          language: "toml",
          content: codexHttpToml,
        },
        {
          label: "Config file (stdio)",
          transport: "stdio",
          filename: "~/.codex/config.toml",
          language: "toml",
          content: codexStdioToml,
        },
      ],
    },
    {
      id: "cursor",
      name: "Cursor",
      summary: "Add Manuscript to .cursor/mcp.json in your thesis workspace.",
      snippets: [
        {
          label: "Workspace config (HTTP)",
          transport: "http",
          filename: ".cursor/mcp.json",
          language: "json",
          content: cursorHttpJson,
        },
        {
          label: "Workspace config (stdio)",
          transport: "stdio",
          filename: ".cursor/mcp.json",
          language: "json",
          content: cursorStdioJson,
        },
      ],
    },
  ];
}
