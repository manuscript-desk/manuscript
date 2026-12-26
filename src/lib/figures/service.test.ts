import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { appRoot } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { sourcePaths } from "@/lib/latex/sources";
import { latexWorkspace, type LatexWorkspace } from "@/lib/latex/workspace";
import type { SourcePath, Version } from "@/lib/latex/types";
import { figures, type FigureService } from "./service";
import { floatBlock } from "./place";
import { lintTools, lintToolsMissing, requireLintTools } from "./test-tools";
import type { FigurePath, FloatLabel } from "./types";

const exampleThesis = path.join(appRoot(), "examples/minimal-thesis");
const file = "one.png" as FigurePath;
const plan = "thesis/plans/one.tex" as SourcePath, prose = "thesis/prose/one.tex" as SourcePath;
const heading = "\\section{One}\\label{sec:one}\n";
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
const block = floatBlock({ file, kind: "figure", caption: "First sentence.", label: "fig:one" });
let root: string, service: FigureService, workspace: LatexWorkspace;
const read = (file: string) => fs.readFile(path.join(root, file), "utf8");
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "figure-service-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  for (const dir of ["thesis/plans", "thesis/prose", "figures"]) await fs.mkdir(path.join(root, dir), { recursive: true });
  for (const name of [".latexindent.yaml", ".chktexrc", "cspell.config.yaml", "project-words.txt"]) await fs.copyFile(path.join(exampleThesis, name), path.join(root, name));
  await fs.writeFile(path.join(root, plan), heading);
  await fs.writeFile(path.join(root, prose), heading);
  await fs.writeFile(path.join(root, "thesis/preamble.tex"), String.raw`\graphicspath{{../figures/}}` + "\n");
  await fs.writeFile(path.join(root, "figures/one.png"), png);
  workspace = latexWorkspace(root);
  vi.spyOn(workspace, "build").mockReturnValue({ running: null, queued: false, last: null, shown: null });
  vi.spyOn(workspace, "status").mockImplementation(async () => {
    const versions: Record<string, Version> = {};
    for (const file of await sourcePaths(root)) versions[file] = (await workspace.read(file)).version;
    return { run: { working: false }, versions, build: { running: null, queued: false, last: null, shown: null } };
  });
  service = figures(root);
});
afterEach(async () => { vi.restoreAllMocks(); await workspace.started(); await fs.rm(root, { recursive: true, force: true }); });
const withTools = it.skipIf(!lintTools && !requireLintTools);

it.runIf(requireLintTools)("has the lint tools that REQUIRE_LINT_TOOLS asks for", () => { expect(lintTools, lintToolsMissing).toBe(true); });

withTools("places a file, checks labels across all sources and undoes the exact block", async () => {
  const result = await service.run({ type: "place", file, heading: "sec:one", into: "prose", kind: "figure", caption: "First sentence.", label: "fig:one" });
  expect(result).toMatchObject({ status: "written", subject: `Placed fig:one in ${prose}.` });
  expect(await read(prose)).toBe(heading + "\n" + block + "\n");
  expect(await service.run({ type: "place", file, heading: "sec:one", into: "plan", kind: "figure", caption: "First sentence.", label: "fig:one" })).toMatchObject({ status: "refused", message: "This label is already used." });
  if (result.status !== "written") throw new Error("No placement.");
  expect(await service.run({ type: "undo", token: result.undo })).toMatchObject({ status: "undone" });
  expect(await read(prose)).toBe(heading);
  expect(workspace.build).toHaveBeenCalledTimes(2);
}, 30_000);
withTools("writes a caption typed with combining accents as precomposed letters", async () => {
  expect(await service.run({ type: "place", file, heading: "sec:one", into: "prose", kind: "figure", caption: "Cafe\u0301 notes.", label: "fig:one" })).toMatchObject({ status: "written" });
  expect(await read(prose)).toContain("\\caption{Caf\u00e9 notes.}");
  expect(await service.run({ type: "caption", label: "fig:one" as FloatLabel, caption: "Nai\u0308ve notes." })).toMatchObject({ status: "written" });
  expect(await read(prose)).toContain("\\caption{Na\u00efve notes.}");
}, 30_000);
withTools("refuses a misspelt placement and preserves both source files", async () => {
  expect(await service.run({ type: "place", file, heading: "sec:one", into: "prose", kind: "figure", caption: "A missspelt caption.", label: "fig:one" })).toEqual({ status: "refused", message: "cspell does not know missspelt. Add them to project-words.txt, or change the caption." });
  expect(await read(prose)).toBe(heading);
  expect(await read(plan)).toBe(heading);
  expect(workspace.build).not.toHaveBeenCalled();
}, 30_000);
withTools.each([plan, prose])("refuses a move when %s fails lint and preserves both source files", async (badSource) => {
  const badIndent = "\n\\begin{itemize}\n\\item A.\n\\end{itemize}\n";
  const planBefore = heading + "\n" + block + "\n" + (badSource === plan ? badIndent : "");
  const proseBefore = heading + (badSource === prose ? badIndent : "");
  await fs.writeFile(path.join(root, plan), planBefore);
  await fs.writeFile(path.join(root, prose), proseBefore);
  expect(await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" })).toEqual({ status: "refused", message: `${badSource} does not pass latexindent now. Fix it in the LaTeX tab first.` });
  expect(await read(plan)).toBe(planBefore);
  expect(await read(prose)).toBe(proseBefore);
  expect(workspace.build).not.toHaveBeenCalled();
}, 30_000);
withTools.each([["figure", "tab:one"], ["table", "fig:one"]] as const)("refuses a %s with the mismatched label %s", async (kind, label) => {
  expect(await service.run({ type: "place", file, heading: "sec:one", into: "prose", kind, caption: "First sentence.", label })).toEqual({ status: "refused", message: "Use a fig: label for a figure or a tab: label for a table." });
  expect(await read(plan)).toBe(heading);
  expect(await read(prose)).toBe(heading);
  expect(workspace.build).not.toHaveBeenCalled();
}, 30_000);
withTools("places into the matching plan source", async () => {
  expect(await service.run({ type: "place", file, heading: "sec:one", into: "plan", kind: "figure", caption: "First sentence.", label: "fig:one" })).toMatchObject({ status: "written", subject: `Placed fig:one in ${plan}.` });
  expect(await read(plan)).toBe(heading + "\n" + block + "\n");
  expect(await read(prose)).toBe(heading);
}, 30_000);
it.each(["plan", "prose"] as const)("refuses placement into %s when the heading has no matching source", async (into) => {
  expect(await service.run({ type: "place", file, heading: "sec:gone", into, kind: "figure", caption: "First sentence.", label: "fig:one" })).toEqual({ status: "refused", message: "This section has no matching source. Open it in the LaTeX tab first." });
  expect(await read(plan)).toBe(heading);
  expect(await read(prose)).toBe(heading);
  expect(workspace.build).not.toHaveBeenCalled();
});
it("refuses a move into a section without a prose heading", async () => {
  const original = heading + "\n" + block + "\n\n\\section{Two}\\label{sec:two}\n";
  await fs.writeFile(path.join(root, plan), original);
  expect(await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:two" })).toEqual({ status: "refused", message: "This section has no prose heading. Open it in the LaTeX tab first." });
  expect(await read(plan)).toBe(original);
  expect(await read(prose)).toBe(heading);
  expect(workspace.build).not.toHaveBeenCalled();
});
withTools("moves both files in one transaction and Undo restores both sources", async () => {
  const original = heading + "\n" + block + "\n\n";
  await fs.writeFile(path.join(root, plan), original);
  const result = await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" });
  expect(result.status).toBe("written");
  expect(await read(plan)).not.toContain(block);
  expect(await read(prose)).toContain(block);
  expect(await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" })).toMatchObject({ status: "unchanged" });
  if (result.status !== "written") throw new Error("No move.");
  expect(await service.run({ type: "undo", token: result.undo })).toMatchObject({ status: "undone" });
  expect(await read(plan)).toBe(original);
  expect(await read(prose)).toBe(heading);
}, 30_000);
withTools("restores the exact moved block at its old place after an author adds a paragraph above it", async () => {
  const originalBlock = block.replace("0.85", "0.5");
  const original = heading + "\nBefore the figure.\n\n" + originalBlock + "\n\nAfter the figure.\n";
  await fs.writeFile(path.join(root, plan), original);
  const result = await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" });
  if (result.status !== "written") throw new Error("No move.");
  expect(await read(prose)).toBe(heading + "\n" + originalBlock + "\n");
  const addParagraph = (text: string) => text.replace("\nBefore the figure.", "\nAuthor paragraph.\n\nBefore the figure.");
  await fs.writeFile(path.join(root, plan), addParagraph(await read(plan)));
  expect(await service.run({ type: "undo", token: result.undo })).toEqual({ status: "undone", subject: "Undid the change." });
  expect(await read(plan)).toBe(addParagraph(original));
  expect(await read(prose)).toBe(heading);
}, 30_000);
withTools("refuses move Undo after a prose edit and leaves both files unchanged", async () => {
  await fs.writeFile(path.join(root, plan), heading + "\n" + block + "\n\n");
  const result = await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" });
  if (result.status !== "written") throw new Error("No move.");
  const planBefore = (await read(plan)).replace("\n", "\n\nAuthor paragraph.\n");
  const proseBefore = (await read(prose)).replace("First sentence.", "Changed by hand.");
  await fs.writeFile(path.join(root, plan), planBefore);
  await fs.writeFile(path.join(root, prose), proseBefore);
  expect(await service.run({ type: "undo", token: result.undo })).toEqual({ status: "refused", message: "This figure changed since it was moved." });
  expect(await read(plan)).toBe(planBefore);
  expect(await read(prose)).toBe(proseBefore);
  expect(workspace.build).toHaveBeenCalledTimes(1);
}, 30_000);
withTools("leaves a visible duplicate after a failed second save, then a repeated move converges", async () => {
  await fs.writeFile(path.join(root, plan), heading + "\n" + block + "\n\n");
  const original = workspace.authorWrite.bind(workspace);
  const failure = vi.spyOn(workspace, "authorWrite").mockImplementation((section, write) => original(section, (tx) => write({ ...tx,
    save: async (request) => request.path === plan ? { status: "conflict", disk: await tx.read(plan) } : tx.save(request),
  })));
  expect(await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" })).toMatchObject({ status: "refused", message: expect.stringContaining("plan still holds") });
  expect(await read(plan)).toContain(block); expect(await read(prose)).toContain(block);
  failure.mockRestore();
  const repaired = await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" });
  expect(repaired.status).toBe("written");
  expect(await read(plan)).not.toContain(block); expect(await read(prose)).toContain(block);
  if (repaired.status !== "written") throw new Error("No repair.");
  expect(await service.run({ type: "undo", token: repaired.undo })).toMatchObject({ status: "undone" });
  expect(await read(plan)).toContain(block); expect(await read(prose)).not.toContain(block);
}, 30_000);
withTools("refuses differing duplicate labels and finds moved captions by label", async () => {
  const original = heading + "\n" + block + "\n";
  await fs.writeFile(path.join(root, plan), original);
  await fs.writeFile(path.join(root, prose), heading + "\n" + block.replace("First", "Other") + "\n");
  expect(await service.run({ type: "move", label: "fig:one" as FloatLabel, heading: "sec:one" })).toMatchObject({ status: "refused", message: expect.stringContaining("more than once") });
  await fs.writeFile(path.join(root, prose), heading);
  const changed = await service.run({ type: "caption", label: "fig:one" as FloatLabel, caption: "New sentence. Second sentence." });
  expect(changed.status).toBe("written");
  expect(await read(plan)).toContain("  \\caption{New sentence.\n    Second sentence.\n  }\\label{fig:one}");
  if (changed.status !== "written") throw new Error("No caption change.");
  await fs.writeFile(path.join(root, plan), "\n" + await read(plan));
  expect(await service.run({ type: "undo", token: changed.undo })).toMatchObject({ status: "undone" });
  expect(await read(plan)).toBe("\n" + original);
  expect(await service.run({ type: "undo", token: changed.undo })).toEqual({ status: "refused", message: "This undo is no longer available." });
  expect(await read(plan)).toBe("\n" + original);
}, 30_000);
it("holds file and text commands during an agent run", async () => {
  await acquireLock(root, { runId: "agent", sectionId: "one" });
  for (const command of [{ type: "add" as const, name: "two.png", folder: "", data: png.toString("base64") }, { type: "caption" as const, label: "fig:one" as FloatLabel, caption: "New." }]) expect(await service.run(command)).toEqual({ status: "held", sectionId: "one" });
  expect(await fs.readdir(path.join(root, "figures"))).toEqual(["one.png"]);
  expect(workspace.build).not.toHaveBeenCalled();
  await releaseLock(root, "agent");
});
it("adds a file and refuses Undo when an include uses it", async () => {
  const added = await service.run({ type: "add", folder: "", name: "two.png", data: png.toString("base64") });
  expect(added.status).toBe("written");
  if (added.status !== "written") throw new Error("No addition.");
  await fs.writeFile(path.join(root, prose), heading + String.raw`\includegraphics{two.png}` + "\n");
  expect(await service.run({ type: "undo", token: added.undo })).toMatchObject({ status: "refused" });
  expect(await fs.readFile(path.join(root, "figures/two.png"))).toEqual(png);
});
it("returns unchanged revisions and refreshes changed origin notes", async () => {
  await fs.writeFile(path.join(root, "figures/README.md"), "- `one.png`: First origin.\n");
  const first = await service.read(null);
  if ("unchanged" in first) throw new Error("No library.");
  expect(await service.read(first.revision)).toEqual({ unchanged: first.revision });
  await fs.writeFile(path.join(root, "figures/README.md"), "- `one.png`: Other origin.\n");
  const second = await service.read(first.revision);
  expect(second).toMatchObject({ files: [{ origin: "Other origin." }] });
});
it("places only plain library names that TeX resolves to the chosen file", async () => {
  const place = (name: string) => service.run({ type: "place", file: name as FigurePath, heading: "sec:one", into: "prose", kind: "figure", caption: "First sentence.", label: "fig:other" });
  await fs.writeFile(path.join(root, "figures/Screenshot 1.png"), png);
  expect(await place("Screenshot 1.png")).toMatchObject({ status: "refused", message: expect.stringContaining("letters, digits and dashes") });
  await fs.writeFile(path.join(root, "thesis/one.png"), png);
  expect(await place("one.png")).toMatchObject({ status: "refused", message: expect.stringContaining("another file with this name") });
  expect(await read(prose)).toBe(heading);
}, 30_000);
it("refuses to move a planned figure whose file is missing", async () => {
  await fs.writeFile(path.join(root, plan), heading + "\n" + floatBlock({ file: "gone.png" as FigurePath, kind: "figure", caption: "First sentence.", label: "fig:gone" }) + "\n");
  expect(await service.run({ type: "move", label: "fig:gone" as FloatLabel, heading: "sec:one" })).toMatchObject({ status: "refused", message: expect.stringContaining("gone.png is missing") });
  expect(await read(prose)).toBe(heading);
}, 30_000);
it("keeps a label that sits inside the caption and its references", async () => {
  const inner = String.raw`\begin{figure}[htbp]
  \centering
  \includegraphics{one.png}
  \caption{\label{fig:one}
    First sentence.
  }
\end{figure}`;
  const text = heading + "\nFigure~\\ref{fig:one} shows it.\n\n" + inner + "\n";
  await fs.writeFile(path.join(root, plan), text);
  expect(await service.run({ type: "caption", label: "fig:one" as FloatLabel, caption: "New sentence." })).toMatchObject({ status: "refused", message: expect.stringContaining("label sits inside the caption") });
  expect(await read(plan)).toBe(text);
}, 30_000);
withTools("undoes a caption only on its own figure", async () => {
  const two = floatBlock({ file, kind: "figure", caption: "Same sentence.", label: "fig:two" });
  await fs.writeFile(path.join(root, plan), heading + "\n" + block + "\n\n" + two + "\n");
  const changed = await service.run({ type: "caption", label: "fig:one" as FloatLabel, caption: "Same sentence." });
  if (changed.status !== "written") throw new Error("No caption change.");
  await fs.writeFile(path.join(root, plan), (await read(plan)).replace("\\caption{Same sentence.}\\label{fig:one}", "\\caption{Changed by hand.}\\label{fig:one}"));
  expect(await service.run({ type: "undo", token: changed.undo })).toMatchObject({ status: "refused", message: "This caption changed since it was edited." });
  expect(await read(plan)).toContain("\\caption{Same sentence.}\\label{fig:two}");
}, 30_000);
withTools("refuses a caption edit with an unknown word and leaves the plan byte for byte", async () => {
  const original = heading + "\n" + block + "\n";
  await fs.writeFile(path.join(root, plan), original);
  expect(await service.run({ type: "caption", label: "fig:one" as FloatLabel, caption: "A missspelt caption." })).toEqual({ status: "refused", message: "cspell does not know missspelt. Add them to project-words.txt, or change the caption." });
  expect(await fs.readFile(path.join(root, plan))).toEqual(Buffer.from(original));
  expect(workspace.build).not.toHaveBeenCalled();
}, 30_000);
it("refuses cspell directive tokens in place and caption before lint", async () => {
  const original = heading + "\n" + block + "\n";
  await fs.writeFile(path.join(root, plan), original);
  expect(await service.run({ type: "place", file, heading: "sec:one", into: "prose", kind: "figure", caption: "Caption with spell: ignore zzqxwv.", label: "fig:dir" })).toMatchObject({ status: "refused", message: expect.stringContaining("spell:") });
  expect(await service.run({ type: "caption", label: "fig:one" as FloatLabel, caption: "Updated with cspell:disable zzqxwv." })).toMatchObject({ status: "refused", message: expect.stringContaining("cspell:") });
  expect(await read(plan)).toBe(original);
  expect(await read(prose)).toBe(heading);
  expect(workspace.build).not.toHaveBeenCalled();
});
