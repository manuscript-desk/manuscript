import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { floatBlock } from "./place";
import { passesLint } from "./lint";
import { lintTools, lintToolsMissing, requireLintTools } from "./test-tools";
import type { FigurePath } from "./types";

const exampleThesis = path.join(appRoot(), "examples/minimal-thesis");
let root: string;
const before = "\\section{One}\\label{sec:one}\n";
const file = "one.png" as FigurePath;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "figure-lint-"));
  for (const name of [".latexindent.yaml", ".chktexrc", "cspell.config.yaml", "project-words.txt"]) await fs.copyFile(path.join(exampleThesis, name), path.join(root, name));
});
afterEach(async () => { vi.unstubAllEnvs(); await fs.rm(root, { recursive: true, force: true }); });
const withTools = it.skipIf(!lintTools && !requireLintTools);

it.runIf(requireLintTools)("has the lint tools that REQUIRE_LINT_TOOLS asks for", () => { expect(lintTools, lintToolsMissing).toBe(true); });

withTools.each([["figure", "Only sentence."], ["figure", "First sentence. Second sentence."], ["table", "Only sentence."]] as const)("checks the exact %s template with the real tools", async (kind, caption) => {
  const block = floatBlock({ file, kind, caption, label: `${kind === "table" ? "tab" : "fig"}:one` });
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after: before + "\n" + block + "\n", spell: block })).toEqual({ ok: true });
  expect(await fs.readdir(path.join(root, ".manuscript/figures/tmp"))).toEqual([]);
}, 30_000);
withTools("checks spelling in ignored scratch files and refuses an unknown caption word", async () => {
  const block = floatBlock({ file, kind: "figure", caption: "A missspelt caption.", label: "fig:one" });
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after: before + "\n" + block + "\n", spell: block })).toEqual({ ok: false, message: "cspell does not know missspelt. Add them to project-words.txt, or change the caption." });
}, 30_000);
withTools("refuses a source whose current indentation fails", async () => {
  expect(await passesLint(root, { file: "thesis/plans/one.tex", before: "\\begin{itemize}\n\\item A.\n\\end{itemize}\n", after: before })).toEqual({ ok: false, message: "thesis/plans/one.tex does not pass latexindent now. Fix it in the LaTeX tab first." });
}, 30_000);
withTools("refuses ChkTeX warnings when latexindent passes and ChkTeX exits zero", async () => {
  const after = before + "\nA {caption.\n";
  const source = path.join(root, "warning.tex");
  await fs.writeFile(source, after);
  expect(execFileSync("latexindent", ["-s", "-g=/dev/null", "-m", "-l", ".latexindent.yaml", "--check", source], { cwd: root, encoding: "utf8" })).toBe("");
  expect(execFileSync("chktex", ["-q", "-l", ".chktexrc", source], { cwd: root, encoding: "utf8" })).toContain("Warning 15");
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after })).toEqual({ ok: false, message: "chktex refuses this edit: “No match found for `{'.” near “A {caption.”. Change it, or use the LaTeX tab." });
  expect(await fs.readdir(path.join(root, ".manuscript/figures/tmp"))).toEqual([]);
}, 30_000);
withTools("refuses a source whose current ChkTeX check prints warnings", async () => {
  expect(await passesLint(root, { file: "thesis/plans/one.tex", before: before + "\nA {caption.\n", after: before })).toEqual({ ok: false, message: "thesis/plans/one.tex does not pass chktex now: “No match found for `{'.” on line 3. Fix it in the LaTeX tab first." });
}, 30_000);
withTools("names the chktex warning and where it is when a space stands before \\cite", async () => {
  const block = floatBlock({ file, kind: "figure", caption: String.raw`As shown in \cite{key}.`, label: "fig:one" });
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after: before + "\n" + block + "\n" })).toEqual({ ok: false, message: "chktex refuses this edit: “Non-breaking space (`~') should have been used.” near “{As shown in \\cite{key}.”. Change it, or use the LaTeX tab." });
}, 30_000);
withTools("checks a caption edit's whole source and checks a plan after removing a block", async () => {
  const block = floatBlock({ file, kind: "figure", caption: "First sentence.", label: "fig:one" });
  const source = before + "\n" + block + "\n";
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before: source, after: source.replace("First sentence", "New sentence"), spell: "New sentence." })).toEqual({ ok: true });
  expect(await passesLint(root, { file: "thesis/plans/one.tex", before: source, after: before })).toEqual({ ok: true });
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before: source, after: source.replace("  \\centering", "\\centering"), spell: "New sentence." })).toMatchObject({ ok: false });
}, 30_000);
it("says a stopped tool stopped instead of blaming the edit", async () => {
  const bin = path.join(root, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "latexindent"), "#!/bin/sh\nkill -TERM $$\n", { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after: before })).toEqual({ ok: false, message: "latexindent stopped before it finished, so this edit was not saved. Try again." });
});
it("runs a stopped tool once more and passes when the second run finishes", async () => {
  const bin = path.join(root, "bin");
  await fs.mkdir(bin);
  await fs.writeFile(path.join(bin, "latexindent"), "#!/bin/sh\nfor last; do :; done\nif [ ! -f \"$last.stopped\" ]; then : > \"$last.stopped\"; kill -TERM $$; fi\nexit 0\n", { mode: 0o755 });
  await fs.writeFile(path.join(bin, "chktex"), "#!/bin/sh\nexit 0\n", { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:/usr/bin:/bin`);
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after: before })).toEqual({ ok: true });
  expect((await fs.readdir(path.join(root, ".manuscript/figures/tmp"))).filter((name) => name.endsWith(".stopped"))).toHaveLength(2);
});
it("fails closed when a tool is missing", async () => {
  vi.stubEnv("PATH", root);
  expect(await passesLint(root, { file: "thesis/prose/one.tex", before, after: before })).toEqual({ ok: false, message: "latexindent is not installed, so this edit cannot be checked. Use the LaTeX tab instead." });
});
withTools("falls back to bundled lint defaults and bundled cspell when the workspace has no configs", async () => {
  const bare = await fs.mkdtemp(path.join(os.tmpdir(), "figure-lint-bare-"));
  try {
    const block = floatBlock({ file, kind: "figure", caption: "Only sentence.", label: "fig:one" });
    expect(await passesLint(bare, { file: "thesis/prose/one.tex", before, after: before + "\n" + block + "\n", spell: block })).toEqual({ ok: true });
    const misspelt = floatBlock({ file, kind: "figure", caption: "A missspelt caption.", label: "fig:one" });
    expect(await passesLint(bare, { file: "thesis/prose/one.tex", before, after: before + "\n" + misspelt + "\n", spell: misspelt })).toEqual({ ok: false, message: "cspell does not know missspelt. Add them to project-words.txt, or change the caption." });
  } finally {
    await fs.rm(bare, { recursive: true, force: true });
  }
}, 30_000);
