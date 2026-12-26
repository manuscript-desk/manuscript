import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { bundledLintDefaultsDir } from "@/lib/app-root";
import { acquireLock, releaseLock } from "@/lib/lock";
import { latexWorkspace } from "@/lib/latex/workspace";
import { loadThesis } from "@/lib/thesis";
import { normalisePlain } from "@/lib/thesis/metadata";
import { latexToText } from "@/lib/thesis/latex";
import { saveTitle } from "./service";

const metadata = "\\newcommand{\\thesistitle}{Thesis Title}\r\n\\newcommand{\\thesissubtitle}{}\r\n% keep }\r\n\\newcommand{\\thesisauthor}{Author Name}\r\n";
const chktex = (() => {
  try { execFileSync("chktex", ["--version"], { stdio: "ignore" }); return true; }
  catch { return false; }
})();

let root: string;
let bin: string;
const file = () => path.join(root, "thesis/metadata.tex");
const disk = () => fs.readFile(file(), "utf8");

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "title-service-"));
  bin = await fs.mkdtemp(path.join(os.tmpdir(), "title-bin-"));
  execFileSync("git", ["init", "-q"], { cwd: root });
  await fs.mkdir(path.join(root, "thesis"), { recursive: true });
  await fs.writeFile(file(), metadata);
  await fs.writeFile(path.join(root, "thesis/main.tex"), "\\pagenumbering{arabic}\n");
  await fs.copyFile(path.join(bundledLintDefaultsDir(), ".chktexrc"), path.join(root, ".chktexrc"));
  await fs.writeFile(path.join(bin, "latexmk"), '#!/bin/sh\nmkdir -p "$THESIS_OUT"\nprintf "%%PDF-1.4 fake" > "$THESIS_OUT/main.pdf"\nprintf "Input:1:%s/main.tex\\n" "$PWD" | gzip > "$THESIS_OUT/main.synctex.gz"\n', { mode: 0o755 });
  vi.stubEnv("PATH", `${bin}:${process.env.PATH}`);
  execFileSync("git", ["add", "."], { cwd: root });
});

afterEach(async () => {
  await releaseLock(root, "test-run");
  for (let i = 0; i < 100; i++) {
    const status = await latexWorkspace(root).status();
    if (!status.build.running && !status.build.queued) break;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await fs.rm(root, { recursive: true, force: true });
  await fs.rm(bin, { recursive: true, force: true });
});

describe("saveTitle", () => {
  it("writes the file and loadThesis reads the same text back", async () => {
    expect(await saveTitle(root, { title: "EEG screening - a 10-20 \"pilot\"", subtitle: "Cost & scale: 100%" })).toEqual({ status: "saved" });
    expect(await disk()).toBe(
      "\\newcommand{\\thesistitle}{EEG screening – a 10–20 “pilot”}\r\n\\newcommand{\\thesissubtitle}{Cost \\& scale: 100\\%}\r\n% keep }\r\n\\newcommand{\\thesisauthor}{Author Name}\r\n",
    );
    const thesis = await loadThesis(root);
    expect(latexToText(thesis.title ?? "")).toBe("EEG screening – a 10–20 “pilot”");
    expect(latexToText(thesis.subtitle ?? "")).toBe("Cost & scale: 100%");
  });

  it("keeps a title with markup byte for byte when only the subtitle changes", async () => {
    await fs.writeFile(file(), "\\newcommand{\\thesistitle}{A \\emph{B} C}\n\\newcommand{\\thesissubtitle}{}\n");
    expect(await saveTitle(root, { subtitle: "Sub" })).toEqual({ status: "saved" });
    expect(await disk()).toBe("\\newcommand{\\thesistitle}{A \\emph{B} C}\n\\newcommand{\\thesissubtitle}{Sub}\n");
  });

  it("gives unchanged for the same values and leaves the bytes alone", async () => {
    await saveTitle(root, { title: "T", subtitle: "S" });
    const before = await disk();
    expect(await saveTitle(root, { title: "T", subtitle: "S" })).toEqual({ status: "unchanged" });
    expect(await disk()).toBe(before);
  });

  it("is held while an agent run is live", async () => {
    await acquireLock(root, { runId: "test-run", sectionId: "intro" });
    expect(await saveTitle(root, { title: "T" })).toEqual({ status: "held", sectionId: "intro" });
    expect(await disk()).toBe(metadata);
  });

  it("answers moved when metadata.tex is missing", async () => {
    await fs.rm(file());
    expect(await saveTitle(root, { title: "T" })).toEqual({ status: "moved" });
  });

  it("refuses with the exact messages", async () => {
    expect(await saveTitle(root, { title: "  " })).toEqual({ status: "refused", field: "title", message: "Give the thesis a title." });
    expect(await saveTitle(root, { title: "x".repeat(201) })).toEqual({ status: "refused", field: "title", message: "Keep the title to 200 characters or fewer." });
    expect(await saveTitle(root, { subtitle: "x".repeat(301) })).toEqual({ status: "refused", field: "subtitle", message: "Keep the subtitle to 300 characters or fewer." });
    expect(await saveTitle(root, { title: "Thesis Title" })).toEqual({ status: "refused", field: "title", message: "Choose a title other than the template's placeholder." });
    await fs.writeFile(file(), "\\newcommand{\\thesistitle}[1]{#1}\n");
    expect(await saveTitle(root, { title: "T" })).toEqual({
      status: "refused",
      field: "title",
      message: "This page cannot change the title because thesis/metadata.tex defines it in a form it cannot read. Edit it in the LaTeX tab.",
    });
    expect(await saveTitle(root, { subtitle: "S" })).toMatchObject({ status: "saved" });
    await fs.writeFile(file(), "\\def\\thesissubtitle{x}\n");
    expect(await saveTitle(root, { subtitle: "S" })).toMatchObject({ field: "subtitle", message: expect.stringContaining("the subtitle") });
    expect(await disk()).toBe("\\def\\thesissubtitle{x}\n");
  });

  it("refuses a character the thesis PDF cannot print and names it", async () => {
    for (const bad of ["α", "θ", "≥", "Ω", "漢", "😀"]) {
      expect(await saveTitle(root, { title: `A ${bad} B` })).toEqual({
        status: "refused",
        field: "title",
        message: `The title holds “${bad}”, which the thesis PDF cannot print. Write it another way.`,
      });
    }
    expect(await saveTitle(root, { title: "T", subtitle: "Sub ≥ 3" })).toEqual({
      status: "refused",
      field: "subtitle",
      message: "The subtitle holds “≥”, which the thesis PDF cannot print. Write it another way.",
    });
    expect(await disk()).toBe(metadata);
  });

  it("removes invisible format characters and gives the code point of an invisible character it refuses", async () => {
    expect(await saveTitle(root, { title: "Zero\u200bwidth" })).toEqual({ status: "saved" });
    expect(await saveTitle(root, { title: "Soft\u00adhyphen\u2060 joined\u200d" })).toEqual({ status: "saved" });
    expect(await saveTitle(root, { title: "Tilde \u0303 here" })).toEqual({
      status: "refused",
      field: "title",
      message: "The title holds “\u0303” (U+0303), which the thesis PDF cannot print. Write it another way.",
    });
  });

  it("saves the letters and punctuation the thesis PDF can print", async () => {
    expect(await saveTitle(root, { title: "Café ß łódź Ő – “q” … 3 × 4" })).toEqual({ status: "saved" });
  });

  it("starts one rebuild for a save and none for unchanged, held or refused", async () => {
    const build = vi.spyOn(latexWorkspace(root), "build");
    expect(await saveTitle(root, { title: "T" })).toEqual({ status: "saved" });
    expect(build).toHaveBeenCalledTimes(1);
    expect(build).toHaveBeenCalledWith({ fresh: false });
    expect(await saveTitle(root, { title: "T" })).toEqual({ status: "unchanged" });
    expect(await saveTitle(root, { title: "  " })).toMatchObject({ status: "refused" });
    await acquireLock(root, { runId: "test-run", sectionId: "intro" });
    expect(await saveTitle(root, { title: "U" })).toMatchObject({ status: "held" });
    expect(build).toHaveBeenCalledTimes(1);
  });

  it("retries a conflict and saves, then gives moved after three conflicts or when the file is gone", async () => {
    const workspace = latexWorkspace(root);
    const conflict = { status: "conflict", disk: { text: metadata, editable: true } } as never;
    const real = workspace.save.bind(workspace);
    const save = vi.spyOn(workspace, "save").mockResolvedValueOnce(conflict);
    save.mockImplementation(real);
    expect(await saveTitle(root, { title: "T" })).toEqual({ status: "saved" });
    expect(save).toHaveBeenCalledTimes(2);

    save.mockReset();
    save.mockResolvedValue(conflict);
    expect(await saveTitle(root, { title: "U" })).toEqual({ status: "moved" });
    expect(save).toHaveBeenCalledTimes(3);

    save.mockReset();
    save.mockResolvedValue({ status: "gone" });
    expect(await saveTitle(root, { title: "V" })).toEqual({ status: "moved" });
    expect(save).toHaveBeenCalledTimes(1);
  });

  it.skipIf(!chktex)("writes a file that passes chktex for the hard strings", async () => {
    const hard = ["A -- B", "x - y", "10-20 system", "A \"quoted\" title", "Wait... what", "3 x 4 grid", "R&D 100% of $5 #1 a_b {x} ~ ^ \\ end", "Café – naïve"];
    for (const text of hard) {
      expect(await saveTitle(root, { title: text, subtitle: text })).toMatchObject({ status: expect.stringMatching(/saved|unchanged/) });
      expect(() => execFileSync("chktex", ["-q", "-l", ".chktexrc", "thesis/metadata.tex"], { cwd: root, stdio: "pipe" }), text).not.toThrow();
      expect(latexToText((await loadThesis(root)).title ?? "")).toBe(normalisePlain(text));
    }
  });
});
