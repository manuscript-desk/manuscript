import { z } from "zod";
import { WorkspaceUnavailable } from "@/lib/workspace";
import { recordMcpCall, recordMcpClient } from "./activity";
import { parseRequest, rpcError, type JsonRpcRequest, type JsonRpcResponse } from "./jsonrpc";
import { renderAgentSummary, renderMplStyle } from "@/lib/figure-style/schema";
import { readFigureStyle } from "@/lib/figure-style/service";
import { figures } from "@/lib/figures/service";
import { readProjectDictionary } from "@/lib/latex/dictionary";
import { SourceError } from "@/lib/latex/sources";
import {
  getSkill,
  listSkills,
  readSkillDirectory,
  readSkillResource,
  SKILL_URI_SCHEME,
} from "./skills";
import { getThesisMap, getThesisSection } from "./thesis-ops";
import type { AnyToolDef, McpContext } from "./tool";
import { experimentTools, readExperimentsBoard } from "./tools/experiments";
import { figureTools } from "./tools/figures";
import { skillTools } from "./tools/skills";
import { thesisTools } from "./tools/thesis";

export type { McpContext } from "./tool";

export const MCP_SERVER_INFO = {
  name: "manuscript",
  title: "Manuscript Thesis & Experiment Map MCP",
  version: "0.1.0",
} as const;

export const SUPPORTED_PROTOCOL_VERSIONS = ["2026-07-28", "2025-11-25", "2025-03-26", "2024-11-05"] as const;

const TOOLS: readonly AnyToolDef[] = [
  ...thesisTools(),
  ...experimentTools(),
  ...figureTools(),
  ...skillTools(),
];
const TOOLS_BY_NAME = new Map<string, AnyToolDef>(TOOLS.map((tool) => [tool.name, tool]));

const PROMPTS = [
  {
    name: "draft-section",
    description: "Draft or tighten a thesis section in human, examiner-ready British English from its plan items.",
    arguments: [{ name: "sectionId", description: "Section id from thesis_get_map", required: true }],
  },
  {
    name: "critique-section",
    description: "Audit a thesis section as a doctoral examiner for weak claims, AI tells and missing evidence.",
    arguments: [{ name: "sectionId", description: "Section id from thesis_get_map", required: true }],
  },
  {
    name: "plan-experiment",
    description: "Design a falsifiable experiment card with baselines, seeds, cost and kill rule for the Experiment Map.",
    arguments: [
      { name: "question", description: "Research question or hypothesis to test", required: true },
      { name: "lane", description: "Target lane id on the Experiment Map", required: false },
    ],
  },
  {
    name: "design-nature-figure",
    description: "Generate or critique a publication figure against figures/style.json and Nature Portfolio guidelines.",
    arguments: [{ name: "goal", description: "What scientific comparison or result the figure must show", required: true }],
  },
] as const;

function serverCapabilities() {
  return {
    tools: {},
    resources: {},
    prompts: {},
    extensions: {
      "io.modelcontextprotocol/skills": {
        directoryRead: true,
      },
    },
  };
}

export function serverDiscoveryPayload(protocolVersion?: string) {
  const version =
    protocolVersion && SUPPORTED_PROTOCOL_VERSIONS.includes(protocolVersion as (typeof SUPPORTED_PROTOCOL_VERSIONS)[number])
      ? protocolVersion
      : SUPPORTED_PROTOCOL_VERSIONS[0];
  return {
    protocolVersion: version,
    serverInfo: MCP_SERVER_INFO,
    capabilities: serverCapabilities(),
    instructions:
      "Use Manuscript MCP to inspect and update the Thesis Map, project dictionary, Experiment Map, Figures library, Figure Style and Agent Skills (SEP-2640). Read relevant skills via skills/list and skills/get (academic-prose, nature-figures, phd-researcher, read-paper, find-papers) before writing prose, recording or planning experiments, or uploading figures.",
  };
}

function rpcOk(id: string | number | null, result: unknown): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

interface StaticResourceDef {
  uri: string;
  name: string;
  description: string;
  mimeType: string;
  read(ctx: McpContext): Promise<string>;
}

const STATIC_RESOURCES: readonly StaticResourceDef[] = [
  {
    uri: "manuscript://thesis/map",
    name: "Thesis Map",
    description: "Full chapter and section outline with states, plan item counts and prose word counts.",
    mimeType: "application/json",
    read: async (ctx) => JSON.stringify(await getThesisMap(ctx.root), null, 2),
  },
  {
    uri: "manuscript://thesis/dictionary",
    name: "Project Dictionary",
    description: "Project spell-check word list (project-words.txt) with word count and SHA-256 content version.",
    mimeType: "application/json",
    read: async (ctx) => JSON.stringify(await readProjectDictionary(ctx.root), null, 2),
  },
  {
    uri: "manuscript://experiments/board",
    name: "Experiment Map",
    description: "Full Experiment Map board snapshot, live chapter experiments and lanes, cards, edges and stickies.",
    mimeType: "application/json",
    read: async (ctx) => JSON.stringify(await readExperimentsBoard(ctx), null, 2),
  },
  {
    uri: "manuscript://figures/library",
    name: "Figures Library",
    description: "Placed figures and tables, unplaced figure files, wanted figures and lint problems.",
    mimeType: "application/json",
    read: async (ctx) => JSON.stringify(await figures(ctx.storage).read(null), null, 2),
  },
  {
    uri: "manuscript://figures/style",
    name: "Figure Style (JSON)",
    description: "Canonical figure styling specification (seeded with Nature Portfolio artwork guidelines).",
    mimeType: "application/json",
    read: async (ctx) => JSON.stringify((await readFigureStyle(ctx.root)).spec, null, 2),
  },
  {
    uri: "manuscript://figures/style.mplstyle",
    name: "Figure Style (Matplotlib)",
    description: "Generated matplotlib stylesheet matching figures/style.json.",
    mimeType: "text/plain",
    read: async (ctx) => renderMplStyle((await readFigureStyle(ctx.root)).spec),
  },
];

const STATIC_RESOURCES_BY_URI = new Map(STATIC_RESOURCES.map((res) => [res.uri, res]));

async function handleResourcesList(ctx: McpContext) {
  const skills = await listSkills(ctx.root);
  const staticResources = STATIC_RESOURCES.map(({ uri, name, description, mimeType }) => ({
    uri,
    name,
    description,
    mimeType,
  }));
  const skillResources = skills.flatMap((skill) =>
    skill.resources.map((res) => ({
      uri: res.uri,
      name: `${skill.name}/${res.name}`,
      description: res.name === "SKILL.md" ? skill.description : `Supporting file for skill ${skill.name}`,
      mimeType: res.mimeType,
      size: res.size,
      annotations: { digest: res.digest },
    })),
  );
  return { resources: [...staticResources, ...skillResources] };
}

async function handleResourcesRead(ctx: McpContext, uri: string) {
  const staticRes = STATIC_RESOURCES_BY_URI.get(uri);
  if (staticRes) {
    try {
      return { contents: [{ uri, mimeType: staticRes.mimeType, text: await staticRes.read(ctx) }] };
    } catch (error) {
      if (error instanceof SourceError && error.status === 404) return null;
      throw error;
    }
  }
  if (uri.startsWith("manuscript://thesis/section/")) {
    const sectionId = decodeURIComponent(uri.slice("manuscript://thesis/section/".length));
    const section = await getThesisSection(ctx.storage, sectionId, true);
    if (!section) return null;
    return { contents: [{ uri, mimeType: "application/json", text: JSON.stringify(section, null, 2) }] };
  }
  if (uri.startsWith(SKILL_URI_SCHEME)) {
    const file = await readSkillResource(ctx.root, uri);
    if (!file) return null;
    return {
      contents: [
        {
          uri: file.uri,
          mimeType: file.mimeType,
          text: file.text,
          _meta: { size: file.size, digest: file.digest },
        },
      ],
    };
  }
  return null;
}

type PromptName = (typeof PROMPTS)[number]["name"];

async function handlePromptGet(ctx: McpContext, name: PromptName, args: Record<string, string>) {
  switch (name) {
    case "draft-section": {
      const sectionId = args.sectionId ?? "";
      return {
        description: `Draft thesis section '${sectionId}' using the academic-prose skill.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Read the academic-prose skill (skill://manuscript/academic-prose/SKILL.md) and call thesis_get_section for '${sectionId}' with includeRawLatex=true. Draft British English prose in the prose file, one sentence per line, grounded strictly in Have items and verified citations, avoiding every AI tell.`,
            },
          },
        ],
      };
    }
    case "critique-section": {
      const sectionId = args.sectionId ?? "";
      return {
        description: `Examiner audit of thesis section '${sectionId}'.`,
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Read skill://manuscript/phd-researcher/SKILL.md and skill://manuscript/academic-prose/SKILL.md, then inspect section '${sectionId}' via thesis_get_section. Produce a concise examiner critique listing unsupported claims, methodological gaps and any AI writing patterns.`,
            },
          },
        ],
      };
    }
    case "plan-experiment": {
      const question = args.question ?? "";
      const lane = args.lane ? ` in lane '${args.lane}'` : "";
      return {
        description: "Plan a rigorous Experiment Map card.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Read skill://manuscript/phd-researcher/SKILL.md and inspect experiments_get_board. Design an experiment card${lane} to test: ${question}. Include falsifiable baselines, patient-level split checks, seeds, GPU, cost estimate and an explicit kill rule. Never approve the run; leave it waiting for author approval.`,
            },
          },
        ],
      };
    }
    case "design-nature-figure": {
      const goal = args.goal ?? "";
      const style = await readFigureStyle(ctx.root);
      return {
        description: "Design a publication-ready figure matching figures/style.json.",
        messages: [
          {
            role: "user",
            content: {
              type: "text",
              text: `Read skill://manuscript/nature-figures/SKILL.md and apply the active thesis figure style:\n\n${renderAgentSummary(style.spec)}\n\nGoal: ${goal}`,
            },
          },
        ],
      };
    }
  }
}

export async function mcpCatalogCounts(root?: string): Promise<{
  tools: number;
  resources: number;
  prompts: number;
  skills: number;
}> {
  const skills = root ? (await listSkills(root)).length : 0;
  return {
    tools: TOOLS.length,
    resources: STATIC_RESOURCES.length,
    prompts: PROMPTS.length,
    skills,
  };
}

const TRACKED_METHODS = new Set([
  "initialize",
  "server/discover",
  "tools/call",
  "resources/read",
  "resources/directory/read",
  "skills/get",
  "prompts/get",
]);

function extractToolError(reply: JsonRpcResponse | null): { ok: boolean; errorSummary: string | null } {
  if (!reply) return { ok: true, errorSummary: null };
  if (reply.error) {
    return { ok: false, errorSummary: reply.error.message };
  }
  const result = reply.result;
  if (result && typeof result === "object" && (result as { isError?: unknown }).isError === true) {
    const content = (result as { content?: unknown }).content;
    if (Array.isArray(content)) {
      const first = content.find(
        (item): item is { type?: unknown; text?: unknown } => Boolean(item && typeof item === "object"),
      );
      if (typeof first?.text === "string") {
        return { ok: false, errorSummary: first.text.split("\n", 1)[0] ?? "Tool returned an error." };
      }
    }
    return { ok: false, errorSummary: "Tool returned an error." };
  }
  return { ok: true, errorSummary: null };
}

export async function handleMcpMessage(ctx: McpContext, message: unknown): Promise<JsonRpcResponse | null> {
  const parsed = parseRequest(message);
  return "reply" in parsed ? parsed.reply : handleMcpRequest(ctx, parsed.request);
}

export async function handleMcpRequest(ctx: McpContext, req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const started = Date.now();
  const params = (req.params && typeof req.params === "object" ? req.params : {}) as Record<string, unknown>;
  try {
    const reply = await dispatch(ctx, req);
    if (TRACKED_METHODS.has(req.method)) {
      if (req.method === "initialize") {
        const clientInfo = params.clientInfo && typeof params.clientInfo === "object"
          ? (params.clientInfo as Record<string, unknown>)
          : {};
        const negotiated =
          reply && "result" in reply && reply.result && typeof reply.result === "object" &&
          typeof (reply.result as { protocolVersion?: unknown }).protocolVersion === "string"
            ? (reply.result as { protocolVersion: string }).protocolVersion
            : null;
        recordMcpClient({ name: clientInfo.name, version: clientInfo.version, protocolVersion: negotiated });
      }
      const { ok, errorSummary } = extractToolError(reply);
      const toolName = req.method === "tools/call" && typeof params.name === "string" ? params.name : null;
      recordMcpCall({
        method: req.method,
        toolName,
        durationMs: Date.now() - started,
        ok,
        errorSummary,
      });
    }
    return req.id === undefined ? null : reply;
  } catch (error) {
    if (TRACKED_METHODS.has(req.method)) {
      const toolName = req.method === "tools/call" && typeof params.name === "string" ? params.name : null;
      recordMcpCall({
        method: req.method,
        toolName,
        durationMs: Date.now() - started,
        ok: false,
        errorSummary: error instanceof Error ? error.message : "MCP request failed.",
      });
    }
    throw error;
  }
}

async function dispatch(ctx: McpContext, req: JsonRpcRequest): Promise<JsonRpcResponse | null> {
  const id = req.id === undefined ? null : req.id;
  const isNotification = req.id === undefined;
  const params = (req.params && typeof req.params === "object" ? req.params : {}) as Record<string, unknown>;

  if (req.method === "notifications/initialized" || req.method === "notifications/cancelled") {
    return isNotification ? null : rpcOk(id, {});
  }

  try {
    switch (req.method) {
      case "ping":
        return isNotification ? null : rpcOk(id, {});

      case "initialize":
      case "server/discover": {
        const requested = typeof params.protocolVersion === "string" ? params.protocolVersion : undefined;
        return rpcOk(id, serverDiscoveryPayload(requested));
      }

      case "tools/list": {
        return rpcOk(id, {
          tools: TOOLS.map((tool) => ({
            name: tool.name,
            description: tool.description,
            inputSchema: z.toJSONSchema(tool.inputSchema),
            ...(tool.annotations ? { annotations: tool.annotations } : {}),
          })),
        });
      }

      case "tools/call": {
        const name = typeof params.name === "string" ? params.name : "";
        const tool = TOOLS_BY_NAME.get(name);
        if (!tool) return rpcError(id, -32602, `Unknown tool '${name}'.`);
        const rawArgs = params.arguments && typeof params.arguments === "object" ? params.arguments : {};
        const parsed = tool.inputSchema.safeParse(rawArgs);
        if (!parsed.success) {
          const detail = parsed.error.issues.map((i) => `${i.path.join(".") || "arguments"}: ${i.message}`).join("; ");
          return rpcOk(id, {
            content: [{ type: "text", text: `Invalid arguments for ${name}: ${detail}` }],
            isError: true,
          });
        }
        const outcome = await tool.run(parsed.data, ctx);
        return rpcOk(id, {
          content: [{ type: "text", text: outcome.text }],
          ...(outcome.structured !== undefined ? { structuredContent: outcome.structured } : {}),
          ...(outcome.isError ? { isError: true } : {}),
        });
      }

      case "resources/list":
        return rpcOk(id, await handleResourcesList(ctx));

      case "resources/templates/list":
        return rpcOk(id, {
          resourceTemplates: [
            {
              uriTemplate: "manuscript://thesis/section/{sectionId}",
              name: "Thesis Section",
              description: "Plan items, prose blocks and raw LaTeX for one chapter or section id.",
              mimeType: "application/json",
            },
            {
              uriTemplate: "skill://manuscript/{skill}/{path}",
              name: "Agent Skill File",
              description: "SKILL.md or supporting reference/script file for an Agent Skill.",
              mimeType: "text/markdown",
            },
          ],
        });

      case "resources/read": {
        const uri = typeof params.uri === "string" ? params.uri : "";
        if (!uri) return rpcError(id, -32602, "resources/read requires a string uri.");
        const found = await handleResourcesRead(ctx, uri);
        if (!found) return rpcError(id, -32002, `Resource not found: ${uri}`);
        return rpcOk(id, found);
      }

      case "resources/directory/read": {
        const uri = typeof params.uri === "string" ? params.uri : "";
        if (!uri) return rpcError(id, -32602, "resources/directory/read requires a string uri.");
        const entries = await readSkillDirectory(ctx.root, uri);
        if (!entries) return rpcError(id, -32002, `Directory not found: ${uri}`);
        return rpcOk(id, { uri, entries });
      }

      case "skills/list": {
        const skills = await listSkills(ctx.root);
        return rpcOk(id, {
          skills,
          ttlMs: 60_000,
          cacheScope: "session",
        });
      }

      case "skills/get": {
        const uri = typeof params.uri === "string" ? params.uri : typeof params.name === "string" ? params.name : "";
        if (!uri) return rpcError(id, -32602, "skills/get requires a skill uri.");
        const skill = await getSkill(ctx.root, uri);
        if (!skill) return rpcError(id, -32002, `Skill not found: ${uri}`);
        return rpcOk(id, {
          resultType: "skill",
          skill,
          ttlMs: 60_000,
          cacheScope: "session",
        });
      }

      case "prompts/list":
        return rpcOk(id, { prompts: PROMPTS });

      case "prompts/get": {
        const name = typeof params.name === "string" ? params.name : "";
        const spec = PROMPTS.find((entry) => entry.name === name);
        if (!spec) return rpcError(id, -32602, `Unknown prompt '${name}'.`);
        const raw = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<
          string,
          unknown
        >;
        const promptArgs = Object.fromEntries(
          Object.entries(raw).filter(([, v]) => typeof v === "string"),
        ) as Record<string, string>;
        const missing = spec.arguments
          .filter((arg) => arg.required && !promptArgs[arg.name]?.trim())
          .map((arg) => arg.name);
        if (missing.length > 0) {
          return rpcError(id, -32602, `Prompt '${name}' is missing required argument(s): ${missing.join(", ")}.`);
        }
        return rpcOk(id, await handlePromptGet(ctx, spec.name, promptArgs));
      }

      default:
        return isNotification ? null : rpcError(id, -32601, `Method not found: ${req.method}`);
    }
  } catch (error) {
    if (error instanceof WorkspaceUnavailable) throw error;
    return rpcError(id, -32603, error instanceof Error ? error.message : "Internal MCP error.");
  }
}
