import { asStorage, type StorageInput } from "../workspace/index.ts";
import { appRoot, bundledLintDefaultsDir } from "../app-root.ts";
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const exec = promisify(execFile);
// latexindent can take tens of seconds on a busy machine.
const TOOL_TIMEOUT_MS = 60_000;
export type LintResult = { ok: true } | { ok: false; message: string };
export interface LintEdit { file: string; before: string; after: string; spell?: string }
type Warning = { text: string; line: string; near: string };

function chktexWarning(output: string): Warning | null {
  const match = /^Warning \d+ in .+? line (\d+): (.+)\n(.*)\n( *)\^/m.exec(output);
  if (!match) return null;
  const [, line, text, source, pad] = match;
  return { line, text: text.trim(), near: source.slice(Math.max(0, pad.length - 12), pad.length + 12).trim() };
}

export async function passesLint(input: StorageInput, edit: LintEdit): Promise<LintResult> {
  const { root, cache } = asStorage(input);
  await cache.ensure("figures/tmp");
  const scratch = cache.dir("figures/tmp");
  const id = randomUUID();
  const files: string[] = [];
  const write = async (name: string, text: string) => {
    const file = path.join(scratch, `${id}-${name}.tex`); files.push(file);
    await fs.writeFile(file, text, { flag: "wx" }); return file;
  };
  type ToolResult = { ok: true } | { ok: false; message: string; content: boolean; stopped?: boolean; warning?: Warning | null };
  const chktexRefusal = (warning: Warning | null): ToolResult => ({ ok: false, content: true, warning,
    message: warning ? `chktex refuses this edit: “${warning.text}” near “${warning.near}”. Change it, or use the LaTeX tab.` : "This edit does not pass chktex. Use the LaTeX tab instead." });
  async function run(tool: "latexindent" | "chktex" | "cspell", file: string): Promise<ToolResult> {
    const first = await attempt(tool, file);
    return !first.ok && first.stopped ? attempt(tool, file) : first;
  }
  const configFor = (name: string) => {
    const workspaceFile = path.join(root, name);
    return existsSync(workspaceFile) ? workspaceFile : path.join(bundledLintDefaultsDir(), name);
  };
  const cspellBin = () => {
    const workspaceBin = path.join(root, "node_modules/.bin/cspell");
    if (existsSync(workspaceBin)) return workspaceBin;
    const appBin = path.join(appRoot(), "node_modules/.bin/cspell");
    if (existsSync(appBin)) return appBin;
    return "cspell";
  };
  async function attempt(tool: "latexindent" | "chktex" | "cspell", file: string): Promise<ToolResult> {
    const executable = tool === "cspell" ? cspellBin() : tool;
    const args = tool === "latexindent" ? ["-s", "-g=/dev/null", "-m", "-l", configFor(".latexindent.yaml"), "--check", file]
      : tool === "chktex" ? ["-q", "-l", configFor(".chktexrc"), file]
      : ["--no-progress", "--no-gitignore", "--config", configFor("cspell.config.yaml"), "--file", file];
    try {
      const { stdout, stderr } = await exec(executable, args, { cwd: root, timeout: TOOL_TIMEOUT_MS, maxBuffer: 1024 * 1024 });
      if (tool === "chktex" && (stdout.trim() || stderr.trim())) return chktexRefusal(chktexWarning(stdout));
      return { ok: true };
    }
    catch (error) {
      const failure = error as NodeJS.ErrnoException & { stdout?: string; stderr?: string; killed?: boolean; signal?: string | null };
      if (failure.killed || failure.signal) return { ok: false, content: false, stopped: true, message: `${tool} stopped before it finished, so this edit was not saved. Try again.` };
      if (failure.code === "ENOENT" || tool === "cspell" && /could not determine executable|could not find|missing.*cspell|canceled/i.test(`${failure.stdout ?? ""}${failure.stderr ?? ""}`)) return { ok: false, content: false, message: `${tool} is not installed, so this edit cannot be checked. Use the LaTeX tab instead.` };
      if (tool === "cspell") {
        const words = [...new Set([...`${failure.stdout ?? ""}\n${failure.stderr ?? ""}`.matchAll(/Unknown word \(([^)]+)\)/g)].map((match) => match[1]))];
        return { ok: false, content: words.length > 0, message: words.length ? `cspell does not know ${words.join(", ")}. Add them to project-words.txt, or change the caption.` : "cspell could not check this caption. Use the LaTeX tab instead." };
      }
      if (tool === "chktex") return chktexRefusal(chktexWarning(failure.stdout ?? ""));
      return { ok: false, content: true, message: `This edit does not pass ${tool}. Use the LaTeX tab instead.` };
    }
  }
  try {
    const [before, after] = await Promise.all([write("before", edit.before), write("after", edit.after)]);
    const [indented, checked, indents, checks] = await Promise.all([run("latexindent", before), run("chktex", before), run("latexindent", after), run("chktex", after)]);
    for (const [tool, baseline] of [["latexindent", indented], ["chktex", checked]] as const) {
      if (!baseline.ok) return baseline.content ? { ok: false, message: baseline.warning ? `${edit.file} does not pass ${tool} now: “${baseline.warning.text}” on line ${baseline.warning.line}. Fix it in the LaTeX tab first.` : `${edit.file} does not pass ${tool} now. Fix it in the LaTeX tab first.` } : { ok: false, message: baseline.message };
    }
    for (const result of [indents, checks]) if (!result.ok) return { ok: false, message: result.message };
    if (edit.spell !== undefined) { const result = await run("cspell", await write("spell", edit.spell)); if (!result.ok) return { ok: false, message: result.message }; }
    return { ok: true };
  } finally { await Promise.all(files.map((file) => fs.rm(file, { force: true }))); }
}
