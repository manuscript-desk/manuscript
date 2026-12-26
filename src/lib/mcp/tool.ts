import type { Storage } from "@/lib/workspace";
import type { ExperimentMap } from "@/experiment-map/server/store";
import type { z } from "zod";

export interface McpContext {
  root: string;
  storage: Storage;
  experiments: ExperimentMap;
}

export interface ToolOutcome {
  text: string;
  structured?: unknown;
  isError?: boolean;
}

export interface ToolAnnotations {
  readOnlyHint?: boolean;
  destructiveHint?: boolean;
  idempotentHint?: boolean;
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  inputSchema: S;
  annotations?: ToolAnnotations;
  run(args: z.infer<S>, ctx: McpContext): Promise<ToolOutcome>;
}

export interface AnyToolDef {
  name: string;
  description: string;
  inputSchema: z.ZodType;
  annotations?: ToolAnnotations;
  run(args: unknown, ctx: McpContext): Promise<ToolOutcome>;
}

export function defineTool<S extends z.ZodType>(tool: ToolDef<S>): AnyToolDef {
  return tool as unknown as AnyToolDef;
}

export function ok(payload: unknown): ToolOutcome {
  return {
    text: typeof payload === "string" ? payload : JSON.stringify(payload, null, 2),
    structured: typeof payload === "string" ? { text: payload } : payload,
  };
}

export function fail(message: string, details?: unknown): ToolOutcome {
  return {
    text: message,
    ...(details !== undefined ? { structured: details } : {}),
    isError: true,
  };
}
