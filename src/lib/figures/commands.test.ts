import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { z } from "zod";
import { latexWorkspace } from "@/lib/latex/workspace";
import { FIGURE_COMMAND_FIELDS, FIGURE_COMMAND_TYPES, FigureCommandSchema, McpFigureAddInputSchema, toFigureCommand, UPLOAD_LIMIT_BASE64 } from "./commands";

const commands = {
  add: { folder: "", name: "one.png", data: "aGVsbG8=" },
  place: { file: "one.png", heading: "chap:one", into: "prose", kind: "figure", caption: "A caption.", label: "fig:one" },
  move: { label: "fig:one", heading: "sec:one" },
  caption: { label: "fig:one", caption: "A caption." },
  undo: { token: "6cf5c210-0777-4af6-a022-fb5526a6c487" },
};

it("lists the five available command types", () => {
  expect(FIGURE_COMMAND_TYPES).toEqual(["add", "place", "move", "caption", "undo"]);
});

it.each(FIGURE_COMMAND_TYPES)("validates HTTP and exports an MCP input schema for %s", (type) => {
  const args = commands[type];
  const http = { type, ...args };
  expect(toFigureCommand(FigureCommandSchema.parse(http))).toEqual(http);
  expect(FigureCommandSchema.safeParse({ ...http, extra: true }).success).toBe(false);

  const schema = type === "add" ? McpFigureAddInputSchema : z.strictObject(FIGURE_COMMAND_FIELDS[type]);
  expect(schema.parse(args)).toEqual(args);
  expect(z.toJSONSchema(schema)).toMatchObject({
    type: "object",
    properties: Object.fromEntries(Object.keys(args).map((key) => [key, expect.any(Object)])),
    required: Object.keys(args).filter((key) => type !== "add" || key !== "folder"),
    additionalProperties: false,
  });
});

it("lets the MCP adapter default a missing folder while the HTTP schema requires one", () => {
  const args = { name: "one.png", data: "aGVsbG8=" };
  const parsed = McpFigureAddInputSchema.parse(args);
  expect(parsed).toEqual(args);
  expect(toFigureCommand({ type: "add", ...parsed, folder: parsed.folder ?? "" })).toEqual({
    type: "add", folder: "", ...args,
  });
  expect(FigureCommandSchema.safeParse({ type: "add", ...args }).success).toBe(false);
  expect(z.toJSONSchema(McpFigureAddInputSchema)).toMatchObject({ properties: { data: { maxLength: UPLOAD_LIMIT_BASE64 } } });
  expect(UPLOAD_LIMIT_BASE64).toBe(10_666_668);
});

it("uses an undo token from before the figure service module reloaded", async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "manuscript-figure-reload-"));
  const build = vi.spyOn(latexWorkspace(root), "build").mockReturnValue({ running: null, queued: false, last: null, shown: null });
  try {
    execFileSync("git", ["init", "-q"], { cwd: root });
    const first = await import("./service");
    const added = await first.figures(root).run({
      type: "add", folder: "", name: "one.png", data: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64"),
    });
    expect(added.status).toBe("written");
    if (added.status !== "written") throw new Error("Expected an undo token.");
    const file = path.join(root, "figures", "one.png");
    await expect(fs.stat(file)).resolves.toBeDefined();

    vi.resetModules();
    const reloaded = await import("./service");
    expect(reloaded.figures).not.toBe(first.figures);
    expect(await reloaded.figures(root).run({ type: "undo", token: added.undo })).toMatchObject({ status: "undone" });
    await expect(fs.stat(file)).rejects.toMatchObject({ code: "ENOENT" });
  } finally {
    build.mockRestore();
    await fs.rm(root, { recursive: true, force: true });
  }
});
