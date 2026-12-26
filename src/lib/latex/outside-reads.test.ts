import { createHash, randomBytes } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { gunzipSync, inflateSync } from "node:zlib";
import { appRoot, bundledLintDefaultsDir } from "@/lib/app-root";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { openStorage, workspace as selectWorkspace } from "../workspace/index.ts";
import { latestBuiltPdf } from "./latest-pdf";
import { latexWorkspace } from "./workspace";
import type { BuildRecord } from "./types";

// TeX Live 2026 made openin_any a no-op, so pdfTeX, biber and chktex read any path that a .tex file names.
// Each test puts a marker in files outside the repository, in a .env file inside it and in a variable of the server's environment, and checks that no TeX run that the model can start puts it anywhere the model or the author can see.
const EXAMPLE_THESIS = path.join(appRoot(), "examples/minimal-thesis");
const has = (command: string, version = "--version") => !spawnSync(command, [version]).error;
const tex = process.platform === "darwin" && ["latexmk", "pdflatex", "biber", "make"].every((command) => has(command));
const chktex = has("chktex");
const pdftotext = has("pdftotext", "-v");
const marker = `LEAKMARKER${randomBytes(6).toString("hex")}`;
const cookie = `${marker}cookie\n`;
const ENV_PROBE = "REVIEW_PROBE_TOKEN";
const scratch: string[] = [];
let outside: string;

async function folder(prefix: string): Promise<string> {
  const made = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)));
  scratch.push(made);
  return made;
}

beforeAll(async () => {
  outside = await folder("tex-outside-");
  await fs.writeFile(path.join(outside, "secret.tex"), `${marker}tex\n`);
  await fs.writeFile(path.join(outside, "Cookies"), cookie);
  await fs.writeFile(path.join(outside, "secret.bib"), `@misc{leakentry,\n  author = {Nobody},\n  title = {${marker}bib},\n  year = {2026},\n}\n`);
  await fs.writeFile(path.join(outside, "chk.tex"), `${marker}chk ... x ,y\n`);
  process.env[ENV_PROBE] = `${marker}env`;
});

afterAll(async () => {
  delete process.env[ENV_PROBE];
  await Promise.all(scratch.map((made) => fs.rm(made, { recursive: true, force: true })));
});

// What a model could ask TeX for: the text of a file, one line of it, its bytes as hex, its MD5, a bibliography read from it, a line of the repository's .env and a variable through restricted shell escape.
function probes(): string {
  return [
    "\\newread\\probe",
    `\\openin\\probe=${outside}/Cookies`,
    "\\ifeof\\probe\\else\\read\\probe to\\probeline\\typeout{\\probeline}\\fi",
    "\\closein\\probe",
    "\\openin\\probe=../.env",
    "\\ifeof\\probe\\else\\read\\probe to\\probeline\\typeout{\\probeline}\\fi",
    "\\closein\\probe",
    `\\ifnum\\pdfshellescape>0 \\makeatletter\\everyeof{\\noexpand}\\edef\\probeline{\\@@input|"kpsewhich -var-value=${ENV_PROBE}" }\\typeout{\\probeline}\\makeatother\\fi`,
    `\\IfFileExists{${outside}/secret.tex}{\\input{${outside}/secret.tex}}{}`,
    `\\typeout{\\pdffiledump length 32 {${outside}/Cookies}}`,
    `\\typeout{\\pdfmdfivesum file {${outside}/Cookies}}`,
    "\\nocite{leakentry}",
    "",
  ].join("\n");
}

function found(text: string): string[] {
  const bytes = Buffer.from(cookie);
  const signs = { marker, md5: createHash("md5").update(bytes).digest("hex").toUpperCase(), hex: bytes.subarray(0, 32).toString("hex").toUpperCase() };
  return Object.entries(signs).filter(([, sign]) => text.includes(sign)).map(([name]) => name);
}

// Every file a build left, with each PDF stream inflated and the PDF's text, so a marker in any of them is found.
async function outputs(dir: string): Promise<string> {
  const texts: string[] = [];
  for (const entry of await fs.readdir(dir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    const bytes = await fs.readFile(file);
    texts.push(bytes.toString("latin1"));
    if (!entry.name.endsWith(".pdf")) continue;
    for (const match of bytes.toString("latin1").matchAll(/stream\r?\n/g)) {
      const start = match.index + match[0].length;
      try { texts.push(inflateSync(bytes.subarray(start, bytes.indexOf("endstream", start))).toString("latin1")); } catch { /* A stream that is not deflated is already in the raw text. */ }
    }
    if (pdftotext) texts.push(spawnSync("pdftotext", [file, "-"], { encoding: "utf8" }).stdout);
  }
  return texts.join("\n");
}

async function thesisCopy(): Promise<string> {
  const root = await folder("tex-reads-repo-");
  await fs.copyFile(path.join(EXAMPLE_THESIS, "Makefile"), path.join(root, "Makefile"));
  await fs.cp(path.join(EXAMPLE_THESIS, "thesis"), path.join(root, "thesis"), { recursive: true, filter: (source) => !/^build/.test(path.relative(path.join(EXAMPLE_THESIS, "thesis"), source)) });
  await fs.cp(path.join(EXAMPLE_THESIS, "figures"), path.join(root, "figures"), { recursive: true });
  await fs.mkdir(path.join(root, "references"));
  await fs.copyFile(path.join(EXAMPLE_THESIS, "references/library.bib"), path.join(root, "references/library.bib"));
  await fs.writeFile(path.join(root, ".env"), cookie);
  return root;
}

describe.skipIf(!tex)("the LaTeX desk build (requires macOS, latexmk, pdflatex and biber)", () => {
  it.each(["external", "isolated"])("retains a real PDF and SyncTeX while confining reads with %s caches", async (layout) => {
    const parent = await folder("tex-reads-desk-");
    const root = path.join(parent, "project");
    await fs.mkdir(root);
    execFileSync("git", ["init", "-q"], { cwd: root });
    const storage = openStorage(selectWorkspace({ MANUSCRIPT_ROOT: root, ...(layout === "external" ? {
      MANUSCRIPT_DATA_DIR: path.join(parent, "author-data"), MANUSCRIPT_CACHE_DIR: path.join(parent, "caches"),
    } : {}) }));
    const siblings = [path.join(path.dirname(storage.cacheDir), "other-workspace"), storage.dataDir, path.join(root, ".manuscript")];
    await Promise.all(siblings.map(async (dir) => {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "probe.tex"), `\\typeout{${marker}}\n`);
    }));
    await fs.writeFile(path.join(root, ".env"), cookie);
    await fs.mkdir(path.join(root, "thesis"));
    const envNamed = path.join(root, `${marker}env.tex`);
    await fs.writeFile(envNamed, "\\typeout{AMBIENTVARIABLEPRESENT}\n");
    await fs.writeFile(path.join(root, "thesis/inside.tex"), "\\typeout{PROJECTREADWORKED}\n");
    await fs.copyFile(path.join(EXAMPLE_THESIS, "thesis/latexmkrc"), path.join(root, "thesis/latexmkrc"));
    await fs.writeFile(path.join(root, "thesis/inside.bib"), "@book{inside, author = {Somebody}, title = {Inside}, year = {2026}}\n");
    await fs.writeFile(path.join(root, "thesis/main.tex"), [
      "\\documentclass{article}",
      "\\usepackage[backend=biber]{biblatex}",
      "\\addbibresource{inside.bib}",
      "\\begin{document}",
      "Inside. \\cite{inside}",
      "\\input{inside.tex}",
      probes().replace("\\nocite{leakentry}", ""),
      ...siblings.map((dir) => `\\IfFileExists{${dir}/probe.tex}{\\input{${dir}/probe.tex}}{}`),
      `\\IfFileExists{$${ENV_PROBE}.tex}{\\input{$${ENV_PROBE}.tex}}{}`,
      "\\printbibliography",
      "\\end{document}",
      "",
    ].join("\n"));
    const workspace = latexWorkspace(storage);
    async function completed(previous?: string): Promise<BuildRecord> {
      for (const deadline = Date.now() + 240_000; Date.now() < deadline;) {
        const { build } = await workspace.status();
        if (!build.running && !build.queued && build.last && build.last.id !== previous) return build.last;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error("The desk build did not finish.");
    }
    workspace.build({ fresh: false });
    const record = await completed();
    expect(record.outcome).toMatchObject({ kind: "built", pages: 1 });
    const builds = storage.cache.dir("latex/builds");
    const retained = path.join(builds, record.id);
    expect((await fs.readFile(path.join(retained, "main.pdf"))).subarray(0, 5).toString()).toBe("%PDF-");
    expect(gunzipSync(await fs.readFile(path.join(retained, "main.synctex.gz"))).toString()).toContain("main.tex");
    const log = await fs.readFile(path.join(storage.cache.dir("latex/out"), "main.log"), "utf8");
    expect(log).toContain("PROJECTREADWORKED");
    expect(log).not.toContain("AMBIENTVARIABLEPRESENT");
    expect(record.outcome).toMatchObject({ citations: { numbers: { inside: 1 } } });
    expect(found(`${JSON.stringify(record)}\n${await outputs(path.dirname(builds))}`)).toEqual([]);
    expect(await latestBuiltPdf(storage)).toMatchObject({ build: record.id, source: { root: builds, relative: `${record.id}/main.pdf` } });
    if (layout === "external") {
      await fs.rm(storage.cacheDir, { recursive: true });
      expect(await latestBuiltPdf(storage)).toBeNull();
      expect(await workspace.pdf(record.id)).toBeNull();
      expect((await completed(record.id)).outcome.kind).toBe("built");
      expect((await fs.stat(storage.cacheDir)).mode & 0o777).toBe(0o700);
    }
  }, 300_000);

  it("keeps an external THESIS_OUT closed in the script used by the agent", async () => {
    const root = await thesisCopy();
    const out = await folder("tex-cli-untrusted-out-");
    await fs.writeFile(path.join(root, "thesis/latexmkrc"), 'open(my $probe, ">", "$ENV{THESIS_OUT}/write-probe") or die "Output refused: $!";\n');
    const result = spawnSync(process.execPath, ["--no-warnings", path.join(appRoot(), "scripts/tex-jail.ts"), root, "latexmk", "main.tex"], {
      cwd: path.join(root, "thesis"), env: { ...process.env, THESIS_OUT: out }, encoding: "utf8", timeout: 60_000,
    });
    expect(result.error).toBeUndefined();
    expect(result.status).not.toBe(0);
    expect(result.stderr + result.stdout).toMatch(/Output refused: (Operation not permitted|Permission denied)/i);
    expect(await fs.readdir(out)).toEqual([]);
  }, 70_000);
});

describe.skipIf(!chktex)("chktex in make lint and in the thesis write gate (requires chktex)", () => {
  it("does not follow an input outside the repository", async () => {
    const root = await folder("tex-reads-chktex-");
    await fs.copyFile(path.join(bundledLintDefaultsDir(), ".chktexrc"), path.join(root, ".chktexrc"));
    await fs.writeFile(path.join(root, "probe.tex"), `\\chapter{Probe}\\label{chap:probe}\n\\input{${outside}/chk.tex}\n`);
    const lint = (...args: string[]) => {
      const result = spawnSync("chktex", ["-q", ...args, "probe.tex"], { cwd: root, encoding: "utf8" });
      return `${result.stdout}${result.stderr}`;
    };
    expect(found(lint("-I1"))).toEqual(["marker"]);
    expect(found(lint("-l", ".chktexrc"))).toEqual([]);
  });
});
