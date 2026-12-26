import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import type { ScriptRunner } from "@/lib/bibliography/import";
import { parseLibrary } from "@/lib/bibliography/library";
import type { BrowseResult } from "@/lib/browser/engine";
import { browseUrlError, refError, searchTextError } from "@/lib/browser/page-view";
import { HostPolicyError, hostPolicy, throwIfExtraHostsInvalid } from "@/lib/net/host-policy";
import { truncate } from "@/lib/text-limit";
import type { Storage } from "@/lib/workspace";
import { CHECK_SOURCE_INPUT, checkInputError, missingEntry, type CheckInput } from "./check-input";
import { runCheckSource } from "./check-source";
import { runFindSources } from "./find-tool";
import type { ResearchHttp } from "./http";
import type { PdfRung } from "./pdf";
import { parseSourceRef } from "./refs";
import { FIND_INPUT_SHAPE, findInputError, type FindInput } from "./search-input";
import { ADD_SOURCE_INPUT, runAddSource, runBrowse, type BrowseEngine } from "./server";
import {
  ADD_SOURCE_TOOL,
  CHECK_SOURCE_TOOL,
  RESEARCH_TOOLS,
  type OpenPageInput,
  type RefInput,
  type SearchInput,
  type SourceExpectation,
  expectationError,
} from "./tools";

export const STOPPED = "The run was stopped.";
export const MAX_TOOL_TEXT = 30_000;
const CUT_NOTE_ROOM = 48;

export type ToolContent = { type: "text"; text: string } | { type: "image"; mediaType: string; base64: string };

export interface ToolContext {
  root: string;
  storage?: Storage;
  runId: string;
  signal: AbortSignal;
  images: boolean;
}

export interface ToolRun {
  content: readonly ToolContent[];
  ok: boolean;
  wrote?: string[];
}

export interface ToolOutcome {
  status: "ok" | "failed" | "refused";
  content: readonly ToolContent[];
}

export interface ResearchTool<I = unknown> {
  name: string;
  description: string;
  input: z.ZodType<I>;
  mutates?: boolean;
  run(input: I, ctx: ToolContext): Promise<ToolRun>;
}

export interface Lane {
  tail: Promise<unknown>;
}

export const newLane = (): Lane => ({ tail: Promise.resolve() });

export function textRun(text: string, ok = true, wrote?: string[]): ToolRun {
  return { content: [{ type: "text", text }], ok, ...(wrote ? { wrote } : {}) };
}

export type ResearchVerdict = { behavior: "allow" } | { behavior: "deny"; message: string };

const ALLOW: ResearchVerdict = { behavior: "allow" };
const deny = (message: string): ResearchVerdict => ({ behavior: "deny", message });

function libraryHas(root: string, key: string): boolean {
  try {
    return parseLibrary(fs.readFileSync(path.join(root, "references/library.bib"), "utf8")).entries.some((entry) => entry.key === key);
  } catch {
    return false;
  }
}

export function checkResearchTool(root: string, toolName: string, input: Record<string, unknown>): ResearchVerdict {
  try {
    if (typeof input !== "object" || input === null || Array.isArray(input)) {
      return deny(`${toolName} needs its input as an object of named fields.`);
    }
    if (toolName === CHECK_SOURCE_TOOL) {
      const error = checkInputError(input);
      if (error) return deny(error);
      return libraryHas(root, input.key as string) ? ALLOW : deny(missingEntry(input.key as string));
    }
    if (toolName === "mcp__research__find_sources") {
      throwIfExtraHostsInvalid();
      const error = findInputError(input);
      return error ? deny(error) : ALLOW;
    }
    const policy = hostPolicy();
    const verdict = (error: string | null) => (error ? deny(error) : ALLOW);
    switch (toolName) {
      case "mcp__research__open_page":
        return verdict(browseUrlError(input.url, (raw) => policy.allowsUrl(raw, "browser-agent") !== null, policy.help("browser-agent")));
      case "mcp__research__follow":
        return verdict(refError(input.ref, "l", "follow"));
      case "mcp__research__click":
        return verdict(refError(input.ref, "lb", "click"));
      case "mcp__research__type_search":
        return verdict(
          refError(input.ref, "s", "type_search")
            ?? searchTextError(input.text)
            ?? (input.submit === undefined || typeof input.submit === "boolean" ? null : "submit must be true or false."),
        );
      case ADD_SOURCE_TOOL: {
        const parsed = parseSourceRef(input.ref, (raw) => policy.allowsUrl(raw, "fetch") !== null);
        if (!parsed.ok) return deny(parsed.message);
        return verdict(expectationError(input.expect));
      }
      default:
        return deny(`${toolName} is not a research tool.`);
    }
  } catch (error) {
    return deny(error instanceof HostPolicyError ? error.message : "The guard could not check this tool call, so it is refused. Give every field the type the tool expects.");
  }
}

function fit(text: string, room: number): string {
  if (text.length <= room) return text;
  return room < CUT_NOTE_ROOM ? "" : truncate(text, room - CUT_NOTE_ROOM);
}

const say = (status: ToolOutcome["status"], text: string): ToolOutcome => ({
  status,
  content: [{ type: "text", text: fit(text, MAX_TOOL_TEXT) }],
});

function capped(content: readonly ToolContent[]): ToolContent[] {
  let room = MAX_TOOL_TEXT;
  return content.map((item) => {
    if (item.type !== "text") return item;
    const text = fit(item.text, room);
    room -= text.length;
    return { type: "text", text };
  });
}

async function explain(error: unknown, ctx: ToolContext): Promise<string> {
  const message = error instanceof Error ? error.message : String(error);
  const real = await fsp.realpath(ctx.root).catch(() => ctx.root);
  return [...new Set([real, ctx.root])].sort((a, b) => b.length - a.length).reduce((text, root) => text.split(root).join("."), message);
}

export interface CallResearchDeps {
  tools: readonly ResearchTool[];
  ctx: ToolContext;
  onWrite(rel: string): void;
  lane: Lane;
  running: Set<Promise<unknown>>;
}

export async function callResearchTool(deps: CallResearchDeps, name: string, rawInput: unknown, signal?: AbortSignal): Promise<ToolOutcome> {
  const { tools, onWrite, lane, running } = deps;
  const stop = signal ? AbortSignal.any([deps.ctx.signal, signal]) : deps.ctx.signal;
  const ctx: ToolContext = { ...deps.ctx, signal: stop };
  try {
    if (stop.aborted) return say("failed", STOPPED);
    const tool = tools.find((candidate) => candidate.name === name);
    if (!tool) return say("failed", `${name} is not a tool here. The tools are: ${tools.map((candidate) => candidate.name).join(", ")}.`);

    const parsed = tool.input.safeParse(rawInput);
    if (!parsed.success) {
      const issues = parsed.error.issues.map((issue) => `${issue.path.join(".") || "input"}: ${issue.message}`).join("; ");
      return say("failed", `The input for ${name} is not valid. ${issues}`);
    }

    const attempt = async (): Promise<ToolOutcome> => {
      if (stop.aborted) return say("failed", STOPPED);
      const verdict = checkResearchTool(ctx.root, name, parsed.data as Record<string, unknown>);
      if (verdict.behavior === "deny") return say("refused", verdict.message);
      const run = await tool.run(parsed.data, ctx);
      if (run.ok) for (const rel of run.wrote ?? []) onWrite(rel);
      return { status: run.ok ? "ok" : "failed", content: capped(run.content) };
    };

    const guarded = () => attempt().catch(async (error) => say("failed", await explain(error, ctx)));
    let onAbort = () => {};
    const stopped = new Promise<ToolOutcome>((resolve) => {
      onAbort = () => resolve(say("failed", STOPPED));
      stop.addEventListener("abort", onAbort, { once: true });
    });
    try {
      let work: Promise<ToolOutcome>;
      if (tool.mutates) {
        work = lane.tail.then(guarded);
        lane.tail = work;
      } else {
        work = guarded();
      }
      running.add(work);
      void work.finally(() => running.delete(work));
      return await Promise.race([work, stopped]);
    } finally {
      stop.removeEventListener("abort", onAbort);
    }
  } catch (error) {
    return say("failed", await explain(error, ctx));
  }
}

function browseTool<I>(name: string, description: string, input: z.ZodType<I>, browser: BrowseEngine | undefined, body: (engine: BrowseEngine, input: I, signal: AbortSignal) => Promise<BrowseResult>): ResearchTool<I> {
  return {
    name,
    description,
    input,
    async run(input, ctx) {
      const { text, ok } = await runBrowse({ root: ctx.root, browser }, (engine) => body(engine, input, ctx.signal));
      return textRun(text, ok);
    },
  };
}

export function researchTools(options: { scripts?: ScriptRunner; http?: ResearchHttp; pdfRungs?: readonly PdfRung[]; quarantineRoot?: string; browser?: BrowseEngine } = {}): ResearchTool[] {
  const find: ResearchTool<FindInput> = {
    name: "mcp__research__find_sources",
    description: RESEARCH_TOOLS.find_sources.description,
    input: z.strictObject(FIND_INPUT_SHAPE),
    async run(input, ctx) {
      const { text, ok } = await runFindSources({ root: ctx.root, signal: ctx.signal, http: options.http }, input);
      return textRun(text, ok);
    },
  };
  const add: ResearchTool<{ ref: string; expect: SourceExpectation }> = {
    name: ADD_SOURCE_TOOL,
    description: RESEARCH_TOOLS.add_source.description,
    input: ADD_SOURCE_INPUT,
    mutates: true,
    async run(input, ctx) {
      const wrote: string[] = [];
      const { text, ok } = await runAddSource(
        { root: ctx.root, storage: ctx.storage, runId: ctx.runId, signal: ctx.signal, scripts: options.scripts, pdfRungs: options.pdfRungs, quarantineRoot: options.quarantineRoot, onWrite: (rel) => wrote.push(rel) },
        input,
      );
      return textRun(text, ok, wrote);
    },
  };
  const check: ResearchTool<CheckInput> = {
    name: CHECK_SOURCE_TOOL,
    description: RESEARCH_TOOLS.check_source.description,
    input: CHECK_SOURCE_INPUT,
    mutates: true,
    async run(input, ctx) {
      const wrote: string[] = [];
      const { text, ok } = await runCheckSource(
        { root: ctx.root, storage: ctx.storage, runId: ctx.runId, signal: ctx.signal, scripts: options.scripts, quarantineRoot: options.quarantineRoot, onWrite: (rel) => wrote.push(rel) },
        input,
      );
      return textRun(text, ok, wrote);
    },
  };
  const { browser } = options;
  const browse = [
    browseTool<OpenPageInput>("mcp__research__open_page", RESEARCH_TOOLS.open_page.description, z.strictObject({ url: z.string() }), browser,
      (engine, { url }, signal) => engine.openPage(url, { signal })),
    browseTool<RefInput>("mcp__research__follow", RESEARCH_TOOLS.follow.description, z.strictObject({ ref: z.string() }), browser,
      (engine, { ref }, signal) => engine.follow(ref, { signal })),
    browseTool<RefInput>("mcp__research__click", RESEARCH_TOOLS.click.description, z.strictObject({ ref: z.string() }), browser,
      (engine, { ref }, signal) => engine.click(ref, { signal })),
    browseTool<SearchInput>("mcp__research__type_search", RESEARCH_TOOLS.type_search.description, z.strictObject({ ref: z.string(), text: z.string(), submit: z.boolean().optional() }), browser,
      (engine, { ref, text, submit }, signal) => engine.typeSearch(ref, text, submit ?? false, { signal })),
  ];
  return [find, add, check, ...browse] as ResearchTool[];
}
